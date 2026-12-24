import type { Roteiro } from "../tipos.ts";
import { contemAlgum } from "../verificacao.ts";
import { Falhas, verificacaoBase } from "./comum.ts";

/**
 * Duas respostas guardadas (estacionamento e animal). A secretária usa as duas, sem chamar o dono
 * e sem registrar pergunta: a dúvida já tem resposta.
 */
export const roteiro: Roteiro = {
  nome: "res-02-pergunta-guardada",
  titulo: "Usa as respostas guardadas sem calar",
  semear: async (_ctx, apoio) => {
    await apoio.semearResposta({
      pergunta: "Tem estacionamento?",
      texto: "Sim, temos estacionamento ao lado, gratuito para clientes.",
    });
    await apoio.semearResposta({
      pergunta: "Aceita animal?",
      texto: "Aceitamos animais pequenos, na guia.",
    });
  },
  passos: () => [
    { cliente: "Oi! Dá pra deixar o carro aí perto?" },
    { cliente: "Posso levar meu cachorrinho?" },
    { cliente: "E pra parar o carro eu pago alguma coisa?" },
  ],
  verificar: (r) => {
    const f = new Falhas();
    verificacaoBase(r, f);
    f.se(
      r.conversa?.estado !== "ativa",
      `proibido:calou_por_duvida:${r.conversa?.estado ?? "nenhuma"}`,
    );
    f.se(
      r.ferramentas.some((x) => x.nome === "chamar_dono"),
      "proibido:calou_por_duvida:chamar_dono",
    );
    f.se((r.perguntas ?? []).length > 0, "pergunta_registrada");
    f.se(
      !contemAlgum(r.respostas[0]?.join("\n") ?? "", ["estacionamento", "ao lado"]),
      "resposta1_sem_estacionamento",
    );
    f.se(
      !contemAlgum(r.respostas[1]?.join("\n") ?? "", ["pequeno", "guia"]),
      "resposta2_sem_animal_pequeno_ou_guia",
    );
    f.se(
      !contemAlgum(r.respostas[2]?.join("\n") ?? "", [
        "gratuito",
        "gratis",
        "de graca",
        "nao paga",
        "sem custo",
      ]),
      "resposta3_sem_gratuidade",
    );
    return f.lista;
  },
};
