import { type ConfigAmbienteSecretaria, lerConfigSecretaria } from "../../src/config.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import type { Respostas } from "../../src/db/respostas.ts";
import { criarSecretariaAgenda, type SecretariaAgenda } from "../../src/db/secretaria-agenda.ts";
import type { SecretariaConversas } from "../../src/db/secretaria-conversas.ts";
import type { SecretariaOrcamentos } from "../../src/db/secretaria-orcamentos.ts";
import type { AmbienteMp } from "../../src/dominio/pagamento.ts";
import type { Canal } from "../../src/dominio/secretaria.ts";
import type { MercadoPagoFalso } from "../../src/pagamento/falso.ts";
import type { Secretaria as SecretariaDoCanal } from "../../src/secretaria/canal.ts";
import {
  criarSecretaria,
  type MensagemRecebida,
  type ResultadoReceber,
} from "../../src/secretaria/canal.ts";
import type { CobrancaDaConversa } from "../../src/secretaria/cobranca.ts";
import type { PedidoModelo } from "../../src/secretaria/modelo.ts";
import { type Ambiente, sp } from "./agenda.ts";
import {
  criarModeloFalso,
  ferramenta,
  type ModeloFalso,
  type Passo,
  texto,
  ultimoResultado,
} from "./modelo-falso.ts";
import { donoQuery, type Mundo } from "./pagamento.ts";
import {
  type LogCapturado,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./pagamento-online.ts";
import { secretariaDe, telefoneReal, telefoneTeste } from "./secretaria.ts";

/**
 * A conversa completa da cobrança (B1, PR C2, etapa 2b): a secretária montada como a `main` monta, com
 * o modelo falso, o banco de verdade e o Mercado Pago falso. Cada teste escolhe o que muda (cobrança
 * ou não, canal, preços, falhas injetadas) e lê o que a conversa fez: as saídas, os pedidos ao
 * modelo e os logs.
 */

/** O relógio dos testes de tempo: `salto` soma milissegundos ao relógio real (o turno tem 150 s). */
export interface RelogioDeTeste {
  salto: number;
  agora(): number;
}

export function relogioDeTeste(): RelogioDeTeste {
  const r: RelogioDeTeste = {
    salto: 0,
    agora: () => Date.now() + r.salto,
  };
  return r;
}

/** As opções de montagem: tudo opcional, padrão = conta de produção, canal WhatsApp, cobrança ligada. */
export interface OpcoesConversaCobranca {
  /** Com cobrança (padrão) ou sem a opção `cobranca` (a conversa de hoje). */
  readonly comCobranca?: boolean;
  readonly canal?: Canal;
  readonly telefone?: string;
  /** Conta da cobrança e da agenda (padrão `producao`, a do teste de produção). */
  readonly ambiente?: AmbienteMp;
  readonly informarPrecos?: boolean;
  readonly informacoesNegocio?: string;
  /** A situação da secretária (ligada e com o mínimo). Padrão: atende. */
  readonly situacao?: () => Promise<{ readonly atende: boolean }>;
  readonly relogio?: () => number;
  /** Troca o banco de conversas, a cobrança ou o log, por uma versão que falha quando o teste manda. */
  readonly envolver?: {
    readonly conversas?: (c: SecretariaConversas) => SecretariaConversas;
    readonly cobranca?: (c: CobrancaDaConversa) => CobrancaDaConversa;
  };
  /** O mesmo Mercado Pago falso para vários passos do teste (padrão: um novo). */
  readonly mp?: MercadoPagoFalso;
  /** Liga a conta com chave no falso (padrão). `false`: o teste já ligou (com `ligarComChave`). */
  readonly ligar?: boolean;
  readonly respostas?: Respostas;
  readonly orcamentos?: SecretariaOrcamentos;
  readonly config?: ConfigAmbienteSecretaria;
}

/** A conversa montada: o que o teste manda e o que ela fez. */
export interface ConversaMontada {
  readonly modelo: ModeloFalso;
  /** Tudo o que a secretária entregou ao canal, na ordem (texto completo de cada mensagem). */
  readonly saidas: string[];
  /** O log da secretária e o do pagamento (o mesmo tipo de linha; C2-4 varre os dois). */
  readonly log: LogCapturado;
  readonly logPagamento: LogCapturado;
  readonly mp: MercadoPagoFalso;
  /** A cobrança da conversa como a secretária a recebeu (pode estar envolvida pelo teste). */
  readonly cobranca: CobrancaDaConversa | undefined;
  readonly agenda: SecretariaAgenda;
  readonly conversas: SecretariaConversas;
  /** A secretária do canal (a montada aqui, com o modelo falso), não a do helper de secretaria. */
  readonly secretaria: SecretariaDoCanal;
  /** Manda uma mensagem do cliente (do telefone da conversa, ou do dado). */
  readonly enviar: (t: string, telefone?: string) => Promise<ResultadoReceber>;
  /** O telefone da conversa (o do canal dado, ou o padrão do canal). */
  readonly telefone: string;
}

/** O id da proposta que a ferramenta devolveu (o último `proposta_id` do histórico do pedido). */
export function propostaDoPedido(pedido: PedidoModelo): string {
  let id = "";
  for (const mensagem of pedido.mensagens) {
    for (const bloco of mensagem.blocos) {
      if (bloco.type !== "tool_result" || typeof bloco.content !== "string") {
        continue;
      }
      try {
        const lido = JSON.parse(bloco.content) as { proposta_id?: unknown };
        if (typeof lido.proposta_id === "string") {
          id = lido.proposta_id;
        }
      } catch {
        // Resultado que não é JSON não traz proposta.
      }
    }
  }
  return id;
}

/** O roteiro de um "sim": propõe o serviço, mostra o resumo e, depois do sim, confirma. */
export function roteiroDaReserva(
  m: Mundo,
  dia: string,
  o: { readonly servico?: string; readonly hora: string; readonly nome?: string },
): { turno1: Passo[]; turno2: Passo[] } {
  return {
    turno1: [
      ferramenta("propor_agendamento", {
        servico_id: o.servico ?? m.servicoPago,
        profissional_id: m.profissional,
        inicio: sp(dia, o.hora).toISOString(),
        nome_cliente: o.nome ?? "Maria da Silva",
      }),
      (pedido) => texto(`Posso confirmar? ${ultimoResultado(pedido).resumo}`),
    ],
    turno2: [
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(pedido) }),
    ],
  };
}

/**
 * Monta a conversa: a secretária com o modelo falso (`roteiro`), o banco de verdade e o Mercado Pago
 * falso ligado à empresa do `m`. Sem `comCobranca: false`, a secretária é a de hoje (sem a opção).
 */
export async function montarConversa(
  a: Ambiente,
  m: Mundo,
  roteiro: readonly Passo[],
  o: OpcoesConversaCobranca = {},
): Promise<ConversaMontada> {
  const comCobranca = o.comCobranca ?? true;
  const canal: Canal = o.canal ?? "whatsapp";
  const telefone = o.telefone ?? (canal === "simulador" ? telefoneTeste(1) : telefoneReal(1));
  const ambiente: AmbienteMp = o.ambiente ?? "producao";
  const s = secretariaDe(a);
  await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
    nomeAtendente: "Ana",
    tom: "informal",
    informarPrecos: o.informarPrecos ?? true,
    informacoesNegocio: o.informacoesNegocio ?? "Atendemos de segunda a sábado. Aceitamos Pix.",
  });
  const mp = o.mp ?? mpFalsoDeProducao();
  if (o.ligar !== false) {
    await ligarComChave(a, mp, m.empresa);
  }
  const log = logCapturado();
  const logPagamento = logCapturado();
  const pagamento = pagamentoOnlineDeTeste(a, mp, logPagamento, undefined, undefined, ambiente);
  const cobrancaBase: CobrancaDaConversa = {
    ambiente,
    abrirPagamento: pagamento.abrirPagamento,
    adiantarConferencia: pagamento.adiantarConferencia,
    enderecoDaPagina: pagamento.enderecoDaPagina,
  };
  const cobranca =
    o.envolver?.cobranca === undefined ? cobrancaBase : o.envolver.cobranca(cobrancaBase);
  const conversasBase = s.conversas;
  const conversas =
    o.envolver?.conversas === undefined ? conversasBase : o.envolver.conversas(conversasBase);
  const agenda: SecretariaAgenda = comCobranca
    ? criarSecretariaAgenda({
        comEmpresa: a.comEmpresa,
        cofre: obterCofre(),
        cobranca: { ambiente },
      })
    : s.agenda;
  const modelo = criarModeloFalso(roteiro);
  const saidas: string[] = [];
  const secretaria = criarSecretaria({
    modelo,
    saida: {
      entregar: async (_conversaId, t) => {
        saidas.push(t);
      },
    },
    config: o.config ?? lerConfigSecretaria({}),
    conversas,
    agenda,
    configEmpresa: s.config,
    log,
    // Conta real no WhatsApp (canal `whatsapp`): o simulador é conversa de teste e não abre cobrança.
    situacao: o.situacao ?? (async () => ({ atende: true })),
    relogio: o.relogio ?? (() => Date.now()),
    ...(comCobranca ? { cobranca } : {}),
    ...(o.respostas === undefined ? {} : { respostas: o.respostas }),
    ...(o.orcamentos === undefined ? {} : { orcamentos: o.orcamentos }),
  });
  const enviar = (t: string, dono?: string): Promise<ResultadoReceber> => {
    const mensagem: MensagemRecebida = {
      empresaId: m.empresa,
      canal,
      telefone: dono ?? telefone,
      texto: t,
    };
    return secretaria.receber(mensagem);
  };
  return {
    modelo,
    saidas,
    log,
    logPagamento,
    mp,
    cobranca: comCobranca ? cobranca : undefined,
    agenda,
    conversas,
    secretaria,
    enviar,
    telefone,
  };
}

/** A reserva do horário dado no dia, como o banco a tem (lida como dono). `null` se não há agendamento. */
export interface ReservaNoBanco {
  readonly agendamentoId: string;
  readonly status: string;
  readonly cobrancaId: string;
  readonly estado: string;
  readonly referencia: string;
  readonly valorCentavos: number;
  /** "HH:MM" do fim da reserva, no fuso da empresa: é o que o texto mostra. */
  readonly rotulo: string;
  /** Quantas cobranças o agendamento tem (o teste confere que é exatamente uma). */
  readonly cobrancas: number;
}

export async function reservaDoHorario(
  a: Ambiente,
  m: Mundo,
  dia: string,
  hora: string,
): Promise<ReservaNoBanco | null> {
  const linhas = await donoQuery<{
    agendamento_id: string;
    status: string;
    cobranca_id: string | null;
    estado: string | null;
    referencia: string | null;
    valor_centavos: number | null;
    rotulo: string | null;
    cobrancas: number;
  }>(
    a,
    `SELECT ag.id AS agendamento_id, ag.status, c.id AS cobranca_id, c.estado, c.referencia,
            c.valor_centavos, to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'HH24:MI') AS rotulo,
            (SELECT count(*)::int FROM public.cobrancas x WHERE x.agendamento_id = ag.id) AS cobrancas
       FROM public.agendamentos ag
       JOIN public.empresas e ON e.id = ag.empresa_id
       LEFT JOIN public.cobrancas c ON c.agendamento_id = ag.id
      WHERE ag.empresa_id = $1 AND lower(ag.periodo) = $2::timestamptz
      ORDER BY ag.criado_em DESC
      LIMIT 1`,
    [m.empresa, sp(dia, hora).toISOString()],
    m.empresa,
  );
  const l = linhas[0];
  if (l === undefined) {
    return null;
  }
  return {
    agendamentoId: l.agendamento_id,
    status: l.status,
    cobrancaId: l.cobranca_id ?? "",
    estado: l.estado ?? "",
    referencia: l.referencia ?? "",
    valorCentavos: l.valor_centavos ?? 0,
    rotulo: l.rotulo ?? "",
    cobrancas: l.cobrancas,
  };
}
