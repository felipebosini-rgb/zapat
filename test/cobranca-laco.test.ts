import { describe, expect, it } from "vitest";
import { desdeDasNovidades, type MensagemDaTranscricao } from "../src/secretaria/laco.ts";
import { blocoDeReservas } from "../src/secretaria/prompt.ts";

/**
 * Funções puras da cobrança no laço (B1, PR C2, etapa 2): o "desde" das novidades quando o turno anterior
 * só entregou o link (§6.7) e o bloco das reservas que esperam pagamento. Sem banco.
 */

const ANO = "2027-02-";
const hora = (minuto: number): Date =>
  new Date(`${ANO}01T10:${String(minuto).padStart(2, "0")}:00.000Z`);

/** Uma mensagem da transcrição: a ordem é a `seq`, e a hora é a do minuto dado. */
const msg = (seq: number, autor: "cliente" | "secretaria"): MensagemDaTranscricao => ({
  seq,
  autor,
  criadaEm: hora(seq),
});

describe("desdeDasNovidades: a hora do que o cliente já ouviu", () => {
  // Transcrição: 1 cliente, 2 secretária, 3 cliente (sim), 4 secretária (link), e o turno atual é o 5.
  const tudo: MensagemDaTranscricao[] = [
    msg(1, "cliente"),
    msg(2, "secretaria"),
    msg(3, "cliente"),
    msg(4, "secretaria"),
  ];

  it("sem link no fim: é a última mensagem do cliente antes do turno (o de sempre)", () => {
    expect(desdeDasNovidades(tudo, 5, false)).toEqual(hora(3));
  });

  it("com o link no fim: recua um grupo, para antes do 'sim' que o link respondeu", () => {
    expect(desdeDasNovidades(tudo, 5, true)).toEqual(hora(1));
  });

  it("o grupo é o das mensagens do cliente seguidas, sem mensagem da secretária entre elas", () => {
    const seguidas: MensagemDaTranscricao[] = [
      msg(1, "cliente"),
      msg(2, "secretaria"),
      msg(3, "cliente"),
      msg(4, "cliente"),
      msg(5, "secretaria"),
    ];
    // O grupo é 3 e 4 (o "sim" em duas mensagens): recua para antes do 3, que é a hora do 1.
    expect(desdeDasNovidades(seguidas, 6, true)).toEqual(hora(1));
  });

  it("link logo na primeira resposta, sem mensagem do cliente antes do grupo: null (tudo é novidade)", () => {
    const primeiro: MensagemDaTranscricao[] = [msg(1, "cliente"), msg(2, "secretaria")];
    expect(desdeDasNovidades(primeiro, 3, true)).toBeNull();
  });

  it("transcrição vazia: null, com ou sem link", () => {
    expect(desdeDasNovidades([], 1, false)).toBeNull();
    expect(desdeDasNovidades([], 1, true)).toBeNull();
  });
});

describe("blocoDeReservas: o bloco do sistema com as reservas que esperam pagamento", () => {
  it("sem reserva, não há bloco", () => {
    expect(blocoDeReservas([])).toBeNull();
  });

  it("uma reserva: o serviço, o dia, a hora e o até, sem endereço", () => {
    const bloco = blocoDeReservas([
      { servico: "Corte", dia: "2027-02-13", hora: "10:00", ate: "15:20" },
    ]);
    expect(bloco).toBe(
      "[atualização do sistema: reserva aguardando pagamento: Corte, sábado 13/02 às 10:00, até 15:20. O horário ainda não está confirmado. Se o cliente falar do pagamento, pedir o link ou desistir, use meus_agendamentos.]",
    );
    expect(bloco).not.toContain("https");
  });

  it("duas reservas: separadas por '; ', e o nome do serviço sai como o dono o escreveu (o bloco não é citado)", () => {
    const bloco = blocoDeReservas([
      { servico: 'Corte "premium"', dia: "2027-02-13", hora: "10:00", ate: "15:20" },
      { servico: "Barba", dia: "2027-02-14", hora: "11:00", ate: "15:21" },
    ]);
    expect(bloco).toContain("reserva aguardando pagamento: Corte");
    expect(bloco).toContain(
      'Corte "premium", sábado 13/02 às 10:00, até 15:20; Barba, domingo 14/02 às 11:00, até 15:21.',
    );
  });
});
