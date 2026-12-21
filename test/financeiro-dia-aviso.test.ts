import { afterAll, beforeAll, beforeEach, describe, expect, it, type TestContext } from "vitest";
import { ErroFinanceiro } from "../src/db/financeiro.ts";
import { criarFinanceiroDia, type FinanceiroDia } from "../src/db/financeiro-dia.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  comoDonoAtor,
  fecharAmbiente,
  semearEmpresa,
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

/**
 * Semeia, em relação ao relógio do BANCO, um atendimento que começou `minAtras` minutos atrás
 * (negativo: começa daqui a tantos minutos). Se o instante não couber dentro do dia de hoje no
 * fuso da empresa (perto da meia-noite), o teste é pulado em vez de passar vazio.
 */
async function semearRelativo(ctx: TestContext, minAtras: number): Promise<string> {
  const { rows } = await a.dono.query<{
    ini: Date;
    fim: Date;
    dia: string;
    dia_fim: string;
    hoje: string;
  }>(
    `SELECT t AS ini, t + interval '10 minutes' AS fim,
            to_char(t AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia,
            to_char((t + interval '10 minutes') AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia_fim,
            to_char(now() AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS hoje
       FROM (SELECT date_trunc('minute', now() - make_interval(mins => $1::int)) AS t) x`,
    [minAtras],
  );
  const r = rows[0];
  if (r === undefined || r.dia !== r.hoje || r.dia_fim !== r.hoje) {
    ctx.skip();
    return "";
  }
  const { inserirAgendamento } = await import("./ajudantes/agenda.ts");
  return inserirAgendamento(a, {
    empresa: c.empresa,
    profissional: c.profissional,
    servico: c.servico,
    inicio: r.ini,
    fim: r.fim,
    cliente: "Maria da Silva",
    preco: 5000,
  });
}

/** Já começou hoje: 30 e 15 minutos atrás (relógio do banco). */
const jaComecou = (ctx: TestContext, i: 0 | 1 = 0) => semearRelativo(ctx, i === 0 ? 30 : 15);

async function marcarStatus(id: string, status: string) {
  await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
    cx.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [id, status]),
  );
}

describe("AV1 contarEsperandoRecebido", () => {
  it("conta os confirmados de hoje que já começaram e não foram recebidos", async (ctx) => {
    await jaComecou(ctx);
    await jaComecou(ctx, 1);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(2);
  });

  it("ignora os que ainda vão começar hoje", async (ctx) => {
    await jaComecou(ctx);
    await semearRelativo(ctx, -30);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
  });

  it("ignora os de ontem e os de amanhã", async () => {
    await semearAtendimento(a, c, { dia: diaDeHoje(-1), ini: "10:00", fim: "10:30" });
    await semearAtendimento(a, c, { dia: diaDeHoje(1), ini: "10:00", fim: "10:30" });
    expect(await dia.contarEsperandoRecebido(quem)).toBe(0);
  });

  it("ignora os já recebidos; desfazer o recebimento volta a contar", async (ctx) => {
    const ag = await jaComecou(ctx);
    await jaComecou(ctx, 1);
    const r = await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" });
    expect(r.ok).toBe(true);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
    if (r.ok) {
      await fin.desfazer(quem, r.lancamentoId);
    }
    expect(await dia.contarEsperandoRecebido(quem)).toBe(2);
  });

  it("ignora os cancelados", async (ctx) => {
    const ag = await jaComecou(ctx);
    await marcarStatus(ag, "cancelado");
    expect(await dia.contarEsperandoRecebido(quem)).toBe(0);
  });

  it("ignora os de teste (simulador)", async (ctx) => {
    const ag = await jaComecou(ctx);
    await jaComecou(ctx, 1);
    teste.add(ag);
    expect(await dia.contarEsperandoRecebido(quem)).toBe(1);
  });

  it("não conta os de outra empresa", async (ctx) => {
    await jaComecou(ctx);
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
