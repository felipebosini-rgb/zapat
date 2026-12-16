import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { csrfDaPreSessao, csrfDaSessao } from "../src/seguranca/csrf.ts";
import { gerarToken } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  linkDoEmail,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import { criarEmpresa } from "./ajudantes/banco.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let empresa: EmpresaId;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empresa = await criarEmpresa(a.dono, "Salão da Ju");
});

async function comoAdmin(): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, "adm@ax.test");
  return s;
}

/** Cria uma empresa pela tela do admin e devolve o id (a lista do admin só mostra empresas criadas por ele). */
async function empresaPeloAdmin(s: ServidorDeTeste, nome = "Mercadinho Sol"): Promise<string> {
  await postarLogado(s, "/admin/empresas", {
    nome_cadastro: `${nome} Ltda`,
    nome,
    fuso: "America/Sao_Paulo",
  });
  const lista = await obter(s, "/admin");
  const id = /name="empresa_id" value="([0-9a-f-]{36})"/.exec(lista.body)?.[1];
  if (!id) {
    throw new Error("empresa não apareceu na lista");
  }
  return id;
}

async function contagens() {
  const { rows } = await a.dono.query<{ empresas: string; contas: string; eventos: string }>(
    `SELECT (SELECT count(*) FROM plataforma.empresas) AS empresas,
            (SELECT count(*) FROM plataforma.contas) AS contas,
            (SELECT count(*) FROM plataforma.eventos_acesso) AS eventos`,
  );
  return rows[0];
}

describe("A2: dono e funcionário não entram em /admin", () => {
  it.each([
    ["dono", "dono" as const],
    ["funcionário", "funcionario" as const],
  ])("%s recebe 403 em toda rota /admin e nada muda", async (_nome, papel) => {
    await contaComSenha(a.dono, { email: "p@salao.test", empresaId: empresa, papel });
    const s = novoNavegador(a.s);
    await entrarComSucesso(s, "p@salao.test");
    const antes = await contagens();

    for (const url of ["/admin", "/admin?ok=empresa"]) {
      const g = await obter(s, url);
      expect(g.statusCode, url).toBe(403);
      expect(g.body, url).toContain("Acesso negado");
      expect(g.body, url).not.toContain("Criar empresa");
    }
    const posts: Array<[string, Record<string, string>]> = [
      [
        "/admin/empresas",
        { nome_cadastro: "Invasora", nome: "Invasora", fuso: "America/Sao_Paulo" },
      ],
      [
        "/admin/contas",
        { empresa_id: empresa, papel: "dono", nome: "Intruso", email: "intruso@x.test" },
      ],
      ["/admin/atuar", { empresa_id: empresa }],
      ["/admin/parar-atuar", {}],
    ];
    for (const [url, campos] of posts) {
      // postarLogado manda um _csrf válido da sessão: o 403 vem do papel, não do CSRF.
      const r = await postarLogado(s, url, campos);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).toContain("Acesso negado");
      expect(r.body, url).not.toContain("Formulário expirado");
    }
    expect(await contagens()).toEqual(antes);
    expect(a.s.enviador.enviados).toHaveLength(0);
  });

  it("admin passa; o 403 não mostra nada da administração", async () => {
    await contaComSenha(a.dono, { email: "p@salao.test", empresaId: empresa, papel: "dono" });
    const s = novoNavegador(a.s);
    await entrarComSucesso(s, "p@salao.test");
    const r = await obter(s, "/admin");
    expect(r.body).toContain("Acesso negado");
    expect(r.body).not.toContain("Criar empresa");
  });
});

describe("A4: o admin cria empresa e conta", () => {
  it("cria empresa, cria dono, o convite sai e os eventos ficam registrados", async () => {
    const s = await comoAdmin();

    const vazio = await obter(s, "/admin");
    expect(vazio.statusCode).toBe(200);
    expect(vazio.body).toContain("Nenhuma empresa criada ainda");

    const criada = await postarLogado(s, "/admin/empresas", {
      nome_cadastro: "Barbearia Estilo Ltda",
      nome: "Barbearia Estilo",
      fuso: "America/Manaus",
    });
    expect(criada.statusCode).toBe(303);
    expect(criada.headers.location).toBe("/admin?ok=empresa");

    const lista = await obter(s, "/admin?ok=empresa");
    expect(lista.body).toContain("Empresa criada.");
    expect(lista.body).toContain("Barbearia Estilo Ltda");
    const empresaId = /name="empresa_id" value="([0-9a-f-]{36})"/.exec(lista.body)?.[1] ?? "";
    expect(empresaId).toMatch(/^[0-9a-f-]{36}$/);

    // A empresa existe de verdade em public.empresas (com o fuso escolhido).
    await a.dono.query("BEGIN");
    await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresaId]);
    const { rows: emp } = await a.dono.query<{ nome: string; fuso_horario: string }>(
      "SELECT nome, fuso_horario FROM public.empresas",
    );
    await a.dono.query("ROLLBACK");
    expect(emp).toEqual([{ nome: "Barbearia Estilo", fuso_horario: "America/Manaus" }]);

    const conta = await postarLogado(s, "/admin/contas", {
      empresa_id: empresaId,
      papel: "dono",
      nome: "Beto Souza",
      email: "  Beto@Estilo.TEST ",
    });
    expect(conta.statusCode).toBe(303);
    expect(conta.headers.location).toBe("/admin?ok=conta");
    expect((await obter(s, "/admin?ok=conta")).body).toContain("O convite foi enviado");

    // Convite enviado, com link de PAINEL_URL_BASE.
    expect(a.s.enviador.enviados).toHaveLength(1);
    const convite = a.s.enviador.enviados[0];
    expect(convite?.para).toBe("beto@estilo.test");
    expect(convite?.assunto).toContain("Defina a sua senha");
    expect(
      linkDoEmail(convite?.texto ?? "").url.startsWith("https://painel.teste/redefinir?t="),
    ).toBe(true);

    const { rows: contas } = await a.dono.query<{
      email: string;
      papel: string;
      senha_hash: string | null;
      empresa_id: string;
    }>(
      "SELECT email, papel, senha_hash, empresa_id FROM plataforma.contas WHERE papel <> 'admin_axiordos'",
    );
    expect(contas).toEqual([
      { email: "beto@estilo.test", papel: "dono", senha_hash: null, empresa_id: empresaId },
    ]);

    const { rows: eventos } = await a.dono.query<{ tipo: string }>(
      "SELECT tipo FROM plataforma.eventos_acesso ORDER BY momento, id",
    );
    expect(eventos.map((e) => e.tipo)).toEqual([
      "login",
      "empresa_criada",
      "conta_criada",
      "redefinicao_pedida",
    ]);
  });

  it("cria funcionário também", async () => {
    const s = await comoAdmin();
    const r = await postarLogado(s, "/admin/contas", {
      empresa_id: empresa,
      papel: "funcionario",
      nome: "Cris",
      email: "cris@salao.test",
    });
    expect(r.statusCode).toBe(303);
    const { rows } = await a.dono.query<{ papel: string }>(
      "SELECT papel FROM plataforma.contas WHERE email = 'cris@salao.test'",
    );
    expect(rows[0]?.papel).toBe("funcionario");
  });

  it("e-mail repetido: mensagem em português (409), nada duplicado, sem 500", async () => {
    await contaComSenha(a.dono, { email: "ja@salao.test", empresaId: empresa, papel: "dono" });
    const s = await comoAdmin();
    const idEmpresa = await empresaPeloAdmin(s);
    const antes = await contagens();
    const r = await postarLogado(s, "/admin/contas", {
      empresa_id: idEmpresa,
      papel: "dono",
      nome: "Outra Pessoa",
      email: "JA@salao.test",
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Já existe uma conta com este e-mail.");
    expect(r.body).toContain('value="JA@salao.test"');
    expect(a.s.enviador.enviados).toHaveLength(0);
    expect((await contagens())?.contas).toBe(antes?.contas);
  });

  it("dados inválidos voltam com mensagem junto do campo (400)", async () => {
    const s = await comoAdmin();
    const e1 = await postarLogado(s, "/admin/empresas", {
      nome_cadastro: "   ",
      nome: "",
      fuso: "Marte/Olympus",
    });
    expect(e1.statusCode).toBe(400);
    expect(e1.body).toContain("Informe o nome de cadastro.");
    expect(e1.body).toContain("Informe o nome do negócio.");
    expect(e1.body).toContain("Escolha um fuso horário da lista.");

    await empresaPeloAdmin(s);
    const c1 = await postarLogado(s, "/admin/contas", {
      empresa_id: "nao-e-uuid",
      papel: "admin_axiordos",
      nome: "",
      email: "sem-arroba",
    });
    expect(c1.statusCode).toBe(400);
    expect(c1.body).toContain("Informe o nome da pessoa.");
    expect(c1.body).toContain("Este e-mail não parece certo.");
    expect(c1.body).toContain("Escolha o papel da pessoa.");
    expect(a.s.enviador.enviados).toHaveLength(0);
    // Nunca dá para criar outro admin por aqui.
    const { rows } = await a.dono.query(
      "SELECT 1 FROM plataforma.contas WHERE papel = 'admin_axiordos'",
    );
    expect(rows).toHaveLength(1);
  });

  it("empresa inexistente: mensagem em português, nada criado", async () => {
    const s = await comoAdmin();
    const antes = await contagens();
    const r = await postarLogado(s, "/admin/contas", {
      empresa_id: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90",
      papel: "dono",
      nome: "Fulano",
      email: "fulano@x.test",
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Esta empresa não foi encontrada");
    expect((await contagens())?.contas).toBe(antes?.contas);
    const r2 = await postarLogado(s, "/admin/atuar", {
      empresa_id: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90",
    });
    expect(r2.statusCode).toBe(400);
    expect(r2.body).toContain("Esta empresa não foi encontrada");
  });

  it("nomes com HTML aparecem escapados na lista", async () => {
    const s = await comoAdmin();
    await postarLogado(s, "/admin/empresas", {
      nome_cadastro: '<img src=x onerror="alert(1)">',
      nome: "Teste",
      fuso: "America/Sao_Paulo",
    });
    const r = await obter(s, "/admin");
    expect(r.body).not.toContain("<img src=x");
    expect(r.body).toContain("&lt;img src=x");
  });
});

describe("atuar em empresa", () => {
  it("o admin passa a ver o painel da empresa e depois para de atuar", async () => {
    const s = await comoAdmin();
    await postarLogado(s, "/admin/empresas", {
      nome_cadastro: "Oficina Beto Ltda",
      nome: "Oficina do Beto",
      fuso: "America/Sao_Paulo",
    });
    const lista = await obter(s, "/admin");
    const id = /name="empresa_id" value="([0-9a-f-]{36})"/.exec(lista.body)?.[1] ?? "";

    // Sem atuar, /painel leva o admin de volta para /admin.
    expect((await obter(s, "/painel")).headers.location).toBe("/admin");

    const r = await postarLogado(s, "/admin/atuar", { empresa_id: id });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/admin?ok=atuando");
    const emAtuacao = await obter(s, "/admin?ok=atuando");
    expect(emAtuacao.body).toContain("Você está atuando em");
    expect(emAtuacao.body).toContain("Oficina Beto Ltda");

    const painel = await obter(s, "/painel");
    expect(painel.statusCode).toBe(200);
    expect(painel.body).toContain("Oficina do Beto");
    expect(painel.body).toContain("Parar de atuar");

    const parou = await postarLogado(s, "/admin/parar-atuar", {});
    expect(parou.statusCode).toBe(303);
    expect((await obter(s, "/painel")).headers.location).toBe("/admin");
    expect((await obter(s, "/admin?ok=parou")).body).toContain("deixou de atuar");

    const { rows } = await a.dono.query<{ tipo: string }>(
      "SELECT tipo FROM plataforma.eventos_acesso WHERE tipo LIKE 'atuacao%' ORDER BY momento, id",
    );
    expect(rows).toHaveLength(2);
  });

  it("mensagem de sucesso só aceita chaves conhecidas (texto na URL não aparece)", async () => {
    const s = await comoAdmin();
    const r = await obter(s, "/admin?ok=%3Cb%3Ehackeado%3C/b%3E");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("hackeado");
  });
});

/** Estado completo do schema plataforma (todas as colunas) e do e-mail enviado, para comparar antes/depois. */
async function fotografia(): Promise<string> {
  const partes: string[] = [];
  for (const tabela of [
    "contas",
    "empresas",
    "sessoes",
    "tokens_redefinicao",
    "tentativas_login",
    "eventos_acesso",
  ]) {
    const { rows } = await a.dono.query<{ j: string }>(
      `SELECT to_jsonb(t)::text AS j FROM plataforma.${tabela} t ORDER BY 1`,
    );
    partes.push(`${tabela}: ${rows.map((r) => r.j).join("|")}`);
  }
  partes.push(`emails: ${a.s.enviador.enviados.length}`);
  return partes.join("\n");
}

describe("X4: GET nunca muda estado, com sessão (admin e dono) e no banco inteiro", () => {
  it("GET /painel, /admin, /admin?ok=..., /entrar, /esqueci-senha e /redefinir não alteram nada", async () => {
    const s = await comoAdmin();
    const idEmpresa = await empresaPeloAdmin(s);
    await postarLogado(s, "/admin/atuar", { empresa_id: idEmpresa });
    await postarLogado(s, "/admin/contas", {
      empresa_id: idEmpresa,
      papel: "dono",
      nome: "Dona",
      email: "dona@mercadinho.test",
    });
    const link = linkDoEmail(a.s.enviador.ultimo()?.texto ?? "");
    await contaComSenha(a.dono, { email: "p@salao.test", empresaId: empresa, papel: "dono" });
    const dono = novoNavegador(a.s);
    await entrarComSucesso(dono, "p@salao.test");

    const antes = await fotografia();
    const comAdmin = [
      "/painel",
      "/admin",
      "/admin?ok=empresa",
      "/admin?ok=conta",
      "/admin?ok=atuando",
      "/admin?ok=parou",
      "/admin?ok=qualquer-coisa",
      `/admin?empresa_id=${idEmpresa}`,
      "/entrar",
      "/esqueci-senha",
      `/redefinir?t=${link.token}`,
      "/",
    ];
    for (const url of comAdmin) {
      await obter(s, url);
    }
    for (const url of [
      "/painel",
      `/painel?empresa_id=${idEmpresa}`,
      "/admin",
      "/admin?ok=empresa",
    ]) {
      await obter(dono, url);
    }
    expect(await fotografia()).toBe(antes);
  });
});

describe("S3: o token CSRF da pré-sessão só vale em /entrar, /esqueci-senha, /redefinir e /sair", () => {
  it("em /admin/* o _csrf derivado do cookie de pré-sessão é recusado (403) e nada muda", async () => {
    const s = await comoAdmin();
    const antes = await fotografia();
    // Cookie de pré-sessão presente (plantado ou antigo) ao lado da sessão do admin.
    const pre = gerarToken();
    s.cookies.definir(s.config.cookiePre.nome, pre);
    const csrfPre = csrfDaPreSessao(pre);
    const posts: Array<[string, Record<string, string>]> = [
      ["/admin/empresas", { nome_cadastro: "Via Pré", nome: "Via Pré", fuso: "America/Sao_Paulo" }],
      [
        "/admin/contas",
        { empresa_id: empresa, papel: "dono", nome: "Intruso", email: "intruso@x.test" },
      ],
      ["/admin/atuar", { empresa_id: empresa }],
      ["/admin/parar-atuar", {}],
    ];
    for (const [url, campos] of posts) {
      const r = await postarForm(s, url, { ...campos, _csrf: csrfPre });
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).toContain("Formulário expirado");
    }
    expect(await fotografia()).toBe(antes);
    expect(a.s.enviador.enviados).toHaveLength(0);

    // O token derivado da SESSÃO, nas mesmas rotas, continua funcionando.
    const ok = await postarForm(s, "/admin/empresas", {
      nome_cadastro: "Via Sessão",
      nome: "Via Sessão",
      fuso: "America/Sao_Paulo",
      _csrf: csrfDaSessao(s.cookies.obter(s.config.cookieSessao.nome) ?? ""),
    });
    expect(ok.statusCode).toBe(303);
  });

  it("em /sair o token da pré-sessão ainda vale (formulário aberto antes de a sessão cair)", async () => {
    const s = await comoAdmin();
    const pre = gerarToken();
    s.cookies.definir(s.config.cookiePre.nome, pre);
    const r = await postarForm(s, "/sair", { _csrf: csrfDaPreSessao(pre) });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });
});
