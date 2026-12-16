import { describe, expect, it } from "vitest";
import {
  centavosParaCampo,
  formatarReais,
  lerPreco,
  PRECO_MAXIMO_CENTAVOS,
} from "../src/dominio/dinheiro.ts";
import { haSobreposicao, lerHora, validarIntervalo } from "../src/dominio/horarios.ts";

describe("R13: preço em reais vira centavos exatos (sem ponto flutuante)", () => {
  it.each([
    ["90", 9000],
    ["90,5", 9050],
    ["90,50", 9050],
    ["1.234,56", 123456],
    ["0", 0],
    ["0,00", 0],
    ["0,05", 5],
    ["0,10", 10],
    ["R$ 90,00", 9000],
    ["r$90,5", 9050],
    ["  12,30  ", 1230],
    ["1.000", 100000],
    ["19,99", 1999],
    ["1.000.000,00", 100_000_000],
    ["007", 700],
    // Casos em que float erra (0.1 + 0.2, 1.15 * 100 = 114.99999999999999): aqui é exato.
    ["1,15", 115],
    ["4,35", 435],
    ["8,20", 820],
  ])("%s => %i centavos", (entrada, esperado) => {
    expect(lerPreco(entrada)).toEqual({ ok: true, centavos: esperado });
  });

  it.each([
    ["90,555", "formato"],
    ["90,5555", "formato"],
    ["90.50", "formato"],
    ["1.23", "formato"],
    ["1,234.56", "formato"],
    ["90,", "formato"],
    [",50", "formato"],
    ["abc", "formato"],
    ["9e2", "formato"],
    ["0x10", "formato"],
    ["Infinity", "formato"],
    ["NaN", "formato"],
    ["1 000", "formato"],
    ["٩٠", "formato"],
    ["", "vazio"],
    ["   ", "vazio"],
    ["R$", "vazio"],
    ["-1", "negativo"],
    ["-0,01", "negativo"],
    ["-90,50", "negativo"],
    ["1.000.000,01", "grande"],
    ["99999999999", "grande"],
  ])("%j é recusado (%s)", (entrada, motivo) => {
    expect(lerPreco(entrada)).toEqual({ ok: false, motivo });
  });

  it("o resultado é sempre inteiro e vai de 0 ao máximo", () => {
    for (const entrada of ["0,01", "1,15", "33,33", "999.999,99", "1.000.000,00"]) {
      const r = lerPreco(entrada);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(Number.isInteger(r.centavos)).toBe(true);
        expect(r.centavos).toBeGreaterThanOrEqual(0);
        expect(r.centavos).toBeLessThanOrEqual(PRECO_MAXIMO_CENTAVOS);
      }
    }
  });

  it("formatarReais mostra R$ com milhar e vírgula", () => {
    expect(formatarReais(0)).toBe("R$ 0,00");
    expect(formatarReais(5)).toBe("R$ 0,05");
    expect(formatarReais(9000)).toBe("R$ 90,00");
    expect(formatarReais(9050)).toBe("R$ 90,50");
    expect(formatarReais(123456)).toBe("R$ 1.234,56");
    expect(formatarReais(100_000_000)).toBe("R$ 1.000.000,00");
  });

  it("centavosParaCampo e lerPreco são inversos", () => {
    for (const c of [0, 1, 99, 100, 9050, 123456, 100_000_000]) {
      expect(lerPreco(centavosParaCampo(c))).toEqual({ ok: true, centavos: c });
      expect(lerPreco(formatarReais(c))).toEqual({ ok: true, centavos: c });
    }
  });

  it("recusa centavos que não são inteiros não negativos", () => {
    expect(() => formatarReais(-1)).toThrow(RangeError);
    expect(() => formatarReais(1.5)).toThrow(RangeError);
    expect(() => formatarReais(Number.NaN)).toThrow(RangeError);
  });
});

describe("horários: intervalos", () => {
  it("lerHora aceita 9:00, 09:00 e 09:00:00 e recusa o resto", () => {
    expect(lerHora("9:00")).toBe("09:00");
    expect(lerHora("09:05")).toBe("09:05");
    expect(lerHora("23:59")).toBe("23:59");
    expect(lerHora("00:00")).toBe("00:00");
    expect(lerHora("09:00:00")).toBe("09:00");
    for (const ruim of ["24:00", "9", "09:60", "ab:cd", "", "9:5", "09:00:30", "-1:00"]) {
      expect(lerHora(ruim), ruim).toBeNull();
    }
  });

  it("validarIntervalo: início antes do fim", () => {
    expect(validarIntervalo("09:00", "12:00")).toEqual({
      ok: true,
      intervalo: { inicio: "09:00", fim: "12:00" },
    });
    expect(validarIntervalo("12:00", "12:00")).toEqual({ ok: false, erro: "fim_antes_do_inicio" });
    expect(validarIntervalo("13:00", "12:00")).toEqual({ ok: false, erro: "fim_antes_do_inicio" });
    expect(validarIntervalo("09:00", "")).toEqual({ ok: false, erro: "incompleto" });
    expect(validarIntervalo("", "12:00")).toEqual({ ok: false, erro: "incompleto" });
    expect(validarIntervalo("25:00", "26:00")).toEqual({ ok: false, erro: "hora_invalida" });
  });

  it("haSobreposicao: só encostar não é sobrepor", () => {
    const i = (inicio: string, fim: string) => ({ inicio, fim });
    expect(haSobreposicao([i("09:00", "12:00"), i("13:00", "19:00")])).toBe(false);
    expect(haSobreposicao([i("13:00", "19:00"), i("09:00", "12:00")])).toBe(false);
    expect(haSobreposicao([i("09:00", "12:00"), i("12:00", "19:00")])).toBe(false);
    expect(haSobreposicao([i("09:00", "12:00"), i("11:59", "19:00")])).toBe(true);
    expect(haSobreposicao([i("13:00", "19:00"), i("09:00", "20:00")])).toBe(true);
    expect(haSobreposicao([i("09:00", "12:00")])).toBe(false);
    expect(haSobreposicao([])).toBe(false);
  });
});
