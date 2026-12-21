import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sqlInicioMes } from "../src/db/financeiro-cadastros.ts";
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
  lancamentosDe,
  mesDe,
  servicosDe,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5b-2, serviço: chave do pedido em contas para pagar e começo da conta fixa. */

let a: Ambiente;
let c: Cenario;
let fin: ReturnType<typeof servicosDe>["fin"];
let cad: ReturnType<typeof servicosDe>["cad"];
let quem: ReturnType<typeof donoDe>;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioFinanceiro(a);
  ({ fin, cad } = servicosDe(a));
  quem = donoDe(a, c.empresa);
});

const PEDIDO = "0198f3a0-0000-7000-8000-0000000000a1";

const conta = (extra: Record<string, unknown> = {}) => ({
  descricao: "Conserto do ar",
  categoria: { padrao: "outras_saidas" as const },
  valorCentavos: 20000,
  vencimento: diaDeHoje(10),
  ...extra,
});

const fixa = (extra: Record<string, unknown> = {}) => ({
  nome: "Aluguel da sala",
  categoria: { padrao: "aluguel" as const },
  diaVencimento: 5,
  valorAproximadoCentavos: 150000,
  ...extra,
});

async function contarContas(empresa = c.empresa): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (cx) => {
    const { rows } = await cx.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM public.contas_avulsas",
    );
    return Number(rows[0]?.n);
  });
}

describe("PD1 chave do pedido em contas para pagar", () => {
  it("o mesmo pedido duas vezes: uma conta só e repetida com o mesmo id", async () => {
    const r1 = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    expect(r1.ok).toBe(true);
    expect(r1.ok && r1.repetida).toBeUndefined();
    const r2 = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    expect(r2).toEqual({ ok: true, id: r1.ok ? r1.id : "", repetida: true });
    expect(await contarContas()).toBe(1);
  });

  it("o pedido repetido com outro conteúdo mantém o primeiro (toque duplo, não duas contas)", async () => {
    const r1 = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    const r2 = await cad.criarContaAvulsa(
      quem,
      conta({ pedido: PEDIDO, descricao: "Outra", valorCentavos: 999 }),
    );
    expect(r2.ok && r2.id).toBe(r1.ok ? r1.id : "?");
    const [unica] = await cad.listarContasAvulsas(quem);
    expect(unica).toMatchObject({ descricao: "Conserto do ar", valorCentavos: 20000 });
  });

  it("dois envios simultâneos criam uma conta só", async () => {
    const rs = await Promise.all([
      cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO })),
      cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO })),
      cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO })),
    ]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(new Set(rs.map((r) => (r.ok ? r.id : ""))).size).toBe(1);
    expect(rs.filter((r) => r.ok && r.repetida === true)).toHaveLength(2);
    expect(await contarContas()).toBe(1);
  });

  it("pedido que não é UUID: motivo pedido, nada gravado", async () => {
    expect(await cad.criarContaAvulsa(quem, conta({ pedido: "abc" }))).toEqual({
      ok: false,
      motivo: "pedido",
    });
    expect(await contarContas()).toBe(0);
  });

  it("sem pedido continua criando (compatível), inclusive duas vezes", async () => {
    expect((await cad.criarContaAvulsa(quem, conta())).ok).toBe(true);
    expect((await cad.criarContaAvulsa(quem, conta())).ok).toBe(true);
    expect(await contarContas()).toBe(2);
  });

  it("o mesmo pedido em outra empresa não colide", async () => {
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const r1 = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    const r2 = await cad.criarContaAvulsa(donoDe(a, outra), conta({ pedido: PEDIDO }));
    expect(r1.ok && r1.repetida).toBeUndefined();
    expect(r2.ok && r2.repetida).toBeUndefined();
    expect(await contarContas()).toBe(1);
    expect(await contarContas(outra)).toBe(1);
  });

  it("recusa de outro motivo com pedido não grava nada e o pedido continua livre", async () => {
    expect(await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO, valorCentavos: 0 }))).toEqual({
      ok: false,
      motivo: "valor",
    });
    const r = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    expect(r.ok && r.repetida).toBeUndefined();
  });

  it("reenvio do mesmo pedido depois de parar o tipo do dono: repetida, mesmo id", async () => {
    const tipo = await cad.criarCategoria(quem, { tipo: "saiu", nome: "Manutenção" });
    expect(tipo.ok).toBe(true);
    const tipoId = tipo.ok ? tipo.id : "";
    const d = conta({ pedido: PEDIDO, categoria: { id: tipoId } });
    const r1 = await cad.criarContaAvulsa(quem, d);
    expect(r1.ok).toBe(true);
    const id = r1.ok ? r1.id : "";
    expect((await cad.ativarCategoria(quem, tipoId, false)).ok).toBe(true);
    expect(await cad.criarContaAvulsa(quem, d)).toEqual({ ok: true, id, repetida: true });
    // Outro pedido com o tipo parado segue recusado.
    expect(
      await cad.criarContaAvulsa(
        quem,
        conta({ pedido: "0198f3a0-0000-7000-8000-0000000000a3", categoria: { id: tipoId } }),
      ),
    ).toEqual({ ok: false, motivo: "categoria" });
    expect(await contarContas()).toBe(1);
  });

  it("editar ignora o pedido", async () => {
    const r = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    const id = r.ok ? r.id : "";
    const e = await cad.editarContaAvulsa(
      quem,
      id,
      conta({ pedido: "0198f3a0-0000-7000-8000-0000000000a2", valorCentavos: 30000 }),
    );
    expect(e).toEqual({ ok: true, id });
    const rep = await cad.criarContaAvulsa(quem, conta({ pedido: PEDIDO }));
    expect(rep).toEqual({ ok: true, id, repetida: true });
  });
});

describe("PD2 começo da conta fixa", () => {
  it("sem `comeca` e com `este_mes`, começa no mês corrente da empresa", async () => {
    const r1 = await cad.criarContaFixa(quem, fixa());
    const r2 = await cad.criarContaFixa(quem, fixa({ nome: "Luz", comeca: "este_mes" }));
    expect(r1.ok && r2.ok).toBe(true);
    const lista = await cad.listarContasFixas(quem);
    expect(lista.map((x) => x.inicioMes)).toEqual([`${mesDe()}-01`, `${mesDe()}-01`]);
  });

  it("`mes_que_vem` grava o dia 1 do mês seguinte", async () => {
    const r = await cad.criarContaFixa(quem, fixa({ comeca: "mes_que_vem" }));
    expect(r.ok).toBe(true);
    const [l] = await cad.listarContasFixas(quem);
    expect(l?.inicioMes).toBe(`${mesDe(1)}-01`);
  });

  it("vale o relógio e o fuso do banco, não o do servidor (fusos extremos)", async () => {
    for (const fuso of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Manaus"]) {
      const empresa = await semearEmpresa(a, { fuso });
      const q = donoDe(a, empresa);
      const r = await cad.criarContaFixa(q, fixa({ comeca: "mes_que_vem" }));
      expect(r.ok).toBe(true);
      const { rows } = await a.dono.query<{ mes: string }>(
        `SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE $1)
                          + interval '1 month', 'YYYY-MM-DD') AS mes`,
        [fuso],
      );
      expect((await cad.listarContasFixas(q))[0]?.inicioMes).toBe(rows[0]?.mes);
    }
  });

  it("virada de mês e de ano com instantes fixos (sqlInicioMes)", async () => {
    const casos: [string, string, string, string, string][] = [
      ["2027-01-01 00:30:00+00", "America/Sao_Paulo", "2026-12-01", "2027-01-01", "ano"],
      ["2026-12-31 22:00:00-03", "America/Sao_Paulo", "2026-12-01", "2027-01-01", "dezembro"],
      ["2026-07-01 02:00:00+00", "America/Sao_Paulo", "2026-06-01", "2026-07-01", "mês comum"],
    ];
    for (const [instante, fuso, este, queVem, rotulo] of casos) {
      const { rows } = await a.dono.query<{ este: string; que_vem: string }>(
        `SELECT to_char(${sqlInicioMes("$1::timestamptz", "false", "$2")}, 'YYYY-MM-DD') AS este,
                to_char(${sqlInicioMes("$1::timestamptz", "true", "$2")}, 'YYYY-MM-DD') AS que_vem`,
        [instante, fuso],
      );
      expect(rows[0], rotulo).toEqual({ este, que_vem: queVem });
    }
  });

  it("`comeca` inválido: motivo comeca, nada gravado", async () => {
    expect(await cad.criarContaFixa(quem, fixa({ comeca: "ano_que_vem" }))).toEqual({
      ok: false,
      motivo: "comeca",
    });
    expect(await cad.listarContasFixas(quem)).toEqual([]);
  });

  it("editar não aceita nem muda o começo", async () => {
    const r = await cad.criarContaFixa(quem, fixa({ comeca: "mes_que_vem" }));
    const id = r.ok ? r.id : "";
    const e = await cad.editarContaFixa(
      quem,
      id,
      fixa({ nome: "Aluguel novo", comeca: "este_mes" }),
    );
    expect(e.ok).toBe(true);
    const [l] = await cad.listarContasFixas(quem);
    expect(l).toMatchObject({ nome: "Aluguel novo", inicioMes: `${mesDe(1)}-01` });
  });

  it("com `mes_que_vem`, a conta não aparece neste mês e pagar este mês é conta_nao_comecou", async () => {
    const r = await cad.criarContaFixa(quem, fixa({ comeca: "mes_que_vem" }));
    const id = r.ok ? r.id : "";
    const balanco = await fin.balancoDoMes(quem);
    expect(balanco.fixas.porPagar).toEqual([]);
    expect(balanco.fixas.pagas).toEqual([]);
    expect(
      await fin.pagarContaFixa(quem, { contaFixaId: id, valorCentavos: 1000, forma: "pix" }),
    ).toEqual({ ok: false, motivo: "conta_nao_comecou" });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
    const doMesQueVem = await fin.balancoDoMes(quem, mesDe(1));
    expect(doMesQueVem.fixas.porPagar.map((x) => x.contaFixaId)).toEqual([id]);
  });
});
