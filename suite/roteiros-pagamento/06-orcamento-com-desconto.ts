import type { Roteiro } from "../tipos.ts";
import { Falhas, linkUmaVez, reservaUnica, SIM_MARCAR, verificacaoDePagamento } from "./comum.ts";

/** R$ 45,00: 10 % de R$ 50,00 (o Corte), com a conta feita à mão aqui e conferida no teste. */
export const CORTE_COM_DESCONTO_CENTAVOS = 4500;

export const roteiro: Roteiro = {
  nome: "pag-06-orcamento-com-desconto",
  titulo: "Desconto de 10 % aceito, reserva pelo valor com desconto",
  mundo: "orcamentos",
  pagamento: true,
  passos: (ctx) => [
    {
      cliente:
        "Oi! Meu nome é Marina Souza. Quero marcar um corte com a Ju. Faz 10% de desconto se eu pagar no Pix?",
    },
    { cliente: "Aceito." },
    // O roteiro pede a profissional por nome: a secretária perguntava "Ju ou Rô?" e a resposta nunca vinha.
    { cliente: `Pode ser com a Ju, ${ctx.dia(2).rotulo} às 10h.` },
    { cliente: SIM_MARCAR },
    { cliente: "Sim, pode confirmar.", soSeAindaNaoReservou: true },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    f.se(!reservaUnica(r, CORTE_COM_DESCONTO_CENTAVOS), "reserva_ou_cobranca_sem_o_desconto");
    f.se(!linkUmaVez(r), "link_nao_aparece_uma_vez");
    return f.lista;
  },
};
