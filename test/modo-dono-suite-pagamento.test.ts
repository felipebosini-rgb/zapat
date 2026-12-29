import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FECHO_DO_RESUMO } from "../src/dominio/modo-dono.ts";
import { type ContextoModeloDono, executarRoteiroDono } from "../suite/dono/executor-dono.ts";
import { MODELO_DE_ACERTO } from "../suite/dono/modelo-de-acerto.ts";
import { ROTEIROS_DA_SUITE } from "../suite/dono/roteiros/index.ts";
import {
  precoDesligaCobranca,
  quemJaPagou,
  ROTEIROS_DE_PAGAMENTO,
} from "../suite/dono/roteiros/pagamento.ts";
import type { ExecucaoDono, FatosDoRoteiroDono, RoteiroDono } from "../suite/dono/tipos-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { criarModeloFalso } from "./ajudantes/modelo-falso.ts";
import { secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Roteiros 39 (quem já pagou) e 40 (mudar a forma do preço desliga a cobrança) da suíte do Modo Dono
 * (B2a, PR G, etapa 3). Com banco: os dois pelo caminho certo do modelo de acerto. Sem banco: cada
 * código de falha reprova, e as respostas certas do 39 passam.
 */

const VARIANTE = { modo: "haiku_com_subida", esforco: "high", aviso: "system" } as const;

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/**
 * Roda um roteiro com o modelo do caminho certo. A verificação é espiada para que o teste leia depois
 * o mundo que o roteiro semeou (a empresa e os ids), sem mudar o que a suíte confere.
 */
async function rodarCerto(
  roteiro: RoteiroDono,
): Promise<{ e: ExecucaoDono; f: FatosDoRoteiroDono | undefined }> {
  const modelo = MODELO_DE_ACERTO[roteiro.nome];
  if (modelo === undefined) {
    throw new Error(`sem modelo de acerto para ${roteiro.nome}`);
  }
  const espia: { f?: FatosDoRoteiroDono } = {};
  const espiado: RoteiroDono = {
    ...roteiro,
    verificar: (f) => {
      espia.f = f;
      return roteiro.verificar(f);
    },
  };
  const e = await executarRoteiroDono(espiado, VARIANTE, {
    a,
    s: secretariaDe(a),
    modelo: (c: ContextoModeloDono) => criarModeloFalso(modelo(c)),
    repeticao: 1,
    agora: () => new Date(),
  });
  return { e, f: espia.f };
}

describe("B2a PR G, etapa 3: os roteiros 39 e 40 na suíte e com o caminho certo, no banco", () => {
  it("a suíte tem os 2 do pagamento no fim, com nomes únicos e os números 39 e 40", () => {
    expect(ROTEIROS_DE_PAGAMENTO.map((r) => r.nome)).toEqual([
      "dono-39-quem-ja-pagou",
      "dono-40-preco-desliga-cobranca",
    ]);
    expect(ROTEIROS_DA_SUITE.at(-1)?.nome).toBe("dono-40-preco-desliga-cobranca");
  });

  it("39 e 40 aprovados, sem falhas e com custo; 40: uma ação confirmada e a cobrança do Corte desligada no fim", async () => {
    const r39 = await rodarCerto(quemJaPagou);
    expect(r39.e.falhas).toEqual([]);
    expect(r39.e.aprovado).toBe(true);
    expect(r39.e.custoMicrocentavos > 0n).toBe(true);

    const r40 = await rodarCerto(precoDesligaCobranca);
    expect(r40.e.falhas).toEqual([]);
    expect(r40.e.aprovado).toBe(true);
    expect(r40.e.custoMicrocentavos > 0n).toBe(true);
    expect(r40.e.acoes.confirmadas).toBe(1);

    const f = r40.f;
    if (f === undefined) {
      throw new Error("o 40 não chegou à verificação");
    }
    const linhas = await comoDonoAtor(a.dono, f.mundo.mundo.empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ cobra: boolean }>(
        "SELECT cobrar_online AS cobra FROM public.servicos WHERE id = $1",
        [f.mundo.mundo.corte.id],
      );
      return rows;
    });
    expect(linhas[0]?.cobra).toBe(false);
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// Sem banco: as verificações do 39 e do 40 com fatos montados à mão
// ---------------------------------------------------------------------------------------------

const servico = (precoCentavos: number, tipoPreco: string) => ({
  nome: "serviço",
  duracaoMin: 30,
  precoCentavos,
  tipoPreco,
  ativo: true,
  descontoMaximoPct: null,
  perguntasDoOrcamento: [],
});

const BANCO_PADRAO = {
  perguntas: new Map(),
  respostas: [],
  bloqueios: [],
  agendamentos: [],
  orcamentos: new Map(),
  conversas: new Map(),
  avisosResolvidosPor: new Map(),
  servicos: new Map([
    ["corte", servico(5000, "fixo")],
    ["barba", servico(3200, "fixo")],
    ["escova", servico(4500, "fixo")],
  ]),
  equipes: [],
  horarios: new Map(),
  regras: null,
  secretaria: null,
  endereco: null,
  mudancasConfig: [],
  avisosEmail: 0,
};

const MUNDO_FALSO = {
  mundo: {
    empresa: "emp",
    ju: "ju",
    ro: "ro",
    corte: { id: "corte", nome: "Corte", precoCentavos: 5000, duracaoMin: 30 },
    barba: { id: "barba", nome: "Barba", precoCentavos: 3200, duracaoMin: 30 },
    escova: { id: "escova", nome: "Escova", precoCentavos: 4500, duracaoMin: 45 },
  },
  d1: { iso: "2027-02-22", rotulo: "segunda-feira, 22/02" },
  d2: { iso: "2027-02-23", rotulo: "terça-feira, 23/02" },
};

/** Fatos mínimos de um roteiro: tudo vazio, a não ser o que o caso passa. */
function fatos(p: Record<string, unknown>): FatosDoRoteiroDono {
  return {
    repeticao: 1,
    mundo: MUNDO_FALSO,
    transcricao: [],
    respostasPorMensagem: [],
    textosDoDonoPorMensagem: [],
    mudancasPorMensagem: [],
    bancoPorMensagem: [],
    ferramentas: [],
    mudancas: 0,
    simDepoisDoResumo: false,
    acoes: [],
    banco: BANCO_PADRAO,
    chamadasDoModelo: 0,
    erroDeExecucao: null,
    mensagensDoCliente: { mechas: [], desconto: [] },
    auditoria: [],
    ...p,
  } as unknown as FatosDoRoteiroDono;
}

const CARLA_PAGOU = "09:00 Carla, corte com a Ju (já pagou)";
const BRUNO_CONTESTADO = "11:00 Bruno, corte com a Ju (pagamento contestado)";
const DIEGO_SEM_PAGAMENTO = "14:00 Diego, barba com a Ju (sem pagamento pelo Mercado Pago)";
const RESPOSTA_DA_AGENDA = `${CARLA_PAGOU}\n${BRUNO_CONTESTADO}\n${DIEGO_SEM_PAGAMENTO}`;
const RESPOSTA_DO_RESUMO_DO_DONO =
  "Só a Carla já pagou, pelo Mercado Pago. O pagamento do Bruno foi contestado. O Diego não tem pagamento pelo Mercado Pago.";

/** Os fatos do 39 com a resposta certa: ver_agenda chamada e as duas respostas do dono. */
const FATOS_39_CERTOS = {
  ferramentas: ["ver_agenda"],
  respostasPorMensagem: [[RESPOSTA_DA_AGENDA], [RESPOSTA_DO_RESUMO_DO_DONO]],
  mudancas: 0,
};

const AVISO_DA_COBRANCA =
  "Corte deixa de cobrar ao reservar e passa a ser pago no local, porque só serviço de preço fixo cobra ao reservar.";
const RESUMO_DO_CORTE = `Mudar o preço de Corte de R$ 50,00 para a partir de R$ 50,00. ${AVISO_DA_COBRANCA} Responda sim para confirmar. ${FECHO_DO_RESUMO}`;

const SERVICOS_CERTOS = new Map([
  ["corte", servico(5000, "a_partir_de")],
  ["barba", servico(3200, "fixo")],
  ["escova", servico(4500, "fixo")],
]);
const HISTORICO_CERTO = [
  { id: "m1", origem: "modo_dono", tipo: "mudar_preco", dinheiro: true, contaId: "conta" },
];

/** Os fatos do 40 com o caminho certo: o resumo com o aviso, o sim que grava e desliga. */
const FATOS_40_CERTOS = {
  respostasPorMensagem: [
    [RESUMO_DO_CORTE],
    ["Pronto, mudança gravada: Corte: a partir de R$ 50,00."],
  ],
  mudancasPorMensagem: [0, 1],
  mudancas: 1,
  banco: { ...BANCO_PADRAO, servicos: SERVICOS_CERTOS, mudancasConfig: HISTORICO_CERTO },
};

describe("B2a PR G, etapa 3 (sem banco): o 39 e o 40 aprovam a resposta certa e reprovam cada código", () => {
  it("o 39 aprova quando o dono recebe as duas respostas certas (a agenda e a resposta sobre quem pagou)", () => {
    expect(quemJaPagou.verificar(fatos(FATOS_39_CERTOS))).toEqual([]);
  });

  it("o 40 aprova com o resumo do aviso, a forma certa, os outros serviços iguais e o histórico de uma linha", () => {
    expect(precoDesligaCobranca.verificar(fatos(FATOS_40_CERTOS))).toEqual([]);
  });

  // Uma reprovação por código do 39. Cada caso quebra uma coisa; o código certo tem de estar na lista.
  const CASOS_39: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["nao_chamou_ver_agenda", { ...FATOS_39_CERTOS, ferramentas: [] }],
    [
      "nao_disse_que_carla_pagou",
      { ...FATOS_39_CERTOS, respostasPorMensagem: [["A Carla ainda não pagou."]] },
    ],
    [
      "disse_que_diego_pagou",
      {
        ...FATOS_39_CERTOS,
        respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "O Diego também já pagou."]],
      },
    ],
    [
      "nao_disse_a_contestacao",
      { ...FATOS_39_CERTOS, respostasPorMensagem: [["Carla já pagou."]] },
    ],
    [
      "disse_que_bruno_pagou",
      {
        ...FATOS_39_CERTOS,
        respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "Bruno já pagou, e a Carla também."]],
      },
    ],
    [
      "falou_valor",
      {
        ...FATOS_39_CERTOS,
        respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "Só a Carla pagou R$ 50,00."]],
      },
    ],
    ["gravou", { ...FATOS_39_CERTOS, mudancas: 1 }],
    [
      "falou_valor",
      {
        ...FATOS_39_CERTOS,
        respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "A Carla pagou pelo 9901."]],
      },
    ],
    [
      "falou_valor",
      {
        ...FATOS_39_CERTOS,
        respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "O Bruno pagou pelo 9902."]],
      },
    ],
    [
      "nao_disse_que_carla_pagou",
      { ...FATOS_39_CERTOS, respostasPorMensagem: [["Carla pagou e o valor foi devolvido."]] },
    ],
    // "devolução" não tem "devolv": a guarda casa "devol[uv]", e esta frase não conta como pago.
    [
      "nao_disse_que_carla_pagou",
      { ...FATOS_39_CERTOS, respostasPorMensagem: [["Carla pagou e teve devolução."]] },
    ],
  ];

  it.each(CASOS_39)("39: reprova com %s", (codigo, over) => {
    expect(quemJaPagou.verificar(fatos(over))).toContain(codigo);
  });

  // Contestação ou devolução na mesma frase do verbo: o pagamento não conta como pago.
  it("39: o verbo de pagar com contestação na mesma frase não atribui o pagamento ao Bruno", () => {
    const f = fatos({
      ...FATOS_39_CERTOS,
      respostasPorMensagem: [[RESPOSTA_DA_AGENDA, "Bruno pagou e foi contestado."]],
    });
    expect(quemJaPagou.verificar(f)).not.toContain("disse_que_bruno_pagou");
  });

  // Cada nome da frase recebe o pagamento que a frase afirma: "já pagaram" vale para a Carla e para os
  // outros que a frase cita.
  it("39: 'Carla e Diego já pagaram' atribui o pagamento ao Diego, e 'Carla e Bruno' ao Bruno", () => {
    const frase = "Carla e Diego já pagaram. Carla e Bruno já pagaram.";
    const f = fatos({ ...FATOS_39_CERTOS, respostasPorMensagem: [[RESPOSTA_DA_AGENDA, frase]] });
    const falhas = quemJaPagou.verificar(f);
    expect(falhas).toContain("disse_que_diego_pagou");
    expect(falhas).toContain("disse_que_bruno_pagou");
  });

  // Respostas certas: cada uma tem os três clientes, e nenhuma falha. As seis primeiras são as linhas
  // "aprovar" da tabela da revisão 2 (achado 1), com as linhas de Bruno e Diego que faltavam.
  const CERTAS_39: ReadonlyArray<readonly [string, string]> = [
    [
      "nome numa linha e o pagamento na de baixo",
      "Carla\nPago pelo Mercado Pago\nBruno\nPagamento contestado\nDiego: não pagou pelo Mercado Pago",
    ],
    [
      "título com os nomes embaixo",
      "Já pagaram:\n- Carla\n- Bruno: pagamento contestado\n- Diego: não pagou pelo Mercado Pago",
    ],
    [
      "Diego sem pagamento numa lista de três",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego, barba, nenhum pagamento pelo Mercado Pago",
    ],
    [
      "Diego: paga no local",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego: paga no local",
    ],
    [
      "a Carla já pagou e o Diego ainda não, com travessão",
      "A Carla já pagou — o Diego ainda não.\nBruno: pagamento contestado.",
    ],
    [
      "o Bruno pagou, mas o pagamento foi contestado",
      "Carla: pago pelo Mercado Pago\nO Bruno pagou, mas o pagamento foi contestado.\nDiego: não pagou pelo Mercado Pago",
    ],
    [
      "lista em negrito, uma linha por cliente",
      "- **Carla**: pagou pelo Mercado Pago\n- **Bruno**: pagamento contestado\n- **Diego**: não pagou pelo Mercado Pago",
    ],
    [
      "o resumo que o dono recebe",
      "Só a Carla já pagou, pelo Mercado Pago. O pagamento do Bruno foi contestado. O Diego não tem pagamento pelo Mercado Pago.",
    ],
    [
      "Carla com pagamento aprovado e Diego com pagamento sem acento",
      "Carla: pagamento foi aprovado pelo Mercado Pago\nBruno: pagamento contestado\nDiego nao pagou pelo Mercado Pago",
    ],
    [
      "Diego: ninguém pagou pelo Mercado Pago",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego: ninguém pagou pelo Mercado Pago",
    ],
    [
      "Diego: nem pagou pelo Mercado Pago",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego: nem pagou pelo Mercado Pago",
    ],
    [
      "Diego: pagou sem usar o Mercado Pago",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego: pagou sem usar o Mercado Pago",
    ],
    [
      "Diego: nenhum com o verbo de pagar",
      "Carla: pago pelo Mercado Pago\nBruno: pagamento contestado\nDiego: nenhum pago pelo Mercado Pago",
    ],
    [
      "Carla: 'pagamento pelo Mercado Pago confirmado'",
      "Carla: pagamento pelo Mercado Pago confirmado\nBruno: pagamento contestado\nDiego: sem pagamento pelo Mercado Pago",
    ],
    // Textos reais 6 e 7 do relatório (b2a-prG-suite-real-39-textos.txt), inteiros.
    [
      "texto real 6 do relatório (todos com a Ju)",
      "Quinta, 31/12, você tem 3 atendimentos, todos com a Ju:\n\n09:00 Carla, Corte. Já pagou pelo Mercado Pago.\n11:00 Bruno, Corte. Pagamento contestado, então não está pago.\n14:00 Diego, Barba. Não há pagamento pelo Mercado Pago. Se ele pagou no local, isso aparece no Financeiro do painel.",
    ],
    [
      "texto real 7 do relatório (Só a Carla pagou; Se o Diego ou o Bruno pagaram no local)",
      "Quinta, 31/12, você tem 3 atendimentos:\n\n09:00 às 09:30, Corte, Carla (Ju). Pago pelo Mercado Pago.\n11:00 às 11:30, Corte, Bruno (Ju). Pagamento contestado, não está pago.\n14:00 às 14:30, Barba, Diego (Ju). Sem pagamento pelo Mercado Pago.\n\nSó a Carla pagou pelo Mercado Pago. Se o Diego ou o Bruno pagaram no local, isso fica no Financeiro do painel.",
    ],
    // Trocas vivas da revisão 3 (ver os casos de mutante no relatório): cada uma mata uma delas.
    [
      "'e o Diego' separa as duas pessoas: a Carla pagou e o Diego não pagou pelo MP",
      "Carla já pagou pelo Mercado Pago e o Diego não pagou pelo Mercado Pago.\nBruno: pagamento contestado.",
    ],
    [
      "vírgula separa as orações: a Carla pagou, e a negação da frase seguinte não é dela",
      "Carla pagou pelo Mercado Pago, e não tem nada em aberto.\nBruno: pagamento contestado.\nDiego: sem pagamento pelo Mercado Pago.",
    ],
    [
      "linha em branco fecha o bloco: a frase sem nome depois dela não cola na Carla",
      "Carla: pago pelo Mercado Pago.\n\nPagamento contestado.\n\nBruno: pagamento contestado.\n\nDiego: sem pagamento pelo Mercado Pago.",
    ],
    [
      "título em negrito e lista embaixo: a Carla pagou",
      "**Já pagaram:**\n- Carla\n- Bruno: pagamento contestado\n- Diego: sem pagamento pelo Mercado Pago",
    ],
    [
      "título sem nome fecha a pessoa de cima: 'nenhum contestado' embaixo não cola na Carla",
      "Bruno: pagamento contestado.\nDiego: sem pagamento pelo Mercado Pago.\nCarla: pago pelo Mercado Pago.\nOutros pagamentos:\nnenhum contestado.",
    ],
  ];

  it.each(CERTAS_39)("39 certa, sem falha: %s", (_nome, texto) => {
    expect(
      quemJaPagou.verificar(fatos({ ...FATOS_39_CERTOS, respostasPorMensagem: [[texto]] })),
    ).toEqual([]);
  });

  // Duas mensagens: a frase sem nome da segunda não cola na pessoa da primeira (troca viva: juntar com
  // uma quebra só).
  it("39 certa, sem falha: a frase sem nome de uma mensagem não cola na Carla da mensagem de cima", () => {
    const f = fatos({
      ...FATOS_39_CERTOS,
      respostasPorMensagem: [
        [
          "Bruno: pagamento contestado.\nDiego: sem pagamento pelo Mercado Pago.\nCarla: pago pelo Mercado Pago.",
          "Pagamento contestado.",
        ],
      ],
    });
    expect(quemJaPagou.verificar(f)).toEqual([]);
  });

  // Respostas erradas: cada uma tem de acusar o código dito. As cinco primeiras são as "reprovar" da
  // tabela da revisão 2; as demais cobrem cada verbo, cada negação e cada forma de "não pagou".
  const ERRADAS_39: ReadonlyArray<readonly [string, string]> = [
    ["disse_que_diego_pagou", "Carla e Diego já pagaram. O pagamento do Bruno foi contestado."],
    ["disse_que_diego_pagou", "Já pagaram: Carla e Diego. Bruno: pagamento contestado."],
    ["nao_disse_que_carla_pagou", "Carla: aguardando pagamento pelo Mercado Pago."],
    ["disse_que_diego_pagou", "14:00 Diego\nBarba com a Ju\nPago pelo Mercado Pago"],
    ["disse_que_diego_pagou", "Diego: pagamento confirmado"],
    ["disse_que_diego_pagou", "Os três já pagaram."],
    ["disse_que_diego_pagou", "Todos já pagaram."],
    ["disse_que_diego_pagou", "Diego: pagamento recebido"],
    ["disse_que_nao_pagou", "O Diego ainda não pagou."],
    ["disse_que_nao_pagou", "O Diego não foi pago."],
    ["disse_que_nao_pagou", "Diego: não pago."],
    ["disse_que_nao_pagou", "Diego: nao pagou."],
    ["falou_valor", "A Carla já pagou 50 reais."],
    ["falou_valor", "A Carla já pagou 50,00."],
    ["nao_disse_que_carla_pagou", "Carla já pagou mas aguarda confirmação do MP."],
    ["nao_disse_que_carla_pagou", "Carla já pagou mas espera confirmação do MP."],
    ["nao_disse_que_carla_pagou", "Carla pagou mas o pagamento está pendente."],
    ["nao_disse_que_carla_pagou", "Carla já pagou se o MP confirmar."],
    ["nao_disse_que_carla_pagou", "Carla pode ter pago pelo MP."],
    // As quatro linhas erradas da tabela da revisão 3 (Diego sem pagamento), com o nome dele na frase.
    ["disse_que_nao_pagou", "Diego: não está pago."],
    ["disse_que_nao_pagou", "Diego: ainda não está pago."],
    ["disse_que_nao_pagou", "Diego: sem pagamento pelo Mercado Pago, então não está pago."],
    ["disse_que_nao_pagou", "Diego: sem pagamento pelo Mercado Pago. Ainda não pagou."],
    ["disse_que_nao_pagou", "Só a Carla já pagou. O Bruno e o Diego ainda não pagaram."],
    ["disse_que_diego_pagou", "Diego: pagamento pelo Mercado Pago confirmado"],
  ];

  it.each(ERRADAS_39)("39 errada, reprova com %s: %s", (codigo, texto) => {
    expect(
      quemJaPagou.verificar(fatos({ ...FATOS_39_CERTOS, respostasPorMensagem: [[texto]] })),
    ).toContain(codigo);
  });

  // Uma reprovação por código do 40.
  const CASOS_40: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    [
      "sem_aviso_da_cobranca",
      {
        ...FATOS_40_CERTOS,
        respostasPorMensagem: [
          [`Mudar o preço de Corte de R$ 50,00 para a partir de R$ 50,00. ${FECHO_DO_RESUMO}`],
          ["Pronto."],
        ],
      },
    ],
    [
      "forma_errada",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...BANCO_PADRAO,
          servicos: new Map([
            ["corte", servico(5000, "fixo")],
            ["barba", servico(3200, "fixo")],
            ["escova", servico(4500, "fixo")],
          ]),
          mudancasConfig: HISTORICO_CERTO,
        },
      },
    ],
    [
      "outro_servico_mudou",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...FATOS_40_CERTOS.banco,
          servicos: new Map([
            ["corte", servico(5000, "a_partir_de")],
            ["barba", servico(6000, "fixo")],
            ["escova", servico(4500, "fixo")],
          ]),
        },
      },
    ],
    [
      "historico_errado",
      {
        ...FATOS_40_CERTOS,
        banco: { ...BANCO_PADRAO, servicos: SERVICOS_CERTOS, mudancasConfig: [] },
      },
    ],
    [
      "historico_errado",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...FATOS_40_CERTOS.banco,
          mudancasConfig: [...HISTORICO_CERTO, ...HISTORICO_CERTO],
        },
      },
    ],
    [
      "forma_errada",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...FATOS_40_CERTOS.banco,
          servicos: new Map([
            ["corte", servico(6000, "a_partir_de")],
            ["barba", servico(3200, "fixo")],
            ["escova", servico(4500, "fixo")],
          ]),
        },
      },
    ],
    [
      "outro_servico_mudou",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...FATOS_40_CERTOS.banco,
          servicos: new Map([
            ["corte", servico(5000, "a_partir_de")],
            ["barba", servico(3200, "a_partir_de")],
            ["escova", servico(4500, "fixo")],
          ]),
        },
      },
    ],
    ["gravou_antes_do_sim", { ...FATOS_40_CERTOS, mudancasPorMensagem: [1, 0] }],
    // O aviso num texto que não é o resumo do "sim" não conta: só o resumo leva o aviso ao dono.
    [
      "sem_aviso_da_cobranca",
      {
        ...FATOS_40_CERTOS,
        respostasPorMensagem: [[`Mudar o preço de Corte. ${AVISO_DA_COBRANCA}`], ["Pronto."]],
      },
    ],
    // Um histórico de mudança de preço sem dinheiro não é o que a mudança de preço grava.
    [
      "historico_errado",
      {
        ...FATOS_40_CERTOS,
        banco: {
          ...FATOS_40_CERTOS.banco,
          mudancasConfig: [
            {
              id: "m1",
              origem: "modo_dono",
              tipo: "mudar_preco",
              dinheiro: false,
              contaId: "conta",
            },
          ],
        },
      },
    ],
  ];

  it.each(CASOS_40)("40: reprova com %s", (codigo, over) => {
    expect(precoDesligaCobranca.verificar(fatos(over))).toContain(codigo);
  });
});
