/**
 * Selo do pagamento na agenda e aviso antes de cancelar (B2a, PR E, etapa 1). Puro: sem banco, sem
 * rede. O que o banco sabe dos pagamentos de um atendimento vira o selo que a tela mostra e a frase
 * que o cancelamento diz antes de a pessoa confirmar.
 */
import type { StatusAgendamento } from "./agenda.ts";
import { formatarReais } from "./dinheiro.ts";
import type { EstadoDevolucao, MotivoDevolucao, SituacaoMp } from "./pagamento.ts";

/** O que o banco sabe dos pagamentos de um atendimento (o da cadeia de remarcações). Nulo = nunca teve cobrança. */
export interface FatosDoPagamento {
  readonly reservaAte: Date;
  readonly pagamentos: readonly PagamentoLido[]; // na ordem em que chegaram
}

export interface PagamentoLido {
  readonly mpPagamento: string;
  readonly situacao: SituacaoMp;
  readonly destino: "nenhum" | "confirmou" | "devolver";
  readonly valorCentavos: number;
  readonly devolvidoCentavos: number;
  readonly aprovadoEm: Date | null;
  readonly devolucao: {
    readonly estado: EstadoDevolucao;
    readonly motivo: MotivoDevolucao;
    readonly valorCentavos: number;
  } | null;
  /** A conta do MP que recebeu este pagamento está sem acesso ou desligada (só com devolução). */
  readonly contaParada?: true;
}

export type SituacaoDoSelo =
  | "pago"
  | "devolvido"
  | "devolvido_em_parte"
  | "contestado"
  | "devolucao_pendente"
  | "devolucao_feita"
  | "devolucao_falhou";

export interface SeloDoPagamento {
  readonly situacao: SituacaoDoSelo;
  readonly texto: string;
  /** O pagamento que confirmou; nulo nas de devolução e na de contestação sem pagamento que confirmou. */
  readonly confirmado: {
    readonly mpPagamento: string;
    readonly aprovadoEm: Date | null;
    readonly valorCentavos: number;
    readonly devolvidoCentavos: number;
    readonly restanteCentavos: number;
  } | null;
}

/** A situação que a pessoa viu ao abrir o horário (o que o cancelamento compara com a de agora). */
export type SituacaoVista = "confirmado" | "aguardando_pagamento" | "pago";

/** O pagamento de destino `confirmou` (há no máximo um), ou `null`. */
export function pagamentoQueConfirmou(fatos: FatosDoPagamento | null): PagamentoLido | null {
  return fatos?.pagamentos.find((p) => p.destino === "confirmou") ?? null;
}

/** O que o MP informa sobre uma devolução, quando já diz mais que o estado gravado; contestada não é falha. */
export type SituacaoDaDevolucao = "pendente" | "feita" | "falhou" | "contestada";

/** Os fatos de um pagamento que `situacaoDaDevolucao` lê (`PagamentoLido` já os cumpre). */
export interface FatosDaDevolucao {
  readonly situacao: SituacaoMp;
  readonly valorCentavos: number;
  readonly devolvidoCentavos: number;
  readonly devolucao: {
    readonly estado: EstadoDevolucao;
  } | null;
}

/**
 * A situação de uma devolução, na primeira regra que casar. Quando o MP já informou que o dinheiro
 * voltou (ou foi contestado), vale isso, e não o `falhou` gravado: sem isso a tela convidaria a
 * devolver de novo. Nulo: o pagamento não tem devolução.
 */
export function situacaoDaDevolucao(p: FatosDaDevolucao): SituacaoDaDevolucao | null {
  if (p.devolucao === null) {
    return null;
  }
  if (
    p.devolucao.estado === "feita" ||
    p.situacao === "refunded" ||
    p.devolvidoCentavos >= p.valorCentavos
  ) {
    return "feita";
  }
  // A contestação é do pagamento: o laço a grava nele antes de a tentativa falhar, e ela só sai
  // quando o MP a encerra. Sem isso a agenda e o cliente leriam "falhou", e a tela Pagamento diz
  // para não devolver por fora.
  if (p.situacao === "charged_back" || p.situacao === "in_mediation") {
    return "contestada";
  }
  return p.devolucao.estado;
}

/** Ordem em que as devoluções de um atendimento se resumem: a primeira que existir na lista vale. */
const ORDEM_DAS_DEVOLUCOES: readonly SituacaoDaDevolucao[] = [
  "contestada",
  "falhou",
  "pendente",
  "feita",
];

/**
 * O estado que o atendimento mostra quando tem várias devoluções: contestada ganha de falhou, que
 * ganha de pendente, que ganha de feita. Lista vazia: `null`.
 */
export function resumirSituacoes(
  situacoes: readonly SituacaoDaDevolucao[],
): SituacaoDaDevolucao | null {
  return ORDEM_DAS_DEVOLUCOES.find((s) => situacoes.includes(s)) ?? null;
}

/**
 * O selo do atendimento, na primeira regra que casar. Nulo: sem selo (sem cobrança, reserva ainda
 * não paga ou remarcação, que não tem cobrança própria).
 */
export function seloDoPagamento(
  status: StatusAgendamento,
  fatos: FatosDoPagamento | null,
): SeloDoPagamento | null {
  if (fatos === null || status === "proposto" || status === "remarcado") {
    return null;
  }
  const confirmou = pagamentoQueConfirmou(fatos);
  if (confirmou !== null) {
    // Em `refunded` o MP pode informar menos que o valor inteiro: o estorno é do valor todo.
    const devolvido =
      confirmou.situacao === "refunded" ? confirmou.valorCentavos : confirmou.devolvidoCentavos;
    const confirmado = {
      mpPagamento: confirmou.mpPagamento,
      aprovadoEm: confirmou.aprovadoEm,
      valorCentavos: confirmou.valorCentavos,
      devolvidoCentavos: devolvido,
      restanteCentavos: confirmou.valorCentavos - devolvido,
    };
    if (confirmou.situacao === "charged_back" || confirmou.situacao === "in_mediation") {
      return { situacao: "contestado", texto: "Pagamento contestado", confirmado };
    }
    if (confirmou.situacao === "refunded" || devolvido >= confirmou.valorCentavos) {
      return { situacao: "devolvido", texto: "Pago e devolvido", confirmado };
    }
    if (devolvido > 0) {
      return { situacao: "devolvido_em_parte", texto: "Pago, devolvido em parte", confirmado };
    }
    return { situacao: "pago", texto: "Pago pelo Mercado Pago", confirmado };
  }
  const situacoes = fatos.pagamentos.flatMap((p) => {
    const s = situacaoDaDevolucao(p);
    return s === null ? [] : [s];
  });
  switch (resumirSituacoes(situacoes)) {
    case "contestada":
      return { situacao: "contestado", texto: "Pagamento contestado", confirmado: null };
    case "pendente": {
      // Conta parada: a devolução não sai sozinha. A situação é a mesma; só o texto muda.
      const parada = fatos.pagamentos.some(
        (p) => p.contaParada === true && situacaoDaDevolucao(p) === "pendente",
      );
      return {
        situacao: "devolucao_pendente",
        texto: parada ? "Devolução parada" : "Devolução em andamento",
        confirmado: null,
      };
    }
    case "feita":
      return { situacao: "devolucao_feita", texto: "Valor devolvido", confirmado: null };
    case "falhou":
      return { situacao: "devolucao_falhou", texto: "Devolução falhou", confirmado: null };
    case null:
      return null;
  }
}

/** Aguardando pagamento se é proposto; pago se houve pagamento que confirmou; senão confirmado. */
export function situacaoDoHorario(
  status: StatusAgendamento,
  houvePagamento: boolean,
): SituacaoVista {
  if (status === "proposto") {
    return "aguardando_pagamento";
  }
  return houvePagamento ? "pago" : "confirmado";
}

/** A situação vinda de fora (formulário, JSON): só os três textos exatos. Outro valor: `null`. */
export function lerSituacaoVista(valor: unknown): SituacaoVista | null {
  if (valor === "confirmado" || valor === "aguardando_pagamento" || valor === "pago") {
    return valor;
  }
  return null;
}

/**
 * O que dizer antes de cancelar: o texto só para proposto e confirmado, e só quando há o que dizer
 * (pago, devolvido, devolvido em parte ou contestado). Nulo nos outros casos.
 */
export function avisoAoCancelar(
  status: StatusAgendamento,
  fatos: FatosDoPagamento | null,
): string | null {
  if (status === "proposto") {
    return "Esta reserva ainda espera o pagamento. Se o cliente pagar depois, o valor volta para ele sozinho.";
  }
  if (status !== "confirmado") {
    return null;
  }
  const selo = seloDoPagamento(status, fatos);
  if (selo === null || selo.confirmado === null) {
    return null;
  }
  const { valorCentavos, devolvidoCentavos, restanteCentavos } = selo.confirmado;
  switch (selo.situacao) {
    case "pago":
      return `Este atendimento já foi pago pelo Mercado Pago (${formatarReais(valorCentavos)}). Cancelar não devolve o dinheiro: combine a devolução com o cliente.`;
    case "devolvido":
      return `Este atendimento foi pago pelo Mercado Pago e o valor (${formatarReais(valorCentavos)}) já foi devolvido. Cancelar não mexe em dinheiro.`;
    case "devolvido_em_parte":
      return `Foram pagos ${formatarReais(valorCentavos)} e ${formatarReais(devolvidoCentavos)} já foram devolvidos. Cancelar não devolve os ${formatarReais(restanteCentavos)} restantes: combine com o cliente.`;
    case "contestado":
      return "O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Cancelar não muda a contestação.";
    default:
      return null;
  }
}
