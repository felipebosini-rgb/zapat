import type { MotivoDevolucao } from "../dominio/pagamento.ts";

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
