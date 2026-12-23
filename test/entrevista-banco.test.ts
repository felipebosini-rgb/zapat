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
import { abrirConversaDono, type MundoDono, mundoDono } from "./ajudantes/modo-dono.ts";

/**
 * Entrevista guiada, banco (fatia 2.1c-2 PR B, etapa 1, EN-B): a tabela `entrevista_config` (RLS,
 * privilégios, gatilhos, CHECKs), as colunas e CHECKs acrescentados em `chamadas_dono` e em
 * `mudancas_config`, e os tipos novos de `acoes_dono` e `mudancas_config`.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const INSERIR = `INSERT INTO public.entrevista_config
  (empresa_id, ramo, situacao, resolvidos, ofertas_de_ligar, iniciada_por)
  VALUES ($1, $2, $3, $4, $5, $6)`;

/** Insere uma entrevista como o app (com o ator, salvo quando `ator` é null). */
function inserir(
  empresa: EmpresaId,
  ator: ContaId | null,
  v: {
    ramo?: string | null;
    situacao?: string;
    resolvidos?: readonly unknown[];
    ofertas?: number;
    iniciadaPor?: ContaId;
  } = {},
) {
  const valores = [
    empresa,
    v.ramo === undefined ? "salao" : v.ramo,
    v.situacao ?? "em_andamento",
    v.resolvidos ?? [],
    v.ofertas ?? 0,
    v.iniciadaPor ?? a.ator,
  ];
  return a.comEmpresa(
    empresa,
    (tx) => tx.query(INSERIR, valores),
    ator === null ? {} : { atorId: ator },
  );
}

/** Lê a linha como o dono (sem a RLS do app), com a empresa e o ator definidos. */
async function lerComoDono(empresa: EmpresaId, sql: string, valores: unknown[] = []) {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => (await c.query(sql, valores)).rows);
}

describe("EN-B1 RLS, política e gatilhos da tabela", () => {
  it("ENABLE e FORCE ligados, política isolamento_empresa e os quatro gatilhos com os nomes certos", async () => {
    const { rows } = await a.dono.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.entrevista_config'::regclass",
    );
    expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    const politicas = await a.dono.query<{ policyname: string }>(
      "SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'entrevista_config'",
    );
    expect(politicas.rows.map((r) => r.policyname)).toEqual(["isolamento_empresa"]);

    const gatilhos = await a.dono.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid = 'public.entrevista_config'::regclass AND NOT tgisinternal
        ORDER BY tgname`,
    );
    expect(gatilhos.rows.map((r) => r.tgname)).toEqual([
      "entrevista_config_0_exigir_ator",
      "entrevista_config_1_ator_pessoa",
      "entrevista_config_2_atualizado_em",
      "entrevista_config_auditoria",
    ]);
  });
});

describe("EN-B2 privilégios de zapat_app: SELECT e INSERT; UPDATE só nas colunas de andamento; sem DELETE", () => {
  it("tabela: SELECT e INSERT sim; UPDATE, DELETE e TRUNCATE não; colunas de UPDATE exatas", async () => {
    const tabela = await a.dono.query<Record<string, boolean>>(
      `SELECT has_table_privilege('zapat_app', 'public.entrevista_config', 'SELECT') AS select_,
              has_table_privilege('zapat_app', 'public.entrevista_config', 'INSERT') AS insert_,
              has_table_privilege('zapat_app', 'public.entrevista_config', 'UPDATE') AS update_,
              has_table_privilege('zapat_app', 'public.entrevista_config', 'DELETE') AS delete_,
              has_table_privilege('zapat_app', 'public.entrevista_config', 'TRUNCATE') AS truncate_`,
    );
    expect(tabela.rows[0]).toEqual({
      select_: true,
      insert_: true,
      update_: false,
      delete_: false,
      truncate_: false,
    });

    const colunas = await a.dono.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.column_privileges
        WHERE table_schema = 'public' AND table_name = 'entrevista_config'
          AND grantee = 'zapat_app' AND privilege_type = 'UPDATE'
        ORDER BY column_name`,
    );
    expect(colunas.rows.map((r) => r.column_name)).toEqual([
      "ofertas_de_ligar",
      "ramo",
      "resolvidos",
      "situacao",
      "teto_em",
    ]);
  });
});

describe("EN-B3 isolamento entre empresas", () => {
  it("a empresa A não lê, não altera e não insere na linha da B", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    const B = await semearEmpresa(a, { nome: "B" });
    const C = await semearEmpresa(a, { nome: "C" });
    await inserir(B, a.ator, { ramo: "barbearia" });

    const lida = await a.comEmpresa(
      A,
      (tx) =>
        tx.query("SELECT empresa_id FROM public.entrevista_config WHERE empresa_id = $1", [B]),
      { atorId: a.ator },
    );
    expect(lida.rowCount).toBe(0);

    const alterada = await a.comEmpresa(
      A,
      (tx) =>
        tx.query("UPDATE public.entrevista_config SET ofertas_de_ligar = 1 WHERE empresa_id = $1", [
          B,
        ]),
      { atorId: a.ator },
    );
    expect(alterada.rowCount).toBe(0);

    // Inserir com o id de outra empresa, no contexto de A: a política (WITH CHECK) recusa.
    const insercao = await erroDe(
      a.comEmpresa(A, (tx) => tx.query(INSERIR, [C, "salao", "em_andamento", [], 0, a.ator]), {
        atorId: a.ator,
      }),
    );
    expect(insercao.code).toBe("42501");

    const linhaDaB = await lerComoDono(
      B,
      "SELECT ramo, ofertas_de_ligar FROM public.entrevista_config",
    );
    expect(linhaDaB).toEqual([{ ramo: "barbearia", ofertas_de_ligar: 0 }]);
  });
});

describe("EN-B4 ator obrigatório, atores de sistema recusados", () => {
  it("sem ator: 42501 (ator_obrigatorio) no INSERT", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    const erro = await erroDe(inserir(A, null));
    expect(erro.code).toBe("42501");
  });

  it("secretária e link público: 42501 ao gravar a entrevista", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    for (const ator of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO]) {
      const erro = await erroDe(inserir(A, ator, { iniciadaPor: ator }));
      expect(erro.code).toBe("42501");
    }
  });
});

describe("EN-B5 sem DELETE e sem alterar a identidade da linha", () => {
  it("DELETE: 42501 mesmo com ator", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    await inserir(A, a.ator);
    const erro = await erroDe(
      a.comEmpresa(
        A,
        (tx) => tx.query("DELETE FROM public.entrevista_config WHERE empresa_id = $1", [A]),
        {
          atorId: a.ator,
        },
      ),
    );
    expect(erro.code).toBe("42501");
  });

  it.each([
    ["iniciada_por", "SET iniciada_por = $2"],
    ["iniciada_em", "SET iniciada_em = now() + interval '1 day'"],
    ["empresa_id", "SET empresa_id = $2"],
  ])("UPDATE de %s: 42501", async (_coluna, atribuicao) => {
    const A = await semearEmpresa(a, { nome: "A" });
    const C = await semearEmpresa(a, { nome: "C" });
    await inserir(A, a.ator);
    const valores = atribuicao.includes("$2") ? [A, C] : [A];
    const erro = await erroDe(
      a.comEmpresa(
        A,
        (tx) =>
          tx.query(`UPDATE public.entrevista_config ${atribuicao} WHERE empresa_id = $1`, valores),
        { atorId: a.ator },
      ),
    );
    expect(erro.code).toBe("42501");
  });
});

describe("EN-B6 CHECKs: ramo, situação, blocos, ofertas (23514 com o nome do CHECK)", () => {
  it("os quatro ramos são aceitos; ramo fora da lista e situação fora da lista (incluindo 'pausada') recusam", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    for (const ramo of ["barbearia", "salao", "oficina", "outro"]) {
      const B = await semearEmpresa(a, { nome: `Ramo ${ramo}` });
      await inserir(B, a.ator, { ramo });
    }
    expect(await erroDe(inserir(A, a.ator, { ramo: "padaria" }))).toMatchObject({
      code: "23514",
      constraint: "entrevista_config_ramo_valido",
    });
    expect(await erroDe(inserir(A, a.ator, { situacao: "pronta" }))).toMatchObject({
      code: "23514",
      constraint: "entrevista_config_situacao_valida",
    });
    expect(await erroDe(inserir(A, a.ator, { situacao: "pausada" }))).toMatchObject({
      code: "23514",
      constraint: "entrevista_config_situacao_valida",
    });
  });

  it("bloco fora da lista, NULL dentro do array, 5 itens: todos em entrevista_config_resolvidos_validos", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    const esperado = { code: "23514", constraint: "entrevista_config_resolvidos_validos" };
    expect(await erroDe(inserir(A, a.ator, { resolvidos: ["pagamento"] }))).toMatchObject(esperado);
    expect(await erroDe(inserir(A, a.ator, { resolvidos: ["contato", null] }))).toMatchObject(
      esperado,
    );
    expect(await erroDe(inserir(A, a.ator, { resolvidos: [null] }))).toMatchObject(esperado);
    expect(
      await erroDe(
        inserir(A, a.ator, {
          resolvidos: ["contato", "politicas", "descontos", "perguntas", "contato"],
        }),
      ),
    ).toMatchObject(esperado);
  });

  it("os quatro blocos válidos, sem repetir, passam", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    await inserir(A, a.ator, { resolvidos: ["contato", "politicas", "descontos", "perguntas"] });
    const linhas = await lerComoDono(
      A,
      "SELECT cardinality(resolvidos) AS n FROM public.entrevista_config",
    );
    expect(linhas).toEqual([{ n: 4 }]);
  });

  it("ofertas 3 e -1: entrevista_config_ofertas_validas", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    for (const ofertas of [3, -1]) {
      expect(await erroDe(inserir(A, a.ator, { ofertas }))).toMatchObject({
        code: "23514",
        constraint: "entrevista_config_ofertas_validas",
      });
    }
  });
});

describe("EN-B7 auditoria com o ator", () => {
  it("INSERT e UPDATE de andamento deixam uma linha cada na auditoria, com o ator; UPDATE sem mudança não deixa", async () => {
    const A = await semearEmpresa(a, { nome: "A" });
    await inserir(A, a.ator);
    await a.comEmpresa(
      A,
      (tx) =>
        tx.query("UPDATE public.entrevista_config SET ofertas_de_ligar = 1 WHERE empresa_id = $1", [
          A,
        ]),
      { atorId: a.ator },
    );
    await a.comEmpresa(
      A,
      (tx) =>
        tx.query("UPDATE public.entrevista_config SET ofertas_de_ligar = 1 WHERE empresa_id = $1", [
          A,
        ]),
      { atorId: a.ator },
    );
    const linhas = await lerComoDono(
      A,
      `SELECT acao, ator_id::text AS ator FROM public.auditoria
        WHERE tabela = 'entrevista_config' ORDER BY criado_em, id`,
    );
    expect(linhas).toEqual([
      { acao: "inserir", ator: a.ator },
      { acao: "alterar", ator: a.ator },
    ]);
  });
});

describe("EN-B8 aviso_na_ligacao (mudancas_config) e tipos novos", () => {
  /** Uma ação `executando` do mesmo tipo e conta, como a mudança do modo_dono exige (D17). */
  async function acaoExecutando(mundo: MundoDono, tipo: string): Promise<string> {
    const conversa = await abrirConversaDono(mundo);
    return comoDonoAtor(a.dono, mundo.empresa, mundo.conta, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.acoes_dono
           (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
         VALUES ($1, $2, $3, $4, $5, $6, 1) RETURNING id`,
        [
          mundo.empresa,
          conversa.id,
          mundo.conta,
          tipo,
          cifradoDeTeste(mundo.empresa, "acoes_dono.dados", "{}"),
          cifradoDeTeste(mundo.empresa, "acoes_dono.resumo", "Mudar o preço."),
        ],
      );
      const id = rows[0]?.id ?? "";
      await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
      return id;
    });
  }

  function gravarMudanca(
    mundo: MundoDono,
    campos: {
      acaoId?: string | null;
      desfazId?: string | null;
      dinheiro: boolean;
      avisoNaLigacao: boolean;
      origem: string;
      tipo?: string;
    },
    comCanal: boolean,
  ) {
    const executar = () =>
      a.comEmpresa(
        mundo.empresa,
        (tx) =>
          tx.query<{ id: string }>(
            `INSERT INTO public.mudancas_config
               (empresa_id, origem, acao_id, desfaz_id, conta_id, autor_nome, tipo, itens,
                dinheiro, resumo, aviso_na_ligacao)
             VALUES ($1, $2, $3, $4, $5, 'Dona Ju', $6, '[{"alvo":"horario"}]'::jsonb, $7, 'Mudança.', $8)
             RETURNING id`,
            [
              mundo.empresa,
              campos.origem,
              campos.acaoId ?? null,
              campos.desfazId ?? null,
              mundo.conta,
              campos.tipo ?? "mudar_preco",
              campos.dinheiro,
              campos.avisoNaLigacao,
            ],
          ),
        { atorId: mundo.conta },
      );
    return comCanal ? comCanalDeAuditoria("modo_dono", executar) : executar();
  }

  it("aviso na ligação só com dinheiro numa mudança do modo_dono: sem dinheiro, 23514", async () => {
    const mundo = await mundoDono(a, { nome: "Salão A" });
    const acao = await acaoExecutando(mundo, "mudar_informacao");
    expect(
      await erroDe(
        gravarMudanca(
          mundo,
          {
            acaoId: acao,
            dinheiro: false,
            avisoNaLigacao: true,
            origem: "modo_dono",
            tipo: "mudar_informacao",
          },
          true,
        ),
      ),
    ).toMatchObject({ code: "23514", constraint: "mudancas_config_aviso_na_ligacao_coerente" });
  });

  it("aviso na ligação com dinheiro numa mudança do modo_dono: aceita", async () => {
    const mundo = await mundoDono(a, { nome: "Salão A" });
    const acao = await acaoExecutando(mundo, "mudar_preco");
    const r = await gravarMudanca(
      mundo,
      { acaoId: acao, dinheiro: true, avisoNaLigacao: true, origem: "modo_dono" },
      true,
    );
    expect(r.rowCount).toBe(1);
  });

  it("aviso na ligação no desfazer: 23514 (o aviso só vem da mudança de dinheiro do modo_dono)", async () => {
    const mundo = await mundoDono(a, { nome: "Salão A" });
    const acao = await acaoExecutando(mundo, "mudar_preco");
    const original = await gravarMudanca(
      mundo,
      { acaoId: acao, dinheiro: true, avisoNaLigacao: false, origem: "modo_dono" },
      true,
    );
    const desfazId = original.rows[0]?.id ?? null;
    expect(
      await erroDe(
        gravarMudanca(
          mundo,
          { desfazId, dinheiro: true, avisoNaLigacao: true, origem: "desfazer" },
          false,
        ),
      ),
    ).toMatchObject({ code: "23514", constraint: "mudancas_config_aviso_na_ligacao_coerente" });
  });

  it("o padrão de aviso_na_ligacao é false, e os tipos novos entram nos dois CHECKs de tipo", async () => {
    const mundo = await mundoDono(a, { nome: "Salão A" });
    const acao = await acaoExecutando(mundo, "ligar_secretaria");
    const r = await comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        mundo.empresa,
        (tx) =>
          tx.query<{ aviso: boolean }>(
            `INSERT INTO public.mudancas_config
               (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
             VALUES ($1, 'modo_dono', $2, $3, 'Dona Ju', 'ligar_secretaria',
                     '[{"alvo":"secretaria","antes":{"ligada":false},"depois":{"ligada":true}}]'::jsonb,
                     false, 'Ligar.')
             RETURNING aviso_na_ligacao AS aviso`,
            [mundo.empresa, acao, mundo.conta],
          ),
        { atorId: mundo.conta },
      ),
    );
    expect(r.rows[0]?.aviso).toBe(false);
  });
});

describe("EN-B9 colunas acrescentadas em chamadas_dono", () => {
  it("o índice parcial de chamadas da entrevista existe, com o WHERE entrevista", async () => {
    const { rows } = await a.dono.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'chamadas_dono_entrevista_idx'",
    );
    expect(rows[0]?.indexdef).toMatch(/\(empresa_id, conversa_dono_id\) WHERE \(?entrevista\)?$/);
  });

  it("entrevista é boolean, NOT NULL, padrão false", async () => {
    const { rows } = await a.dono.query<{
      data_type: string;
      is_nullable: string;
      column_default: string;
    }>(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'chamadas_dono' AND column_name = 'entrevista'`,
    );
    expect(rows[0]).toEqual({ data_type: "boolean", is_nullable: "NO", column_default: "false" });
  });
});
