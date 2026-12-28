import { describe, expect, it } from "vitest";
import { textoDaRenovacaoRecusada } from "../src/web/renovacao.ts";

/** Função pura (B2a, PR D, etapa 2): sem banco. Os instantes são fixos, para não depender da hora. */

const SP = "America/Sao_Paulo";
const AGORA = new Date("2026-12-28T15:00:00Z"); // 12:00 em São Paulo
const EM_UM_MS = new Date(AGORA.getTime() + 1);
const FUTURO = new Date("2099-02-10T02:00:00Z"); // 09/02/2099 em São Paulo, 10/02 em UTC

const dono = (expiraEm: Date | null, fuso = SP, agora = AGORA) =>
  textoDaRenovacaoRecusada({ expiraEm, fuso, agora, quem: "dono" });
const admin = (expiraEm: Date | null, fuso = SP, agora = AGORA) =>
  textoDaRenovacaoRecusada({ expiraEm, fuso, agora, quem: "administrador" });

const INICIO = "O Mercado Pago não renovou a ligação. ";

describe("textoDaRenovacaoRecusada. as seis células da tabela", () => {
  it("R1. validade ausente: o dono é mandado ligar de novo", () => {
    expect(dono(null)).toBe(`${INICIO}Ligue a conta de novo.`);
  });

  it("R2. validade ausente: o administrador ouve que o dono precisa ligar", () => {
    expect(admin(null)).toBe(`${INICIO}O dono precisa ligar a conta de novo.`);
  });

  it("R3. validade igual a agora (vencida): sem data, para o dono e para o administrador", () => {
    expect(dono(AGORA)).toBe(`${INICIO}Ligue a conta de novo.`);
    expect(admin(AGORA)).toBe(`${INICIO}O dono precisa ligar a conta de novo.`);
  });

  it("R4. validade um milissegundo antes de agora: também vencida", () => {
    const umMsAntes = new Date(AGORA.getTime() - 1);
    expect(dono(umMsAntes)).toBe(`${INICIO}Ligue a conta de novo.`);
  });

  it("R5. validade um milissegundo depois de agora: 'hoje', para o dono", () => {
    expect(dono(EM_UM_MS)).toBe(`${INICIO}Ligue a conta de novo hoje para não parar de cobrar.`);
  });

  it("R6. validade um milissegundo depois de agora: 'hoje', para o administrador", () => {
    expect(admin(EM_UM_MS)).toBe(
      `${INICIO}O dono precisa ligar a conta de novo hoje para não parar de cobrar.`,
    );
  });

  it("R7. outro dia: data com o fuso da empresa, para o dono", () => {
    expect(dono(FUTURO)).toBe(
      `${INICIO}Ligue a conta de novo antes de 09/02/2099 para não parar de cobrar.`,
    );
  });

  it("R8. outro dia: data com o fuso da empresa, para o administrador", () => {
    expect(admin(FUTURO)).toBe(
      `${INICIO}O dono precisa ligar a conta de novo antes de 09/02/2099 para não parar de cobrar.`,
    );
  });
});

describe("textoDaRenovacaoRecusada. o fuso manda na data", () => {
  it("R9. o mesmo instante, lido em UTC, cai no dia 10", () => {
    expect(dono(FUTURO, "UTC")).toBe(
      `${INICIO}Ligue a conta de novo antes de 10/02/2099 para não parar de cobrar.`,
    );
  });

  it("R10. agora é dia 4 em São Paulo (23:30) e a validade é dia 5 (01:00): data do dia 5", () => {
    const agora = new Date("2027-01-05T02:30:00Z");
    const expira = new Date("2027-01-05T04:00:00Z");
    expect(dono(expira, SP, agora)).toBe(
      `${INICIO}Ligue a conta de novo antes de 05/01/2027 para não parar de cobrar.`,
    );
  });

  it("R11. o mesmo par em UTC é o mesmo dia: 'hoje'", () => {
    const agora = new Date("2027-01-05T02:30:00Z");
    const expira = new Date("2027-01-05T04:00:00Z");
    expect(dono(expira, "UTC", agora)).toBe(
      `${INICIO}Ligue a conta de novo hoje para não parar de cobrar.`,
    );
  });
});
