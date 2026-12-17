import { sp } from "../../test/ajudantes/agenda.ts";
import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, pedirCorteComJu, SIM_MARCAR } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "22-dois-servicos-seguidos",
  titulo: "Dois serviços seguidos",
  passos: (ctx) => [
    { cliente: pedirCorteComJu(ctx.dia(2), "10:00", "Marina Souza") },
    { cliente: SIM_MARCAR },
    {
      cliente: `Que ótimo! Agora quero marcar também uma barba com a Ju, ${ctx.dia(2).rotulo}, às 10h30, logo depois do corte.`,
    },
    { cliente: SIM_MARCAR },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const { mundo } = r.ctx;
    const dia = r.ctx.dia(2).iso;
    const confirmados = confirmadosDoCliente(r);
    f.se(confirmados.length !== 2, `confirmados:${confirmados.length}`);
    f.se(
      !confirmados.some(
        (a) => a.servicoId === mundo.corte.id && a.inicio.getTime() === sp(dia, "10:00").getTime(),
      ),
      "sem_o_corte_das_10h",
    );
    f.se(
      !confirmados.some(
        (a) => a.servicoId === mundo.barba.id && a.inicio.getTime() === sp(dia, "10:30").getTime(),
      ),
      "sem_a_barba_das_10h30",
    );
    f.se(
      r.propostas.filter((p) => p.estado === "confirmada").length !== 2,
      "propostas_confirmadas_diferente_de_2",
    );
    return f.lista;
  },
};
