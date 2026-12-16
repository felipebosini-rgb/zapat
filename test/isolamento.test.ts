import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { criarPool } from "../src/db/pool.ts";
import {
  abrirDono,
  type Cenario,
  conferirPapelApp,
  NOTAS_A,
  NOTAS_B,
  notasDaEmpresa,
  prepararCenario,
  urlAppTeste,
} from "./ajudantes/banco.ts";

describe("R2: isolamento entre empresas (contexto da empresa A)", () => {
  let pool: pg.Pool;
  let cenario: Cenario;
  let comEmpresa: ReturnType<typeof criarComEmpresa>;

  beforeAll(async () => {
    pool = criarPool(urlAppTeste(), 4);
    await conferirPapelApp(pool);
    comEmpresa = criarComEmpresa(pool);
    cenario = await prepararCenario(await abrirDono());
  });

  beforeEach(async () => {
    cenario = await prepararCenario(cenario.dono);
  });

  afterAll(async () => {
    await pool.end();
    await cenario.dono.end();
  });

  it("1. A não lê dados de B (select, count, busca por id)", async () => {
    await comEmpresa(cenario.a, async (tx) => {
      const todas = await tx.query<{ texto: string; empresa_id: string }>(
        "SELECT texto, empresa_id FROM teste.notas ORDER BY texto",
      );
      expect(todas.rows.map((r) => r.texto)).toEqual([...NOTAS_A]);
      expect(todas.rows.every((r) => r.empresa_id === cenario.a)).toBe(true);

      const contagem = await tx.query<{ n: string }>("SELECT count(*) AS n FROM teste.notas");
      expect(contagem.rows[0]?.n).toBe(String(NOTAS_A.length));

      const porEmpresa = await tx.query("SELECT 1 FROM teste.notas WHERE empresa_id = $1", [
        cenario.b,
      ]);
      expect(porEmpresa.rowCount).toBe(0);

      const porTexto = await tx.query("SELECT 1 FROM teste.notas WHERE texto = 'b1'");
      expect(porTexto.rowCount).toBe(0);

      // "busca por id" de B: a empresa B em si não aparece para A.
      const empresaB = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1", [cenario.b]);
      expect(empresaB.rowCount).toBe(0);
    });
  });

  it("2. insert com empresa_id de B falha", async () => {
    await expect(
      comEmpresa(cenario.a, (tx) =>
        tx.query("INSERT INTO teste.notas (empresa_id, texto) VALUES ($1, 'intruso')", [cenario.b]),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await notasDaEmpresa(cenario.dono, cenario.b)).toEqual([...NOTAS_B]);
  });

  it("3. update em linhas de B afeta 0 e B fica intacto", async () => {
    await comEmpresa(cenario.a, async (tx) => {
      const r = await tx.query("UPDATE teste.notas SET texto = 'hackeado' WHERE empresa_id = $1", [
        cenario.b,
      ]);
      expect(r.rowCount).toBe(0);
      const r2 = await tx.query("UPDATE teste.notas SET texto = 'hackeado' WHERE texto LIKE 'b%'");
      expect(r2.rowCount).toBe(0);
    });
    expect(await notasDaEmpresa(cenario.dono, cenario.b)).toEqual([...NOTAS_B]);
  });

  it("4. mover linha própria para B falha", async () => {
    await expect(
      comEmpresa(cenario.a, (tx) =>
        tx.query("UPDATE teste.notas SET empresa_id = $1 WHERE texto = 'a1'", [cenario.b]),
      ),
    ).rejects.toThrow(/row-level security/);
    expect(await notasDaEmpresa(cenario.dono, cenario.a)).toEqual([...NOTAS_A]);
    expect(await notasDaEmpresa(cenario.dono, cenario.b)).toEqual([...NOTAS_B]);
  });

  it("5. delete em linhas de B afeta 0", async () => {
    await comEmpresa(cenario.a, async (tx) => {
      const r = await tx.query("DELETE FROM teste.notas WHERE empresa_id = $1", [cenario.b]);
      expect(r.rowCount).toBe(0);
    });
    expect(await notasDaEmpresa(cenario.dono, cenario.b)).toEqual([...NOTAS_B]);
  });

  it("6. controle positivo: A lê, insere, altera e apaga o que é seu", async () => {
    await comEmpresa(cenario.a, async (tx) => {
      const ins = await tx.query("INSERT INTO teste.notas (empresa_id, texto) VALUES ($1, 'a4')", [
        cenario.a,
      ]);
      expect(ins.rowCount).toBe(1);
      const upd = await tx.query("UPDATE teste.notas SET texto = 'a1-novo' WHERE texto = 'a1'");
      expect(upd.rowCount).toBe(1);
      const del = await tx.query("DELETE FROM teste.notas WHERE texto = 'a2'");
      expect(del.rowCount).toBe(1);
    });
    expect(await notasDaEmpresa(cenario.dono, cenario.a)).toEqual(["a1-novo", "a3", "a4"]);
    expect(await notasDaEmpresa(cenario.dono, cenario.b)).toEqual([...NOTAS_B]);
  });

  it("7. em empresas, A só vê e atualiza a própria linha", async () => {
    await comEmpresa(cenario.a, async (tx) => {
      const lista = await tx.query<{ id: string }>("SELECT id FROM public.empresas");
      expect(lista.rows.map((r) => r.id)).toEqual([cenario.a]);

      const propria = await tx.query(
        "UPDATE public.empresas SET nome = 'A renomeada' WHERE id = $1",
        [cenario.a],
      );
      expect(propria.rowCount).toBe(1);

      const alheia = await tx.query("UPDATE public.empresas SET nome = 'B tomada' WHERE id = $1", [
        cenario.b,
      ]);
      expect(alheia.rowCount).toBe(0);

      const todas = await tx.query("UPDATE public.empresas SET nome = 'todas'");
      expect(todas.rowCount).toBe(1);
    });

    // Trocar o próprio id para o de B (existente) e para um UUID inexistente:
    // ambos são bloqueados pelo WITH CHECK da RLS (e não por violação de PK).
    await expect(
      comEmpresa(cenario.a, (tx) =>
        tx.query("UPDATE public.empresas SET id = $1 WHERE id = $2", [cenario.b, cenario.a]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      comEmpresa(cenario.a, (tx) =>
        tx.query("UPDATE public.empresas SET id = gen_random_uuid() WHERE id = $1", [cenario.a]),
      ),
    ).rejects.toThrow(/row-level security/);

    // INSERT de empresa não é permitido ao papel da app.
    await expect(
      comEmpresa(cenario.a, (tx) => tx.query("INSERT INTO public.empresas (nome) VALUES ('nova')")),
    ).rejects.toThrow(/permission denied/);

    const { rows } = await cenario.dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM public.empresas",
    );
    // O dono sem contexto também não enxerga linhas (FORCE RLS); confirma por contexto.
    expect(rows[0]?.n).toBe("0");
    await cenario.dono.query("BEGIN");
    await cenario.dono.query("SELECT set_config('app.empresa_id', $1, true)", [cenario.b]);
    const b = await cenario.dono.query<{ nome: string }>("SELECT nome FROM public.empresas");
    await cenario.dono.query("COMMIT");
    expect(b.rows.map((r) => r.nome)).toEqual(["Empresa B"]);
  });
});
