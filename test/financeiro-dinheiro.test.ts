import { describe, expect, it } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import {
  formatarPorcentagem,
  formatarReais,
  formatarSaldo,
  lerPorcentagem,
  lerPreco,
  pct,
  rateio,
  soma,
} from "../src/dominio/dinheiro.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  CATEGORIAS_PADRAO,
  empresaDoFinanceiro,
  FORMAS,
  lerMes,
  ORIGENS,
  type Solicitante,
  TAXA_MAXIMA_BP,
  TIPOS,
  taxaDaForma,
} from "../src/dominio/financeiro.ts";

/** Fatia 2.5a: dinheiro exato e regras puras do financeiro (porte dos casos do SGPC, `DIN`). */

function centavosDe(texto: string): number {
  const r = lerPreco(texto);
  if (!r.ok) {
    throw new Error(`preço inválido no teste: ${texto}`);
  }
  return r.centavos;
}

describe("DN1. 0,1 + 0,2", () => {
  it("o ponto flutuante erra; os centavos inteiros não", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(centavosDe("0,10") + centavosDe("0,20")).toBe(30);
    expect(soma([10, 20])).toBe(30);
    expect(formatarReais(30)).toBe("R$ 0,30");
  });
});

describe("DN2. casos do `cent` do SGPC, na regra do zapat (`lerPreco`)", () => {
  it.each([
    ["1500,5", 150050],
    ["12,3", 1230],
    ["0,1", 10],
    ["10,50", 1050],
    ["3,99", 399],
  ])("%s vira %i centavos", (texto, esperado) => {
    expect(lerPreco(texto)).toEqual({ ok: true, centavos: esperado });
  });

  it.each([
    ["1,005", "formato"],
    ["10,005", "formato"],
    ["3,999", "formato"],
    ["abc", "formato"],
    ["", "vazio"],
    ["-30,55", "negativo"],
  ])("%j é recusado (%s)", (texto, motivo) => {
    expect(lerPreco(texto)).toEqual({ ok: false, motivo });
  });
});

describe("DN3. soma", () => {
  it("soma inteiros, com sinal", () => {
    expect(soma([])).toBe(0);
    expect(soma([100, 250])).toBe(350);
    expect(soma([100, -30])).toBe(70);
  });

  it("valor inválido é erro (o SGPC ignorava)", () => {
    expect(() => soma([1.5])).toThrow(RangeError);
    expect(() => soma([Number.NaN])).toThrow(RangeError);
    expect(() => soma([Number.POSITIVE_INFINITY])).toThrow(RangeError);
    expect(() => soma([100, Number.NaN, 250])).toThrow(RangeError);
    expect(() => soma([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
    expect(() => soma([Number.MIN_SAFE_INTEGER, -1])).toThrow(RangeError);
  });

  it("o total no limite do seguro ainda é aceito", () => {
    expect(soma([Number.MAX_SAFE_INTEGER - 1, 1])).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe("DN4. rateio", () => {
  it("n partes iguais, a sobra vai na última", () => {
    expect(rateio(10000, 3)).toEqual([3333, 3333, 3334]);
    expect(rateio(100, 3)).toEqual([33, 33, 34]);
    expect(rateio(1, 2)).toEqual([0, 1]);
    expect(rateio(0, 3)).toEqual([0, 0, 0]);
    expect(rateio(100, 1)).toEqual([100]);
  });

  it("entrada inválida é erro (o SGPC devolvia lista vazia)", () => {
    expect(() => rateio(100, 0)).toThrow(RangeError);
    expect(() => rateio(100, 1.5)).toThrow(RangeError);
    expect(() => rateio(-100, 2)).toThrow(RangeError);
    expect(() => rateio(100.5, 2)).toThrow(RangeError);
    expect(() => rateio(Number.NaN, 2)).toThrow(RangeError);
    expect(() => rateio(100, -1)).toThrow(RangeError);
  });

  it("propriedade: 50 sorteios, tamanho n e soma t", () => {
    for (let i = 0; i < 50; i++) {
      const t = Math.floor(Math.random() * 1e8);
      const n = 1 + Math.floor(Math.random() * 24);
      const partes = rateio(t, n);
      expect(partes).toHaveLength(n);
      expect(soma(partes)).toBe(t);
    }
  });
});

describe("DN5. pct em pontos-base (meio para cima, em BigInt)", () => {
  it.each([
    // Do SGPC (a porcentagem vira pontos-base: 100,5 % = 10050).
    [300, 10050, 302],
    [10000, 350, 350],
    [1, 5000, 1],
    [0, 1000, 0],
    // Novos, com as taxas de cartão.
    [10000, 199, 199],
    [8500, 499, 424],
    [12345, 399, 493],
    [150, 100, 2],
    [250, 100, 3],
    [149, 100, 1],
    [1, 199, 0],
    [100000000, 2000, 20000000],
  ])("pct(%i, %i) = %i", (centavos, bp, esperado) => {
    expect(pct(centavos, bp)).toBe(esperado);
  });

  it("recusa negativo e não inteiro", () => {
    expect(() => pct(-1, 100)).toThrow(RangeError);
    expect(() => pct(100, -1)).toThrow(RangeError);
    expect(() => pct(1.5, 100)).toThrow(RangeError);
    expect(() => pct(100, 1.5)).toThrow(RangeError);
    expect(() => pct(Number.NaN, 100)).toThrow(RangeError);
    expect(() => pct(100, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("DN6. formatarSaldo (aceita negativo)", () => {
  it.each([
    [123456, "R$ 1.234,56"],
    [5, "R$ 0,05"],
    [-1200, "\u2212R$ 12,00"],
    [123456789012, "R$ 1.234.567.890,12"],
    [0, "R$ 0,00"],
  ])("%i vira %s", (centavos, esperado) => {
    expect(formatarSaldo(centavos)).toBe(esperado);
  });

  it("o sinal é o menos U+2212, e valor inválido é erro", () => {
    expect(formatarSaldo(-1).codePointAt(0)).toBe(0x2212);
    expect(() => formatarSaldo(1.5)).toThrow(RangeError);
    expect(() => formatarSaldo(Number.NaN)).toThrow(RangeError);
  });
});

describe("DN7. lerPorcentagem e formatarPorcentagem", () => {
  it.each([
    ["1,99", 199],
    ["4,99", 499],
    ["2", 200],
    ["2,5", 250],
    [" 3,5 % ", 350],
    ["0", 0],
    ["20", 2000],
    ["20,00", 2000],
  ])("%j vira %i pontos-base", (texto, bp) => {
    expect(lerPorcentagem(texto)).toEqual({ ok: true, bp });
  });

  it.each([
    ["20,01", "grande"],
    ["21", "grande"],
    ["1.99", "formato"],
    ["1,999", "formato"],
    ["abc", "formato"],
    ["-1", "negativo"],
    ["", "vazio"],
    ["  %", "vazio"],
  ])("%j é recusado (%s)", (texto, motivo) => {
    expect(lerPorcentagem(texto)).toEqual({ ok: false, motivo });
  });

  it("formata em porcentagem com vírgula", () => {
    expect(formatarPorcentagem(199)).toBe("1,99 %");
    expect(formatarPorcentagem(499)).toBe("4,99 %");
    expect(formatarPorcentagem(200)).toBe("2,00 %");
    expect(formatarPorcentagem(0)).toBe("0,00 %");
    expect(formatarPorcentagem(2000)).toBe("20,00 %");
    expect(() => formatarPorcentagem(-1)).toThrow(RangeError);
    expect(() => formatarPorcentagem(1.5)).toThrow(RangeError);
  });

  it("ida e volta", () => {
    for (let bp = 0; bp <= TAXA_MAXIMA_BP; bp += 7) {
      expect(lerPorcentagem(formatarPorcentagem(bp))).toEqual({ ok: true, bp });
    }
  });
});

const EMPRESA = "0198a7c0-0000-7000-8000-000000000001" as EmpresaId;
const CONTA = "0198a7c0-0000-7000-8000-0000000000aa" as ContaId;

function quem(papel: Solicitante["papel"], empresaId: EmpresaId | null): Solicitante {
  return { contaId: CONTA, papel, empresaId };
}

describe("DN8. R15 pura e mês", () => {
  it("empresaDoFinanceiro: só dono e administrador atuando", () => {
    expect(empresaDoFinanceiro(quem("dono", EMPRESA))).toBe(EMPRESA);
    expect(empresaDoFinanceiro(quem("funcionario", EMPRESA))).toBeNull();
    expect(empresaDoFinanceiro(quem("admin_axiordos", null))).toBeNull();
    expect(empresaDoFinanceiro(quem("admin_axiordos", EMPRESA))).toBe(EMPRESA);
  });

  it("funcionário sem empresa e dono sem empresa também ficam de fora", () => {
    expect(empresaDoFinanceiro(quem("funcionario", null))).toBeNull();
    expect(empresaDoFinanceiro(quem("dono", null))).toBeNull();
  });

  it("papel inventado é recusado (falha fechada)", () => {
    const falso = {
      contaId: CONTA,
      papel: "gerente",
      empresaId: EMPRESA,
    } as unknown as Solicitante;
    expect(empresaDoFinanceiro(falso)).toBeNull();
  });

  it("lerMes", () => {
    expect(lerMes("2026-12")).toBe("2026-12-01");
    expect(lerMes("2026-01")).toBe("2026-01-01");
    expect(lerMes("2026-13")).toBeNull();
    expect(lerMes("2026-00")).toBeNull();
    expect(lerMes("26-12")).toBeNull();
    expect(lerMes("2026-1")).toBeNull();
    expect(lerMes("2026-12-01")).toBeNull();
    expect(lerMes("")).toBeNull();
    expect(lerMes("0000-01")).toBeNull();
    expect(lerMes("1899-12")).toBeNull();
    expect(lerMes("2201-01")).toBeNull();
    expect(lerMes("1900-01")).toBe("1900-01-01");
    expect(lerMes(undefined)).toBeNull();
    expect(lerMes(202612)).toBeNull();
  });
});

describe("constantes e taxaDaForma", () => {
  it("listas fechadas", () => {
    expect(TIPOS).toEqual(["entrou", "saiu"]);
    expect(FORMAS).toEqual(["dinheiro", "pix", "cartao_debito", "cartao_credito", "boleto"]);
    expect(ORIGENS).toEqual(["manual", "atendimento", "conta_fixa", "conta_avulsa", "taxa_cartao"]);
    expect(TAXA_MAXIMA_BP).toBe(2000);
  });

  it("categorias prontas: 3 de entrada e 8 de saída, com rótulo", () => {
    const entradas = Object.entries(CATEGORIAS_PADRAO).filter(([, c]) => c.tipo === "entrou");
    const saidas = Object.entries(CATEGORIAS_PADRAO).filter(([, c]) => c.tipo === "saiu");
    expect(entradas.map(([k]) => k)).toEqual(["atendimentos", "venda_produtos", "outras_entradas"]);
    expect(saidas.map(([k]) => k)).toEqual([
      "aluguel",
      "luz_agua_internet",
      "produtos_material",
      "funcionarios",
      "impostos_taxas",
      "taxa_cartao",
      "retirada_dono",
      "outras_saidas",
    ]);
    expect(CATEGORIAS_PADRAO.luz_agua_internet.rotulo).toBe("Luz, água e internet");
    expect(CATEGORIAS_PADRAO.retirada_dono.rotulo).toBe("Retirada do dono");
    expect(CATEGORIAS_PADRAO.taxa_cartao.rotulo).toBe("Taxa do cartão");
  });

  it("taxaDaForma: só cartão, e em branco é null", () => {
    const cfg = { debitoBp: 199, creditoBp: 499 };
    expect(taxaDaForma(cfg, "cartao_debito")).toBe(199);
    expect(taxaDaForma(cfg, "cartao_credito")).toBe(499);
    expect(taxaDaForma(cfg, "pix")).toBeNull();
    expect(taxaDaForma(cfg, "dinheiro")).toBeNull();
    expect(taxaDaForma(cfg, "boleto")).toBeNull();
    expect(taxaDaForma({ debitoBp: null, creditoBp: null }, "cartao_credito")).toBeNull();
    expect(taxaDaForma(null, "cartao_credito")).toBeNull();
  });
});
