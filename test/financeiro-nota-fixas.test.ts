import { describe, expect, it } from "vitest";
import { notaDasContasFixas } from "../src/web/rotas/financeiro.ts";

const vazio = { fixas: { pagas: [], porPagar: [] } } as never;
const comPorPagar = { fixas: { pagas: [], porPagar: [{}] } } as never;
const HOJE = "2026-12-21";

describe("nota das contas fixas no início do financeiro", () => {
  it("sem nenhuma conta fixa: pede para cadastrar", () => {
    expect(notaDasContasFixas(vazio, [], HOJE)).toBe("cadastre");
  });

  it("só contas paradas: pede para cadastrar", () => {
    expect(notaDasContasFixas(vazio, [{ ativa: false, inicioMes: "2026-12-01" }], HOJE)).toBe(
      "cadastre",
    );
  });

  it("a única conta ativa começa no mês que vem: avisa, sem pedir cadastro", () => {
    expect(notaDasContasFixas(vazio, [{ ativa: true, inicioMes: "2027-01-01" }], HOJE)).toBe(
      "comeca",
    );
  });

  it("conta parada deste mês e ativa do mês que vem: avisa que começa no mês que vem", () => {
    const fixas = [
      { ativa: false, inicioMes: "2026-11-01" },
      { ativa: true, inicioMes: "2027-01-01" },
    ];
    expect(notaDasContasFixas(vazio, fixas, HOJE)).toBe("comeca");
  });

  it("com conta neste mês: nenhuma nota", () => {
    expect(
      notaDasContasFixas(comPorPagar, [{ ativa: true, inicioMes: "2026-12-01" }], HOJE),
    ).toBeNull();
  });
});
