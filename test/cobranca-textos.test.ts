import { describe, expect, it } from "vitest";
import { formatarReais } from "../src/dominio/dinheiro.ts";
import {
  diaPorExtenso,
  linhaDePagamento,
  MARCA_DO_LINK,
  type ReservaParaTexto,
  TEXTO_CONFERINDO_PAGAMENTO,
  TEXTO_SEM_ENDERECO,
  textoDaReserva,
} from "../src/secretaria/cobranca.ts";

/**
 * Textos da cobrança na conversa (B1, PR C2, etapa 1). Puros: nada de banco. Os valores esperados
 * são os do briefing, literais, para o texto não mudar sem ser visto.
 */

const RESERVA: ReservaParaTexto = {
  reservaRotulo: "15:20",
  servicoNome: "Corte",
  dia: "2027-02-13",
  hora: "10:00",
  valorCentavos: 8000,
};
const ENDERECO = "https://p.ex/pagamento/abc";

describe("diaPorExtenso: o dia da semana e dd/mm, sem fuso", () => {
  it.each([
    ["2027-02-07", "domingo 07/02"],
    ["2027-02-08", "segunda 08/02"],
    ["2027-02-09", "terça 09/02"],
    ["2027-02-10", "quarta 10/02"],
    ["2027-02-11", "quinta 11/02"],
    ["2027-02-12", "sexta 12/02"],
    ["2027-02-13", "sábado 13/02"],
    ["2027-02-14", "domingo 14/02"],
    ["2027-03-01", "segunda 01/03"],
    ["2027-03-02", "terça 02/03"],
    ["2027-12-31", "sexta 31/12"],
  ])("%s vira %s", (dia, esperado) => {
    expect(diaPorExtenso(dia)).toBe(esperado);
  });

  it("data que não é AAAA-MM-DD é recusada com código fixo", () => {
    expect(() => diaPorExtenso("13/02/2027")).toThrow(RangeError);
    expect(() => diaPorExtenso("")).toThrow("dia_invalido");
  });
});

describe("textoDaReserva: o texto que o sistema manda depois do 'sim'", () => {
  it("informal, com endereço", () => {
    expect(textoDaReserva("informal", RESERVA, { endereco: ENDERECO, outraVencida: false })).toBe(
      "Reservei para você até 15:20: Corte, sábado 13/02 às 10:00. O horário só fica confirmado depois do pagamento de R$ 80,00: https://p.ex/pagamento/abc",
    );
  });

  it("formal, com endereço", () => {
    expect(textoDaReserva("formal", RESERVA, { endereco: ENDERECO, outraVencida: false })).toBe(
      "Sua reserva está feita até 15:20: Corte, sábado 13/02 às 10:00. O horário só fica confirmado depois do pagamento de R$ 80,00: https://p.ex/pagamento/abc",
    );
  });

  it("com outra reserva vencida: acrescenta a linha 'Pague só por este link.'", () => {
    expect(textoDaReserva("informal", RESERVA, { endereco: ENDERECO, outraVencida: true })).toBe(
      "Reservei para você até 15:20: Corte, sábado 13/02 às 10:00. O horário só fica confirmado depois do pagamento de R$ 80,00: https://p.ex/pagamento/abc\nPague só por este link.",
    );
  });

  it("conversa de teste (endereco null): diz que é teste e nunca leva 'Pague só', mesmo com outra vencida", () => {
    expect(textoDaReserva("formal", RESERVA, { endereco: null, outraVencida: true })).toBe(
      "Sua reserva está feita até 15:20: Corte, sábado 13/02 às 10:00. O horário só fica confirmado depois do pagamento de R$ 80,00. Este é um teste: nenhuma cobrança foi aberta.",
    );
  });

  it("o endereço é a última coisa da linha, sem ponto colado", () => {
    const linha = textoDaReserva("informal", RESERVA, { endereco: ENDERECO, outraVencida: false });
    expect(linha.endsWith(`: ${ENDERECO}`)).toBe(true);
    expect(linha).not.toContain(`${ENDERECO}.`);
  });

  it("o valor sai com formatarReais, com ponto de milhar quando passa de mil reais", () => {
    const cara = { ...RESERVA, valorCentavos: 123456 };
    expect(textoDaReserva("informal", cara, { endereco: ENDERECO, outraVencida: false })).toContain(
      `pagamento de ${formatarReais(123456)}:`,
    );
    expect(formatarReais(123456)).toBe("R$ 1.234,56");
  });

  it("nenhum texto da cobrança leva travessão", () => {
    for (const tom of ["formal", "informal"] as const) {
      const texto = textoDaReserva(tom, RESERVA, { endereco: ENDERECO, outraVencida: true });
      expect(texto).not.toMatch(/[—–]/u);
    }
    expect(linhaDePagamento(RESERVA, ENDERECO)).not.toMatch(/[—–]/u);
  });
});

describe("linhaDePagamento: a linha que vai junto da resposta", () => {
  it("texto exato", () => {
    expect(linhaDePagamento(RESERVA, ENDERECO)).toBe(
      "Para pagar Corte, sábado 13/02 às 10:00, até 15:20: https://p.ex/pagamento/abc",
    );
  });
});

describe("textos fixos da conversa", () => {
  it("TEXTO_CONFERINDO_PAGAMENTO e TEXTO_SEM_ENDERECO exatos", () => {
    expect(TEXTO_CONFERINDO_PAGAMENTO).toBe(
      "Estou conferindo o pagamento. A página do link mostra a situação.",
    );
    expect(TEXTO_SEM_ENDERECO).toBe(
      "Não tenho esse endereço por aqui. Posso ajudar com serviços, horários e agendamentos.",
    );
  });

  it("a marca do histórico é a que o modelo vê no lugar do link", () => {
    expect(MARCA_DO_LINK).toBe("(link enviado pelo sistema)");
  });
});
