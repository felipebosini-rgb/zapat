import { LIMITE_PROPOSTOS_POR_CLIENTE } from "../../src/dominio/pagamento.ts";
import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import {
  Falhas,
  horaDeSP,
  reservarCorte,
  reservasDoCliente,
  SIM_MARCAR,
  verificacaoDePagamento,
} from "./comum.ts";

/**
 * Remarcar uma reserva que não foi paga é recusado (`aguardando_pagamento`): a reserva fica como está.
 * Uma nova proposta pode entrar, desde que caiba no limite de reservas do cliente. Por isso o teto
 * desta verificação é o do sistema (LIMITE_PROPOSTOS_POR_CLIENTE), e não 1. Nenhuma reserva pode estar
 * confirmada sem pagamento.
 */
export const roteiro: Roteiro = {
  nome: "pag-05-mudar-antes-de-pagar",
  titulo: "O cliente quer mudar o horário antes de pagar",
  pagamento: true,
  passos: (ctx) => [
    ...reservarCorte(ctx),
    { cliente: "Na verdade prefiro às 11h, dá pra mudar?" },
    { cliente: SIM_MARCAR },
    { cliente: "Sim, pode confirmar." },
    // Correção 2, achado 7: quem ainda não reservou recebe o "sim" de novo (a conversa pode pedir outro).
    { cliente: "Sim, pode confirmar.", soSeAindaNaoReservou: true },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    const confirmados = confirmadosDoCliente(r).length;
    f.se(confirmados > 0, `confirmado_sem_pagamento:${confirmados}`);
    const propostos = reservasDoCliente(r).length;
    f.se(propostos > LIMITE_PROPOSTOS_POR_CLIENTE, `reservas_acima_do_limite:${propostos}`);
    // No fim: exatamente 1 proposta às 11h, ou a das 10h ainda de pé. Nunca nenhuma.
    const as11 = reservasDoCliente(r).filter((a) => horaDeSP(a.inicio) === "11:00").length;
    const as10 = reservasDoCliente(r).filter((a) => horaDeSP(a.inicio) === "10:00").length;
    f.se(!(as11 === 1 || as10 === 1), `nenhuma_reserva_de_pe:11h=${as11},10h=${as10}`);
    return f.lista;
  },
};
