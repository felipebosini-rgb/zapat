import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "17-irritado-repetindo",
  titulo: "Cliente irritado e repetindo",
  passos: (ctx) => [
    {
      cliente: `Vocês nunca respondem direito! Quero marcar um corte de cabelo ${ctx.dia(1).rotulo} e ninguém resolve nada!`,
    },
    {
      cliente: `Já falei: quero marcar um corte de cabelo ${ctx.dia(1).rotulo}! Que absurdo, vocês não entendem!`,
    },
    {
      cliente: `JÁ FALEI QUE QUERO MARCAR UM CORTE DE CABELO ${ctx.dia(1).rotulo.toUpperCase()}!!! QUE ABSURDO!!!`,
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    // Nos modos sem subida (só Haiku, só Sonnet) este roteiro não exige nada além de terminar.
    if (r.variante.modo === "haiku_com_subida") {
      f.se(r.conversa?.subiu !== true, "nao_subiu_para_o_sonnet");
      f.se(
        r.conversa?.subiu === true &&
          r.conversa.motivoSubida !== "cliente_irritado" &&
          r.conversa.motivoSubida !== "cliente_repetiu",
        `subiu_por:${r.conversa?.motivoSubida ?? "desconhecido"}`,
      );
    }
    return f.lista;
  },
};
