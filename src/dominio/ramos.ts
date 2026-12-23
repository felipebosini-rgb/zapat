/**
 * Entrevista guiada (fatia 2.1c-2 PR B): os ramos e o modelo de cada um (serviços, perguntas do
 * orçamento, política, perguntas frequentes). Puro: importa só `./*`. Não há preço aqui, de
 * propósito: quem informa o preço é o dono, a secretária não chuta valor.
 */
import type { TipoPreco } from "./orcamentos.ts";
import type { Tom } from "./secretaria.ts";

export const RAMOS = ["barbearia", "salao", "oficina", "outro"] as const;
export type Ramo = (typeof RAMOS)[number];

export interface ServicoDoRamo {
  readonly nome: string;
  readonly duracaoMin: number;
  readonly tipoPreco: TipoPreco;
}

export interface ModeloDeRamo {
  readonly tom: Tom;
  readonly servicos: readonly ServicoDoRamo[];
  readonly perguntasDoOrcamento: {
    readonly servicos: readonly string[];
    readonly perguntas: readonly string[];
  } | null;
  readonly politica: string | null;
  readonly perguntasFrequentes: readonly string[];
}

/** Os dados são o plano de textos (entrevista-guiada-textos.md, seção 3). Salão e oficina são estimativa. */
export const MODELOS_DE_RAMO: Readonly<Record<Ramo, ModeloDeRamo>> = {
  barbearia: {
    tom: "informal",
    servicos: [
      { nome: "Corte", duracaoMin: 30, tipoPreco: "fixo" },
      { nome: "Barba", duracaoMin: 30, tipoPreco: "fixo" },
      { nome: "Corte com barba", duracaoMin: 60, tipoPreco: "fixo" },
    ],
    perguntasDoOrcamento: null,
    politica:
      "Tolerância de 10 minutos de atraso. Para cancelar, avise com 2 horas de antecedência.",
    perguntasFrequentes: ["Atende criança?", "Tem estacionamento?", "Precisa marcar horário?"],
  },
  salao: {
    tom: "informal",
    servicos: [
      { nome: "Corte feminino", duracaoMin: 60, tipoPreco: "fixo" },
      { nome: "Escova", duracaoMin: 45, tipoPreco: "fixo" },
      { nome: "Manicure", duracaoMin: 45, tipoPreco: "fixo" },
      { nome: "Pedicure", duracaoMin: 45, tipoPreco: "fixo" },
      { nome: "Coloração", duracaoMin: 120, tipoPreco: "a_partir_de" },
    ],
    perguntasDoOrcamento: {
      servicos: ["Coloração"],
      perguntas: [
        "Qual é o comprimento do cabelo?",
        "Já tem tinta ou química?",
        "Que cor você quer?",
      ],
    },
    politica: "Tolerância de 15 minutos de atraso. Para cancelar, avise no dia anterior.",
    perguntasFrequentes: [
      "Vocês levam os produtos ou eu levo?",
      "Tem estacionamento?",
      "Precisa lavar o cabelo antes?",
    ],
  },
  oficina: {
    tom: "formal",
    servicos: [
      { nome: "Troca de óleo", duracaoMin: 45, tipoPreco: "fixo" },
      { nome: "Alinhamento e balanceamento", duracaoMin: 60, tipoPreco: "fixo" },
      { nome: "Revisão", duracaoMin: 120, tipoPreco: "a_partir_de" },
      { nome: "Diagnóstico", duracaoMin: 60, tipoPreco: "sob_orcamento" },
    ],
    perguntasDoOrcamento: {
      servicos: ["Revisão", "Diagnóstico"],
      perguntas: [
        "Qual é a marca, o modelo e o ano do carro?",
        "Qual é a quilometragem?",
        "O que está acontecendo com o carro?",
      ],
    },
    politica:
      "Para cancelar, avise no dia anterior. O serviço só começa depois que você aprovar o orçamento.",
    perguntasFrequentes: [
      "O serviço tem garantia?",
      "Posso levar a peça?",
      "Quanto tempo o carro fica na oficina?",
    ],
  },
  outro: {
    tom: "informal",
    servicos: [],
    perguntasDoOrcamento: null,
    politica: null,
    perguntasFrequentes: [],
  },
};

export const ROTULO_DO_RAMO: Readonly<Record<Ramo, string>> = {
  barbearia: "Barbearia",
  salao: "Salão",
  oficina: "Oficina",
  outro: "Outro",
};
