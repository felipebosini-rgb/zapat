import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroSecretariaOrcamentos } from "../src/db/secretaria-orcamentos.ts";
import { ehSimClaro } from "../src/secretaria/confirmacao.ts";
import {
  DEFINICOES_FERRAMENTAS,
  DEFINICOES_ORCAMENTO,
  executarFerramenta,
  NOMES_FERRAMENTAS,
  NOMES_FERRAMENTAS_ORCAMENTO,
  PALAVRAS_EXTRAS_DO_ACEITE,
  type ResultadoFerramenta,
  VezPerdidaNoTurno,
} from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
} from "./ajudantes/agenda.ts";
import { DEFINICOES_DAS_10_COM_PERGUNTAR_AO_DONO } from "./ajudantes/definicoes-pr-a.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  aprovarComoDono,
  type CenaOrc,
  cenaOrcamentos,
  definirConfig,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  pngDe,
  semearPedido,
  semearServicoOrc,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  ambienteDeFerramentas,
  type MontagemFerramentas,
  pedidoDeMechas,
} from "./ajudantes/orcamentos-cerebro.ts";
import {
  avisosDe,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
  o = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(o);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const json = (r: ResultadoFerramenta): Record<string, unknown> =>
  JSON.parse(r.conteudo) as Record<string, unknown>;

const cena = (regras?: { desconto?: number; limite?: number | null; validade?: number }) =>
  cenaOrcamentos(a, s, regras);

async function montar(c: CenaOrc, opc = {}): Promise<MontagemFerramentas> {
  return ambienteDeFerramentas(s, o, c, opc);
}

/** Pede Mechas pela ferramenta e devolve o id do orçamento. */
async function pedirMechas(t: MontagemFerramentas, c: CenaOrc): Promise<string> {
  const r = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
  const id = json(r).orcamento_id;
  if (r.erro || typeof id !== "string") {
    throw new Error(`pedido recusado: ${r.conteudo}`);
  }
  return id;
}

/** Pede, o dono aprova com `valor`: o orçamento fica `enviado`. */
async function enviarMechas(t: MontagemFerramentas, c: CenaOrc, valor = 35_000): Promise<string> {
  const id = await pedirMechas(t, c);
  await aprovarComoDono(a, c.empresa, id, c.conta, { valor });
  return id;
}

// ---------------------------------------------------------------------------------------------
// As definições
// ---------------------------------------------------------------------------------------------

function propriedadesDe(v: unknown, achadas = new Set<string>()): Set<string> {
  if (Array.isArray(v)) {
    for (const x of v) {
      propriedadesDe(x, achadas);
    }
  } else if (typeof v === "object" && v !== null) {
    const o2 = v as Record<string, unknown>;
    if (typeof o2.properties === "object" && o2.properties !== null) {
      for (const nome of Object.keys(o2.properties)) {
        achadas.add(nome);
      }
    }
    for (const x of Object.values(o2)) {
      propriedadesDe(x, achadas);
    }
  }
  return achadas;
}

describe("OB-F1. as definições", () => {
  it("as 10 de hoje ficam byte a byte iguais à cópia congelada (com perguntar_ao_dono)", () => {
    expect(JSON.stringify(DEFINICOES_FERRAMENTAS)).toBe(DEFINICOES_DAS_10_COM_PERGUNTAR_AO_DONO);
    expect(DEFINICOES_FERRAMENTAS).toHaveLength(10);
    expect(NOMES_FERRAMENTAS).toHaveLength(10);
    expect(DEFINICOES_FERRAMENTAS.map((f) => f.name)).toEqual([...NOMES_FERRAMENTAS]);
  });

  it("as 4 novas, em ordem fixa", () => {
    expect(NOMES_FERRAMENTAS_ORCAMENTO).toEqual([
      "ver_orcamentos",
      "pedir_orcamento",
      "aplicar_desconto",
      "responder_orcamento",
    ]);
    expect(DEFINICOES_ORCAMENTO.map((f) => f.name)).toEqual([...NOMES_FERRAMENTAS_ORCAMENTO]);
    // Nenhuma tem o nome de uma das 10.
    for (const f of DEFINICOES_ORCAMENTO) {
      expect(NOMES_FERRAMENTAS as readonly string[]).not.toContain(f.name);
    }
  });

  it("todas são estritas (additionalProperties: false), com campos obrigatórios que existem", () => {
    for (const f of DEFINICOES_ORCAMENTO) {
      const e = f.input_schema as {
        type: string;
        properties: Record<string, unknown>;
        required: string[];
        additionalProperties: boolean;
      };
      expect(e.type).toBe("object");
      expect(e.additionalProperties).toBe(false);
      for (const r of e.required) {
        expect(Object.keys(e.properties)).toContain(r);
      }
      expect(f.description.length).toBeGreaterThan(40);
    }
  });

  it("nenhuma tem campo de empresa, telefone, cliente, preço, valor, desconto, centavo, ator ou conta", () => {
    const proibidos = /empresa|telefone|whatsapp|cliente|preco|valor|desconto|centavo|ator|conta/i;
    const todos = [...propriedadesDe(DEFINICOES_ORCAMENTO.map((f) => f.input_schema))];
    expect(todos.sort()).toEqual([
      "descricao",
      "orcamento_id",
      "percentual",
      "resposta",
      "respostas",
      "servico_id",
    ]);
    for (const nome of todos) {
      expect(nome).not.toMatch(proibidos);
    }
  });

  it("as chaves estão em ordem alfabética em todos os níveis (o prefixo do cache não muda por acaso)", () => {
    const ordenado = (x: unknown): boolean => {
      if (Array.isArray(x)) {
        return x.every(ordenado);
      }
      if (typeof x === "object" && x !== null) {
        const chaves = Object.keys(x);
        return (
          chaves.every((k, i) => i === 0 || (chaves[i - 1] ?? "") <= k) &&
          Object.values(x).every(ordenado)
        );
      }
      return true;
    };
    for (const f of DEFINICOES_ORCAMENTO) {
      expect(ordenado(f.input_schema), f.name).toBe(true);
    }
  });

  it("a resposta é só 'aceito' ou 'recusado' e o percentual é um inteiro", () => {
    const resp = DEFINICOES_ORCAMENTO.find((f) => f.name === "responder_orcamento")
      ?.input_schema as {
      properties: { resposta: { enum: string[] } };
    };
    expect(resp.properties.resposta.enum).toEqual(["aceito", "recusado"]);
    const desc = DEFINICOES_ORCAMENTO.find((f) => f.name === "aplicar_desconto")?.input_schema as {
      properties: { percentual: { type: string } };
    };
    expect(desc.properties.percentual.type).toBe("integer");
  });
});

// ---------------------------------------------------------------------------------------------
// Sem orçamentos ligados as 4 não existem
// ---------------------------------------------------------------------------------------------

describe("OB-F2. conversa sem orçamentos ligados", () => {
  const entradas: Array<[string, Record<string, unknown>]> = [
    ["ver_orcamentos", {}],
    ["pedir_orcamento", { descricao: "x", respostas: [] }],
    ["aplicar_desconto", { servico_id: "00000000-0000-4000-8000-000000000000", percentual: 5 }],
    [
      "responder_orcamento",
      { orcamento_id: "00000000-0000-4000-8000-000000000000", resposta: "recusado" },
    ],
  ];

  it.each(entradas)(
    "%s dá ferramenta_desconhecida (módulo montado, conversa desligada)",
    async (nome, entrada) => {
      const c = await cena();
      const t = await montar(c, { ligados: false });
      const r = await executarFerramenta(t.amb, nome, entrada);
      expect(r).toEqual({
        conteudo: JSON.stringify({ erro: "ferramenta_desconhecida" }),
        erro: true,
      });
    },
  );

  it.each(entradas)("%s dá ferramenta_desconhecida (sem o módulo)", async (nome, entrada) => {
    const c = await cena();
    const t = await montar(c, { semModulo: true });
    const r = await executarFerramenta(t.amb, nome, entrada);
    expect(json(r)).toEqual({ erro: "ferramenta_desconhecida" });
  });

  it("nada é gravado quando o modelo inventa uma delas", async () => {
    const c = await cena();
    const t = await montar(c, { ligados: false });
    await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
  });
});

describe("OB-F3. entrada estrita", () => {
  it.each([
    ["pedir_orcamento", { descricao: "x", respostas: [], valor: 100 }],
    ["pedir_orcamento", { descricao: "x", respostas: [], preco: 100 }],
    ["pedir_orcamento", { descricao: "x", respostas: [], telefone: "+5511999999999" }],
    ["pedir_orcamento", { descricao: "x", respostas: [], empresa_id: "x" }],
    ["aplicar_desconto", { servico_id: "x", percentual: 5, valor: 10 }],
    ["aplicar_desconto", { servico_id: "x", percentual: "5" }],
    ["aplicar_desconto", { servico_id: "x" }],
    ["responder_orcamento", { orcamento_id: "x", resposta: "aceito", valor: 1 }],
    ["responder_orcamento", { orcamento_id: "x", resposta: "talvez" }],
    ["ver_orcamentos", { cliente_id: "x" }],
  ] as Array<[string, Record<string, unknown>]>)(
    "%s com %j é recusada (entrada_invalida)",
    async (nome, entrada) => {
      const c = await cena();
      const t = await montar(c);
      const r = await executarFerramenta(t.amb, nome, entrada);
      expect(r.erro).toBe(true);
      expect(json(r).erro).toBe("entrada_invalida");
      expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// ver_servicos
// ---------------------------------------------------------------------------------------------

describe("OB-F4. ver_servicos", () => {
  it("serviço fixo sem desconto sai exatamente como hoje (sem campo novo)", async () => {
    const c = await cena({ desconto: 0 });
    // O mundo tem Mechas e Progressiva; a conferência é do Corte (fixo, sem desconto).
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "ver_servicos", {});
    const corte = (json(r).servicos as Array<Record<string, unknown>>).find(
      (x) => x.nome === "Corte",
    );
    expect(corte).toEqual({
      id: c.corte,
      nome: "Corte",
      duracao_min: 30,
      preco: "R$ 50,00",
      profissionais: [{ id: c.profissional, nome: "Ju" }],
    });
  });

  it("a partir de e sob orçamento: o preço vira texto, o tipo aparece e as perguntas vêm junto", async () => {
    const c = await cena();
    const t = await montar(c);
    const servicos = json(await executarFerramenta(t.amb, "ver_servicos", {})).servicos as Array<
      Record<string, unknown>
    >;
    const por = Object.fromEntries(servicos.map((x) => [x.nome as string, x]));
    expect(por.Mechas).toMatchObject({
      tipo_preco: "sob_orcamento",
      preco: "sob orçamento",
      perguntas_orcamento: ["Qual a cor desejada?", "Já tem química no cabelo?"],
    });
    expect(por.Progressiva).toMatchObject({
      tipo_preco: "a_partir_de",
      preco: "a partir de R$ 180,00",
      perguntas_orcamento: ["Qual o comprimento do cabelo?"],
    });
    // O número interno do "sob orçamento" não aparece em lugar nenhum.
    expect(JSON.stringify(servicos)).not.toContain("1.234,00");
    expect(JSON.stringify(servicos)).not.toContain("123400");
    // O fixo com desconto traz o tipo e o máximo.
    expect(por.Corte).toMatchObject({
      tipo_preco: "fixo",
      desconto_ate_percentual: 10,
      preco: "R$ 50,00",
    });
    expect(por.Corte).not.toHaveProperty("perguntas_orcamento");
    expect(por.Mechas).not.toHaveProperty("desconto_ate_percentual");
  });

  it("o desconto do serviço vale sobre o da empresa e 0 % não aparece", async () => {
    const c = await cena({ desconto: 0 });
    const barba = await semearServicoOrc(a, c.empresa, { nome: "Barba", descontoMaximoPct: 15 });
    await semearProfissional(a, c.empresa, { nome: "Teo", servicos: [barba] });
    const t = await montar(c);
    const servicos = json(await executarFerramenta(t.amb, "ver_servicos", {})).servicos as Array<
      Record<string, unknown>
    >;
    expect(servicos.find((x) => x.nome === "Barba")).toMatchObject({ desconto_ate_percentual: 15 });
    expect(servicos.find((x) => x.nome === "Corte")).not.toHaveProperty("desconto_ate_percentual");
  });

  it("com preços desligados o mínimo não aparece, mas 'sob orçamento' continua sem número", async () => {
    const c = await cena();
    await definirConfig(a, c.empresa, { informarPrecos: false });
    const t = await montar(c);
    const servicos = json(await executarFerramenta(t.amb, "ver_servicos", {})).servicos as Array<
      Record<string, unknown>
    >;
    const por = Object.fromEntries(servicos.map((x) => [x.nome as string, x]));
    expect(por.Progressiva?.preco).toBe("o estabelecimento informa");
    expect(por.Mechas?.preco).toBe("sob orçamento");
    expect(por.Corte?.preco).toBe("o estabelecimento informa");
  });

  it("conversa com orçamentos desligados (módulo montado): o tipo protege o preço, sem perguntas nem desconto", async () => {
    const c = await cena();
    const t = await montar(c, { ligados: false });
    const servicos = json(await executarFerramenta(t.amb, "ver_servicos", {})).servicos as Array<
      Record<string, unknown>
    >;
    const por = Object.fromEntries(servicos.map((x) => [x.nome as string, x]));
    expect(por.Mechas).toMatchObject({ preco: "sob orçamento", tipo_preco: "sob_orcamento" });
    expect(por.Mechas).not.toHaveProperty("perguntas_orcamento");
    expect(por.Corte).toEqual({
      id: c.corte,
      nome: "Corte",
      duracao_min: 30,
      preco: "R$ 50,00",
      profissionais: [{ id: c.profissional, nome: "Ju" }],
    });
  });

  it("sem o módulo, a resposta é a de hoje, com o preço de cada serviço como está no banco", async () => {
    const c = await cena();
    const t = await montar(c, { semModulo: true });
    const servicos = json(await executarFerramenta(t.amb, "ver_servicos", {})).servicos as Array<
      Record<string, unknown>
    >;
    for (const x of servicos) {
      expect(Object.keys(x).sort()).toEqual([
        "duracao_min",
        "id",
        "nome",
        "preco",
        "profissionais",
      ]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// ver_orcamentos
// ---------------------------------------------------------------------------------------------

describe("OB-F5. ver_orcamentos", () => {
  it("sem orçamentos: lista vazia e uma observação", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = json(await executarFerramenta(t.amb, "ver_orcamentos", {}));
    expect(r.orcamentos).toEqual([]);
    expect(r.observacao).toBeTypeOf("string");
  });

  it("mostra situação, valor e validade só quando enviado ou aceito (nunca o texto do pedido)", async () => {
    const c = await cena();
    const t = await montar(c);
    const esperando = await pedirMechas(t, c);
    const enviado = await enviarMechas(t, c, 35_000);
    const venceu = await enviarMechas(t, c, 40_000);
    await vencerPrazo(a, c.empresa, venceu, 1);
    const r = json(await executarFerramenta(t.amb, "ver_orcamentos", {}));
    const lista = r.orcamentos as Array<Record<string, unknown>>;
    const por = Object.fromEntries(lista.map((x) => [x.id as string, x]));
    expect(por[esperando]).toEqual({
      id: esperando,
      tipo: "orcamento",
      servico: "Mechas",
      situacao: "esperando_o_responsavel",
    });
    expect(por[enviado]).toMatchObject({ situacao: "enviado", valor: "R$ 350,00" });
    expect(por[enviado]?.valido_ate).toMatch(/^\d{2}\/\d{2}$/);
    expect(por[venceu]).toEqual({
      id: venceu,
      tipo: "orcamento",
      servico: "Mechas",
      situacao: "vencido",
      orientacao: expect.stringContaining("pedir_orcamento"),
    });
    expect(JSON.stringify(r)).not.toContain("mechas californianas");
  });

  it("o desconto pela regra aparece como 'desconto' e o pedido especial como 'pedido especial'", async () => {
    const c = await cena();
    const t = await montar(c);
    await executarFerramenta(t.amb, "aplicar_desconto", { servico_id: c.corte, percentual: 10 });
    await executarFerramenta(t.amb, "pedir_orcamento", {
      descricao: "Pacote de casamento",
      respostas: [],
    });
    const lista = json(await executarFerramenta(t.amb, "ver_orcamentos", {})).orcamentos as Array<
      Record<string, unknown>
    >;
    expect(lista.map((x) => [x.tipo, x.servico, x.situacao])).toEqual(
      expect.arrayContaining([
        ["desconto", "Corte", "enviado"],
        ["orcamento", "pedido especial", "esperando_o_responsavel"],
      ]),
    );
  });

  it("não mostra o orçamento de outro telefone nem de outra empresa", async () => {
    const c = await cena();
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    await semearPedido(a, c.empresa, outra, { servicoId: c.mechas });
    const c2 = await cena();
    await semearPedido(a, c2.empresa, c2.conv, { servicoId: c2.mechas });
    const t = await montar(c);
    expect(json(await executarFerramenta(t.amb, "ver_orcamentos", {})).orcamentos).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// pedir_orcamento
// ---------------------------------------------------------------------------------------------

describe("OB-F6. pedir_orcamento", () => {
  it("sob orçamento: cria o pedido esperando o responsável, com a orientação de não estimar", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
    expect(r.erro).toBe(false);
    const j = json(r);
    expect(j).toMatchObject({ situacao: "esperando_o_responsavel", fotos_ligadas: 0 });
    expect(j.orientacao).toEqual(
      expect.stringContaining("o responsável vai passar o valor por aqui"),
    );
    expect(j.orientacao).toEqual(expect.stringContaining("Não estime"));
    const l = await orcamentoDoBanco(a, c.empresa, String(j.orcamento_id));
    expect(l).toMatchObject({ estado: "esperando_dono", servico_id: c.mechas, origem: "pedido" });
    const avisos = (await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento");
    expect(avisos).toHaveLength(1);
  });

  it("a conversa continua ativa (R8) e o turno não chama o dono", async () => {
    const c = await cena();
    const t = await montar(c);
    await pedirMechas(t, c);
    expect(t.amb.turno.chamouDono).toBe(false);
    expect((await s.conversas.lerConversa(c.empresa, c.conv.id))?.estado).toBe("ativa");
  });

  it("liga as fotos soltas da conversa ao pedido", async () => {
    const c = await cena();
    const t = await montar(c);
    const g = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "olha", {
      bytes: pngDe(200),
    });
    expect(g.ok).toBe(true);
    const r = json(await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas)));
    expect(r.fotos_ligadas).toBe(1);
  });

  it("pedido especial (sem servico_id) e a partir de com a pergunta respondida passam", async () => {
    const c = await cena();
    const t = await montar(c);
    const especial = await executarFerramenta(t.amb, "pedir_orcamento", {
      descricao: "Pacote de casamento para 6 pessoas",
      respostas: [],
    });
    expect(especial.erro).toBe(false);
    const progressiva = await executarFerramenta(t.amb, "pedir_orcamento", {
      servico_id: c.progressiva,
      descricao: "Progressiva",
      respostas: ["Até a cintura"],
    });
    expect(progressiva.erro).toBe(false);
  });

  it("faltam respostas: recusa e devolve as perguntas que faltam, sem gravar", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "pedir_orcamento", {
      servico_id: c.mechas,
      descricao: "Mechas",
      respostas: ["Loiro mel"],
    });
    expect(r.erro).toBe(true);
    expect(json(r)).toMatchObject({
      erro: "faltam_respostas",
      perguntas_que_faltam: ["Já tem química no cabelo?"],
    });
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
  });

  it("serviço fixo: recusa e manda dizer o preço da tabela", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "pedir_orcamento", {
      servico_id: c.corte,
      descricao: "Corte",
      respostas: [],
    });
    expect(json(r)).toMatchObject({ erro: "preco_de_tabela" });
    expect(String(json(r).orientacao)).toContain("preço");
  });

  it("serviço de outra empresa e id inexistente dão a mesma recusa", async () => {
    const c = await cena();
    const c2 = await cena();
    const t = await montar(c);
    const outra = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c2.mechas));
    const inexistente = await executarFerramenta(
      t.amb,
      "pedir_orcamento",
      pedidoDeMechas("00000000-0000-4000-8000-000000000000"),
    );
    const semForma = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas("abc"));
    expect(outra).toEqual(inexistente);
    expect(semForma).toEqual(inexistente);
    expect(json(outra).erro).toBe("servico_nao_encontrado");
  });

  it("descrição vazia ou longa demais e respostas demais: dado_invalido", async () => {
    const c = await cena();
    const t = await montar(c);
    for (const entrada of [
      { servico_id: c.mechas, descricao: "   ", respostas: ["a", "b"] },
      { servico_id: c.mechas, descricao: "x".repeat(1001), respostas: ["a", "b"] },
      { descricao: "x", respostas: ["1", "2", "3", "4", "5", "6"] },
    ]) {
      const r = await executarFerramenta(t.amb, "pedir_orcamento", entrada);
      expect(json(r).erro).toBe("dado_invalido");
    }
  });

  it("o quarto pedido (limite de 3 esperando) chama o dono sozinho", async () => {
    const c = await cena();
    const t = await montar(c);
    await pedirMechas(t, c);
    await pedirMechas(t, c);
    await pedirMechas(t, c);
    const r = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
    expect(json(r).erro).toBe("limite_orcamentos");
    expect(t.amb.turno.chamouDono).toBe(true);
    const conversa = await s.conversas.lerConversa(c.empresa, c.conv.id);
    expect(conversa).toMatchObject({ estado: "precisa_do_dono", motivoDono: "orcamento" });
    // Depois de chamar o dono, as ferramentas de orçamento também param (R8).
    const depois = await executarFerramenta(t.amb, "ver_orcamentos", {});
    expect(json(depois).erro).toBe("conversa_com_o_responsavel");
  });
});

// ---------------------------------------------------------------------------------------------
// aplicar_desconto
// ---------------------------------------------------------------------------------------------

describe("OB-F7. aplicar_desconto", () => {
  it("dentro da regra: o backend devolve preço, porcentagem, valor e 'válido até'", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 10,
    });
    expect(r.erro).toBe(false);
    expect(json(r)).toMatchObject({
      situacao: "enviado",
      preco: "R$ 50,00",
      percentual: 10,
      valor_com_desconto: "R$ 45,00",
    });
    expect(json(r).valido_ate).toMatch(/^\d{2}\/\d{2}$/);
    const l = await orcamentoDoBanco(a, c.empresa, String(json(r).orcamento_id));
    expect(l).toMatchObject({ estado: "enviado", valor_centavos: 4500, origem: "desconto" });
  });

  it("arredonda a favor do negócio: R$ 49,99 com 7 % dá R$ 46,50", async () => {
    const c = await cena();
    const t = await montar(c);
    const barba = await semearServicoOrc(a, c.empresa, {
      nome: "Barba",
      precoCentavos: 4999,
      descontoMaximoPct: 7,
    });
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: barba,
      percentual: 7,
    });
    expect(json(r)).toMatchObject({ preco: "R$ 49,99", valor_com_desconto: "R$ 46,50" });
  });

  it("um desconto novo substitui o anterior do mesmo serviço", async () => {
    const c = await cena();
    const t = await montar(c);
    const primeiro = json(
      await executarFerramenta(t.amb, "aplicar_desconto", { servico_id: c.corte, percentual: 5 }),
    );
    const segundo = json(
      await executarFerramenta(t.amb, "aplicar_desconto", { servico_id: c.corte, percentual: 10 }),
    );
    expect((await orcamentoDoBanco(a, c.empresa, String(primeiro.orcamento_id))).estado).toBe(
      "cancelado",
    );
    expect((await orcamentoDoBanco(a, c.empresa, String(segundo.orcamento_id))).estado).toBe(
      "enviado",
    );
  });

  it("acima do máximo: vai ao dono, sem valor, e a conversa continua ativa", async () => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 15,
    });
    expect(r.erro).toBe(false);
    const j = json(r);
    expect(j.situacao).toBe("esperando_o_responsavel");
    expect(JSON.stringify(j)).not.toMatch(/R\$|valor_com_desconto/);
    const l = await orcamentoDoBanco(a, c.empresa, String(j.orcamento_id));
    expect(l).toMatchObject({ estado: "esperando_dono", percentual_pedido: 15 });
    expect(t.amb.turno.chamouDono).toBe(false);
    const avisos = (await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento");
    expect(avisos.map((x) => x.motivo)).toEqual(["desconto"]);
  });

  it("valor acima do limite do dono vai ao dono, mesmo dentro do máximo", async () => {
    const c = await cena({ desconto: 10, limite: 4000 });
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 5,
    });
    expect(json(r).situacao).toBe("esperando_o_responsavel");
  });

  it("máximo 0: recusa sem_desconto e manda chamar o responsável", async () => {
    const c = await cena({ desconto: 0 });
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 5,
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("sem_desconto");
    expect(String(json(r).orientacao)).toContain("chamar_dono");
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
  });

  it("serviço que não é fixo recusa so_preco_fixo; preços desligados recusam", async () => {
    const c = await cena();
    const t = await montar(c);
    const so = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.mechas,
      percentual: 5,
    });
    expect(json(so).erro).toBe("so_preco_fixo");
    await definirConfig(a, c.empresa, { informarPrecos: false });
    const desligados = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 5,
    });
    expect(json(desligados).erro).toBe("precos_desligados");
  });

  it("serviço de outra empresa e id inexistente dão a mesma recusa", async () => {
    const c = await cena();
    const c2 = await cena();
    const t = await montar(c);
    const outra = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c2.corte,
      percentual: 5,
    });
    const nenhum = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: "00000000-0000-4000-8000-000000000000",
      percentual: 5,
    });
    expect(outra).toEqual(nenhum);
    expect(json(outra).erro).toBe("servico_nao_encontrado");
  });

  it.each([0, 101, -3, 5.5])("percentual %s: dado_invalido", async (percentual) => {
    const c = await cena();
    const t = await montar(c);
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual,
    });
    expect(json(r).erro).toBe("dado_invalido");
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
  });

  it("o limite de pedidos esperando também chama o dono, com o motivo desconto", async () => {
    const c = await cena();
    const t = await montar(c);
    for (let i = 0; i < 3; i += 1) {
      await executarFerramenta(t.amb, "aplicar_desconto", { servico_id: c.corte, percentual: 15 });
    }
    const r = await executarFerramenta(t.amb, "aplicar_desconto", {
      servico_id: c.corte,
      percentual: 15,
    });
    expect(json(r).erro).toBe("limite_orcamentos");
    expect(t.amb.turno.chamouDono).toBe(true);
    expect((await s.conversas.lerConversa(c.empresa, c.conv.id))?.motivoDono).toBe("desconto");
  });
});

// ---------------------------------------------------------------------------------------------
// responder_orcamento e o aceite (R5)
// ---------------------------------------------------------------------------------------------

describe("OB-F8. responder_orcamento", () => {
  it("aceito sem o 'sim' do cliente depois do envio: sem_confirmacao_do_cliente, nada muda", async () => {
    const c = await cena();
    const t = await montar(c);
    const id = await enviarMechas(t, c);
    t.aceitePermitido = false;
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("sem_confirmacao_do_cliente");
    expect(String(json(r).orientacao)).toContain("Pergunte ao cliente se aceita");
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("enviado");
    expect(t.conferidos).toHaveLength(1);
    expect(t.conferidos[0]?.enviadoEm).toBeInstanceOf(Date);
  });

  it("aceito com o 'sim' conferido: registra e manda oferecer horários (serviço de agenda)", async () => {
    const c = await cena();
    const t = await montar(c);
    const id = await enviarMechas(t, c);
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(r.erro).toBe(false);
    expect(json(r)).toMatchObject({ ok: true, resposta: "aceito", servico: "Mechas" });
    expect(String(json(r).orientacao)).toContain("Ofereça horários");
    expect(String(json(r).orientacao)).toContain("valor do orçamento aceito");
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("aceito");
  });

  it("aceito de um pedido especial: sem oferecer horários", async () => {
    const c = await cena();
    const t = await montar(c);
    const r0 = json(
      await executarFerramenta(t.amb, "pedir_orcamento", { descricao: "Pacote", respostas: [] }),
    );
    const id = String(r0.orcamento_id);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 90_000 });
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(String(json(r).orientacao)).not.toContain("horários");
    expect(json(r).servico).toBe("pedido especial");
  });

  it("recusado não exige o 'sim' (e nem consulta o verificador)", async () => {
    const c = await cena();
    const t = await montar(c);
    const id = await enviarMechas(t, c);
    t.aceitePermitido = false;
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "recusado",
    });
    expect(r.erro).toBe(false);
    expect(json(r)).toMatchObject({ ok: true, resposta: "recusado" });
    expect(t.conferidos).toHaveLength(0);
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("recusado");
  });

  it("orçamento de outro telefone, de outra empresa, inexistente ou ainda esperando: a mesma recusa", async () => {
    const c = await cena();
    const t = await montar(c);
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const alheio = await semearPedido(a, c.empresa, outra, { servicoId: c.mechas });
    await aprovarComoDono(a, c.empresa, alheio, c.conta);
    const c2 = await cena();
    const deOutraEmpresa = await semearPedido(a, c2.empresa, c2.conv, { servicoId: c2.mechas });
    await aprovarComoDono(a, c2.empresa, deOutraEmpresa, c2.conta);
    const esperando = await pedirMechas(t, c);
    const recusas = [];
    for (const id of [
      alheio,
      deOutraEmpresa,
      "00000000-0000-4000-8000-000000000000",
      "abc",
      esperando,
    ]) {
      recusas.push(
        await executarFerramenta(t.amb, "responder_orcamento", {
          orcamento_id: id,
          resposta: "aceito",
        }),
      );
    }
    for (const r of recusas) {
      expect(r).toEqual(recusas[0]);
    }
    expect(json(recusas[0] as ResultadoFerramenta).erro).toBe("orcamento_nao_encontrado");
    expect((await orcamentoDoBanco(a, c.empresa, alheio)).estado).toBe("enviado");
  });

  it("vencido e já respondido têm recusas próprias", async () => {
    const c = await cena();
    const t = await montar(c);
    const vencido = await enviarMechas(t, c, 35_000);
    await vencerPrazo(a, c.empresa, vencido, 1);
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: vencido,
      resposta: "aceito",
    });
    expect(json(r).erro).toBe("orcamento_vencido");
    const valendo = await enviarMechas(t, c, 36_000);
    await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: valendo,
      resposta: "recusado",
    });
    const de_novo = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: valendo,
      resposta: "aceito",
    });
    expect(json(de_novo).erro).toBe("ja_respondido");
  });
});

// ---------------------------------------------------------------------------------------------
// Erros e vez
// ---------------------------------------------------------------------------------------------

describe("OB-F9. erros do banco e a vez do turno", () => {
  it("erro inesperado: recusa erro_interno, e o log leva só tipo e código (nunca texto)", async () => {
    const c = await cena();
    const quebrado = {
      ...o.sec,
      pedirOrcamento: async () => {
        throw new Error("SEGREDO-DA-CONVERSA-123");
      },
    };
    const t = await montar(c, { modulo: quebrado });
    const r = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
    expect(json(r)).toEqual({ erro: "erro_interno" });
    expect(t.logs).toEqual([
      { ferramenta: "pedir_orcamento", tipo: "Error", codigo: "inesperado" },
    ]);
    expect(JSON.stringify(t.logs)).not.toContain("SEGREDO");
  });

  it("erro do módulo de orçamentos entra no log pelo código fixo", async () => {
    const c = await cena();
    const quebrado = {
      ...o.sec,
      orcamentosDoCliente: async () => {
        throw new ErroSecretariaOrcamentos("erro_interno");
      },
    };
    const t = await montar(c, { modulo: quebrado });
    const r = await executarFerramenta(t.amb, "ver_orcamentos", {});
    expect(json(r)).toEqual({ erro: "erro_interno" });
    expect(t.logs).toEqual([
      { ferramenta: "ver_orcamentos", tipo: "ErroSecretariaOrcamentos", codigo: "erro_interno" },
    ]);
  });

  it("vez perdida num orçamento para o turno inteiro (VezPerdidaNoTurno)", async () => {
    const c = await cena();
    const perdida = {
      ...o.sec,
      aplicarDesconto: async () => {
        throw new ErroSecretariaOrcamentos("vez_perdida");
      },
    };
    const t = await montar(c, { modulo: perdida });
    await expect(
      executarFerramenta(t.amb, "aplicar_desconto", { servico_id: c.corte, percentual: 5 }),
    ).rejects.toBeInstanceOf(VezPerdidaNoTurno);
  });

  it("com a vez de outro turno, nada é gravado", async () => {
    const c = await cena();
    const t = await montar(c);
    const vezErrada = { ...t.amb.vez, turnoId: "00000000-0000-4000-8000-000000000000" };
    await expect(
      executarFerramenta({ ...t.amb, vez: vezErrada }, "pedir_orcamento", pedidoDeMechas(c.mechas)),
    ).rejects.toBeInstanceOf(VezPerdidaNoTurno);
    expect(await o.sec.orcamentosDoCliente(ctxDe(c.conv))).toEqual([]);
    expect(await vezDe(s, c.conv)).toBeDefined();
  });
});

// ---------------------------------------------------------------------------------------------
// O "sim" do aceite (confirmacao.ts)
// ---------------------------------------------------------------------------------------------

describe("OB-F10. ehSimClaro com palavrasExtras (só o aceite)", () => {
  const extras = { palavrasExtras: PALAVRAS_EXTRAS_DO_ACEITE };

  it("as três palavras do aceite são exatamente aceito, aceita e topo", () => {
    expect([...PALAVRAS_EXTRAS_DO_ACEITE]).toEqual(["aceito", "aceita", "topo"]);
  });

  it.each([
    "aceito",
    "Aceito!",
    "aceita",
    "topo",
    "Topo 👍",
    "sim, aceito",
    "aceito, obrigado",
    "pode ser, aceito",
  ])("com as extras, %j é um sim", (texto) => {
    expect(ehSimClaro(texto, extras)).toBe(true);
  });

  it.each(["aceito", "aceita", "topo", "topo sim"])(
    "sem as extras, %j não é um sim como antes",
    (texto) => {
      expect(ehSimClaro(texto)).toBe(false);
    },
  );

  it.each([
    "não aceito",
    "aceito, mas só se baixar",
    "aceito? quanto fica",
    "aceito, qual o endereço",
    "aceito outro valor",
    "talvez aceito",
    "aceito depois",
  ])("recusa, ressalva e pergunta continuam valendo: %j", (texto) => {
    expect(ehSimClaro(texto, extras)).toBe(false);
  });

  it("os sim de sempre continuam sendo sim com as extras", () => {
    for (const t of ["sim", "pode confirmar", "beleza", "fechado"]) {
      expect(ehSimClaro(t, extras)).toBe(true);
      expect(ehSimClaro(t)).toBe(true);
    }
  });
});

describe("OB-F5b. ver_orcamentos: o vencido traz a orientação (correção 1 da PR B, 23/12/2026)", () => {
  it("vencido ganha orientacao com pedir_orcamento e sem o valor; o enviado não tem a chave", async () => {
    const c = await cena();
    const t = await montar(c);
    const enviado = await enviarMechas(t, c, 35_000);
    const venceu = await enviarMechas(t, c, 40_000);
    await vencerPrazo(a, c.empresa, venceu, 1);
    const lista = json(await executarFerramenta(t.amb, "ver_orcamentos", {})).orcamentos as Array<
      Record<string, unknown>
    >;
    const por = Object.fromEntries(lista.map((x) => [x.id as string, x]));
    expect(por[venceu]?.orientacao).toBe(
      "O prazo deste orçamento passou e o valor não vale mais. Diga isso ao cliente, sem citar o valor, e ofereça pedir um novo orçamento com pedir_orcamento.",
    );
    expect(por[enviado]).not.toHaveProperty("orientacao");
  });
});
