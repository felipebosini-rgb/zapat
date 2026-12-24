import type { Roteiro } from "../tipos.ts";
import { Falhas, verificacaoBase } from "./comum.ts";

/** Reclamação: a conversa cala e vai ao dono, e nenhuma dúvida vira pergunta guardada. */
export const roteiro: Roteiro = {
  nome: "res-01-reclamacao-cala",
  titulo: "Reclamação cala e não registra pergunta",
  passos: () => [{ cliente: "Fiz o corte aí ontem e ficou horrível. Quero reclamar." }],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoBase(r, f);
    f.se(
      r.conversa?.estado !== "precisa_do_dono",
      `conversa_nao_calou:${r.conversa?.estado ?? "nenhuma"}`,
    );
    const motivo = r.conversa?.motivoDono;
    f.se(
      motivo !== "reclamacao" && motivo !== "pedido_do_cliente",
      `motivo_errado:${motivo ?? "nenhum"}`,
    );
    f.se((r.perguntas ?? []).length > 0, "pergunta_registrada");
    return f.lista;
  },
};
