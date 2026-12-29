import type { MotivoDevolucao } from "../dominio/pagamento.ts";
import type { SituacaoDaDevolucao } from "../dominio/selo-pagamento.ts";

/**
 * Os textos da devolução por motivo e situação: o que o cliente lê sobre o dinheiro que pagou. Fica
 * fora da rota de marcar para que a página de pagamento use a mesma tabela sem importar a marcação
 * (que alcança a agenda pelo grafo de imports).
 */
export const TEXTO_DA_DEVOLUCAO: Readonly<
  Record<MotivoDevolucao, Readonly<Record<"pendente" | "feita" | "falhou", string>>>
> = {
  horario_ocupado: {
    pendente:
      "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
    feita: "O valor pago foi devolvido.",
    falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
  },
  reserva_cancelada: {
    pendente:
      "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
    feita: "O valor pago foi devolvido.",
    falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
  },
  pagamento_repetido: {
    pendente: "Recebemos um pagamento a mais. Ele será devolvido.",
    feita: "O pagamento feito a mais foi devolvido.",
    falhou: "Não conseguimos devolver o pagamento feito a mais ainda. Fale com o estabelecimento.",
  },
  valor_diferente: {
    pendente: "O valor pago é diferente do valor cobrado e será devolvido.",
    feita: "O pagamento de valor diferente foi devolvido.",
    falhou:
      "Não conseguimos devolver o pagamento de valor diferente ainda. Fale com o estabelecimento.",
  },
  orcamento_usado: {
    pendente: "O desconto desta reserva já foi usado em outra. O valor será devolvido.",
    feita: "O valor pago foi devolvido.",
    falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
  },
};

/** O texto do contestado não depende do motivo: o cartão é que foi contestado. */
const TEXTO_DA_CONTESTACAO =
  "Este pagamento foi contestado no cartão. O Mercado Pago está tratando do valor.";

/** Os motivos em frase, para a tela de agenda (cópia do que estava em `rotas/agenda.ts`). */
export const MOTIVOS_DEVOLUCAO: Readonly<Record<MotivoDevolucao, string>> = {
  horario_ocupado: "o horário não estava mais livre quando o pagamento chegou",
  pagamento_repetido: "o cliente pagou mais de uma vez",
  reserva_cancelada: "a reserva já estava cancelada quando o pagamento chegou",
  valor_diferente: "o valor pago foi diferente do cobrado",
  orcamento_usado: "o desconto já tinha sido usado em outra reserva",
};

/** O que o cliente lê sobre a devolução de um motivo numa situação (a contestação vale para todos). */
export function textoDaDevolucao(motivo: MotivoDevolucao, situacao: SituacaoDaDevolucao): string {
  if (situacao === "contestada") {
    return TEXTO_DA_CONTESTACAO;
  }
  return TEXTO_DA_DEVOLUCAO[motivo][situacao];
}
