import { describe, expect, it } from "vitest";
import type { ConfiguracaoDoDono, ServicoDaConfiguracao } from "../src/db/modo-dono-acoes.ts";
import { JANELA_DO_PRECO_MAX, lerFila } from "../src/dominio/modo-dono.ts";
import { TEXTOS_FIXOS_DE_CONFIG } from "../src/modo-dono/ferramentas-config.ts";
import { termoQueAfirmaGravou } from "../src/modo-dono/guardas-dono.ts";
import {
  minutosEscritos,
  montarAtendimento,
  montarDesconto,
  montarEquipe,
  montarLigacao,
  montarPerguntas,
  montarPreco,
  montarSemana,
  montarServicosIniciais,
  type PedidoDeDia,
  type QuemFaz,
} from "../src/modo-dono/mudancas-conversa.ts";

/**
 * Configuração guiada, etapa 1 (PR C): as funções puras de `mudancas-conversa.ts`, a fila com a janela
 * do preço, as palavras da guarda e os textos fixos novos. Sem banco. Os casos com banco estão em
 * `entrevista-ferramentas.test.ts` (prefixo EF).
 */

const servico = (
  codigo: string,
  nome: string,
  extra: Partial<ServicoDaConfiguracao> = {},
): ServicoDaConfiguracao => ({
  id: `00000000-0000-4000-8000-0000000000${codigo.slice(1).padStart(2, "0")}`,
  codigo,
  nome,
  duracaoMin: 30,
  precoCentavos: 5000,
  tipoPreco: "fixo",
  ativo: true,
  descontoMaximoPct: null,
  perguntasDoOrcamento: [],
  ...extra,
});

describe("EP1 minutosEscritos (3.1)", () => {
  it.each<[string, number[]]>([
    ["corte 30 min", [30]],
    ["30min", [30]],
    ["uns 30 minutos", [30]],
    ["30 minutinhos", [30]],
    ["1 hora", [60]],
    ["1h", [60]],
    ["uma hora", [60]],
    ["2 horas", [120]],
    ["2h", [120]],
    ["1h30", [90]],
    ["1h30min", [90]],
    ["1 hora e 30", [90]],
    ["1 hora e 30 min", [90]],
    ["1h e 30 minutos", [90]],
    // Correção 3 da PR C (sugestão 8): com espaço, a hora e os minutos só valem juntos com "min" depois.
    ["1h 30", [60]],
    ["1h 30 minutos", [90]],
    ["1h 30min", [90]],
    ["1h 45", [60]],
    ["corte 1h 45", [60]],
    ["1h 45 min", [105]],
    ["1h 50,00", [60]],
    ["corte 1h 50 pila", [60]],
    ["1h 2h", [60, 120]],
    ["1h30 às vezes", [90]],
    ["1h30 reais", [60]],
    ["1 h 30 min", [90]],
    ["1h30 min", [90]],
    ["1 hora e 30 minutos", [90]],
    ["1h 30 reais", [60]],
    ["barba 1h 30 reais", [60]],
    ["barba 1h30 reais", [60]],
    ["barba 1 hora e 30 reais", [60]],
    ["corte 1h, 30 reais", [60]],
    ["corte 1h; 30 min", [30, 60]],
    ["corte 1h, 30 min", [30, 60]],
    ["das 9h 30 às 14h", [540, 840]],
    ["uma hora e meia", [90]],
    ["1 hora e meia", [90]],
    ["hora e meia", [90]],
    ["meia hora", [30]],
    ["barba 30", []],
    ["corte 50", []],
    ["R$ 30", []],
    ["", []],
    ["todo dia 30", []],
    ["30 mil", []],
    // Correção 4 (achado 4): "m" sozinho, sem letra depois, é minuto; "m²" é área.
    ["1h 30m", [90]],
    ["1h30m", [90]],
    ["45m", [45]],
    ["10m de atraso", [10]],
    ["3 m²", []],
    ["corte 50, 40 min; barba 35, 1h", [40, 60]],
    ["CORTE 30 MIN", [30]],
    ["Já é uma hora e meia de corte", [90]],
  ])("%s → %j", (mensagem, esperado) => {
    expect([...minutosEscritos([mensagem])].sort((a, b) => a - b)).toEqual(esperado);
  });

  it("cada mensagem é lida separada: '1 hora e' e '30 min' dão 60 e 30", () => {
    const achados = [...minutosEscritos(["1 hora e", "30 min"])].sort((a, b) => a - b);
    expect(achados).toEqual([30, 60]);
  });

  it("o trecho de uma hora composta não conta de novo (1 hora e 30 min é só 90)", () => {
    expect([...minutosEscritos(["1 hora e 30 min"])]).toEqual([90]);
  });

  it("lista vazia de mensagens é conjunto vazio", () => {
    expect(minutosEscritos([]).size).toBe(0);
  });
});

describe("EP2 montarServicosIniciais (3.2)", () => {
  const ju: QuemFaz = { tipo: "unico", id: "00000000-0000-4000-8000-00000000000a", nome: "Ju" };

  it("dois serviços com profissional: resumo com 'Quem faz' e (sugestão) onde couber", () => {
    const r = montarServicosIniciais(
      [
        {
          id: "00000000-0000-4000-8000-000000000001",
          nome: "Corte",
          duracaoMin: 30,
          duracaoSugerida: true,
          tipoPreco: "fixo",
          precoCentavos: 5000,
        },
        {
          id: "00000000-0000-4000-8000-000000000002",
          nome: "Sobrancelha",
          duracaoMin: 10,
          duracaoSugerida: false,
          tipoPreco: "fixo",
          precoCentavos: 1500,
        },
      ],
      ju,
    );
    expect(r.tipo).toBe("mudanca");
    if (r.tipo !== "mudanca") return;
    expect(r.entrada.tipo).toBe("criar_servicos");
    expect(r.entrada.resumo).toBe(
      "Vou criar 2 serviços:\nCorte: 30 min (sugestão), R$ 50,00. Quem faz: Ju.\nSobrancelha: 10 min, R$ 15,00. Quem faz: Ju.",
    );
    expect(r.entrada.rotulo).toBe("2 serviços novos");
    // Cada serviço vem com o item da equipe logo depois.
    expect(r.entrada.itens.map((i) => i.alvo)).toEqual([
      "servico",
      "servico_equipe",
      "servico",
      "servico_equipe",
    ]);
  });

  it("um serviço sem profissional: a linha acaba depois do preço, sem equipe", () => {
    const r = montarServicosIniciais(
      [
        {
          id: "00000000-0000-4000-8000-000000000001",
          nome: "Corte",
          duracaoMin: 30,
          duracaoSugerida: false,
          tipoPreco: "fixo",
          precoCentavos: 5000,
        },
      ],
      { tipo: "nenhum" },
    );
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo).toBe("Vou criar 1 serviço:\nCorte: 30 min, R$ 50,00.");
    expect(r.entrada.rotulo).toBe("Serviço novo: Corte");
    expect(r.entrada.itens.map((i) => i.alvo)).toEqual(["servico"]);
  });
});

describe("EP3 montarSemana (3.3)", () => {
  const dia = (d: 0 | 1 | 2 | 3 | 4 | 5 | 6) => d;
  const semanaAtual = {
    0: [],
    1: [{ inicio: "08:00", fim: "12:00" }],
    2: [{ inicio: "08:00", fim: "12:00" }],
    3: [{ inicio: "08:00", fim: "12:00" }],
    4: [{ inicio: "08:00", fim: "12:00" }],
    5: [{ inicio: "08:00", fim: "12:00" }],
    6: [{ inicio: "08:00", fim: "12:00" }],
  } as ConfiguracaoDoDono["semana"];

  it("7 linhas, na ordem da tela, como ficam depois do sim; domingo fechado", () => {
    const pedidos: PedidoDeDia[] = [
      {
        dia: dia(1),
        intervalos: [{ inicio: "09:00", fim: "19:00" }],
      },
      { dia: dia(2), intervalos: [{ inicio: "09:00", fim: "19:00" }] },
      { dia: dia(3), intervalos: [{ inicio: "09:00", fim: "19:00" }] },
      { dia: dia(4), intervalos: [{ inicio: "09:00", fim: "19:00" }] },
      { dia: dia(5), intervalos: [{ inicio: "09:00", fim: "19:00" }] },
      { dia: dia(6), intervalos: [{ inicio: "09:00", fim: "14:00" }] },
    ];
    const r = montarSemana(semanaAtual, pedidos, [], null);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    const linhas = r.entrada.resumo.split("\n");
    expect(linhas).toEqual([
      "Horário de funcionamento:",
      "Segunda-feira: 09:00 às 19:00.",
      "Terça-feira: 09:00 às 19:00.",
      "Quarta-feira: 09:00 às 19:00.",
      "Quinta-feira: 09:00 às 19:00.",
      "Sexta-feira: 09:00 às 19:00.",
      "Sábado: 09:00 às 14:00.",
      "Domingo: fechado.",
    ]);
    // Só os dias que mudam viram item.
    expect(r.entrada.itens).toHaveLength(6);
    expect(r.entrada.rotulo).toBe("6 dias da semana");
  });

  it("aviso de atendimento fora do horário vem numa linha nova, com a frase de sempre", () => {
    const r = montarSemana(
      semanaAtual,
      [{ dia: dia(6), intervalos: [{ inicio: "09:00", fim: "14:00" }] }],
      [{ dia: dia(6), inicio: "15:00", fim: "16:00", mesmoDia: true }],
      null,
    );
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    const linhas = r.entrada.resumo.split("\n");
    expect(linhas.at(-1)).toBe(
      "1 atendimento já marcado fica fora do novo horário e continua marcado.",
    );
    expect(linhas).toHaveLength(9);
  });

  it("nenhum dia muda: nada_muda com a frase de horário", () => {
    const pedidos: PedidoDeDia[] = [
      { dia: dia(1), intervalos: [{ inicio: "08:00", fim: "12:00" }] },
    ];
    const r = montarSemana(semanaAtual, pedidos, [], null);
    expect(r).toEqual({
      tipo: "nada_muda",
      frase: "Esse já é o horário de funcionamento. Nada muda.",
    });
  });
});

describe("EP4 montarEquipe (3.4)", () => {
  const corte = { id: "00000000-0000-4000-8000-0000000000c1", nome: "Corte" };
  const barba = { id: "00000000-0000-4000-8000-0000000000b1", nome: "Barba" };
  const oculto = { id: "00000000-0000-4000-8000-0000000000d1", nome: "Depilação" };

  it("pessoa nova e pessoa que troca: resumo com vírgulas, antes e agora", () => {
    const r = montarEquipe([
      {
        tipo: "nova",
        id: "00000000-0000-4000-8000-0000000000e1",
        nome: "Ju",
        servicos: [corte, barba],
      },
      {
        tipo: "existente",
        id: "00000000-0000-4000-8000-0000000000e2",
        nome: "Bia",
        antes: [corte],
        depois: [barba, corte],
        ocultos: [],
      },
    ]);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.tipo).toBe("mudar_equipe");
    expect(r.entrada.resumo).toBe(
      "Quem atende:\nJu (novo): Barba, Corte.\nBia: antes Corte, agora Barba, Corte.",
    );
    expect(r.entrada.rotulo).toBe("equipe atualizada");
  });

  it("antes vazio: 'antes nenhum serviço'", () => {
    const r = montarEquipe([
      {
        tipo: "existente",
        id: "00000000-0000-4000-8000-0000000000e2",
        nome: "Bia",
        antes: [],
        depois: [barba],
        ocultos: [],
      },
    ]);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo).toBe("Quem atende:\nBia: antes nenhum serviço, agora Barba.");
  });

  it("pessoa que não muda sai do resumo; se ninguém muda, nada_muda", () => {
    const r = montarEquipe([
      {
        tipo: "existente",
        id: "00000000-0000-4000-8000-0000000000e2",
        nome: "Bia",
        antes: [corte],
        depois: [corte],
        ocultos: [],
      },
    ]);
    expect(r).toEqual({ tipo: "nada_muda", frase: "A equipe já está assim. Nada muda." });
  });

  it("os vínculos ocultos entram no item (antes e depois), mas não no resumo", () => {
    const r = montarEquipe([
      {
        tipo: "existente",
        id: "00000000-0000-4000-8000-0000000000e2",
        nome: "Bia",
        antes: [corte],
        depois: [barba],
        ocultos: [oculto],
      },
    ]);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    const item = r.entrada.itens[0];
    expect(item).toMatchObject({
      alvo: "profissional",
      antes: { servicos: [corte, oculto] },
      depois: { servicos: [barba, oculto] },
    });
    expect(r.entrada.resumo).not.toContain("Depilação");
  });
});

describe("EP5 montarPerguntas (3.5)", () => {
  const revisao = servico("S1", "Revisão", { id: "00000000-0000-4000-8000-000000000011" });
  const diagnostico = servico("S2", "Diagnóstico", { id: "00000000-0000-4000-8000-000000000012" });

  it("pontuação: ! e ? ficam como estão; a pergunta sem pontuação ganha ponto", () => {
    const r = montarPerguntas(
      [revisao],
      ["Tem estacionamento!", "Aceita cartão?", "Qual o modelo"],
    );
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo).toBe(
      "Antes do orçamento de Revisão, vou perguntar:\nTem estacionamento!\nAceita cartão?\nQual o modelo.",
    );
  });

  it("vários serviços: nomes com vírgula e 'e', uma linha por pergunta, com ponto onde falta", () => {
    const r = montarPerguntas(
      [revisao, diagnostico],
      ["Qual é a marca?", "Qual é a quilometragem"],
    );
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo).toBe(
      "Antes do orçamento de Revisão e Diagnóstico, vou perguntar:\nQual é a marca?\nQual é a quilometragem.",
    );
    expect(r.entrada.tipo).toBe("mudar_perguntas");
    expect(r.entrada.rotulo).toBe("perguntas do orçamento");
  });

  it("lista vazia: 'não vou mais fazer perguntas'", () => {
    const comPerguntas = servico("S1", "Revisão", { perguntasDoOrcamento: ["Qual é a marca?"] });
    const r = montarPerguntas([comPerguntas], []);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo).toBe("Antes do orçamento de Revisão, não vou mais fazer perguntas.");
  });

  it("serviço que já tinha perguntas ganha a linha 'Elas entram no lugar das perguntas atuais.'", () => {
    const comPerguntas = servico("S1", "Revisão", { perguntasDoOrcamento: ["Qual é a cor?"] });
    const r = montarPerguntas([comPerguntas], ["Qual é a marca?"]);
    if (r.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(r.entrada.resumo.split("\n").at(-1)).toBe("Elas entram no lugar das perguntas atuais.");
  });

  it("a lista igual à atual: nada_muda, e o resumo cita só os que mudam", () => {
    const igual = servico("S1", "Revisão", { perguntasDoOrcamento: ["Qual é a marca?"] });
    expect(montarPerguntas([igual], ["Qual é a marca?"])).toEqual({
      tipo: "nada_muda",
      frase: "As perguntas antes do orçamento de Revisão já estão assim. Nada muda.",
    });
    const mudaUm = montarPerguntas([igual, diagnostico], ["Qual é a marca?"]);
    if (mudaUm.tipo !== "mudanca") throw new Error("esperava mudança");
    expect(mudaUm.entrada.resumo).toBe(
      "Antes do orçamento de Diagnóstico, vou perguntar:\nQual é a marca?",
    );
    expect(mudaUm.entrada.itens).toHaveLength(1);
  });
});

describe("EP6 montarLigacao (3.6)", () => {
  it("ligar e desligar: resumo, tipo e rótulo", () => {
    expect(montarLigacao(false, true)).toEqual({
      tipo: "mudanca",
      entrada: {
        tipo: "ligar_secretaria",
        itens: [{ alvo: "secretaria", antes: { ligada: false }, depois: { ligada: true } }],
        resumo: "Vou começar a responder os seus clientes. Posso ligar?",
        rotulo: "secretária ligada",
      },
    });
    expect(montarLigacao(true, false)).toEqual({
      tipo: "mudanca",
      entrada: {
        tipo: "ligar_secretaria",
        itens: [{ alvo: "secretaria", antes: { ligada: true }, depois: { ligada: false } }],
        resumo:
          "Vou parar de responder os seus clientes. O que chegar enquanto eu estiver desligada não será respondido por mim, nem depois.",
        rotulo: "secretária desligada",
      },
    });
  });

  it("igual ao que já está: nada_muda com a frase de cada lado", () => {
    expect(montarLigacao(true, true)).toEqual({
      tipo: "nada_muda",
      frase: "Eu já estou ligada. Nada muda.",
    });
    expect(montarLigacao(false, false)).toEqual({
      tipo: "nada_muda",
      frase: "Eu já estou desligada. Nada muda.",
    });
  });
});

describe("EP7 lerFila: seqsDaJanela", () => {
  const base = {
    pedidos: [{ nome: "preparar_preco", entrada: { itens: [] } }],
    seqsDoPedido: [4],
    daFila: false,
  };

  it("chave ausente: aceita, e não aparece no resultado", () => {
    const lida = lerFila(base);
    expect(lida).not.toBeNull();
    expect(lida).not.toHaveProperty("seqsDaJanela");
  });

  it("lista de 1 a 10 inteiros maiores que zero: aceita e devolve", () => {
    expect(JANELA_DO_PRECO_MAX).toBe(10);
    expect(lerFila({ ...base, seqsDaJanela: [1, 2, 3] })?.seqsDaJanela).toEqual([1, 2, 3]);
    const dez = Array.from({ length: 10 }, (_, i) => i + 1);
    expect(lerFila({ ...base, seqsDaJanela: dez })?.seqsDaJanela).toEqual(dez);
  });

  it.each<[string, unknown]>([
    ["lista vazia", []],
    ["11 seqs", Array.from({ length: 11 }, (_, i) => i + 1)],
    ["zero", [0]],
    ["negativo", [-1]],
    ["fracionado", [1.5]],
    ["texto", ["1"]],
    ["não é lista", 3],
    ["nulo", null],
  ])("%s: fora da faixa vira null", (_nome, valor) => {
    expect(lerFila({ ...base, seqsDaJanela: valor })).toBeNull();
  });
});

describe("EP8 guarda: liguei, desliguei e criei", () => {
  it.each<[string, string | null]>([
    ["Eu liguei a secretária.", "liguei"],
    ["Desliguei o atendimento.", "desliguei"],
    ["Criei o serviço.", "criei"],
    ["Não liguei.", null],
    ["Não criei nada.", null],
  ])("%s → %s", (texto, esperado) => {
    expect(termoQueAfirmaGravou(texto)).toBe(esperado);
  });
});

describe("EP9 textos fixos novos entram na varredura", () => {
  it("cada texto fixo novo está em TEXTOS_FIXOS_DE_CONFIG e não afirma que gravou", () => {
    const novos = [
      "O resumo ficou grande demais para confirmar por mensagem. Diga ao dono: Mande menos pessoas por vez ou use o painel, em Profissionais.",
      "Para cada pessoa, mande o código P de quem já está na equipe ou o nome de quem é novo, um dos dois.",
      "Pergunte ao dono quem faz esses serviços (Ju, Bia).",
    ];
    for (const texto of novos) {
      expect(TEXTOS_FIXOS_DE_CONFIG).toContain(texto);
      expect(termoQueAfirmaGravou(texto)).toBeNull();
    }
    // O mínimo para ligar tem as faltas no meio do texto: basta achar o começo.
    expect(TEXTOS_FIXOS_DE_CONFIG.some((t) => t.startsWith("Ainda não dá para ligar: "))).toBe(
      true,
    );
  });
});

// Acerto 5 (PR A): cada montagem que já está como o dono quer diz o item, nomeado (a frase vai ao dono).
describe("acerto 5: a frase de cada montagem diz o que já está assim", () => {
  const revisao = servico("S1", "Revisão", {
    id: "00000000-0000-4000-8000-000000000011",
    descontoMaximoPct: 10,
  });
  const diagnostico = servico("S2", "Diagnóstico", {
    id: "00000000-0000-4000-8000-000000000012",
  });
  const corte = servico("S3", "Corte", { id: "00000000-0000-4000-8000-000000000013" });
  const regras = { descontoMaximoPct: 20, limiteDonoCentavos: 50000 };

  it("desconto de um serviço igual ao atual: diz o serviço", () => {
    expect(montarDesconto({ tipo: "servico", servico: revisao, pctNova: 10 })).toEqual({
      tipo: "nada_muda",
      frase: "O desconto do serviço Revisão já está assim. Nada muda.",
    });
  });

  it("desconto da empresa: só porcentagem, só limite, ou os dois (conforme o pedido)", () => {
    expect(montarDesconto({ tipo: "geral", regras, pctNova: 20 })).toEqual({
      tipo: "nada_muda",
      frase: "O desconto máximo da empresa já está assim. Nada muda.",
    });
    expect(montarDesconto({ tipo: "geral", regras, limiteNovo: 50000 })).toEqual({
      tipo: "nada_muda",
      frase: "O valor acima do qual você decide já está assim. Nada muda.",
    });
    expect(montarDesconto({ tipo: "geral", regras, pctNova: 20, limiteNovo: 50000 })).toEqual({
      tipo: "nada_muda",
      frase: "As regras de desconto da empresa já estão assim. Nada muda.",
    });
  });

  it("preço: um serviço diz o preço dele; dois ou mais dizem os nomes, na ordem do pedido", () => {
    expect(
      montarPreco([{ servico: revisao, precoCentavos: 5000, tipoPreco: "fixo" }], null),
    ).toEqual({ tipo: "nada_muda", frase: "Revisão já está em R$ 50,00. Nada muda." });
    expect(
      montarPreco(
        [
          { servico: revisao, precoCentavos: 5000, tipoPreco: "fixo" },
          { servico: diagnostico, precoCentavos: 5000, tipoPreco: "fixo" },
        ],
        null,
      ),
    ).toEqual({
      tipo: "nada_muda",
      frase: "Os preços de Revisão e Diagnóstico já estão assim. Nada muda.",
    });
    expect(
      montarPreco(
        [
          { servico: corte, precoCentavos: 5000, tipoPreco: "fixo" },
          { servico: revisao, precoCentavos: 5000, tipoPreco: "fixo" },
          { servico: diagnostico, precoCentavos: 5000, tipoPreco: "fixo" },
        ],
        null,
      ),
    ).toEqual({
      tipo: "nada_muda",
      frase: "Os preços de Corte, Revisão e Diagnóstico já estão assim. Nada muda.",
    });
  });

  it("perguntas de orçamento: diz os serviços, também com um só", () => {
    const perguntas = ["Qual é a marca?"];
    const comPerguntas = (base: ServicoDaConfiguracao): ServicoDaConfiguracao => ({
      ...base,
      perguntasDoOrcamento: perguntas,
    });
    expect(montarPerguntas([comPerguntas(revisao)], perguntas)).toEqual({
      tipo: "nada_muda",
      frase: "As perguntas antes do orçamento de Revisão já estão assim. Nada muda.",
    });
    expect(montarPerguntas([comPerguntas(revisao), comPerguntas(diagnostico)], perguntas)).toEqual({
      tipo: "nada_muda",
      frase: "As perguntas antes do orçamento de Revisão e Diagnóstico já estão assim. Nada muda.",
    });
  });

  it("atendimento: diz só os campos pedidos, na ordem do texto; um campo usa 'já está'", () => {
    expect(
      montarAtendimento(
        { nomeAtendente: "Bia", tom: "informal", informarPrecos: true, endereco: "Rua X, 1" },
        { tom: "informal" },
      ),
    ).toEqual({ tipo: "nada_muda", frase: "O tom já está assim. Nada muda." });
    expect(
      montarAtendimento(
        { nomeAtendente: "Bia", tom: "informal", informarPrecos: true, endereco: "Rua X, 1" },
        { nome: "Bia", tom: "informal" },
      ),
    ).toEqual({
      tipo: "nada_muda",
      frase: "O nome da atendente e o tom já estão assim. Nada muda.",
    });
    expect(
      montarAtendimento(
        { nomeAtendente: "Bia", tom: "informal", informarPrecos: true, endereco: "Rua X, 1" },
        { dizerQuantoCusta: true, endereco: "Rua X, 1", tom: "informal", nome: "Bia" },
      ),
    ).toEqual({
      tipo: "nada_muda",
      frase:
        "O nome da atendente, o tom, o endereço e a regra de dizer quanto custa já estão assim. Nada muda.",
    });
  });
});
