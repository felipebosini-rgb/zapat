import { describe, expect, it } from "vitest";
import { normalizarTelefone } from "../src/dominio/telefone.ts";

/** K13: tabela de telefones (docs do plano, seção 8). Entrada, E.164 esperado (ou null). */
const CASOS: ReadonlyArray<readonly [string, string | null]> = [
  // Celular brasileiro, em todos os formatos de digitação.
  ["11999998888", "+5511999998888"],
  ["(11) 99999-8888", "+5511999998888"],
  ["(11)99999-8888", "+5511999998888"],
  ["11 99999 8888", "+5511999998888"],
  ["11.99999.8888", "+5511999998888"],
  ["  (11) 99999-8888  ", "+5511999998888"],
  ["+55 11 99999-8888", "+5511999998888"],
  ["+5511999998888", "+5511999998888"],
  ["+55 (11) 99999-8888", "+5511999998888"],
  ["5511999998888", "+5511999998888"],
  ["55 11 99999-8888", "+5511999998888"],
  // Fixo (8 dígitos começando com 2 a 5).
  ["1133334444", "+551133334444"],
  ["(11) 3333-4444", "+551133334444"],
  ["551133334444", "+551133334444"],
  ["+55 11 3333-4444", "+551133334444"],
  ["(21) 2222-3333", "+552122223333"],
  ["(31) 5555-6666", "+553155556666"],
  // Celular antigo (8 dígitos começando com 6 a 9): entra o 9.
  ["(11) 8888-7777", "+5511988887777"],
  ["1187654321", "+5511987654321"],
  ["551187654321", "+5511987654321"],
  ["+55 11 6666-7777", "+5511966667777"],
  // DDD 55 (Rio Grande do Sul) não se confunde com o país: o tamanho decide.
  ["55999998888", "+5555999998888"],
  ["5555999998888", "+5555999998888"],
  // Mesmos números, DDD de outras regiões.
  ["(99) 99999-8888", "+5599999998888"],
  ["(19) 3333-4444", "+551933334444"],
  // País estrangeiro com + é aceito como está (só se confere o tamanho).
  ["+1 415 555 2671", "+14155552671"],
  ["+351 912 345 678", "+351912345678"],
  ["+44 20 7946 0958", "+442079460958"],
  ["+1234567", null], // 7 dígitos
  ["+12345678", "+12345678"], // 8 dígitos (mínimo)
  ["+123456789012345", "+123456789012345"], // 15 dígitos (máximo)
  ["+1234567890123456", null], // 16 dígitos
  // Recusados: DDD inválido.
  ["(01) 99999-8888", null],
  ["(10) 99999-8888", null],
  ["(00) 99999-8888", null],
  ["(20) 99999-8888", null],
  ["+55 10 99999-8888", null],
  // Recusados: tamanho errado.
  ["", null],
  ["   ", null],
  ["999998888", null], // 9 dígitos, sem DDD
  ["99999888", null],
  ["119999988", null], // 9 dígitos
  ["119999988889", null], // 12 dígitos que não começam com 55
  ["1199999888899", null], // 13 dígitos que não começam com 55
  ["11999998888999", null], // 14 dígitos
  ["5511999988889999", null],
  ["+55 11 9999-888", null],
  ["+55 11 99999-88888", null],
  // Recusados: celular de 9 dígitos que não começa com 9; 8 dígitos começando com 0 ou 1.
  ["(11) 89999-8888", null],
  ["(11) 79999-8888", null],
  ["(11) 0333-4444", null],
  ["(11) 1333-4444", null],
  // Recusados: 0xx (operadora/tronco) e + seguido de zero.
  ["011 99999-8888", null],
  ["0 11 99999-8888", null],
  ["0119999988888", null],
  ["+0 11 99999-8888", null],
  ["+011999998888", null],
  // Recusados: caracteres que não são telefone.
  ["abc", null],
  ["(11) 99999-888a", null],
  ["11999998888x5", null],
  ["11 99999-8888 ramal 2", null],
  ["++5511999998888", null],
  ["55+11999998888", null],
  ["11+999998888", null],
  ["(11) 99999\t8888", null],
  ["(11) 99999\n8888", null],
  ["١١٩٩٩٩٩٨٨٨٨", null], // dígitos arábicos
  ["１１９９９９９８８８８", null], // dígitos de largura total
  ["+", null],
  ["-", null],
  ["()", null],
  ["tel:+5511999998888", null],
  ["5".repeat(41), null],
];

describe("K13. normalizarTelefone (E.164)", () => {
  it.each(CASOS)("%j → %j", (entrada, esperado) => {
    expect(normalizarTelefone(entrada)).toBe(esperado);
  });

  it("formatos diferentes do mesmo número dão o mesmo E.164", () => {
    const formas = [
      "11999998888",
      "(11) 99999-8888",
      "+55 11 99999-8888",
      "5511999998888",
      "55 (11) 99999.8888",
    ];
    expect(new Set(formas.map((f) => normalizarTelefone(f))).size).toBe(1);
  });

  it("entrada que não é texto dá null", () => {
    for (const v of [null, undefined, 11999998888, {}, []]) {
      expect(normalizarTelefone(v as unknown as string)).toBeNull();
    }
  });

  it("a saída é sempre + e dígitos, de 9 a 16 caracteres, e normalizar de novo não muda", () => {
    for (const [entrada, esperado] of CASOS) {
      if (esperado === null) {
        continue;
      }
      expect(esperado).toMatch(/^\+[1-9]\d{7,14}$/);
      expect(normalizarTelefone(esperado), `idempotência de ${entrada}`).toBe(esperado);
    }
  });
});
