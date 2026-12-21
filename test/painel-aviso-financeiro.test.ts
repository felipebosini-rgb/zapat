import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type TestContext,
  vi,
} from "vitest";
import { ErroFinanceiro } from "../src/db/financeiro.ts";

/**
 * Fatia 2.5b-2, etapa 4: o aviso do financeiro no início do painel ("N atendimentos de hoje já
 * aconteceram e esperam Recebido"). O serviço de contagem é embrulhado para contar as chamadas
 * (o funcionário nunca chega a chamá-lo) e para simular uma falha.
 */
const controle = vi.hoisted(() => ({ chamadas: 0, falhar: false }));

vi.mock("../src/db/financeiro-dia.ts", async (original) => {
  const real = await original<typeof import("../src/db/financeiro-dia.ts")>();
  return {
    ...real,
    contarEsperandoRecebido: (...args: Parameters<typeof real.contarEsperandoRecebido>) => {
      controle.chamadas += 1;
      if (controle.falhar) {
        return Promise.reject(new ErroFinanceiro("erro_interno", { cause: new Error("segredo") }));
      }
      return real.contarEsperandoRecebido(...args);
    },
  };
});

import { comoDonoAtor, inserirAgendamento } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  fecharAmbienteFinanceiroWeb,
  obter,
  palavraProibidaEm,
  recomecarFinanceiroWeb,
  textoVisivel,
} from "./ajudantes/financeiro-web.ts";

let f: AmbienteFinanceiroWeb;

beforeAll(async () => {
  f = await abrirAmbienteFinanceiroWeb();
});
afterAll(async () => {
  await fecharAmbienteFinanceiroWeb(f);
});
beforeEach(async () => {
  await recomecarFinanceiroWeb(f);
  controle.chamadas = 0;
  controle.falhar = false;
  // A empresa funciona o dia todo, para haver atendimento que já começou a qualquer hora do teste.
  await comoDonoAtor(f.w.db.dono, f.empresaA(), f.w.db.ator, async (cx) => {
    await cx.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [
      f.empresaA(),
    ]);
    for (let dia = 0; dia <= 6; dia += 1) {
      await cx.query(
        "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, '00:00', '23:59')",
        [f.empresaA(), dia],
      );
    }
  });
});

/**
 * Atendimento que começou 30 (`0`) ou 15 (`1`) minutos atrás, pelo relógio do BANCO. Se não couber
 * dentro do dia de hoje no fuso da empresa (perto da meia-noite), o teste é pulado.
 */
async function comecou(ctx: TestContext, i: 0 | 1 = 0): Promise<string> {
  const db = f.w.db;
  const { rows } = await db.dono.query<{ ini: Date; fim: Date; ok: boolean }>(
    `SELECT t AS ini, t + interval '10 minutes' AS fim,
            (t AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date AS ok
       FROM (SELECT date_trunc('minute', now() - make_interval(mins => $1::int)) AS t) x`,
    [i === 0 ? 30 : 15],
  );
  const r = rows[0];
  if (r === undefined || !r.ok) {
    ctx.skip();
    return "";
  }
  const c = f.cenario();
  return inserirAgendamento(db, {
    empresa: c.empresa,
    profissional: c.profissional,
    servico: c.servico,
    inicio: r.ini,
    fim: r.fim,
    cliente: "Maria da Silva",
    preco: 5000,
  });
}

describe("aviso do financeiro no /painel", () => {
  it("dono vê o aviso com 2, e o link leva ao financeiro", async (ctx) => {
    await comecou(ctx);
    await comecou(ctx, 1);
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain(
      "2 atendimentos de hoje já aconteceram e esperam Recebido. Abrir o financeiro",
    );
    expect(r.body).toContain('href="/painel/financeiro"');
    expect(palavraProibidaEm(textoVisivel(r.body))).toBeNull();
    expect(r.body).not.toContain("<script");
    expect(r.body).not.toContain('style="');
  });

  it("com 1 usa o singular", async (ctx) => {
    await comecou(ctx);
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain(
      "1 atendimento de hoje já aconteceu e espera Recebido.",
    );
  });

  it("some com 0 e depois que o atendimento é recebido", async (ctx) => {
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel")).body)).not.toContain("esperam Recebido");
    const ag = await comecou(ctx);
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain("espera Recebido");
    await f.fin.receberAtendimento(f.quem(), { agendamentoId: ag, forma: "pix" });
    expect(textoVisivel((await obter(s, "/painel")).body)).not.toContain("Recebido.");
  });

  it("funcionário nunca vê o aviso, e o serviço nem é chamado", async (ctx) => {
    await comecou(ctx);
    const s = await f.entrarComoFuncionario();
    controle.chamadas = 0;
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).not.toContain("Recebido");
    expect(controle.chamadas).toBe(0);
  });

  it("administrador atuando vê o aviso da empresa em que atua", async (ctx) => {
    await comecou(ctx);
    const { s } = await f.entrarComoAdmin();
    expect(textoVisivel((await obter(s, "/painel")).body)).toContain(
      "1 atendimento de hoje já aconteceu e espera Recebido.",
    );
  });

  it("falha do serviço: o painel responde 200 sem o aviso e o log leva só o tipo", async (ctx) => {
    await comecou(ctx);
    controle.falhar = true;
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).not.toContain("Recebido");
    const linhas = f.w.servidor.logs
      .texto()
      .split("\n")
      .filter((l) => l.includes("aviso do financeiro indisponível"));
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toContain('"level":40');
    expect(linhas[0]).toContain("ErroFinanceiro");
    expect(linhas[0]).not.toContain("segredo");
  });
});
