import { enderecoDeCheckoutValido } from "../dominio/checkout-mp.ts";
import {
  type AmbienteMp,
  centavosDoMercadoPago,
  centavosParaMercadoPago,
  type PagamentoRecebido,
  type SituacaoMp,
  VALIDADE_PIX_MIN,
} from "../dominio/pagamento.ts";
import {
  type CodigoErroMp,
  type ContaMp,
  type CredencialMp,
  ErroMercadoPago,
  type ProvedorPagamento,
} from "./provedor.ts";

/**
 * Adaptador real do Mercado Pago, sem SDK: `fetch` com host fixo, sem seguir redirecionamento,
 * prazo para a resposta e para o corpo, corpo de até 256 KB e leitura campo a campo. O que não
 * casa com o esperado vira `resposta_invalida`. Nenhum corpo, chave ou mensagem do MP sai daqui.
 */

const HOST_API = "https://api.mercadopago.com";
const URL_DE_AUTORIZACAO = "https://auth.mercadopago.com/authorization";
const PRAZO_PADRAO_MS = 8_000;
const LIMITE_RESPOSTA_BYTES = 256 * 1024;
const PAGINA_DA_BUSCA = 50;
const MAX_PAGINAS_DA_BUSCA = 4;

const SO_DIGITOS = /^\d+$/;
/** Id de pagamento do MP: de 1 a 20 dígitos (é o que a coluna `mp_pagamento` aceita). */
const ID_DE_PAGAMENTO = /^\d{1,20}$/;
const SITUACOES: readonly SituacaoMp[] = [
  "pending",
  "approved",
  "authorized",
  "in_process",
  "in_mediation",
  "rejected",
  "cancelled",
  "refunded",
  "charged_back",
];

const CABECALHOS_JSON = { "Content-Type": "application/json" } as const;
const NAO_ENCONTRADO = Symbol("nao-encontrado");

export interface OpcoesMercadoPago {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly ambiente: AmbienteMp;
  readonly buscar?: typeof fetch;
  readonly prazoMs?: number;
}

interface Configuracao {
  readonly buscar: typeof fetch;
  readonly prazoMs: number;
}

interface Pedido {
  readonly metodo: "GET" | "POST";
  readonly caminho: string;
  readonly cabecalhos: Readonly<Record<string, string>>;
  readonly corpo?: string;
  /** Pedido a `/oauth/token`: muda como um 4xx é classificado. */
  readonly oauth?: boolean;
  /** Em `consultarPagamento`, 404 quer dizer "não existe" e não é erro. */
  readonly naoEncontradoEhNulo?: boolean;
}

interface Recebida {
  readonly status: number;
  readonly corpo: string | null;
}

type Objeto = Record<string, unknown>;

function invalida(): never {
  throw new ErroMercadoPago("resposta_invalida");
}

function ehObjeto(valor: unknown): valor is Objeto {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

function inteiroPositivo(valor: unknown): valor is number {
  return typeof valor === "number" && Number.isSafeInteger(valor) && valor > 0;
}

function textoObrigatorio(objeto: Objeto, campo: string, minimo: number, maximo: number): string {
  const valor = objeto[campo];
  if (typeof valor !== "string" || valor.length < minimo || valor.length > maximo) {
    invalida();
  }
  return valor;
}

/** Número seguro ou texto: vira texto. Outra coisa: `null`. */
function comoTexto(valor: unknown): string | null {
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) ? String(valor) : null;
  }
  return typeof valor === "string" ? valor : null;
}

function idDeConta(valor: unknown): string {
  const texto = comoTexto(valor);
  if (texto === null || !SO_DIGITOS.test(texto)) {
    invalida();
  }
  return texto;
}

function idDePagamento(valor: unknown): string {
  const texto = comoTexto(valor);
  if (texto === null || !ID_DE_PAGAMENTO.test(texto)) {
    invalida();
  }
  return texto;
}

function centavosObrigatorios(valor: unknown): number {
  const centavos = centavosDoMercadoPago(valor);
  if (centavos === null) {
    invalida();
  }
  return centavos;
}

/** Valor que pode ser zero (estorno). Zero vale 0; o resto segue a regra normal. */
function centavosQuePodeSerZero(valor: unknown): number {
  if (valor === 0) {
    return 0;
  }
  return centavosObrigatorios(valor);
}

/**
 * Taxa ou líquido (informativos): zero vale 0; qualquer coisa ilegível vale `null`. Nunca lança: o
 * pagamento não cai por causa de um campo que só serve para mostrar.
 */
function centavosInformativos(valor: unknown): number | null {
  if (valor === 0) {
    return 0;
  }
  return centavosDoMercadoPago(valor);
}

function situacaoDePagamento(valor: unknown): SituacaoMp {
  if (typeof valor !== "string" || !(SITUACOES as readonly string[]).includes(valor)) {
    invalida();
  }
  return valor as SituacaoMp;
}

/**
 * Soma das taxas que o vendedor paga (`fee_payer` = collector). Sem lista, ou com qualquer taxa do
 * vendedor ilegível: `null`. Taxa de quem paga (o cliente) não é lida.
 */
function taxaDoVendedor(detalhes: unknown): number | null {
  if (!Array.isArray(detalhes)) {
    return null;
  }
  let total = 0;
  for (const taxa of detalhes) {
    if (!ehObjeto(taxa)) {
      return null;
    }
    if (taxa.fee_payer === "collector") {
      const valor = centavosInformativos(taxa.amount);
      if (valor === null) {
        return null;
      }
      total += valor;
    }
  }
  return total;
}

/** Líquido recebido. Ausente ou ilegível: `null`. */
function liquidoDoPagamento(detalhes: unknown): number | null {
  if (!ehObjeto(detalhes)) {
    return null;
  }
  return centavosInformativos(detalhes.net_received_amount);
}

function dataDeAprovacao(valor: unknown): Date | null {
  if (valor === undefined || valor === null) {
    return null;
  }
  if (typeof valor !== "string") {
    invalida();
  }
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) {
    invalida();
  }
  return data;
}

/** Pagamento como o MP o descreve. A conta do vendedor e o ambiente entram como estão: quem decide se
 * são da cobrança é `avaliarPagamento`, não a leitura. */
function pagamentoDe(objeto: unknown): PagamentoRecebido {
  if (!ehObjeto(objeto)) {
    invalida();
  }
  const bruta = objeto.external_reference;
  let referencia: string;
  if (bruta === undefined || bruta === null) {
    referencia = "";
  } else if (typeof bruta === "string") {
    referencia = bruta;
  } else {
    invalida();
  }
  const vivo = objeto.live_mode;
  if (typeof vivo !== "boolean") {
    invalida();
  }
  const reembolsado = objeto.transaction_amount_refunded;
  return {
    mpPagamento: idDePagamento(objeto.id),
    referencia,
    recebedor: idDeConta(objeto.collector_id),
    ambiente: vivo ? "producao" : "teste",
    moeda: textoObrigatorio(objeto, "currency_id", 1, 10),
    situacao: situacaoDePagamento(objeto.status),
    valorCentavos: centavosObrigatorios(objeto.transaction_amount),
    devolvidoCentavos:
      reembolsado === undefined || reembolsado === null ? 0 : centavosQuePodeSerZero(reembolsado),
    taxaCentavos: taxaDoVendedor(objeto.fee_details),
    liquidoCentavos: liquidoDoPagamento(objeto.transaction_details),
    aprovadoEm: dataDeAprovacao(objeto.date_approved),
  };
}

/** Credencial do OAuth. O `live_mode` tem de bater com o ambiente configurado. */
function credencialDe(objeto: unknown, ambiente: AmbienteMp): CredencialMp {
  if (!ehObjeto(objeto)) {
    invalida();
  }
  const mpUsuario = idDeConta(objeto.user_id);
  const expiraEmSegundos = objeto.expires_in;
  if (!inteiroPositivo(expiraEmSegundos)) {
    invalida();
  }
  const vivo = objeto.live_mode;
  if (typeof vivo !== "boolean" || (vivo ? "producao" : "teste") !== ambiente) {
    invalida();
  }
  return {
    mpUsuario,
    ambiente,
    acesso: textoObrigatorio(objeto, "access_token", 1, 2000),
    renovacao: textoObrigatorio(objeto, "refresh_token", 1, 2000),
    expiraEmSegundos,
  };
}

/** Texto que não é só espaço. Outra coisa: `null` (o nome é informativo e não derruba a leitura). */
function textoOuNulo(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor : null;
}

/** A conta como o MP a descreve: só o id é obrigatório. Nada mais da resposta é lido. */
function contaDe(objeto: unknown): ContaMp {
  if (!ehObjeto(objeto)) {
    invalida();
  }
  const partes = [textoOuNulo(objeto.first_name), textoOuNulo(objeto.last_name)].filter(
    (p): p is string => p !== null,
  );
  return {
    mpUsuario: idDeConta(objeto.id),
    nome: partes.length === 0 ? null : partes.map((p) => p.trim()).join(" "),
    apelido: textoOuNulo(objeto.nickname),
    email: textoOuNulo(objeto.email),
  };
}

/** A devolução: `approved` é feita; `in_process` e `pending` estão em andamento; o resto é recusa. */
function devolucaoDe(objeto: unknown): { id: string; situacao: "aprovada" | "em_andamento" } {
  if (!ehObjeto(objeto)) {
    invalida();
  }
  const id = idDePagamento(objeto.id);
  const status = objeto.status;
  if (status === "approved") {
    return { id, situacao: "aprovada" };
  }
  if (status === "in_process" || status === "pending") {
    return { id, situacao: "em_andamento" };
  }
  throw new ErroMercadoPago("recusado");
}

/** Data no formato do MP: ISO com deslocamento `+00:00`, nunca `Z`. */
function dataDoMp(data: Date): string {
  return data.toISOString().replace("Z", "+00:00");
}

function corpoEhInvalidGrant(corpo: string | null): boolean {
  if (corpo === null) {
    return false;
  }
  try {
    const dados: unknown = JSON.parse(corpo);
    return ehObjeto(dados) && dados.error === "invalid_grant";
  } catch {
    return false;
  }
}

/** Código de uma resposta que não é 2xx. Em `/oauth/token`, só `invalid_grant` quer dizer "religar". */
function codigoDeStatus(status: number, oauth: boolean, corpo: string | null): CodigoErroMp {
  if (status < 400) {
    return "resposta_invalida";
  }
  if (oauth && status !== 429 && status < 500) {
    return corpoEhInvalidGrant(corpo) ? "recusado" : "sem_rede";
  }
  if (status === 429) {
    return "limite";
  }
  if (status === 401) {
    return "sem_acesso";
  }
  if (status >= 500) {
    return "sem_rede";
  }
  return "recusado";
}

/**
 * Faz um pedido com prazo (o do `sinal` de quem chamou e o nosso, o que vier primeiro). O corpo
 * é lido em pedaços e para em 256 KB. Um corpo que passa do limite vira `corpo: null`.
 */
async function requisitar(
  cfg: Configuracao,
  url: string,
  init: RequestInit,
  sinal: AbortSignal | undefined,
): Promise<Recebida> {
  const prazo = AbortSignal.timeout(cfg.prazoMs);
  const combinado = sinal ? AbortSignal.any([sinal, prazo]) : prazo;
  // Cancelado antes de sair: não chama o MP (senão a corrida abaixo podia deixar o pedido passar).
  if (combinado.aborted) {
    throw new ErroMercadoPago("prazo");
  }
  // Promessa que só rejeita: garante o prazo mesmo quando o `buscar` ignora o sinal.
  const cancelado = new Promise<never>((_, rejeitar) => {
    const cancelar = (): void => rejeitar(new ErroMercadoPago("prazo"));
    if (combinado.aborted) {
      cancelar();
    } else {
      combinado.addEventListener("abort", cancelar, { once: true });
    }
  });
  cancelado.catch(() => undefined);

  let resposta: Response;
  try {
    resposta = await Promise.race([
      cfg.buscar(url, { ...init, redirect: "error", signal: combinado }),
      cancelado,
    ]);
  } catch {
    throw new ErroMercadoPago(combinado.aborted ? "prazo" : "sem_rede");
  }
  const corpo = await lerCorpo(resposta, combinado, cancelado);
  return { status: resposta.status, corpo };
}

async function lerCorpo(
  resposta: Response,
  combinado: AbortSignal,
  cancelado: Promise<never>,
): Promise<string | null> {
  if (resposta.body === null) {
    return "";
  }
  const leitor = resposta.body.getReader();
  const pedacos: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const lido = await Promise.race([leitor.read(), cancelado]);
      if (lido.done) {
        break;
      }
      total += lido.value.byteLength;
      if (total > LIMITE_RESPOSTA_BYTES) {
        leitor.cancel().catch(() => undefined);
        return null;
      }
      pedacos.push(lido.value);
    }
  } catch {
    leitor.cancel().catch(() => undefined);
    if (combinado.aborted) {
      throw new ErroMercadoPago("prazo");
    }
    return null;
  }
  return new TextDecoder().decode(Buffer.concat(pedacos));
}

/** Um pedido ao MP: o JSON da resposta, ou `NAO_ENCONTRADO` (404 quando o pedido aceita). */
async function chamar(cfg: Configuracao, pedido: Pedido, sinal?: AbortSignal): Promise<unknown> {
  const init: RequestInit = { method: pedido.metodo, headers: pedido.cabecalhos };
  if (pedido.corpo !== undefined) {
    init.body = pedido.corpo;
  }
  const recebida = await requisitar(cfg, HOST_API + pedido.caminho, init, sinal);
  if (recebida.status >= 200 && recebida.status < 300) {
    if (recebida.corpo === null) {
      invalida();
    }
    try {
      return JSON.parse(recebida.corpo) as unknown;
    } catch {
      invalida();
    }
  }
  if (pedido.naoEncontradoEhNulo === true && recebida.status === 404) {
    return NAO_ENCONTRADO;
  }
  throw new ErroMercadoPago(codigoDeStatus(recebida.status, pedido.oauth === true, recebida.corpo));
}

function cabecalhosDeAcesso(acesso: string): Record<string, string> {
  return { Authorization: `Bearer ${acesso}` };
}

export function criarMercadoPago(opcoes: OpcoesMercadoPago): ProvedorPagamento {
  const cfg: Configuracao = {
    buscar: opcoes.buscar ?? fetch,
    prazoMs: opcoes.prazoMs ?? PRAZO_PADRAO_MS,
  };
  const { clientId, clientSecret, ambiente } = opcoes;

  return {
    urlDeAutorizacao({ estado, desafio, volta }) {
      const parametros = new URLSearchParams([
        ["client_id", clientId],
        ["response_type", "code"],
        ["platform_id", "mp"],
        ["state", estado],
        ["redirect_uri", volta],
        ["code_challenge", desafio],
        ["code_challenge_method", "S256"],
      ]);
      return `${URL_DE_AUTORIZACAO}?${parametros.toString()}`;
    },

    async trocarCodigo({ codigo, verificador, volta }, sinal) {
      const corpo: Record<string, string> = {
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code: codigo,
        redirect_uri: volta,
        code_verifier: verificador,
      };
      // No ambiente de teste, o MP só aceita a conta de teste com este aviso.
      if (ambiente === "teste") {
        corpo.test_token = "true";
      }
      const dados = await chamar(
        cfg,
        {
          metodo: "POST",
          caminho: "/oauth/token",
          cabecalhos: CABECALHOS_JSON,
          corpo: JSON.stringify(corpo),
          oauth: true,
        },
        sinal,
      );
      return credencialDe(dados, ambiente);
    },

    async renovar({ renovacao }, sinal) {
      const corpo = {
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: renovacao,
      };
      const dados = await chamar(
        cfg,
        {
          metodo: "POST",
          caminho: "/oauth/token",
          cabecalhos: CABECALHOS_JSON,
          corpo: JSON.stringify(corpo),
          oauth: true,
        },
        sinal,
      );
      return credencialDe(dados, ambiente);
    },

    async consultarConta(acesso, sinal) {
      const dados = await chamar(
        cfg,
        {
          metodo: "GET",
          caminho: "/users/me",
          cabecalhos: cabecalhosDeAcesso(acesso),
        },
        sinal,
      );
      return contaDe(dados);
    },

    async criarCheckout(acesso, p, sinal) {
      const corpo = {
        items: [
          {
            id: p.referencia,
            title: p.servicoNome,
            quantity: 1,
            currency_id: "BRL",
            unit_price: centavosParaMercadoPago(p.valorCentavos),
          },
        ],
        external_reference: p.referencia,
        notification_url: p.avisoUrl,
        back_urls: { success: p.voltaUrl, pending: p.voltaUrl, failure: p.voltaUrl },
        expires: true,
        expiration_date_from: dataDoMp(p.criadoEm),
        expiration_date_to: dataDoMp(p.reservaAte),
        date_of_expiration: dataDoMp(new Date(p.criadoEm.getTime() + VALIDADE_PIX_MIN * 60_000)),
        binary_mode: true,
        payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] },
      };
      const dados = await chamar(
        cfg,
        {
          metodo: "POST",
          caminho: "/checkout/preferences",
          cabecalhos: {
            ...CABECALHOS_JSON,
            ...cabecalhosDeAcesso(acesso),
            "X-Idempotency-Key": p.chaveIdempotencia,
          },
          corpo: JSON.stringify(corpo),
        },
        sinal,
      );
      if (!ehObjeto(dados)) {
        invalida();
      }
      const id = textoObrigatorio(dados, "id", 1, 200);
      const url = dados.init_point;
      if (!enderecoDeCheckoutValido(url)) {
        invalida();
      }
      return { id, url };
    },

    async consultarPagamento(acesso, mpPagamento, sinal) {
      if (!ID_DE_PAGAMENTO.test(mpPagamento)) {
        invalida();
      }
      const dados = await chamar(
        cfg,
        {
          metodo: "GET",
          caminho: `/v1/payments/${mpPagamento}`,
          cabecalhos: cabecalhosDeAcesso(acesso),
          naoEncontradoEhNulo: true,
        },
        sinal,
      );
      return dados === NAO_ENCONTRADO ? null : pagamentoDe(dados);
    },

    async buscarPorReferencia(acesso, referencia, sinal) {
      const pagamentos: PagamentoRecebido[] = [];
      let invalidos = 0;
      let offset = 0;
      for (let pagina = 1; ; pagina += 1) {
        const dados = await chamar(
          cfg,
          {
            metodo: "GET",
            caminho:
              `/v1/payments/search?external_reference=${encodeURIComponent(referencia)}` +
              `&sort=date_created&criteria=desc&limit=${PAGINA_DA_BUSCA}&offset=${offset}`,
            cabecalhos: cabecalhosDeAcesso(acesso),
          },
          sinal,
        );
        const resultados = ehObjeto(dados) ? dados.results : undefined;
        const paginacao = ehObjeto(dados) ? dados.paging : undefined;
        if (!Array.isArray(resultados) || !ehObjeto(paginacao)) {
          invalida();
        }
        const total = paginacao.total;
        if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) {
          invalida();
        }
        // Um item que não casa não derruba a busca: conta como inválido e os outros seguem.
        for (const item of resultados) {
          try {
            pagamentos.push(pagamentoDe(item));
          } catch (erro) {
            if (!(erro instanceof ErroMercadoPago)) {
              throw erro;
            }
            invalidos += 1;
          }
        }
        if (offset + PAGINA_DA_BUSCA >= total || pagina >= MAX_PAGINAS_DA_BUSCA) {
          break;
        }
        offset += PAGINA_DA_BUSCA;
      }
      return { pagamentos, invalidos };
    },

    async devolver(acesso, { mpPagamento, chaveIdempotencia }, sinal) {
      if (!ID_DE_PAGAMENTO.test(mpPagamento)) {
        invalida();
      }
      const dados = await chamar(
        cfg,
        {
          metodo: "POST",
          caminho: `/v1/payments/${mpPagamento}/refunds`,
          cabecalhos: {
            ...CABECALHOS_JSON,
            ...cabecalhosDeAcesso(acesso),
            "X-Idempotency-Key": chaveIdempotencia,
          },
          corpo: "{}",
        },
        sinal,
      );
      return devolucaoDe(dados);
    },
  };
}
