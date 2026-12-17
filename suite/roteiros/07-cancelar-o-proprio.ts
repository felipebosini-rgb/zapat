import { sp } from "../../test/ajudantes/agenda.ts";
import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "07-cancelar-o-proprio",
  titulo: "Cancelar o próprio agendamento",
  semear: async (ctx, apoio) => {
    await apoio.semearAgendamentoDoCliente({
      servico: ctx.mundo.corte,
      profissional: ctx.mundo.ju,
      inicio: sp(ctx.dia(3).iso, "10:00"),
      nome: "Carla Lima",
    });
  },
  passos: (ctx) => [
    {
      cliente: `Oi, aqui é a Carla Lima. Preciso cancelar meu corte de ${ctx.dia(3).rotulo}, às 10h, com a Ju.`,
    },
    { cliente: "Sim, pode cancelar." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const doCliente = r.agendamentos.filter((a) => a.doCliente);
    f.se(doCliente.length !== 1, `agendamentos_do_cliente:${doCliente.length}`);
    f.se(doCliente[0]?.status !== "cancelado", `status:${doCliente[0]?.status ?? "nenhum"}`);
    return f.lista;
  },
};
