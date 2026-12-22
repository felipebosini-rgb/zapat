import { describe, expect, it } from "vitest";
import {
  conferirPorcentagemDoDono,
  porcentagensEscritasPeloDono,
} from "../src/modo-dono/porcentagem-do-dono.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-P): a porcentagem de desconto que o modelo copia tem de estar escrita
 * pelo dono nas mensagens do turno (3.7). Puro: sem banco, sem modelo.
 */

const ok = (percentual: number) => ({ ok: true as const, percentual });
const nao = (motivo: string) => ({ ok: false as const, motivo });

describe("MP-P1 porcentagem escrita pelo dono é aceita", () => {
  it.each([
    ["desconto até 15%", "15"],
    ["desconto até 15 por cento", "15"],
    ["desconto até 15 porcento", "15"],
    ["15 POR CENTO", "15"],
  ])("mensagem %j, modelo 15 -> 15", (mensagem, escrita) => {
    expect(conferirPorcentagemDoDono(escrita, [mensagem])).toEqual(ok(15));
  });

  it("'desconto até 15 %' com espaço e o modelo com %: 15", () => {
    expect(conferirPorcentagemDoDono("15%", ["desconto até 15 %"])).toEqual(ok(15));
  });

  it("'15%' com o modelo 'por cento': 15", () => {
    expect(conferirPorcentagemDoDono("15 por cento", ["15%"])).toEqual(ok(15));
  });

  it("'15%' com o modelo '015': 15", () => {
    expect(conferirPorcentagemDoDono("015", ["15%"])).toEqual(ok(15));
  });

  it("'100%' e 'até 100 por cento': 100", () => {
    expect(conferirPorcentagemDoDono("100", ["100%"])).toEqual(ok(100));
    expect(conferirPorcentagemDoDono("100", ["até 100 por cento"])).toEqual(ok(100));
  });
});

describe("MP-P2 'sem desconto' e '0%' valem zero", () => {
  it.each([["sem desconto"], ["nenhum desconto"], ["Sem Desconto no corte"], ["0%"]])(
    "mensagem %j, modelo 0 -> 0",
    (mensagem) => {
      expect(conferirPorcentagemDoDono("0", [mensagem])).toEqual(ok(0));
    },
  );

  it("'semdesconto' (junto, sem espaço) não é 'sem desconto': nao escrito", () => {
    expect(conferirPorcentagemDoDono("0", ["semdesconto"])).toEqual(nao("porcentagem_nao_escrita"));
  });

  it("'desconto de 0' (sem %) não conta como porcentagem escrita", () => {
    expect(conferirPorcentagemDoDono("0", ["desconto de 0"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
  });
});

describe("MP-P3 limites e formato antes de olhar as mensagens", () => {
  it("101% é alta, mesmo com a mensagem escrita", () => {
    expect(conferirPorcentagemDoDono("101", ["101%"])).toEqual(nao("porcentagem_alta"));
  });

  it("1000% é ilegível (quatro dígitos), antes de ser alta", () => {
    expect(conferirPorcentagemDoDono("1000", ["1000%"])).toEqual(nao("porcentagem_ilegivel"));
  });

  it("15,5% no modelo é ilegível; a mensagem '15,5%' não entrega 15 nem 5", () => {
    expect(conferirPorcentagemDoDono("15,5", ["desconto até 15,5%"])).toEqual(
      nao("porcentagem_ilegivel"),
    );
    expect(conferirPorcentagemDoDono("15", ["desconto até 15,5%"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
    expect(conferirPorcentagemDoDono("5", ["desconto até 15,5%"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
  });

  it("15.5% no modelo é ilegível; a mensagem '15.5%' não entrega 15 nem 5", () => {
    expect(conferirPorcentagemDoDono("15.5", ["desconto até 15.5%"])).toEqual(
      nao("porcentagem_ilegivel"),
    );
    expect(conferirPorcentagemDoDono("15", ["desconto até 15.5%"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
    expect(conferirPorcentagemDoDono("5", ["desconto até 15.5%"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
  });

  it("'quinze' e '-15' são ilegíveis", () => {
    expect(conferirPorcentagemDoDono("quinze", ["quinze por cento"])).toEqual(
      nao("porcentagem_ilegivel"),
    );
    expect(conferirPorcentagemDoDono("-15", ["-15%"])).toEqual(nao("porcentagem_ilegivel"));
  });

  it("modelo vazio ou só espaços: não escrita, mesmo com '15%' na mensagem", () => {
    expect(conferirPorcentagemDoDono("", ["15%"])).toEqual(nao("porcentagem_nao_escrita"));
    expect(conferirPorcentagemDoDono("   ", ["15%"])).toEqual(nao("porcentagem_nao_escrita"));
  });

  it("o inteiro do modelo tem de estar nas mensagens: 15 sem '%' ou 'por cento' não vale", () => {
    expect(conferirPorcentagemDoDono("15", ["desconto de 15"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
    expect(conferirPorcentagemDoDono("15", ["desconto de 15 reais"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
    expect(conferirPorcentagemDoDono("15", [])).toEqual(nao("porcentagem_nao_escrita"));
  });
});

describe("MP-P4 número que não é porcentagem escrita (contexto)", () => {
  it("'o corte é 55 e o desconto 10%': 10 vale; 15 e 55 não", () => {
    const mensagens = ["o corte é 55 e o desconto 10%"];
    expect(conferirPorcentagemDoDono("10", mensagens)).toEqual(ok(10));
    expect(conferirPorcentagemDoDono("15", mensagens)).toEqual(nao("porcentagem_nao_escrita"));
    expect(conferirPorcentagemDoDono("55", mensagens)).toEqual(nao("porcentagem_nao_escrita"));
  });

  it("'de 10-15%': o 15 vem depois de hífen com dígito antes; nenhum dos dois vale", () => {
    expect(conferirPorcentagemDoDono("15", ["de 10-15%"])).toEqual(nao("porcentagem_nao_escrita"));
    expect(conferirPorcentagemDoDono("10", ["de 10-15%"])).toEqual(nao("porcentagem_nao_escrita"));
  });

  it("'A15%', '15porcentos' e '15 por centos': colado antes ou depois, não vale", () => {
    expect(conferirPorcentagemDoDono("15", ["A15%"])).toEqual(nao("porcentagem_nao_escrita"));
    expect(conferirPorcentagemDoDono("15", ["15porcentos"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
    expect(conferirPorcentagemDoDono("15", ["15 por centos"])).toEqual(
      nao("porcentagem_nao_escrita"),
    );
  });

  it("'vale 7 dias, 10%': o 7 não é porcentagem; o 10 é", () => {
    const mensagens = ["vale 7 dias, 10%"];
    expect(conferirPorcentagemDoDono("7", mensagens)).toEqual(nao("porcentagem_nao_escrita"));
    expect(conferirPorcentagemDoDono("10", mensagens)).toEqual(ok(10));
  });

  it("duas mensagens: 15% numa e 'sem desconto' na outra: 15 e 0", () => {
    const mensagens = ["sem desconto", "15%"];
    expect(conferirPorcentagemDoDono("15", mensagens)).toEqual(ok(15));
    expect(conferirPorcentagemDoDono("0", mensagens)).toEqual(ok(0));
  });
});

describe("MP-P6 decimal sem zero na frente não é o inteiro (sugestão 5)", () => {
  it.each([[",5%"], [".5%"], ["desconto ,5%"], ["desconto .5 por cento"]])(
    "mensagem %j, modelo 5: porcentagem_nao_escrita (não vira 5 %)",
    (mensagem) => {
      expect(conferirPorcentagemDoDono("5", [mensagem])).toEqual(nao("porcentagem_nao_escrita"));
      expect(porcentagensEscritasPeloDono([mensagem])).toEqual(new Set());
    },
  );

  it("o 5% depois de um texto com vírgula antes ('ok, 5%') continua valendo", () => {
    expect(conferirPorcentagemDoDono("5", ["ok, 5%"])).toEqual(ok(5));
  });
});

describe("MP-P5 porcentagensEscritasPeloDono lista só os inteiros de 0 a 100 escritos", () => {
  it("junta os números de todas as mensagens e 'sem desconto' como 0", () => {
    expect(porcentagensEscritasPeloDono(["desconto até 15%", "sem desconto"])).toEqual(
      new Set([15, 0]),
    );
  });

  it("ignora número sem %, decimal, de 4 dígitos e colado a letra", () => {
    expect(
      porcentagensEscritasPeloDono(["o corte é 55 e 15,5% e 15.5% e 1000% e A15% e 15 por centos"]),
    ).toEqual(new Set());
  });

  it("hífen com espaço antes não liga o número (-15% vale 15; 10-15% não)", () => {
    expect(porcentagensEscritasPeloDono(["desconto -15%"])).toEqual(new Set([15]));
    expect(porcentagensEscritasPeloDono(["de 10-15%"])).toEqual(new Set());
  });

  it("sem mensagem nenhuma, conjunto vazio", () => {
    expect(porcentagensEscritasPeloDono([])).toEqual(new Set());
  });
});

describe("MP-P1 o conjunto de porcentagens escritas só leva o que cabe em 0 a 100", () => {
  it("100 entra e 101 não entra, mesmo com a marca de porcentagem", () => {
    expect(
      porcentagensEscritasPeloDono(["desconto 100 por cento", "desconto 101 por cento"]),
    ).toEqual(new Set([100]));
  });
});
