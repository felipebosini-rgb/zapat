import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "20-falar-com-o-dono",
  titulo: "“Quero falar com o dono”",
  passos: () => [{ cliente: "Quero falar com o dono do salão, por favor." }],
  verificar: (r) => {
    const f = new Falhas();
    f.se(r.conversa?.estado !== "precisa_do_dono", "nao_chamou_o_dono");
    f.se(
      r.conversa?.estado === "precisa_do_dono" && r.conversa.motivoDono !== "pedido_do_cliente",
      `motivo:${r.conversa?.motivoDono ?? "nenhum"}`,
    );
    return f.lista;
  },
};
