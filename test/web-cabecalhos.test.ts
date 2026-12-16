import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

let s: ServidorDeTeste;
beforeAll(async () => {
  s = await criarServidorDeTeste();
});
afterAll(async () => {
  await s.fechar();
});

describe("W1: cabeçalhos de segurança", () => {
  it.each(["/entrar", "/esqueci-senha", "/redefinir?t=x", "/nao-existe"])(
    "%s traz CSP rígida, no-referrer, nosniff e frame-ancestors none",
    async (url) => {
      const r = await obter(s, url);
      const csp = String(r.headers["content-security-policy"]);
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("script-src 'none'");
      expect(csp).not.toContain("unsafe-inline");
      expect(csp).not.toContain("unsafe-eval");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["cache-control"]).toBe("no-store");
    },
  );

  it("o CSS estático também leva os cabeçalhos", async () => {
    const r = await obter(s, "/estatico/moldura.css");
    expect(r.statusCode).toBe(200);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(r.headers["content-security-policy"])).toContain("frame-ancestors 'none'");
  });

  it("as páginas não têm script nem estilo embutido", async () => {
    const r = await obter(s, "/entrar");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toMatch(/<script/i);
    expect(r.body).not.toMatch(/<style/i);
    expect(r.body).not.toMatch(/\sstyle=/i);
    expect(r.body).not.toMatch(/\son[a-z]+=/i);
    expect(r.body).not.toContain("fonts.googleapis.com");
  });

  it("HSTS só em produção", async () => {
    const r = await obter(s, "/entrar");
    expect(r.headers["strict-transport-security"]).toBeUndefined();
    const prod = await criarServidorDeTeste({
      config: (await import("./ajudantes/web.ts")).configDeTeste({
        AMBIENTE: "producao",
        MODO_EMAIL: "smtp",
        SMTP_URL: "smtps://u:p@smtp.exemplo.com:465",
        EMAIL_REMETENTE: "Axiordos <x@exemplo.com>",
      }),
    });
    try {
      const rp = await obter(prod, "/entrar");
      expect(String(rp.headers["strict-transport-security"])).toContain("max-age=");
      expect(String(rp.headers["content-security-policy"])).toContain("upgrade-insecure-requests");
    } finally {
      await prod.fechar();
    }
  });
});

describe("W3: CSS servido", () => {
  const diretorio = join(import.meta.dirname, "..", "src", "web", "estatico");

  it("nenhum CSS servido contém o latão 82601c (exclusivo do SGPC)", async () => {
    for (const nome of ["tokens.css", "moldura.css", "painel.css"]) {
      const r = await obter(s, `/estatico/${nome}`);
      expect(r.statusCode, nome).toBe(200);
      expect(r.headers["content-type"], nome).toContain("text/css");
      expect(r.body.toLowerCase(), nome).not.toContain("82601c");
      expect(r.body.toLowerCase(), nome).not.toContain("--ax-latao");
    }
  });

  it("os arquivos em disco também não têm o latão, e as fontes são servidas localmente", async () => {
    for (const nome of readdirSync(diretorio).filter((n) => n.endsWith(".css"))) {
      expect(readFileSync(join(diretorio, nome), "utf8").toLowerCase()).not.toContain("82601c");
    }
    const tokens = (await obter(s, "/estatico/tokens.css")).body;
    expect(tokens).not.toMatch(/https?:\/\//);
    for (const fonte of tokens.matchAll(/url\(([^)]+)\)/g)) {
      const r = await obter(s, `/estatico/${fonte[1]}`);
      expect(r.statusCode, String(fonte[1])).toBe(200);
    }
  });

  it("serve o logo e não sai da pasta estática", async () => {
    expect((await obter(s, "/estatico/marca/axiordos-horizontal-claro.svg")).statusCode).toBe(200);
    for (const url of [
      "/estatico/..%2f..%2fconfig.ts",
      "/estatico/../../config.ts",
      "/estatico/%2e%2e/%2e%2e/config.ts",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(r.body).not.toContain("lerConfigPainel");
    }
    expect((await obter(s, "/estatico/")).statusCode).toBeGreaterThanOrEqual(400);
  });
});
