import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroFinanceiro } from "../src/db/financeiro.ts";
import { criarFinanceiroDia, type FinanceiroDia } from "../src/db/financeiro-dia.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  comoDonoAtor,
  fecharAmbiente,
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import {
  cenarioFinanceiro,
  diaDeHoje,
  donoDe,
  semearAtendimento,
  servicosDe,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5b-2: `contarEsperandoRecebido`, a contagem do aviso do painel principal. */

let a: Ambiente;
let c: Cenario;
let fin: ReturnType<typeof servicosDe>["fin"];
let quem: ReturnType<typeof donoDe>;
let teste: Set<string>;
let dia: FinanceiroDia;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  const semana = Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((d) => [d, [["00:00", "23:59"]] as const]),
  );
  c = await cenarioFinanceiro(a, { semana });
  ({ fin } = servicosDe(a));
  quem = donoDe(a, c.empresa);
  teste = new Set();
  dia = criarFinanceiroDia({
    comEmpresa: a.comEmpresa,
    agendamentosDeTeste: async (_empresa, ids) => new Set(ids.filter((id) => teste.has(id))),
  });
});

/** Já começou hoje: das 00:xx em diante (o relógio de São Paulo de hoje já passou da meia-noite). */
const jaComecou = (ini: string, fim: string) => semearAtendimento(a, c, { ini, fim });

async function marcarStatus(id: string, status: string) {
  await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
    cx.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [id, status]),
  );
}

describe("AV1 contarEsperandoRecebido", () => {
  it("conta os confirmados de hoje que já começaram e não foram recebidos", async () => {
    await jaComecou("00:00", "00:10");
    await jaComecou("00:10", "00:20");
    expect(await dia.contarEsperandoRecebido(quem)).toBe(2);
  });

  it("ignora os que ainda vão começar hoje", async () => {
    await jaComecou("00:00", "00:10");
    const daqui10min = new Date(Math.ceil((Date.now() + 10 * 60_000) / 60_000) * 60_000);
    const hojeAindaPorVir = daqui10min.getTime() < sp(diaDeHoje(1), "00:00").getTime();
    if (hojeAindaPorVir) {
      const { inserirAgendamento } = await import("./ajudantes/agenda.ts");
      await inserirAgendamento(a, {
        empresa: c.empresa,
        profissional: c.profissional,
        servico: c.servico,
        inicio: daqui10min,
        fim: new Date(daqui10min.getTime() + 15 * 60_000),
      });
    }
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
  });

  it("ignora os de ontem e os de amanhã", async () => {
    await semearAtendimento(a, c, { dia: diaDeHoje(-1), ini: "10:00", fim: "10:30" });
    await semearAtendimento(a, c, { dia: diaDeHoje(1), ini: "10:00", fim: "10:30" });
    expect(await dia.contarEsperandoRecebido(quem)).toBe(0);
  });

  it("ignora os já recebidos; desfazer o recebimento volta a contar", async () => {
    const ag = await jaComecou("00:00", "00:10");
    await jaComecou("00:10", "00:20");
    const r = await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" });
    expect(r.ok).toBe(true);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
    if (r.ok) {
      await fin.desfazer(quem, r.lancamentoId);
    }
    expect(await dia.contarEsperandoRecebido(quem)).toBe(2);
  });

  it("ignora os cancelados", async () => {
    const ag = await jaComecou("00:00", "00:10");
    await marcarStatus(ag, "cancelado");
    expect(await dia.contarEsperandoRecebido(quem)).toBe(0);
  });

  it("ignora os de teste (simulador)", async () => {
    const ag = await jaComecou("00:00", "00:10");
    await jaComecou("00:10", "00:20");
    teste.add(ag);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
  });

  it("não conta os de outra empresa", async () => {
    await jaComecou("00:00", "00:10");
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await dia.contarEsperandoRecebido(donoDe(a, outra))).toBe(0);
  });

  it("funcionário e admin sem empresa: sem_acesso antes de qualquer consulta", async () => {
    let chamadas = 0;
    const d = criarFinanceiroDia({
      comEmpresa: (...args) => {
        chamadas += 1;
        return a.comEmpresa(...args);
      },
    });
    await expect(
      d.contarEsperandoRecebido({ contaId: a.ator, papel: "funcionario", empresaId: c.empresa }),
    ).rejects.toMatchObject({ codigo: "sem_acesso" });
    await expect(
      d.contarEsperandoRecebido({ contaId: a.ator, papel: "admin_axiordos", empresaId: null }),
    ).rejects.toBeInstanceOf(ErroFinanceiro);
    expect(chamadas).toBe(0);
  });
});
