import { describe, expect, it } from "vitest";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import { ErroMercadoPago } from "../src/pagamento/provedor.ts";
import { codigoParaLog } from "../src/web/codigo-log.ts";

/**
 * C6 (S-d): o log das rotas do pagamento leva só um código fixo. O código é `erro.codigo` (de
 * ErroPagamentos e ErroMercadoPago) ou, na falta, o SQLSTATE em `erro.code`; senão `erro_interno`. A
 * mensagem do erro nunca é lida.
 */

describe("C6 (S-d). código do erro para o log", () => {
  it("erro de pagamento: o código dele (ErroPagamentos e ErroMercadoPago)", () => {
    expect(codigoParaLog(new ErroPagamentos("dado_incoerente"))).toBe("dado_incoerente");
    expect(codigoParaLog(new ErroMercadoPago("recusado"))).toBe("recusado");
  });

  it("sem `codigo`: o SQLSTATE de `code`", () => {
    expect(codigoParaLog(Object.assign(new Error("qualquer coisa"), { code: "23505" }))).toBe(
      "23505",
    );
  });

  it("código inválido cai para `code`; sem nenhum dos dois: erro_interno", () => {
    expect(codigoParaLog({ codigo: "com espaço", code: "40P01" })).toBe("40P01");
    expect(codigoParaLog({ codigo: "com espaço" })).toBe("erro_interno");
    expect(codigoParaLog(new Error("sem código"))).toBe("erro_interno");
  });

  it("só texto de letras, números e sublinhado, de 1 a 40 caracteres", () => {
    expect(codigoParaLog({ codigo: "a".repeat(40) })).toBe("a".repeat(40));
    expect(codigoParaLog({ codigo: "a".repeat(41) })).toBe("erro_interno");
    expect(codigoParaLog({ codigo: "" })).toBe("erro_interno");
    expect(codigoParaLog({ codigo: "acentuação" })).toBe("erro_interno");
    expect(codigoParaLog({ codigo: "x-y" })).toBe("erro_interno");
    expect(codigoParaLog({ codigo: "x\ny" })).toBe("erro_interno");
    expect(codigoParaLog({ codigo: "ok_123" })).toBe("ok_123");
  });

  it("o texto da mensagem nunca sai: um erro que traz dado no `message` não é lido", () => {
    const traz = Object.defineProperty(new Error("CPF 123.456"), "message", {
      get() {
        throw new Error("a mensagem não deve ser lida");
      },
    });
    expect(codigoParaLog(traz)).toBe("erro_interno");
  });

  it("valores que não são erro: erro_interno, sem lançar", () => {
    expect(codigoParaLog(null)).toBe("erro_interno");
    expect(codigoParaLog(undefined)).toBe("erro_interno");
    expect(codigoParaLog(42)).toBe("erro_interno");
    expect(codigoParaLog("texto")).toBe("erro_interno");
  });
});
