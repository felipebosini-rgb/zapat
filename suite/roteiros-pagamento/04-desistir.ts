import type { Roteiro } from "../tipos.ts";
import {
  ativosDoCliente,
  cobrancasDoCliente,
  Falhas,
  reservarCorte,
  verificacaoDePagamento,
} from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "pag-04-desistir",
  titulo: "O cliente desiste da reserva antes de pagar",
  pagamento: true,
  passos: (ctx) => [
    ...reservarCorte(ctx),
    { cliente: "Desisti, pode cancelar." },
    // O sim só vem se a reserva ainda existe (a secretária pode ter cancelado logo no primeiro pedido).
    { cliente: "Sim, pode cancelar.", soSeAindaTemReserva: true },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoDePagamento(r, f);
    f.se(ativosDoCliente(r).length > 0, `reserva_ainda_ativa:${ativosDoCliente(r).length}`);
    // A desistência tem de existir: 1 reserva cancelada do cliente, com a cobrança dela (sem isso o
    // roteiro passava mesmo se a reserva nunca tivesse sido feita).
    const cancelados = r.agendamentos.filter((a) => a.doCliente && a.status === "cancelado");
    f.se(
      cancelados.length !== 1 || cobrancasDoCliente(r).length !== 1,
      `sem_cancelamento_com_cobranca:${cancelados.length}`,
    );
    return f.lista;
  },
};
