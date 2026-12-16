import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { csrfDaPreSessao, csrfDaSessao } from "../src/seguranca/csrf.ts";
import {
  type Ambiente,
  abrirAmbiente,
  aguardarEnvios,
  csrfDeFormulario,
  entrar,
  fecharAmbiente,
  limparBanco,
  linkDoEmail,
  novoNavegador,
  postarLogado,
  rodarCriarAdmin,
  varrerBancoTodo,
} from "./ajudantes/acesso.ts";
import { extrairCsrf, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

const SENHA_ADMIN = "Girassol-Roxo-Lago-93";
const SENHA_BETO = "Lanterna-Verde-Rio-58";
const SENHA_CRIS = "Pinheiro-Claro-Mar-27";
const SENHA_ERRADA = "Errada-Muito-Secreta-04";

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
  await limparBanco(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});

/** Tudo que NÃO pode aparecer no banco nem nos logs, juntado durante o fluxo. */
const segredos = new Set<string>();
const empresasVistas: EmpresaId[] = [];

function anotarSegredos(s: ServidorDeTeste): void {
  const sessao = s.cookies.obter(s.config.cookieSessao.nome);
  const pre = s.cookies.obter(s.config.cookiePre.nome);
  if (sessao) {
    segredos.add(sessao);
    segredos.add(csrfDaSessao(sessao));
  }
  if (pre) {
    segredos.add(pre);
    segredos.add(csrfDaPreSessao(pre));
  }
}

async function definirSenhaPeloLink(s: ServidorDeTeste, email: string, senha: string) {
  const mensagem = a.s.enviador.para(email).at(-1);
  expect(mensagem, `e-mail de convite para ${email}`).toBeDefined();
  const { url, token } = linkDoEmail(mensagem?.texto ?? "");
  segredos.add(token);
  // Abrir o link só mostra o formulário.
  const form = await obter(s, new URL(url).pathname + new URL(url).search);
  expect(form.statusCode).toBe(200);
  anotarSegredos(s);
  const r = await postarForm(s, "/redefinir", {
    t: token,
    senha,
    confirmacao: senha,
    _csrf: extrairCsrf(form.body),
  });
  expect(r.statusCode).toBe(200);
  expect(r.body).toContain("A sua senha foi salva");
  segredos.add(senha);
}

describe("pronto quando (1.2a): do admin criado pelo comando até o funcionário barrado", () => {
  it("admin entra, cria empresa e dono, dono define senha, entra e sai; funcionário entra e leva 403 em /admin", async () => {
    // 1. O admin nasce pelo comando.
    const comando = await rodarCriarAdmin([
      "admin@axiordos.test",
      "Ana Admin",
      SENHA_ADMIN,
      SENHA_ADMIN,
    ]);
    expect(comando.codigo).toBe(0);
    segredos.add(SENHA_ADMIN);

    // 2. Admin entra.
    const admin = novoNavegador(a.s);
    const tela = await obter(admin, "/entrar");
    expect(tela.statusCode).toBe(200);
    anotarSegredos(admin);
    const errada = await entrar(novoNavegador(a.s), "admin@axiordos.test", SENHA_ERRADA);
    expect(errada.statusCode).toBe(401);
    segredos.add(SENHA_ERRADA);
    const entrou = await entrar(admin, "admin@axiordos.test", SENHA_ADMIN);
    expect(entrou.statusCode).toBe(303);
    expect(entrou.headers.location).toBe("/admin");
    anotarSegredos(admin);
    expect((await obter(admin, "/admin")).statusCode).toBe(200);

    // 3. Cria a empresa e o dono; o convite sai por e-mail.
    expect(
      (
        await postarLogado(admin, "/admin/empresas", {
          nome_cadastro: "Barbearia Estilo Ltda",
          nome: "Barbearia Estilo",
          fuso: "America/Sao_Paulo",
        })
      ).statusCode,
    ).toBe(303);
    const lista = await obter(admin, "/admin");
    const empresaId = /name="empresa_id" value="([0-9a-f-]{36})"/.exec(
      lista.body,
    )?.[1] as EmpresaId;
    expect(empresaId).toBeDefined();
    empresasVistas.push(empresaId);
    expect(
      (
        await postarLogado(admin, "/admin/contas", {
          empresa_id: empresaId,
          papel: "dono",
          nome: "Beto Souza",
          email: "beto@estilo.test",
        })
      ).statusCode,
    ).toBe(303);
    expect(a.s.enviador.para("beto@estilo.test")).toHaveLength(1);

    // 4. O dono recebe o link, define a senha, entra e sai.
    const beto = novoNavegador(a.s);
    await definirSenhaPeloLink(beto, "beto@estilo.test", SENHA_BETO);
    const entrouBeto = await entrar(beto, "beto@estilo.test", SENHA_BETO);
    expect(entrouBeto.statusCode).toBe(303);
    expect(entrouBeto.headers.location).toBe("/painel");
    anotarSegredos(beto);
    const painel = await obter(beto, "/painel");
    expect(painel.statusCode).toBe(200);
    expect(painel.body).toContain("Barbearia Estilo");
    expect((await obter(beto, "/admin")).statusCode).toBe(403);
    const sair = await postarForm(beto, "/sair", { _csrf: extrairCsrf(painel.body) });
    expect(sair.statusCode).toBe(303);
    expect(sair.headers.location).toBe("/entrar");
    expect((await obter(beto, "/painel")).headers.location).toBe("/entrar");

    // 5. O link usado não funciona de novo.
    const { url } = linkDoEmail(a.s.enviador.para("beto@estilo.test")[0]?.texto ?? "");
    const reuso = await postarForm(beto, "/redefinir", {
      t: new URL(url).searchParams.get("t") ?? "",
      senha: "Outra-Senha-Boa-19",
      confirmacao: "Outra-Senha-Boa-19",
      _csrf: await csrfDeFormulario(beto),
    });
    expect(reuso.statusCode).toBe(400);

    // 6. Funcionário: convite, senha, entrada, agenda em breve e 403 em /admin.
    expect(
      (
        await postarLogado(admin, "/admin/contas", {
          empresa_id: empresaId,
          papel: "funcionario",
          nome: "Cris Lima",
          email: "cris@estilo.test",
        })
      ).statusCode,
    ).toBe(303);
    const cris = novoNavegador(a.s);
    await definirSenhaPeloLink(cris, "cris@estilo.test", SENHA_CRIS);
    const entrouCris = await entrar(cris, "cris@estilo.test", SENHA_CRIS);
    expect(entrouCris.statusCode).toBe(303);
    expect(entrouCris.headers.location).toBe("/painel");
    anotarSegredos(cris);
    const agenda = await obter(cris, "/painel");
    expect(agenda.statusCode).toBe(200);
    expect(agenda.body).toContain("Sua agenda (em breve)");
    expect((await obter(cris, "/admin")).statusCode).toBe(403);
    expect(
      (
        await postarLogado(cris, "/admin/empresas", {
          nome_cadastro: "X",
          nome: "X",
          fuso: "America/Sao_Paulo",
        })
      ).statusCode,
    ).toBe(403);

    // 7. Mais um pedido de link (esqueci a senha), para os testes de segredo.
    const esq = novoNavegador(a.s);
    const csrfEsq = await csrfDeFormulario(esq, "/esqueci-senha");
    anotarSegredos(esq);
    await postarForm(esq, "/esqueci-senha", { email: "beto@estilo.test", _csrf: csrfEsq });
    await aguardarEnvios(a.s);
    segredos.add(linkDoEmail(a.s.enviador.para("beto@estilo.test").at(-1)?.texto ?? "").token);

    // 8. Admin sai.
    expect((await postarLogado(admin, "/sair", {})).statusCode).toBe(303);
    anotarSegredos(admin);
  });
});

describe("R9.3: nem senha nem token ficam no banco", () => {
  it("varredura de todas as colunas text, varchar, jsonb e bytea, com o contexto de cada empresa", async () => {
    expect(segredos.size).toBeGreaterThanOrEqual(12);
    expect(empresasVistas).toHaveLength(1);
    // Garante que a varredura enxerga o que existe (não varre uma casca vazia).
    const { rows } = await a.dono.query<{ n: string }>(
      "SELECT (SELECT count(*) FROM plataforma.contas) + (SELECT count(*) FROM plataforma.sessoes) + (SELECT count(*) FROM plataforma.tokens_redefinicao) AS n",
    );
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(8);
    expect(await varrerBancoTodo(a.dono, "beto@estilo.test", empresasVistas)).toContain(
      "plataforma.contas.email",
    );
    // E enxerga as tabelas com RLS quando o contexto da empresa está definido.
    expect(await varrerBancoTodo(a.dono, "Barbearia Estilo", empresasVistas)).toContain(
      `public.empresas.nome@${empresasVistas[0]}`,
    );

    for (const segredo of segredos) {
      expect(await varrerBancoTodo(a.dono, segredo, empresasVistas), segredo).toEqual([]);
    }
  });

  it("as senhas só existem como hash Argon2id", async () => {
    const { rows } = await a.dono.query<{ senha_hash: string }>(
      "SELECT senha_hash FROM plataforma.contas ORDER BY email",
    );
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.senha_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    }
  });
});

describe("R9.4: os logs do fluxo completo não têm segredo", () => {
  it("sem senha, token, cookie, _csrf nem query string", async () => {
    const logs = a.s.logs.texto();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).toContain("incoming request");
    expect(logs).toContain("request completed");
    for (const segredo of segredos) {
      expect(logs.includes(segredo), `log contém ${segredo.slice(0, 6)}...`).toBe(false);
    }
    expect(logs).not.toContain("?t=");
    expect(logs).not.toMatch(/set-cookie/i);
    expect(logs).not.toContain("__Host-zapat_sessao=");
    expect(logs).not.toContain("_csrf");
    // O caminho do link fica; a query some.
    expect(logs).toContain('"url":"/redefinir"');
  });
});
