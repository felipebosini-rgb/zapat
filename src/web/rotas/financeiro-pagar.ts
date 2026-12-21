import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  balancoDoMes,
  type MotivoLancar,
  pagarContaAvulsa,
  pagarContaFixa,
} from "../../db/financeiro.ts";
import {
  type ContaAvulsaLida,
  type ContaFixaLida,
  listarContasAvulsas,
  listarContasFixas,
} from "../../db/financeiro-cadastros.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import { lerMes, somarMeses } from "../../dominio/financeiro.ts";
import {
  anoDe,
  CAMINHO,
  campoData,
  campoDoCorpo,
  campoDoMotivo,
  campoForma,
  campoOculto,
  campoValor,
  centavosParaCampo,
  comQuery,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  idDaRota,
  lerDataDoCampo,
  lerFormaDoCampo,
  lerValorDigitado,
  limitesDaData,
  MENSAGEM_DO_MOTIVO,
  maisOpcoes,
  mensagemDoMotivo,
  naoAchadoFinanceiro,
  nomeDoMes,
  parametro,
  recusaCalma,
  solicitanteDaRequisicao,
  statusDoMotivo,
  textoDoVencimento,
  voltarComAviso,
} from "../financeiro-comum.ts";
import { avisoErro, botao, formulario } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";

/**
 * Paguei (etapa 3d):
 * - R8  GET  /painel/financeiro/pagar/fixa/:contaFixaId   `mes?, volta?`
 * - R9  POST /painel/financeiro/pagar/fixa/:contaFixaId   `mes, valor, forma, data?, volta`
 * - R10 GET  /painel/financeiro/pagar/conta/:contaId
 * - R11 POST /painel/financeiro/pagar/conta/:contaId      `valor, forma, data?`
 * Plano técnico, seções 3 e 5.4. A conta sai de `listarContasFixas`/`listarContasAvulsas` (da
 * empresa da sessão): id de outra empresa ou inexistente é o mesmo 404 "não achei". As recusas do
 * serviço viram a mensagem aprovada; o toque duplo vira 303 com aviso calmo.
 *
 * Ajuste 1 na tela: conta desativada, mês antes do começo da conta e mês adiantado demais mostram a
 * mensagem SEM formulário no GET; o POST confia no serviço e devolve 409 com a mesma página.
 */

/** Saídas da tela de Paguei: de onde veio o dono e para onde ele volta. */
type Volta = "inicio" | "resultado";

/** O que o dono digitou, como texto (volta ao formulário do jeito que foi escrito). */
interface Digitado {
  readonly valor: string;
  readonly forma: string;
  readonly data: string;
}

interface ErrosDoFormulario {
  readonly valor?: string;
  readonly forma?: string;
  readonly data?: string;
  /** Recusa que não é de um campo (aviso no alto da página). */
  readonly topo?: string;
}

interface DadosDaPagina {
  readonly titulo: string;
  /** Um resumo curto (vencimento etc.), logo acima do formulário. */
  readonly resumo?: HtmlSeguro;
  readonly status?: number;
  /** "AAAA-MM-DD": hoje na empresa, para o `max` do campo de data. */
  readonly hoje: string;
  /** Para onde o formulário envia (o próprio endereço do Paguei). */
  readonly acao: string;
  /** Campos escondidos do formulário (mes, volta). */
  readonly ocultos: readonly (readonly [string, string])[];
  readonly digitado: Digitado;
  readonly erros?: ErrosDoFormulario;
  readonly ajudaDoValor?: string;
  /** Se houver, em vez do formulário a página só mostra esta mensagem. */
  readonly semFormulario?: string;
  /** Com `semFormulario`: um link "Ver em Ajustes" (conta que o dono parou de cobrar). */
  readonly linkAjustes?: boolean;
  readonly hrefVoltar: string;
}

function paginaPaguei(req: FastifyRequest, reply: FastifyReply, d: DadosDaPagina): FastifyReply {
  const erros = d.erros ?? {};
  const limites = limitesDaData(d.hoje);
  return entregarPaginaFinanceiro(req, reply, {
    titulo: d.titulo,
    ...(d.status === undefined ? {} : { status: d.status }),
    conteudo: (csrf) => html`${erros.topo === undefined ? "" : avisoErro(erros.topo)}
<div class="ax-cartao">
${d.resumo ?? ""}
${
  d.semFormulario === undefined
    ? formulario({
        acao: d.acao,
        csrf,
        filhos: html`${d.ocultos.map(([nome, valor]) => campoOculto(nome, valor))}${campoValor({
          valor: d.digitado.valor,
          ...(erros.valor === undefined ? {} : { erro: erros.valor }),
          ...(d.ajudaDoValor === undefined ? {} : { ajuda: d.ajudaDoValor }),
        })}
${campoForma({ selecionado: d.digitado.forma, ...(erros.forma === undefined ? {} : { erro: erros.forma }) })}
${maisOpcoes({
  aberto: erros.data !== undefined || d.digitado.data !== "",
  conteudo: campoData({
    min: limites.min,
    max: limites.max,
    valor: d.digitado.data,
    ...(erros.data === undefined ? {} : { erro: erros.data }),
  }),
})}
${botao("Guardar")}`,
      })
    : html`<p class="ax-intro">${d.semFormulario}</p>${d.linkAjustes ? html`<p class="pn-links"><a href="${CAMINHO.ajustes}">Ver em Ajustes</a></p>` : ""}`
}
</div>
<p class="pn-links"><a href="${d.hrefVoltar}">Voltar</a></p>`,
  });
}

function lerDigitado(req: FastifyRequest): Digitado {
  return {
    valor: campoDoCorpo(req, "valor"),
    forma: campoDoCorpo(req, "forma"),
    data: campoDoCorpo(req, "data"),
  };
}

/** O motivo é de uma conta que não pode ser paga (a página mostra só a mensagem, sem formulário). */
function ehBloqueio(motivo: MotivoLancar): boolean {
  return (
    motivo === "conta_desativada" ||
    motivo === "conta_nao_comecou" ||
    motivo === "mes_adiantado" ||
    motivo === "conta_cancelada"
  );
}

/** Onde cai o 303 de uma conta fixa, conforme de onde o dono veio (lista branca: `inicio` ou `resultado`). */
function destinoDaFixa(
  volta: Volta,
  mes: string,
): { caminho: string; campos: Record<string, string> } {
  return volta === "resultado"
    ? { caminho: CAMINHO.resultado, campos: { mes } }
    : { caminho: CAMINHO.inicio, campos: {} };
}

function lerVolta(texto: string): Volta {
  return texto === "resultado" ? "resultado" : "inicio";
}

/** O mês do formulário ("AAAA-MM"); inválido ou ausente vale o mês de hoje. */
function lerMesDoPagamento(texto: string, mesAtual: string): string {
  return lerMes(texto) === null ? mesAtual : texto;
}

/**
 * Ajuste 1, para a tela: por que a conta fixa não pode ser paga neste mês (ou `null`). Mesmas
 * regras do serviço, que continua sendo quem decide no POST.
 */
function recusaDaFixa(conta: ContaFixaLida, mes: string, mesAtual: string): MotivoLancar | null {
  if (!conta.ativa) {
    return "conta_desativada";
  }
  const referencia = `${mes}-01`;
  if (referencia < conta.inicioMes) {
    return "conta_nao_comecou";
  }
  if (referencia > somarMeses(`${mesAtual}-01`, 1)) {
    return "mes_adiantado";
  }
  return null;
}

async function acharFixa(
  quem: ReturnType<typeof solicitanteDaRequisicao>,
  id: string,
): Promise<ContaFixaLida | null> {
  return (await listarContasFixas(quem)).find((c) => c.id === id) ?? null;
}

async function acharAvulsa(
  quem: ReturnType<typeof solicitanteDaRequisicao>,
  id: string,
): Promise<ContaAvulsaLida | null> {
  return (await listarContasAvulsas(quem)).find((c) => c.id === id) ?? null;
}

function comMaiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

export function registrarFinanceiroPagar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };

  // -------------------------------------------------------------------------------------------
  // Conta fixa (R8 e R9)
  // -------------------------------------------------------------------------------------------

  /** A página (formulário ou só a mensagem) de uma conta fixa num mês. */
  function paginaDaFixa(
    req: FastifyRequest,
    reply: FastifyReply,
    c: {
      conta: ContaFixaLida;
      mes: string;
      volta: Volta;
      hoje: string;
      digitado: Digitado;
      erros?: ErrosDoFormulario;
      status?: number;
      bloqueio?: MotivoLancar | null;
    },
  ): FastifyReply {
    const anoAtual = Number(c.hoje.slice(0, 4));
    const destino = destinoDaFixa(c.volta, c.mes);
    return paginaPaguei(req, reply, {
      titulo: `Paguei: ${c.conta.nome} (${nomeDoMes(c.mes, anoAtual)})`,
      hoje: c.hoje,
      acao: CAMINHO.pagarFixa(c.conta.id),
      ocultos: [
        ["mes", c.mes],
        ["volta", c.volta],
      ],
      digitado: c.digitado,
      hrefVoltar: comQuery(destino.caminho, destino.campos),
      ...(c.erros === undefined ? {} : { erros: c.erros }),
      ...(c.status === undefined ? {} : { status: c.status }),
      ...(c.conta.valorAproximadoCentavos === null
        ? { ajudaDoValor: "Digite o valor da conta deste mês" }
        : {}),
      ...(c.bloqueio === "conta_desativada" ? { linkAjustes: true } : {}),
      ...(c.bloqueio
        ? {
            semFormulario: mensagemDoMotivo(c.bloqueio, {
              inicioMes: c.conta.inicioMes,
              anoAtual,
            }),
          }
        : {}),
    });
  }

  app.get("/painel/financeiro/pagar/fixa/:contaFixaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaFixaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const { hoje } = await hojeDoFinanceiro(quem);
    const conta = await acharFixa(quem, id);
    if (conta === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const mesAtual = hoje.slice(0, 7);
    const mes = lerMesDoPagamento(parametro(req, "mes"), mesAtual);
    const volta = lerVolta(parametro(req, "volta"));
    const bloqueio = recusaDaFixa(conta, mes, mesAtual);
    if (bloqueio === null) {
      // A conta fixa já paga neste mês: nada a fazer, volta com o aviso calmo.
      const { fixas } = await balancoDoMes(quem, mes);
      if (fixas.pagas.some((p) => p.contaFixaId === conta.id)) {
        const destino = destinoDaFixa(volta, mes);
        return voltarComAviso(reply, destino.caminho, "ja_pago", destino.campos);
      }
    }
    return paginaDaFixa(req, reply, {
      conta,
      mes,
      volta,
      hoje,
      bloqueio,
      digitado: {
        valor:
          conta.valorAproximadoCentavos === null
            ? ""
            : centavosParaCampo(conta.valorAproximadoCentavos),
        forma: "",
        data: "",
      },
    });
  });

  app.post("/painel/financeiro/pagar/fixa/:contaFixaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaFixaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const { hoje } = await hojeDoFinanceiro(quem);
    const conta = await acharFixa(quem, id);
    if (conta === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const mes = lerMesDoPagamento(campoDoCorpo(req, "mes"), hoje.slice(0, 7));
    const volta = lerVolta(campoDoCorpo(req, "volta"));
    const destino = destinoDaFixa(volta, mes);
    const digitado = lerDigitado(req);

    const valor = lerValorDigitado(digitado.valor);
    const forma = lerFormaDoCampo(digitado.forma);
    const data = lerDataDoCampo(digitado.data);
    if (!valor.ok || forma === null || !data.ok) {
      return paginaDaFixa(req, reply, {
        conta,
        mes,
        volta,
        hoje,
        digitado,
        status: 400,
        erros: {
          ...(valor.ok ? {} : { valor: valor.erro }),
          ...(forma === null ? { forma: MENSAGEM_DO_MOTIVO.forma } : {}),
          ...(data.ok ? {} : { data: data.erro }),
        },
      });
    }

    const r = await pagarContaFixa(quem, {
      contaFixaId: id,
      mes,
      valorCentavos: valor.centavos,
      forma,
      ...(data.data === undefined ? {} : { data: data.data }),
    });
    if (r.ok) {
      return voltarComAviso(reply, destino.caminho, "pago", destino.campos);
    }
    const calma = recusaCalma(r.motivo);
    if (calma !== null) {
      return voltarComAviso(reply, destino.caminho, calma, destino.campos);
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (ehBloqueio(r.motivo)) {
      return paginaDaFixa(req, reply, {
        conta,
        mes,
        volta,
        hoje,
        digitado,
        status: statusDoMotivo(r.motivo),
        bloqueio: r.motivo,
      });
    }
    return paginaDaFixa(req, reply, {
      conta,
      mes,
      volta,
      hoje,
      digitado,
      status: statusDoMotivo(r.motivo),
      erros: erroDoMotivo(r.motivo, anoDe(hoje)),
    });
  });

  // -------------------------------------------------------------------------------------------
  // Conta para pagar (R10 e R11)
  // -------------------------------------------------------------------------------------------

  function paginaDaAvulsa(
    req: FastifyRequest,
    reply: FastifyReply,
    c: {
      conta: ContaAvulsaLida;
      hoje: string;
      digitado: Digitado;
      erros?: ErrosDoFormulario;
      status?: number;
      bloqueio?: MotivoLancar | null;
    },
  ): FastifyReply {
    return paginaPaguei(req, reply, {
      titulo: `Paguei: ${c.conta.descricao}`,
      resumo: html`<p class="ax-nota">${comMaiuscula(textoDoVencimento(c.conta.vencimento, c.hoje))}.</p>`,
      hoje: c.hoje,
      acao: CAMINHO.pagarConta(c.conta.id),
      ocultos: [],
      digitado: c.digitado,
      hrefVoltar: CAMINHO.inicio,
      ...(c.erros === undefined ? {} : { erros: c.erros }),
      ...(c.status === undefined ? {} : { status: c.status }),
      ...(c.bloqueio ? { semFormulario: MENSAGEM_DO_MOTIVO[c.bloqueio] } : {}),
    });
  }

  app.get("/painel/financeiro/pagar/conta/:contaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const { hoje } = await hojeDoFinanceiro(quem);
    const conta = await acharAvulsa(quem, id);
    if (conta === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (conta.situacao === "paga") {
      return voltarComAviso(reply, CAMINHO.inicio, "ja_pago");
    }
    return paginaDaAvulsa(req, reply, {
      conta,
      hoje,
      digitado: { valor: centavosParaCampo(conta.valorCentavos), forma: "", data: "" },
      ...(conta.situacao === "cancelada"
        ? { bloqueio: "conta_cancelada" as const, status: 409 }
        : {}),
    });
  });

  app.post("/painel/financeiro/pagar/conta/:contaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const { hoje } = await hojeDoFinanceiro(quem);
    const conta = await acharAvulsa(quem, id);
    if (conta === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (conta.situacao === "paga") {
      return voltarComAviso(reply, CAMINHO.inicio, "ja_pago");
    }
    const digitado = lerDigitado(req);
    if (conta.situacao === "cancelada") {
      return paginaDaAvulsa(req, reply, {
        conta,
        hoje,
        digitado,
        status: 409,
        bloqueio: "conta_cancelada",
      });
    }

    const valor = lerValorDigitado(digitado.valor);
    const forma = lerFormaDoCampo(digitado.forma);
    const data = lerDataDoCampo(digitado.data);
    if (!valor.ok || forma === null || !data.ok) {
      return paginaDaAvulsa(req, reply, {
        conta,
        hoje,
        digitado,
        status: 400,
        erros: {
          ...(valor.ok ? {} : { valor: valor.erro }),
          ...(forma === null ? { forma: MENSAGEM_DO_MOTIVO.forma } : {}),
          ...(data.ok ? {} : { data: data.erro }),
        },
      });
    }

    const r = await pagarContaAvulsa(quem, {
      contaId: id,
      forma,
      valorCentavos: valor.centavos,
      ...(data.data === undefined ? {} : { data: data.data }),
    });
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.inicio, "pago");
    }
    const calma = recusaCalma(r.motivo);
    if (calma !== null) {
      return voltarComAviso(reply, CAMINHO.inicio, calma);
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (ehBloqueio(r.motivo)) {
      return paginaDaAvulsa(req, reply, {
        conta,
        hoje,
        digitado,
        status: statusDoMotivo(r.motivo),
        bloqueio: r.motivo,
      });
    }
    return paginaDaAvulsa(req, reply, {
      conta,
      hoje,
      digitado,
      status: statusDoMotivo(r.motivo),
      erros: erroDoMotivo(r.motivo, anoDe(hoje)),
    });
  });
}

/** A mensagem de uma recusa que não é de bloqueio, no campo certo (ou no alto da página). */
function erroDoMotivo(motivo: MotivoLancar, anoAtual: number): ErrosDoFormulario {
  const mensagem = mensagemDoMotivo(motivo, { anoAtual });
  const campo = campoDoMotivo(motivo);
  return campo === "valor" || campo === "forma" || campo === "data"
    ? { [campo]: mensagem }
    : { topo: mensagem };
}
