import { describe, expect, it } from "vitest";
import { rotuloDaConta } from "../src/dominio/pagamento.ts";

/** Campo que o caso não cita fica nulo, como no briefing. */
function conta(
  campos: { nome?: string | null; apelido?: string | null; email?: string | null } = {},
) {
  return {
    nome: campos.nome ?? null,
    apelido: campos.apelido ?? null,
    email: campos.email ?? null,
  };
}

/** Letras = pontos de código, como `Array.from`. */
function letras(texto: string | null): number {
  return texto === null ? 0 : Array.from(texto).length;
}

describe("A15: rotuloDaConta", () => {
  it.each([
    ["só o nome", { nome: "Maria Souza" }, "Maria Souza"],
    ["só o apelido", { apelido: "MARIA22" }, "MARIA22"],
    ["só o e-mail, mascarado", { email: "maria@exemplo.com.br" }, "m***@exemplo.com.br"],
    ["nada", {}, null],
    ["nome vazio cai no apelido", { nome: "", apelido: "MARIA22" }, "MARIA22"],
    [
      "nome, apelido e e-mail: o nome ganha, com o e-mail entre parênteses",
      { nome: "Maria Souza", apelido: "MARIA22", email: "maria@exemplo.com.br" },
      "Maria Souza (m***@exemplo.com.br)",
    ],
    ["e-mail sem @", { nome: "Maria Souza", email: "mariaexemplo.com.br" }, "Maria Souza"],
    [
      "e-mail sem nome antes do @",
      { nome: "Maria Souza", email: "@exemplo.com.br" },
      "Maria Souza",
    ],
    ["e-mail sem domínio", { nome: "Maria Souza", email: "maria@" }, "Maria Souza"],
    ["e-mail com dois @", { nome: "Maria Souza", email: "a@b@c.com" }, "Maria Souza"],
    ["e-mail com espaço", { nome: "Maria Souza", email: "ma ria@exemplo.com.br" }, "Maria Souza"],
    ["nome de 300 letras é cortado em 60", { nome: "M".repeat(300) }, "M".repeat(60)],
    [
      "nome de 59 letras mais um sobrenome: corta antes do espaço, sem espaço no fim",
      { nome: `${"M".repeat(59)} Souza` },
      "M".repeat(59),
    ],
    ["nome de 61 emojis: 60 emojis, nenhum quebrado", { nome: "😀".repeat(61) }, "😀".repeat(60)],
    ["quebra de linha vira espaço", { nome: "Maria\nSouza" }, "Maria Souza"],
    ["tabulação e espaços sobrando somem", { nome: "  Maria \t  Souza " }, "Maria Souza"],
    [
      "caractere de direção e de largura zero somem",
      { nome: "Ma\u202eria\u200b Souza" },
      "Maria Souza",
    ],
    ["controle que não é espaço vira espaço", { nome: "Ma\u0007ria Souza" }, "Ma ria Souza"],
  ])("%s", (_descricao, campos, esperado) => {
    expect(rotuloDaConta(conta(campos))).toBe(esperado);
  });

  it("só espaço, controle ou invisível em todos os campos: null", () => {
    expect(rotuloDaConta(conta({ nome: "  \n ", apelido: " \u200b ", email: "" }))).toBeNull();
  });

  it("e-mail de 300 letras: x*** mais 55 letras do domínio, 60 no total", () => {
    const r = rotuloDaConta(conta({ email: `x@${"d".repeat(300)}` }));
    expect(r).toBe(`x***@${"d".repeat(55)}`);
    expect(letras(r)).toBe(60);
  });

  it("nome de 60 e e-mail que cabe: 120 letras, termina em d)", () => {
    const r = rotuloDaConta(conta({ nome: "M".repeat(60), email: `x@${"d".repeat(52)}` }));
    expect(letras(r)).toBe(120);
    expect(r?.endsWith("d)")).toBe(true);
  });

  it("nome de 60 e e-mail que não cabe inteiro: 120 letras, termina em d, sem )", () => {
    const r = rotuloDaConta(conta({ nome: "M".repeat(60), email: `x@${"d".repeat(53)}` }));
    expect(letras(r)).toBe(120);
    expect(r?.endsWith("d")).toBe(true);
    expect(r?.endsWith(")")).toBe(false);
  });

  it("nome e e-mail de 300 letras: 120 letras, termina em d", () => {
    const r = rotuloDaConta(conta({ nome: "M".repeat(300), email: `x@${"d".repeat(300)}` }));
    expect(letras(r)).toBe(120);
    expect(r?.endsWith("d")).toBe(true);
  });
});
