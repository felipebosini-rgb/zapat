import { describe, expect, it } from "vitest";
import {
  conferirFoto,
  contaDoDesconto,
  DESCRICAO_ORCAMENTO_MAX,
  descontoMaximoEfetivo,
  descontoPrecisaDoDono,
  FOTO_TAMANHO_MAX_BYTES,
  lerDescontoMaximo,
  lerDescricao,
  lerLimiteDono,
  lerMotivoCancelamento,
  lerPercentual,
  lerPerguntas,
  lerRespostaDaPergunta,
  lerValidadeDias,
  lerValorCentavos,
  MOTIVO_CANCELAMENTO_MAX,
  PERGUNTA_ORCAMENTO_MAX,
  PERGUNTAS_POR_SERVICO_MAX,
  RESPOSTA_ORCAMENTO_MAX,
  rotuloDoPreco,
  textoNaoOrcar,
  textoValorAprovado,
  tipoDeImagem,
  VALOR_ORCAMENTO_MAX_CENTAVOS,
} from "../src/dominio/orcamentos.ts";
import { jpegDe, pngDe, webpDe } from "./ajudantes/orcamentos.ts";

describe("OA24: a conta do desconto (R4, R13, R18)", () => {
  it("R$ 49,99 com 7 % dá desconto de 349 e valor de 4650: o piso é a favor do negócio", () => {
    expect(contaDoDesconto(4999, 7)).toEqual({ descontoCentavos: 349, valorCentavos: 4650 });
  });

  it("R$ 1.000.000,00 com 100 % não estoura e zera o valor", () => {
    expect(contaDoDesconto(100_000_000, 100)).toEqual({
      descontoCentavos: 100_000_000,
      valorCentavos: 0,
    });
  });

  it("R$ 1.000.000,00 com 99 % usa inteiros grandes sem perder um centavo", () => {
    expect(contaDoDesconto(100_000_000, 99)).toEqual({
      descontoCentavos: 99_000_000,
      valorCentavos: 1_000_000,
    });
  });

  it("0 % não muda o preço; 1 centavo com 99 % não dá desconto algum (piso)", () => {
    expect(contaDoDesconto(5000, 0)).toEqual({ descontoCentavos: 0, valorCentavos: 5000 });
    expect(contaDoDesconto(1, 99)).toEqual({ descontoCentavos: 0, valorCentavos: 1 });
  });

  it("para todo preço e percentual, desconto + valor = preço e o desconto nunca passa do exato", () => {
    for (const preco of [0, 1, 99, 100, 101, 4999, 5000, 12_345, 99_999_999, 100_000_000]) {
      for (const pct of [0, 1, 3, 7, 10, 33, 50, 99, 100]) {
        const r = contaDoDesconto(preco, pct);
        expect(r.descontoCentavos + r.valorCentavos).toBe(preco);
        // desconto <= preco * pct / 100 (sem ponto flutuante): 100 * desconto <= preco * pct
        expect(BigInt(r.descontoCentavos) * 100n <= BigInt(preco) * BigInt(pct)).toBe(true);
        // e é o maior inteiro assim
        expect(BigInt(r.descontoCentavos + 1) * 100n > BigInt(preco) * BigInt(pct)).toBe(true);
      }
    }
  });

  it("recusa preço e percentual fora da faixa (falha fechada)", () => {
    expect(() => contaDoDesconto(-1, 10)).toThrow(RangeError);
    expect(() => contaDoDesconto(100_000_001, 10)).toThrow(RangeError);
    expect(() => contaDoDesconto(1.5, 10)).toThrow(RangeError);
    expect(() => contaDoDesconto(Number.NaN, 10)).toThrow(RangeError);
    expect(() => contaDoDesconto(5000, -1)).toThrow(RangeError);
    expect(() => contaDoDesconto(5000, 101)).toThrow(RangeError);
    expect(() => contaDoDesconto(5000, 7.5)).toThrow(RangeError);
  });

  it("desconto máximo efetivo: o do serviço, senão o da empresa, senão 0", () => {
    expect(descontoMaximoEfetivo(5, 10)).toBe(5);
    expect(descontoMaximoEfetivo(0, 10)).toBe(0);
    expect(descontoMaximoEfetivo(null, 10)).toBe(10);
    expect(descontoMaximoEfetivo(undefined, null)).toBe(0);
  });

  it("precisa do dono: acima do máximo, ou acima do limite mesmo dentro do máximo", () => {
    expect(descontoPrecisaDoDono(10, 4500, 10, null)).toBe(false);
    expect(descontoPrecisaDoDono(11, 4450, 10, null)).toBe(true);
    expect(descontoPrecisaDoDono(10, 30_001, 10, 30_000)).toBe(true);
    expect(descontoPrecisaDoDono(10, 30_000, 10, 30_000)).toBe(false);
    expect(descontoPrecisaDoDono(1, 100, 0, null)).toBe(true);
  });
});

describe("OA24: leitura de entradas", () => {
  it("percentual pedido: inteiro de 1 a 100", () => {
    expect(lerPercentual(1)).toBe(1);
    expect(lerPercentual(100)).toBe(100);
    for (const ruim of [
      0,
      101,
      -5,
      7.5,
      "10",
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(lerPercentual(ruim)).toBeNull();
    }
  });

  it("desconto máximo: inteiro de 0 a 100", () => {
    expect(lerDescontoMaximo(0)).toBe(0);
    expect(lerDescontoMaximo(100)).toBe(100);
    for (const ruim of [-1, 101, 2.5, "5", null, undefined]) {
      expect(lerDescontoMaximo(ruim)).toBeNull();
    }
  });

  it("validade: dias inteiros de 1 a 90", () => {
    expect(lerValidadeDias(1)).toBe(1);
    expect(lerValidadeDias(90)).toBe(90);
    for (const ruim of [0, 91, -1, 7.5, "7", null, undefined]) {
      expect(lerValidadeDias(ruim)).toBeNull();
    }
  });

  it("valor: centavos inteiros de 0 a R$ 1.000.000,00", () => {
    expect(lerValorCentavos(0)).toBe(0);
    expect(lerValorCentavos(VALOR_ORCAMENTO_MAX_CENTAVOS)).toBe(100_000_000);
    for (const ruim of [-1, 100_000_001, 10.5, "100", null, undefined, Number.NaN, 2 ** 53]) {
      expect(lerValorCentavos(ruim)).toBeNull();
    }
  });

  it("limite do dono: null é sem limite; número válido passa; o resto é inválido (undefined)", () => {
    expect(lerLimiteDono(null)).toBeNull();
    expect(lerLimiteDono(30_000)).toBe(30_000);
    expect(lerLimiteDono(0)).toBe(0);
    expect(lerLimiteDono(-1)).toBeUndefined();
    expect(lerLimiteDono("30000")).toBeUndefined();
    expect(lerLimiteDono(undefined)).toBeUndefined();
  });

  it("descrição: de 1 a 1.000 letras, sem caractere de controle, quebra de linha vale", () => {
    expect(lerDescricao("Quero mechas")).toBe("Quero mechas");
    expect(lerDescricao("linha 1\nlinha 2")).toBe("linha 1\nlinha 2");
    expect(lerDescricao("a".repeat(DESCRICAO_ORCAMENTO_MAX))).not.toBeNull();
    expect(lerDescricao("a".repeat(DESCRICAO_ORCAMENTO_MAX + 1))).toBeNull();
    expect(lerDescricao("")).toBeNull();
    expect(lerDescricao("   ")).toBeNull();
    expect(lerDescricao("a\u0000b")).toBeNull();
    expect(lerDescricao(42)).toBeNull();
  });

  it("resposta de pergunta: de 1 a 500 letras", () => {
    expect(lerRespostaDaPergunta("Loiro")).toBe("Loiro");
    expect(lerRespostaDaPergunta("a".repeat(RESPOSTA_ORCAMENTO_MAX))).not.toBeNull();
    expect(lerRespostaDaPergunta("a".repeat(RESPOSTA_ORCAMENTO_MAX + 1))).toBeNull();
    expect(lerRespostaDaPergunta("")).toBeNull();
    expect(lerRespostaDaPergunta(null)).toBeNull();
  });

  it("motivo do dono: opcional, vazio vira null, até 300 letras, inválido é undefined", () => {
    expect(lerMotivoCancelamento(undefined)).toBeNull();
    expect(lerMotivoCancelamento(null)).toBeNull();
    expect(lerMotivoCancelamento("   ")).toBeNull();
    expect(lerMotivoCancelamento("Sem agenda")).toBe("Sem agenda");
    expect(lerMotivoCancelamento("a".repeat(MOTIVO_CANCELAMENTO_MAX))).not.toBeUndefined();
    expect(lerMotivoCancelamento("a".repeat(MOTIVO_CANCELAMENTO_MAX + 1))).toBeUndefined();
    expect(lerMotivoCancelamento(7)).toBeUndefined();
  });

  it("perguntas: até 5, de 1 a 200 letras; vazias saem; inválida derruba tudo", () => {
    expect(lerPerguntas(["Qual a cor?", "  ", "Tem química?"])).toEqual([
      "Qual a cor?",
      "Tem química?",
    ]);
    expect(lerPerguntas([])).toEqual([]);
    expect(
      lerPerguntas(Array.from({ length: PERGUNTAS_POR_SERVICO_MAX }, (_, i) => `P${i}`)),
    ).toHaveLength(5);
    expect(lerPerguntas(Array.from({ length: 6 }, (_, i) => `P${i}`))).toBeNull();
    expect(lerPerguntas(["a".repeat(PERGUNTA_ORCAMENTO_MAX + 1)])).toBeNull();
    expect(lerPerguntas(["ok", 3])).toBeNull();
    expect(lerPerguntas("não é lista")).toBeNull();
    expect(lerPerguntas(["a\u0007b"])).toBeNull();
  });
});

describe("OA24: tipo da imagem pelo conteúdo", () => {
  it("reconhece JPEG, PNG e WebP pelos primeiros bytes", () => {
    expect(tipoDeImagem(jpegDe())).toBe("image/jpeg");
    expect(tipoDeImagem(pngDe())).toBe("image/png");
    expect(tipoDeImagem(webpDe())).toBe("image/webp");
  });

  it("recusa GIF, texto, PDF, SVG e bytes soltos, mesmo com cara de imagem no nome", () => {
    const enc = new TextEncoder();
    for (const ruim of [
      enc.encode("GIF89a......"),
      enc.encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      enc.encode("%PDF-1.7"),
      enc.encode("texto qualquer"),
      new Uint8Array([0xff, 0xd8]),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      new Uint8Array(0),
    ]) {
      expect(tipoDeImagem(ruim)).toBeNull();
    }
  });

  it("RIFF sem WEBP (WAV, AVI) não é imagem", () => {
    const wav = new Uint8Array(32);
    wav.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45], 0);
    expect(tipoDeImagem(wav)).toBeNull();
  });

  it("conferirFoto: vazia, grande demais (5 MB + 1), tipo inválido e válida", () => {
    expect(conferirFoto(new Uint8Array(0))).toEqual({ ok: false, motivo: "vazia" });
    expect(conferirFoto(pngDe(FOTO_TAMANHO_MAX_BYTES + 1))).toEqual({
      ok: false,
      motivo: "grande",
    });
    expect(conferirFoto(pngDe(FOTO_TAMANHO_MAX_BYTES))).toEqual({
      ok: true,
      tipoMime: "image/png",
    });
    expect(conferirFoto(new TextEncoder().encode("não sou imagem"))).toEqual({
      ok: false,
      motivo: "tipo_invalido",
    });
    expect(conferirFoto(jpegDe(10))).toEqual({ ok: true, tipoMime: "image/jpeg" });
  });
});

describe("OA24: textos fixos ao cliente", () => {
  it("valor aprovado: informal e formal, com valor, serviço e último dia", () => {
    const dados = { servico: "Mechas", valorCentavos: 123_456, ate: "24/12" };
    const informal = textoValorAprovado("informal", dados);
    const formal = textoValorAprovado("formal", dados);
    for (const t of [informal, formal]) {
      expect(t).toContain("R$ 1.234,56");
      expect(t).toContain("Mechas");
      expect(t).toContain("24/12");
    }
    expect(informal).not.toBe(formal);
    expect(informal.startsWith("Oi!")).toBe(true);
    expect(formal.startsWith("Olá.")).toBe(true);
  });

  it("pedido especial (sem serviço) fala do pedido, sem 'orçamento de null'", () => {
    const t = textoValorAprovado("informal", {
      servico: null,
      valorCentavos: 50_000,
      ate: "01/02",
    });
    expect(t).toContain("seu pedido");
    expect(t).not.toContain("null");
    expect(t).not.toContain("undefined");
  });

  it("não orçar: dois tons, sem número", () => {
    const informal = textoNaoOrcar("informal");
    const formal = textoNaoOrcar("formal");
    expect(informal).not.toBe(formal);
    expect(informal).not.toMatch(/\d/);
    expect(formal).not.toMatch(/\d/);
  });

  it("rótulo do preço: fixo, a partir de e sob orçamento (nunca o número interno)", () => {
    expect(rotuloDoPreco("fixo", 5000)).toBe("R$ 50,00");
    expect(rotuloDoPreco("a_partir_de", 18_000)).toBe("a partir de R$ 180,00");
    expect(rotuloDoPreco("sob_orcamento", 123_400)).toBeNull();
  });
});

/** Fatia 2.1c-1 (MP-Z1): desconto que zera o preço vai sempre ao dono (decisão 7, R18). */
describe("MP-Z1 desconto que zera o preço precisa do dono (fatia 2.1c-1)", () => {
  it.each([
    // [preço, percentual, máximo, limite, valor esperado, precisa do dono]
    [5000, 100, 100, null, 0, true],
    [0, 10, 100, null, 0, true],
    [100_000_000, 100, 100, null, 0, true],
    [100, 100, 100, null, 0, true],
    [199, 100, 100, null, 0, true],
    [5000, 100, 10, null, 0, true],
    [5000, 10, 100, null, 4500, false],
    [1, 99, 100, null, 1, false],
    [50, 99, 100, null, 1, false],
    [4999, 7, 100, null, 4650, false],
    [100_000_000, 99, 100, null, 1_000_000, false],
    [5000, 10, 10, 4000, 4500, true],
  ])(
    "preço %s, desconto %s, máximo %s, limite %s: dono (valor esperado na linha)",
    (preco, pct, maximo, limite, valor, dono) => {
      const conta = contaDoDesconto(preco, pct);
      expect(conta.valorCentavos).toBe(valor);
      expect(descontoPrecisaDoDono(pct, conta.valorCentavos, maximo, limite)).toBe(dono);
    },
  );

  it("direto: 10 % com valor 0 precisa do dono; com valor 1 não (mesmo sem limite)", () => {
    expect(descontoPrecisaDoDono(10, 0, 100, null)).toBe(true);
    expect(descontoPrecisaDoDono(10, 1, 100, null)).toBe(false);
  });
});
