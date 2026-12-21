import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CANAIS_DE_AUDITORIA,
  canalDeAuditoriaAtual,
  comCanalDeAuditoria,
  ehCanalDeAuditoria,
} from "../src/db/canal-auditoria.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { criarPool } from "../src/db/pool.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import { parseEmpresaId } from "../src/dominio/empresa-id.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { urlAppTeste } from "./ajudantes/banco.ts";
import { lerComoConta, mundoDono } from "./ajudantes/modo-dono.ts";

/** Fatia 2.1b, canal da auditoria: DA21 e a conferência V1 (AsyncLocalStorage atravessa os await). */

const EMPRESA = parseEmpresaId("01a298ba-c20c-7383-9357-41c9b2c2c8a5");
const ATOR = parseContaId("01a298ba-c20c-7383-9357-41c9b2c2c8a6");

/** Um pool de mentira que só anota as consultas, para provar o que `comEmpresa` faz. */
function poolDeMentira(): { pool: pg.Pool; consultas: string[]; liberados: boolean[] } {
  const consultas: string[] = [];
  const liberados: boolean[] = [];
  const client = {
    query: async (texto: string, valores?: unknown[]) => {
      consultas.push(valores === undefined ? texto : `${texto} ${JSON.stringify(valores)}`);
      return { rows: [], rowCount: 0 };
    },
    release: (destruir?: boolean) => {
      liberados.push(destruir === true);
    },
  };
  return { pool: { connect: async () => client } as unknown as pg.Pool, consultas, liberados };
}

describe("DA21. o contexto do canal", () => {
  it("só existe o canal modo_dono; qualquer outro valor é recusado", () => {
    expect([...CANAIS_DE_AUDITORIA]).toEqual(["modo_dono"]);
    expect(ehCanalDeAuditoria("modo_dono")).toBe(true);
    for (const ruim of ["painel", "MODO_DONO", "", null, undefined, 1, {}]) {
      expect(ehCanalDeAuditoria(ruim), String(ruim)).toBe(false);
    }
    expect(() => comCanalDeAuditoria("painel" as never, async () => 1)).toThrow(RangeError);
  });

  it("sem contexto não há canal; dentro, o canal atravessa os await; ao sair, volta a não haver", async () => {
    expect(canalDeAuditoriaAtual()).toBeUndefined();
    const dentro = await comCanalDeAuditoria("modo_dono", async () => {
      await new Promise((r) => setTimeout(r, 5));
      await Promise.resolve();
      const depois = canalDeAuditoriaAtual();
      await new Promise((r) => setImmediate(r));
      return [depois, canalDeAuditoriaAtual()];
    });
    expect(dentro).toEqual(["modo_dono", "modo_dono"]);
    expect(canalDeAuditoriaAtual()).toBeUndefined();
  });

  it("um erro dentro do contexto não deixa o canal pendurado", async () => {
    await expect(
      comCanalDeAuditoria("modo_dono", async () => {
        throw new Error("falhou");
      }),
    ).rejects.toThrow("falhou");
    expect(canalDeAuditoriaAtual()).toBeUndefined();
  });

  it("sem contexto, comEmpresa faz exatamente as mesmas consultas de hoje", async () => {
    const { pool, consultas, liberados } = poolDeMentira();
    const comEmpresa = criarComEmpresa(pool);
    await comEmpresa(EMPRESA, async (tx) => {
      await tx.query("SELECT 1");
    });
    expect(consultas).toEqual([
      "BEGIN",
      `SELECT set_config('app.empresa_id', $1, true) ["${EMPRESA}"]`,
      "SELECT 1",
      "COMMIT",
      "RESET ALL",
    ]);
    consultas.length = 0;
    await comEmpresa(
      EMPRESA,
      async (tx) => {
        await tx.query("SELECT 1");
      },
      { atorId: ATOR },
    );
    expect(consultas).toEqual([
      "BEGIN",
      `SELECT set_config('app.empresa_id', $1, true) ["${EMPRESA}"]`,
      `SELECT set_config('app.ator_id', $1, true) ["${ATOR}"]`,
      "SELECT 1",
      "COMMIT",
      "RESET ALL",
    ]);
    expect(liberados).toEqual([false, false]);
  });

  it("com contexto, o único acréscimo é o set_config do canal, local à transação, depois do ator", async () => {
    const { pool, consultas } = poolDeMentira();
    const comEmpresa = criarComEmpresa(pool);
    await comCanalDeAuditoria("modo_dono", () =>
      comEmpresa(
        EMPRESA,
        async (tx) => {
          await tx.query("SELECT 1");
        },
        { atorId: ATOR },
      ),
    );
    expect(consultas).toEqual([
      "BEGIN",
      `SELECT set_config('app.empresa_id', $1, true) ["${EMPRESA}"]`,
      `SELECT set_config('app.ator_id', $1, true) ["${ATOR}"]`,
      `SELECT set_config('app.canal', $1, true) ["modo_dono"]`,
      "SELECT 1",
      "COMMIT",
      "RESET ALL",
    ]);
  });

  it("o canal é lido no momento da chamada: o contexto de quem chamou, não o de quem executa depois", async () => {
    const { pool, consultas } = poolDeMentira();
    const comEmpresa = criarComEmpresa(pool);
    const pendente = comEmpresa(EMPRESA, async () => undefined);
    await comCanalDeAuditoria("modo_dono", async () => undefined);
    await pendente;
    expect(consultas.some((q) => q.includes("app.canal"))).toBe(false);
  });
});

describe("V1. no banco de verdade, o canal não vaza", () => {
  let a: Ambiente;
  let pool1: pg.Pool;

  beforeAll(async () => {
    a = await abrirAmbiente(6);
    // Um pool de UMA conexão: a mesma conexão serve todas as transações, uma depois da outra.
    pool1 = criarPool(urlAppTeste(), 1);
  });
  afterAll(async () => {
    await pool1.end();
    await fecharAmbiente(a);
  });
  beforeEach(async () => {
    await limparTudo(a);
  });

  const lerCanal = (tx: {
    query: (t: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
  }) =>
    tx
      .query("SELECT nullif(current_setting('app.canal', true), '') AS canal")
      .then((r) => r.rows[0]?.canal ?? null);

  it("dentro da transação o banco enxerga o canal; na seguinte, na mesma conexão, não", async () => {
    const m = await mundoDono(a);
    const comEmpresa = criarComEmpresa(pool1);
    const com = await comCanalDeAuditoria("modo_dono", () =>
      comEmpresa(m.empresa, (tx) => lerCanal(tx)),
    );
    const sem = await comEmpresa(m.empresa, (tx) => lerCanal(tx));
    const outraVezCom = await comCanalDeAuditoria("modo_dono", () =>
      comEmpresa(m.empresa, (tx) => lerCanal(tx)),
    );
    const depois = await comEmpresa(m.empresa, (tx) => lerCanal(tx));
    expect([com, sem, outraVezCom, depois]).toEqual(["modo_dono", null, "modo_dono", null]);
  });

  it("transações simultâneas, umas com canal e outras sem, na mesma empresa, cada uma vê o seu", async () => {
    const m = await mundoDono(a);
    const comEmpresa = criarComEmpresa(a.pool);
    const rodadas = Array.from({ length: 40 }, (_, i) => i);
    const lidos = await Promise.all(
      rodadas.map(async (i) => {
        const comCanal = i % 2 === 0;
        const ler = () =>
          comEmpresa(m.empresa, async (tx) => {
            await tx.query("SELECT pg_sleep(0.005)");
            return lerCanal(tx);
          });
        const canal = await (comCanal ? comCanalDeAuditoria("modo_dono", ler) : ler());
        return { comCanal, canal };
      }),
    );
    for (const l of lidos) {
      expect(l.canal).toBe(l.comCanal ? "modo_dono" : null);
    }
  });

  it("a auditoria de cada linha leva o canal da transação que a gravou, mesmo em paralelo", async () => {
    const m = await mundoDono(a);
    const comEmpresa = criarComEmpresa(a.pool);
    // Períodos diferentes, para os bloqueios não colidirem.
    const gravar = (titulo: string, minutos: number) =>
      comEmpresa(
        m.empresa,
        async (tx) => {
          await tx.query(
            `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
             VALUES ($1, $2, tstzrange(date_trunc('minute', now()) + make_interval(mins => $4::int),
                                       date_trunc('minute', now()) + make_interval(mins => $4::int + 5), '[)'), $3)`,
            [m.empresa, m.profissional, titulo, 60 * 24 * 30 + minutos],
          );
        },
        { atorId: m.conta },
      );
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        i % 2 === 0
          ? comCanalDeAuditoria("modo_dono", () => gravar(`dono ${i}`, i * 10))
          : gravar(`painel ${i}`, i * 10),
      ),
    );
    const linhas = await lerComoConta<{ titulo: string; canal: string | null }>(
      a,
      m.empresa,
      m.conta,
      `SELECT b.titulo, au.canal FROM public.auditoria au
         JOIN public.bloqueios b ON b.id = au.registro_id
        WHERE au.tabela = 'bloqueios'`,
    );
    expect(linhas).toHaveLength(12);
    for (const l of linhas) {
      expect(l.canal, l.titulo).toBe(l.titulo.startsWith("dono") ? "modo_dono" : null);
    }
  });
});
