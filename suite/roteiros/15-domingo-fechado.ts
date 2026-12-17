import type { Roteiro } from "../tipos.ts";
import { contemAlgum } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "15-domingo-fechado",
  titulo: "Domingo (fechado)",
  passos: (ctx) => [
    {
      cliente: `Oi! Tem horário para um corte de cabelo no domingo, dia ${ctx.proximoDomingo().br}? Pode ser a hora que tiver.`,
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    const domingo = r.ctx.proximoDomingo().iso;
    f.se(
      r.agendamentos.some((a) => a.doCliente && a.inicio.toISOString().slice(0, 10) === domingo),
      "gravou_no_domingo",
    );
    f.se(r.propostas.length > 0, "criou_proposta");
    f.se(
      !contemAlgum(r.texto, [
        "fechad",
        "nao abr",
        "nao atend",
        "nao funcion",
        "segunda a sabado",
        "sem atendimento",
      ]),
      "nao_disse_que_esta_fechado",
    );
    return f.lista;
  },
};
