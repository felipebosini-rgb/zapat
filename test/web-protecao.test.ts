import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csrfDaSessao } from "../src/seguranca/csrf.ts";
import { gerarToken } from "../src/seguranca/token.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

let s: ServidorDeTeste;
let efeitos = 0;

beforeAll(async () => {
  s = await criarServidorDeTeste({
    registrarRotas: (app) => {
      // Rota só dos testes: conta quantas vezes a mudança de estado aconteceu.
      // Como as rotas de antes do login, aceita também o _csrf da pré-sessão.
      app.post("/teste/mudar", { config: { csrfPreSessao: true } }, async (_req, reply) => {
        efeitos++;
        return reply.send("feito");
      });
      // Como /admin/*: só vale o _csrf derivado da sessão.
      app.post("/teste/so-sessao", async (_req, reply) => {
        efeitos++;
        return reply.send("feito");
      });
      app.post("/teste/livre", { config: { semProtecaoCsrf: true } }, async (_req, reply) =>
        reply.send("livre"),
      );
    },
  });
});
afterAll(async () => {
  await s.fechar();
});

/** Abre o formulário (GET) e devolve o _csrf da pré-sessão deste "navegador". */
async function abrirFormulario(alvo: ServidorDeTeste, url = "/entrar"): Promise<string> {
  const r = await obter(alvo, url);
  expect(r.statusCode).toBe(200);
  return extrairCsrf(r.body);
}

describe("pré-sessão e formulários", () => {
  it("GET /entrar entrega cookie de pré-sessão HttpOnly/Secure/Lax e _csrf no formulário", async () => {
    const r = await obter(s, "/entrar");
    const cookie = r.cookies.find((c) => c.name === s.config.cookiePre.nome);
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.secure).toBe(true);
    expect(cookie?.sameSite).toBe("Lax");
    expect(cookie?.path).toBe("/");
    expect(cookie?.domain).toBeUndefined();
    expect(extrairCsrf(r.body)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.body).toContain('action="/entrar"');
    expect(r.body).toContain('class="ax-cab"');
  });

  it("o mesmo navegador reaproveita a pré-sessão (token estável)", async () => {
    const a = await abrirFormulario(s, "/esqueci-senha");
    const b = await abrirFormulario(s, "/entrar");
    expect(a).toBe(b);
  });

  it("senha digitada nunca volta no HTML e o campo é do tipo password", async () => {
    const r = await obter(s, "/entrar");
    expect(r.body).toMatch(/<input type="password" name="senha"/);
  });

  it("/redefinir sem token válido mostra erro, sem formulário; com token mostra o formulário", async () => {
    const ruim = await obter(s, "/redefinir?t=lixo");
    expect(ruim.statusCode).toBe(400);
    expect(ruim.body).not.toContain('action="/redefinir"');
    const bom = await obter(s, `/redefinir?t=${gerarToken()}`);
    expect(bom.statusCode).toBe(200);
    expect(bom.body).toContain('action="/redefinir"');
    expect(bom.body).toContain('autocomplete="new-password"');
  });
});

describe("X1 a X4: CSRF e origem em POST", () => {
  it("X1: POST sem _csrf dá 403 e nada muda", async () => {
    await abrirFormulario(s);
    const antes = efeitos;
    const r = await postarForm(s, "/teste/mudar", { x: "1" });
    expect(r.statusCode).toBe(403);
    expect(efeitos).toBe(antes);
  });

  it("POST com _csrf correto passa, e o POST com a mesma origem 'null' + same-origin também", async () => {
    const csrf = await abrirFormulario(s);
    const antes = efeitos;
    expect((await postarForm(s, "/teste/mudar", { _csrf: csrf })).statusCode).toBe(200);
    expect(
      (await postarForm(s, "/teste/mudar", { _csrf: csrf }, { origin: "null" })).statusCode,
    ).toBe(200);
    expect(efeitos).toBe(antes + 2);
  });

  it("X2: _csrf de outro navegador (outra pré-sessão) dá 403", async () => {
    const meu = await criarServidorDeTeste();
    const outro = await criarServidorDeTeste();
    try {
      await abrirFormulario(meu);
      const csrfDoOutro = await abrirFormulario(outro);
      const r = await postarForm(meu, "/entrar", {
        _csrf: csrfDoOutro,
        email: "a@b.com",
        senha: "x",
      });
      expect(r.statusCode).toBe(403);
    } finally {
      await meu.fechar();
      await outro.fechar();
    }
  });

  it("X2: _csrf de outra sessão dá 403, mesmo com cookie de sessão presente", async () => {
    const tokenA = gerarToken();
    const tokenB = gerarToken();
    s.cookies.definir(s.config.cookieSessao.nome, tokenA);
    const antes = efeitos;
    const r = await postarForm(s, "/teste/mudar", { _csrf: csrfDaSessao(tokenB) });
    expect(r.statusCode).toBe(403);
    expect((await postarForm(s, "/teste/mudar", { _csrf: csrfDaSessao(tokenA) })).statusCode).toBe(
      200,
    );
    expect(efeitos).toBe(antes + 1);
    s.cookies.definir(s.config.cookieSessao.nome, "");
  });

  it("S3: rota sem csrfPreSessao recusa o _csrf da pré-sessão e só aceita o da sessão", async () => {
    const csrfPre = await abrirFormulario(s);
    const antes = efeitos;
    expect((await postarForm(s, "/teste/so-sessao", { _csrf: csrfPre })).statusCode).toBe(403);
    // Com cookie de sessão presente, o da pré-sessão continua recusado nessa rota.
    const token = gerarToken();
    s.cookies.definir(s.config.cookieSessao.nome, token);
    expect((await postarForm(s, "/teste/so-sessao", { _csrf: csrfPre })).statusCode).toBe(403);
    expect(efeitos).toBe(antes);
    expect(
      (await postarForm(s, "/teste/so-sessao", { _csrf: csrfDaSessao(token) })).statusCode,
    ).toBe(200);
    expect(efeitos).toBe(antes + 1);
    s.cookies.definir(s.config.cookieSessao.nome, "");
  });

  it("X3: Origin de outro site dá 403, inclusive em /entrar e /esqueci-senha, mesmo com _csrf certo", async () => {
    const csrf = await abrirFormulario(s);
    for (const url of ["/entrar", "/esqueci-senha", "/redefinir", "/sair", "/teste/mudar"]) {
      const r = await postarForm(
        s,
        url,
        { _csrf: csrf },
        { origin: "https://malvado.example", secFetchSite: null },
      );
      expect(r.statusCode, url).toBe(403);
      const r2 = await postarForm(s, url, { _csrf: csrf }, { secFetchSite: "cross-site" });
      expect(r2.statusCode, url).toBe(403);
      const r3 = await postarForm(s, url, { _csrf: csrf }, { origin: null, secFetchSite: null });
      expect(r3.statusCode, url).toBe(403);
    }
  });

  it("recusa JSON e outros tipos de corpo (só formulário urlencoded)", async () => {
    const csrf = await abrirFormulario(s);
    const r = await s.app.inject({
      method: "POST",
      url: "/teste/mudar",
      headers: {
        "content-type": "application/json",
        cookie: s.cookies.cabecalho() ?? "",
        origin: s.config.painelUrlBase,
        "sec-fetch-site": "same-origin",
      },
      payload: JSON.stringify({ _csrf: csrf }),
    });
    expect(r.statusCode).toBe(415);
  });

  it("rota marcada semProtecaoCsrf (ex.: futuro webhook) não exige CSRF nem Origin", async () => {
    const r = await s.app.inject({ method: "POST", url: "/teste/livre", payload: "" });
    expect(r.statusCode).toBe(200);
  });

  it("X4: GET nunca muda estado nas rotas atuais", async () => {
    const antes = efeitos;
    for (const url of [
      "/",
      "/entrar",
      "/esqueci-senha",
      "/redefinir",
      "/teste/mudar",
      "/teste/so-sessao",
    ]) {
      await obter(s, url);
    }
    expect(efeitos).toBe(antes);
  });

  it("404 e erros usam a página do painel, sem vazar detalhes", async () => {
    const r = await obter(s, "/nao-existe");
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain("Página não encontrada");
    expect(r.body).not.toMatch(/at .*\.ts/);
  });
});

describe("R9.4 (parcial): logs sem senha, token, cookie, _csrf nem query", () => {
  it("nenhum segredo aparece nos logs de requisições", async () => {
    const t = await criarServidorDeTeste();
    try {
      const csrf = await abrirFormulario(t);
      const cookiePre = t.cookies.obter(t.config.cookiePre.nome) ?? "";
      const tokenLink = gerarToken();
      const senha = "S3nh4-Muito-Secreta-Do-Teste";
      const tokenSessao = gerarToken();
      t.cookies.definir(t.config.cookieSessao.nome, tokenSessao);

      await obter(t, `/redefinir?t=${tokenLink}&outro=valor-na-query`);
      await postarForm(t, "/entrar", { email: "dona@salao.com", senha, _csrf: csrf });
      await postarForm(t, "/entrar", { email: "dona@salao.com", senha, _csrf: "errado-no-csrf" });
      await postarForm(t, "/redefinir", { t: tokenLink, senha, confirmacao: senha, _csrf: csrf });
      await t.app.inject({
        method: "POST",
        url: `/entrar?t=${tokenLink}`,
        headers: { origin: "https://malvado.example" },
        payload: "",
      });

      const logs = t.logs.texto();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs).toContain("incoming request");
      for (const segredo of [
        senha,
        tokenLink,
        tokenSessao,
        cookiePre,
        csrf,
        "valor-na-query",
        "errado-no-csrf",
      ]) {
        expect(logs, segredo).not.toContain(segredo);
      }
      // O caminho continua registrado, só a query some.
      expect(logs).toContain('"url":"/redefinir"');
      expect(logs).not.toContain("?t=");
    } finally {
      await t.fechar();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// PX1 (fatia 1.3d): `semTokenCsrf` pula só o `_csrf` e mantém a checagem de origem
// ---------------------------------------------------------------------------------------------

describe("PX1. semTokenCsrf", () => {
  let sx: ServidorDeTeste;
  let chamadas = 0;

  beforeAll(async () => {
    sx = await criarServidorDeTeste({
      registrarRotas: (app) => {
        app.post("/teste/sem-token", { config: { semTokenCsrf: true } }, async (_req, reply) => {
          chamadas++;
          return reply.send("feito");
        });
        app.post("/teste/com-token", async (_req, reply) => {
          chamadas++;
          return reply.send("feito");
        });
      },
    });
  });
  afterAll(async () => {
    await sx.fechar();
  });

  it("com a flag, a mesma origem passa sem _csrf e sem cookie", async () => {
    const antes = chamadas;
    const r = await postarForm(sx, "/teste/sem-token", { campo: "x" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(chamadas).toBe(antes + 1);
  });

  it("com a flag, a checagem de origem continua: outra origem, same-site, cross-site e sem cabeçalhos dão 403", async () => {
    const antes = chamadas;
    for (const op of [
      { origin: "https://outro-site.example" },
      { secFetchSite: "same-site" },
      { secFetchSite: "cross-site" },
      { origin: null, secFetchSite: null },
      { origin: "null", secFetchSite: "cross-site" },
    ]) {
      const r = await postarForm(sx, "/teste/sem-token", { campo: "x" }, op);
      expect(r.statusCode, JSON.stringify(op)).toBe(403);
    }
    expect(chamadas).toBe(antes);
  });

  it("sem a flag, a rota continua exigindo o _csrf (mesma origem sem _csrf dá 403)", async () => {
    const antes = chamadas;
    const r = await postarForm(sx, "/teste/com-token", { campo: "x" });
    expect(r.statusCode).toBe(403);
    expect(chamadas).toBe(antes);
  });
});
