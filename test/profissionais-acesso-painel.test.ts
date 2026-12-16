import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  aguardarEnvios,
  contaComSenha,
  csrfDeFormulario,
  entrar,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  linkDoEmail,
  novoNavegador,
  postarLogado,
  SENHA_BOA,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente as AmbienteAgenda,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { contaDeProfissional } from "./ajudantes/profissional.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let servico: string;
let ju: string;
let beto: string;
let zeDaB: string;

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
  servico = await semearServico(ag, empA, { nome: "Corte" });
  ju = await semearProfissional(ag, empA, { nome: "Ju", servicos: [servico] });
  beto = await semearProfissional(ag, empA, { nome: "Beto", servicos: [servico] });
  zeDaB = await semearProfissional(ag, empB, { nome: "Zé" });
  await contaComSenha(a.dono, {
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

interface LinhaConta {
  id: string;
  email: string;
  papel: string;
  empresa_id: string;
  profissional_id: string | null;
  senha_hash: string | null;
  ativo: boolean;
}
async function contasDeFuncionarios(): Promise<LinhaConta[]> {
  const { rows } = await a.dono.query<LinhaConta>(
    `SELECT id, email, papel, empresa_id, profissional_id, senha_hash, ativo
       FROM plataforma.contas WHERE papel = 'funcionario' ORDER BY email`,
  );
  return rows;
}

/** O dono convida; devolve a resposta. */
const convidar = (s: ServidorDeTeste, profissional: string, email: string) =>
  postarLogado(s, `/painel/profissionais/${profissional}/convite`, { email });

/** Define a senha pelo link do e-mail (o que a pessoa faz depois do convite). */
async function definirSenhaPeloLink(email: string, senha = SENHA_BOA): Promise<void> {
  const mensagem = a.s.enviador.para(email).at(-1);
  expect(mensagem, `e-mail para ${email}`).toBeDefined();
  const { token } = linkDoEmail(mensagem?.texto ?? "");
  const s = novoNavegador(a.s);
  const csrf = await csrfDeFormulario(s, `/redefinir?t=${token}`);
  const r = await postarForm(s, "/redefinir", { t: token, senha, confirmacao: senha, _csrf: csrf });
  expect(r.statusCode).toBe(200);
}

describe("PA1: a seção 'Acesso ao painel' na edição do profissional", () => {
  it("sem conta: mostra o formulário de convite; na criação não aparece", async () => {
    const s = await comoDonoA();
    const r = await obter(s, `/painel/profissionais/${ju}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Acesso ao painel");
    expect(r.body).toContain(`action="/painel/profissionais/${ju}/convite"`);
    expect(r.body).toContain('name="email"');
    expect(r.body).not.toMatch(/<script|javascript:|\sstyle=/i);
    const novo = await obter(s, "/painel/profissionais/novo");
    expect(novo.body).not.toContain("Acesso ao painel");
  });

  it("administrador atuando vê só a nota, sem formulário, e recebe 403 nas ações", async () => {
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const s = await entrarComo("adm@ax.test");
    expect((await postarLogado(s, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    const r = await obter(s, `/painel/profissionais/${ju}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("O dono do negócio convida os profissionais.");
    expect(r.body).not.toContain("/convite");
    for (const url of [
      `/painel/profissionais/${ju}/convite`,
      `/painel/profissionais/${ju}/acesso/tirar`,
      `/painel/profissionais/${ju}/acesso/devolver`,
    ]) {
      const p = await postarLogado(s, url, { email: "x@a.test" });
      expect(p.statusCode, url).toBe(403);
    }
    expect(await contasDeFuncionarios()).toEqual([]);
  });

  it("funcionário e quem não entrou não chegam às rotas de acesso", async () => {
    await contaDeProfissional(a.dono, { email: "f@a.test", empresaId: empA, profissionalId: beto });
    const f = await entrarComo("f@a.test");
    const anonimo = novoNavegador(a.s);
    for (const url of [
      `/painel/profissionais/${ju}/convite`,
      `/painel/profissionais/${ju}/acesso/tirar`,
      `/painel/profissionais/${ju}/acesso/devolver`,
    ]) {
      expect((await postarLogado(f, url, { email: "x@a.test" })).statusCode, url).toBe(403);
      const r = await postarForm(anonimo, url, { email: "x@a.test" });
      expect(r.statusCode, url).toBe(403); // sem sessão nem token: o CSRF recusa antes
    }
    expect((await contasDeFuncionarios()).map((c) => c.email)).toEqual(["f@a.test"]);
  });
});

describe("PA2: convite, e-mail, senha, login e a agenda", () => {
  it("fluxo completo", async () => {
    const dono = await comoDonoA();
    const r = await convidar(dono, ju, "Ju@A.test");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/profissionais/${ju}?ok=convite`);

    const [conta] = await contasDeFuncionarios();
    expect(conta).toMatchObject({
      email: "ju@a.test",
      papel: "funcionario",
      empresa_id: empA,
      profissional_id: ju,
      senha_hash: null,
      ativo: true,
    });
    const mails = a.s.enviador.para("ju@a.test");
    expect(mails).toHaveLength(1);
    expect(mails[0]?.texto).toContain("30 minutos");
    const { url } = linkDoEmail(mails[0]?.texto ?? "");
    expect(url.startsWith("https://painel.teste/redefinir?t=")).toBe(true);

    // A tela mostra o convite pendente, com a nota e o botão de tirar o acesso.
    const pagina = await obter(dono, `/painel/profissionais/${ju}?ok=convite`);
    expect(pagina.body).toContain("Convite enviado.");
    expect(pagina.body).toContain("ju@a.test");
    expect(pagina.body).toContain("o link vale 30 minutos");
    expect(pagina.body).toContain("Esqueci minha senha");
    expect(pagina.body).toContain(`/painel/profissionais/${ju}/acesso/tirar`);
    expect(pagina.body).not.toContain(`action="/painel/profissionais/${ju}/convite"`);

    // Sem senha ainda, não entra.
    const antes = await entrar(novoNavegador(a.s), "ju@a.test", SENHA_BOA);
    expect(antes.statusCode).toBe(401);

    await definirSenhaPeloLink("ju@a.test");
    const ju1 = novoNavegador(a.s);
    const login = await entrar(ju1, "ju@a.test", SENHA_BOA);
    expect(login.statusCode).toBe(303);
    expect(login.headers.location).toBe("/painel");
    const painel = await obter(ju1, "/painel");
    expect(painel.statusCode).toBe(303);
    expect(painel.headers.location).toBe("/painel/minha-agenda");
    const agenda = await obter(ju1, "/painel/minha-agenda");
    expect(agenda.statusCode).toBe(200);
    expect(agenda.body).toContain("Ju");

    // Agora a tela do dono mostra "ativo" (sem a nota do convite).
    const ativa = await obter(dono, `/painel/profissionais/${ju}`);
    expect(ativa.body).toContain("ju@a.test");
    expect(ativa.body).toContain("tem acesso ao painel");
    expect(ativa.body).toContain(`/painel/profissionais/${ju}/acesso/tirar`);
    expect(ativa.body).not.toContain("o link vale 30 minutos");
    expect(ativa.body).not.toContain(`action="/painel/profissionais/${ju}/convite"`);
  });

  it("o link do e-mail vale 30 minutos e o token nunca aparece no banco nem nos logs", async () => {
    const dono = await comoDonoA();
    await convidar(dono, ju, "ju@a.test");
    const { token } = linkDoEmail(a.s.enviador.para("ju@a.test")[0]?.texto ?? "");
    const { rows } = await a.dono.query<{ dur: string }>(
      "SELECT (expira_em - criado_em)::text AS dur FROM plataforma.tokens_redefinicao",
    );
    expect(rows).toEqual([{ dur: "00:30:00" }]);
    const { varrerPlataforma } = await import("./ajudantes/plataforma.ts");
    expect(await varrerPlataforma(a.dono, token)).toEqual([]);
    expect(a.s.logs.texto()).not.toContain(token);
    expect(a.s.logs.texto()).not.toContain("ju@a.test");
  });

  it("falha no envio do e-mail: a conta fica criada e a tela diz 'sem envio'", async () => {
    const dono = await comoDonoA();
    const original = a.s.enviador.enviar.bind(a.s.enviador);
    a.s.enviador.enviar = async () => {
      throw new Error("smtp fora do ar");
    };
    try {
      const r = await convidar(dono, ju, "ju@a.test");
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toBe(`/painel/profissionais/${ju}?ok=convite_sem_envio`);
    } finally {
      a.s.enviador.enviar = original;
    }
    expect((await contasDeFuncionarios()).map((c) => c.email)).toEqual(["ju@a.test"]);
    const pagina = await obter(dono, `/painel/profissionais/${ju}?ok=convite_sem_envio`);
    expect(pagina.body).toContain("não pôde ser enviado");
    expect(pagina.body).toContain("Esqueci minha senha");
    // E ela consegue entrar usando "Esqueci minha senha".
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, "/esqueci-senha");
    await postarForm(s, "/esqueci-senha", { email: "ju@a.test", _csrf: csrf });
    await aguardarEnvios(a.s);
    expect(a.s.enviador.para("ju@a.test")).toHaveLength(1);
  });
});

describe("PA3: ramo 'ligar'", () => {
  it("e-mail de funcionário ativo da empresa, sem vínculo: liga, sem e-mail novo", async () => {
    const f = await contaDeProfissional(a.dono, {
      email: "cris@a.test",
      empresaId: empA,
      profissionalId: null,
      nome: "Cris",
    });
    const dono = await comoDonoA();
    const r = await convidar(dono, ju, "cris@a.test");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/profissionais/${ju}?ok=ligada`);
    expect(a.s.enviador.para("cris@a.test")).toHaveLength(0);
    const [conta] = await contasDeFuncionarios();
    expect(conta).toMatchObject({ id: f, profissional_id: ju });
    const pagina = await obter(dono, `/painel/profissionais/${ju}?ok=ligada`);
    expect(pagina.body).toContain("já tinha conta");
    // Ela já entra e vai para a própria agenda.
    const s = await entrarComo("cris@a.test");
    expect((await obter(s, "/painel")).headers.location).toBe("/painel/minha-agenda");
  });
});

describe("PA4: recusas do convite", () => {
  it("e-mail que já existe (dono, outra empresa, funcionário ligado): 409 com mensagem simples, nada criado", async () => {
    await contaDeProfissional(a.dono, {
      email: "lig@a.test",
      empresaId: empA,
      profissionalId: beto,
    });
    const dono = await comoDonoA();
    for (const email of ["dono@a.test", "dono@b.test", "lig@a.test"]) {
      const r = await convidar(dono, ju, email);
      expect(r.statusCode, email).toBe(409);
      expect(r.body, email).toContain("Não foi possível usar este e-mail. Use outro e-mail.");
      expect(a.s.enviador.para(email)).toHaveLength(0);
    }
    expect((await contasDeFuncionarios()).map((c) => c.email)).toEqual(["lig@a.test"]);
  });

  it("e-mail mal escrito: 400 com mensagem no campo", async () => {
    const dono = await comoDonoA();
    for (const ruim of ["", "sem-arroba", "a@b", "x y@a.test"]) {
      const r = await convidar(dono, ju, ruim);
      expect(r.statusCode, ruim).toBe(400);
      expect(r.body, ruim).toContain("Este e-mail não parece certo.");
    }
    expect(await contasDeFuncionarios()).toEqual([]);
  });

  it("profissional de outra empresa ou desconhecido: 404; desativado: 409; que já tem conta: 409", async () => {
    const dono = await comoDonoA();
    expect((await convidar(dono, zeDaB, "x@a.test")).statusCode).toBe(404);
    expect((await convidar(dono, "nao-e-uuid", "x@a.test")).statusCode).toBe(404);
    expect(
      (await convidar(dono, "0198f6a0-0000-7000-8000-0000000000ff", "x@a.test")).statusCode,
    ).toBe(404);
    const inativo = await semearProfissional(ag, empA, { nome: "Parado", ativo: false });
    const r = await convidar(dono, inativo, "x@a.test");
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Este profissional está desativado.");
    expect((await convidar(dono, ju, "ju@a.test")).statusCode).toBe(303);
    const outra = await convidar(dono, ju, "outro@a.test");
    expect(outra.statusCode).toBe(409);
    expect(outra.body).toContain("Este profissional já tem acesso ao painel.");
    expect((await contasDeFuncionarios()).map((c) => c.email)).toEqual(["ju@a.test"]);
  });

  it("10 tentativas com e-mails já existentes: a 11ª (qualquer e-mail) dá 429", async () => {
    const dono = await comoDonoA();
    for (let i = 0; i < 10; i += 1) {
      const r = await convidar(dono, ju, "dono@a.test");
      expect(r.statusCode, `tentativa ${i}`).toBe(409);
    }
    const r = await convidar(dono, ju, "novo@a.test");
    expect(r.statusCode).toBe(429);
    expect(a.s.enviador.para("novo@a.test")).toHaveLength(0);
    expect(await contasDeFuncionarios()).toHaveLength(0);
  });

  it("o 11º convite na hora dá 429 e nada é criado", async () => {
    const dono = await comoDonoA();
    const extras: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      extras.push(await semearProfissional(ag, empA, { nome: `Extra ${i + 1}` }));
    }
    for (let i = 0; i < 10; i += 1) {
      expect((await convidar(dono, extras[i] ?? "", `e${i}@a.test`)).statusCode, `e${i}`).toBe(303);
    }
    const r = await convidar(dono, extras[10] ?? "", "e10@a.test");
    expect(r.statusCode).toBe(429);
    expect(r.body).toContain("Você já enviou muitos convites. Tente de novo mais tarde.");
    expect(a.s.enviador.para("e10@a.test")).toHaveLength(0);
    expect(await contasDeFuncionarios()).toHaveLength(10);
  });

  it("o dono de B não convida o profissional de A", async () => {
    const donoB = await entrarComo("dono@b.test");
    const r = await convidar(donoB, ju, "x@b.test");
    expect(r.statusCode).toBe(404);
    expect(await contasDeFuncionarios()).toEqual([]);
  });
});

describe("PA5: tirar e devolver o acesso", () => {
  async function profissionalComAcesso(email: string, id: string) {
    await contaDeProfissional(a.dono, { email, empresaId: empA, profissionalId: id });
    return entrarComo(email);
  }

  it("tirar derruba a sessão e recusa o login; devolver libera o login, mas a sessão antiga continua morta", async () => {
    const ana = await profissionalComAcesso("ju@a.test", ju);
    expect((await obter(ana, "/painel/minha-agenda")).statusCode).toBe(200);
    const dono = await comoDonoA();

    const tirar = await postarLogado(dono, `/painel/profissionais/${ju}/acesso/tirar`, {});
    expect(tirar.statusCode).toBe(303);
    expect(tirar.headers.location).toBe(`/painel/profissionais/${ju}?ok=acesso_tirado`);
    const pagina = await obter(dono, String(tirar.headers.location));
    expect(pagina.body).toContain("Acesso tirado.");
    expect(pagina.body).toContain("O acesso de ju@a.test está pausado.");
    expect(pagina.body).toContain(`/painel/profissionais/${ju}/acesso/devolver`);
    expect(pagina.body).not.toContain(`/painel/profissionais/${ju}/acesso/tirar`);

    // A sessão aberta morreu; o login é recusado com a mensagem de sempre.
    const morta = await obter(ana, "/painel/minha-agenda");
    expect(morta.statusCode).toBe(303);
    expect(morta.headers.location).toBe("/entrar");
    const recusado = await entrar(novoNavegador(a.s), "ju@a.test", SENHA_BOA);
    expect(recusado.statusCode).toBe(401);
    // Suspensa, ela também não consegue pedir um link novo.
    const esq = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(esq, "/esqueci-senha");
    await postarForm(esq, "/esqueci-senha", { email: "ju@a.test", _csrf: csrf });
    await aguardarEnvios(a.s);
    expect(a.s.enviador.para("ju@a.test")).toHaveLength(0);

    const devolver = await postarLogado(dono, `/painel/profissionais/${ju}/acesso/devolver`, {});
    expect(devolver.statusCode).toBe(303);
    expect(devolver.headers.location).toBe(`/painel/profissionais/${ju}?ok=acesso_devolvido`);
    const aposDevolver = await obter(dono, String(devolver.headers.location));
    expect(aposDevolver.body).toContain("Acesso devolvido.");
    expect(aposDevolver.body).toContain(`/painel/profissionais/${ju}/acesso/tirar`);
    // A sessão antiga continua morta; um login novo funciona.
    expect((await obter(ana, "/painel/minha-agenda")).statusCode).toBe(303);
    const novo = await entrarComo("ju@a.test");
    expect((await obter(novo, "/painel/minha-agenda")).statusCode).toBe(200);
  });

  it("tirar o acesso de um convite pendente invalida o link", async () => {
    const dono = await comoDonoA();
    await convidar(dono, ju, "ju@a.test");
    const { token } = linkDoEmail(a.s.enviador.para("ju@a.test")[0]?.texto ?? "");
    expect(
      (await postarLogado(dono, `/painel/profissionais/${ju}/acesso/tirar`, {})).statusCode,
    ).toBe(303);
    const s = novoNavegador(a.s);
    const csrf = await csrfDeFormulario(s, `/redefinir?t=${token}`);
    const r = await postarForm(s, "/redefinir", {
      t: token,
      senha: SENHA_BOA,
      confirmacao: SENHA_BOA,
      _csrf: csrf,
    });
    expect(r.statusCode).toBe(400);
    const [conta] = await contasDeFuncionarios();
    expect(conta?.senha_hash).toBeNull();
  });

  it("profissional sem conta, de outra empresa ou inexistente: 404; o dono de B não mexe no acesso de A", async () => {
    const dono = await comoDonoA();
    expect(
      (await postarLogado(dono, `/painel/profissionais/${ju}/acesso/tirar`, {})).statusCode,
    ).toBe(404);
    expect(
      (await postarLogado(dono, `/painel/profissionais/${zeDaB}/acesso/tirar`, {})).statusCode,
    ).toBe(404);
    expect(
      (await postarLogado(dono, "/painel/profissionais/nao-e-uuid/acesso/devolver", {})).statusCode,
    ).toBe(404);
    await profissionalComAcesso("ju@a.test", ju);
    const donoB = await entrarComo("dono@b.test");
    expect(
      (await postarLogado(donoB, `/painel/profissionais/${ju}/acesso/tirar`, {})).statusCode,
    ).toBe(404);
    const [conta] = await contasDeFuncionarios();
    expect(conta?.ativo).toBe(true);
  });
});

describe("PA6: CSRF e origem nas 3 rotas de escrita do dono", () => {
  it("sem _csrf ou com Origin de outro site: 403 e nada muda", async () => {
    await contaDeProfissional(a.dono, { email: "ju@a.test", empresaId: empA, profissionalId: ju });
    const dono = await comoDonoA();
    const antes = JSON.stringify(await contasDeFuncionarios());
    const escritas: ReadonlyArray<readonly [string, Record<string, string>]> = [
      [`/painel/profissionais/${beto}/convite`, { email: "beto@a.test" }],
      [`/painel/profissionais/${ju}/acesso/tirar`, {}],
      [`/painel/profissionais/${ju}/acesso/devolver`, {}],
    ];
    for (const [url, corpo] of escritas) {
      expect((await postarForm(dono, url, corpo)).statusCode, `sem token ${url}`).toBe(403);
      expect(
        (await postarLogado(dono, url, corpo, { origin: "https://atacante.test" })).statusCode,
        `origem ${url}`,
      ).toBe(403);
      expect(
        (await postarLogado(dono, url, corpo, { secFetchSite: "cross-site" })).statusCode,
        `cross-site ${url}`,
      ).toBe(403);
    }
    expect(JSON.stringify(await contasDeFuncionarios())).toBe(antes);
    expect(a.s.enviador.para("beto@a.test")).toHaveLength(0);
  });
});

describe("PA7: escape e auditoria", () => {
  it("o e-mail e o nome aparecem escapados e a página não tem script nem estilo embutido", async () => {
    const dono = await comoDonoA();
    const nomeFeio = '<b onclick="x">Beto</b>';
    const feio = await semearProfissional(ag, empA, { nome: nomeFeio, servicos: [servico] });
    await convidar(dono, feio, "feio@a.test");
    const r = await obter(dono, `/painel/profissionais/${feio}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(nomeFeio);
    expect(r.body).toContain("feio@a.test");
    expect(r.body).not.toMatch(/<script|javascript:|\sstyle=/i);
    // O parseEmail estrito recusa e-mail com HTML ou vários endereços: 400 e nada é criado.
    for (const ruim of ['"><script>x</script>@a.test', "a,b@c.test", "a;b@c.test", '"x"@c.test']) {
      const mau = await convidar(dono, ju, ruim);
      expect(mau.statusCode, ruim).toBe(400);
    }
    const depois = await obter(dono, `/painel/profissionais/${ju}`);
    expect(depois.body).not.toContain("<script>x");
    expect((await contasDeFuncionarios()).map((c) => c.email)).toEqual(["feio@a.test"]);
  });

  it("os eventos de acesso guardam ids e nunca o e-mail", async () => {
    const dono = await comoDonoA();
    await convidar(dono, ju, "ju@a.test");
    await postarLogado(dono, `/painel/profissionais/${ju}/acesso/tirar`, {});
    const { rows } = await a.dono.query<{ tipo: string; detalhe: unknown }>(
      "SELECT tipo, detalhe FROM plataforma.eventos_acesso WHERE tipo LIKE '%profissional%' ORDER BY id",
    );
    expect(rows.map((x) => x.tipo)).toEqual(["convite_profissional", "acesso_profissional_tirado"]);
    expect(JSON.stringify(rows)).not.toContain("ju@a.test");
    // As tabelas da empresa também não ganham linha de auditoria com o e-mail.
    const aud = await comoDono(a.dono, empA, async (c) => {
      const r = await c.query(
        "SELECT 1 FROM public.auditoria WHERE antes::text LIKE '%ju@a.test%' OR depois::text LIKE '%ju@a.test%'",
      );
      return r.rowCount;
    });
    expect(aud).toBe(0);
  });
});
