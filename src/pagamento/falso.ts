import { createHash } from "node:crypto";
import type { AmbienteMp, PagamentoRecebido } from "../dominio/pagamento.ts";
import {
  type CodigoErroMp,
  type ContaMp,
  type CredencialMp,
  ErroMercadoPago,
  type PedidoDeCheckout,
  type ProvedorPagamento,
} from "./provedor.ts";

/**
 * Mercado Pago falso, em memória, para os testes e para o desenvolvimento (`MERCADO_PAGO_MODO=falso`,
 * nunca em produção). Mesma porta do adaptador real. `controle` prepara cada cenário: aprovar, atrasar,
 * repetir, perder a resposta, recusar devolução, revogar conta.
 */

const CONTA_PADRAO = "1234567890";
const VALIDADE_CREDENCIAL_S = 180 * 24 * 60 * 60;
const URL_DO_CHECKOUT = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=";
const PRIMEIRO_ID_DE_PAGAMENTO = 10_000_000;
const ID_PAGAMENTO = /^\d{1,20}$/;

export type NomeFuncaoMp = keyof ProvedorPagamento;
type NomeRespostaPerdida = "criarCheckout" | "renovar" | "devolver";

export interface RegistroCheckoutFalso {
  readonly id: string;
  readonly url: string;
  readonly mpUsuario: string;
  readonly chaveIdempotencia: string;
  readonly pedido: PedidoDeCheckout;
}

export interface RegistroDevolucaoFalsa {
  readonly id: string;
  readonly mpPagamento: string;
  readonly chaveIdempotencia: string;
  readonly situacao: "aprovada";
}

export interface ControleMpFalso {
  /** Cria a conta do vendedor (se já existe, não faz nada). */
  criarConta(mpUsuario: string): void;
  /** Código de uso único, preso ao desafio PKCE: só troca quem tem o verificador certo. */
  codigoPara(mpUsuario: string, desafio: string): string;
  /** Uma credencial pronta, sem passar pelo código. */
  credencial(mpUsuario: string): CredencialMp;
  /** O acesso passa a dar `sem_acesso`. */
  revogar(acesso: string): void;
  /** A chave de renovação passa a dar `recusado`. */
  revogarRenovacao(renovacao: string): void;
  /** Cria um pagamento aprovado do checkout com essa referência; devolve o id (só dígitos). */
  pagar(referencia: string, extra?: Partial<PagamentoRecebido>): string;
  mudar(mpPagamento: string, mudanca: Partial<PagamentoRecebido>): void;
  /** Some da busca por referência; a consulta pelo id continua achando. */
  esconderDaBusca(mpPagamento: string): void;
  /** O que `consultarConta` diz desta conta. Sem configurar: nome, apelido e e-mail nulos. */
  definirConta(
    mpUsuario: string,
    dados: {
      readonly nome?: string | null;
      readonly apelido?: string | null;
      readonly email?: string | null;
    },
  ): void;
  /** `consultarConta` falha com este código (as outras chamadas seguem). `null` = não falha. */
  falhaDaConta: CodigoErroMp | null;
  /** `consultarConta` devolve este número no lugar do verdadeiro. `null` = o verdadeiro. */
  outroIdDaConta: string | null;
  readonly checkouts: RegistroCheckoutFalso[];
  readonly devolucoes: RegistroDevolucaoFalsa[];
  /** Devolução recusada por falta de saldo; nada fica registrado. */
  semSaldo: boolean;
  /** Das próximas n respostas, a chamada acontece e a resposta se perde (vira `prazo`). */
  readonly perderRespostas: Record<NomeRespostaPerdida, number>;
  /** Tudo lança `sem_rede`. */
  fora: boolean;
  /** Atraso em milissegundos antes de cada chamada; cancela com o sinal. */
  demora: number;
  readonly chamadas: Record<NomeFuncaoMp, number>;
}

export type MercadoPagoFalso = ProvedorPagamento & { readonly controle: ControleMpFalso };

interface ContaFalsa {
  credenciais: number;
  codigos: number;
}

interface AcessoFalso {
  readonly conta: string;
  revogado: boolean;
}

interface DadosDaContaFalsa {
  readonly nome: string | null;
  readonly apelido: string | null;
  readonly email: string | null;
}

const SEM_DADOS_DA_CONTA: DadosDaContaFalsa = { nome: null, apelido: null, email: null };

interface RenovacaoFalsa {
  readonly conta: string;
  usada: boolean;
  revogada: boolean;
}

interface CodigoFalso {
  readonly conta: string;
  readonly desafio: string;
  usado: boolean;
}

function desafioDe(verificador: string): string {
  return createHash("sha256").update(verificador).digest("base64url");
}

function esperar(ms: number, sinal?: AbortSignal): Promise<void> {
  return new Promise((resolver, rejeitar) => {
    if (sinal?.aborted) {
      rejeitar(new ErroMercadoPago("prazo"));
      return;
    }
    const relogio = setTimeout(() => {
      sinal?.removeEventListener("abort", aoCancelar);
      resolver();
    }, ms);
    const aoCancelar = (): void => {
      clearTimeout(relogio);
      rejeitar(new ErroMercadoPago("prazo"));
    };
    sinal?.addEventListener("abort", aoCancelar, { once: true });
  });
}

export function criarMercadoPagoFalso({
  ambiente = "teste",
}: {
  ambiente?: AmbienteMp;
} = {}): MercadoPagoFalso {
  const contas = new Map<string, ContaFalsa>();
  const dadosDasContas = new Map<string, DadosDaContaFalsa>();
  const acessos = new Map<string, AcessoFalso>();
  const renovacoes = new Map<string, RenovacaoFalsa>();
  const codigos = new Map<string, CodigoFalso>();
  const pagamentos = new Map<string, PagamentoRecebido>();
  const escondidos = new Set<string>();
  const checkouts: RegistroCheckoutFalso[] = [];
  const porChaveCheckout = new Map<string, RegistroCheckoutFalso>();
  const devolucoes: RegistroDevolucaoFalsa[] = [];
  const porChaveDevolucao = new Map<string, RegistroDevolucaoFalsa>();

  const controle: ControleMpFalso = {
    criarConta(mpUsuario) {
      garantirConta(mpUsuario);
    },
    codigoPara(mpUsuario, desafio) {
      return novoCodigo(mpUsuario, desafio);
    },
    credencial(mpUsuario) {
      return novaCredencial(mpUsuario);
    },
    revogar(acesso) {
      const registro = acessos.get(acesso);
      if (!registro) {
        throw new Error("acesso desconhecido");
      }
      registro.revogado = true;
    },
    revogarRenovacao(renovacao) {
      const registro = renovacoes.get(renovacao);
      if (!registro) {
        throw new Error("renovação desconhecida");
      }
      registro.revogada = true;
    },
    pagar(referencia, extra) {
      const checkout = checkouts.find((c) => c.pedido.referencia === referencia);
      if (!checkout) {
        throw new Error("sem checkout para esta referência");
      }
      const pagamento: PagamentoRecebido = {
        mpPagamento: String(PRIMEIRO_ID_DE_PAGAMENTO + pagamentos.size + 1),
        referencia,
        recebedor: checkout.mpUsuario,
        ambiente,
        moeda: "BRL",
        situacao: "approved",
        valorCentavos: checkout.pedido.valorCentavos,
        devolvidoCentavos: 0,
        taxaCentavos: null,
        liquidoCentavos: null,
        aprovadoEm: new Date(),
        ...extra,
      };
      pagamentos.set(pagamento.mpPagamento, pagamento);
      return pagamento.mpPagamento;
    },
    mudar(mpPagamento, mudanca) {
      const atual = pagamentos.get(mpPagamento);
      if (!atual) {
        throw new Error("pagamento desconhecido");
      }
      pagamentos.set(mpPagamento, { ...atual, ...mudanca });
    },
    esconderDaBusca(mpPagamento) {
      escondidos.add(mpPagamento);
    },
    definirConta(mpUsuario, dados) {
      garantirConta(mpUsuario);
      dadosDasContas.set(mpUsuario, {
        nome: dados.nome ?? null,
        apelido: dados.apelido ?? null,
        email: dados.email ?? null,
      });
    },
    falhaDaConta: null,
    outroIdDaConta: null,
    checkouts,
    devolucoes,
    semSaldo: false,
    perderRespostas: { criarCheckout: 0, renovar: 0, devolver: 0 },
    fora: false,
    demora: 0,
    chamadas: {
      urlDeAutorizacao: 0,
      trocarCodigo: 0,
      renovar: 0,
      consultarConta: 0,
      criarCheckout: 0,
      consultarPagamento: 0,
      buscarPorReferencia: 0,
      devolver: 0,
    },
  };

  function garantirConta(mpUsuario: string): ContaFalsa {
    let conta = contas.get(mpUsuario);
    if (!conta) {
      conta = { credenciais: 0, codigos: 0 };
      contas.set(mpUsuario, conta);
    }
    return conta;
  }

  function novaCredencial(mpUsuario: string): CredencialMp {
    const conta = garantirConta(mpUsuario);
    conta.credenciais += 1;
    const n = conta.credenciais;
    const acesso = `falso-acesso-${mpUsuario}-${n}`;
    const renovacao = `falso-renovacao-${mpUsuario}-${n}`;
    acessos.set(acesso, { conta: mpUsuario, revogado: false });
    renovacoes.set(renovacao, { conta: mpUsuario, usada: false, revogada: false });
    return {
      mpUsuario,
      ambiente,
      acesso,
      renovacao,
      expiraEmSegundos: VALIDADE_CREDENCIAL_S,
    };
  }

  function novoCodigo(mpUsuario: string, desafio: string): string {
    const conta = garantirConta(mpUsuario);
    conta.codigos += 1;
    const codigo = `falso-codigo-${mpUsuario}-${conta.codigos}`;
    codigos.set(codigo, { conta: mpUsuario, desafio, usado: false });
    return codigo;
  }

  function contaDoAcesso(acesso: string): string {
    const registro = acessos.get(acesso);
    if (!registro || registro.revogado) {
      throw new ErroMercadoPago("sem_acesso");
    }
    return registro.conta;
  }

  async function entrar(nome: NomeFuncaoMp, sinal?: AbortSignal): Promise<void> {
    controle.chamadas[nome] += 1;
    if (controle.fora) {
      throw new ErroMercadoPago("sem_rede");
    }
    if (controle.demora > 0) {
      await esperar(controle.demora, sinal);
    }
  }

  /** A chamada já aconteceu; a resposta é que se perde. */
  function perderSeMandado(nome: NomeRespostaPerdida): void {
    if (controle.perderRespostas[nome] > 0) {
      controle.perderRespostas[nome] -= 1;
      throw new ErroMercadoPago("prazo");
    }
  }

  return {
    controle,

    urlDeAutorizacao({ estado, desafio, volta }) {
      controle.chamadas.urlDeAutorizacao += 1;
      const codigo = novoCodigo(CONTA_PADRAO, desafio);
      return `${volta}?code=${codigo}&state=${encodeURIComponent(estado)}`;
    },

    async trocarCodigo({ codigo, verificador }, sinal) {
      await entrar("trocarCodigo", sinal);
      const registro = codigos.get(codigo);
      if (!registro || registro.usado || desafioDe(verificador) !== registro.desafio) {
        throw new ErroMercadoPago("recusado");
      }
      registro.usado = true;
      return novaCredencial(registro.conta);
    },

    async renovar({ renovacao }, sinal) {
      await entrar("renovar", sinal);
      const registro = renovacoes.get(renovacao);
      if (!registro || registro.usada || registro.revogada) {
        throw new ErroMercadoPago("recusado");
      }
      // A chave usada morre, mas o acesso anterior continua valendo até ser revogado.
      registro.usada = true;
      const nova = novaCredencial(registro.conta);
      perderSeMandado("renovar");
      return nova;
    },

    async consultarConta(acesso, sinal) {
      await entrar("consultarConta", sinal);
      const conta = contaDoAcesso(acesso);
      if (controle.falhaDaConta !== null) {
        throw new ErroMercadoPago(controle.falhaDaConta);
      }
      const dados = dadosDasContas.get(conta) ?? SEM_DADOS_DA_CONTA;
      return {
        mpUsuario: controle.outroIdDaConta ?? conta,
        nome: dados.nome,
        apelido: dados.apelido,
        email: dados.email,
      } satisfies ContaMp;
    },

    async criarCheckout(acesso, p, sinal) {
      await entrar("criarCheckout", sinal);
      const conta = contaDoAcesso(acesso);
      let registro = porChaveCheckout.get(p.chaveIdempotencia);
      if (!registro) {
        const id = `falso-pref-${checkouts.length + 1}`;
        registro = {
          id,
          url: `${URL_DO_CHECKOUT}${id}`,
          mpUsuario: conta,
          chaveIdempotencia: p.chaveIdempotencia,
          pedido: { ...p },
        };
        checkouts.push(registro);
        porChaveCheckout.set(p.chaveIdempotencia, registro);
      }
      perderSeMandado("criarCheckout");
      return { id: registro.id, url: registro.url };
    },

    async consultarPagamento(acesso, mpPagamento, sinal) {
      await entrar("consultarPagamento", sinal);
      if (!ID_PAGAMENTO.test(mpPagamento)) {
        throw new ErroMercadoPago("resposta_invalida");
      }
      const conta = contaDoAcesso(acesso);
      const pagamento = pagamentos.get(mpPagamento);
      if (!pagamento || pagamento.recebedor !== conta) {
        return null;
      }
      return { ...pagamento };
    },

    async buscarPorReferencia(acesso, referencia, sinal) {
      await entrar("buscarPorReferencia", sinal);
      const conta = contaDoAcesso(acesso);
      // O MP devolve do mais novo para o mais antigo (criteria=desc).
      const achados = [...pagamentos.values()]
        .filter(
          (p) =>
            p.recebedor === conta && p.referencia === referencia && !escondidos.has(p.mpPagamento),
        )
        .reverse()
        .map((p) => ({ ...p }));
      return { pagamentos: achados, invalidos: 0 };
    },

    async devolver(acesso, { mpPagamento, chaveIdempotencia }, sinal) {
      await entrar("devolver", sinal);
      const conta = contaDoAcesso(acesso);
      const anterior = porChaveDevolucao.get(chaveIdempotencia);
      let resultado: { id: string; situacao: "aprovada" };
      if (anterior) {
        resultado = { id: anterior.id, situacao: anterior.situacao };
      } else {
        const pagamento = pagamentos.get(mpPagamento);
        if (
          controle.semSaldo ||
          !pagamento ||
          pagamento.recebedor !== conta ||
          pagamento.situacao !== "approved"
        ) {
          throw new ErroMercadoPago("recusado");
        }
        // Só dígitos, como o MP: o banco aceita `mp_devolucao` só como número.
        const registro: RegistroDevolucaoFalsa = {
          id: String(20_000_000 + devolucoes.length + 1),
          mpPagamento,
          chaveIdempotencia,
          situacao: "aprovada",
        };
        devolucoes.push(registro);
        porChaveDevolucao.set(chaveIdempotencia, registro);
        pagamentos.set(mpPagamento, {
          ...pagamento,
          situacao: "refunded",
          devolvidoCentavos: pagamento.valorCentavos,
        });
        resultado = { id: registro.id, situacao: registro.situacao };
      }
      perderSeMandado("devolver");
      return resultado;
    },
  };
}
