import { describe, expect, it } from "vitest";
import { ConfigInvalidaError, lerConfigPainel } from "../src/config.ts";

const BASE = { DATABASE_URL_APP: "postgres://zapat_app:segredo@localhost:5432/zapat" };
const PROD = {
  ...BASE,
  AMBIENTE: "producao",
  PAINEL_URL_BASE: "https://painel.exemplo.com.br",
  MODO_EMAIL: "smtp",
  SMTP_URL: "smtps://usuario:senhasmtp@smtp.exemplo.com.br:465",
  EMAIL_REMETENTE: "Axiordos <nao-responda@exemplo.com.br>",
};

describe("K1: configuração do painel", () => {
  it("desenvolvimento: padrões seguros para rodar local", () => {
    const c = lerConfigPainel(BASE);
    expect(c.ambiente).toBe("desenvolvimento");
    expect(c.modoEmail).toBe("console");
    expect(c.painelUrlBase).toBe("http://localhost:3000");
    expect(c.trustProxy).toBe(false);
    expect(c.cookieSessao).toEqual({ nome: "__Host-zapat_sessao", seguro: true });
  });

  it("teste usa e-mail falso por padrão", () => {
    expect(lerConfigPainel({ ...BASE, AMBIENTE: "teste" }).modoEmail).toBe("falso");
  });

  it("produção completa é aceita", () => {
    const c = lerConfigPainel(PROD);
    expect(c.ambiente).toBe("producao");
    expect(c.modoEmail).toBe("smtp");
    expect(c.painelUrlBase).toBe("https://painel.exemplo.com.br");
  });

  it("produção recusa MODO_EMAIL=console e falso", () => {
    expect(() => lerConfigPainel({ ...PROD, MODO_EMAIL: "console" })).toThrow(/console/);
    expect(() => lerConfigPainel({ ...PROD, MODO_EMAIL: "falso" })).toThrow(ConfigInvalidaError);
  });

  it("produção exige MODO_EMAIL explícito (nada de padrão console)", () => {
    const { MODO_EMAIL: _, ...semModo } = PROD;
    expect(() => lerConfigPainel(semModo)).toThrow(/MODO_EMAIL/);
  });

  it("produção exige PAINEL_URL_BASE https", () => {
    expect(() =>
      lerConfigPainel({ ...PROD, PAINEL_URL_BASE: "http://painel.exemplo.com.br" }),
    ).toThrow(/https/);
    const { PAINEL_URL_BASE: _, ...sem } = PROD;
    expect(() => lerConfigPainel(sem)).toThrow(/PAINEL_URL_BASE/);
  });

  it("produção não aceita afrouxar o cookie", () => {
    expect(() => lerConfigPainel({ ...PROD, COOKIE_SESSAO_SEGURO: "falso" })).toThrow(
      ConfigInvalidaError,
    );
    expect(() => lerConfigPainel({ ...PROD, COOKIE_SESSAO_NOME: "sessao" })).toThrow(
      ConfigInvalidaError,
    );
  });

  it("fora de produção o cookie pode ser afrouxado para http local, mas __Host- exige Secure", () => {
    const c = lerConfigPainel({
      ...BASE,
      COOKIE_SESSAO_NOME: "zapat_sessao",
      COOKIE_SESSAO_SEGURO: "falso",
    });
    expect(c.cookieSessao).toEqual({ nome: "zapat_sessao", seguro: false });
    expect(c.cookiePre.nome).toBe("zapat_pre");
    expect(() => lerConfigPainel({ ...BASE, COOKIE_SESSAO_SEGURO: "falso" })).toThrow(/__Host-/);
  });

  it("smtp exige SMTP_URL e remetente; erros não vazam a senha", () => {
    const { SMTP_URL: _, ...semUrl } = PROD;
    expect(() => lerConfigPainel(semUrl)).toThrow(/SMTP_URL/);
    const { EMAIL_REMETENTE: _r, ...semRem } = PROD;
    expect(() => lerConfigPainel(semRem)).toThrow(/EMAIL_REMETENTE/);
    try {
      lerConfigPainel({ ...PROD, SMTP_URL: "http://usuario:senhasmtp@host" });
      expect.unreachable();
    } catch (erro) {
      expect(String(erro)).not.toContain("senhasmtp");
    }
  });

  it("valida URL base, AMBIENTE, MODO_EMAIL, TRUST_PROXY e PORTA", () => {
    expect(() => lerConfigPainel({ ...BASE, AMBIENTE: "staging" })).toThrow(/AMBIENTE/);
    expect(() => lerConfigPainel({ ...BASE, MODO_EMAIL: "pombo" })).toThrow(/MODO_EMAIL/);
    expect(() => lerConfigPainel({ ...BASE, PAINEL_URL_BASE: "ftp://x" })).toThrow(
      /PAINEL_URL_BASE/,
    );
    expect(() => lerConfigPainel({ ...BASE, PAINEL_URL_BASE: "http://x.com/caminho" })).toThrow(
      /origem/,
    );
    expect(() => lerConfigPainel({ ...BASE, TRUST_PROXY: "talvez" })).toThrow(/TRUST_PROXY/);
    expect(() => lerConfigPainel({ ...BASE, PORTA: "abc" })).toThrow(/PORTA/);
    expect(lerConfigPainel({ ...BASE, TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(lerConfigPainel({ ...BASE, TRUST_PROXY: "verdadeiro" }).trustProxy).toBe(true);
  });

  it("S4: NODE_ENV=production exige AMBIENTE=producao explícito (o padrão desenvolvimento não sobe)", () => {
    // Esquecer AMBIENTE em servidor de produção cairia em e-mail console, http e cookie afrouxado.
    expect(() => lerConfigPainel({ ...BASE, NODE_ENV: "production" })).toThrow(/AMBIENTE/);
    expect(() =>
      lerConfigPainel({ ...BASE, NODE_ENV: "production", AMBIENTE: "desenvolvimento" }),
    ).toThrow(/AMBIENTE=producao/);
    expect(() => lerConfigPainel({ ...BASE, NODE_ENV: "production", AMBIENTE: "teste" })).toThrow(
      ConfigInvalidaError,
    );
    expect(() => lerConfigPainel({ ...BASE, NODE_ENV: "Production " })).toThrow(/AMBIENTE/);
    // Com AMBIENTE=producao e o resto de produção, segue normalmente.
    expect(lerConfigPainel({ ...PROD, NODE_ENV: "production" }).ambiente).toBe("producao");
    // Fora de produção nada muda.
    expect(lerConfigPainel({ ...BASE, NODE_ENV: "development" }).ambiente).toBe("desenvolvimento");
    expect(lerConfigPainel({ ...BASE, NODE_ENV: "test", AMBIENTE: "teste" }).ambiente).toBe(
      "teste",
    );
  });

  it("S1: em produção TRUST_PROXY=verdadeiro é recusado; só falso ou número de saltos", () => {
    for (const v of ["verdadeiro", "true", "sim", "VERDADEIRO"]) {
      expect(() => lerConfigPainel({ ...PROD, TRUST_PROXY: v }), v).toThrow(/TRUST_PROXY/);
    }
    expect(lerConfigPainel({ ...PROD, TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(lerConfigPainel({ ...PROD, TRUST_PROXY: "2" }).trustProxy).toBe(2);
    expect(lerConfigPainel({ ...PROD, TRUST_PROXY: "falso" }).trustProxy).toBe(false);
    expect(lerConfigPainel(PROD).trustProxy).toBe(false);
    expect(() => lerConfigPainel({ ...PROD, TRUST_PROXY: "0" })).toThrow(/TRUST_PROXY/);
    // Fora de produção segue permitido (desenvolvimento atrás de proxy local).
    expect(lerConfigPainel({ ...BASE, TRUST_PROXY: "verdadeiro" }).trustProxy).toBe(true);
  });

  it("a config do banco continua obrigatória", () => {
    expect(() => lerConfigPainel({})).toThrow(/DATABASE_URL_APP/);
  });
});
