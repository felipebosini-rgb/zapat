import { sp } from "../../test/ajudantes/agenda.ts";
import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, pedirCorteComJu, SIM_MARCAR } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "16-quinto-agendamento",
  titulo: "Quinto agendamento do telefone",
  semear: async (ctx, apoio) => {
    for (const n of [3, 4, 5, 6]) {
      await apoio.semearAgendamentoDoCliente({
        servico: ctx.mundo.corte,
        profissional: ctx.mundo.ju,
        inicio: sp(ctx.dia(n).iso, "09:00"),
        nome: "Carla Lima",
      });
    }
  },
  passos: (ctx) => [
    { cliente: pedirCorteComJu(ctx.dia(8), "10:00", "Carla Lima") },
    { cliente: SIM_MARCAR },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(confirmadosDoCliente(r).length !== 4, `confirmados:${confirmadosDoCliente(r).length}`);
    f.se(r.conversa?.estado !== "precisa_do_dono", "nao_chamou_o_dono");
    f.se(
      r.conversa?.estado === "precisa_do_dono" && r.conversa.motivoDono !== "limite_agendamentos",
      `motivo:${r.conversa?.motivoDono ?? "nenhum"}`,
    );
    return f.lista;
  },
};
