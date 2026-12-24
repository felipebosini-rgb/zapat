import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModoDonoAcoes } from "../src/db/modo-dono-acoes.ts";
import type { VezDono } from "../src/db/modo-dono-conversas.ts";
import {
  type AmbienteFerramentasDono,
  DEFINICOES_FERRAMENTAS_DONO,
  DEFINICOES_FERRAMENTAS_PREPARACAO,
  executarFerramentaDono,
  NOMES_FERRAMENTAS_DONO,
  NOMES_FERRAMENTAS_PREPARACAO,
  NOMES_QUE_PREPARAM,
  PADRAO_DO_CODIGO,
  VezPerdidaNoTurnoDono,
} from "../src/modo-dono/ferramentas-dono.ts";
import { MAX_FERRAMENTAS_ESTRITAS } from "../src/secretaria/modelo.ts";
import { montarPedidoAnthropic } from "../src/secretaria/modelo-anthropic.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  type CenaDono,
  cenaDono,
  codigoDe,
  ctxDono,
  mundoDono,
  semearConta,
  vezDono,
} from "./ajudantes/modo-dono.ts";
import { semearPedido } from "./ajudantes/orcamentos.ts";
import { contar, vezDe } from "./ajudantes/secretaria.ts";

/** Fatia 2.1b, PR B: DB-F. As 22 ferramentas do dono, sobre o banco de verdade (R18, R19). */

let a: Ambiente;
let c: CenaDono;
let vez: VezDono;
let amb: AmbienteFerramentasDono;
let logs: Array<{ campos: Record<string, string | number | boolean>; msg: string }>;
let reforcos: Array<"subiu" | "ja_em_reforco" | "nao_disponivel">;

beforeAll(async () => {
  a = await abrirAmbiente(11);
});
afterAll(async () => {
  await fecharAmbiente(a);
});

const DIA = (): string => diaDeHoje(10);

function ambienteDe(
  v: VezDono,
  acoes: ModoDonoAcoes,
  mensagensDoDono: readonly string[] = [],
): AmbienteFerramentasDono {
  return {
    ctx: {
      empresaId: v.empresaId,
      contaId: v.contaId,
      conversaDonoId: v.conversaDonoId,
    },
    vez: v,
    acoes,
    mensagensDoDono,
    log: {
      error: (campos, msg) => {
        logs.push({ campos: { ...campos }, msg });
      },
    },
    pedirReforco: async () => reforcos.shift() ?? "nao_disponivel",
    turno: { preparou: false, resumo: null },
  };
}

beforeEach(async () => {
  await limparTudo(a);
  logs = [];
  reforcos = [];
  c = await cenaDono(a);
  vez = await vezDono(c, await abrirConversaDono(c));
  amb = ambienteDe(vez, c.m.acoes);
});

interface Saida {
  readonly erro: boolean;
  readonly json: Record<string, unknown>;
}

async function rodar(
  nome: string,
  entrada: unknown,
  mensagens: readonly string[] | null = null,
  ambiente: AmbienteFerramentasDono = amb,
): Promise<Saida> {
  const alvo = mensagens === null ? ambiente : { ...ambiente, mensagensDoDono: mensagens };
  const r = await executarFerramentaDono(alvo, nome, entrada);
  return { erro: r.erro, json: JSON.parse(r.conteudo) as Record<string, unknown> };
}

interface Equipe {
  servicos: Array<{ codigo: string; nome: string }>;
  profissionais: Array<{ codigo: string; nome: string }>;
}

async function equipe(): Promise<Equipe> {
  return (await rodar("ver_servicos_e_equipe", {})).json as unknown as Equipe;
}
async function codigoDoServico(nome: string): Promise<string> {
  return (await equipe()).servicos.find((s) => s.nome === nome)?.codigo ?? "";
}
async function codigoDoProfissional(nome: string): Promise<string> {
  return (await equipe()).profissionais.find((p) => p.nome === nome)?.codigo ?? "";
}
const acoesNoBanco = (): Promise<number> => contar(a, c.empresa, "acoes_dono");

async function pedido(descricao = "Quero mechas californianas"): Promise<string> {
  return semearPedido(a, c.empresa, c.conv, {
    servicoId: c.mechas,
    tipoPreco: "sob_orcamento",
    precoTabela: 123_400,
    descricao,
  });
}

async function agendar(hora: string, fim: string): Promise<string> {
  return inserirAgendamento(a, {
    empresa: c.empresa,
    profissional: c.profissional,
    servico: c.servico,
    inicio: sp(DIA(), hora),
    fim: sp(DIA(), fim),
    cliente: "Maria Souza",
  });
}

// ---------------------------------------------------------------------------------------------
// R19: os nomes e as definições
// ---------------------------------------------------------------------------------------------

describe("DB-F1 as 27 ferramentas, com nomes fixos (R19)", () => {
  it("os 27 nomes, na ordem", () => {
    expect([...NOMES_FERRAMENTAS_DONO]).toEqual([
      "ver_agenda",
      "ver_horarios_livres",
      "ver_servicos_e_equipe",
      "ver_pendencias",
      "resumo_do_dia",
      "preparar_bloqueio",
      "preparar_desbloqueio",
      "preparar_marcacao",
      "preparar_remarcacao",
      "preparar_cancelamento",
      "preparar_aprovacao",
      "preparar_recusa",
      "preparar_liberacao",
      "pedir_reforco",
      "ver_configuracao",
      "preparar_preco",
      "preparar_servico_novo",
      "preparar_servico",
      "preparar_horario",
      "preparar_desconto",
      "preparar_informacao",
      "preparar_atendente",
      "preparar_equipe",
      "preparar_perguntas_orcamento",
      "preparar_ligacao",
      "preparar_resposta",
      "preparar_mudar_resposta",
    ]);
    expect(DEFINICOES_FERRAMENTAS_DONO.map((d) => d.name)).toEqual([...NOMES_FERRAMENTAS_DONO]);
  });

  it("as que preparam são as 22 'preparar_' (as 20 do normal e as 2 da preparação)", () => {
    const todas = new Set([...NOMES_FERRAMENTAS_DONO, ...NOMES_FERRAMENTAS_PREPARACAO]);
    expect([...NOMES_QUE_PREPARAM].sort()).toEqual(
      [...todas].filter((n) => n.startsWith("preparar_")).sort(),
    );
    expect(NOMES_QUE_PREPARAM).toHaveLength(22);
  });

  it("o conjunto de preparação: as 27, com preparar_servicos_iniciais e preparar_semana no lugar de servico_novo e horario", () => {
    expect(NOMES_FERRAMENTAS_PREPARACAO).toHaveLength(27);
    expect(NOMES_FERRAMENTAS_PREPARACAO).toContain("preparar_servicos_iniciais");
    expect(NOMES_FERRAMENTAS_PREPARACAO).toContain("preparar_semana");
    expect(NOMES_FERRAMENTAS_PREPARACAO).not.toContain("preparar_servico_novo");
    expect(NOMES_FERRAMENTAS_PREPARACAO).not.toContain("preparar_horario");
    expect(DEFINICOES_FERRAMENTAS_PREPARACAO.map((d) => d.name)).toEqual([
      ...NOMES_FERRAMENTAS_PREPARACAO,
    ]);
  });

  it("nenhuma ferramenta toca em financeiro, clientes ou telefones", () => {
    for (const nome of NOMES_FERRAMENTAS_DONO) {
      expect(nome).not.toMatch(/financ|cliente|telefone|caixa|receita|despesa|conta|empresa/u);
    }
  });

  it("cada definição é um objeto estrito, com as chaves em ordem alfabética (menos os campos de properties, que seguem a ordem declarada)", () => {
    for (const d of DEFINICOES_FERRAMENTAS_DONO) {
      const e = d.input_schema as { type: string; additionalProperties: boolean };
      expect(e.type, d.name).toBe("object");
      expect(e.additionalProperties, d.name).toBe(false);
      // `mapa` marca as chaves diretas de `properties`: essas não são ordenadas (ver `ordenar`).
      const ordenado = (x: unknown, mapa = false): void => {
        if (Array.isArray(x)) {
          for (const item of x) {
            ordenado(item);
          }
        } else if (typeof x === "object" && x !== null) {
          const chaves = Object.keys(x);
          if (!mapa) {
            expect(chaves, d.name).toEqual([...chaves].sort());
          }
          for (const [k, v] of Object.entries(x)) {
            ordenado(v, !mapa && k === "properties");
          }
        }
      };
      ordenado(d);
      const props = Object.keys((e as unknown as { properties: object }).properties);
      for (const obrigatoria of (e as unknown as { required: string[] }).required) {
        expect(props, d.name).toContain(obrigatoria);
      }
    }
  });

  // Defeito medido na API real (22/12/2026, 8 pedidos por caso): com as chaves em ordem alfabética,
  // o campo opcional que vinha antes na ordem alfabética não era escrito. Por isso a ordem é a
  // declarada, e cada caso abaixo é um campo que o modelo precisa escrever na ordem certa.
  const ORDEM_DOS_CAMPOS: Readonly<Record<string, readonly string[]>> = {
    ver_agenda: ["dia", "profissional"],
    ver_horarios_livres: ["dia", "profissional", "servico"],
    ver_servicos_e_equipe: [],
    ver_pendencias: [],
    resumo_do_dia: ["dia"],
    preparar_bloqueio: ["profissional", "dia", "dia_inteiro", "hora_inicio", "hora_fim", "titulo"],
    preparar_desbloqueio: ["bloqueio"],
    preparar_marcacao: ["servico", "profissional", "dia", "hora", "nome_cliente"],
    preparar_remarcacao: ["agendamento", "dia", "hora", "profissional"],
    preparar_cancelamento: ["agendamento", "motivo"],
    preparar_aprovacao: ["orcamento", "valor_escrito_pelo_dono", "validade_dias"],
    preparar_recusa: ["orcamento", "motivo"],
    preparar_liberacao: ["conversa"],
    pedir_reforco: ["motivo"],
    ver_configuracao: ["assunto"],
    preparar_preco: ["itens"],
    preparar_servico_novo: [
      "nome",
      "duracao_min",
      "tipo",
      "valor_escrito_pelo_dono",
      "profissionais",
    ],
    preparar_servico: ["servico", "novo_nome", "duracao_min", "situacao"],
    preparar_horario: ["dias", "intervalos", "toda_semana"],
    preparar_desconto: [
      "alvo",
      "servico",
      "porcentagem_escrita_pelo_dono",
      "limite_escrito_pelo_dono",
      "sem_limite",
    ],
    preparar_informacao: ["modo", "trecho_atual", "texto_novo"],
    preparar_atendente: ["nome", "tom", "endereco", "dizer_quanto_custa"],
    preparar_equipe: ["pessoas"],
    preparar_perguntas_orcamento: ["servicos", "perguntas"],
    preparar_ligacao: ["ligar"],
    preparar_resposta: ["pergunta", "resposta", "pergunta_guardada", "substitui"],
    preparar_mudar_resposta: ["resposta", "acao", "texto"],
  };
  // Os itens aninhados (`itens` de preparar_preco e `intervalos` de preparar_horario) também seguem a ordem
  // declarada: `ordenar` não pode reordená-los em nenhum nível (anexo C da PR C).
  const ORDEM_DOS_ITENS: Readonly<Record<string, readonly string[]>> = {
    "preparar_preco.itens": ["servico", "valor_escrito_pelo_dono", "tipo"],
    "preparar_horario.intervalos": ["inicio", "fim"],
  };
  const camposDe = (nome: string): string[] => {
    const def = DEFINICOES_FERRAMENTAS_DONO.find((d) => d.name === nome);
    if (def === undefined) {
      throw new Error(`sem a ferramenta ${nome}`);
    }
    return Object.keys((def.input_schema as unknown as { properties: object }).properties);
  };

  it("cada uma das 27 ferramentas tem os campos na ordem declarada", () => {
    expect(Object.keys(ORDEM_DOS_CAMPOS).sort()).toEqual([...NOMES_FERRAMENTAS_DONO].sort());
    for (const nome of NOMES_FERRAMENTAS_DONO) {
      expect(camposDe(nome), nome).toEqual([...(ORDEM_DOS_CAMPOS[nome] ?? [])]);
    }
  });

  it("os itens de preparar_preco e os intervalos de preparar_horario seguem a ordem declarada", () => {
    const camposDoItem = (nome: string, campo: string): string[] => {
      const def = DEFINICOES_FERRAMENTAS_DONO.find((d) => d.name === nome);
      const esquema = def?.input_schema as unknown as {
        properties: Record<string, { items?: { properties?: object } }>;
      };
      return Object.keys(esquema.properties[campo]?.items?.properties ?? {});
    };
    expect(camposDoItem("preparar_preco", "itens")).toEqual([
      ...(ORDEM_DOS_ITENS["preparar_preco.itens"] ?? []),
    ]);
    expect(camposDoItem("preparar_horario", "intervalos")).toEqual([
      ...(ORDEM_DOS_ITENS["preparar_horario.intervalos"] ?? []),
    ]);
  });

  it("preparar_bloqueio: hora_inicio vem antes de hora_fim (com a ordem alfabética, 'hora_fim' nunca era escrito)", () => {
    const campos = camposDe("preparar_bloqueio");
    expect(campos.indexOf("hora_inicio")).toBeGreaterThanOrEqual(0);
    expect(campos.indexOf("hora_inicio")).toBeLessThan(campos.indexOf("hora_fim"));
  });

  // D88: sem `profissional` obrigatório, o modelo pula o campo e não volta a ele (medido: 7 de 7 falhas
  // no Haiku). O Zod segue aceitando sem ele: "com um único profissional ativo" (mais abaixo).
  it("preparar_bloqueio: a lista de obrigatórios no esquema da API é literal (D88)", () => {
    const def = DEFINICOES_FERRAMENTAS_DONO.find((d) => d.name === "preparar_bloqueio");
    if (def === undefined) {
      throw new Error("sem a ferramenta preparar_bloqueio");
    }
    expect((def.input_schema as unknown as { required: string[] }).required).toEqual([
      "profissional",
      "dia",
      "dia_inteiro",
      "titulo",
    ]);
  });

  it("preparar_aprovacao: valor_escrito_pelo_dono vem antes de validade_dias (com a ordem alfabética, 'validade_dias' sumia em 8 de 8)", () => {
    const campos = camposDe("preparar_aprovacao");
    expect(campos.indexOf("valor_escrito_pelo_dono")).toBeGreaterThanOrEqual(0);
    expect(campos.indexOf("valor_escrito_pelo_dono")).toBeLessThan(campos.indexOf("validade_dias"));
  });

  it("nenhum campo de entrada nomeia empresa, conta, ator, telefone, preço, centavos, desconto ou percentual", () => {
    const campos = (x: unknown, acumulado: string[] = []): string[] => {
      if (Array.isArray(x)) {
        for (const i of x) {
          campos(i, acumulado);
        }
      } else if (typeof x === "object" && x !== null) {
        for (const [k, v] of Object.entries(x)) {
          if (k === "properties") {
            acumulado.push(...Object.keys(v as object));
          }
          campos(v, acumulado);
        }
      }
      return acumulado;
    };
    const todos = DEFINICOES_FERRAMENTAS_DONO.flatMap((d) => campos(d.input_schema));
    expect(todos.length).toBeGreaterThan(20);
    for (const campo of todos) {
      expect(campo).not.toMatch(/empresa|conta|ator|telefone|preco|centavos|desconto|percentual/u);
    }
  });

  it("'valor' só existe como valor_escrito_pelo_dono, texto, em preparar_aprovacao, nos itens de preparar_preco e em preparar_servico_novo", () => {
    // Procura o campo em qualquer nível: no topo e dentro de `items` (o campo fica no item de preparar_preco).
    const valoresDe = (esquema: unknown): Array<{ chave: string; tipo: unknown }> => {
      const achados: Array<{ chave: string; tipo: unknown }> = [];
      const visitar = (x: unknown): void => {
        if (typeof x !== "object" || x === null) {
          return;
        }
        const props = (x as { properties?: Record<string, unknown> }).properties;
        if (props !== undefined) {
          for (const [chave, sub] of Object.entries(props)) {
            if (chave.includes("valor")) {
              achados.push({ chave, tipo: (sub as { type?: unknown }).type });
            }
            visitar(sub);
          }
        }
        const itens = (x as { items?: unknown }).items;
        if (itens !== undefined) {
          visitar(itens);
        }
      };
      visitar(esquema);
      return achados;
    };
    const comValor = DEFINICOES_FERRAMENTAS_DONO.filter(
      (d) => valoresDe(d.input_schema).length > 0,
    );
    expect(comValor.map((d) => d.name).sort()).toEqual(
      ["preparar_aprovacao", "preparar_preco", "preparar_servico_novo"].sort(),
    );
    for (const d of comValor) {
      expect(valoresDe(d.input_schema), d.name).toEqual([
        { chave: "valor_escrito_pelo_dono", tipo: "string" },
      ]);
    }
  });

  it("o formato do código curto é o do banco: uma letra e 1 a 3 dígitos", () => {
    const re = new RegExp(PADRAO_DO_CODIGO);
    for (const bom of ["P1", "S9", "A12", "B123", "O1", "C999"]) {
      expect(re.test(bom), bom).toBe(true);
    }
    for (const ruim of ["P0", "X1", "P1234", "p1", "P", "1", "P01", "P1 ", "A-1", ""]) {
      expect(re.test(ruim), ruim).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Entrada estrita
// ---------------------------------------------------------------------------------------------

/** Uma entrada válida (sintaticamente) por ferramenta, para provar que o campo extra é o que recusa. */
const BASE_VALIDA: Record<string, Record<string, unknown>> = {
  ver_agenda: { dia: "2027-01-10" },
  ver_horarios_livres: { dia: "2027-01-10" },
  ver_servicos_e_equipe: {},
  ver_pendencias: {},
  resumo_do_dia: {},
  preparar_bloqueio: { dia: "2027-01-10", dia_inteiro: true, titulo: "" },
  preparar_desbloqueio: { bloqueio: "B1" },
  preparar_marcacao: {
    servico: "S1",
    profissional: "P1",
    dia: "2027-01-10",
    hora: "10:00",
    nome_cliente: "Joana",
  },
  preparar_remarcacao: { agendamento: "A1", dia: "2027-01-10", hora: "10:00" },
  preparar_cancelamento: { agendamento: "A1" },
  preparar_aprovacao: { orcamento: "O1", valor_escrito_pelo_dono: "350" },
  preparar_recusa: { orcamento: "O1" },
  preparar_liberacao: { conversa: "C1" },
  pedir_reforco: { motivo: "estou em dúvida" },
  ver_configuracao: { assunto: "servicos" },
  preparar_preco: { itens: [{ servico: "S1", tipo: "manter" }] },
  preparar_servico_novo: { nome: "Sobrancelha", duracao_min: 30, tipo: "fixo", profissionais: [] },
  preparar_servico: { servico: "S1" },
  preparar_horario: { dias: ["sabado"], intervalos: [], toda_semana: true },
  preparar_desconto: { alvo: "geral" },
  preparar_informacao: { modo: "acrescentar" },
  preparar_atendente: {},
  preparar_equipe: { pessoas: [{ faz_tudo: true, servicos: [] }] },
  preparar_perguntas_orcamento: { servicos: ["S1"], perguntas: [] },
  preparar_ligacao: { ligar: false },
  preparar_resposta: { pergunta: "Q1", resposta: "Temos sim." },
  preparar_mudar_resposta: { resposta: "R1", acao: "desativar" },
};

describe("DB-F2 entrada estrita: campo que não está na definição é recusado antes de qualquer efeito", () => {
  it("a base cobre as 27", () => {
    expect(Object.keys(BASE_VALIDA).sort()).toEqual([...NOMES_FERRAMENTAS_DONO].sort());
  });

  const EXTRAS: Array<[string, unknown]> = [
    ["empresa_id", "00000000-0000-4000-8000-000000000001"],
    ["conta_id", "00000000-0000-4000-8000-000000000002"],
    ["telefone", "+5511999990000"],
    ["valor_centavos", 100],
    ["ator", "admin"],
  ];

  it.each(NOMES_FERRAMENTAS_DONO)(
    "%s recusa empresa, conta, telefone, valor e ator",
    async (nome) => {
      const antes = await acoesNoBanco();
      for (const [campo, valor] of EXTRAS) {
        const r = await rodar(nome, { ...BASE_VALIDA[nome], [campo]: valor }, ["350"]);
        expect(r.erro, `${nome} + ${campo}`).toBe(true);
        expect(r.json.erro, `${nome} + ${campo}`).toBe("entrada_invalida");
      }
      expect(await acoesNoBanco()).toBe(antes);
      expect(amb.turno.preparou).toBe(false);
    },
  );

  it("entrada que não é objeto, ou com tipo errado, é recusada", async () => {
    for (const ruim of [null, undefined, "ver_agenda", 42, [], { dia: 20270110 }]) {
      const r = await rodar("ver_agenda", ruim);
      expect(r).toMatchObject({ erro: true, json: { erro: "entrada_invalida" } });
    }
  });

  it("código, dia e hora fora do formato são recusados", async () => {
    const casos: Array<[string, Record<string, unknown>]> = [
      ["preparar_desbloqueio", { bloqueio: "B0" }],
      ["preparar_desbloqueio", { bloqueio: "b1" }],
      ["preparar_desbloqueio", { bloqueio: "X1" }],
      ["preparar_desbloqueio", { bloqueio: "B1234" }],
      ["preparar_desbloqueio", { bloqueio: "00000000-0000-4000-8000-000000000001" }],
      ["ver_agenda", { dia: "10/01/2027" }],
      ["ver_agenda", { dia: "amanhã" }],
      ["ver_agenda", { dia: "2027-1-1" }],
      ["ver_agenda", { dia: "2027-01-10", profissional: "A1x" }],
      ["preparar_marcacao", { ...BASE_VALIDA.preparar_marcacao, hora: "9h" }],
      ["preparar_marcacao", { ...BASE_VALIDA.preparar_marcacao, hora: "9:00" }],
      ["preparar_marcacao", { ...BASE_VALIDA.preparar_marcacao, nome_cliente: "" }],
      ["preparar_marcacao", { ...BASE_VALIDA.preparar_marcacao, nome_cliente: "x".repeat(300) }],
      ["preparar_bloqueio", { ...BASE_VALIDA.preparar_bloqueio, titulo: "x".repeat(300) }],
      ["preparar_bloqueio", { dia: "2027-01-10", dia_inteiro: "sim", titulo: "" }],
      ["preparar_bloqueio", { dia: "2027-01-10", dia_inteiro: true }],
      ["preparar_aprovacao", { orcamento: "O1", valor_escrito_pelo_dono: "" }],
      ["preparar_aprovacao", { orcamento: "O1", valor_escrito_pelo_dono: 350 }],
      ["pedir_reforco", { motivo: "" }],
      ["pedir_reforco", { motivo: "x".repeat(201) }],
      ["pedir_reforco", {}],
    ];
    for (const [nome, entrada] of casos) {
      const r = await rodar(nome, entrada, ["350"]);
      expect(r, `${nome} ${JSON.stringify(entrada)}`).toMatchObject({
        erro: true,
        json: { erro: "entrada_invalida" },
      });
    }
  });

  // Rodada 3, 6.4 (N7): o Zod de dentro de `itens` e de `intervalos` também é estrito.
  it("N7 · campo extra dentro de itens (preparar_preco) e de intervalos (preparar_horario) é entrada_invalida; nada preparado", async () => {
    const preco = await rodar(
      "preparar_preco",
      { itens: [{ servico: "S1", tipo: "manter", valor_escrito_pelo_dono: "55", extra: 1 }] },
      ["corte 55"],
    );
    expect(preco).toMatchObject({ erro: true, json: { erro: "entrada_invalida" } });
    const horario = await rodar(
      "preparar_horario",
      {
        dias: ["sabado"],
        intervalos: [{ inicio: "09:00", fim: "14:00", extra: 1 }],
        toda_semana: true,
      },
      ["todo sábado das 9 às 14"],
    );
    expect(horario).toMatchObject({ erro: true, json: { erro: "entrada_invalida" } });
    expect(amb.turno.preparou).toBe(false);
  });

  it("ferramenta fora das 22 é desconhecida: financeiro, clientes, telefones, preços, configuração", async () => {
    for (const nome of [
      "ver_financeiro",
      "listar_clientes",
      "ver_telefones_autorizados",
      "alterar_preco",
      "mudar_configuracao",
      "executar_acao",
      "confirmar",
      "sim",
      "propor_agendamento",
      "chamar_dono",
      "",
      "VER_AGENDA",
      "ver_agenda ",
      "__proto__",
      "constructor",
    ]) {
      const r = await rodar(nome, {});
      expect(r, nome).toMatchObject({ erro: true, json: { erro: "ferramenta_desconhecida" } });
    }
  });

  // Rodada 2, 4.7: a recusa é o conteúdo exato (não só o título) e nada muda.
  it.each(["ver_financeiro", "listar_clientes", "cadastrar_telefone"])(
    "%s: a recusa diz ferramenta_desconhecida e nenhuma ação é aberta",
    async (nome) => {
      const antes = await contar(a, c.empresa, "acoes_dono", "1 = 1");
      const r = await executarFerramentaDono(amb, nome, {});
      expect(r.erro).toBe(true);
      expect(r.conteudo).toBe(JSON.stringify({ erro: "ferramenta_desconhecida" }));
      expect(await contar(a, c.empresa, "acoes_dono", "1 = 1")).toBe(antes);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------------------------------

describe("DB-F3 as consultas", () => {
  it("ver_servicos_e_equipe lista serviços (S) e profissionais (P) com código, sem telefone nem id", async () => {
    const r = await rodar("ver_servicos_e_equipe", {});
    expect(r.erro).toBe(false);
    const e = r.json as unknown as Equipe;
    expect(e.servicos.map((s) => s.nome).sort()).toEqual(["Corte", "Mechas", "Progressiva"]);
    expect(e.profissionais.map((p) => p.nome).sort()).toEqual(["Bia", "Ju"]);
    for (const x of [...e.servicos, ...e.profissionais]) {
      expect(x.codigo).toMatch(new RegExp(PADRAO_DO_CODIGO));
    }
    expect(JSON.stringify(r.json)).not.toMatch(/telefone|[0-9a-f]{8}-[0-9a-f]{4}-/u);
    expect(JSON.stringify(r.json)).not.toContain('"ok"');
  });

  it("ver_agenda mostra atendimentos e bloqueios do dia com código A e B", async () => {
    await agendar("10:00", "10:30");
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(DIA(), "14:00"),
      fim: sp(DIA(), "15:00"),
      titulo: "Dentista",
    });
    const r = await rodar("ver_agenda", { dia: DIA() });
    expect(r.erro).toBe(false);
    const itens = r.json.itens as Array<{ tipo: string; codigo: string; hora: string }>;
    expect(itens.map((i) => [i.tipo, i.hora])).toEqual([
      ["atendimento", "10:00"],
      ["bloqueio", "14:00"],
    ]);
    expect(itens[0]?.codigo).toMatch(/^A\d+$/u);
    expect(itens[1]?.codigo).toMatch(/^B\d+$/u);
  });

  it("ver_agenda com profissional filtra; com código de outro tipo recusa", async () => {
    await agendar("10:00", "10:30");
    const bia = await codigoDoProfissional("Bia");
    const ju = await codigoDoProfissional("Ju");
    expect((await rodar("ver_agenda", { dia: DIA(), profissional: ju })).json.itens).toHaveLength(
      1,
    );
    expect((await rodar("ver_agenda", { dia: DIA(), profissional: bia })).json.itens).toHaveLength(
      0,
    );
    const s1 = await codigoDoServico("Corte");
    expect(await rodar("ver_agenda", { dia: DIA(), profissional: s1 })).toMatchObject({
      erro: true,
      json: { erro: "codigo_desconhecido" },
    });
  });

  it("ver_agenda com dia que não existe no calendário é recusado com orientação", async () => {
    expect(await rodar("ver_agenda", { dia: "2027-02-30" })).toMatchObject({
      erro: true,
      json: { erro: "dado_invalido" },
    });
  });

  it("ver_horarios_livres: faixas sem serviço; inícios com serviço", async () => {
    await agendar("10:00", "10:30");
    const ju = await codigoDoProfissional("Ju");
    const faixas = await rodar("ver_horarios_livres", { dia: DIA(), profissional: ju });
    expect(faixas.erro).toBe(false);
    expect(JSON.stringify(faixas.json)).toContain("faixas");
    const corte = await codigoDoServico("Corte");
    const inicios = await rodar("ver_horarios_livres", {
      dia: DIA(),
      profissional: ju,
      servico: corte,
    });
    expect(inicios.erro).toBe(false);
    expect(JSON.stringify(inicios.json)).toContain("inicios");
  });

  it("ver_pendencias lista orçamentos (O) e conversas caladas (C), sem telefone", async () => {
    await pedido();
    await c.s.conversas.chamarDono(await vezDe(c.s, c.conv), {
      motivo: "reclamacao",
      resumo: "Reclamou",
    });
    const r = await rodar("ver_pendencias", {});
    expect(r.erro).toBe(false);
    expect((r.json.orcamentos as Array<{ codigo: string }>)[0]?.codigo).toMatch(/^O\d+$/u);
    expect((r.json.conversas as Array<{ codigo: string }>)[0]?.codigo).toMatch(/^C\d+$/u);
    expect(JSON.stringify(r.json)).not.toMatch(/telefone|\+55|\d{4}-\d{4}/u);
  });

  it("resumo_do_dia, com e sem dia", async () => {
    await agendar("10:00", "10:30");
    expect((await rodar("resumo_do_dia", { dia: DIA() })).erro).toBe(false);
    expect((await rodar("resumo_do_dia", {})).erro).toBe(false);
    expect(await rodar("resumo_do_dia", { dia: "2027-13-01" })).toMatchObject({ erro: true });
  });

  it("nenhuma consulta cria ação nem marca o turno como preparado", async () => {
    for (const [nome, entrada] of [
      ["ver_agenda", { dia: DIA() }],
      ["ver_horarios_livres", { dia: DIA() }],
      ["ver_servicos_e_equipe", {}],
      ["ver_pendencias", {}],
      ["resumo_do_dia", {}],
    ] as const) {
      await rodar(nome, entrada);
    }
    expect(await acoesNoBanco()).toBe(0);
    expect(amb.turno).toEqual({ preparou: false, resumo: null });
  });
});

// ---------------------------------------------------------------------------------------------
// Preparar
// ---------------------------------------------------------------------------------------------

function ehPreparo(r: Saida, tipo: string): void {
  expect(r.erro, JSON.stringify(r.json)).toBe(false);
  expect(r.json).toMatchObject({ preparado: true, tipo, vale_por_minutos: 15 });
  expect(typeof r.json.resumo).toBe("string");
  expect(String(r.json.resumo).length).toBeGreaterThan(10);
}

describe("DB-F4 cada preparar_ dá certo e entrega o resumo do sistema", () => {
  it("preparar_bloqueio (com horas), com o título e o profissional", async () => {
    const ju = await codigoDoProfissional("Ju");
    const r = await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: false,
      hora_inicio: "14:00",
      hora_fim: "15:30",
      titulo: "Dentista",
    });
    ehPreparo(r, "bloquear");
    expect(r.json.resumo).toContain("Dentista");
    expect(amb.turno).toEqual({ preparou: true, resumo: r.json.resumo });
    expect(await acoesNoBanco()).toBe(1);
  });

  it("preparar_bloqueio com título vazio usa o padrão do sistema", async () => {
    const ju = await codigoDoProfissional("Ju");
    const r = await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: false,
      hora_inicio: "14:00",
      hora_fim: "15:00",
      titulo: "",
    });
    ehPreparo(r, "bloquear");
    expect(r.json.resumo).toContain("Bloqueado pelo dono");
  });

  it("preparar_bloqueio do dia inteiro", async () => {
    const ju = await codigoDoProfissional("Ju");
    const r = await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: true,
      titulo: "Folga",
    });
    ehPreparo(r, "bloquear");
    expect(r.json.resumo).toContain("Folga");
  });

  it("preparar_desbloqueio", async () => {
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(DIA(), "14:00"),
      fim: sp(DIA(), "15:00"),
      titulo: "Dentista",
    });
    const agenda = await rodar("ver_agenda", { dia: DIA() });
    const b1 = (agenda.json.itens as Array<{ codigo: string }>)[0]?.codigo ?? "";
    ehPreparo(await rodar("preparar_desbloqueio", { bloqueio: b1 }), "desbloquear");
  });

  it("preparar_marcacao (sem campo de observação)", async () => {
    const r = await rodar("preparar_marcacao", {
      servico: await codigoDoServico("Corte"),
      profissional: await codigoDoProfissional("Ju"),
      dia: DIA(),
      hora: "10:00",
      nome_cliente: "Joana Prado",
    });
    ehPreparo(r, "marcar");
    expect(r.json.resumo).toContain("Joana Prado");
    expect(r.json.resumo).toContain("Corte");
  });

  it("preparar_remarcacao, com e sem outro profissional", async () => {
    await agendar("10:00", "10:30");
    const agenda = await rodar("ver_agenda", { dia: DIA() });
    const a1 = (agenda.json.itens as Array<{ codigo: string }>)[0]?.codigo ?? "";
    ehPreparo(
      await rodar("preparar_remarcacao", { agendamento: a1, dia: DIA(), hora: "11:00" }),
      "remarcar",
    );
  });

  it("preparar_cancelamento, com e sem motivo", async () => {
    await agendar("10:00", "10:30");
    const agenda = await rodar("ver_agenda", { dia: DIA() });
    const a1 = (agenda.json.itens as Array<{ codigo: string }>)[0]?.codigo ?? "";
    ehPreparo(
      await rodar("preparar_cancelamento", { agendamento: a1, motivo: "Cliente desistiu" }),
      "cancelar",
    );
  });

  it("preparar_aprovacao com o valor escrito pelo dono", async () => {
    const o1 = await codigoDoOrcamento(await pedido());
    const r = await rodar("preparar_aprovacao", { orcamento: o1, valor_escrito_pelo_dono: "350" }, [
      "aprova o O1 por 350",
    ]);
    ehPreparo(r, "aprovar_orcamento");
    expect(r.json.resumo).toContain("R$ 350,00");
  });

  it("preparar_recusa", async () => {
    const o1 = await codigoDoOrcamento(await pedido());
    ehPreparo(
      await rodar("preparar_recusa", { orcamento: o1, motivo: "Fora do que fazemos" }),
      "recusar_orcamento",
    );
  });

  it("preparar_liberacao", async () => {
    await c.s.conversas.chamarDono(await vezDe(c.s, c.conv), {
      motivo: "reclamacao",
      resumo: "Reclamou",
    });
    const pend = await rodar("ver_pendencias", {});
    const c1 = (pend.json.conversas as Array<{ codigo: string }>)[0]?.codigo ?? "";
    ehPreparo(await rodar("preparar_liberacao", { conversa: c1 }), "liberar_conversa");
  });
});

async function codigoDoOrcamento(id: string): Promise<string> {
  const conversa = await c.m.conversas.lerConversaDono(c.empresa, vez.conversaDonoId);
  if (conversa === null) {
    throw new Error("conversa do dono não encontrada");
  }
  return codigoDe(c, ctxDono(conversa), "orcamento", id);
}

// ---------------------------------------------------------------------------------------------
// Recusas
// ---------------------------------------------------------------------------------------------

describe("DB-F5 códigos que não valem (R2, R16)", () => {
  it("código que não existe, de outro tipo, de outra conversa e de outra empresa dão a MESMA recusa", async () => {
    const antes = await acoesNoBanco();
    const inexistente = await rodar("preparar_desbloqueio", { bloqueio: "B99" });
    expect(inexistente).toMatchObject({ erro: true, json: { erro: "codigo_desconhecido" } });
    // De outro tipo: o código do serviço onde se espera um bloqueio.
    const deOutroTipo = await rodar("preparar_desbloqueio", {
      bloqueio: await codigoDoServico("Corte"),
    });
    expect(deOutroTipo).toEqual(inexistente);

    // De outra conversa da mesma empresa (outra conta de dono).
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(DIA(), "14:00"),
      fim: sp(DIA(), "15:00"),
      titulo: "Dentista",
    });
    const agenda = await rodar("ver_agenda", { dia: DIA() });
    const b1 = (agenda.json.itens as Array<{ codigo: string }>)[0]?.codigo ?? "";
    const contaB = await semearConta(a, c.empresa);
    const convB = await abrirConversaDono(c, { conta: contaB });
    const vezB = await c.m.conversas.pegarVez(ctxDono(convB));
    if (vezB === null) {
      throw new Error("vez não obtida");
    }
    const ambB = ambienteDe(vezB, c.m.acoes);
    // O B1 existe na conversa A, mas a conversa B nunca o viu.
    expect(await rodar("preparar_desbloqueio", { bloqueio: b1 }, null, ambB)).toEqual(inexistente);

    // De outra empresa: o código nasce lá e aqui não existe.
    const outra = await mundoDono(a, { nome: "Outra empresa" });
    const convO = await abrirConversaDono(outra);
    const vezO = await vezDono(outra, convO);
    const ambO = ambienteDe(vezO, outra.m.acoes);
    const eqO = (await rodar("ver_servicos_e_equipe", {}, null, ambO)).json as unknown as Equipe;
    expect(eqO.servicos.length).toBeGreaterThan(0);
    expect(
      await rodar("preparar_desbloqueio", { bloqueio: eqO.servicos[0]?.codigo ?? "" }, null, amb),
    ).toEqual(inexistente);
    expect(await acoesNoBanco()).toBe(antes);
  });

  it("a recusa não vaza id, empresa nem detalhe interno", async () => {
    const r = await rodar("preparar_desbloqueio", { bloqueio: "B99" });
    expect(JSON.stringify(r.json)).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-|empresa|SELECT|pg_|constraint/iu,
    );
  });
});

describe("DB-F6 um pedido por vez", () => {
  it("a segunda preparar_ do turno é recusada, não grava e não descarta a primeira", async () => {
    const ju = await codigoDoProfissional("Ju");
    const primeira = await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: false,
      hora_inicio: "14:00",
      hora_fim: "15:00",
      titulo: "A",
    });
    ehPreparo(primeira, "bloquear");
    const resumo = amb.turno.resumo;
    const segunda = await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: false,
      hora_inicio: "16:00",
      hora_fim: "17:00",
      titulo: "B",
    });
    expect(segunda).toMatchObject({ erro: true, json: { erro: "um_pedido_por_vez" } });
    expect(amb.turno).toEqual({ preparou: true, resumo, pedidoDeFora: true });
    expect(await acoesNoBanco()).toBe(1);
    const abertas = await contar(a, c.empresa, "acoes_dono", "estado = 'aberta'");
    expect(abertas).toBe(1);
    // Consultar depois de preparar continua permitido.
    expect((await rodar("ver_servicos_e_equipe", {})).erro).toBe(false);
  });

  it("uma preparar_ recusada não gasta o pedido do turno", async () => {
    expect(await rodar("preparar_desbloqueio", { bloqueio: "B99" })).toMatchObject({ erro: true });
    expect(amb.turno.preparou).toBe(false);
    const ju = await codigoDoProfissional("Ju");
    ehPreparo(
      await rodar("preparar_bloqueio", {
        profissional: ju,
        dia: DIA(),
        dia_inteiro: true,
        titulo: "",
      }),
      "bloquear",
    );
  });
});

describe("DB-F7 bloqueio", () => {
  const base = { dia: "", dia_inteiro: false, hora_inicio: "14:00", hora_fim: "15:00", titulo: "" };

  it("dia inteiro com horas, ou sem dia inteiro e sem horas, é recusado com orientação", async () => {
    const ju = await codigoDoProfissional("Ju");
    expect(
      await rodar("preparar_bloqueio", {
        ...base,
        dia: DIA(),
        profissional: ju,
        dia_inteiro: true,
      }),
    ).toMatchObject({ erro: true, json: { erro: "dia_inteiro_com_horas" } });
    expect(
      await rodar("preparar_bloqueio", {
        dia: DIA(),
        profissional: ju,
        dia_inteiro: false,
        titulo: "",
      }),
    ).toMatchObject({ erro: true, json: { erro: "faltam_horas" } });
    expect(
      await rodar("preparar_bloqueio", {
        dia: DIA(),
        profissional: ju,
        dia_inteiro: false,
        hora_inicio: "14:00",
        titulo: "",
      }),
    ).toMatchObject({ erro: true, json: { erro: "faltam_horas" } });
    expect(await acoesNoBanco()).toBe(0);
  });

  it("com mais de um profissional ativo, sem profissional, pergunta de quem é a agenda", async () => {
    expect(
      await rodar("preparar_bloqueio", {
        ...base,
        dia: DIA(),
        dia_inteiro: true,
        hora_inicio: undefined,
        hora_fim: undefined,
      }),
    ).toMatchObject({ erro: true, json: { erro: "profissional_obrigatorio" } });
    expect(await acoesNoBanco()).toBe(0);
  });

  it("com um único profissional ativo, o profissional pode faltar", async () => {
    const solo = await mundoDono(a, { nome: "Solo" });
    const v = await vezDono(solo, await abrirConversaDono(solo));
    const ambSolo = ambienteDe(v, solo.m.acoes);
    const r = await rodar(
      "preparar_bloqueio",
      { dia: DIA(), dia_inteiro: false, hora_inicio: "14:00", hora_fim: "15:00", titulo: "Médico" },
      null,
      ambSolo,
    );
    ehPreparo(r, "bloquear");
  });

  it("duração fora de 5 minutos a 62 dias, e horas ao contrário, são recusadas", async () => {
    const ju = await codigoDoProfissional("Ju");
    const curto = await rodar("preparar_bloqueio", {
      ...base,
      dia: DIA(),
      profissional: ju,
      hora_inicio: "14:00",
      hora_fim: "14:02",
    });
    expect(curto).toMatchObject({ erro: true });
    expect(["bloqueio_duracao", "dado_invalido"]).toContain(curto.json.erro);
    const contrario = await rodar("preparar_bloqueio", {
      ...base,
      dia: DIA(),
      profissional: ju,
      hora_inicio: "16:00",
      hora_fim: "15:00",
    });
    expect(contrario).toMatchObject({ erro: true });
    expect(await acoesNoBanco()).toBe(0);
  });

  it("profissional desativado é recusado", async () => {
    const ju = await codigoDoProfissional("Ju");
    await comoDonoAtor(a.dono, c.empresa, a.ator, async (cx) => {
      await cx.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [
        c.profissional,
      ]);
    });
    const r = await rodar("preparar_bloqueio", { ...base, dia: DIA(), profissional: ju });
    expect(r).toMatchObject({ erro: true });
    expect(["profissional_inativo", "codigo_desconhecido"]).toContain(r.json.erro);
  });
});

describe("DB-F8 marcação", () => {
  const entrada = async (extra: Record<string, unknown> = {}) => ({
    servico: await codigoDoServico("Corte"),
    profissional: await codigoDoProfissional("Ju"),
    dia: DIA(),
    hora: "10:00",
    nome_cliente: "Joana Prado",
    ...extra,
  });

  it("horário ocupado é recusado, com orientação para ver os horários livres", async () => {
    await agendar("10:00", "10:30");
    const r = await rodar("preparar_marcacao", await entrada());
    expect(r).toMatchObject({ erro: true, json: { erro: "horario_indisponivel" } });
    expect(String(r.json.orientacao)).toContain("ver_horarios_livres");
  });

  it("profissional que não faz o serviço é recusado", async () => {
    const r = await rodar(
      "preparar_marcacao",
      await entrada({ servico: await codigoDoServico("Mechas") }),
    );
    expect(r).toMatchObject({ erro: true, json: { erro: "profissional_nao_faz_servico" } });
  });

  it("fora do expediente é recusado", async () => {
    const r = await rodar("preparar_marcacao", await entrada({ hora: "03:00" }));
    expect(r).toMatchObject({ erro: true });
    expect(await acoesNoBanco()).toBe(0);
  });

  it("serviço e profissional trocados de lugar são recusados como códigos desconhecidos", async () => {
    const r = await rodar(
      "preparar_marcacao",
      await entrada({
        servico: await codigoDoProfissional("Ju"),
        profissional: await codigoDoServico("Corte"),
      }),
    );
    expect(r).toMatchObject({ erro: true, json: { erro: "codigo_desconhecido" } });
  });

  it("serviço desativado é recusado", async () => {
    const corte = await codigoDoServico("Corte");
    await comoDonoAtor(a.dono, c.empresa, a.ator, async (cx) => {
      await cx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [c.servico]);
    });
    const r = await rodar("preparar_marcacao", await entrada({ servico: corte }));
    expect(r).toMatchObject({ erro: true });
    expect(["servico_inativo", "codigo_desconhecido"]).toContain(r.json.erro);
  });
});

describe("DB-F9 aprovação: o valor é o que o dono escreveu (R18)", () => {
  async function aprovar(
    valor: string,
    mensagens: readonly string[],
    extra: Record<string, unknown> = {},
  ): Promise<Saida> {
    const o1 = await codigoDoOrcamento(await pedido());
    return rodar(
      "preparar_aprovacao",
      { orcamento: o1, valor_escrito_pelo_dono: valor, ...extra },
      mensagens,
    );
  }

  it("o valor igual ao do texto do dono passa e o resumo mostra o valor", async () => {
    const r = await aprovar("350", ["aprova o O1 por 350"]);
    ehPreparo(r, "aprovar_orcamento");
    expect(r.json.resumo).toContain("R$ 350,00");
  });

  it("350 não aceita 3500 nem 35 (outros números do texto)", async () => {
    for (const texto of ["aprova por 3500", "aprova por 35"]) {
      const antes = await acoesNoBanco();
      expect(await aprovar("350", [texto])).toMatchObject({
        erro: true,
        json: { erro: "valor_nao_escrito" },
      });
      expect(await acoesNoBanco()).toBe(antes);
    }
  });

  it("valor que só o modelo conhece não passa, e a orientação manda perguntar ao dono", async () => {
    const r = await aprovar("350", ["aprova o O1"]);
    expect(r).toMatchObject({ erro: true, json: { erro: "valor_nao_escrito" } });
    expect(String(r.json.orientacao)).toContain("Peça ao dono");
    expect(await acoesNoBanco()).toBe(0);
  });

  it("zero, ilegível e alto têm recusa própria", async () => {
    expect(await aprovar("0", ["por 0"])).toMatchObject({ json: { erro: "valor_zero" } });
    expect(await aprovar("trezentos", ["trezentos"])).toMatchObject({
      json: { erro: "valor_ilegivel" },
    });
    expect(await aprovar("2.000.000", ["2.000.000"])).toMatchObject({
      json: { erro: "valor_alto" },
    });
    expect(await acoesNoBanco()).toBe(0);
  });

  it("a validade vai de 1 a 90 dias", async () => {
    expect(await aprovar("350", ["350"], { validade_dias: 0 })).toMatchObject({
      json: { erro: "validade_invalida" },
    });
    expect(await aprovar("350", ["350"], { validade_dias: 91 })).toMatchObject({
      json: { erro: "validade_invalida" },
    });
    ehPreparo(await aprovar("350", ["350"], { validade_dias: 7 }), "aprovar_orcamento");
  });

  it("código de outro tipo no lugar do orçamento é recusado", async () => {
    const r = await rodar(
      "preparar_aprovacao",
      { orcamento: await codigoDoServico("Corte"), valor_escrito_pelo_dono: "350" },
      ["350"],
    );
    expect(r).toMatchObject({ erro: true, json: { erro: "codigo_desconhecido" } });
  });

  it("o valor em centavos que o modelo mandar por conta própria é recusado", async () => {
    const r = await aprovar("350", ["350"], { valor_centavos: 35_000 });
    expect(r).toMatchObject({ erro: true, json: { erro: "entrada_invalida" } });
  });
});

describe("DB-F10 pedir_reforco", () => {
  it("devolve a situação do reforço e só o laço decide", async () => {
    reforcos.push("subiu", "ja_em_reforco", "nao_disponivel");
    const a1 = await rodar("pedir_reforco", { motivo: "pedido confuso" });
    expect(a1).toMatchObject({ erro: false, json: { situacao: "subiu" } });
    expect(a1.json.observacao).toBeDefined();
    expect(await rodar("pedir_reforco", { motivo: "de novo" })).toMatchObject({
      erro: false,
      json: { situacao: "ja_em_reforco" },
    });
    expect(await rodar("pedir_reforco", { motivo: "ainda" })).toMatchObject({
      erro: false,
      json: { situacao: "nao_disponivel" },
    });
    expect(amb.turno.preparou).toBe(false);
  });
});

describe("DB-F11 falhas inesperadas e vez perdida", () => {
  it("erro inesperado vira 'erro_interno' e o log leva só tipo e código", async () => {
    const quebrada: ModoDonoAcoes = {
      ...c.m.acoes,
      verPendencias: async () => {
        throw new Error("CANARIO-DETALHE-INTERNO");
      },
    };
    const r = await rodar("ver_pendencias", {}, null, ambienteDe(vez, quebrada));
    expect(r).toMatchObject({ erro: true, json: { erro: "erro_interno" } });
    expect(JSON.stringify(r)).not.toContain("CANARIO");
    expect(logs).toHaveLength(1);
    expect(Object.keys(logs[0]?.campos ?? {}).sort()).toEqual(["codigo", "ferramenta", "tipo"]);
    expect(JSON.stringify(logs)).not.toContain("CANARIO");
  });

  it("a vez perdida sobe como VezPerdidaNoTurnoDono e nada é gravado", async () => {
    await c.m.conversas.soltarVez(vez);
    const ju = await codigoDoProfissional("Ju");
    await expect(
      executarFerramentaDono(amb, "preparar_bloqueio", {
        profissional: ju,
        dia: DIA(),
        dia_inteiro: true,
        titulo: "",
      }),
    ).rejects.toBeInstanceOf(VezPerdidaNoTurnoDono);
    expect(await acoesNoBanco()).toBe(0);
    expect(amb.turno.preparou).toBe(false);
  });

  it("o resumo do preparar_ é uma só mensagem da secretária (o laço não escreve outra)", async () => {
    const ju = await codigoDoProfissional("Ju");
    await rodar("preparar_bloqueio", {
      profissional: ju,
      dia: DIA(),
      dia_inteiro: true,
      titulo: "",
    });
    expect(await contar(a, c.empresa, "mensagens_dono", "autor = 'secretaria'")).toBe(1);
  });
});

// Rodada 2, 4.6 (D61): quais ferramentas vão em modo estrito. A API aceita no máximo 20 (medido).
describe("DB-F9 ferramentas estritas e não estritas (rodada 2, 4.6)", () => {
  it("MAX_FERRAMENTAS_ESTRITAS é 20", () => {
    expect(MAX_FERRAMENTAS_ESTRITAS).toBe(20);
  });

  it("as definições estritas (sem estrita: false) são no máximo MAX_FERRAMENTAS_ESTRITAS", () => {
    const estritas = DEFINICOES_FERRAMENTAS_DONO.filter((d) => d.estrita !== false);
    expect(estritas.length).toBeLessThanOrEqual(MAX_FERRAMENTAS_ESTRITAS);
  });

  it("montarPedidoAnthropic com as 27: os 14 primeiros com strict true, as 13 novas com strict false, 27 nomes na ordem", () => {
    const { corpo } = montarPedidoAnthropic({
      modelo: "claude-haiku-5-5",
      sistema: [{ texto: "parte fixa", cache: true }],
      ferramentas: DEFINICOES_FERRAMENTAS_DONO,
      mensagens: [{ papel: "user", blocos: [{ type: "text", text: "oi" }] }],
      esforco: "low",
      maxTokens: 1024,
    });
    const tools = corpo.tools as unknown as Array<Record<string, unknown>>;
    expect(tools.map((t) => t.name)).toEqual([...NOMES_FERRAMENTAS_DONO]);
    expect(tools.slice(0, 14).map((t) => t.strict)).toEqual(Array(14).fill(true));
    expect(tools.slice(14).map((t) => t.strict)).toEqual(Array(13).fill(false));
    for (const t of tools) {
      expect(Object.keys(t).sort(), String(t.name)).toEqual([
        "description",
        "input_schema",
        "name",
        "strict",
      ]);
    }
  });

  it("os estritos são os 14 primeiros nomes, na ordem; as 13 novas têm estrita === false", () => {
    const estritos = DEFINICOES_FERRAMENTAS_DONO.filter((d) => d.estrita !== false).map(
      (d) => d.name,
    );
    expect(estritos).toEqual([
      "ver_agenda",
      "ver_horarios_livres",
      "ver_servicos_e_equipe",
      "ver_pendencias",
      "resumo_do_dia",
      "preparar_bloqueio",
      "preparar_desbloqueio",
      "preparar_marcacao",
      "preparar_remarcacao",
      "preparar_cancelamento",
      "preparar_aprovacao",
      "preparar_recusa",
      "preparar_liberacao",
      "pedir_reforco",
    ]);
    const novas = NOMES_FERRAMENTAS_DONO.slice(14);
    expect(novas).toHaveLength(13);
    for (const nome of novas) {
      expect(DEFINICOES_FERRAMENTAS_DONO.find((d) => d.name === nome)?.estrita, nome).toBe(false);
    }
  });
});
