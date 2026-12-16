import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { editarProfissionalComServicos } from "../src/db/agenda.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente as AmbienteAgenda,
  diaDeHoje,
  inserirAgendamento,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let contaDono: string;
let corteA: string;
let barbaA: string;

beforeAll(async () => {
  a = await abrirAmbiente();
  ag = {
    dono: a.dono,
    pool: a.pool,
    comEmpresa: criarComEmpresa(a.pool),
    ator: parseContaId("0198f6a0-0000-7000-8000-000000000001") as ContaId,
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  corteA = await semearServico(ag, empA, { nome: "Corte" });
  barbaA = await semearServico(ag, empA, { nome: "Barba" });
  contaDono = await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}
const comoDonoA = () => entrarComo("dono@a.test");

async function comoFuncionario() {
  await contaComSenha(a.dono, {
    email: "func@a.test",
    empresaId: empA,
    papel: "funcionario",
    nome: "Funcionária",
  });
  return entrarComo("func@a.test");
}

async function profissionaisNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ id: string; nome: string; ativo: boolean; servicos: string[] }>(
      `SELECT p.id, p.nome, p.ativo,
              array(SELECT ps.servico_id::text FROM public.profissionais_servicos ps
                     WHERE ps.profissional_id = p.id ORDER BY 1) AS servicos
         FROM public.profissionais p ORDER BY p.nome`,
    );
    return r.rows;
  });
}

async function auditoriaProfissionais(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ acao: string; ator_id: string | null }>(
      "SELECT acao, ator_id FROM public.auditoria WHERE tabela = 'profissionais' ORDER BY id",
    );
    return r.rows;
  });
}

describe("P1: acesso", () => {
  it("funcionário recebe 403 em todas as rotas; nada muda", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const s = await comoFuncionario();
    const antes = JSON.stringify(await profissionaisNoBanco(empA));
    for (const url of [
      "/painel/profissionais",
      "/painel/profissionais/novo",
      `/painel/profissionais/${prof}`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).not.toContain("Ju");
    }
    for (const [url, corpo] of [
      ["/painel/profissionais/novo", { nome: "Intruso" }],
      [`/painel/profissionais/${prof}`, { nome: "Renomeada" }],
      [`/painel/profissionais/${prof}/desativar`, {}],
      [`/painel/profissionais/${prof}/reativar`, {}],
    ] as const) {
      const r = await postarLogado(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await profissionaisNoBanco(empA))).toBe(antes);
  });

  it("sem sessão vai para /entrar; admin sem empresa vai para /admin", async () => {
    const anonimo = novoNavegador(a.s);
    for (const url of ["/painel/profissionais", "/painel/profissionais/novo"]) {
      const r = await obter(anonimo, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/entrar");
    }
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const s = await entrarComo("adm@ax.test");
    for (const url of ["/painel/profissionais", "/painel/profissionais/novo"]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/admin");
    }
    const p = await postarLogado(s, "/painel/profissionais/novo", { nome: "X" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
    expect(await profissionaisNoBanco(empA)).toEqual([]);
  });

  it("POST sem _csrf é recusado", async () => {
    const s = await comoDonoA();
    const r = await postarForm(s, "/painel/profissionais/novo", { nome: "Sem csrf" });
    expect(r.statusCode).toBe(403);
    expect(await profissionaisNoBanco(empA)).toEqual([]);
  });

  it("POST sem _csrf é recusado também em editar, desativar e reativar; nada muda", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const inativa = await semearProfissional(ag, empA, { nome: "Lia", ativo: false });
    const s = await comoDonoA();
    const antes = JSON.stringify(await profissionaisNoBanco(empA));
    for (const [url, corpo] of [
      [`/painel/profissionais/${prof}`, { nome: "Renomeada", servico: barbaA }],
      [`/painel/profissionais/${prof}/desativar`, {}],
      [`/painel/profissionais/${inativa}/reativar`, {}],
    ] as const) {
      const r = await postarForm(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await profissionaisNoBanco(empA))).toBe(antes);
  });
});

describe("P2: criar, editar, desativar e reativar", () => {
  it("na criação os serviços ativos vêm marcados; o desativado não", async () => {
    await semearServico(ag, empA, { nome: "Antigo", ativo: false });
    const s = await comoDonoA();
    const r = await obter(s, "/painel/profissionais/novo");
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(new RegExp(`value="${corteA}" checked`));
    expect(r.body).toMatch(new RegExp(`value="${barbaA}" checked`));
    const antigo =
      /<input type="checkbox" name="servico" value="[^"]+"([^>]*)><span>Antigo \(desativado\)/.exec(
        r.body,
      );
    expect(antigo).not.toBeNull();
    expect(antigo?.[1]).not.toContain("checked");
    expect(r.body).not.toMatch(/<script|\son[a-z]+=/i);
  });

  it("cria com os serviços escolhidos, aparece na lista e ignora empresa_id forjado", async () => {
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/profissionais/novo", {
      nome: "  Ju  ",
      empresa_id: empB,
      servico: corteA,
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/profissionais?ok=criado");
    const lista = await profissionaisNoBanco(empA);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ nome: "Ju", ativo: true, servicos: [corteA] });
    expect(await profissionaisNoBanco(empB)).toEqual([]);
    const tela = await obter(s, "/painel/profissionais?ok=criado");
    expect(tela.body).toContain("Profissional cadastrado.");
    expect(tela.body).toContain("Ju");
    expect(tela.body).toContain("Corte");
    expect(tela.body).not.toContain("Barba</td>");
  });

  it("nome vazio dá 400; nome repetido dá 409; serviço de outra empresa dá 400", async () => {
    const s = await comoDonoA();
    const servicoB = await semearServico(ag, empB, { nome: "Alinhamento B" });
    const vazio = await postarLogado(s, "/painel/profissionais/novo", { nome: "   " });
    expect(vazio.statusCode).toBe(400);
    expect(vazio.body).toContain("Informe o nome");
    await postarLogado(s, "/painel/profissionais/novo", { nome: "Ju" });
    const repetido = await postarLogado(s, "/painel/profissionais/novo", { nome: "ju" });
    expect(repetido.statusCode).toBe(409);
    expect(repetido.body).toContain("Já existe um profissional com este nome.");
    const alheio = await postarLogado(s, "/painel/profissionais/novo", {
      nome: "Outro",
      servico: servicoB,
    });
    expect(alheio.statusCode).toBe(400);
    expect(await profissionaisNoBanco(empA)).toHaveLength(1);
    expect(await profissionaisNoBanco(empB)).toEqual([]);
  });

  it("edita o nome e os serviços", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const s = await comoDonoA();
    const tela = await obter(s, `/painel/profissionais/${prof}`);
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toMatch(new RegExp(`value="${corteA}" checked`));
    const r = await postarLogado(s, `/painel/profissionais/${prof}`, {
      nome: "Juliana",
      servico: barbaA,
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/profissionais/${prof}?ok=salvo`);
    expect((await profissionaisNoBanco(empA))[0]).toMatchObject({
      nome: "Juliana",
      servicos: [barbaA],
    });
  });

  it("desativa e reativa; a auditoria guarda o dono como ator", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const s = await comoDonoA();
    const d = await postarLogado(s, `/painel/profissionais/${prof}/desativar`, {});
    expect(d.statusCode).toBe(303);
    expect((await profissionaisNoBanco(empA))[0]?.ativo).toBe(false);
    const r = await postarLogado(s, `/painel/profissionais/${prof}/reativar`, {});
    expect(r.statusCode).toBe(303);
    expect((await profissionaisNoBanco(empA))[0]?.ativo).toBe(true);
    const auditoria = await auditoriaProfissionais(empA);
    const alteracoes = auditoria.filter((l) => l.acao === "alterar");
    expect(alteracoes).toHaveLength(2);
    expect(alteracoes.every((l) => l.ator_id === contaDono)).toBe(true);
  });

  it("não desativa com horários futuros e diz quantos", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const dia = diaDeHoje(3);
    for (const hora of ["09:00", "10:00"]) {
      await inserirAgendamento(ag, {
        empresa: empA,
        profissional: prof,
        servico: corteA,
        inicio: sp(dia, hora),
        fim: sp(dia, `${hora.slice(0, 2)}:30`),
      });
    }
    const s = await comoDonoA();
    const r = await postarLogado(s, `/painel/profissionais/${prof}/desativar`, {});
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("2 horários marcados");
    expect((await profissionaisNoBanco(empA))[0]?.ativo).toBe(true);
  });

  it("administrador atuando: o ator da auditoria é o administrador", async () => {
    const adm = await contaComSenha(a.dono, {
      email: "adm@ax.test",
      papel: "admin_axiordos",
      nome: "Admin",
    });
    const s = await entrarComo("adm@ax.test");
    expect((await postarLogado(s, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    const r = await postarLogado(s, "/painel/profissionais/novo", { nome: "Ju", servico: corteA });
    expect(r.statusCode).toBe(303);
    const auditoria = await auditoriaProfissionais(empA);
    expect(auditoria.length).toBeGreaterThan(0);
    expect(auditoria.every((l) => l.ator_id === adm)).toBe(true);
    expect(await profissionaisNoBanco(empB)).toEqual([]);
  });
});

describe("P3: isolamento e escape", () => {
  it("profissional de B: 404 em ver, editar, desativar e reativar; nada muda", async () => {
    const deB = await semearProfissional(ag, empB, { nome: "Mecânico Beto" });
    await semearProfissional(ag, empA, { nome: "Ju" });
    const s = await comoDonoA();
    const antes = JSON.stringify([
      await profissionaisNoBanco(empA),
      await profissionaisNoBanco(empB),
    ]);
    expect((await obter(s, `/painel/profissionais/${deB}`)).statusCode).toBe(404);
    for (const url of [
      `/painel/profissionais/${deB}`,
      `/painel/profissionais/${deB}/desativar`,
      `/painel/profissionais/${deB}/reativar`,
    ]) {
      const r = await postarLogado(s, url, { nome: "Tomado" });
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).not.toContain("Mecânico Beto");
    }
    for (const ruim of ["1", "../admin", "00000000-0000-0000-0000-000000000000"]) {
      const r = await obter(s, `/painel/profissionais/${encodeURIComponent(ruim)}`);
      expect(r.statusCode).toBe(404);
    }
    const lista = await obter(s, "/painel/profissionais");
    expect(lista.body).not.toContain("Mecânico Beto");
    expect(
      JSON.stringify([await profissionaisNoBanco(empA), await profissionaisNoBanco(empB)]),
    ).toBe(antes);
  });

  it("HTML digitado no nome sai escapado, sem script", async () => {
    const s = await comoDonoA();
    const nome = "<script>alert(1)</script><b>negrito</b>";
    const r = await postarLogado(s, "/painel/profissionais/novo", { nome });
    expect(r.statusCode).toBe(303);
    const id = (await profissionaisNoBanco(empA))[0]?.id ?? "";
    for (const url of ["/painel/profissionais", `/painel/profissionais/${id}`]) {
      const tela = await obter(s, url);
      expect(tela.statusCode).toBe(200);
      expect(tela.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(tela.body).not.toContain("<script");
      expect(tela.body).not.toContain("<b>negrito");
      expect(tela.body).not.toMatch(/\son[a-z]+=/i);
    }
  });
});

describe("P4: texto inválido e edição atômica", () => {
  it("%00 no nome dá 400 com mensagem de campo, na criação e na edição; nada é gravado", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const s = await comoDonoA();
    const antes = JSON.stringify(await profissionaisNoBanco(empA));
    const novo = await postarLogado(s, "/painel/profissionais/novo", { nome: "Ana\u0000" });
    expect(novo.statusCode).toBe(400);
    expect(novo.body).toContain("Use só letras, números e pontuação.");
    const edicao = await postarLogado(s, `/painel/profissionais/${prof}`, {
      nome: "Ju\u0000",
      servico: barbaA,
    });
    expect(edicao.statusCode).toBe(400);
    expect(edicao.body).toContain("Use só letras, números e pontuação.");
    expect(JSON.stringify(await profissionaisNoBanco(empA))).toBe(antes);
  });

  it("serviços inválidos na edição: o nome não muda (uma transação só)", async () => {
    const prof = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
    const servicoB = await semearServico(ag, empB, { nome: "Alinhamento B" });
    const s = await comoDonoA();
    const antes = JSON.stringify(await profissionaisNoBanco(empA));
    const r = await postarLogado(s, `/painel/profissionais/${prof}`, {
      nome: "Renomeada",
      servico: servicoB,
    });
    expect(r.statusCode).toBe(400);
    expect(JSON.stringify(await profissionaisNoBanco(empA))).toBe(antes);
    // Direto na camada db, com um id bem formado que não é serviço da empresa.
    const direto = await editarProfissionalComServicos(
      empA,
      parseContaId(contaDono) as ContaId,
      prof,
      {
        nome: "Renomeada",
        servicoIds: [servicoB],
      },
    );
    expect(direto).toBe("servico_inexistente");
    expect(JSON.stringify(await profissionaisNoBanco(empA))).toBe(antes);
  });
});
