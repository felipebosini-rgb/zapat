import { describe, expect, it } from "vitest";
import { EmpresaIdInvalidoError, ehEmpresaId, parseEmpresaId } from "../src/dominio/empresa-id.ts";

describe("EmpresaId", () => {
  const v7 = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90";
  const v4 = "3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b";

  it("aceita UUID v7 e v4 e normaliza para minúsculas", () => {
    expect(parseEmpresaId(v7)).toBe(v7);
    expect(parseEmpresaId(v4.toUpperCase())).toBe(v4);
  });

  it.each([
    ["vazio", ""],
    ["texto", "empresa-a"],
    ["sem hifens", "0198f3a27c3e7a419b5d2f6e8c1a4d90"],
    ["nil", "00000000-0000-0000-0000-000000000000"],
    ["com sufixo", `${v7}x`],
    ["injeção", `${v7}'; DROP TABLE empresas;--`],
    ["número", 42],
    ["nulo", null],
  ])("rejeita %s", (_nome, valor) => {
    expect(() => parseEmpresaId(valor)).toThrow(EmpresaIdInvalidoError);
  });

  it("ehEmpresaId só aceita UUID já normalizado", () => {
    expect(ehEmpresaId(v7)).toBe(true);
    expect(ehEmpresaId(v7.toUpperCase())).toBe(false);
    expect(ehEmpresaId("x")).toBe(false);
  });
});
