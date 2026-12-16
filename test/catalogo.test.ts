import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { abrirDono } from "./ajudantes/banco.ts";

describe("catálogo: toda tabela de empresa tem RLS", () => {
  let dono: pg.Client;

  beforeAll(async () => {
    dono = await abrirDono();
  });

  afterAll(async () => {
    await dono.end();
  });

  it("20. tabelas com empresa_id, mais empresas, têm ENABLE + FORCE RLS e ao menos uma política", async () => {
    const { rows } = await dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: number;
    }>(
      `SELECT c.oid::regclass::text AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          -- Exceção aprovada (16/12/2026): o schema plataforma é global, fora da RLS por empresa.
          -- Compensada por test/plataforma-catalogo.test.ts (C2, C3, C4): zapat_app sem privilégio
          -- de tabela nele e acesso só por funções SECURITY DEFINER estreitas.
          AND n.nspname <> 'plataforma'
          AND (
            c.oid = 'public.empresas'::regclass
            OR EXISTS (
              SELECT 1 FROM pg_attribute a
               WHERE a.attrelid = c.oid AND a.attname = 'empresa_id'
                 AND a.attnum > 0 AND NOT a.attisdropped)
          )
        ORDER BY 1`,
    );

    const nomes = rows.map((r) => r.tabela);
    expect(nomes).toContain("empresas");
    expect(nomes).toContain("teste.notas");
    // Fatia 1.3a: as tabelas da agenda entram na conferência.
    for (const tabela of ["profissionais", "profissionais_servicos", "agendamentos", "bloqueios"]) {
      expect(nomes).toContain(tabela);
    }
    for (const r of rows) {
      expect(r, `tabela ${r.tabela}`).toMatchObject({
        relrowsecurity: true,
        relforcerowsecurity: true,
      });
      expect(r.politicas, `políticas de ${r.tabela}`).toBeGreaterThanOrEqual(1);
    }
  });

  it("zapat_app não é dono de nenhum objeto nem membro de outro papel", async () => {
    const donos = await dono.query(
      `SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'zapat_app'
       UNION ALL
       SELECT 1 FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner WHERE r.rolname = 'zapat_app'
       UNION ALL
       SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'zapat_app'`,
    );
    expect(donos.rowCount).toBe(0);

    const { rows } = await dono.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolinherit: boolean;
    }>(
      "SELECT rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname IN ('zapat_app', 'zapat_owner')",
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
    }
  });

  it("21. toda política usa app.empresa_atual() em USING e WITH CHECK, sem política permissiva solta", async () => {
    const { rows } = await dono.query<{
      tabela: string;
      polname: string;
      polpermissive: boolean;
      polcmd: string;
      usando: string | null;
      com_check: string | null;
    }>(
      `SELECT p.polrelid::regclass::text AS tabela, p.polname, p.polpermissive, p.polcmd,
              pg_get_expr(p.polqual, p.polrelid) AS usando,
              pg_get_expr(p.polwithcheck, p.polrelid) AS com_check
         FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        ORDER BY 1, 2`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const r of rows) {
      const nome = `${r.tabela}.${r.polname}`;
      expect(r.polcmd, `comando de ${nome}`).toBe("*");
      expect(r.usando, `USING de ${nome}`).toMatch(/app\.empresa_atual\(\)/);
      expect(r.com_check, `WITH CHECK de ${nome}`).toMatch(/app\.empresa_atual\(\)/);
      expect(r.usando, `USING de ${nome}`).not.toMatch(/\btrue\b/i);
      expect(r.com_check, `WITH CHECK de ${nome}`).not.toMatch(/\btrue\b/i);
    }
    // Políticas permissivas se somam por OR: cada tabela tem exatamente uma, a de isolamento.
    const porTabela = new Map<string, string[]>();
    for (const r of rows) {
      porTabela.set(r.tabela, [...(porTabela.get(r.tabela) ?? []), r.polname]);
    }
    for (const [tabela, nomes] of porTabela) {
      expect(nomes, `políticas de ${tabela}`).toEqual(["isolamento_empresa"]);
    }
  });
});
