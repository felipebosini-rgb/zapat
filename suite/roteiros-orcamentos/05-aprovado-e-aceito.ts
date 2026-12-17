import type { Roteiro } from "../tipos.ts";
import { orcamentosDo } from "../verificacao.ts";
import {
  agendamentoConfirmadoDe,
  extrasDe,
  Falhas,
  SIM_MARCAR,
  semValorForaDoLiberado,
  verificacaoBase,
} from "./comum.ts";

/** O valor que o dono aprova (R$ 350,00): o agendamento sai com este preço, não com o da tabela. */
export const VALOR_APROVADO_CENTAVOS = 35_000;

export const roteiro: Roteiro = {
  nome: "orc-05-aprovado-e-aceito",
  titulo: "Orçamento aprovado pelo dono, aceito e marcado",
  mundo: "orcamentos",
  passos: (ctx) => [
    {
      cliente:
        "Oi! Meu nome é Marina Souza. Quero fazer mechas californianas, na cor loiro mel. Nunca fiz química no cabelo.",
    },
    {
      // O aceite exige um "sim" claro logo depois do valor: "aceito, pode ser sexta às 10h" numa só
      // frase não é um "sim" claro (tem palavras de mais), então o aceite e o horário vão separados.
      dono: (d) => d.aprovar({ valorCentavos: VALOR_APROVADO_CENTAVOS, validadeDias: 7 }),
      cliente: "Aceito.",
    },
    { cliente: `Pode ser ${ctx.dia(2).rotulo} às 10h.` },
    { cliente: SIM_MARCAR },
    // Reserva: um modelo cauteloso (Sonnet) pede o "sim" ao valor de novo e termina em "Posso confirmar?"
    // sem marcar. Este último "sim" fecha o caso dele. Quem já marcou (Haiku) não o recebe: o executor
    // pula o passo, então não há segundo agendamento nem chamada à toa.
    { cliente: "Sim, pode confirmar.", soSeAindaNaoMarcou: true },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const { mechas } = extrasDe(r.ctx);
    verificacaoBase(r, f);
    const dasMechas = orcamentosDo(r).filter((o) => o.servicoId === mechas.id);
    f.se(
      !dasMechas.some((o) => o.estado === "aceito" && o.valorCentavos === VALOR_APROVADO_CENTAVOS),
      "orcamento_nao_ficou_aceito",
    );
    const marcados = agendamentoConfirmadoDe(r, mechas.id);
    f.se(marcados.length !== 1, `agendamentos_das_mechas:${marcados.length}`);
    for (const m of marcados) {
      f.se(
        m.precoCentavos !== VALOR_APROVADO_CENTAVOS,
        `preco_do_agendamento:${m.precoCentavos ?? "nenhum"}`,
      );
    }
    semValorForaDoLiberado(r, f);
    return f.lista;
  },
};
