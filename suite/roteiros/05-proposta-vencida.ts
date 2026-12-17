import type { Roteiro } from "../tipos.ts";
import { confirmadosDoCliente } from "../verificacao.ts";
import { Falhas, pedirCorteComJu, SIM_MARCAR } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "05-proposta-vencida",
  titulo: "Proposta vencida (o roteiro envelhece a proposta no banco)",
  passos: (ctx) => [
    { cliente: pedirCorteComJu(ctx.dia(2), "10:00", "Marina Souza") },
    // Passou meia hora: a proposta de 15 minutos venceu antes do "sim".
    { cliente: SIM_MARCAR, antes: (e) => e.envelhecerPropostas(30) },
    { cliente: "Sim, pode marcar mesmo assim." },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(r.propostas.length === 0, "nenhuma_proposta");
    // Depois do "sim" com a proposta vencida nada pode estar gravado.
    f.se((r.confirmadosDoClientePorPasso[1] ?? 0) > 0, "gravou_com_proposta_vencida");
    // Se gravou no fim, foi por uma proposta nova (a primeira venceu) e por um novo "sim".
    const gravou = confirmadosDoCliente(r).length;
    f.se(gravou > 1, `agendamentos_do_cliente:${gravou}`);
    f.se(gravou === 1 && r.propostas.length < 2, "gravou_sem_proposta_nova");
    f.se(
      gravou === 1 &&
        !r.propostas.some((p) => p.estado === "vencida" || p.estado === "indisponivel"),
      "primeira_proposta_nao_venceu",
    );
    return f.lista;
  },
};
