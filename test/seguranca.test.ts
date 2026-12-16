import { describe, expect, it } from "vitest";
import {
  csrfDaPreSessao,
  csrfDaSessao,
  csrfPreSessaoValido,
  csrfSessaoValido,
  iguaisEmTempoConstante,
} from "../src/seguranca/csrf.ts";
import { origemDe, origemPermitida } from "../src/seguranca/origem.ts";
import { gerarToken, hashToken, pareceToken, sha256 } from "../src/seguranca/token.ts";

describe("token", () => {
  it("gera 32 bytes em base64url (43 caracteres), únicos", () => {
    const a = gerarToken();
    const b = gerarToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
    expect(pareceToken(a)).toBe(true);
  });

  it("pareceToken recusa lixo", () => {
    for (const ruim of [
      "",
      "curto",
      `${"a".repeat(42)}=`,
      "a".repeat(44),
      `${"a".repeat(42)}!`,
      42,
      null,
      undefined,
    ]) {
      expect(pareceToken(ruim)).toBe(false);
    }
  });

  it("hashToken é SHA-256 em Buffer de 32 bytes, determinístico, diferente do token", () => {
    const t = gerarToken();
    const h = hashToken(t);
    expect(Buffer.isBuffer(h)).toBe(true);
    expect(h).toHaveLength(32);
    expect(h.equals(hashToken(t))).toBe(true);
    expect(h.equals(sha256(t))).toBe(true);
    expect(h.toString("base64url")).not.toBe(t);
    expect(h.equals(hashToken(gerarToken()))).toBe(false);
  });

  it("sha256 de vetor conhecido", () => {
    expect(sha256("abc").toString("hex")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("csrf", () => {
  it("o token da sessão confere com a própria sessão", () => {
    const sessao = gerarToken();
    expect(csrfSessaoValido(sessao, csrfDaSessao(sessao))).toBe(true);
  });

  it("X2 (unitário): token de outra sessão falha", () => {
    const a = gerarToken();
    const b = gerarToken();
    expect(csrfSessaoValido(a, csrfDaSessao(b))).toBe(false);
  });

  it("ausente, vazio, não-texto e adulterado falham", () => {
    const s = gerarToken();
    const bom = csrfDaSessao(s);
    for (const ruim of [
      undefined,
      null,
      "",
      123,
      ["x"],
      `${bom}x`,
      bom.slice(1),
      bom.toUpperCase(),
    ]) {
      expect(csrfSessaoValido(s, ruim)).toBe(false);
    }
  });

  it("não é o hash que o banco guarda nem o próprio token", () => {
    const s = gerarToken();
    expect(csrfDaSessao(s)).not.toBe(s);
    expect(csrfDaSessao(s)).not.toBe(hashToken(s).toString("base64url"));
  });

  it("sessão e pré-sessão usam rótulos diferentes (um não vale no outro)", () => {
    const t = gerarToken();
    expect(csrfDaSessao(t)).not.toBe(csrfDaPreSessao(t));
    expect(csrfPreSessaoValido(t, csrfDaSessao(t))).toBe(false);
    expect(csrfSessaoValido(t, csrfDaPreSessao(t))).toBe(false);
    expect(csrfPreSessaoValido(t, csrfDaPreSessao(t))).toBe(true);
  });

  it("comparação em tempo constante aceita só iguais", () => {
    expect(iguaisEmTempoConstante("abc", "abc")).toBe(true);
    expect(iguaisEmTempoConstante("abc", "abd")).toBe(false);
    expect(iguaisEmTempoConstante("abc", "abcd")).toBe(false);
  });
});

describe("origem", () => {
  const base = "https://painel.exemplo.com.br";
  const ok = (origin?: string, secFetchSite?: string) =>
    origemPermitida({ origin, secFetchSite }, base);

  it("origemDe devolve só a origem", () => {
    expect(origemDe("https://painel.exemplo.com.br/")).toBe(base);
  });

  it("aceita same-origin e Origin igual à base", () => {
    expect(ok(base, "same-origin")).toBe(true);
    expect(ok(base, undefined)).toBe(true);
    expect(ok(undefined, "same-origin")).toBe(true);
  });

  it("aceita Origin: null só com Sec-Fetch-Site same-origin (efeito do Referrer-Policy no-referrer)", () => {
    expect(ok("null", "same-origin")).toBe(true);
    expect(ok("null", undefined)).toBe(false);
    expect(ok("null", "cross-site")).toBe(false);
  });

  it("recusa outro site, same-site, none e cabeçalhos ausentes", () => {
    expect(ok("https://malvado.example", undefined)).toBe(false);
    expect(ok("https://malvado.example", "cross-site")).toBe(false);
    expect(ok(base, "cross-site")).toBe(false);
    expect(ok(base, "same-site")).toBe(false);
    expect(ok(base, "none")).toBe(false);
    expect(ok(undefined, undefined)).toBe(false);
    expect(ok("https://painel.exemplo.com.br.malvado.example", undefined)).toBe(false);
    expect(ok("http://painel.exemplo.com.br", undefined)).toBe(false);
    expect(ok("https://malvado.example", "same-origin")).toBe(false);
  });
});
