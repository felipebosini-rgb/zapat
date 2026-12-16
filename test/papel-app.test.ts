import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { abrirApp, abrirDono, conferirPapelApp, prepararCenario } from "./ajudantes/banco.ts";

describe("o papel zapat_app não consegue desligar nem contornar a RLS", () => {
  let app: pg.Client;
  let dono: pg.Client;

  beforeAll(async () => {
    app = await abrirApp();
    await conferirPapelApp(app);
    dono = await abrirDono();
    await prepararCenario(dono);
  });

  afterAll(async () => {
    await app.end();
    await dono.end();
  });

  it("11. DISABLE e NO FORCE ROW LEVEL SECURITY falham", async () => {
    for (const tabela of ["teste.notas", "public.empresas"]) {
      for (const comando of [
        "DISABLE ROW LEVEL SECURITY",
        "NO FORCE ROW LEVEL SECURITY",
        "ENABLE ROW LEVEL SECURITY",
      ]) {
        await expect(app.query(`ALTER TABLE ${tabela} ${comando}`)).rejects.toThrow(
          /must be owner/,
        );
      }
    }
    const { rows } = await dono.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE oid IN ('teste.notas'::regclass, 'public.empresas'::regclass)`,
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });

  it("12. DROP, CREATE e ALTER POLICY falham", async () => {
    await expect(app.query("DROP POLICY isolamento_empresa ON teste.notas")).rejects.toThrow(
      /must be owner/,
    );
    await expect(app.query("DROP POLICY isolamento_empresa ON public.empresas")).rejects.toThrow(
      /must be owner/,
    );
    await expect(
      app.query("CREATE POLICY liberado ON teste.notas FOR ALL USING (true)"),
    ).rejects.toThrow(/must be owner/);
    await expect(
      app.query("ALTER POLICY isolamento_empresa ON teste.notas USING (true)"),
    ).rejects.toThrow(/must be owner/);
    const { rows } = await dono.query<{ n: string }>(
      "SELECT count(*) AS n FROM pg_policies WHERE tablename IN ('notas', 'empresas')",
    );
    expect(rows[0]?.n).toBe("2");
  });

  it("13. SET row_security = off seguido de SELECT dá erro (não devolve linhas)", async () => {
    await app.query("SET row_security = off");
    try {
      await expect(app.query("SELECT * FROM teste.notas")).rejects.toThrow(/row-level security/);
      await expect(app.query("SELECT * FROM public.empresas")).rejects.toThrow(
        /row-level security/,
      );
    } finally {
      await app.query("RESET row_security");
    }
  });

  it("14. ALTER ROLE BYPASSRLS e troca de papel falham", async () => {
    await expect(app.query("ALTER ROLE zapat_app BYPASSRLS")).rejects.toThrow(/permission denied/);
    await expect(app.query("ALTER ROLE zapat_app SUPERUSER")).rejects.toThrow(/permission denied/);
    await expect(app.query("SET ROLE zapat_owner")).rejects.toThrow(/permission denied/);
    await expect(app.query("SET ROLE postgres")).rejects.toThrow(/permission denied/);
    await expect(app.query("SET SESSION AUTHORIZATION postgres")).rejects.toThrow(
      /permission denied/,
    );
    await conferirPapelApp(app);
  });

  it("15. CREATE TABLE e CREATE FUNCTION em public, app e teste falham", async () => {
    for (const schema of ["public", "app", "teste"]) {
      await expect(app.query(`CREATE TABLE ${schema}.intruso (id int)`)).rejects.toThrow(
        /permission denied for schema/,
      );
      await expect(
        app.query(`CREATE FUNCTION ${schema}.intruso() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$`),
      ).rejects.toThrow(/permission denied for schema/);
    }
  });

  it("16. TRUNCATE e DELETE em empresas falham", async () => {
    await expect(app.query("TRUNCATE public.empresas")).rejects.toThrow(/permission denied/);
    await expect(app.query("DELETE FROM public.empresas")).rejects.toThrow(/permission denied/);
    await expect(app.query("INSERT INTO public.empresas (nome) VALUES ('x')")).rejects.toThrow(
      /permission denied/,
    );
    // Nem a tabela de controle de migrações nem as funções de infraestrutura são acessíveis.
    await expect(app.query("SELECT * FROM public.schema_migrations")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("SELECT app.aplicar_rls_empresa('teste.notas')")).rejects.toThrow(
      /permission denied/,
    );
  });

  it("17. CREATE SCHEMA e CREATE TEMP TABLE falham", async () => {
    await expect(app.query("CREATE SCHEMA intruso")).rejects.toThrow(/permission denied/);
    await expect(app.query("CREATE TEMP TABLE intruso (id int)")).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("CREATE TEMPORARY TABLE intruso AS SELECT 1")).rejects.toThrow(
      /permission denied/,
    );
  });
});
