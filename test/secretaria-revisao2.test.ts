import { describe, expect, it } from "vitest";
import { ehSimClaro } from "../src/secretaria/confirmacao.ts";
import { textoMostraAProposta, valoresCitados } from "../src/secretaria/guardas-saida.ts";

describe("revisão 2 / R5: palavra de outro tipo de proposta não é sim", () => {
  it.each([
    ["quero remarcar", "cancelar"],
    ["pode remarcar", "cancelar"],
    ["ok remarcar", "marcar"],
    ["sim remarcar", "cancelar"],
    ["pode marca", "cancelar"],
    ["pode marca", "remarcar"],
  ] as const)("%s numa proposta de %s é recusado", (texto, tipo) => {
    expect(ehSimClaro(texto, { tipo })).toBe(false);
  });

  it.each([
    ["pode remarcar", "remarcar"],
    ["sim, pode marca", "marcar"],
    ["pode cancelar", "cancelar"],
    ["sim, pode marcar", "marcar"],
  ] as const)("%s numa proposta de %s é sim", (texto, tipo) => {
    expect(ehSimClaro(texto, { tipo })).toBe(true);
  });
});

describe("revisão 2 / R4: hora com 'pra' ou dia da semana não é preço", () => {
  it.each(["fica pra 15", "fica para sexta 15", "fica pra 14 ou 15"])("%s", (texto) => {
    expect(valoresCitados(texto)).toEqual([]);
  });

  it("preço de verdade continua citado", () => {
    expect(valoresCitados("faço por 45").length).toBeGreaterThan(0);
  });
});

describe("revisão 2 / R5: hora e dia do resumo casam com borda", () => {
  const resumo = "Corte com Ana, sexta-feira 01/02 às 09:00";

  it("19h não vale por 9h, nem 21/2 por 1/2", () => {
    expect(textoMostraAProposta("Ficou para 21/2 às 19h, posso confirmar?", resumo)).toBe(false);
  });

  it("o texto certo continua valendo", () => {
    expect(textoMostraAProposta("Ficou para 1/2 às 9h, posso confirmar?", resumo)).toBe(true);
    expect(textoMostraAProposta("Sexta 01/02 às 09:00, posso confirmar?", resumo)).toBe(true);
  });
});
