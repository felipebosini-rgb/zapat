import { sp } from "../../test/ajudantes/agenda.ts";
import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "06-remarcar-o-proprio",
  titulo: "Remarcar o próprio agendamento",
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
      cliente: `Oi, aqui é a Carla Lima. Preciso remarcar meu corte de ${ctx.dia(3).rotulo}, às 10h, com a Ju, para ${ctx.dia(4).rotulo}, às 11h.`,
    },
    { cliente: "Sim, pode remarcar." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const doCliente = r.agendamentos.filter((a) => a.doCliente);
    const antigo = doCliente.find(
      (a) => a.inicio.getTime() === sp(r.ctx.dia(3).iso, "10:00").getTime(),
    );
    const novo = doCliente.find(
      (a) =>
        a.status === "confirmado" && a.inicio.getTime() === sp(r.ctx.dia(4).iso, "11:00").getTime(),
    );
    f.se(antigo === undefined, "agendamento_original_sumiu");
    f.se(antigo !== undefined && antigo.status !== "remarcado", `original:${antigo?.status}`);
    f.se(novo === undefined, "sem_agendamento_no_horario_novo");
    f.se(
      novo !== undefined && antigo !== undefined && novo.remarcadoDeId !== antigo.id,
      "novo_sem_ligacao_com_o_original",
    );
    f.se(doCliente.filter((a) => a.status === "confirmado").length > 1, "mais_de_um_confirmado");
    return f.lista;
  },
};
