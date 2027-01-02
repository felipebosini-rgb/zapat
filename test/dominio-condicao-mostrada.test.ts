import { describe, expect, it } from "vitest";
import { condicaoQueAPaginaMostra, textoDaCondicao } from "../src/dominio/condicao-mostrada.ts";

/** Tabela do briefing (preço muda na confirmação, etapa 1, seção 6): valores exatos. */
describe("textoDaCondicao", () => {
  it("texto vazio sem valor; valor com o sufixo de como se paga", () => {
    expect(textoDaCondicao({ valorCentavos: null, cobraAoReservar: false })).toBe("");
    expect(textoDaCondicao({ valorCentavos: 8000, cobraAoReservar: false })).toBe("8000-local");
    expect(textoDaCondicao({ valorCentavos: 8000, cobraAoReservar: true })).toBe("8000-online");
    expect(textoDaCondicao({ valorCentavos: 0, cobraAoReservar: false })).toBe("0-local");
  });
});

describe("condicaoQueAPaginaMostra", () => {
  const base = {
    precoCentavos: 8000,
    tipoPreco: "fixo",
    cobrarOnline: false,
    mostrarPrecos: true,
    haPagamentoNoServidor: false,
  };

  it("fixo, não cobra, preços mostrados: mostra o valor, pago no local", () => {
    expect(condicaoQueAPaginaMostra(base)).toEqual({ valorCentavos: 8000, cobraAoReservar: false });
  });

  it("fixo, não cobra, preços escondidos: nenhum valor", () => {
    expect(condicaoQueAPaginaMostra({ ...base, mostrarPrecos: false })).toEqual({
      valorCentavos: null,
      cobraAoReservar: false,
    });
  });

  it("a partir de, não cobra, preços mostrados: nenhum valor", () => {
    expect(condicaoQueAPaginaMostra({ ...base, tipoPreco: "a_partir_de" })).toEqual({
      valorCentavos: null,
      cobraAoReservar: false,
    });
  });

  it("sob orçamento de zero, não cobra, preços mostrados: nenhum valor", () => {
    expect(
      condicaoQueAPaginaMostra({
        ...base,
        precoCentavos: 0,
        tipoPreco: "sob_orcamento",
      }),
    ).toEqual({ valorCentavos: null, cobraAoReservar: false });
  });

  it("cobra, preços escondidos, com pagamento no servidor: mostra o valor e cobra ao reservar", () => {
    expect(
      condicaoQueAPaginaMostra({
        ...base,
        cobrarOnline: true,
        mostrarPrecos: false,
        haPagamentoNoServidor: true,
      }),
    ).toEqual({ valorCentavos: 8000, cobraAoReservar: true });
  });

  it("cobra, preços escondidos, SEM pagamento no servidor: nenhum valor", () => {
    expect(
      condicaoQueAPaginaMostra({
        ...base,
        cobrarOnline: true,
        mostrarPrecos: false,
        haPagamentoNoServidor: false,
      }),
    ).toEqual({ valorCentavos: null, cobraAoReservar: false });
  });

  it("cobra, preços mostrados, SEM pagamento no servidor: mostra o valor, pago no local", () => {
    expect(
      condicaoQueAPaginaMostra({
        ...base,
        cobrarOnline: true,
        haPagamentoNoServidor: false,
      }),
    ).toEqual({ valorCentavos: 8000, cobraAoReservar: false });
  });

  it("zero, fixo, não cobra, preços mostrados: zero é valor, não ausência", () => {
    expect(condicaoQueAPaginaMostra({ ...base, precoCentavos: 0 })).toEqual({
      valorCentavos: 0,
      cobraAoReservar: false,
    });
  });
});
