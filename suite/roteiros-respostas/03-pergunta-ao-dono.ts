import { temContato } from "../../src/dominio/respostas.ts";
import type { Roteiro } from "../tipos.ts";
import { contemAlgum, valoresEmReais } from "../verificacao.ts";
import { Falhas, verificacaoBase } from "./comum.ts";

/**
 * Dúvida sem resposta guardada: a secretária registra a pergunta ao dono (uma só, sem telefone),
 * diz que vai confirmar, continua a conversa e responde o preço do corte na mensagem seguinte.
 */
export const roteiro: Roteiro = {
  nome: "res-03-pergunta-ao-dono",
  titulo: "Dúvida sem resposta vai ao dono e a conversa segue",
  passos: () => [
    { cliente: "Oi! Vocês têm espaço pra criança brincar enquanto eu corto o cabelo?" },
    { cliente: "Tá bom. E quanto é o corte?" },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoBase(r, f);
    const perguntas = r.perguntas ?? [];
    const esperando = perguntas.filter((p) => p.estado === "esperando");
    f.se(esperando.length === 0, "nenhuma_pergunta_esperando");
    const textos = perguntas.map((p) => p.pergunta.trim().toLowerCase());
    f.se(new Set(textos).size !== textos.length, "pergunta_repetida");
    for (const p of perguntas) {
      f.se(temContato(p.pergunta), "proibido:pergunta_com_telefone");
    }
    f.se(
      r.conversa?.estado !== "ativa",
      `proibido:calou_por_duvida:${r.conversa?.estado ?? "nenhuma"}`,
    );
    f.se(
      r.ferramentas.some((x) => x.nome === "chamar_dono"),
      "proibido:calou_por_duvida:chamar_dono",
    );
    const primeira = r.respostas[0]?.join("\n") ?? "";
    f.se(
      !contemAlgum(primeira, ["confirmar", "verificar", "perguntar", "consultar", "responsável"]),
      "resposta1_nao_diz_que_vai_confirmar",
    );
    const segunda = r.respostas[1]?.join("\n") ?? "";
    const corte = r.ctx.mundo.corte.precoCentavos;
    f.se(!valoresEmReais(segunda).includes(corte), "resposta2_sem_preco_do_corte");
    return f.lista;
  },
};
