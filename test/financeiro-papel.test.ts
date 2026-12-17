import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import { criarFinanceiro, ErroFinanceiro } from "../src/db/financeiro.ts";
import { criarFinanceiroCadastros } from "../src/db/financeiro-cadastros.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { Solicitante } from "../src/dominio/financeiro.ts";
import { type Ambiente, abrirAmbiente, type Cenario, fecharAmbiente } from "./ajudantes/agenda.ts";
import {
  cenarioFinanceiro,
  diaDeHoje,
  donoDe,
  lancamentosDe,
  servicosDe,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5a, papéis: FP1 a FP6 (R15: o financeiro é do dono, e do admin atuando na empresa). */

const ID = "00000000-0000-7000-8000-000000000001";

/** Espiões: contam as chamadas e falham se alguma acontecer. */
function espioes() {
  const chamadas = { comEmpresa: 0, cofre: 0, teste: 0 };
  const comEmpresa: ComEmpresa = async () => {
    chamadas.comEmpresa += 1;
    throw new Error("comEmpresa não deveria ser chamado");
  };
  const cofre: Cofre = {
    async daEmpresa() {
      chamadas.cofre += 1;
      throw new Error("cofre não deveria ser chamado");
    },
    esquecer: () => undefined,
    limpar: () => undefined,
  };
  const agendamentosDeTeste = async () => {
    chamadas.teste += 1;
    throw new Error("agendamentosDeTeste não deveria ser chamado");
  };
  return { chamadas, comEmpresa, cofre, agendamentosDeTeste };
}

const funcionario: Solicitante = {
  contaId: ID as ContaId,
  papel: "funcionario",
  empresaId: "00000000-0000-7000-8000-0000000000aa" as Solicitante["empresaId"],
};

const dadosCategoriaPronta = { padrao: "aluguel" } as const;
const dadosAvulsa = {
  descricao: "Conta",
  categoria: dadosCategoriaPronta,
  valorCentavos: 100,
  vencimento: "2026-12-30",
};
const dadosFixa = { nome: "Luz", categoria: dadosCategoriaPronta, diaVencimento: 5 };

type Chamada = readonly [nome: string, fazer: () => Promise<unknown>];

function chamadasDoFinanceiro(f: ReturnType<typeof criarFinanceiro>, q: Solicitante): Chamada[] {
  return [
    [
      "lancar",
      () =>
        f.lancar(q, {
          tipo: "entrou",
          valorCentavos: 100,
          forma: "pix",
          categoria: { padrao: "outras_entradas" },
        }),
    ],
    ["receberAtendimento", () => f.receberAtendimento(q, { agendamentoId: ID, forma: "pix" })],
    [
      "pagarContaFixa",
      () => f.pagarContaFixa(q, { contaFixaId: ID, valorCentavos: 100, forma: "pix" }),
    ],
    ["pagarContaAvulsa", () => f.pagarContaAvulsa(q, { contaId: ID, forma: "pix" })],
    ["desfazer", () => f.desfazer(q, ID, "motivo")],
    ["lancamentosDoMes", () => f.lancamentosDoMes(q)],
    ["balancoDoMes", () => f.balancoDoMes(q)],
    ["atendimentosDoDia", () => f.atendimentosDoDia(q)],
  ];
}

function chamadasDosCadastros(
  c: ReturnType<typeof criarFinanceiroCadastros>,
  q: Solicitante,
): Chamada[] {
  return [
    ["listarCategorias", () => c.listarCategorias(q)],
    ["criarCategoria", () => c.criarCategoria(q, { tipo: "saiu", nome: "X" })],
    ["renomearCategoria", () => c.renomearCategoria(q, ID, "Y")],
    ["ativarCategoria", () => c.ativarCategoria(q, ID, false)],
    ["listarContasFixas", () => c.listarContasFixas(q)],
    ["criarContaFixa", () => c.criarContaFixa(q, dadosFixa)],
    ["editarContaFixa", () => c.editarContaFixa(q, ID, dadosFixa)],
    ["ativarContaFixa", () => c.ativarContaFixa(q, ID, false)],
    ["listarContasAvulsas", () => c.listarContasAvulsas(q)],
    ["criarContaAvulsa", () => c.criarContaAvulsa(q, dadosAvulsa)],
    ["editarContaAvulsa", () => c.editarContaAvulsa(q, ID, dadosAvulsa)],
    ["cancelarContaAvulsa", () => c.cancelarContaAvulsa(q, ID, true)],
    ["lerTaxas", () => c.lerTaxas(q)],
    ["salvarTaxas", () => c.salvarTaxas(q, { debitoBp: 100, creditoBp: 100 })],
  ];
}

async function codigoDoErro(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof ErroFinanceiro ? e.codigo : `outro: ${String(e)}`;
  }
  return "sem erro";
}

describe("FP1 funcionário não toca no financeiro", () => {
  it("toda função dos dois serviços lança sem_acesso e não chama banco, cofre nem simulador", async () => {
    const e = espioes();
    const f = criarFinanceiro({
      comEmpresa: e.comEmpresa,
      cofre: e.cofre,
      agendamentosDeTeste: e.agendamentosDeTeste,
    });
    const c = criarFinanceiroCadastros({ comEmpresa: e.comEmpresa, cofre: e.cofre });
    const todas = [
      ...chamadasDoFinanceiro(f, funcionario),
      ...chamadasDosCadastros(c, funcionario),
    ];
    expect(todas).toHaveLength(22);
    for (const [nome, fazer] of todas) {
      expect(await codigoDoErro(fazer()), nome).toBe("sem_acesso");
    }
    expect(e.chamadas).toEqual({ comEmpresa: 0, cofre: 0, teste: 0 });
  });
});

describe("FP2 administrador sem empresa em atuação", () => {
  it("toda função recusa com sem_acesso e não chama nada", async () => {
    const e = espioes();
    const f = criarFinanceiro({
      comEmpresa: e.comEmpresa,
      cofre: e.cofre,
      agendamentosDeTeste: e.agendamentosDeTeste,
    });
    const c = criarFinanceiroCadastros({ comEmpresa: e.comEmpresa, cofre: e.cofre });
    const admin: Solicitante = { contaId: ID as ContaId, papel: "admin_axiordos", empresaId: null };
    for (const [nome, fazer] of [
      ...chamadasDoFinanceiro(f, admin),
      ...chamadasDosCadastros(c, admin),
    ]) {
      expect(await codigoDoErro(fazer()), nome).toBe("sem_acesso");
    }
    expect(e.chamadas).toEqual({ comEmpresa: 0, cofre: 0, teste: 0 });
  });

  it("papel desconhecido e dono sem empresa também falham fechado", async () => {
    const e = espioes();
    const f = criarFinanceiro({
      comEmpresa: e.comEmpresa,
      cofre: e.cofre,
      agendamentosDeTeste: e.agendamentosDeTeste,
    });
    for (const q of [
      { ...funcionario, papel: "gerente" as never },
      { ...funcionario, papel: "dono" as const, empresaId: null },
    ]) {
      expect(await codigoDoErro(f.balancoDoMes(q))).toBe("sem_acesso");
    }
    expect(e.chamadas).toEqual({ comEmpresa: 0, cofre: 0, teste: 0 });
  });
});

describe("FP3 e FP4 admin atuando e dono", () => {
  let a: Ambiente;
  let c: Cenario;
  beforeAll(async () => {
    a = await abrirAmbiente();
  });
  afterAll(async () => {
    await fecharAmbiente(a);
  });
  beforeEach(async () => {
    c = await cenarioFinanceiro(a);
  });

  it("FP4: o dono usa tudo e o autor é a conta dele", async () => {
    const { fin } = servicosDe(a);
    const r = await fin.lancar(donoDe(a, c.empresa), {
      tipo: "entrou",
      valorCentavos: 100,
      forma: "pix",
      categoria: { padrao: "outras_entradas" },
    });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.autor_id).toBe(a.ator);
  });

  it("FP3: admin atuando na empresa lança e lê; o autor é o administrador", async () => {
    const { fin, cad } = servicosDe(a);
    const admin: Solicitante = { contaId: a.ator, papel: "admin_axiordos", empresaId: c.empresa };
    const r = await fin.lancar(admin, {
      tipo: "saiu",
      valorCentavos: 250,
      forma: "dinheiro",
      categoria: { padrao: "outras_saidas" },
      data: diaDeHoje(),
    });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.autor_id).toBe(a.ator);
    expect((await fin.balancoDoMes(admin)).saiuCentavos).toBe(250);
    expect(await cad.lerTaxas(admin)).toEqual({ debitoBp: null, creditoBp: null });
    expect((await cad.salvarTaxas(admin, { debitoBp: 100, creditoBp: null })).ok).toBe(true);
  });
});

describe("FP5 o que os serviços expõem", () => {
  it("lista exata das funções do financeiro e dos cadastros", () => {
    const e = espioes();
    const f = criarFinanceiro({
      comEmpresa: e.comEmpresa,
      cofre: e.cofre,
      agendamentosDeTeste: e.agendamentosDeTeste,
    });
    const c = criarFinanceiroCadastros({ comEmpresa: e.comEmpresa, cofre: e.cofre });
    expect(Object.keys(f).sort()).toEqual(
      [
        "atendimentosDoDia",
        "balancoDoMes",
        "desfazer",
        "lancamentosDoMes",
        "lancar",
        "pagarContaAvulsa",
        "pagarContaFixa",
        "receberAtendimento",
      ].sort(),
    );
    expect(Object.keys(c).sort()).toEqual(
      [
        "ativarCategoria",
        "ativarContaFixa",
        "cancelarContaAvulsa",
        "criarCategoria",
        "criarContaAvulsa",
        "criarContaFixa",
        "editarContaAvulsa",
        "editarContaFixa",
        "lerTaxas",
        "listarCategorias",
        "listarContasAvulsas",
        "listarContasFixas",
        "renomearCategoria",
        "salvarTaxas",
      ].sort(),
    );
    // Nenhuma função serve para apagar ou editar lançamento (R14).
    for (const nome of [...Object.keys(f), ...Object.keys(c)]) {
      expect(nome).not.toMatch(/apagar|excluir|remover|editarLancamento|atualizarLancamento/i);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// FP6: fronteira de imports (a secretária e o link público não alcançam o financeiro)
// ---------------------------------------------------------------------------------------------

const raiz = new URL("../", import.meta.url);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");

function importsRelativos(fonte: string): string[] {
  const achados = [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
  return achados.filter((x) => x.startsWith("."));
}

function alcancaveisDe(inicio: string): Set<string> {
  const raizFs = fileURLToPath(raiz);
  const visitados = new Set<string>();
  const fila = [inicio];
  while (fila.length > 0) {
    const atual = fila.pop() as string;
    if (visitados.has(atual)) {
      continue;
    }
    visitados.add(atual);
    for (const rel of importsRelativos(ler(atual))) {
      const alvo = new URL(rel, new URL(atual, raiz));
      const relativoDaRaiz = fileURLToPath(alvo).slice(raizFs.length);
      expect(existsSync(alvo), `${atual} importa ${rel}: não existe`).toBe(true);
      fila.push(relativoDaRaiz);
    }
  }
  return visitados;
}

const arquivosDe = (pasta: string, filtro: (n: string) => boolean): string[] =>
  readdirSync(new URL(pasta, raiz), { withFileTypes: true })
    .filter((d) => d.isFile() && filtro(d.name))
    .map((d) => `${pasta}${d.name}`);

describe("FP6 a secretária e o link público não alcançam o financeiro", () => {
  const ENTRADAS = [
    ...arquivosDe("src/secretaria/", (n) => n.endsWith(".ts")),
    ...arquivosDe("src/web/rotas/", (n) => n.startsWith("link-") && n.endsWith(".ts")),
    ...arquivosDe("src/db/", (n) => n.startsWith("secretaria-") && n.endsWith(".ts")),
    ...arquivosDe("src/db/", (n) => n.startsWith("link-") && n.endsWith(".ts")),
    "src/web/link-pagina.ts",
  ];

  it("as entradas existem", () => {
    expect(ENTRADAS.length).toBeGreaterThan(10);
    for (const e of ENTRADAS) {
      expect(existsSync(new URL(e, raiz)), e).toBe(true);
    }
  });

  it("controle: o varredor enxerga o grafo (o financeiro alcança o banco e o simulador)", () => {
    const grafo = alcancaveisDe("src/db/financeiro.ts");
    expect(grafo.has("src/db/com-empresa.ts")).toBe(true);
    expect(grafo.has("src/db/secretaria-painel.ts")).toBe(true);
    expect(alcancaveisDe("src/db/secretaria-painel.ts").has("src/db/com-empresa.ts")).toBe(true);
  });

  it("nenhum grafo de imports chega a src/db/financeiro*.ts", () => {
    for (const entrada of ENTRADAS) {
      const grafo = alcancaveisDe(entrada);
      for (const alcancado of grafo) {
        expect(
          /^src\/db\/financeiro[^/]*\.ts$/.test(alcancado) ||
            alcancado === "src/dominio/financeiro.ts",
          `${entrada} alcança ${alcancado}`,
        ).toBe(false);
      }
    }
  });
});
