import { describe, expect, it } from "vitest";
import {
  avaliarPagamento,
  CONFERENCIAS_MIN,
  type CobrancaEsperada,
  centavosDoMercadoPago,
  centavosParaMercadoPago,
  FOLGA_LIBERAR_S,
  type PagamentoRecebido,
  RESERVA_MIN,
  type SituacaoMp,
  VALIDADE_PIX_MIN,
} from "../src/dominio/pagamento.ts";

/**
 * Regras puras do pagamento na reserva (fatia B1, etapa 1). Os casos seguem o plano §4 e §11 (PG1 a
 * PG5). Valores de cálculo saíram de contas rodadas no próprio código, não de conta à mão.
 */

const ESPERADO: CobrancaEsperada = {
  referencia: "AbCdEfGhIjKlMnOpQrStUv",
  recebedor: "123456",
  ambiente: "producao",
  valorCentavos: 8000,
};

/** Um pagamento aprovado, do valor certo, da cobrança certa: o caso que confirma. */
const CERTO: PagamentoRecebido = {
  mpPagamento: "987654321",
  referencia: "AbCdEfGhIjKlMnOpQrStUv",
  recebedor: "123456",
  ambiente: "producao",
  moeda: "BRL",
  situacao: "approved",
  valorCentavos: 8000,
  devolvidoCentavos: 0,
  taxaCentavos: 500,
  liquidoCentavos: 7500,
  aprovadoEm: new Date("2027-01-10T13:02:00Z"),
};

const comCampo = (campo: Partial<PagamentoRecebido>): PagamentoRecebido => ({ ...CERTO, ...campo });

describe("PG1. centavosDoMercadoPago converte o valor do MP sem perder centavo", () => {
  it("80, 79.9, 79.99, 0.29, 1.15, 4.35 e 8.1 viram 8000, 7990, 7999, 29, 115, 435 e 810", () => {
    expect(centavosDoMercadoPago(80)).toBe(8000);
    expect(centavosDoMercadoPago(79.9)).toBe(7990);
    expect(centavosDoMercadoPago(79.99)).toBe(7999);
    expect(centavosDoMercadoPago(0.29)).toBe(29);
    expect(centavosDoMercadoPago(1.15)).toBe(115);
    expect(centavosDoMercadoPago(4.35)).toBe(435);
    expect(centavosDoMercadoPago(8.1)).toBe(810);
  });

  it("o menor valor, 0,01, vira 1 centavo", () => {
    expect(centavosDoMercadoPago(0.01)).toBe(1);
  });
});

describe("PG2. centavosDoMercadoPago recusa o que não cabe em centavos ou não é número", () => {
  it('1.005, 80.001, 0, -5, "80", null, NaN e Infinity devolvem null', () => {
    expect(centavosDoMercadoPago(1.005)).toBeNull();
    expect(centavosDoMercadoPago(80.001)).toBeNull();
    expect(centavosDoMercadoPago(0)).toBeNull();
    expect(centavosDoMercadoPago(-5)).toBeNull();
    expect(centavosDoMercadoPago("80")).toBeNull();
    expect(centavosDoMercadoPago(null)).toBeNull();
    expect(centavosDoMercadoPago(Number.NaN)).toBeNull();
    expect(centavosDoMercadoPago(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("valor acima do inteiro seguro não é aceito, mesmo sem parte fracionária", () => {
    expect(centavosDoMercadoPago(1e15)).toBeNull();
  });
});

describe("PG3. ida e volta entre centavos e o valor do MP", () => {
  it("de 1 a 200.000 centavos, converter e voltar dá o mesmo número", () => {
    for (let c = 1; c <= 200_000; c++) {
      const reais = centavosParaMercadoPago(c);
      if (centavosDoMercadoPago(reais) !== c) {
        throw new Error(`ida e volta falhou em ${c} centavos`);
      }
    }
  });

  it("valor em centavos inválido (zero, negativo, fracionário) lança RangeError", () => {
    expect(() => centavosParaMercadoPago(0)).toThrow(RangeError);
    expect(() => centavosParaMercadoPago(-1)).toThrow(RangeError);
    expect(() => centavosParaMercadoPago(1.5)).toThrow(RangeError);
  });
});

describe("PG4. avaliarPagamento: cada campo trocado, um por vez, sobre um pagamento certo", () => {
  it("o pagamento certo confirma", () => {
    expect(avaliarPagamento(ESPERADO, CERTO)).toEqual({ tipo: "confirmar" });
  });

  it("referência diferente: ignora pelo código referencia (nunca devolve)", () => {
    expect(
      avaliarPagamento(ESPERADO, comCampo({ referencia: "OutraReferenciaQualquer1" })),
    ).toEqual({ tipo: "ignorar", codigo: "referencia" });
  });

  it("recebedor diferente: ignora pelo código recebedor (nunca devolve)", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ recebedor: "999999" }))).toEqual({
      tipo: "ignorar",
      codigo: "recebedor",
    });
  });

  it("ambiente diferente: ignora pelo código ambiente (nunca devolve)", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ ambiente: "teste" }))).toEqual({
      tipo: "ignorar",
      codigo: "ambiente",
    });
  });

  it("moeda diferente de BRL: devolve pelo valor_diferente", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ moeda: "USD" }))).toEqual({
      tipo: "devolver",
      motivo: "valor_diferente",
    });
  });

  it("valor um centavo a menos ou a mais: devolve pelo valor_diferente", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ valorCentavos: 7999 }))).toEqual({
      tipo: "devolver",
      motivo: "valor_diferente",
    });
    expect(avaliarPagamento(ESPERADO, comCampo({ valorCentavos: 8001 }))).toEqual({
      tipo: "devolver",
      motivo: "valor_diferente",
    });
  });

  it("situação ainda não decidida (pending, in_process, authorized): aguarda", () => {
    for (const situacao of ["pending", "in_process", "authorized"] as const) {
      expect(avaliarPagamento(ESPERADO, comCampo({ situacao })), situacao).toEqual({
        tipo: "aguardar",
      });
    }
  });

  it("taxa e líquido não entram na decisão: mudar só eles não muda o resultado", () => {
    expect(
      avaliarPagamento(ESPERADO, comCampo({ taxaCentavos: null, liquidoCentavos: null })),
    ).toEqual({ tipo: "confirmar" });
  });
});

describe("PG5. valor de centavos perto do certo, nos dois sentidos", () => {
  it("R$ 80,00 esperado; pago 79,99 e 80,01: devolve nos dois casos", () => {
    const esperado: CobrancaEsperada = {
      ...ESPERADO,
      valorCentavos: centavosDoMercadoPago(80) ?? 0,
    };
    for (const pago of [79.99, 80.01]) {
      const valor = centavosDoMercadoPago(pago) ?? -1;
      expect(avaliarPagamento(esperado, comCampo({ valorCentavos: valor }))).toEqual({
        tipo: "devolver",
        motivo: "valor_diferente",
      });
    }
  });
});

describe("as 9 situações do Mercado Pago, com o pagamento certo", () => {
  const casos: ReadonlyArray<readonly [SituacaoMp, ReturnType<typeof avaliarPagamento>]> = [
    ["pending", { tipo: "aguardar" }],
    ["in_process", { tipo: "aguardar" }],
    ["authorized", { tipo: "aguardar" }],
    ["rejected", { tipo: "ignorar", codigo: "nao_aprovado" }],
    ["cancelled", { tipo: "ignorar", codigo: "nao_aprovado" }],
    ["refunded", { tipo: "registrar" }],
    ["charged_back", { tipo: "registrar" }],
    ["in_mediation", { tipo: "registrar" }],
    ["approved", { tipo: "confirmar" }],
  ];

  for (const [situacao, esperado] of casos) {
    it(`${situacao} dá ${esperado.tipo}`, () => {
      expect(avaliarPagamento(ESPERADO, comCampo({ situacao }))).toEqual(esperado);
    });
  }

  it("aprovado com devolução parcial: registra, sem confirmar", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ devolvidoCentavos: 1000 }))).toEqual({
      tipo: "registrar",
    });
  });

  it("aprovado com devolução de 0 centavo continua valendo: confirma", () => {
    expect(avaliarPagamento(ESPERADO, comCampo({ devolvidoCentavos: 0 }))).toEqual({
      tipo: "confirmar",
    });
  });
});

describe("precedência: a primeira regra que casa decide", () => {
  it("referência errada e valor errado juntos: ignora (não devolve)", () => {
    expect(
      avaliarPagamento(
        ESPERADO,
        comCampo({ referencia: "OutraReferenciaQualquer1", valorCentavos: 1 }),
      ),
    ).toEqual({ tipo: "ignorar", codigo: "referencia" });
  });

  it("conta errada e situação pending: ignora pela conta, não aguarda", () => {
    expect(
      avaliarPagamento(ESPERADO, comCampo({ recebedor: "999999", situacao: "pending" })),
    ).toEqual({ tipo: "ignorar", codigo: "recebedor" });
  });

  it("estornado com valor errado: registra (a situação vem antes do valor)", () => {
    expect(
      avaliarPagamento(ESPERADO, comCampo({ situacao: "refunded", valorCentavos: 1 })),
    ).toEqual({ tipo: "registrar" });
  });
});

describe("constantes da conferência", () => {
  it("a reserva dura 15 min, o Pix vale 45 min e a folga da liberação é 60 s", () => {
    expect(RESERVA_MIN).toBe(15);
    expect(VALIDADE_PIX_MIN).toBe(45);
    expect(FOLGA_LIBERAR_S).toBe(60);
  });

  it("os pontos da conferência são crescentes e o último é 1485 min (24 h 45 min)", () => {
    expect(CONFERENCIAS_MIN).toEqual([1, 3, 6, 10, 14, 15, 25, 35, 47, 165, 1485]);
    const pontos = [...CONFERENCIAS_MIN];
    for (let i = 1; i < pontos.length; i++) {
      expect(pontos[i]).toBeGreaterThan(pontos[i - 1] ?? Number.POSITIVE_INFINITY);
    }
  });
});

describe("PG1b. centavosDoMercadoPago nos degenerados (valor positivo sem centavo inteiro)", () => {
  it("valor menor que um centavo não vira 0 centavos: devolve null", () => {
    expect(centavosDoMercadoPago(0.0000001)).toBeNull();
    expect(centavosDoMercadoPago(0)).toBeNull();
  });
});
