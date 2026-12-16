import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { criarPool } from "../src/db/pool.ts";
import { type EmpresaId, EmpresaIdInvalidoError } from "../src/dominio/empresa-id.ts";
import {
  abrirApp,
  abrirDono,
  type Cenario,
  conferirPapelApp,
  prepararCenario,
  urlAppTeste,
} from "./ajudantes/banco.ts";

describe("R2: sem contexto de empresa não há acesso", () => {
  let app: pg.Client;
  let cenario: Cenario;

  beforeAll(async () => {
    app = await abrirApp();
    await conferirPapelApp(app);
    cenario = await prepararCenario(await abrirDono());
  });

  afterAll(async () => {
    await app.end();
    await cenario.dono.end();
  });

  it("8. consulta fora de comEmpresa vê 0 linhas", async () => {
    const notas = await app.query("SELECT * FROM teste.notas");
    expect(notas.rowCount).toBe(0);
    const empresas = await app.query("SELECT * FROM public.empresas");
    expect(empresas.rowCount).toBe(0);
    const contagem = await app.query<{ n: string }>("SELECT count(*) AS n FROM teste.notas");
    expect(contagem.rows[0]?.n).toBe("0");
  });

  it("9. insert fora de comEmpresa falha", async () => {
    await expect(
      app.query("INSERT INTO teste.notas (empresa_id, texto) VALUES ($1, 'x')", [cenario.a]),
    ).rejects.toThrow(/row-level security/);
  });

  it("10a. contexto vazio: não vê nada e não grava", async () => {
    await app.query("BEGIN");
    try {
      await app.query("SELECT set_config('app.empresa_id', '', true)");
      const r = await app.query("SELECT * FROM teste.notas");
      expect(r.rowCount).toBe(0);
      await expect(
        app.query("INSERT INTO teste.notas (empresa_id, texto) VALUES ($1, 'x')", [cenario.a]),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await app.query("ROLLBACK");
    }
  });

  it("10b. contexto com UUID inválido falha fechado", async () => {
    await app.query("BEGIN");
    try {
      await app.query("SELECT set_config('app.empresa_id', 'nao-e-uuid', true)");
      await expect(app.query("SELECT * FROM teste.notas")).rejects.toThrow(/uuid/i);
    } finally {
      await app.query("ROLLBACK");
    }
  });

  it("10c. comEmpresa rejeita id inválido antes de tocar o banco", async () => {
    const pool = criarPool(urlAppTeste(), 1);
    try {
      const comEmpresa = criarComEmpresa(pool);
      const ruim = "nao-e-uuid" as EmpresaId;
      await expect(comEmpresa(ruim, async () => "x")).rejects.toThrow(EmpresaIdInvalidoError);
      expect(pool.totalCount).toBe(0);
    } finally {
      await pool.end();
    }
  });
});
