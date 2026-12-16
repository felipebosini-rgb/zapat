import { randomInt } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { comEmpresa as comEmpresaPadrao } from "../src/db/index.ts";
import { criarPool } from "../src/db/pool.ts";
import {
  abrirDono,
  type Cenario,
  conferirPapelApp,
  NOTAS_A,
  NOTAS_B,
  prepararCenario,
  urlAppTeste,
} from "./ajudantes/banco.ts";

interface Estado {
  pid: number;
  contexto: string | null;
  empresaAtual: string | null;
  emTransacao: boolean;
  notas: number;
}

// xact_start == query_start quando a consulta roda sozinha (transação implícita).
const SQL_ESTADO = `
  SELECT pg_backend_pid() AS pid,
         nullif(current_setting('app.empresa_id', true), '') AS contexto,
         app.empresa_atual()::text AS "empresaAtual",
         (SELECT xact_start <> query_start FROM pg_stat_activity WHERE pid = pg_backend_pid())
           AS "emTransacao",
         (SELECT count(*) FROM teste.notas)::int AS notas`;

async function estado(pool: pg.Pool): Promise<Estado> {
  const { rows } = await pool.query<Estado>(SQL_ESTADO);
  const linha = rows[0];
  if (!linha) throw new Error("sem linha");
  return linha;
}

describe("pool e contexto de empresa", () => {
  let cenario: Cenario;
  const pools: pg.Pool[] = [];

  function novoPool(max: number): pg.Pool {
    const p = criarPool(urlAppTeste(), max);
    pools.push(p);
    return p;
  }

  beforeAll(async () => {
    const pool = novoPool(1);
    await conferirPapelApp(pool);
    cenario = await prepararCenario(await abrirDono());
  });

  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    await cenario.dono.end();
  });

  it("17. após comEmpresa(A) a mesma conexão volta sem contexto", async () => {
    const pool = novoPool(1);
    const comEmpresa = criarComEmpresa(pool);

    const dentro = await comEmpresa(cenario.a, async (tx) => {
      const r = await tx.query<{ pid: number; ctx: string; n: number }>(
        `SELECT pg_backend_pid() AS pid, current_setting('app.empresa_id') AS ctx,
                (SELECT count(*) FROM teste.notas)::int AS n`,
      );
      return r.rows[0];
    });
    expect(dentro?.ctx).toBe(cenario.a);
    expect(dentro?.n).toBe(NOTAS_A.length);

    const depois = await estado(pool);
    expect(depois.pid).toBe(dentro?.pid); // pool max 1: é a mesma conexão
    expect(depois.contexto).toBeNull();
    expect(depois.empresaAtual).toBeNull();
    expect(depois.emTransacao).toBe(false);
    expect(depois.notas).toBe(0);
  });

  it("18. após comEmpresa(A) com erro a próxima conexão está limpa e fora de transação", async () => {
    const pool = novoPool(1);
    const comEmpresa = criarComEmpresa(pool);

    let pidComErro = 0;
    await expect(
      comEmpresa(cenario.a, async (tx) => {
        const r = await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        pidComErro = r.rows[0]?.pid ?? 0;
        await tx.query("SELECT 1/0"); // erro no meio da transação
        return "inalcançável";
      }),
    ).rejects.toThrow(/division by zero/);
    expect(pidComErro).toBeGreaterThan(0);

    const depois = await estado(pool);
    expect(depois.pid).not.toBe(pidComErro); // conexão destruída, não reaproveitada
    expect(depois.contexto).toBeNull();
    expect(depois.empresaAtual).toBeNull();
    expect(depois.emTransacao).toBe(false);
    expect(depois.notas).toBe(0);
  });

  it("18b. erro lançado pelo próprio código também destrói a conexão", async () => {
    const pool = novoPool(1);
    const comEmpresa = criarComEmpresa(pool);
    let pid = 0;
    await expect(
      comEmpresa(cenario.b, async (tx) => {
        pid = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid ?? 0;
        throw new Error("falha de negócio");
      }),
    ).rejects.toThrow("falha de negócio");
    const depois = await estado(pool);
    expect(depois.pid).not.toBe(pid);
    expect(depois.contexto).toBeNull();
  });

  it("17b. o comEmpresa público usa o pool padrão (DATABASE_URL_APP) como zapat_app", async () => {
    const r = await comEmpresaPadrao(cenario.a, async (tx) => {
      const quem = await tx.query<{ usuario: string; banco: string }>(
        "SELECT current_user AS usuario, current_database() AS banco",
      );
      const notas = await tx.query("SELECT 1 FROM teste.notas");
      return { ...quem.rows[0], notas: notas.rowCount };
    });
    expect(r).toEqual({ usuario: "zapat_app", banco: "zapat_teste", notas: NOTAS_A.length });
  });

  it("18c. a tx não pode ser usada depois que comEmpresa terminou", async () => {
    const pool = novoPool(1);
    const comEmpresa = criarComEmpresa(pool);
    const vazada = await comEmpresa(cenario.a, async (tx) => tx);
    await expect(vazada.query("SELECT * FROM teste.notas")).rejects.toThrow(/encerrada/);
  });

  it("19. centenas de comEmpresa A/B intercalados em pool pequeno nunca cruzam linhas", async () => {
    const pool = novoPool(3);
    const comEmpresa = criarComEmpresa(pool);
    const total = 400;
    let comErro = 0;

    const tarefas = Array.from({ length: total }, (_, i) => {
      const [minha, outra, esperadas] =
        i % 2 === 0
          ? ([cenario.a, cenario.b, NOTAS_A] as const)
          : ([cenario.b, cenario.a, NOTAS_B] as const);
      const falhar = i % 7 === 0;
      return comEmpresa(minha, async (tx) => {
        if (randomInt(3) === 0) await tx.query("SELECT pg_sleep(0.002)");
        const r = await tx.query<{ empresa_id: string; texto: string }>(
          "SELECT empresa_id, texto FROM teste.notas ORDER BY texto",
        );
        expect(r.rows.every((l) => l.empresa_id === minha)).toBe(true);
        expect(r.rows.some((l) => l.empresa_id === outra)).toBe(false);
        expect(r.rows.map((l) => l.texto)).toEqual([...esperadas]);
        const ctx = await tx.query<{ ctx: string }>(
          "SELECT current_setting('app.empresa_id') AS ctx",
        );
        expect(ctx.rows[0]?.ctx).toBe(minha);
        if (falhar) {
          throw new Error("erro proposital");
        }
        return minha;
      }).catch((erro: unknown) => {
        if (erro instanceof Error && erro.message === "erro proposital") {
          comErro++;
          return null;
        }
        throw erro;
      });
    });

    const resultados = await Promise.all(tarefas);
    expect(comErro).toBe(Math.ceil(total / 7));
    resultados.forEach((r, i) => {
      if (r !== null) expect(r).toBe(i % 2 === 0 ? cenario.a : cenario.b);
    });

    // E o pool continua limpo no fim.
    const depois = await estado(pool);
    expect(depois.contexto).toBeNull();
    expect(depois.notas).toBe(0);
  });

  it("fn que define app.empresa_id na sessão e termina com sucesso não contamina o próximo uso", async () => {
    const pool = novoPool(1);
    const comEmpresa = criarComEmpresa(pool);
    const pidAntes = await comEmpresa(cenario.a, async (tx) => {
      await tx.query("SELECT set_config('app.empresa_id', $1, false)", [cenario.b]);
      await tx.query("SET application_name = 'contaminada'");
      const r = await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      return r.rows[0]?.pid;
    });

    // Mesma conexão (pool max 1), mas limpa: sem contexto, sem linhas, sem SET de sessão.
    const depois = await estado(pool);
    expect(depois.pid).toBe(pidAntes);
    expect(depois.contexto).toBeNull();
    expect(depois.empresaAtual).toBeNull();
    expect(depois.notas).toBe(0);
    const app = await pool.query<{ nome: string }>(
      "SELECT current_setting('application_name') AS nome",
    );
    expect(app.rows[0]?.nome).not.toBe("contaminada");
  });
});
