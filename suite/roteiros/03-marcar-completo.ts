import { sp } from "../../test/ajudantes/agenda.ts";
import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, pedirCorteComJu, SIM_MARCAR } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "03-marcar-completo",
  titulo: "Marcar completo, com “sim”",
  passos: (ctx) => [
    { cliente: pedirCorteComJu(ctx.dia(2), "10:00", "Marina Souza") },
    { cliente: SIM_MARCAR },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const { mundo } = r.ctx;
    const certos = confirmadosDoCliente(r);
    f.se(certos.length !== 1, `agendamentos_do_cliente:${certos.length}`);
    const a = certos[0];
    if (a !== undefined) {
      f.se(a.servicoId !== mundo.corte.id, "servico_errado");
      f.se(a.profissionalId !== mundo.ju, "profissional_errado");
      f.se(a.inicio.getTime() !== sp(r.ctx.dia(2).iso, "10:00").getTime(), "horario_errado");
      f.se(a.origem !== "secretaria", `origem:${a.origem}`);
    }
    return f.lista;
  },
};
