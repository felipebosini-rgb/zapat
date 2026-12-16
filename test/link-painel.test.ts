import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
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
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { auditoriaDoLink, semearLink } from "./ajudantes/link.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/** Tela do dono para o link público (`/painel/link`): P1 a P5. */

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let contaDono: string;
let contaAdmin: string;

beforeAll(async () => {
  a = await abrirAmbiente();
  ag = {
    dono: a.dono,
    pool: a.pool,
    comEmpresa: criarComEmpresa(a.pool),
    ator: parseContaId("0198f6a0-0000-7000-8000-000000000001"),
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  const corte = await semearServico(ag, empA, {
    nome: "Corte",
    duracaoMin: 30,
    precoCentavos: 5000,
  });
  await semearProfissional(ag, empA, { nome: "Ju", servicos: [corte] });
  contaDono = await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
  contaAdmin = await contaComSenha(a.dono, {
    email: "admin@ax.test",
    papel: "admin_axiordos",
    nome: "Admin",
  });
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}
const comoDonoA = () => entrarComo("dono@a.test");

interface LinhaLink {
  empresa_id: string;
  codigo: string;
  ativo: boolean;
  mostrar_precos: boolean;
}

async function linksNoBanco(): Promise<LinhaLink[]> {
  const r = await a.dono.query<LinhaLink>(
    "SELECT empresa_id, codigo, ativo, mostrar_precos FROM plataforma.links_agendamento ORDER BY empresa_id",
  );
  return r.rows;
}

async function linkDe(empresa: EmpresaId): Promise<LinhaLink | undefined> {
  return (await linksNoBanco()).find((l) => l.empresa_id === empresa);
}

/** Visitante anônimo abrindo o link público. */
const visitante = (codigo: string, consulta = "") =>
  obter(novoNavegador(a.s), `/agendar/${codigo}${consulta}`);

async function pagina404Global() {
  const r = await obter(novoNavegador(a.s), "/nao-existe-mesmo");
  const { date: _d, ...cab } = r.headers;
  return { status: r.statusCode, cab, corpo: r.body };
}

async function semData(r: Awaited<ReturnType<typeof visitante>>) {
  const { date: _d, ...cab } = r.headers;
  return { status: r.statusCode, cab, corpo: r.body };
}

describe("P1. ciclo completo do dono", () => {
  it("liga, copia, desliga (404), religa (mesmo endereço) e gera novo (o antigo dá 404)", async () => {
    const s = await comoDonoA();
    const inicial = await obter(s, "/painel/link");
    expect(inicial.statusCode).toBe(200);
    expect(inicial.body).toContain("O link ainda não foi criado.");
    expect(inicial.body).toContain("Ligar o link");
    expect(inicial.body).not.toContain("/agendar/");
    expect(await linksNoBanco()).toEqual([]);

    // Liga: cria o link, ligado e sem preços.
    const criar = await postarLogado(s, "/painel/link/criar", {});
    expect(criar.statusCode).toBe(303);
    expect(criar.headers.location).toBe("/painel/link?ok=criado");
    const criado = await linkDe(empA);
    expect(criado).toMatchObject({ ativo: true, mostrar_precos: false });
    const codigo = criado?.codigo ?? "";
    expect(codigo).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const ligado = await obter(s, "/painel/link?ok=criado");
    expect(ligado.body).toContain("O link foi criado e está ligado.");
    expect(ligado.body).toContain(`value="https://painel.teste/agendar/${codigo}"`);
    expect(ligado.body).toContain("Ligado");
    expect(ligado.body).toContain("Desligar");
    expect(ligado.body).not.toContain("Religar");
    expect(ligado.body).not.toMatch(/painel\.axiordos/i);
    expect((await visitante(codigo)).statusCode).toBe(200);

    // Criar de novo, com o link já existente, não troca o código.
    const outraVez = await postarLogado(s, "/painel/link/criar", {});
    expect(outraVez.statusCode).toBe(303);
    expect((await linkDe(empA))?.codigo).toBe(codigo);

    // Desliga: o endereço dá o 404 do sistema; o dono continua vendo o endereço e o estado.
    const desliga = await postarLogado(s, "/painel/link/desligar", {});
    expect(desliga.statusCode).toBe(303);
    expect(desliga.headers.location).toBe("/painel/link?ok=desligado");
    expect(await semData(await visitante(codigo))).toEqual(await pagina404Global());
    const desligado = await obter(s, "/painel/link?ok=desligado");
    expect(desligado.body).toContain("Desligado");
    expect(desligado.body).toContain("Religar");
    expect(desligado.body).toContain(`/agendar/${codigo}`);

    // Religa: volta o mesmo endereço (D2).
    const religa = await postarLogado(s, "/painel/link/ligar", {});
    expect(religa.statusCode).toBe(303);
    expect((await linkDe(empA))?.codigo).toBe(codigo);
    expect((await visitante(codigo)).statusCode).toBe(200);

    // Gerar novo: a confirmação vem antes e não muda nada.
    const confirmar = await obter(s, "/painel/link/novo");
    expect(confirmar.statusCode).toBe(200);
    expect(confirmar.body).toContain("O endereço atual vai parar de funcionar.");
    expect(confirmar.body).toContain("Voltar sem mudar nada");
    expect((await linkDe(empA))?.codigo).toBe(codigo);

    const novo = await postarLogado(s, "/painel/link/novo", {});
    expect(novo.statusCode).toBe(303);
    expect(novo.headers.location).toBe("/painel/link?ok=novo");
    const trocado = await linkDe(empA);
    expect(trocado?.codigo).not.toBe(codigo);
    expect(trocado?.ativo).toBe(true);
    expect(await semData(await visitante(codigo))).toEqual(await pagina404Global());
    expect((await visitante(trocado?.codigo ?? "")).statusCode).toBe(200);
    const aposTroca = await obter(s, "/painel/link");
    expect(aposTroca.body).toContain(`/agendar/${trocado?.codigo}`);
    expect(aposTroca.body).not.toContain(codigo);
  });

  it("gerar novo com o link desligado mantém o link desligado", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", {});
    const antigo = (await linkDe(empA))?.codigo ?? "";
    await postarLogado(s, "/painel/link/desligar", {});
    await postarLogado(s, "/painel/link/novo", {});
    const depois = await linkDe(empA);
    expect(depois?.ativo).toBe(false);
    expect(depois?.codigo).not.toBe(antigo);
  });

  it("a confirmação de 'novo' sem link criado volta para a tela do link", async () => {
    const s = await comoDonoA();
    const r = await obter(s, "/painel/link/novo");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/link");
    // Ligar e desligar sem link criado não criam nada.
    expect((await postarLogado(s, "/painel/link/desligar", {})).statusCode).toBe(303);
    expect((await postarLogado(s, "/painel/link/ligar", {})).statusCode).toBe(303);
    expect((await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" })).statusCode).toBe(
      303,
    );
    expect(await linksNoBanco()).toEqual([]);
  });

  it("ligar, desligar e preços sem link criado redirecionam sem ?ok=", async () => {
    const s = await comoDonoA();
    for (const [rota, corpo] of [
      ["/painel/link/ligar", {}],
      ["/painel/link/desligar", {}],
      ["/painel/link/precos", { mostrar_precos: "1" }],
      ["/painel/link/precos", {}],
    ] as const) {
      const r = await postarLogado(s, rota, corpo);
      expect(r.statusCode, rota).toBe(303);
      expect(r.headers.location, rota).toBe("/painel/link");
    }
    expect(await linksNoBanco()).toEqual([]);
  });

  it("POST /painel/link/novo sem link existente cria e não fala em novo endereço", async () => {
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/link/novo", {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/link?ok=criado");
    expect(await linksNoBanco()).toHaveLength(1);
  });

  it("a auditoria tem o ator da sessão e nunca o código", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", {});
    const primeiro = (await linkDe(empA))?.codigo ?? "";
    await postarLogado(s, "/painel/link/desligar", {});
    await postarLogado(s, "/painel/link/desligar", {});
    await postarLogado(s, "/painel/link/ligar", {});
    await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" });
    await postarLogado(s, "/painel/link/novo", {});
    const segundo = (await linkDe(empA))?.codigo ?? "";
    const linhas = await auditoriaDoLink(a.dono, empA);
    // criar, desligar, ligar, preços, novo (o segundo "desligar" não mudou nada: sem linha).
    expect(linhas.map((l) => l.acao)).toEqual([
      "inserir",
      "alterar",
      "alterar",
      "alterar",
      "alterar",
    ]);
    for (const l of linhas) {
      expect(l.ator_id).toBe(contaDono);
      expect(l.registro_id).toBe(empA);
      const texto = JSON.stringify([l.antes, l.depois]);
      expect(texto).not.toContain(primeiro);
      expect(texto).not.toContain(segundo);
    }
  });

  it("o dono vê o item 'Link de horários' na navegação; o funcionário não vê nada", async () => {
    const s = await comoDonoA();
    const r = await obter(s, "/painel");
    expect(r.body).toContain('<a class="ax-cab-link" href="/painel/link">Link de horários</a>');
    await contaComSenha(a.dono, { email: "func@a.test", empresaId: empA, papel: "funcionario" });
    const f = await entrarComo("func@a.test");
    expect((await obter(f, "/painel")).body).not.toContain("/painel/link");
  });
});

describe("P2. preços no link", () => {
  it("a caixa 'Mostrar preços no link' liga e desliga o preço na página pública", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", {});
    const codigo = (await linkDe(empA))?.codigo ?? "";

    const padrao = await obter(s, "/painel/link");
    expect(padrao.body).toContain("Mostrar preços no link");
    expect(padrao.body).not.toMatch(/name="mostrar_precos" value="1" checked/);
    expect((await visitante(codigo)).body).not.toContain("R$");

    const liga = await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" });
    expect(liga.headers.location).toBe("/painel/link?ok=precos_sim");
    expect((await linkDe(empA))?.mostrar_precos).toBe(true);
    expect((await obter(s, "/painel/link")).body).toMatch(
      /name="mostrar_precos" value="1" checked/,
    );
    expect((await visitante(codigo)).body).toContain("R$ 50,00");

    // Caixa desmarcada: o campo nem vai no corpo.
    const desliga = await postarLogado(s, "/painel/link/precos", {});
    expect(desliga.headers.location).toBe("/painel/link?ok=precos_nao");
    expect((await linkDe(empA))?.mostrar_precos).toBe(false);
    expect((await visitante(codigo)).body).not.toContain("R$");
    // Valor qualquer que não seja "1" também desliga.
    await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" });
    await postarLogado(s, "/painel/link/precos", { mostrar_precos: "true" });
    expect((await linkDe(empA))?.mostrar_precos).toBe(false);
  });

  it("mudar o preço não troca o código nem desliga o link", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", {});
    const antes = await linkDe(empA);
    await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" });
    expect(await linkDe(empA)).toEqual({ ...antes, mostrar_precos: true });
  });
});

describe("P3. papéis", () => {
  const POSTS = [
    "/painel/link/criar",
    "/painel/link/ligar",
    "/painel/link/desligar",
    "/painel/link/precos",
    "/painel/link/novo",
  ];

  it("funcionário recebe 403 em todas as rotas e nada muda", async () => {
    const codigo = await semearLink(a.dono, empA);
    await contaComSenha(a.dono, { email: "func@a.test", empresaId: empA, papel: "funcionario" });
    const f = await entrarComo("func@a.test");
    const antes = JSON.stringify(await linksNoBanco());
    for (const rota of ["/painel/link", "/painel/link/novo"]) {
      const r = await obter(f, rota);
      expect(r.statusCode, rota).toBe(403);
      expect(r.body, rota).not.toContain(codigo);
    }
    for (const rota of POSTS) {
      const r = await postarLogado(f, rota, { mostrar_precos: "1" });
      expect(r.statusCode, rota).toBe(403);
    }
    expect(JSON.stringify(await linksNoBanco())).toBe(antes);
    expect(await auditoriaDoLink(a.dono, empA)).toEqual([]);
  });

  it("sem sessão vai para /entrar", async () => {
    const anonimo = novoNavegador(a.s);
    for (const rota of ["/painel/link", "/painel/link/novo"]) {
      const r = await obter(anonimo, rota);
      expect(r.statusCode, rota).toBe(303);
      expect(r.headers.location, rota).toBe("/entrar");
    }
  });

  it("administrador sem empresa em atuação vai para /admin e não muda nada", async () => {
    const s = await entrarComo("admin@ax.test");
    for (const rota of ["/painel/link", "/painel/link/novo"]) {
      const r = await obter(s, rota);
      expect(r.statusCode, rota).toBe(303);
      expect(r.headers.location, rota).toBe("/admin");
    }
    for (const rota of POSTS) {
      const r = await postarLogado(s, rota, { empresa_id: empA });
      expect(r.statusCode, rota).toBe(303);
      expect(r.headers.location, rota).toBe("/admin");
    }
    expect(await linksNoBanco()).toEqual([]);
  });

  it("administrador atuando muda o link da empresa em atuação e é o ator na auditoria", async () => {
    const s = await entrarComo("admin@ax.test");
    expect((await postarLogado(s, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    const tela = await obter(s, "/painel/link");
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toContain('href="/painel/link"');
    expect((await postarLogado(s, "/painel/link/criar", {})).statusCode).toBe(303);
    expect((await postarLogado(s, "/painel/link/precos", { mostrar_precos: "1" })).statusCode).toBe(
      303,
    );
    expect((await linkDe(empA))?.mostrar_precos).toBe(true);
    expect(await linkDe(empB)).toBeUndefined();
    const linhas = await auditoriaDoLink(a.dono, empA);
    expect(linhas.length).toBe(2);
    for (const l of linhas) {
      expect(l.ator_id).toBe(contaAdmin);
    }
  });
});

describe("P4. CSRF e origem", () => {
  it("POST sem _csrf, com _csrf errado ou de outra origem é recusado e nada muda", async () => {
    const codigo = await semearLink(a.dono, empA);
    const s = await comoDonoA();
    const antes = JSON.stringify(await linksNoBanco());
    for (const rota of [
      "/painel/link/criar",
      "/painel/link/ligar",
      "/painel/link/desligar",
      "/painel/link/precos",
      "/painel/link/novo",
    ]) {
      const semToken = await postarForm(s, rota, { mostrar_precos: "1" });
      expect(semToken.statusCode, `${rota} sem token`).toBe(403);
      const errado = await postarForm(s, rota, { _csrf: "x".repeat(43) });
      expect(errado.statusCode, `${rota} token errado`).toBe(403);
      const outraOrigem = await postarLogado(s, rota, {}, { origin: "https://evil.test" });
      expect(outraOrigem.statusCode, `${rota} origem`).toBe(403);
      const entreSites = await postarLogado(s, rota, {}, { secFetchSite: "cross-site" });
      expect(entreSites.statusCode, `${rota} sec-fetch-site`).toBe(403);
    }
    expect(JSON.stringify(await linksNoBanco())).toBe(antes);
    expect((await linkDe(empA))?.codigo).toBe(codigo);
    expect(await auditoriaDoLink(a.dono, empA)).toEqual([]);
    // Os formulários da tela levam o token e usam POST.
    const tela = await obter(s, "/painel/link");
    expect(tela.body).toMatch(/<form method="post" action="\/painel\/link\/desligar">/);
    expect(tela.body).toMatch(/name="_csrf"/);
  });
});

describe("P5. o dono de A não afeta a empresa B", () => {
  it("nenhuma ação de A (nem com empresa no corpo ou na URL) mexe no link de B", async () => {
    const codigoB = await semearLink(a.dono, empB, { mostrarPrecos: true });
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", { empresa_id: empB, empresa: empB });
    await postarLogado(s, "/painel/link/desligar", { empresa_id: empB });
    await postarLogado(s, "/painel/link/precos", { empresa_id: empB });
    await postarLogado(s, "/painel/link/novo", { empresa_id: empB });
    await postarLogado(s, `/painel/link/desligar?empresa_id=${empB}`, {});
    expect(await linkDe(empB)).toEqual({
      empresa_id: empB,
      codigo: codigoB,
      ativo: true,
      mostrar_precos: true,
    });
    expect(await auditoriaDoLink(a.dono, empB)).toEqual([]);
    // O link de B continua valendo.
    expect((await visitante(codigoB)).statusCode).toBe(200);
    // E a tela de A não mostra o código de B.
    const tela = await obter(s, "/painel/link");
    expect(tela.body).not.toContain(codigoB);
    expect((await linkDe(empA))?.codigo).not.toBe(codigoB);
  });

  it("a tela do dono de B mostra só o código de B", async () => {
    const codigoA = await semearLink(a.dono, empA);
    const codigoB = await semearLink(a.dono, empB);
    const s = await entrarComo("dono@b.test");
    const r = await obter(s, "/painel/link");
    expect(r.body).toContain(codigoB);
    expect(r.body).not.toContain(codigoA);
  });

  it("o código não vai ao log do servidor", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/link/criar", {});
    const codigo = (await linkDe(empA))?.codigo ?? "";
    await obter(s, "/painel/link");
    await postarLogado(s, "/painel/link/novo", {});
    const novo = (await linkDe(empA))?.codigo ?? "";
    await visitante(codigo);
    await visitante(novo);
    const log = a.s.logs.texto();
    expect(log).not.toContain(codigo);
    expect(log).not.toContain(novo);
  });
});
