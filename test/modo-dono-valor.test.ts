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

/** Fatia 2.1c-1 (PR A, MP-V): unidade de tempo ou "por cento" depois do número não é preço (3.7). */
describe("MP-V1 número seguido de unidade de tempo ou de 'por cento' não é preço", () => {
  it.each([
    ["barba agora leva 30 min", "30"],
    ["barba agora leva 30 minutos", "30"],
    ["barba agora leva 30 MIN", "30"],
    ["barba agora leva 45 mins", "45"],
    ["corte leva 2 horas", "2"],
    ["corte leva 1 h", "1"],
    ["corte leva 2 hs", "2"],
    ["vale 7 dias", "7"],
    ["dura 2 semanas", "2"],
    ["em 3 meses", "3"],
    ["daqui 1 mês", "1"],
    ["desconto até 15 por cento", "15"],
    ["desconto até 15 porcento", "15"],
    ["aumenta 10%", "10"],
    ["vale 1 ano", "1"],
    ["dura 2 anos", "2"],
    ["corte leva 2 hrs", "2"],
    ["corte leva 1 hr", "1"],
    ["desconto 15 pct", "15"],
  ])("%j: o %j não vira preço", (mensagem, numero) => {
    expect(conferirValorDoDono(numero, [mensagem])).toEqual(nao("valor_nao_escrito"));
  });

  it("aprova por 350, vale 7 dias: 350 é preço, 7 não é", () => {
    const mensagem = "aprova por 350, vale 7 dias";
    expect(conferirValorDoDono("350", [mensagem])).toEqual(ok(35_000));
    expect(conferirValorDoDono("7", [mensagem])).toEqual(nao("valor_nao_escrito"));
  });

  it("o corte de 30 min agora é 60: 60 é preço, 30 não é", () => {
    const mensagem = "o corte de 30 min agora é 60";
    expect(conferirValorDoDono("60", [mensagem])).toEqual(ok(6_000));
    expect(conferirValorDoDono("30", [mensagem])).toEqual(nao("valor_nao_escrito"));
  });

  it("a porcentagem e o tempo não entram em valoresEscritosPeloDono", () => {
    expect(valoresEscritosPeloDono(["barba leva 30 min, desconto 15 por cento"])).toEqual(
      new Set(),
    );
  });
});

describe("MP-V2 unidade colada a letra não termina ali: o número continua preço", () => {
  it.each([
    ["corte 55 hoje", "55"],
    ["corte 55 minha irmã pediu", "55"],
    ["corte 55 diária", "55"],
    ["corte 55 mesmo", "55"],
    ["55 reais por hora", "55"],
  ])("%j: o %j é preço de 5500", (mensagem, numero) => {
    expect(conferirValorDoDono(numero, [mensagem])).toEqual(ok(5_500));
  });

  it.each(["corte 55 minuto", "corte 55 hora", "corte 55 semana", "corte 55 mes"])(
    "%j: unidade de tempo colada ao número, o 55 não é preço",
    (mensagem) => {
      expect(conferirValorDoDono("55", [mensagem])).toEqual(nao("valor_nao_escrito"));
    },
  );

  it("'corte 55 horas' e 'corte 55 dia sim dia não': falha fechada, o 55 não vale (de propósito)", () => {
    expect(conferirValorDoDono("55", ["corte 55 horas"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("55", ["corte 55 dia sim dia não"])).toEqual(
      nao("valor_nao_escrito"),
    );
  });

  it("'corte 55 anos' e 'corte 55 hrs' (unidades novas): falha fechada, o 55 não vale", () => {
    expect(conferirValorDoDono("55", ["corte 55 anos"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("55", ["corte 55 hrs"])).toEqual(nao("valor_nao_escrito"));
    expect(conferirValorDoDono("55", ["corte 55 ano"])).toEqual(nao("valor_nao_escrito"));
  });

  it("'aprova por 350 dia 20': efeito contrário da unidade 'dia' colada ao número, falha fechada (o 350 não vale)", () => {
    expect(conferirValorDoDono("350", ["aprova por 350 dia 20"])).toEqual(nao("valor_nao_escrito"));
  });
});

describe("MP-V3 casos que continuam como antes (zero, ilegível, sem unidade)", () => {
  it("'corte 0': zero é recusado como zero", () => {
    expect(conferirValorDoDono("0", ["corte 0"])).toEqual(nao("valor_zero"));
  });

  it("'corte 55.90': ponto decimal é ilegível", () => {
    expect(conferirValorDoDono("55.90", ["corte 55.90"])).toEqual(nao("valor_ilegivel"));
  });

  it("'corte 55,5': 5550", () => {
    expect(conferirValorDoDono("55,5", ["corte 55,5"])).toEqual(ok(5_550));
  });

  it("'o corte agora é 55' e 'corte 55, barba 40': 5500 e 4000 e 5500", () => {
    expect(conferirValorDoDono("55", ["o corte agora é 55"])).toEqual(ok(5_500));
    expect(conferirValorDoDono("40", ["corte 55, barba 40"])).toEqual(ok(4_000));
    expect(conferirValorDoDono("55", ["corte 55, barba 40"])).toEqual(ok(5_500));
  });
});

describe("MP-V4 limites conhecidos do leitor (não são resolvidos aqui)", () => {
  it("'de 50 pra 55': o leitor não sabe qual é o novo; os dois valem como escritos", () => {
    expect(conferirValorDoDono("50", ["de 50 pra 55"])).toEqual(ok(5_000));
    expect(conferirValorDoDono("55", ["de 50 pra 55"])).toEqual(ok(5_500));
  });

  it("'os 3 cortes por 55': o 3 vira R$ 3,00 pelo leitor; quem protege é o resumo 'de X para Y'", () => {
    expect(conferirValorDoDono("3", ["os 3 cortes por 55"])).toEqual(ok(300));
    expect(conferirValorDoDono("55", ["os 3 cortes por 55"])).toEqual(ok(5_500));
  });

  it("'de 30 a 40 min' com 30: o 30 vira R$ 30,00 (a unidade fica no fim da faixa); quem protege é o resumo", () => {
    expect(conferirValorDoDono("30", ["de 30 a 40 min"])).toEqual(ok(3_000));
  });

  it("'das 9 às 14' com 9: o 9 vira R$ 9,00 (o horário não é reconhecido); quem protege é o resumo", () => {
    expect(conferirValorDoDono("9", ["sábado das 9 às 14"])).toEqual(ok(900));
  });

  it("'1 hora e 30' com 30 e '10 a 15 por cento' com 10: limites conhecidos, o leitor não os reconhece", () => {
    expect(conferirValorDoDono("30", ["1 hora e 30"])).toEqual(ok(3_000));
    expect(conferirValorDoDono("10", ["10 a 15 por cento"])).toEqual(ok(1_000));
  });
});
