import { describe, expect, it } from "vitest";
import { ContaIdInvalidoError, ehContaId, parseContaId } from "../src/dominio/conta-id.ts";
import { normalizarEmail, parseEmail } from "../src/dominio/email.ts";
import { ehPapel, PapelInvalidoError, papelTemEmpresa, parsePapel } from "../src/dominio/papel.ts";

describe("e-mail", () => {
  it("L9: normaliza espaços, maiúsculas e largura total", () => {
    expect(parseEmail("  Dona@Salao.COM ")).toBe("dona@salao.com");
    expect(normalizarEmail("ＤＯＮＡ@salao.com")).toBe("dona@salao.com");
  });

  it("recusa formatos impossíveis e textos longos demais", () => {
    for (const ruim of ["", "sem-arroba", "a@b", "a b@c.com", "a@@c.com", "@c.com", 42, null]) {
      expect(parseEmail(ruim)).toBeNull();
    }
    expect(parseEmail(`${"a".repeat(250)}@x.com`)).toBeNull();
  });

  it("recusa endereços que o envio leria como mais de um destinatário ou com HTML", () => {
    for (const ruim of [
      "a,b@c.com",
      "a;b@c.com",
      '"x"@c.com',
      "<a>@c.com",
      "a@c.com,d@e.com",
      "a@c;d.com",
    ]) {
      expect(parseEmail(ruim)).toBeNull();
    }
    expect(parseEmail("joao.silva+agenda@barbearia-do-ze.com.br")).toBe(
      "joao.silva+agenda@barbearia-do-ze.com.br",
    );
  });
});

describe("papel e conta-id", () => {
  it("papéis válidos e o vínculo com empresa", () => {
    expect(ehPapel("dono")).toBe(true);
    expect(ehPapel("root")).toBe(false);
    expect(parsePapel("funcionario")).toBe("funcionario");
    expect(() => parsePapel("root")).toThrow(PapelInvalidoError);
    expect(papelTemEmpresa("admin_axiordos")).toBe(false);
    expect(papelTemEmpresa("dono")).toBe(true);
  });

  it("ContaId só aceita UUID", () => {
    const v7 = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d91";
    expect(parseContaId(v7.toUpperCase())).toBe(v7);
    expect(ehContaId(v7)).toBe(true);
    expect(() => parseContaId("x")).toThrow(ContaIdInvalidoError);
  });
});
