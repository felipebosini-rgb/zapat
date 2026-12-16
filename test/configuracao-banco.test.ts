import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { criarPool } from "../src/db/pool.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  abrirApp,
  abrirDono,
  comoDono,
  conferirPapelApp,
  criarEmpresa,
  reiniciarDados,
  urlAppTeste,
} from "./ajudantes/banco.ts";

let dono: pg.Client;
let app: pg.Client;
let pool: pg.Pool;
let comEmpresa: ReturnType<typeof criarComEmpresa>;
let a: EmpresaId;
let b: EmpresaId;
let ator: ContaId;

beforeAll(async () => {
  dono = await abrirDono();
  app = await abrirApp();
  await conferirPapelApp(app);
  pool = criarPool(urlAppTeste(), 1);
  comEmpresa = criarComEmpresa(pool);
});

afterAll(async () => {
  await pool.end();
  await app.end();
  await dono.end();
});

beforeEach(async () => {
  await reiniciarDados(dono);
  a = await criarEmpresa(dono, "Empresa A");
  b = await criarEmpresa(dono, "Empresa B");
  const { rows } = await dono.query<{ id: string }>("SELECT uuidv7() AS id");
  ator = parseContaId(rows[0]?.id);
});

async function novoServico(
  empresa: EmpresaId,
  nome: string,
  extra: { duracao?: number; preco?: number } = {},
  atorId?: ContaId,
): Promise<string> {
  return comEmpresa(
    empresa,
    async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [empresa, nome, extra.duracao ?? 30, extra.preco ?? 5000],
      );
      return r.rows[0]?.id ?? "";
    },
    atorId ? { atorId } : {},
  );
}

interface Auditoria {
  tabela: string;
  acao: string;
  ator_id: string | null;
  registro_id: string | null;
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown> | null;
}

/** Auditoria da empresa, lida como zapat_app dentro do contexto dela, da mais antiga para a mais nova. */
async function auditoriaDe(empresa: EmpresaId, tabela?: string): Promise<Auditoria[]> {
  return comEmpresa(empresa, async (tx) => {
    const r = await tx.query<Auditoria>(
      `SELECT tabela, acao, ator_id, registro_id, antes, depois
         FROM public.auditoria WHERE ($1::text IS NULL OR tabela = $1) ORDER BY id`,
      [tabela ?? null],
    );
    return r.rows;
  });
}

describe("C1: as tabelas novas têm RLS", () => {
  it("servicos, horarios_funcionamento e auditoria: ENABLE + FORCE + política isolamento_empresa", async () => {
    const { rows } = await dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: string[];
    }>(
      `SELECT c.relname AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              array(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('servicos', 'horarios_funcionamento', 'auditoria')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.tabela)).toEqual(["auditoria", "horarios_funcionamento", "servicos"]);
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });
});

describe("C5: privilégios do zapat_app nas tabelas novas", () => {
  const privilegios = async (tabela: string) => {
    const r: Record<string, boolean> = {};
    for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      const { rows } = await dono.query<{ x: boolean }>(
        "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
        [tabela, p],
      );
      r[p] = rows[0]?.x ?? false;
    }
    return r;
  };

  it("auditoria: só SELECT e INSERT (nada de UPDATE, DELETE, TRUNCATE)", async () => {
    expect(await privilegios("public.auditoria")).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
    });
  });

  it("servicos: SELECT, INSERT e UPDATE; sem DELETE", async () => {
    expect(await privilegios("public.servicos")).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
    });
  });

  it("horarios_funcionamento: SELECT, INSERT e DELETE; sem UPDATE", async () => {
    expect(await privilegios("public.horarios_funcionamento")).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: true,
      TRUNCATE: false,
    });
  });

  it("UPDATE e DELETE na auditoria são negados de verdade, mesmo com o contexto da empresa", async () => {
    await novoServico(a, "Corte", {}, ator);
    expect(await auditoriaDe(a, "servicos")).toHaveLength(1);
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.auditoria SET ator_id = NULL")),
    ).rejects.toThrow(/permission denied/);
    await expect(comEmpresa(a, (tx) => tx.query("DELETE FROM public.auditoria"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("TRUNCATE public.auditoria")).rejects.toThrow(/permission denied/);
    // O histórico segue intacto para a aplicação.
    expect(await auditoriaDe(a, "servicos")).toHaveLength(1);
  });

  it("DELETE em servicos é negado (serviço nunca se apaga)", async () => {
    await novoServico(a, "Corte");
    await expect(comEmpresa(a, (tx) => tx.query("DELETE FROM public.servicos"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query("TRUNCATE public.servicos")).rejects.toThrow(/permission denied/);
    const { rows } = await comoDono(dono, a, (c) => c.query("SELECT 1 FROM public.servicos"));
    expect(rows).toHaveLength(1);
  });

  it("UPDATE em horarios_funcionamento é negado; DELETE e INSERT funcionam", async () => {
    await comEmpresa(a, (tx) =>
      tx.query(
        "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 1, '09:00', '12:00')",
        [a],
      ),
    );
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.horarios_funcionamento SET fim = '13:00'")),
    ).rejects.toThrow(/permission denied/);
    const del = await comEmpresa(a, (tx) => tx.query("DELETE FROM public.horarios_funcionamento"));
    expect(del.rowCount).toBe(1);
  });

  it("zapat_app continua sem DELETE em empresas e sem INSERT nela", async () => {
    await expect(comEmpresa(a, (tx) => tx.query("DELETE FROM public.empresas"))).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      comEmpresa(a, (tx) =>
        tx.query("INSERT INTO public.empresas (id, nome) VALUES ($1, 'Outra')", [a]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("zapat_app só altera as colunas editáveis de empresas (nunca ativo nem criado_em)", async () => {
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.empresas SET ativo = false")),
    ).rejects.toThrow(/permission denied/);
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.empresas SET criado_em = now()")),
    ).rejects.toThrow(/permission denied/);
    const r = await comEmpresa(a, (tx) =>
      tx.query(
        "UPDATE public.empresas SET nome = nome, endereco = endereco, fuso_horario = fuso_horario",
      ),
    );
    expect(r.rowCount).toBe(1);
  });
});

describe("funções de trigger: invoker, search_path fixo, sem EXECUTE para PUBLIC", () => {
  it("app.auditar, app.tocar_atualizado_em e app.horarios_sem_sobreposicao", async () => {
    const { rows } = await dono.query<{
      nome: string;
      definer: boolean;
      config: string[] | null;
      publico: number;
    }>(
      `SELECT p.proname AS nome, p.prosecdef AS definer, p.proconfig AS config,
              (SELECT count(*)::int FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                WHERE x.grantee = 0) AS publico
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app'
          AND p.proname IN ('auditar', 'tocar_atualizado_em', 'horarios_sem_sobreposicao')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.nome)).toEqual([
      "auditar",
      "horarios_sem_sobreposicao",
      "tocar_atualizado_em",
    ]);
    for (const r of rows) {
      expect(r.definer, r.nome).toBe(false);
      expect(r.config, r.nome).toContain("search_path=pg_catalog");
      expect(r.publico, r.nome).toBe(0);
    }
  });
});

describe("restrições das tabelas novas", () => {
  const rejeita = async (
    empresa: EmpresaId,
    sql: string,
    valores: unknown[],
    codigo: string,
  ): Promise<void> => {
    await expect(comEmpresa(empresa, (tx) => tx.query(sql, valores))).rejects.toMatchObject({
      code: codigo,
    });
  };
  const inserir =
    "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, $2, $3, $4)";

  it("duração fica entre 5 e 720 minutos", async () => {
    for (const d of [0, 4, 721, -5]) {
      await rejeita(a, inserir, [a, `S${d}`, d, 100], "23514");
    }
    for (const d of [5, 720]) {
      await comEmpresa(a, (tx) => tx.query(inserir, [a, `Ok${d}`, d, 100]));
    }
  });

  it("preço em centavos: de 0 ao máximo, nunca negativo", async () => {
    await rejeita(a, inserir, [a, "Negativo", 30, -1], "23514");
    await rejeita(a, inserir, [a, "Enorme", 30, 100_000_001], "23514");
    await comEmpresa(a, (tx) => tx.query(inserir, [a, "Grátis", 30, 0]));
    await comEmpresa(a, (tx) => tx.query(inserir, [a, "Máximo", 30, 100_000_000]));
  });

  it("preço é inteiro: a coluna não guarda fração de centavo", async () => {
    const { rows } = await dono.query<{ tipo: string }>(
      `SELECT data_type AS tipo FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'servicos' AND column_name = 'preco_centavos'`,
    );
    expect(rows[0]?.tipo).toBe("integer");
  });

  it("nome: sem espaços nas pontas, sem vazio, único por empresa sem diferenciar maiúsculas", async () => {
    await rejeita(a, inserir, [a, " Corte", 30, 100], "23514");
    await rejeita(a, inserir, [a, "", 30, 100], "23514");
    await rejeita(a, inserir, [a, "x".repeat(121), 30, 100], "23514");
    await comEmpresa(a, (tx) => tx.query(inserir, [a, "Corte", 30, 100]));
    await rejeita(a, inserir, [a, "CORTE", 30, 100], "23505");
    // Outra empresa pode ter o mesmo nome, e a recusa acima não mostra nada de outra empresa.
    await comEmpresa(b, (tx) => tx.query(inserir, [b, "Corte", 30, 100]));
  });

  it("horário: início antes do fim, dia de 0 a 6", async () => {
    const ins =
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, $3, $4)";
    await rejeita(a, ins, [a, 1, "12:00", "12:00"], "23514");
    await rejeita(a, ins, [a, 1, "13:00", "12:00"], "23514");
    await rejeita(a, ins, [a, 7, "09:00", "12:00"], "23514");
    await rejeita(a, ins, [a, -1, "09:00", "12:00"], "23514");
    await comEmpresa(a, (tx) => tx.query(ins, [a, 0, "09:00", "12:00"]));
    await comEmpresa(a, (tx) => tx.query(ins, [a, 6, "00:00", "23:59"]));
  });

  it("horário: o banco recusa intervalos que se sobrepõem no mesmo dia; encostar e outro dia podem", async () => {
    const ins =
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, $3, $4)";
    await comEmpresa(a, (tx) => tx.query(ins, [a, 1, "09:00", "12:00"]));
    await rejeita(a, ins, [a, 1, "11:00", "14:00"], "23P01");
    await rejeita(a, ins, [a, 1, "08:00", "09:01"], "23P01");
    await rejeita(a, ins, [a, 1, "09:30", "10:00"], "23P01");
    await rejeita(a, ins, [a, 1, "08:00", "20:00"], "23P01");
    await comEmpresa(a, (tx) => tx.query(ins, [a, 1, "12:00", "19:00"]));
    await comEmpresa(a, (tx) => tx.query(ins, [a, 2, "09:00", "12:00"]));
    // Mesma faixa na empresa B não conflita com a de A.
    await comEmpresa(b, (tx) => tx.query(ins, [b, 1, "09:00", "12:00"]));
  });

  it("empresa: endereço vazio ou só com espaços é recusado; nulo é aceito", async () => {
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.empresas SET endereco = ''")),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      comEmpresa(a, (tx) => tx.query("UPDATE public.empresas SET endereco = ' Rua '")),
    ).rejects.toMatchObject({ code: "23514" });
    await comEmpresa(a, (tx) =>
      tx.query("UPDATE public.empresas SET endereco = 'Rua das Flores, 10'"),
    );
    await comEmpresa(a, (tx) => tx.query("UPDATE public.empresas SET endereco = NULL"));
  });
});

describe("isolamento (R2) nas tabelas novas", () => {
  it("A não vê, não altera e não cria linhas de B em servicos, horarios e auditoria", async () => {
    const sb = await novoServico(b, "Serviço de B", {}, ator);
    await comEmpresa(b, (tx) =>
      tx.query(
        "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 3, '10:00', '11:00')",
        [b],
      ),
    );
    await novoServico(a, "Serviço de A");

    await comEmpresa(a, async (tx) => {
      const s = await tx.query<{ nome: string }>("SELECT nome FROM public.servicos");
      expect(s.rows.map((r) => r.nome)).toEqual(["Serviço de A"]);
      expect((await tx.query("SELECT 1 FROM public.servicos WHERE id = $1", [sb])).rowCount).toBe(
        0,
      );
      expect((await tx.query("SELECT 1 FROM public.horarios_funcionamento")).rowCount).toBe(0);
      // Só a auditoria de A (a criação da empresa A e o serviço de A), nunca a de B.
      const au = await tx.query<{ tabela: string; empresa_id: string }>(
        "SELECT tabela, empresa_id FROM public.auditoria ORDER BY id",
      );
      expect(au.rows).toEqual([
        { tabela: "empresas", empresa_id: a },
        { tabela: "servicos", empresa_id: a },
      ]);
      const upd = await tx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [sb]);
      expect(upd.rowCount).toBe(0);
    });

    // Criar linha em nome de B, estando no contexto de A: bloqueado pela política (WITH CHECK).
    await expect(
      comEmpresa(a, (tx) =>
        tx.query(
          "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'Intruso', 30, 100)",
          [b],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      comEmpresa(a, (tx) =>
        tx.query(
          "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 1, '09:00', '10:00')",
          [b],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // A auditoria também não aceita linha em nome de outra empresa.
    await expect(
      comEmpresa(a, (tx) =>
        tx.query(
          "INSERT INTO public.auditoria (empresa_id, tabela, acao) VALUES ($1, 'servicos', 'inserir')",
          [b],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    // Mudar o servico de A para B também.
    const sa = await novoServico(a, "Outro de A");
    await expect(
      comEmpresa(a, (tx) =>
        tx.query("UPDATE public.servicos SET empresa_id = $1 WHERE id = $2", [b, sa]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("sem contexto de empresa, nada aparece nas tabelas novas", async () => {
    await novoServico(a, "Corte", {}, ator);
    for (const t of ["servicos", "horarios_funcionamento", "auditoria"]) {
      const r = await app.query(`SELECT 1 FROM public.${t}`);
      expect(r.rowCount, t).toBe(0);
    }
    await expect(
      app.query(
        "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'x', 30, 1)",
        [a],
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("A10: auditoria registra antes, depois e ator", () => {
  it("serviço: inserir, alterar (antes e depois) e desativar, sempre com o ator", async () => {
    const id = await novoServico(a, "Corte", { duracao: 30, preco: 5000 }, ator);
    await comEmpresa(
      a,
      (tx) =>
        tx.query(
          "UPDATE public.servicos SET nome = 'Corte feminino', preco_centavos = 9050 WHERE id = $1",
          [id],
        ),
      { atorId: ator },
    );
    await comEmpresa(
      a,
      (tx) => tx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [id]),
      {
        atorId: ator,
      },
    );

    const linhas = await auditoriaDe(a, "servicos");
    expect(linhas.map((l) => l.acao)).toEqual(["inserir", "alterar", "alterar"]);
    for (const l of linhas) {
      expect(l.ator_id).toBe(ator);
      expect(l.registro_id).toBe(id);
    }
    expect(linhas[0]?.antes).toBeNull();
    expect(linhas[0]?.depois).toMatchObject({ nome: "Corte", preco_centavos: 5000, empresa_id: a });
    expect(linhas[1]?.antes).toMatchObject({ nome: "Corte", preco_centavos: 5000 });
    expect(linhas[1]?.depois).toMatchObject({ nome: "Corte feminino", preco_centavos: 9050 });
    expect(linhas[2]?.antes).toMatchObject({ ativo: true });
    expect(linhas[2]?.depois).toMatchObject({ ativo: false });
  });

  it("horários: inserir e apagar têm antes/depois e ator", async () => {
    await comEmpresa(
      a,
      (tx) =>
        tx.query(
          "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 1, '09:00', '12:00')",
          [a],
        ),
      { atorId: ator },
    );
    await comEmpresa(
      a,
      (tx) => tx.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [a]),
      { atorId: ator },
    );
    const linhas = await auditoriaDe(a, "horarios_funcionamento");
    expect(linhas.map((l) => l.acao)).toEqual(["inserir", "apagar"]);
    expect(linhas[0]).toMatchObject({ ator_id: ator, antes: null });
    expect(linhas[0]?.depois).toMatchObject({ dia_semana: 1, inicio: "09:00:00", fim: "12:00:00" });
    expect(linhas[1]).toMatchObject({ ator_id: ator, depois: null });
    expect(linhas[1]?.antes).toMatchObject({ dia_semana: 1, inicio: "09:00:00", fim: "12:00:00" });
    expect(linhas[1]?.registro_id).toBe(linhas[0]?.registro_id);
  });

  it("empresa: alterar grava antes e depois, com a empresa certa; atualizado_em acompanha", async () => {
    await comEmpresa(
      a,
      (tx) => tx.query("UPDATE public.empresas SET nome = 'Salão da Ju', endereco = 'Rua 1'"),
      {
        atorId: ator,
      },
    );
    const linhas = await auditoriaDe(a, "empresas");
    expect(linhas).toHaveLength(2); // inserção da empresa (criada no preparo) e a alteração
    const alteracao = linhas[1];
    expect(alteracao).toMatchObject({ acao: "alterar", ator_id: ator, registro_id: a });
    expect(alteracao?.antes).toMatchObject({ nome: "Empresa A", endereco: null });
    expect(alteracao?.depois).toMatchObject({ nome: "Salão da Ju", endereco: "Rua 1" });
    const { rows } = await comEmpresa(a, (tx) =>
      tx.query<{ depois: boolean }>(
        "SELECT atualizado_em > criado_em AS depois FROM public.empresas WHERE id = $1",
        [a],
      ),
    );
    expect(rows[0]?.depois).toBe(true);
  });

  it("sem atorId, o ator da auditoria é NULL", async () => {
    await novoServico(a, "Sem ator");
    const linhas = await auditoriaDe(a, "servicos");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.ator_id).toBeNull();
  });

  it("UPDATE que não muda nada não gera linha; a auditoria só vê a própria empresa", async () => {
    const id = await novoServico(a, "Corte", {}, ator);
    await novoServico(b, "Corte de B", {}, ator);
    await comEmpresa(
      a,
      (tx) => tx.query("UPDATE public.servicos SET nome = nome WHERE id = $1", [id]),
      {
        atorId: ator,
      },
    );
    expect(await auditoriaDe(a, "servicos")).toHaveLength(1);
    expect((await auditoriaDe(b, "servicos")).map((l) => l.depois?.nome)).toEqual(["Corte de B"]);
  });

  it("a mudança e a linha de auditoria andam juntas: se a transação desfaz, as duas somem", async () => {
    await expect(
      comEmpresa(
        a,
        async (tx) => {
          await tx.query(
            "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'Fantasma', 30, 1)",
            [a],
          );
          throw new Error("desfaz");
        },
        { atorId: ator },
      ),
    ).rejects.toThrow("desfaz");
    expect(await auditoriaDe(a, "servicos")).toEqual([]);
  });
});

describe("atorId em comEmpresa", () => {
  const estado = async () => {
    const { rows } = await pool.query<{ ator: string | null; empresa: string | null }>(
      `SELECT nullif(current_setting('app.ator_id', true), '') AS ator,
              nullif(current_setting('app.empresa_id', true), '') AS empresa`,
    );
    return rows[0];
  };

  it("vale só dentro da transação e não vaza para o próximo uso da mesma conexão (pool de 1)", async () => {
    const dentro = await comEmpresa(
      a,
      async (tx) => {
        const r = await tx.query<{ ator: string }>("SELECT current_setting('app.ator_id') AS ator");
        return r.rows[0]?.ator;
      },
      { atorId: ator },
    );
    expect(dentro).toBe(ator);
    expect(await estado()).toEqual({ ator: null, empresa: null });

    // Próximo uso, SEM atorId, na mesma conexão: a auditoria sai sem ator.
    await novoServico(a, "Sem ator depois");
    const linhas = await auditoriaDe(a, "servicos");
    expect(linhas[0]?.ator_id).toBeNull();
    expect(await estado()).toEqual({ ator: null, empresa: null });
  });

  it("não vaza depois de erro, nem quando fn tenta fixar o ator na sessão", async () => {
    await expect(
      comEmpresa(
        a,
        async () => {
          throw new Error("falha");
        },
        { atorId: ator },
      ),
    ).rejects.toThrow("falha");
    expect(await estado()).toEqual({ ator: null, empresa: null });

    await comEmpresa(a, (tx) => tx.query("SELECT set_config('app.ator_id', $1, false)", [ator]));
    expect(await estado()).toEqual({ ator: null, empresa: null });
    await novoServico(a, "Depois da sessão suja");
    expect((await auditoriaDe(a, "servicos"))[0]?.ator_id).toBeNull();
  });

  it("atorId que não é UUID é recusado antes de abrir transação", async () => {
    let chamou = false;
    await expect(
      comEmpresa(
        a,
        async () => {
          chamou = true;
        },
        { atorId: "não-é-uuid" as ContaId },
      ),
    ).rejects.toThrow(/ContaId inválido/);
    expect(chamou).toBe(false);
  });

  it("dois usos intercalados com atores diferentes gravam cada um o seu", async () => {
    const outro = parseContaId(
      (await dono.query<{ id: string }>("SELECT uuidv7() AS id")).rows[0]?.id,
    );
    const pool4 = criarPool(urlAppTeste(), 4);
    try {
      const c = criarComEmpresa(pool4);
      await Promise.all(
        Array.from({ length: 40 }, (_, i) => {
          const quem = i % 2 === 0 ? ator : outro;
          const empresa = i % 2 === 0 ? a : b;
          return c(
            empresa,
            (tx) =>
              tx.query(
                "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, $2, 30, 100)",
                [empresa, `S${i}`],
              ),
            { atorId: quem },
          );
        }),
      );
    } finally {
      await pool4.end();
    }
    expect((await auditoriaDe(a, "servicos")).every((l) => l.ator_id === ator)).toBe(true);
    expect((await auditoriaDe(b, "servicos")).every((l) => l.ator_id === outro)).toBe(true);
    expect(await auditoriaDe(a, "servicos")).toHaveLength(20);
    expect(await auditoriaDe(b, "servicos")).toHaveLength(20);
  });
});
