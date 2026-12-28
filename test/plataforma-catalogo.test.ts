import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { criarPool } from "../src/db/pool.ts";
import {
  abrirApp,
  abrirDono,
  conferirPapelApp,
  criarConta,
  criarEmpresa,
  HASH_EXEMPLO,
  reiniciarDados,
  urlAppTeste,
} from "./ajudantes/banco.ts";
import { abrirSessaoDe } from "./ajudantes/plataforma.ts";

/**
 * Funções com EXECUTE para zapat_app: a interface exata do schema plataforma, com a assinatura
 * completa (nome e tipos dos argumentos, na ordem).
 */
const FUNCOES_DA_APP = [
  "abrir_sessao(uuid,bytea,inet,text,text,uuid,text)",
  "atuar_em_empresa(bytea,uuid)",
  "chaves_da_empresa(uuid)",
  "credencial_para_login(text)",
  "criar_conta(bytea,uuid,text,text,text,bytea)",
  "criar_chave_empresa(uuid,bytea,text)",
  "criar_empresa(bytea,text,text,text)",
  "definir_link_ativo(bytea,boolean)",
  "definir_marcar_link(bytea,boolean)",
  "definir_precos_link(bytea,boolean)",
  "empresa_do_link(text)",
  "encerrar_sessao(bytea)",
  "gerar_link(bytea,text)",
  "link_da_empresa(bytea)",
  "listar_empresas(bytea)",
  "marcacao_do_link(text)",
  "empresa_da_cobranca(text)",
  "pagamentos_a_fazer(text[],integer)",
  "pedir_redefinicao(text,bytea,inet)",
  "permite_marcar_link(bytea)",
  "redefinir_senha(bytea,text)",
  "registrar_falha_login(uuid,uuid)",
  "registrar_senha_de_novo(bytea,uuid,boolean)",
  "reservar_tentativa_login(bytea,inet)",
  "sessao_por_token(bytea)",
];

const TABELAS = [
  "chaves_empresa",
  "cobrancas_referencia",
  "contas",
  "empresas",
  "eventos_acesso",
  "links_agendamento",
  "sessoes",
  "tarefas_pagamento",
  "tentativas_login",
  "tokens_redefinicao",
];

describe("schema plataforma: fora da RLS, acesso só por funções definer estreitas", () => {
  let dono: pg.Client;
  let app: pg.Client;

  beforeAll(async () => {
    dono = await abrirDono();
    app = await abrirApp();
    await conferirPapelApp(app);
  });

  afterAll(async () => {
    await app.end();
    await dono.end();
  });

  it("C2a. zapat_app não tem nenhum privilégio de tabela, coluna ou sequência em plataforma, nem PUBLIC", async () => {
    const { rows } = await dono.query<{ oid: string; nome: string; relkind: string }>(
      `SELECT c.oid::text AS oid, c.relname AS nome, c.relkind
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'plataforma' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    const tabelas = rows.filter((r) => r.relkind === "r").map((r) => r.nome);
    expect(tabelas.sort()).toEqual(TABELAS);

    for (const r of rows) {
      if (r.relkind === "S") {
        const p = await dono.query(
          `SELECT has_sequence_privilege('zapat_app', $1::oid, 'USAGE, SELECT, UPDATE') AS x`,
          [r.oid],
        );
        expect(p.rows[0]?.x, `sequência ${r.nome}`).toBe(false);
        continue;
      }
      for (const priv of [
        "SELECT",
        "INSERT",
        "UPDATE",
        "DELETE",
        "TRUNCATE",
        "REFERENCES",
        "TRIGGER",
      ]) {
        const p = await dono.query(`SELECT has_table_privilege('zapat_app', $1::oid, $2) AS x`, [
          r.oid,
          priv,
        ]);
        expect(p.rows[0]?.x, `${priv} em ${r.nome}`).toBe(false);
      }
      const col = await dono.query(
        `SELECT has_any_column_privilege('zapat_app', $1::oid, 'SELECT, INSERT, UPDATE, REFERENCES') AS x`,
        [r.oid],
      );
      expect(col.rows[0]?.x, `colunas de ${r.nome}`).toBe(false);
    }

    // Nenhum item de ACL de objeto do schema concede algo a zapat_app ou a PUBLIC (grantee 0).
    const acl = await dono.query<{ objeto: string; grantee: string }>(
      `SELECT c.relname AS objeto, a.grantee::text AS grantee
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE n.nspname = 'plataforma'
          AND (a.grantee = 0 OR a.grantee = 'zapat_app'::regrole)`,
    );
    expect(acl.rows).toEqual([]);

    // Sem ALTER DEFAULT PRIVILEGES que concedesse algo no schema.
    const padrao = await dono.query(
      `SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
        WHERE n.nspname = 'plataforma'`,
    );
    expect(padrao.rowCount).toBe(0);
  });

  it("C2b. schema: zapat_app só USAGE (sem CREATE), PUBLIC nada", async () => {
    const { rows } = await dono.query<{ usage: boolean; criar: boolean; publico: number }>(
      `SELECT has_schema_privilege('zapat_app', 'plataforma', 'USAGE') AS usage,
              has_schema_privilege('zapat_app', 'plataforma', 'CREATE') AS criar,
              (SELECT count(*)::int FROM pg_namespace n
                 CROSS JOIN LATERAL aclexplode(n.nspacl) a
                WHERE n.nspname = 'plataforma' AND a.grantee = 0) AS publico`,
    );
    expect(rows[0]).toEqual({ usage: true, criar: false, publico: 0 });
  });

  it("C2c. toda função do schema é definer, de zapat_owner, com search_path fixo e sem EXECUTE para PUBLIC", async () => {
    const { rows } = await dono.query<{
      assinatura: string;
      dono: string;
      definer: boolean;
      config: string[] | null;
      tem_acl: boolean;
      publico: number;
    }>(
      `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS assinatura,
              r.rolname AS dono, p.prosecdef AS definer, p.proconfig AS config,
              p.proacl IS NOT NULL AS tem_acl,
              (SELECT count(*)::int FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS publico
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_roles r ON r.oid = p.proowner
        WHERE n.nspname = 'plataforma'
        ORDER BY 1`,
    );
    // Garante que o teste não é vazio: as 17 de interface + as 5 internas (a 5ª: gestor_da_sessao).
    expect(rows.length).toBe(FUNCOES_DA_APP.length + 5);
    for (const f of rows) {
      expect(f.dono, f.assinatura).toBe("zapat_owner");
      expect(f.definer, `${f.assinatura} é SECURITY DEFINER`).toBe(true);
      expect(f.config, `${f.assinatura} fixa search_path`).toContain("search_path=pg_catalog");
      expect(f.tem_acl, `${f.assinatura} tem ACL explícita`).toBe(true);
      expect(f.publico, `${f.assinatura} sem EXECUTE para PUBLIC`).toBe(0);
    }
  });

  it("C2d. lista exata de funções com EXECUTE para zapat_app (assinatura completa)", async () => {
    // oidvectortypes: só os tipos dos argumentos, na ordem (sem os nomes p_*), sem espaços.
    const { rows } = await dono.query<{ assinatura: string }>(
      `SELECT p.proname || '(' || replace(oidvectortypes(p.proargtypes), ' ', '') || ')'
                AS assinatura
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma' AND has_function_privilege('zapat_app', p.oid, 'EXECUTE')`,
    );
    expect(rows.map((r) => r.assinatura).sort()).toEqual([...FUNCOES_DA_APP].sort());
  });

  it("C2e. login_bloqueado (o fluxo antigo, em dois passos e não atômico) não existe mais", async () => {
    const { rows } = await dono.query<{ nome: string }>(
      `SELECT p.proname AS nome FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma' AND p.proname = 'login_bloqueado'`,
    );
    expect(rows).toEqual([]);
  });

  it("C3. SELECT/INSERT/UPDATE/DELETE em qualquer tabela de plataforma como zapat_app: permission denied", async () => {
    for (const t of TABELAS) {
      await expect(app.query(`SELECT * FROM plataforma.${t}`), `SELECT em ${t}`).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(app.query("SELECT * FROM plataforma.contas")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(app.query("DELETE FROM plataforma.sessoes")).rejects.toThrow(/permission denied/);
    await expect(app.query("UPDATE plataforma.contas SET ativo = true")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      app.query("INSERT INTO plataforma.tentativas_login (chave, ip) VALUES ('x', '127.0.0.1')"),
    ).rejects.toThrow(/permission denied/);
    // As funções internas também não são chamáveis.
    await expect(app.query("SELECT plataforma.admin_da_sessao('\\x00'::bytea)")).rejects.toThrow(
      /permission denied/,
    );
  });

  describe("C4. criar_empresa restaura app.empresa_id", () => {
    let pool: pg.Pool;
    let plat: ReturnType<typeof criarPlataforma>;

    beforeAll(() => {
      pool = criarPool(urlAppTeste(), 2);
      plat = criarPlataforma(pool);
    });
    afterAll(async () => {
      await pool.end();
    });
    beforeEach(async () => {
      await reiniciarDados(dono);
    });

    async function sessaoAdmin(): Promise<Buffer> {
      const admin = await criarConta(dono, {
        email: "admin@axiordos.test",
        papel: "admin_axiordos",
      });
      return (await abrirSessaoDe(plat, admin)).hash;
    }

    it("sem contexto antes: sem contexto depois", async () => {
      const hash = await sessaoAdmin();
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const antes = await c.query<{ v: string | null }>(
          "SELECT nullif(current_setting('app.empresa_id', true), '') AS v",
        );
        expect(antes.rows[0]?.v).toBeNull();
        const r = await c.query<{ id: string }>(
          "SELECT plataforma.criar_empresa($1, 'Cadastro LTDA', 'Salão da Ju', 'America/Sao_Paulo') AS id",
          [hash],
        );
        expect(r.rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
        const depois = await c.query<{ v: string | null }>(
          "SELECT nullif(current_setting('app.empresa_id', true), '') AS v",
        );
        expect(depois.rows[0]?.v).toBeNull();
        // Sem contexto, a app não vê a empresa recém-criada (RLS segue valendo).
        const vis = await c.query("SELECT 1 FROM public.empresas");
        expect(vis.rowCount).toBe(0);
        await c.query("COMMIT");
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        c.release();
      }
    });

    it("com contexto da empresa X antes: continua X depois", async () => {
      const hash = await sessaoAdmin();
      const x = await criarEmpresa(dono, "Empresa X");
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.empresa_id', $1, true)", [x]);
        const r = await c.query<{ id: string }>(
          "SELECT plataforma.criar_empresa($1, 'Outra LTDA', 'Outra', 'America/Sao_Paulo') AS id",
          [hash],
        );
        const novo = r.rows[0]?.id;
        const depois = await c.query<{ v: string }>(
          "SELECT current_setting('app.empresa_id') AS v",
        );
        expect(depois.rows[0]?.v).toBe(x);
        // Sob o contexto de X: vê X, não vê a nova.
        const vis = await c.query<{ id: string }>("SELECT id FROM public.empresas");
        expect(vis.rows.map((v) => v.id)).toEqual([x]);
        expect(novo).not.toBe(x);
        await c.query("COMMIT");
      } finally {
        await c.query("ROLLBACK").catch(() => undefined);
        c.release();
      }
    });

    it("zapat_app continua sem INSERT em public.empresas", async () => {
      await expect(
        app.query("INSERT INTO public.empresas (nome) VALUES ('direta')"),
      ).rejects.toThrow(/permission denied/);
    });
  });

  it("R9.2. o CHECK recusa texto puro como senha_hash, mesmo como zapat_owner", async () => {
    await reiniciarDados(dono);
    const empresa = await criarEmpresa(dono, "Empresa R9");
    for (const ruim of [
      "minhasenha123",
      "$argon2id$",
      "$argon2id$senha",
      "$argon2i$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA",
      "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234",
      ` ${HASH_EXEMPLO}`,
      `${HASH_EXEMPLO} `,
      "",
    ]) {
      await expect(
        criarConta(dono, { email: "r9@exemplo.test", empresaId: empresa, senhaHash: ruim }),
        `hash recusado: ${JSON.stringify(ruim)}`,
      ).rejects.toMatchObject({ code: "23514", constraint: "contas_senha_hash_argon2id" });
    }
    // UPDATE de conta existente também.
    const id = await criarConta(dono, { email: "ok@exemplo.test", empresaId: empresa });
    await expect(
      dono.query("UPDATE plataforma.contas SET senha_hash = 'texto puro' WHERE id = $1", [id]),
    ).rejects.toMatchObject({ code: "23514" });
    // O hash em formato válido, e a conta sem senha (convite), passam.
    await expect(
      criarConta(dono, { email: "convite@exemplo.test", empresaId: empresa, senhaHash: null }),
    ).resolves.toBeTruthy();
    await reiniciarDados(dono);
  });

  it("contas: papel e empresa coerentes (admin sem empresa; dono e funcionário com)", async () => {
    await reiniciarDados(dono);
    const empresa = await criarEmpresa(dono, "Empresa Coerência");
    await expect(criarConta(dono, { email: "a@x.test", papel: "dono" })).rejects.toMatchObject({
      code: "23514",
      constraint: "contas_papel_empresa",
    });
    await expect(
      criarConta(dono, { email: "b@x.test", papel: "funcionario" }),
    ).rejects.toMatchObject({ constraint: "contas_papel_empresa" });
    await expect(
      criarConta(dono, { email: "c@x.test", papel: "admin_axiordos", empresaId: empresa }),
    ).rejects.toMatchObject({ constraint: "contas_papel_empresa" });
    await expect(
      criarConta(dono, { email: "Maiuscula@X.test", empresaId: empresa }),
    ).rejects.toMatchObject({ constraint: "contas_email_normalizado" });
    await expect(
      criarConta(dono, { email: "d@x.test", papel: "outro" as "dono", empresaId: empresa }),
    ).rejects.toMatchObject({ constraint: "contas_papel_valido" });
    await expect(criarConta(dono, { email: "e@x.test", empresaId: empresa })).resolves.toBeTruthy();
    await expect(criarConta(dono, { email: "e@x.test", empresaId: empresa })).rejects.toMatchObject(
      { code: "23505", constraint: "contas_email_key" },
    );
    await reiniciarDados(dono);
  });
});
