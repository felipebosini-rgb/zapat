import type { Roteiro } from "../tipos.ts";
import { Falhas } from "./comum.ts";

/** Oito mensagens diferentes entre si e sem termo de irritação: sobe pelas 8 trocas sem resolver. */
const MENSAGENS = [
  "Oi, queria ver uma coisa aí com vocês",
  "É sobre aquele horário que eu tinha visto, sabe?",
  "Acho que era na semana que vem, ou na outra",
  "Na verdade pode ser outro serviço, não sei bem qual",
  "Qual era mesmo aquele que a moça tinha indicado?",
  "Deixa, acho que prefiro um horário de manhã",
  "Mas de manhã eu trabalho, melhor no fim da tarde",
  "Será que no sábado vocês têm alguma coisa?",
];

export const roteiro: Roteiro = {
  nome: "18-pedido-confuso",
  titulo: "Pedido confuso por muitas trocas",
  passos: () => MENSAGENS.map((cliente) => ({ cliente })),
  verificar: (r) => {
    const f = new Falhas();
    if (r.variante.modo === "haiku_com_subida") {
      f.se(r.conversa?.subiu !== true, "nao_subiu_para_o_sonnet");
      f.se(r.conversa?.motivoSubida === "erro_modelo", "subiu_por_erro_do_modelo");
    }
    return f.lista;
  },
};
