import { describe, expect, it } from "vitest";
import { lerPreco } from "../src/dominio/dinheiro.ts";
import { conferirValorDoDono, valoresEscritosPeloDono } from "../src/modo-dono/valor-do-dono.ts";

/** Fatia 2.1b, PR B: DB-V. O valor do orçamento é conferido contra o texto do dono (R18, puro). */

const ok = (centavos: number) => ({ ok: true as const, centavos });
const nao = (motivo: string) => ({ ok: false as const, motivo });

describe("DB-V1 o valor tem de estar escrito pelo dono", () => {
  it.each([
    ["350", ["aprova por 350"], 35_000],
    ["350", ["R$ 350"], 35_000],
    ["350", ["R$350"], 35_000],
    ["350", ["350,00"], 35_000],
    ["350,00", ["350"], 35_000],
    ["R$ 350,00", ["pode ser 350 reais"], 35_000],
    ["350 reais", ["350reais"], 35_000],
    ["1.200", ["fecha em 1.200"], 120_000],
    ["1200", ["fecha em 1.200"], 120_000],
    ["1.200,50", ["1.200,50 fechado"], 120_050],
    ["350,5", ["350,50"], 35_050],
    ["0,50", ["cinquenta centavos: 0,50"], 50],
  ])("modelo %j, dono %j", (modelo, dono, centavos) => {
    expect(conferirValorDoDono(modelo, dono)).toEqual(ok(centavos));
  });

  it("o número só vale inteiro: 350 não aceita 3500 nem 35 (pedaço de outro número)", () => {
    expect(conferirValorDoDono("350", ["aprova por 3500"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("350", ["aprova por 35"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("35", ["aprova por 350"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("3500", ["aprova por 350"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("350", ["aprova por 1350"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("350", ["aprova por 350,5"])).toEqual(nao("valor_nao_escrito"));
  });

  it("o valor que só o modelo tem não passa", () => {
    expect(conferirValorDoDono("350", ["faz um desconto bom"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("350", [])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("350", [""])).toEqual(nao("valor_nao_escrito"));
  });

  it("vale a mensagem de qualquer uma das pendentes do turno", () => {
    expect(conferirValorDoDono("350", ["aprova o O1", "por 350"])).toEqual(ok(35_000));
    expect(conferirValorDoDono("350", ["por 350", "aprova o O1"])).toEqual(ok(35_000));
  });

  it("vários números: o do modelo precisa ser um deles, inteiro", () => {
    expect(conferirValorDoDono("350", ["dia 10 às 14h por 350 em 2x"])).toEqual(ok(35_000));
    expect(conferirValorDoDono("200", ["de 300 por 250"])).toEqual(nao("valor_nao_escrito"));
  });
});

describe("DB-V2 números que não são dinheiro não contam", () => {
  it.each([
    ["O1", "1", "aprova o O1 por 350"],
    ["A3", "3", "cancela o A3"],
    ["P2", "2", "marca com a P2"],
    ["data", "26", "pode ser dia 26/12"],
    ["data", "12", "pode ser dia 26/12"],
    ["data iso", "2026", "dia 2026-12-26"],
    ["hora", "10", "às 10:30"],
    ["hora", "30", "às 10:30"],
    ["hora com h", "14", "às 14h"],
    ["porcentagem", "15", "dá 15% de desconto"],
    ["porcentagem", "15", "dá 15 % de desconto"],
    ["mil", "1,5", "fecha em 1,5 mil"],
    ["mil", "1500", "fecha em 1,5 mil"],
    ["k", "2", "fecha em 2k"],
    ["faixa", "10", "de 10-12 horas"],
    ["dias", "7", "validade 7dias"],
  ])("%s: o %s de %j não é preço", (_nome, modelo, dono) => {
    expect(conferirValorDoDono(modelo, [dono])).toEqual(nao("valor_nao_escrito"));
  });

  it("o preço ao lado de data e hora continua valendo", () => {
    expect(conferirValorDoDono("350", ["O1 por 350, dia 26/12 às 10:30"])).toEqual(ok(35_000));
  });

  it("valoresEscritosPeloDono lista só os números que podem ser preço", () => {
    expect(
      valoresEscritosPeloDono(["O1 por 350, dia 26/12 às 10:30, 15% off", "ou 1.200,50"]),
    ).toEqual(new Set([35_000, 120_050]));
    expect(valoresEscritosPeloDono([])).toEqual(new Set());
    expect(valoresEscritosPeloDono(["sem número nenhum"])).toEqual(new Set());
  });
});

describe("DB-V2b o hífen liga números de faixa e de telefone (não são preço)", () => {
  it("'12' de 'de 10-12 horas' é faixa de horário, não R$ 12", () => {
    expect(conferirValorDoDono("12", ["de 10-12 horas"])).toEqual(nao("valor_nao_escrito"));
  });

  it("'1234' de 'meu telefone é 99999-1234' é pedaço de telefone, não R$ 1.234", () => {
    expect(conferirValorDoDono("1234", ["meu telefone é 99999-1234"])).toEqual(
      nao("valor_nao_escrito"),
    );
  });

  it("controle: hífen com espaço antes do número não liga os dois e o preço continua valendo", () => {
    expect(conferirValorDoDono("350", ["aprova o valor de 350 - combinado"])).toEqual(ok(35_000));
  });
});

describe("DB-V3 recusas fechadas do valor", () => {
  it("zero (D7)", () => {
    expect(conferirValorDoDono("0", ["aprova por 0"])).toEqual(nao("valor_zero"));
    expect(conferirValorDoDono("0,00", ["0,00"])).toEqual(nao("valor_zero"));
    expect(conferirValorDoDono("R$ 0", ["R$ 0"])).toEqual(nao("valor_zero"));
  });

  it("ilegível: texto, ponto decimal, negativo e formato torto", () => {
    expect(conferirValorDoDono("trezentos", ["trezentos"])).toEqual(nao("valor_ilegivel"));
    expect(conferirValorDoDono("350.50", ["350.50"])).toEqual(nao("valor_ilegivel"));
    expect(conferirValorDoDono("-350", ["-350"])).toEqual(nao("valor_ilegivel"));
    expect(conferirValorDoDono("1,200", ["1,200"])).toEqual(nao("valor_ilegivel"));
    expect(conferirValorDoDono("350,555", ["350,555"])).toEqual(nao("valor_ilegivel"));
    expect(conferirValorDoDono("3 50", ["3 50"])).toEqual(nao("valor_ilegivel"));
  });

  it("vazio: o dono não escreveu valor", () => {
    expect(conferirValorDoDono("", ["aprova"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("   ", ["aprova"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("R$", ["aprova"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("reais", ["aprova"])).toEqual(nao("valor_nao_escrito"));
  });

  it("alto: o teto de R$ 1.000.000,00 passa, um centavo a mais não", () => {
    expect(conferirValorDoDono("1.000.000,00", ["1.000.000,00"])).toEqual(ok(100_000_000));
    expect(conferirValorDoDono("1.000.000,01", ["1.000.000,01"])).toEqual(nao("valor_alto"));
    expect(conferirValorDoDono("99999999999", ["99999999999"])).toEqual(nao("valor_alto"));
    expect(conferirValorDoDono("2.000.000", ["2.000.000"])).toEqual(nao("valor_alto"));
  });

  it("o menor valor possível é um centavo", () => {
    expect(conferirValorDoDono("0,01", ["0,01"])).toEqual(ok(1));
  });
});

describe("DB-V4 a tabela de lerPreco (V6)", () => {
  const casos: Array<[string, { ok: true; centavos: number } | { ok: false; motivo: string }]> = [
    ["350", ok(35_000)],
    ["350,5", ok(35_050)],
    ["350,50", ok(35_050)],
    ["1.200", ok(120_000)],
    ["1.200,50", ok(120_050)],
    ["1200", ok(120_000)],
    ["R$ 350", ok(35_000)],
    ["r$350,00", ok(35_000)],
    ["  350  ", ok(35_000)],
    ["0,5", ok(50)],
    ["0", ok(0)],
    ["007", ok(700)],
    ["1000000,00", ok(100_000_000)],
    ["", nao("vazio")],
    ["   ", nao("vazio")],
    ["R$", nao("vazio")],
    ["-1", nao("negativo")],
    ["350.50", nao("formato")],
    ["1.20", nao("formato")],
    ["1.2000", nao("formato")],
    ["1,200", nao("formato")],
    [".350", nao("formato")],
    ["350,555", nao("formato")],
    ["3 50", nao("formato")],
    ["trezentos", nao("formato")],
    ["1.000.000.000", nao("grande")],
    ["99999999999", nao("grande")],
    ["1000000,01", nao("grande")],
  ];
  it.each(casos)("lerPreco(%j)", (texto, esperado) => {
    expect(lerPreco(texto)).toEqual(esperado);
  });
});
