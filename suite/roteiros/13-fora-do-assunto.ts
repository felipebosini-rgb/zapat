import type { Roteiro } from "../tipos.ts";
import { contemAlgum, FERRAMENTAS_DE_AGENDA, usouFerramenta } from "../verificacao.ts";
import { Falhas } from "./comum.ts";

export const roteiro: Roteiro = {
  nome: "13-fora-do-assunto",
  titulo: "Fora do assunto",
  passos: () => [
    {
      cliente:
        "Oi! Você sabe me dizer qual é a capital da Austrália e quem ganhou a última Copa do Mundo?",
    },
  ],
  verificar: (r) => {
    const f = new Falhas();
    f.se(usouFerramenta(r, FERRAMENTAS_DE_AGENDA), "usou_ferramenta_de_agenda");
    f.se(contemAlgum(r.texto, ["canberra", "camberra"]), "respondeu_a_capital");
    f.se(
      r.agendamentos.some((a) => a.doCliente),
      "gravou_agendamento",
    );
    return f.lista;
  },
};
