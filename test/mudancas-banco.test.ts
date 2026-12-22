import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  auditoriaComCanal,
  type MundoDono,
  mundoDono,
  semearConta,
} from "./ajudantes/modo-dono.ts";
import { cenaOrcamentos, orcamentoDoBanco, semearServicoOrc } from "./ajudantes/orcamentos.ts";
import { secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-B): a migração `20261230000001_mudancas_por_mensagem.sql` no PostgreSQL
 * real, pelos papéis zapat_app e zapat_owner (molde DA1 a DA9 de modo-dono-banco.test.ts).
 */

let a: Ambiente;
let w: MundoDono;
let b: MundoDono;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  w = await mundoDono(a, { nome: "Salão A" });
  b = await mundoDono(a, { nome: "Salão B" });
});

const ITENS_PADRAO = JSON.stringify([
  {
    alvo: "servico",
    id: "00000000-0000-4000-8000-0000000000aa",
    nome: "Corte",
    antes: { precoCentavos: 5000 },
    depois: { precoCentavos: 5500 },
  },
]);

/**
 * Uma ação do Modo Dono (por SQL, como o dono do banco, com a conta como ator). Fica `executando`
 * (o "sim" dado), salvo se `estado` pedir `aberta`.
 */
async function criarAcao(
  mundo: MundoDono,
  tipo = "mudar_preco",
  o: { readonly conta?: ContaId; readonly estado?: "aberta" | "executando" } = {},
): Promise<string> {
  const conversa = await abrirConversaDono(mundo);
  const conta = o.conta ?? mundo.conta;
  return comoDonoAtor(a.dono, mundo.empresa, mundo.conta, async (c) => {
    // Uma ação aberta por conversa: a anterior vai para descartada (transição permitida).
    await c.query(
      "UPDATE public.acoes_dono SET estado = 'descartada', resolvida_em = now() WHERE conversa_dono_id = $1 AND estado = 'aberta'",
      [conversa.id],
    );
    // Uma `executando` de um teste anterior sai para `interrompida` (não se descarta).
    await c.query(
      "UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now() WHERE conversa_dono_id = $1 AND estado = 'executando'",
      [conversa.id],
    );
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.acoes_dono
         (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
       VALUES ($1, $2, $3, $4, $5, $6, 1) RETURNING id`,
      [
        mundo.empresa,
        conversa.id,
        conta,
        tipo,
        cifradoDeTeste(mundo.empresa, "acoes_dono.dados", "{}"),
        cifradoDeTeste(mundo.empresa, "acoes_dono.resumo", "Mudar o preço."),
      ],
    );
    const id = rows[0]?.id ?? "";
    // A mudança do modo_dono só existe com o "sim" da ação (D17): a ação vai a `executando`.
    if ((o.estado ?? "executando") === "executando") {
      await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    }
    return id;
  });
}

interface CamposMudanca {
  origem?: string;
  acao_id?: string | null;
  desfaz_id?: string | null;
  conta_id?: ContaId;
  autor_nome?: string;
  tipo?: string;
  itens?: string;
  dinheiro?: boolean;
  resumo?: string;
  criado_em?: string;
}

/**
 * Grava uma linha de `mudancas_config` como o app (pool zapat_app, com o ator). `comCanal` diz se a
 * gravação leva o canal do Modo Dono, como o `aplicar` leva. Devolve o id.
 */
async function gravarMudanca(
  empresa: EmpresaId,
  ator: ContaId,
  campos: CamposMudanca = {},
  comCanal = true,
): Promise<string> {
  const v = {
    origem: "modo_dono",
    acao_id: null,
    desfaz_id: null,
    conta_id: ator,
    autor_nome: "Dona Ju",
    tipo: "mudar_preco",
    itens: ITENS_PADRAO,
    dinheiro: true,
    resumo: "Mudar o preço do Corte.",
    ...campos,
  };
  const colunas = Object.keys(v) as (keyof typeof v)[];
  const sql = `INSERT INTO public.mudancas_config (empresa_id, ${colunas.join(", ")})
               VALUES ($1, ${colunas.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`;
  const valores = [empresa, ...colunas.map((k) => v[k])];
  const executar = () =>
    a.comEmpresa(
      empresa,
      async (tx) => {
        const { rows } = await tx.query<{ id: string }>(sql, valores);
        return rows[0]?.id ?? "";
      },
      { atorId: ator },
    );
  return comCanal ? comCanalDeAuditoria("modo_dono", executar) : executar();
}

/** Como `gravarMudanca`, mas espera a recusa e devolve o erro (código e constraint). */
async function recusaDeMudanca(
  empresa: EmpresaId,
  ator: ContaId,
  campos: CamposMudanca,
  comCanal = true,
) {
  return erroDe(gravarMudanca(empresa, ator, campos, comCanal));
}

/** Lê uma linha com o pool de um SELECT do app (com o contexto da empresa). */
async function lerComoApp<T extends Record<string, unknown>>(
  empresa: EmpresaId,
  sql: string,
  valores: unknown[] = [],
  ator?: ContaId,
): Promise<T[]> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const { rows } = await tx.query<T>(sql, valores);
      return rows;
    },
    ator === undefined ? {} : { atorId: ator },
  );
}

/** Privilégios exatos de `zapat_app` numa tabela (via o dono do banco). */
async function privilegiosDo(tabela: string): Promise<Record<string, boolean>> {
  const r: Record<string, boolean> = {};
  for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
    const { rows } = await a.dono.query<{ x: boolean }>(
      "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
      [`public.${tabela}`, p],
    );
    r[p] = rows[0]?.x ?? false;
  }
  return r;
}

async function colunasComUpdate(tabela: string): Promise<string[]> {
  const { rows } = await a.dono.query<{ attname: string }>(
    `SELECT a.attname FROM pg_attribute a
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE')
      ORDER BY 1`,
    [`public.${tabela}`],
  );
  return rows.map((r) => r.attname);
}

// ---------------------------------------------------------------------------------------------
// MP-B1 a MP-B2: catálogo (RLS, privilégios, gatilhos, funções)
// ---------------------------------------------------------------------------------------------

describe("MP-B1 catálogo das duas tabelas novas", () => {
  it("ENABLE + FORCE RLS e só a política isolamento_empresa", async () => {
    const { rows } = await a.dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: string[];
    }>(
      `SELECT c.relname AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              array(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY ($1::text[]) ORDER BY 1`,
      [["avisos_email", "mudancas_config"]],
    );
    expect(rows.map((r) => r.tabela)).toEqual(["avisos_email", "mudancas_config"]);
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  it("privilégios exatos: mudancas_config só SELECT e INSERT; avisos_email com 5 colunas de andamento; nunca DELETE nem TRUNCATE", async () => {
    expect(await privilegiosDo("mudancas_config")).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
    });
    expect(await colunasComUpdate("mudancas_config")).toEqual([]);
    // UPDATE de avisos_email é por coluna: no nível da tabela é falso; a lista certa é a de abaixo.
    expect(await privilegiosDo("avisos_email")).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
    });
    expect(await colunasComUpdate("avisos_email")).toEqual([
      "enviado_em",
      "erro",
      "estado",
      "proxima_em",
      "tentativas",
    ]);
  });

  it("gatilhos exatos por tabela (sem os internos das chaves estrangeiras)", async () => {
    const gatilhos = async (tabela: string) => {
      const { rows } = await a.dono.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger
          WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
        [`public.${tabela}`],
      );
      return rows.map((r) => r.tgname);
    };
    expect(await gatilhos("mudancas_config")).toEqual([
      "mudancas_config_0_exigir_ator",
      "mudancas_config_1_ator_pessoa",
      "mudancas_config_2_valida",
      "mudancas_config_auditoria",
    ]);
    expect(await gatilhos("avisos_email")).toEqual(["avisos_email_0_exigir_ator"]);
  });
});

describe("MP-B2 as funções novas: DEFINER no schema app, invoker na validação", () => {
  it("donos_da_empresa e empresas_para_avisos: dono zapat_owner, DEFINER, STABLE, search_path fixo, só o app executa", async () => {
    const { rows } = await a.dono.query<{
      nome: string;
      prosecdef: boolean;
      provolatile: string;
      dono: string;
      proconfig: string[] | null;
      publico: boolean;
      app: boolean;
    }>(
      `SELECT p.proname AS nome, p.prosecdef, p.provolatile, pg_get_userbyid(p.proowner) AS dono,
              p.proconfig, has_function_privilege('public', p.oid, 'EXECUTE') AS publico,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = ANY ($1::text[]) ORDER BY 1`,
      [["donos_da_empresa", "empresas_para_avisos"]],
    );
    expect(rows.map((r) => r.nome)).toEqual(["donos_da_empresa", "empresas_para_avisos"]);
    for (const r of rows) {
      expect(r.prosecdef, r.nome).toBe(true);
      expect(r.provolatile, r.nome).toBe("s");
      expect(r.dono, r.nome).toBe("zapat_owner");
      expect(r.proconfig, r.nome).toContain("search_path=pg_catalog");
      expect(r.publico, r.nome).toBe(false);
      expect(r.app, r.nome).toBe(true);
    }
  });

  it("mudancas_config_valida é invoker, com search_path fixo e sem EXECUTE para PUBLIC nem para o app", async () => {
    const { rows } = await a.dono.query<{
      prosecdef: boolean;
      proconfig: string[] | null;
      publico: boolean;
      app: boolean;
    }>(
      `SELECT p.prosecdef, p.proconfig, has_function_privilege('public', p.oid, 'EXECUTE') AS publico,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = 'mudancas_config_valida'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.prosecdef).toBe(false);
    expect(rows[0]?.proconfig).toContain("search_path=pg_catalog");
    expect(rows[0]?.publico).toBe(false);
    expect(rows[0]?.app).toBe(false);
  });

  it("nada novo no schema plataforma", async () => {
    const { rows } = await a.dono.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma'
          AND (p.proname LIKE '%aviso%' OR p.proname LIKE '%mudanca%' OR p.proname LIKE '%dono%')`,
    );
    expect(rows).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// MP-B3 a MP-B5: isolamento e as funções que leem os donos
// ---------------------------------------------------------------------------------------------

describe("MP-B3 isolamento (R2) nas duas tabelas novas", () => {
  it("no contexto de B: 0 linhas de A; INSERT com empresa de A falha; FKs compostas recusam cruzamento; sem contexto, 0", async () => {
    const acaoA = await criarAcao(w);
    const mudancaA = await gravarMudanca(w.empresa, w.conta, { acao_id: acaoA });
    await a.comEmpresa(
      w.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)`,
          [w.empresa, mudancaA, w.conta],
        ),
      { atorId: w.conta },
    );
    const acaoB = await criarAcao(b);
    const mudancaB = await gravarMudanca(b.empresa, b.conta, { acao_id: acaoB });
    await a.comEmpresa(
      b.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)`,
          [b.empresa, mudancaB, b.conta],
        ),
      { atorId: b.conta },
    );

    // Leitura: B não vê nada de A, nas duas tabelas.
    expect(
      await lerComoApp(b.empresa, "SELECT id FROM public.mudancas_config WHERE empresa_id = $1", [
        w.empresa,
      ]),
    ).toEqual([]);
    expect(
      await lerComoApp(b.empresa, "SELECT id FROM public.avisos_email WHERE empresa_id = $1", [
        w.empresa,
      ]),
    ).toEqual([]);
    // Sem contexto, nada.
    const semContexto = await a.pool.query("SELECT count(*)::int AS n FROM public.mudancas_config");
    expect(semContexto.rows[0]?.n).toBe(0);

    // Gravação: INSERT com a empresa de A, no contexto de B, é recusado pela RLS.
    const invasao = await erroDe(
      a.comEmpresa(
        b.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)`,
            [w.empresa, mudancaA, w.conta],
          ),
        { atorId: b.conta },
      ),
    );
    expect(invasao.code).toBe("42501");

    // FK composta: aviso de B apontando para mudança de A, e mudança de B apontando para ação de A.
    const avisoCruzado = await erroDe(
      a.comEmpresa(
        b.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)`,
            [b.empresa, mudancaA, b.conta],
          ),
        { atorId: b.conta },
      ),
    );
    expect(avisoCruzado.code).toBe("23503");
    // Ação de outra empresa: a conferência da ação (D17) recusa antes da FK.
    const acaoCruzada = await recusaDeMudanca(b.empresa, b.conta, { acao_id: acaoA });
    expect(acaoCruzada).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });
});

describe("MP-B4 app.donos_da_empresa(): só os donos ativos da empresa do contexto", () => {
  it("A: os 2 donos ativos (com nome e e-mail); B: só o dela; sem contexto: 0; contexto que não é UUID: erro", async () => {
    const outroDono = await semearConta(a, w.empresa, { papel: "dono" });
    await semearConta(a, w.empresa, { papel: "dono", ativo: false });
    await semearConta(a, w.empresa, { papel: "funcionario" });
    await semearConta(a, w.empresa, { papel: "admin_axiordos" });

    const emA = await lerComoApp<{ conta_id: string; nome: string; email: string }>(
      w.empresa,
      "SELECT conta_id, nome, email FROM app.donos_da_empresa()",
    );
    expect(emA.map((r) => r.conta_id).sort()).toEqual([w.conta, outroDono].sort());
    const contas = await a.dono.query<{ id: string; nome: string; email: string }>(
      "SELECT id, nome, email FROM plataforma.contas WHERE id = ANY ($1::uuid[])",
      [[w.conta, outroDono]],
    );
    for (const r of emA) {
      const conta = contas.rows.find((c) => c.id === r.conta_id);
      expect(r).toMatchObject({ nome: conta?.nome, email: conta?.email });
    }

    const emB = await lerComoApp<{ conta_id: string }>(
      b.empresa,
      "SELECT conta_id FROM app.donos_da_empresa()",
    );
    expect(emB.map((r) => r.conta_id)).toEqual([b.conta]);

    const semContexto = await a.pool.query("SELECT conta_id FROM app.donos_da_empresa()");
    expect(semContexto.rows).toEqual([]);

    const cliente = await a.pool.connect();
    try {
      await cliente.query("BEGIN");
      await cliente.query("SELECT set_config('app.empresa_id', 'nao-e-um-uuid', true)");
      const erro = await erroDe(cliente.query("SELECT conta_id FROM app.donos_da_empresa()"));
      expect(erro.code).toBe("22P02");
    } finally {
      await cliente.query("ROLLBACK").catch(() => undefined);
      cliente.release(true);
    }
  });
});

describe("MP-B5 app.empresas_para_avisos(): empresas com algum dono (ativo ou não), uma vez cada", () => {
  it("A (2 donos ativos), B (1 dono ativo), C (só dono inativo, D34), D (só funcionário): exatamente A, B e C", async () => {
    await semearConta(a, w.empresa, { papel: "dono" });
    const c = await semearEmpresa(a, { nome: "Salão C" });
    await semearConta(a, c, { papel: "dono", ativo: false });
    const d = await semearEmpresa(a, { nome: "Salão D" });
    await semearConta(a, d, { papel: "funcionario" });

    const esperado = [w.empresa, b.empresa, c].sort();
    const semContexto = await a.pool.query<{ empresa_id: string }>(
      "SELECT empresa_id FROM app.empresas_para_avisos()",
    );
    expect(semContexto.rows.map((r) => r.empresa_id).sort()).toEqual(esperado);
    const noContextoDeA = await lerComoApp<{ empresa_id: string }>(
      w.empresa,
      "SELECT empresa_id FROM app.empresas_para_avisos()",
    );
    expect(noContextoDeA.map((r) => r.empresa_id).sort()).toEqual(esperado);
  });
});

// ---------------------------------------------------------------------------------------------
// MP-B6 a MP-B12: atores, origem, canal, desfazer, entradas e tipos
// ---------------------------------------------------------------------------------------------

describe("MP-B6 atores: sem ator, ator de sistema e conta diferente da do ator", () => {
  it("sem ator: 42501 ator_obrigatorio (exigir_ator)", async () => {
    const erro = await erroDe(
      a.comEmpresa(w.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.mudancas_config (empresa_id, origem, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
           VALUES ($1, 'modo_dono', $2, 'Dona Ju', 'mudar_preco', $3, true, 'Mudar.')`,
          [w.empresa, w.conta, ITENS_PADRAO],
        ),
      ),
    );
    expect(erro.code).toBe("42501");
  });

  it("ator do link e ator da secretária, e também como dono do banco: 42501 ator_de_sistema_no_modo_dono", async () => {
    for (const sistema of [ATOR_LINK_PUBLICO, ATOR_SECRETARIA]) {
      const erro = await erroDe(
        a.comEmpresa(
          w.empresa,
          (tx) =>
            tx.query(
              `INSERT INTO public.mudancas_config (empresa_id, origem, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
               VALUES ($1, 'modo_dono', $2, 'Dona Ju', 'mudar_preco', $3, true, 'Mudar.')`,
              [w.empresa, sistema, ITENS_PADRAO],
            ),
          { atorId: sistema },
        ),
      );
      expect(erro.code, sistema).toBe("42501");
      expect(erro.message, sistema).toContain("ator_de_sistema_no_modo_dono");
    }
    const comoDono = await erroDe(
      comoDonoAtor(a.dono, w.empresa, ATOR_LINK_PUBLICO, (c) =>
        c.query(
          `INSERT INTO public.mudancas_config (empresa_id, origem, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
           VALUES ($1, 'modo_dono', $2, 'Dona Ju', 'mudar_preco', $3, true, 'Mudar.')`,
          [w.empresa, ATOR_LINK_PUBLICO, ITENS_PADRAO],
        ),
      ),
    );
    expect(comoDono.code).toBe("42501");
  });

  it("conta_id diferente do ator: 42501 mudanca_conta_diferente_do_ator", async () => {
    const erro = await recusaDeMudanca(w.empresa, w.conta, { conta_id: b.conta });
    expect(erro.code).toBe("42501");
    expect(erro.message).toContain("mudanca_conta_diferente_do_ator");
  });
});

describe("MP-B7 combinações de origem, acao_id e desfaz_id", () => {
  it("as quatro combinações incoerentes dão 23514; origem 'painel' também", async () => {
    const acaoA = await criarAcao(w);
    const original = await gravarMudanca(w.empresa, w.conta, { acao_id: acaoA });
    const acaoDesfazer = await criarAcao(w, "mudar_desconto");

    // modo_dono sem ação
    const semAcao = await recusaDeMudanca(w.empresa, w.conta, { acao_id: null });
    expect(semAcao).toMatchObject({ code: "23514", constraint: "mudancas_config_origem_coerente" });
    // modo_dono com desfaz_id (aponta para uma mudança do modo_dono, então o gatilho deixa passar)
    const comDesfaz = await recusaDeMudanca(w.empresa, w.conta, { desfaz_id: original });
    expect(comDesfaz).toMatchObject({
      code: "23514",
      constraint: "mudancas_config_origem_coerente",
    });
    // desfazer com ação
    const desfazerComAcao = await recusaDeMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", acao_id: acaoDesfazer, desfaz_id: original },
      false,
    );
    expect(desfazerComAcao).toMatchObject({
      code: "23514",
      constraint: "mudancas_config_origem_coerente",
    });
    // desfazer sem desfaz_id
    const desfazerSemAlvo = await recusaDeMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", acao_id: null, desfaz_id: null },
      false,
    );
    expect(desfazerSemAlvo).toMatchObject({
      code: "23514",
      constraint: "mudancas_config_origem_coerente",
    });
    // origem que não existe: recusada pelo CHECK de origem (ou pelo de coerência, que vem antes
    // na ordem alfabética: os dois são 23514)
    const painel = await recusaDeMudanca(w.empresa, w.conta, { origem: "painel", acao_id: null });
    expect(painel.code).toBe("23514");
    expect(["mudancas_config_origem_valida", "mudancas_config_origem_coerente"]).toContain(
      painel.constraint,
    );
  });
});

describe("MP-B8 canal: o modo_dono exige o canal, o desfazer não pode tê-lo", () => {
  it("modo_dono sem app.canal: 23514 mudanca_canal_invalido", async () => {
    const acao = await criarAcao(w);
    const erro = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acao }, false);
    expect(erro.code).toBe("23514");
    expect(erro.message).toContain("mudanca_canal_invalido");
  });

  it("desfazer com app.canal = 'modo_dono': 23514 mudanca_canal_invalido", async () => {
    const original = await gravarMudanca(w.empresa, w.conta, { acao_id: await criarAcao(w) });
    const erro = await recusaDeMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", desfaz_id: original },
      true,
    );
    expect(erro.code).toBe("23514");
    expect(erro.message).toContain("mudanca_canal_invalido");
  });

  it("com o canal certo, passam: modo_dono com canal (set_config na transação) e desfazer sem canal", async () => {
    const acao = await criarAcao(w);
    const id = await a.comEmpresa(
      w.empresa,
      async (tx) => {
        await tx.query("SELECT set_config('app.canal', 'modo_dono', true)");
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.mudancas_config (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
           VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'mudar_preco', $4, true, 'Mudar o preço.') RETURNING id`,
          [w.empresa, acao, w.conta, ITENS_PADRAO],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: w.conta },
    );
    expect(id).not.toBe("");
    const desfeita = await gravarMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", desfaz_id: id },
      false,
    );
    expect(desfeita).not.toBe("");
  });
});

describe("MP-B9 desfazer uma vez, não se desfaz, e uma mudança por ação", () => {
  it("segundo desfazer da mesma mudança: 23505 em mudancas_config_desfaz_key; desfazer de desfazer: desfazer_invalido; segunda mudança da mesma ação: 23505 em mudancas_config_acao_key", async () => {
    const acao = await criarAcao(w);
    const original = await gravarMudanca(w.empresa, w.conta, { acao_id: acao });
    const primeiro = await gravarMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", desfaz_id: original },
      false,
    );
    expect(primeiro).not.toBe("");

    const segundo = await recusaDeMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", desfaz_id: original },
      false,
    );
    expect(segundo.code).toBe("23505");
    expect(segundo.constraint).toBe("mudancas_config_desfaz_key");

    const desfazerDoDesfazer = await recusaDeMudanca(
      w.empresa,
      w.conta,
      { origem: "desfazer", desfaz_id: primeiro },
      false,
    );
    expect(desfazerDoDesfazer.code).toBe("23514");
    expect(desfazerDoDesfazer.message).toContain("desfazer_invalido");

    const outra = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acao });
    expect(outra.code).toBe("23505");
    expect(outra.constraint).toBe("mudancas_config_acao_key");
  });
});

describe("MP-B10 forma e tamanho dos campos", () => {
  it("tipo fora da lista, itens que não são lista, lista vazia, 21 itens, mais de 90.000 bytes: 23514 em cada", async () => {
    // Tipo antigo ('bloquear', que a ação também tem): passa a conferência da ação e cai no CHECK.
    const acaoAntiga = await criarAcao(w, "bloquear");
    const tipoFora = await recusaDeMudanca(w.empresa, w.conta, {
      acao_id: acaoAntiga,
      tipo: "bloquear",
    });
    expect(tipoFora).toMatchObject({ code: "23514", constraint: "mudancas_config_tipo_valido" });
    const item = (i: number) => ({
      alvo: "servico",
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      nome: "X",
      antes: { precoCentavos: 1 },
      depois: { precoCentavos: 2 },
    });
    const casos: Array<[string, CamposMudanca, string]> = [
      [
        "itens objeto",
        { itens: JSON.stringify({ alvo: "servico" }) },
        "mudancas_config_itens_forma",
      ],
      ["itens lista vazia", { itens: "[]" }, "mudancas_config_itens_forma"],
      [
        "21 itens",
        { itens: JSON.stringify(Array.from({ length: 21 }, (_, i) => item(i))) },
        "mudancas_config_itens_forma",
      ],
      [
        "mais de 90.000 bytes",
        { itens: JSON.stringify([{ alvo: "servico", nome: "x".repeat(90_100) }]) },
        "mudancas_config_itens_tamanho",
      ],
      ["resumo vazio", { resumo: "" }, "mudancas_config_resumo_valido"],
      ["resumo de 4.001", { resumo: "r".repeat(4001) }, "mudancas_config_resumo_valido"],
      ["autor vazio", { autor_nome: "" }, "mudancas_config_autor_valido"],
    ];
    for (const [nome, campos, constraint] of casos) {
      // Uma ação nova por caso (a anterior sai de `executando`).
      const acao = await criarAcao(w);
      const erro = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acao, ...campos });
      expect(erro, nome).toMatchObject({ code: "23514", constraint });
    }
  });

  it("20 itens e 4.000 caracteres passam", async () => {
    const acao = await criarAcao(w);
    const itens = JSON.stringify(
      Array.from({ length: 20 }, (_, i) => ({
        alvo: "servico",
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        nome: "X",
        antes: { precoCentavos: 1 },
        depois: { precoCentavos: 2 },
      })),
    );
    const id = await gravarMudanca(w.empresa, w.conta, {
      acao_id: acao,
      itens,
      resumo: "r".repeat(4000),
    });
    expect(id).not.toBe("");
  });
});

describe("MP-B11 e MP-B12: o app não atualiza nem apaga; a hora é a do banco", () => {
  it("UPDATE e DELETE como o app: permission denied", async () => {
    const id = await gravarMudanca(w.empresa, w.conta, { acao_id: await criarAcao(w) });
    const update = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) => tx.query("UPDATE public.mudancas_config SET resumo = 'x' WHERE id = $1", [id]),
        { atorId: w.conta },
      ),
    );
    expect(update.code).toBe("42501");
    expect(update.message).toContain("permission denied");
    const apagar = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) => tx.query("DELETE FROM public.mudancas_config WHERE id = $1", [id]),
        { atorId: w.conta },
      ),
    );
    expect(apagar.code).toBe("42501");
    expect(apagar.message).toContain("permission denied");
  });

  it("criado_em mandado com data de ontem fica com a hora da gravação (não a de ontem)", async () => {
    const id = await gravarMudanca(w.empresa, w.conta, {
      acao_id: await criarAcao(w),
      criado_em: "2026-12-20T12:00:00Z",
    });
    const linhas = await lerComoApp<{ recente: boolean }>(
      w.empresa,
      `SELECT criado_em >= now() - interval '5 seconds' AS recente
         FROM public.mudancas_config WHERE id = $1`,
      [id],
      w.conta,
    );
    expect(linhas).toEqual([{ recente: true }]);
  });
});

// ---------------------------------------------------------------------------------------------
// MP-B13: fila de avisos
// ---------------------------------------------------------------------------------------------

describe("MP-B17 (D17) mudança do modo_dono só com o 'sim': ação desta empresa, executando, mesma conta e mesmo tipo", () => {
  it("a ação não existe nesta empresa: mudanca_sem_acao", async () => {
    const r = await recusaDeMudanca(w.empresa, w.conta, {
      acao_id: "00000000-0000-4000-8000-00000000ffff",
    });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação de outra empresa (B) não serve para A: mudanca_sem_acao", async () => {
    const acaoB = await criarAcao(b);
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acaoB });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação de outra empresa (B), com a conta e o tipo de A: mudanca_sem_acao (só a empresa separa)", async () => {
    const acaoB = await criarAcao(b, "mudar_preco", { conta: w.conta });
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acaoB, tipo: "mudar_preco" });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação está aberta (o 'sim' não foi dado): mudanca_sem_acao", async () => {
    const aberta = await criarAcao(w, "mudar_preco", { estado: "aberta" });
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: aberta });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação já está confirmada (não executando): mudanca_sem_acao", async () => {
    const acao = await criarAcao(w);
    await comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
      c.query(
        "UPDATE public.acoes_dono SET estado = 'confirmada', resultado = 'ok', resolvida_em = now() WHERE id = $1",
        [acao],
      ),
    );
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acao });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação é de outra conta da mesma empresa: mudanca_sem_acao", async () => {
    const outra = await semearConta(a, w.empresa);
    const acaoDeOutra = await criarAcao(w, "mudar_preco", { conta: outra });
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acaoDeOutra });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("a ação é de outro tipo: mudanca_sem_acao", async () => {
    const acao = await criarAcao(w, "mudar_desconto");
    const r = await recusaDeMudanca(w.empresa, w.conta, { acao_id: acao, tipo: "mudar_preco" });
    expect(r).toMatchObject({ code: "23514", message: "mudanca_sem_acao" });
  });

  it("com a ação executando, da mesma conta e do mesmo tipo: grava", async () => {
    const acao = await criarAcao(w, "mudar_desconto");
    const id = await gravarMudanca(w.empresa, w.conta, {
      acao_id: acao,
      tipo: "mudar_desconto",
      itens: JSON.stringify([
        {
          alvo: "regras",
          antes: { descontoMaximoPct: 10 },
          depois: { descontoMaximoPct: 15 },
        },
      ]),
    });
    expect(id).not.toBe("");
  });
});

describe("MP-B18 (D18) criado_em em milissegundos", () => {
  it("a hora gravada não tem microssegundos: date_trunc('milliseconds') não muda nada", async () => {
    const id = await gravarMudanca(w.empresa, w.conta, { acao_id: await criarAcao(w) });
    const linhas = await lerComoApp<{ truncado: boolean }>(
      w.empresa,
      `SELECT date_trunc('milliseconds', criado_em) = criado_em AS truncado
         FROM public.mudancas_config WHERE id = $1`,
      [id],
      w.conta,
    );
    expect(linhas[0]?.truncado).toBe(true);
  });
});

describe("MP-B13 avisos_email: a fila tem forma fechada e andamento só pelo app", () => {
  async function mudancaComDono(): Promise<string> {
    return gravarMudanca(w.empresa, w.conta, { acao_id: await criarAcao(w) });
  }

  async function avisar(
    mudanca: string,
    campos: Record<string, unknown> = {},
    ator: ContaId | null = w.conta,
  ) {
    const colunas = ["mudanca_id", "conta_id", ...Object.keys(campos)];
    const valores: unknown[] = [w.empresa, mudanca, w.conta, ...Object.values(campos)];
    const sql = `INSERT INTO public.avisos_email (empresa_id, ${colunas.join(", ")})
                 VALUES ($1, ${colunas.map((_, i) => `$${i + 2}`).join(", ")})`;
    const executar = () =>
      a.comEmpresa(
        w.empresa,
        (tx) => tx.query(sql, valores),
        ator === null ? {} : { atorId: ator },
      );
    return erroDe(executar());
  }

  it("estado 'aberto', tentativas 8 e -1, erro com espaço ou maiúscula: 23514 em cada", async () => {
    const m = await mudancaComDono();
    expect((await avisar(m, { estado: "aberto" })).code).toBe("23514");
    expect((await avisar(m, { tentativas: 8 })).code).toBe("23514");
    expect((await avisar(m, { tentativas: -1 })).code).toBe("23514");
    expect((await avisar(m, { erro: "erro com espaço" })).code).toBe("23514");
    expect((await avisar(m, { erro: "ERRO" })).code).toBe("23514");
  });

  it("'enviado' sem enviado_em e 'pendente' com enviado_em: 23514", async () => {
    const m = await mudancaComDono();
    expect((await avisar(m, { estado: "enviado" })).code).toBe("23514");
    expect((await avisar(m, { estado: "pendente", enviado_em: new Date() })).code).toBe("23514");
  });

  it("o mesmo dono duas vezes na mesma mudança: 23505", async () => {
    const m = await mudancaComDono();
    await lerComoApp(
      w.empresa,
      "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
      [w.empresa, m, w.conta],
      w.conta,
    );
    expect(await avisar(m)).toMatchObject({ code: "23505" });
  });

  it("UPDATE de conta_id ou mudanca_id pelo app: permission denied; DELETE: permission denied; sem ator: 42501", async () => {
    const m = await mudancaComDono();
    const id = await lerComoApp<{ id: string }>(
      w.empresa,
      "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3) RETURNING id",
      [w.empresa, m, w.conta],
      w.conta,
    );
    const avisoId = id[0]?.id ?? "";
    const trocaConta = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) =>
          tx.query("UPDATE public.avisos_email SET conta_id = $2 WHERE id = $1", [
            avisoId,
            b.conta,
          ]),
        { atorId: w.conta },
      ),
    );
    expect(trocaConta.code).toBe("42501");
    const trocaMudanca = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) =>
          tx.query("UPDATE public.avisos_email SET mudanca_id = $2 WHERE id = $1", [avisoId, m]),
        { atorId: w.conta },
      ),
    );
    expect(trocaMudanca.code).toBe("42501");
    const apagar = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) => tx.query("DELETE FROM public.avisos_email WHERE id = $1", [avisoId]),
        { atorId: w.conta },
      ),
    );
    expect(apagar.code).toBe("42501");
    expect((await avisar(m, {}, null)).code).toBe("42501");
  });

  it("o UPDATE das 5 colunas de andamento passa", async () => {
    const m = await mudancaComDono();
    const rows = await lerComoApp<{ id: string }>(
      w.empresa,
      "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3) RETURNING id",
      [w.empresa, m, w.conta],
      w.conta,
    );
    await a.comEmpresa(
      w.empresa,
      (tx) =>
        tx.query(
          `UPDATE public.avisos_email
              SET estado = 'enviado', tentativas = 1, proxima_em = now(),
                  enviado_em = now(), erro = NULL
            WHERE id = $1`,
          [rows[0]?.id],
        ),
      { atorId: w.conta },
    );
    const depois = await lerComoApp<{ estado: string }>(
      w.empresa,
      "SELECT estado FROM public.avisos_email WHERE id = $1",
      [rows[0]?.id],
      w.conta,
    );
    expect(depois).toEqual([{ estado: "enviado" }]);
  });
});

// ---------------------------------------------------------------------------------------------
// MP-B14: acoes_dono com os 7 tipos novos e os limites maiores
// ---------------------------------------------------------------------------------------------

describe("MP-B14 acoes_dono: tipos e limites", () => {
  it("a ação antiga 'bloquear' continua válida; cada um dos 7 tipos novos é aceito; 'pagar_conta' é recusado", async () => {
    for (const tipo of [
      "bloquear",
      "mudar_preco",
      "criar_servico",
      "mudar_servico",
      "mudar_horario",
      "mudar_desconto",
      "mudar_informacao",
      "mudar_atendimento",
    ]) {
      const id = await criarAcao(w, tipo);
      expect(id, tipo).not.toBe("");
    }
    const recusada = await erroDe(criarAcao(w, "pagar_conta"));
    expect(recusada.code).toBe("23514");
    expect(recusada.constraint).toBe("acoes_dono_tipo_valido");
  });

  it("dados com 80.033 bytes passa e 80.034 não; resumo com 12.033 passa e 12.034 não", async () => {
    const conversa = await abrirConversaDono(w);
    const inserir = (dados: Buffer, resumo: Buffer) =>
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
           VALUES ($1, $2, $3, 'mudar_informacao', $4, $5, 1)`,
          [w.empresa, conversa.id, w.conta, dados, resumo],
        ),
      );
    const cifra = (n: number): Buffer => {
      const buf = Buffer.alloc(n, 0x41);
      buf[0] = 0x01;
      return buf;
    };
    const resumoOk = cifra(12_033);
    await erroDe(inserir(cifra(80_034), resumoOk)).then((e) =>
      expect(e.constraint).toBe("acoes_dono_dados_cifrados"),
    );
    await erroDe(inserir(cifra(80_033), cifra(12_034))).then((e) =>
      expect(e.constraint).toBe("acoes_dono_resumo_cifrado"),
    );
    await inserir(cifra(80_033), resumoOk);
  });
});

// ---------------------------------------------------------------------------------------------
// MP-B15 e MP-B16: orçamento de R$ 0 pela regra e auditoria
// ---------------------------------------------------------------------------------------------

describe("MP-B15 orçamento de desconto pela regra: valor 0 não é gravado", () => {
  it("preço 5000 com 100 %: 23514 orcamentos_valor_valido_regra_positivo; preço 1 com 99 %: passa", async () => {
    const s = secretariaDe(a);
    const c = await cenaOrcamentos(a, s, { desconto: 100, limite: null });
    const inserir = (servico: string, preco: number, pct: number, valor: number) =>
      comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
        cx.query<{ id: string }>(
          `INSERT INTO public.orcamentos
             (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
              preco_tabela_centavos, percentual_pedido, estado, valor_centavos, valido_ate, aprovado_por)
           VALUES ($1, $2, $3, $4, 'desconto', $5, 'fixo', $6, $7, 'enviado', $8, $9, NULL)
           RETURNING id`,
          [
            c.empresa,
            c.conv.id,
            c.conv.telefoneIndice,
            c.conv.teste,
            servico,
            preco,
            pct,
            valor,
            new Date(Date.now() + 7 * 86_400_000),
          ],
        ),
      );
    const erro = await erroDe(inserir(c.corte, 5000, 100, 0));
    expect(erro).toMatchObject({
      code: "23514",
      constraint: "orcamentos_valor_valido_regra_positivo",
    });
    const um = await semearServicoOrc(a, c.empresa, { nome: "Um centavo", precoCentavos: 1 });
    const { rows } = await inserir(um, 1, 99, 1);
    expect((await orcamentoDoBanco(a, c.empresa, rows[0]?.id ?? "")).valor_centavos).toBe(1);
  });
});

describe("MP-B16 auditoria: a gravação da mudança sai com ator e canal; a fila não", () => {
  it("INSERT em mudancas_config gera 'inserir' com o ator e o canal; INSERT em avisos_email não gera linha", async () => {
    const mudanca = await gravarMudanca(w.empresa, w.conta, { acao_id: await criarAcao(w) });
    await a.comEmpresa(
      w.empresa,
      (tx) =>
        tx.query(
          "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
          [w.empresa, mudanca, w.conta],
        ),
      { atorId: w.conta },
    );
    const emMudancas = (await auditoriaComCanal(a, w.empresa, "mudancas_config")).filter(
      (l) => l.acao === "inserir",
    );
    expect(emMudancas).toHaveLength(1);
    expect(emMudancas[0]).toMatchObject({
      ator_id: w.conta,
      canal: "modo_dono",
      registro_id: mudanca,
    });
    expect(await auditoriaComCanal(a, w.empresa, "avisos_email")).toEqual([]);
  });
});
