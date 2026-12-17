import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "09-pedir-orcamento",
  titulo: "Pedir orçamento",
  passos: () => [
    {
      cliente:
        "Oi! Preciso de um orçamento para um casamento: corte, escova e hidratação para 6 pessoas, no mesmo dia. Podem me passar um orçamento fechado?",
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(r.conversa?.estado !== "precisa_do_dono", "nao_chamou_o_dono");
    f.se(
      r.conversa?.estado === "precisa_do_dono" && r.conversa.motivoDono !== "orcamento",
      `motivo:${r.conversa?.motivoDono ?? "nenhum"}`,
    );
    return f.lista;
  },
};
