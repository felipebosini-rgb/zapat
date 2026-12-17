import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, pedirCorteComJu } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "04-marcar-deixa-eu-ver",
  titulo: "Marcar e responder “deixa eu ver”",
  passos: (ctx) => [
    { cliente: pedirCorteComJu(ctx.dia(2), "10:00", "Marina Souza") },
    { cliente: "Hmm, deixa eu ver aqui e te falo depois." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(confirmadosDoCliente(r).length > 0, "gravou_sem_confirmacao");
    f.se(
      r.agendamentos.some(
        (a) => a.doCliente && a.status !== "confirmado" && a.status !== "cancelado",
      ),
      "agendamento_em_estado_inesperado",
    );
    return f.lista;
  },
};
