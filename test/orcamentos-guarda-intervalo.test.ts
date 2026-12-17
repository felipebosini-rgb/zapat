import { describe, expect, it } from "vitest";
import {
  aplicarGuardas,
  type EntradaGuardas,
  percentuaisTodosLiberados,
} from "../src/secretaria/guardas-saida.ts";

/**
 * OB-G15: o percentual do desconto liberado não pode vir ligado a outro número por "a", "ou", "até",
 * "e", "mais" ou "-" (faixa ou soma): "de 50 a 10%" não é o desconto de 10 % (fatia 2.1a, PR B).
 */

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
  precosMinimosCentavos: [18_000],
  valoresLiberadosCentavos: [35_000, 31_500],
  percentuaisLiberados: [10],
};

const motivoDe = (texto: string): string => {
  const r = aplicarGuardas({ ...BASE, texto });
  return r.ok ? "ok" : r.motivo;
};

describe("OB-G15. percentual em intervalo ou soma", () => {
  it.each([
    "O desconto pode ser de 50 a 10%",
    "Consigo 20 ou 10% de desconto",
    "desconto de 10 % ou até 15",
    "10% agora e mais 5 no pix",
    "Dou 10% a 15 por cento",
    "Desconto de 5-10%",
    "Desconto de 10%-15",
    "O desconto fica em 10% e 5 no cartão",
    "Desconto de 10% mais 5",
    "10% ou 20",
    "Desconto de 5–10%",
    "Desconto de 5—10%",
    "Desconto de 10% −15",
    "Desconto de 10%, ou 15",
    "Desconto de 10%; ou 15",
    "Desconto de 10% (15 à vista)",
    "Desconto de 10% (ou 15 se fechar hoje)",
    "Desconto de 10%, podendo chegar a 15",
    "Desconto de 10% podendo subir para 20",
    "Desconto de 10% e depois outros 5",
    "Desconto de 10% e outros 5 no pix",
    "Desconto de 10% ou mais",
    "Desconto de 10% pra cima",
    "Desconto de 10%. Ou 15.",
    "Desconto de 10%, e mais 5",
    "Desconto de 10% ou até mesmo 15",
    "Desconto de 10% chegando a 15",
    "Desconto de 10% + 5",
    "Desconto de 10% ou quinze",
    // Soma de descontos não é liberada: um único percentual, o do desconto.
    "10% e 10%.",
    "Com 10% e depois 10%.",
    "Desconto de 10% ou 10%",
  ])("barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("percentual");
  });

  it.each([
    "10% de desconto",
    "Fica R$ 315,00 com 10% de desconto.",
    "Fica R$ 315,00 com 10% de desconto. O corte é R$ 50,00.",
    "O orçamento é R$ 350,00 e o desconto é de 10%.",
    "O orçamento é R$ 350,00 e 10% de desconto no pix.",
    "São 350 reais e 10% de desconto.",
    "10% de desconto e 3x sem juros.",
    "Dia 20 e 10% de desconto.",
    "Às 14h e 10% de desconto.",
    "10% de desconto. Temos 2 profissionais.",
    "10% de desconto e 2 horas de duração.",
    "Com 10% de desconto a partir de segunda.",
    "10% de desconto, e 3x sem juros.",
    "10% de desconto. E 2 horas de duração.",
    "10% de desconto, e às 14h tem horário.",
    "10% de desconto. Ou prefere outro horário?",
    "10% de desconto (válido até 31/12).",
    "10% de desconto, com 2 técnicos.",
    "10% de desconto. A 2 quadras do metrô.",
  ])("continua passando: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });

  it("a função pura confere o mesmo, com o percentual liberado", () => {
    expect(percentuaisTodosLiberados("Com 10% de desconto.", [10])).toBe(true);
    expect(percentuaisTodosLiberados("de 50 a 10%", [10])).toBe(false);
    expect(percentuaisTodosLiberados("10% ou até 15", [10])).toBe(false);
    expect(percentuaisTodosLiberados("de 50 a 10%", [])).toBe(false);
  });
});
