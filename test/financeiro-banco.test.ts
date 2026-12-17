import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { pct } from "../src/dominio/dinheiro.ts";
import { CATEGORIAS_PADRAO, FORMAS, ORIGENS, TIPOS } from "../src/dominio/financeiro.ts";
import { ErroCifra } from "../src/seguranca/cifra.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  cifradoDeTeste,
  comoDonoAtor,
  decifradoDeTeste,
  erroDe,
  fecharAmbiente,
  prepararCifra,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import {
  auditoriaDe,
  cenarioFinanceiro,
  desfazendo,
  diaDeHoje,
  inserirEntradaComTaxa,
  inserirLancamento,
  lancamentosDe,
  manual,
  SQL_INSERIR_LANCAMENTO,
  semearAtendimento,
  semearCategoria,
  semearContaAvulsa,
  semearContaFixa,
  somaLiquidaPorSql,
  valoresLancamento,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5a, banco: FB1 a FB14. Integração com o PostgreSQL real, pelo papel zapat_app. */

let a: Ambiente;
let c: Cenario;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioFinanceiro(a);
});

const TABELAS = [
  "categorias_financeiras",
  "contas_fixas",
  "contas_avulsas",
  "financeiro_config",
  "lancamentos",
] as const;

// ---------------------------------------------------------------------------------------------
// FB1. catálogo
// ---------------------------------------------------------------------------------------------

describe("FB1. catálogo das 5 tabelas e das 5 funções", () => {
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
      [[...TABELAS]],
    );
    expect(rows.map((r) => r.tabela)).toEqual([...TABELAS].sort());
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  it("privilégios exatos: lancamentos só SELECT e INSERT; as outras com UPDATE só nas colunas listadas; ninguém com DELETE ou TRUNCATE", async () => {
    const privilegios = async (tabela: string) => {
      const r: Record<string, boolean> = {};
      for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        const { rows } = await a.dono.query<{ x: boolean }>(
          "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
          [`public.${tabela}`, p],
        );
        r[p] = rows[0]?.x ?? false;
      }
      return r;
    };
    const colunasComUpdate = async (tabela: string) => {
      const { rows } = await a.dono.query<{ attname: string }>(
        `SELECT a.attname FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE')
          ORDER BY 1`,
        [`public.${tabela}`],
      );
      return rows.map((r) => r.attname);
    };
    const sem = { SELECT: true, INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false };
    for (const t of TABELAS) {
      expect(await privilegios(t), t).toEqual(sem);
    }
    expect(await colunasComUpdate("lancamentos")).toEqual([]);
    expect(await colunasComUpdate("categorias_financeiras")).toEqual(["ativa", "nome"]);
    expect(await colunasComUpdate("contas_fixas")).toEqual([
      "ativa",
      "categoria_id",
      "categoria_padrao",
      "dia_vencimento",
      "nome",
      "valor_aproximado_centavos",
    ]);
    expect(await colunasComUpdate("contas_avulsas")).toEqual([
      "cancelada_em",
      "categoria_id",
      "categoria_padrao",
      "descricao",
      "valor_centavos",
      "vencimento",
    ]);
    expect(await colunasComUpdate("financeiro_config")).toEqual([
      "taxa_credito_bp",
      "taxa_debito_bp",
    ]);
  });

  it("triggers esperados, por tabela", async () => {
    const triggers = async (tabela: string) => {
      const { rows } = await a.dono.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger
          WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
        [`public.${tabela}`],
      );
      return rows.map((r) => r.tgname);
    };
    const padrao = (t: string) => [
      `${t}_0_exigir_ator`,
      `${t}_1_ator_pessoa`,
      `${t}_2_atualizado_em`,
      `${t}_auditoria`,
    ];
    expect(await triggers("categorias_financeiras")).toEqual(padrao("categorias_financeiras"));
    expect(await triggers("contas_fixas")).toEqual(padrao("contas_fixas"));
    expect(await triggers("financeiro_config")).toEqual(padrao("financeiro_config"));
    expect(await triggers("contas_avulsas")).toEqual([
      "contas_avulsas_0_exigir_ator",
      "contas_avulsas_1_ator_pessoa",
      "contas_avulsas_2_atualizado_em",
      "contas_avulsas_3_sem_pagamento",
      "contas_avulsas_auditoria",
    ]);
    expect(await triggers("lancamentos")).toEqual([
      "lancamentos_0_exigir_ator",
      "lancamentos_1_ator_pessoa",
      "lancamentos_2_inserir",
      "lancamentos_3_imutavel",
      "lancamentos_auditoria",
      "lancamentos_estornar_taxa",
    ]);
  });

  it("as 5 funções novas: invoker, search_path = pg_catalog, sem EXECUTE para PUBLIC nem para o app", async () => {
    const nomes = [
      "financeiro_ator_pessoa",
      "lancamento_antes_de_inserir",
      "lancamento_imutavel",
      "lancamento_estornar_taxa",
      "conta_avulsa_sem_pagamento",
    ];
    const { rows } = await a.dono.query<{
      nome: string;
      prosecdef: boolean;
      config: string[] | null;
      app_executa: boolean;
      public_executa: boolean;
      retorno: string;
    }>(
      `SELECT p.proname AS nome, p.prosecdef, p.proconfig AS config,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app_executa,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_executa,
              pg_get_function_result(p.oid) AS retorno
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = ANY ($1::text[]) ORDER BY 1`,
      [nomes],
    );
    expect(rows.map((r) => r.nome)).toEqual([...nomes].sort());
    for (const f of rows) {
      expect(f.prosecdef, `${f.nome} é invoker`).toBe(false);
      expect(f.config, `${f.nome} search_path`).toEqual(["search_path=pg_catalog"]);
      expect(f.public_executa, `${f.nome} sem EXECUTE para PUBLIC`).toBe(false);
      expect(f.app_executa, `${f.nome} sem EXECUTE para o app`).toBe(false);
      expect(f.retorno, `${f.nome} é função de trigger`).toBe("trigger");
    }
  });

  it("os índices únicos parciais e a restrição de um desfazer só existem como projetados", async () => {
    const { rows } = await a.dono.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'lancamentos' ORDER BY 1`,
    );
    const def = (n: string) => rows.find((r) => r.indexname === n)?.indexdef ?? "";
    expect(def("lancamentos_atendimento_vez_key")).toContain(
      "UNIQUE INDEX lancamentos_atendimento_vez_key",
    );
    expect(def("lancamentos_atendimento_vez_key")).toContain("(empresa_id, agendamento_id, vez)");
    expect(def("lancamentos_atendimento_vez_key")).toContain(
      "WHERE ((origem = 'atendimento'::text) AND (estorno_de IS NULL))",
    );
    expect(def("lancamentos_conta_fixa_vez_key")).toContain(
      "(empresa_id, conta_fixa_id, referencia_mes, vez)",
    );
    expect(def("lancamentos_conta_avulsa_vez_key")).toContain("(empresa_id, conta_avulsa_id, vez)");
    expect(def("lancamentos_taxa_de_key")).toContain("(empresa_id, taxa_de)");
    expect(def("lancamentos_mes_idx")).toContain("(empresa_id, data)");
    expect(def("lancamentos_estorno_de_key")).toContain("(empresa_id, estorno_de)");
  });
});

// ---------------------------------------------------------------------------------------------
// FB2. R13 no banco
// ---------------------------------------------------------------------------------------------

describe("FB2. R13: centavos inteiros, de 1 a R$ 1.000.000,00", () => {
  it.each([0, -100, 100_000_001])("lancamentos recusa valor %i", async (valor) => {
    const e = await erroDe(inserirLancamento(a, c.empresa, manual({ valor })));
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("lancamentos_valor_valido");
  });

  it("aceita os dois extremos", async () => {
    await inserirLancamento(a, c.empresa, manual({ valor: 1 }));
    await inserirLancamento(a, c.empresa, manual({ valor: 100_000_000 }));
  });

  it("10.5 como parâmetro não é inteiro (22P02)", async () => {
    const e = await erroDe(inserirLancamento(a, c.empresa, manual({ valor: 10.5 })));
    expect(e.code).toBe("22P02");
  });

  it("contas_avulsas.valor_centavos: 0, negativo, grande e 10.5", async () => {
    for (const valor of [0, -1, 100_000_001]) {
      const e = await erroDe(semearContaAvulsa(a, c.empresa, { valor }));
      expect(e.constraint, String(valor)).toBe("contas_avulsas_valor_valido");
    }
    const e = await erroDe(semearContaAvulsa(a, c.empresa, { valor: 10.5 }));
    expect(e.code).toBe("22P02");
  });

  it("contas_fixas.valor_aproximado_centavos: 0, negativo, grande e 10.5", async () => {
    for (const valorAproximado of [0, -1, 100_000_001]) {
      const e = await erroDe(semearContaFixa(a, c.empresa, { nome: "x", valorAproximado }));
      expect(e.constraint, String(valorAproximado)).toBe("contas_fixas_valor_valido");
    }
    const e = await erroDe(semearContaFixa(a, c.empresa, { nome: "y", valorAproximado: 10.5 }));
    expect(e.code).toBe("22P02");
    // Sem valor aproximado também vale (é opcional).
    await semearContaFixa(a, c.empresa, { nome: "z", valorAproximado: null });
  });

  it("taxas: -1 e 2001 recusadas; 0 e 2000 aceitas", async () => {
    const gravar = (debito: number | null, credito: number | null) =>
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.financeiro_config (empresa_id, taxa_debito_bp, taxa_credito_bp)
             VALUES ($1, $2, $3)
             ON CONFLICT (empresa_id) DO UPDATE
               SET taxa_debito_bp = EXCLUDED.taxa_debito_bp, taxa_credito_bp = EXCLUDED.taxa_credito_bp`,
            [c.empresa, debito, credito],
          ),
        { atorId: a.ator },
      );
    expect((await erroDe(gravar(-1, null))).constraint).toBe(
      "financeiro_config_taxa_debito_valida",
    );
    expect((await erroDe(gravar(2001, null))).constraint).toBe(
      "financeiro_config_taxa_debito_valida",
    );
    expect((await erroDe(gravar(null, -1))).constraint).toBe(
      "financeiro_config_taxa_credito_valida",
    );
    expect((await erroDe(gravar(null, 2001))).constraint).toBe(
      "financeiro_config_taxa_credito_valida",
    );
    await gravar(0, 2000);
    await gravar(null, null);
  });
});

// ---------------------------------------------------------------------------------------------
// FB3. R14
// ---------------------------------------------------------------------------------------------

describe("FB3. R14: lançamento não se edita nem se apaga", () => {
  it("como zapat_app: UPDATE, DELETE e TRUNCATE dão permission denied", async () => {
    await inserirLancamento(a, c.empresa, manual());
    const upd = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) => tx.query("UPDATE public.lancamentos SET valor_centavos = 1"),
        {
          atorId: a.ator,
        },
      ),
    );
    expect(upd.code).toBe("42501");
    expect(upd.message).toMatch(/permission denied/);
    const del = await erroDe(
      a.comEmpresa(c.empresa, (tx) => tx.query("DELETE FROM public.lancamentos"), {
        atorId: a.ator,
      }),
    );
    expect(del.code).toBe("42501");
    expect(del.message).toMatch(/permission denied/);
    const tru = await erroDe(a.pool.query("TRUNCATE public.lancamentos"));
    expect(tru.message).toMatch(/permission denied/);
    // O UPDATE de uma coluna qualquer (até a descrição) também.
    const col = await erroDe(
      a.comEmpresa(c.empresa, (tx) => tx.query("UPDATE public.lancamentos SET descricao = NULL"), {
        atorId: a.ator,
      }),
    );
    expect(col.message).toMatch(/permission denied/);
  });

  it("criado_em é sempre o relógio do banco, mesmo se o INSERT mandar outro", async () => {
    await comoDonoAtor(a.dono, c.empresa, a.ator, (d) =>
      d.query(
        `INSERT INTO public.lancamentos
           (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, origem, criado_em)
         VALUES ($1, 'entrou', 100, CURRENT_DATE, 'pix', 'outras_entradas', 'manual',
                 '2000-01-01T00:00:00Z')`,
        [c.empresa],
      ),
    );
    const [linha] = await lancamentosDe(a, c.empresa);
    expect(linha?.criado_em.getUTCFullYear()).toBeGreaterThan(2000);
    expect(Math.abs(Date.now() - (linha?.criado_em.getTime() ?? 0))).toBeLessThan(10 * 60_000);
  });

  it("como dono do banco: UPDATE e DELETE dão lancamento_imutavel (42501)", async () => {
    await inserirLancamento(a, c.empresa, manual());
    const upd = await erroDe(
      comoDonoAtor(a.dono, c.empresa, a.ator, (d) =>
        d.query("UPDATE public.lancamentos SET valor_centavos = 1"),
      ),
    );
    expect(upd.code).toBe("42501");
    expect(upd.message).toBe("lancamento_imutavel");
    const del = await erroDe(
      comoDonoAtor(a.dono, c.empresa, a.ator, (d) => d.query("DELETE FROM public.lancamentos")),
    );
    expect(del.code).toBe("42501");
    expect(del.message).toBe("lancamento_imutavel");
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// FB4. R2
// ---------------------------------------------------------------------------------------------

describe("FB4. R2: uma empresa não vê nem liga dado de outra", () => {
  it("B não vê o lançamento de A, e não desfaz nem liga nada de A", async () => {
    const b = await semearEmpresa(a, { nome: "Outra" });
    const idA = await inserirLancamento(a, c.empresa, manual({ valor: 777 }));
    const atend = await semearAtendimento(a, c);
    const fixa = await semearContaFixa(a, c.empresa);
    const avulsa = await semearContaAvulsa(a, c.empresa);
    const cat = await semearCategoria(a, c.empresa, { tipo: "entrou", nome: "Aulas" });

    const vistoPorB = await a.comEmpresa(
      b,
      async (tx) => (await tx.query("SELECT id FROM public.lancamentos")).rows.length,
      { atorId: a.ator },
    );
    expect(vistoPorB).toBe(0);
    const vistoPorA = await a.comEmpresa(
      c.empresa,
      async (tx) => (await tx.query("SELECT id FROM public.lancamentos")).rows.length,
      { atorId: a.ator },
    );
    expect(vistoPorA).toBe(1);

    const desfazerDeA = await erroDe(inserirLancamento(a, b, desfazendo(idA)));
    expect(desfazerDeA.constraint).toBe("lancamentos_estorno_de_fk");

    const ligacoes: [string, Parameters<typeof manual>[0], string][] = [
      [
        "agendamento",
        { origem: "atendimento", agendamentoId: atend, categoriaPadrao: "atendimentos" },
        "lancamentos_agendamento_fk",
      ],
      [
        "conta fixa",
        {
          tipo: "saiu",
          origem: "conta_fixa",
          contaFixaId: fixa,
          referenciaMes: "2026-12-01",
          categoriaPadrao: "aluguel",
        },
        "lancamentos_conta_fixa_fk",
      ],
      [
        "conta avulsa",
        {
          tipo: "saiu",
          origem: "conta_avulsa",
          contaAvulsaId: avulsa,
          categoriaPadrao: "outras_saidas",
        },
        "lancamentos_conta_avulsa_fk",
      ],
      ["categoria", { categoriaId: cat, categoriaPadrao: null }, "lancamentos_categoria_fk"],
    ];
    for (const [nome, campos, restricao] of ligacoes) {
      const e = await erroDe(inserirLancamento(a, b, manual(campos)));
      expect(e.code, nome).toBe("23503");
      expect(e.constraint, nome).toBe(restricao);
    }
    // Conta fixa e avulsa de A não entram no molde de B.
    const fixaDeB = await erroDe(
      a.comEmpresa(
        b,
        (tx) =>
          tx.query(
            `INSERT INTO public.contas_fixas (empresa_id, nome, categoria_id, dia_vencimento, inicio_mes)
             VALUES ($1, 'x', $2, 5, '2026-12-01')`,
            [b, cat],
          ),
        { atorId: a.ator },
      ),
    );
    expect(fixaDeB.constraint).toBe("contas_fixas_categoria_fk");
    expect(await somaLiquidaPorSql(a, b)).toBe(0);
  });

  it("não se grava lançamento com a empresa de outro contexto", async () => {
    const b = await semearEmpresa(a, { nome: "Outra" });
    const e = await erroDe(
      a.comEmpresa(
        b,
        (tx) => tx.query(SQL_INSERIR_LANCAMENTO, valoresLancamento(c.empresa, manual())),
        { atorId: a.ator },
      ),
    );
    expect(e.code).toBe("42501");
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// FB5. coerência
// ---------------------------------------------------------------------------------------------

describe("FB5. coerência de origem, categoria e vínculos", () => {
  it("atendimento sem agendamento", async () => {
    const e = await erroDe(
      inserirLancamento(
        a,
        c.empresa,
        manual({ origem: "atendimento", categoriaPadrao: "atendimentos" }),
      ),
    );
    expect(e.constraint).toBe("lancamentos_origem_coerente");
  });

  it("conta fixa sem referência de mês, e referência no dia 2", async () => {
    const fixa = await semearContaFixa(a, c.empresa);
    const base = {
      tipo: "saiu",
      origem: "conta_fixa",
      contaFixaId: fixa,
      categoriaPadrao: "aluguel",
    };
    const sem = await erroDe(inserirLancamento(a, c.empresa, manual(base)));
    expect(sem.constraint).toBe("lancamentos_origem_coerente");
    const dia2 = await erroDe(
      inserirLancamento(a, c.empresa, manual({ ...base, referenciaMes: "2026-12-02" })),
    );
    expect(dia2.constraint).toBe("lancamentos_origem_coerente");
    await inserirLancamento(a, c.empresa, manual({ ...base, referenciaMes: "2026-12-01" }));
  });

  it("taxa com outra categoria", async () => {
    const entrada = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 10000, forma: "cartao_credito" }),
    );
    const e = await erroDe(
      inserirLancamento(a, c.empresa, {
        tipo: "saiu",
        valor: 199,
        data: diaDeHoje(),
        forma: "cartao_credito",
        categoriaPadrao: "outras_saidas",
        origem: "taxa_cartao",
        taxaDe: entrada,
        taxaBp: 199,
      }),
    );
    expect(e.constraint).toBe("lancamentos_origem_coerente");
  });

  it("manual com agendamento, com vez ou com taxa", async () => {
    const atend = await semearAtendimento(a, c);
    const comAgendamento = await erroDe(
      inserirLancamento(a, c.empresa, manual({ agendamentoId: atend })),
    );
    expect(comAgendamento.constraint).toBe("lancamentos_origem_coerente");
    const comVez = await erroDe(inserirLancamento(a, c.empresa, manual({ vez: 1 })));
    expect(comVez.constraint).toBe("lancamentos_origem_coerente");
    const comTaxa = await erroDe(inserirLancamento(a, c.empresa, manual({ taxaBp: 199 })));
    expect(comTaxa.constraint).toBe("lancamentos_origem_coerente");
  });

  it("categoria pronta de saída num 'entrou' (e o contrário)", async () => {
    const e = await erroDe(
      inserirLancamento(a, c.empresa, manual({ tipo: "entrou", categoriaPadrao: "aluguel" })),
    );
    expect(e.constraint).toBe("lancamentos_categoria_padrao_valida");
    const e2 = await erroDe(
      inserirLancamento(a, c.empresa, manual({ tipo: "saiu", categoriaPadrao: "atendimentos" })),
    );
    expect(e2.constraint).toBe("lancamentos_categoria_padrao_valida");
    const e3 = await erroDe(
      inserirLancamento(a, c.empresa, manual({ categoriaPadrao: "inventada" })),
    );
    expect(e3.constraint).toBe("lancamentos_categoria_padrao_valida");
  });

  it("todas as categorias prontas do código são aceitas no tipo certo e recusadas no outro", async () => {
    for (const [chave, def] of Object.entries(CATEGORIAS_PADRAO)) {
      await inserirLancamento(a, c.empresa, manual({ tipo: def.tipo, categoriaPadrao: chave }));
      const outro = def.tipo === "entrou" ? "saiu" : "entrou";
      const e = await erroDe(
        inserirLancamento(a, c.empresa, manual({ tipo: outro, categoriaPadrao: chave })),
      );
      expect(e.constraint, chave).toBe("lancamentos_categoria_padrao_valida");
    }
  });

  it("as listas do código batem com os CHECK (tipo, forma, origem)", async () => {
    for (const tipo of TIPOS) {
      await inserirLancamento(a, c.empresa, manual({ tipo }));
    }
    for (const forma of FORMAS) {
      const campos = forma.startsWith("cartao") ? manual({ forma }) : manual({ forma });
      await inserirLancamento(a, c.empresa, campos);
    }
    // Os CHECK são avaliados em ordem alfabética; por isso o tipo inválido leva categoria própria
    // (assim "categoria_padrao_valida" e "uma_categoria" passam e sobra só "tipo_valido").
    const eTipo = await erroDe(
      inserirLancamento(
        a,
        c.empresa,
        manual({
          tipo: "x",
          categoriaPadrao: null,
          categoriaId: "0198a7c0-0000-7000-8000-000000000999",
        }),
      ),
    );
    expect(eTipo.constraint).toBe("lancamentos_tipo_valido");
    const eForma = await erroDe(inserirLancamento(a, c.empresa, manual({ forma: "cheque" })));
    expect(eForma.constraint).toBe("lancamentos_forma_valida");
    const eOrigem = await erroDe(inserirLancamento(a, c.empresa, manual({ origem: "x" })));
    expect(["lancamentos_origem_coerente", "lancamentos_origem_valida"]).toContain(
      eOrigem.constraint,
    );
    expect(ORIGENS).toHaveLength(5);
  });

  it("categoria própria de tipo errado, nenhuma categoria e duas categorias", async () => {
    const deSaida = await semearCategoria(a, c.empresa, { tipo: "saiu", nome: "Material" });
    const deEntrada = await semearCategoria(a, c.empresa, { tipo: "entrou", nome: "Aulas" });
    const errada = await erroDe(
      inserirLancamento(
        a,
        c.empresa,
        manual({ tipo: "entrou", categoriaId: deSaida, categoriaPadrao: null }),
      ),
    );
    expect(errada.code).toBe("23503");
    expect(errada.constraint).toBe("lancamentos_categoria_fk");
    await inserirLancamento(
      a,
      c.empresa,
      manual({ tipo: "entrou", categoriaId: deEntrada, categoriaPadrao: null }),
    );
    const nenhuma = await erroDe(
      inserirLancamento(a, c.empresa, manual({ categoriaPadrao: null })),
    );
    expect(nenhuma.constraint).toBe("lancamentos_uma_categoria");
    const duas = await erroDe(
      inserirLancamento(
        a,
        c.empresa,
        manual({ categoriaId: deEntrada, categoriaPadrao: "outras_entradas" }),
      ),
    );
    expect(duas.constraint).toBe("lancamentos_uma_categoria");
  });
});

// ---------------------------------------------------------------------------------------------
// FB6. desfazer no banco
// ---------------------------------------------------------------------------------------------

describe("FB6. desfazer (estorno) no banco", () => {
  it("o estorno copia o original, mesmo se o app mandar outros valores", async () => {
    const motivo = cifradoDeTeste(c.empresa, "lancamentos.descricao", "Lancei errado");
    const original = await inserirLancamento(
      a,
      c.empresa,
      manual({
        tipo: "saiu",
        valor: 5000,
        forma: "dinheiro",
        categoriaPadrao: "aluguel",
        data: diaDeHoje(-3),
      }),
    );
    const estorno = await inserirLancamento(
      a,
      c.empresa,
      desfazendo(original, {
        tipo: "entrou",
        valor: 1,
        data: diaDeHoje(),
        forma: "pix",
        categoriaPadrao: "outras_entradas",
        origem: "manual",
        descricao: motivo,
        autorId: "00000000-0000-4000-8000-0000000000ff",
      }),
    );
    const linhas = await lancamentosDe(a, c.empresa);
    const o = linhas.find((l) => l.id === original);
    const e = linhas.find((l) => l.id === estorno);
    expect(e).toMatchObject({
      tipo: "saiu",
      valor_centavos: 5000,
      forma: "dinheiro",
      categoria_padrao: "aluguel",
      origem: "manual",
      estorno_de: original,
      autor_id: a.ator,
    });
    // Decisão 1: a data é a do original; o dia em que desfez fica em criado_em.
    expect(e?.data).toBe(o?.data);
    expect(e?.data).toBe(diaDeHoje(-3));
    expect(e?.descricao).not.toBeNull();
    expect(decifradoDeTeste(c.empresa, "lancamentos.descricao", e?.descricao as Buffer)).toBe(
      "Lancei errado",
    );
    expect(await somaLiquidaPorSql(a, c.empresa)).toBe(0);
  });

  it("basta mandar o original: o banco preenche o resto", async () => {
    const original = await inserirLancamento(a, c.empresa, manual({ valor: 321 }));
    await inserirLancamento(a, c.empresa, desfazendo(original));
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(2);
    expect(linhas[1]).toMatchObject({ valor_centavos: 321, estorno_de: original });
  });

  it("o segundo estorno dá lancamentos_estorno_de_key", async () => {
    const original = await inserirLancamento(a, c.empresa, manual());
    await inserirLancamento(a, c.empresa, desfazendo(original));
    const e = await erroDe(inserirLancamento(a, c.empresa, desfazendo(original)));
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("lancamentos_estorno_de_key");
  });

  it("estornar um estorno dá lancamentos_estorno_de_original", async () => {
    const original = await inserirLancamento(a, c.empresa, manual());
    const estorno = await inserirLancamento(a, c.empresa, desfazendo(original));
    const e = await erroDe(inserirLancamento(a, c.empresa, desfazendo(estorno)));
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("lancamentos_estorno_de_original");
  });

  it("estornar só a taxa dá lancamentos_taxa_com_a_entrada; estornar a entrada desfaz a taxa sozinho", async () => {
    const { entrada, taxa } = await inserirEntradaComTaxa(a, c.empresa, {
      valor: 10000,
      bp: 499,
      taxa: 499,
    });
    const soTaxa = await erroDe(inserirLancamento(a, c.empresa, desfazendo(taxa)));
    expect(soTaxa.code).toBe("23514");
    expect(soTaxa.constraint).toBe("lancamentos_taxa_com_a_entrada");
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(2);

    const estornoEntrada = await inserirLancamento(a, c.empresa, desfazendo(entrada));
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(4);
    const estornoTaxa = linhas.find((l) => l.estorno_de === taxa);
    expect(estornoTaxa).toBeDefined();
    expect(estornoTaxa).toMatchObject({
      tipo: "saiu",
      valor_centavos: 499,
      origem: "taxa_cartao",
      forma: "cartao_credito",
      taxa_de: entrada,
      taxa_bp: 499,
      autor_id: a.ator,
    });
    expect(linhas.find((l) => l.id === estornoEntrada)?.estorno_de).toBe(entrada);
    // As 4 linhas somam zero em cada sentido.
    const entrou = linhas
      .filter((l) => l.tipo === "entrou")
      .reduce((s, l) => s + (l.estorno_de === null ? l.valor_centavos : -l.valor_centavos), 0);
    const saiu = linhas
      .filter((l) => l.tipo === "saiu")
      .reduce((s, l) => s + (l.estorno_de === null ? l.valor_centavos : -l.valor_centavos), 0);
    expect(entrou).toBe(0);
    expect(saiu).toBe(0);
    // Depois disso a taxa já tem estorno: desfazer de novo a taxa é "já desfeito".
    const denovo = await erroDe(inserirLancamento(a, c.empresa, desfazendo(taxa)));
    expect(denovo.constraint).toBe("lancamentos_estorno_de_key");
  });

  it("desfazer entrada sem taxa não cria nada além do próprio estorno", async () => {
    const original = await inserirLancamento(a, c.empresa, manual({ forma: "cartao_credito" }));
    await inserirLancamento(a, c.empresa, desfazendo(original));
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(2);
  });

  it("o estorno inexistente dá lancamentos_estorno_de_fk", async () => {
    const e = await erroDe(
      inserirLancamento(a, c.empresa, desfazendo("0198a7c0-0000-7000-8000-000000000999")),
    );
    expect(e.code).toBe("23503");
    expect(e.constraint).toBe("lancamentos_estorno_de_fk");
  });
});

// ---------------------------------------------------------------------------------------------
// FB7. a vez
// ---------------------------------------------------------------------------------------------

describe("FB7. coluna vez: um pagamento ativo por vínculo", () => {
  it("atendimento: o segundo recebimento ativo é recusado; depois de desfazer entra a vez 2", async () => {
    const atend = await semearAtendimento(a, c);
    const receber = (extra: Parameters<typeof manual>[0] = {}) =>
      inserirLancamento(
        a,
        c.empresa,
        manual({
          origem: "atendimento",
          agendamentoId: atend,
          categoriaPadrao: "atendimentos",
          ...extra,
        }),
      );
    // A vez mandada pelo app é ignorada.
    const primeiro = await receber({ vez: 99 });
    expect((await lancamentosDe(a, c.empresa))[0]?.vez).toBe(1);
    const e = await erroDe(receber());
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("lancamentos_vinculo_ativo");
    await inserirLancamento(a, c.empresa, desfazendo(primeiro));
    await receber({ vez: 1 });
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas.map((l) => [l.estorno_de === null ? "pag" : "est", l.vez])).toEqual([
      ["pag", 1],
      ["est", 1],
      ["pag", 2],
    ]);
    // E um terceiro: o segundo ainda está ativo.
    expect((await erroDe(receber())).constraint).toBe("lancamentos_vinculo_ativo");
  });

  it("conta fixa: por mês (outro mês entra) e vez 2 depois de desfazer", async () => {
    const fixa = await semearContaFixa(a, c.empresa);
    const pagar = (mes: string, extra: Parameters<typeof manual>[0] = {}) =>
      inserirLancamento(
        a,
        c.empresa,
        manual({
          tipo: "saiu",
          origem: "conta_fixa",
          contaFixaId: fixa,
          referenciaMes: mes,
          categoriaPadrao: "aluguel",
          ...extra,
        }),
      );
    const dezembro = await pagar("2026-12-01", { vez: 7 });
    expect((await erroDe(pagar("2026-12-01"))).constraint).toBe("lancamentos_vinculo_ativo");
    await pagar("2026-11-01");
    await inserirLancamento(a, c.empresa, desfazendo(dezembro));
    await pagar("2026-12-01");
    const linhas = await lancamentosDe(a, c.empresa);
    const dez = linhas.filter((l) => l.referencia_mes === "2026-12-01");
    expect(dez.map((l) => l.vez)).toEqual([1, 1, 2]);
    expect(linhas.find((l) => l.referencia_mes === "2026-11-01")?.vez).toBe(1);
  });

  it("conta avulsa: uma ativa por vez, e vez 2 depois de desfazer", async () => {
    const conta = await semearContaAvulsa(a, c.empresa);
    const pagar = () =>
      inserirLancamento(
        a,
        c.empresa,
        manual({
          tipo: "saiu",
          origem: "conta_avulsa",
          contaAvulsaId: conta,
          categoriaPadrao: "outras_saidas",
        }),
      );
    const primeiro = await pagar();
    expect((await erroDe(pagar())).constraint).toBe("lancamentos_vinculo_ativo");
    await inserirLancamento(a, c.empresa, desfazendo(primeiro));
    await pagar();
    const vezes = (await lancamentosDe(a, c.empresa)).map((l) => l.vez);
    expect(vezes).toEqual([1, 1, 2]);
  });

  it("o índice único recusa duas vezes iguais mesmo se a trigger errasse (inserção concorrente)", async () => {
    const atend = await semearAtendimento(a, c);
    const t1 = await a.pool.connect();
    const t2 = await a.pool.connect();
    try {
      for (const t of [t1, t2]) {
        await t.query("BEGIN");
        await t.query(
          "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
          [c.empresa, a.ator],
        );
      }
      const campos = manual({
        origem: "atendimento",
        agendamentoId: atend,
        categoriaPadrao: "atendimentos",
      });
      await t1.query(SQL_INSERIR_LANCAMENTO, valoresLancamento(c.empresa, campos));
      // t2 não enxerga a linha de t1 (não confirmada): calcula a mesma vez e espera no índice.
      const segundo = t2.query(SQL_INSERIR_LANCAMENTO, valoresLancamento(c.empresa, campos));
      const assistido = erroDe(segundo);
      await new Promise((r) => setTimeout(r, 200));
      await t1.query("COMMIT");
      const e = await assistido;
      expect(e.code).toBe("23505");
      expect(e.constraint).toBe("lancamentos_atendimento_vez_key");
    } finally {
      await t2.query("ROLLBACK").catch(() => undefined);
      t1.release();
      t2.release();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// FB8. taxa conferida pelo banco
// ---------------------------------------------------------------------------------------------

describe("FB8. a taxa do cartão é conferida pelo banco", () => {
  const taxa = (entrada: string, extra: Parameters<typeof manual>[0] = {}) => ({
    tipo: "saiu",
    valor: 499,
    data: diaDeHoje(),
    forma: "cartao_credito",
    categoriaPadrao: "taxa_cartao",
    origem: "taxa_cartao",
    taxaDe: entrada,
    taxaBp: 499,
    ...extra,
  });

  it("a taxa certa entra; o valor diferente do meio-para-cima é recusado", async () => {
    const entrada = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 10000, forma: "cartao_credito" }),
    );
    for (const errado of [498, 500, 1]) {
      const e = await erroDe(inserirLancamento(a, c.empresa, taxa(entrada, { valor: errado })));
      expect(e.code, String(errado)).toBe("23514");
      expect(e.constraint, String(errado)).toBe("lancamentos_taxa_exata");
    }
    await inserirLancamento(a, c.empresa, taxa(entrada));
  });

  it("arredonda meio para cima: 12345 a 3,99 % é 493, não 492 nem 494", async () => {
    const entrada = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 12345, forma: "cartao_debito" }),
    );
    const base = taxa(entrada, { forma: "cartao_debito", taxaBp: 399 });
    for (const errado of [492, 494]) {
      const e = await erroDe(inserirLancamento(a, c.empresa, { ...base, valor: errado }));
      expect(e.constraint).toBe("lancamentos_taxa_exata");
    }
    await inserirLancamento(a, c.empresa, { ...base, valor: 493 });
  });

  it("entrada em dinheiro, outra data ou outra forma são recusadas", async () => {
    const emDinheiro = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 10000, forma: "dinheiro" }),
    );
    const e1 = await erroDe(inserirLancamento(a, c.empresa, taxa(emDinheiro)));
    expect(e1.constraint).toBe("lancamentos_taxa_exata");

    const entrada = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 10000, forma: "cartao_credito" }),
    );
    const e2 = await erroDe(
      inserirLancamento(a, c.empresa, taxa(entrada, { data: diaDeHoje(-1) })),
    );
    expect(e2.constraint).toBe("lancamentos_taxa_exata");
    const e3 = await erroDe(
      inserirLancamento(a, c.empresa, taxa(entrada, { forma: "cartao_debito" })),
    );
    expect(e3.constraint).toBe("lancamentos_taxa_exata");
  });

  it("taxa de uma saída, de outra taxa ou de entrada inexistente", async () => {
    const saida = await inserirLancamento(
      a,
      c.empresa,
      manual({ tipo: "saiu", valor: 10000, forma: "cartao_credito" }),
    );
    expect((await erroDe(inserirLancamento(a, c.empresa, taxa(saida)))).constraint).toBe(
      "lancamentos_taxa_exata",
    );
    const { taxa: t } = await inserirEntradaComTaxa(a, c.empresa, {
      valor: 10000,
      bp: 499,
      taxa: 499,
    });
    expect((await erroDe(inserirLancamento(a, c.empresa, taxa(t)))).constraint).toBe(
      "lancamentos_taxa_exata",
    );
    const inexistente = await erroDe(
      inserirLancamento(a, c.empresa, taxa("0198a7c0-0000-7000-8000-000000000999")),
    );
    expect(inexistente.constraint).toBe("lancamentos_taxa_de_fk");
  });

  it("taxa de entrada já desfeita é recusada", async () => {
    const entrada = await inserirLancamento(
      a,
      c.empresa,
      manual({ valor: 10000, forma: "cartao_credito" }),
    );
    await inserirLancamento(a, c.empresa, desfazendo(entrada));
    const e = await erroDe(inserirLancamento(a, c.empresa, taxa(entrada)));
    expect(e.constraint).toBe("lancamentos_taxa_exata");
  });

  it("segunda taxa da mesma entrada dá lancamentos_taxa_de_key", async () => {
    const { entrada } = await inserirEntradaComTaxa(a, c.empresa, {
      valor: 10000,
      bp: 499,
      taxa: 499,
    });
    const e = await erroDe(inserirLancamento(a, c.empresa, taxa(entrada)));
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("lancamentos_taxa_de_key");
  });
});

// ---------------------------------------------------------------------------------------------
// FB9. pct do TypeScript igual ao do banco
// ---------------------------------------------------------------------------------------------

describe("FB9. pct do TypeScript é igual à conta do banco", () => {
  it("1000 pares sorteados", async () => {
    const centavos: number[] = [];
    const bps: number[] = [];
    for (let i = 0; i < 1000; i++) {
      centavos.push(randomInt(1, 100_000_001));
      bps.push(randomInt(1, 2001));
    }
    // Pares de borda: terminam em .5 exato (meio para cima).
    for (const [cc, bp] of [
      [250, 100],
      [150, 100],
      [5, 1000],
      [1, 5000],
    ] as const) {
      centavos.push(cc);
      bps.push(bp);
    }
    const { rows } = await a.dono.query<{ v: string }>(
      `SELECT ((c::bigint * bp + 5000) / 10000)::text AS v
         FROM unnest($1::int[], $2::int[]) WITH ORDINALITY AS t(c, bp, n) ORDER BY n`,
      [centavos, bps],
    );
    expect(rows).toHaveLength(centavos.length);
    rows.forEach((r, i) => {
      expect(pct(centavos[i] as number, bps[i] as number), `${centavos[i]} x ${bps[i]}`).toBe(
        Number(r.v),
      );
    });
  });
});

// ---------------------------------------------------------------------------------------------
// FB10. ator
// ---------------------------------------------------------------------------------------------

describe("FB10. ator obrigatório, ator de sistema barrado, autor é o ator", () => {
  const inserts: Record<
    (typeof TABELAS)[number],
    (e: string) => { sql: string; valores: unknown[] }
  > = {
    categorias_financeiras: (e) => ({
      sql: "INSERT INTO public.categorias_financeiras (empresa_id, tipo, nome) VALUES ($1, 'saiu', 'X')",
      valores: [e],
    }),
    contas_fixas: (e) => ({
      sql: `INSERT INTO public.contas_fixas (empresa_id, nome, categoria_padrao, dia_vencimento, inicio_mes)
            VALUES ($1, 'X', 'aluguel', 5, '2026-12-01')`,
      valores: [e],
    }),
    contas_avulsas: (e) => ({
      sql: `INSERT INTO public.contas_avulsas (empresa_id, descricao, categoria_padrao, valor_centavos, vencimento)
            VALUES ($1, $2, 'outras_saidas', 100, '2026-12-31')`,
      valores: [e, cifradoDeTeste(e as typeof c.empresa, "contas_avulsas.descricao", "X")],
    }),
    financeiro_config: (e) => ({
      sql: "INSERT INTO public.financeiro_config (empresa_id, taxa_debito_bp) VALUES ($1, 100)",
      valores: [e],
    }),
    lancamentos: (e) => ({
      sql: SQL_INSERIR_LANCAMENTO,
      valores: valoresLancamento(e as typeof c.empresa, manual()),
    }),
  };

  it("sem ator: 42501 ator_obrigatorio nas 5 tabelas", async () => {
    for (const t of TABELAS) {
      const { sql, valores } = inserts[t](c.empresa);
      const e = await erroDe(comoDono(a.dono, c.empresa, (d) => d.query(sql, valores)));
      expect(e.code, t).toBe("42501");
      expect(e.message, t).toBe("ator_obrigatorio");
    }
  });

  it("ATOR_SECRETARIA e ATOR_LINK_PUBLICO: 42501 ator_de_sistema_no_financeiro nas 5 tabelas", async () => {
    for (const ator of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO]) {
      for (const t of TABELAS) {
        const { sql, valores } = inserts[t](c.empresa);
        const e = await erroDe(
          a.comEmpresa(c.empresa, (tx) => tx.query(sql, valores), { atorId: ator }),
        );
        expect(e.code, `${t} ${ator}`).toBe("42501");
        expect(e.message, `${t} ${ator}`).toBe("ator_de_sistema_no_financeiro");
      }
    }
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("os literais do SQL batem com src/dominio/atores.ts", async () => {
    const { rows } = await a.dono.query<{ prosrc: string }>(
      `SELECT p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = 'financeiro_ator_pessoa'`,
    );
    const fonte = rows[0]?.prosrc ?? "";
    expect(fonte).toContain(ATOR_LINK_PUBLICO);
    expect(fonte).toContain(ATOR_SECRETARIA);
  });

  it("uma conta de pessoa grava; o autor é sempre o ator da transação", async () => {
    const outro = "0198a7c0-0000-7000-8000-0000000000ee";
    const id = await inserirLancamento(a, c.empresa, manual({ autorId: outro }));
    const linha = (await lancamentosDe(a, c.empresa)).find((l) => l.id === id);
    expect(linha?.autor_id).toBe(a.ator);
  });
});

// ---------------------------------------------------------------------------------------------
// FB11. auditoria
// ---------------------------------------------------------------------------------------------

describe("FB11. auditoria", () => {
  it("lançamento, estorno e estorno da taxa", async () => {
    const { entrada } = await inserirEntradaComTaxa(a, c.empresa, {
      valor: 10000,
      bp: 499,
      taxa: 499,
    });
    await inserirLancamento(a, c.empresa, desfazendo(entrada));
    const linhas = await auditoriaDe(a, c.empresa, "lancamentos");
    // entrada, taxa, estorno da entrada e estorno da taxa.
    expect(linhas).toHaveLength(4);
    for (const l of linhas) {
      expect(l.acao).toBe("inserir");
      expect(l.ator_id).toBe(a.ator);
    }
    expect(linhas.filter((l) => l.depois?.estorno_de != null)).toHaveLength(2);
  });

  it("categoria, conta fixa, conta avulsa e taxas: criar, editar e desativar", async () => {
    const cat = await semearCategoria(a, c.empresa, { tipo: "saiu", nome: "Material" });
    const fixa = await semearContaFixa(a, c.empresa);
    const avulsa = await semearContaAvulsa(a, c.empresa);
    await a.comEmpresa(
      c.empresa,
      async (tx) => {
        await tx.query(
          "UPDATE public.categorias_financeiras SET nome = 'Material novo' WHERE id = $1",
          [cat],
        );
        await tx.query("UPDATE public.categorias_financeiras SET ativa = false WHERE id = $1", [
          cat,
        ]);
        await tx.query("UPDATE public.contas_fixas SET dia_vencimento = 10 WHERE id = $1", [fixa]);
        await tx.query("UPDATE public.contas_fixas SET ativa = false WHERE id = $1", [fixa]);
        await tx.query("UPDATE public.contas_avulsas SET valor_centavos = 1 WHERE id = $1", [
          avulsa,
        ]);
        await tx.query(
          "INSERT INTO public.financeiro_config (empresa_id, taxa_debito_bp, taxa_credito_bp) VALUES ($1, 199, 499)",
          [c.empresa],
        );
        await tx.query("UPDATE public.financeiro_config SET taxa_credito_bp = 500");
      },
      { atorId: a.ator },
    );
    const acoes = async (t: string) => (await auditoriaDe(a, c.empresa, t)).map((l) => l.acao);
    expect(await acoes("categorias_financeiras")).toEqual(["inserir", "alterar", "alterar"]);
    expect(await acoes("contas_fixas")).toEqual(["inserir", "alterar", "alterar"]);
    expect(await acoes("contas_avulsas")).toEqual(["inserir", "alterar"]);
    expect(await acoes("financeiro_config")).toEqual(["inserir", "alterar"]);
    for (const t of [
      "categorias_financeiras",
      "contas_fixas",
      "contas_avulsas",
      "financeiro_config",
    ]) {
      for (const l of await auditoriaDe(a, c.empresa, t)) {
        expect(l.ator_id, t).toBe(a.ator);
      }
    }
  });

  it("salvar sem mudar nada não gera auditoria", async () => {
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          "INSERT INTO public.financeiro_config (empresa_id, taxa_debito_bp) VALUES ($1, 100)",
          [c.empresa],
        ),
      { atorId: a.ator },
    );
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.financeiro_config SET taxa_debito_bp = 100"),
      { atorId: a.ator },
    );
    expect(await auditoriaDe(a, c.empresa, "financeiro_config")).toHaveLength(1);
  });

  it("a descrição só aparece cifrada (em hexadecimal) na auditoria", async () => {
    const texto = "SEGREDO-DA-DESCRICAO-4242";
    await inserirLancamento(
      a,
      c.empresa,
      manual({ descricao: cifradoDeTeste(c.empresa, "lancamentos.descricao", texto) }),
    );
    const [linha] = await auditoriaDe(a, c.empresa, "lancamentos");
    const descricao = String(linha?.depois?.descricao);
    expect(descricao.startsWith("\\x01")).toBe(true);
    expect(JSON.stringify(linha)).not.toContain(texto);
  });
});

// ---------------------------------------------------------------------------------------------
// FB12. cifra
// ---------------------------------------------------------------------------------------------

describe("FB12. a descrição é gravada cifrada", () => {
  const MARCADOR = "MARCADOR-FINANCEIRO-7731";

  function formas(texto: string): string[] {
    const bytes = Buffer.from(texto, "utf8");
    return [texto, bytes.toString("hex"), bytes.toString("base64").replace(/=+$/, "")];
  }

  it("primeiro byte 0x01 e o marcador não aparece em claro, em hexadecimal nem em base64", async () => {
    await inserirLancamento(
      a,
      c.empresa,
      manual({ descricao: cifradoDeTeste(c.empresa, "lancamentos.descricao", MARCADOR) }),
    );
    await semearContaAvulsa(a, c.empresa, { descricao: MARCADOR });
    const lido = (await lancamentosDe(a, c.empresa))[0]?.descricao as Buffer;
    expect(lido[0]).toBe(0x01);
    expect(decifradoDeTeste(c.empresa, "lancamentos.descricao", lido)).toBe(MARCADOR);

    const tudo = await comoDonoAtor(a.dono, c.empresa, a.ator, async (d) => {
      const r = await d.query<{ t: string }>(
        `SELECT to_jsonb(l)::text AS t FROM public.lancamentos l
         UNION ALL SELECT to_jsonb(x)::text FROM public.contas_avulsas x
         UNION ALL SELECT to_jsonb(y)::text FROM public.auditoria y`,
      );
      return r.rows.map((x) => x.t).join("\n");
    });
    expect(tudo.length).toBeGreaterThan(100);
    for (const f of formas(MARCADOR)) {
      expect(tudo, f).not.toContain(f);
    }
  });

  it("texto em claro é recusado (formato) em lancamentos e contas_avulsas", async () => {
    const claro = Buffer.from(MARCADOR, "utf8");
    const e = await erroDe(inserirLancamento(a, c.empresa, manual({ descricao: claro })));
    expect(e.constraint).toBe("lancamentos_descricao_cifrada");
    const f = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.contas_avulsas (empresa_id, descricao, categoria_padrao, valor_centavos, vencimento)
             VALUES ($1, $2, 'outras_saidas', 100, '2026-12-31')`,
            [c.empresa, claro],
          ),
        { atorId: a.ator },
      ),
    );
    expect(f.constraint).toBe("contas_avulsas_descricao_cifrada");
  });

  it("tamanhos: lancamento até 633 bytes (200 caracteres); conta avulsa até 393 (120)", async () => {
    await inserirLancamento(
      a,
      c.empresa,
      manual({ descricao: cifradoDeTeste(c.empresa, "lancamentos.descricao", "ç".repeat(200)) }),
    );
    const grande = await erroDe(
      inserirLancamento(
        a,
        c.empresa,
        manual({ descricao: cifradoDeTeste(c.empresa, "lancamentos.descricao", "ç".repeat(400)) }),
      ),
    );
    expect(grande.constraint).toBe("lancamentos_descricao_cifrada");
    await semearContaAvulsa(a, c.empresa, { descricao: "ç".repeat(120) });
    const grandeConta = await erroDe(
      semearContaAvulsa(a, c.empresa, { descricao: "ç".repeat(250) }),
    );
    expect(grandeConta.constraint).toBe("contas_avulsas_descricao_cifrada");
  });

  it("bytes copiados para outra empresa ou outro campo não decifram", async () => {
    const b = await semearEmpresa(a, { nome: "Outra" });
    const cifrador = await prepararCifra(b);
    const bytes = cifradoDeTeste(c.empresa, "lancamentos.descricao", MARCADOR);
    await inserirLancamento(a, c.empresa, manual({ descricao: bytes }));
    // O banco aceita (só confere o formato) ...
    await inserirLancamento(a, b, manual({ descricao: bytes }));
    const deB = (await lancamentosDe(a, b))[0]?.descricao as Buffer;
    // ... mas a chave e o AAD da empresa B recusam.
    expect(() => cifrador.decifrar("lancamentos.descricao", deB)).toThrow(ErroCifra);
    // E o campo errado, na mesma empresa, também.
    const deA = (await lancamentosDe(a, c.empresa))[0]?.descricao as Buffer;
    expect(() => decifradoDeTeste(c.empresa, "contas_avulsas.descricao", deA)).toThrow(ErroCifra);
  });
});

// ---------------------------------------------------------------------------------------------
// FB13. conta avulsa
// ---------------------------------------------------------------------------------------------

describe("FB13. conta avulsa: paga não muda nem cancela", () => {
  const pagarAvulsa = (conta: string) =>
    inserirLancamento(
      a,
      c.empresa,
      manual({
        tipo: "saiu",
        origem: "conta_avulsa",
        contaAvulsaId: conta,
        categoriaPadrao: "outras_saidas",
      }),
    );
  const atualizar = (sql: string, valores: unknown[]) =>
    a.comEmpresa(c.empresa, (tx) => tx.query(sql, valores), { atorId: a.ator });

  it("com pagamento ativo não se cancela nem se edita (contas_avulsas_paga)", async () => {
    const conta = await semearContaAvulsa(a, c.empresa);
    await pagarAvulsa(conta);
    const cancelar = await erroDe(
      atualizar("UPDATE public.contas_avulsas SET cancelada_em = now() WHERE id = $1", [conta]),
    );
    expect(cancelar.code).toBe("23514");
    expect(cancelar.constraint).toBe("contas_avulsas_paga");
    const editar = await erroDe(
      atualizar("UPDATE public.contas_avulsas SET valor_centavos = 1 WHERE id = $1", [conta]),
    );
    expect(editar.constraint).toBe("contas_avulsas_paga");
  });

  it("pagar conta cancelada dá lancamentos_conta_indisponivel", async () => {
    const conta = await semearContaAvulsa(a, c.empresa, { cancelada: true });
    const e = await erroDe(pagarAvulsa(conta));
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("lancamentos_conta_indisponivel");
  });

  it("depois de desfazer o pagamento, cancelar passa (e pagar de novo é recusado)", async () => {
    const conta = await semearContaAvulsa(a, c.empresa);
    const pagamento = await pagarAvulsa(conta);
    await inserirLancamento(a, c.empresa, desfazendo(pagamento));
    await atualizar("UPDATE public.contas_avulsas SET cancelada_em = now() WHERE id = $1", [conta]);
    const e = await erroDe(pagarAvulsa(conta));
    expect(e.constraint).toBe("lancamentos_conta_indisponivel");
  });

  it("conta avulsa inexistente dá lancamentos_conta_avulsa_fk", async () => {
    const e = await erroDe(pagarAvulsa("0198a7c0-0000-7000-8000-000000000999"));
    expect(e.code).toBe("23503");
    expect(e.constraint).toBe("lancamentos_conta_avulsa_fk");
  });
});

// ---------------------------------------------------------------------------------------------
// FB14. cadastros
// ---------------------------------------------------------------------------------------------

describe("FB14. restrições dos cadastros", () => {
  it("categoria: nome sem espaço nas pontas, até 40, único sem diferenciar maiúsculas; tipo não muda", async () => {
    await semearCategoria(a, c.empresa, { tipo: "saiu", nome: "Material" });
    const dup = await erroDe(semearCategoria(a, c.empresa, { tipo: "entrou", nome: "MATERIAL" }));
    expect(dup.code).toBe("23505");
    expect(dup.constraint).toBe("categorias_financeiras_nome_idx");
    for (const nome of [" Material", "", "x".repeat(41)]) {
      const e = await erroDe(semearCategoria(a, c.empresa, { tipo: "saiu", nome }));
      expect(e.constraint, JSON.stringify(nome)).toBe("categorias_financeiras_nome_valido");
    }
    await semearCategoria(a, c.empresa, { tipo: "saiu", nome: "x".repeat(40) });
    const tipo = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) => tx.query("UPDATE public.categorias_financeiras SET tipo = 'entrou'"),
        {
          atorId: a.ator,
        },
      ),
    );
    expect(tipo.message).toMatch(/permission denied/);
    const apagar = await erroDe(
      a.comEmpresa(c.empresa, (tx) => tx.query("DELETE FROM public.categorias_financeiras"), {
        atorId: a.ator,
      }),
    );
    expect(apagar.message).toMatch(/permission denied/);
  });

  it("conta fixa: dia de 1 a 31, início no dia 1, saída, uma categoria só", async () => {
    for (const dia of [0, 32]) {
      const e = await erroDe(semearContaFixa(a, c.empresa, { nome: `d${dia}`, dia }));
      expect(e.constraint).toBe("contas_fixas_dia_valido");
    }
    await semearContaFixa(a, c.empresa, { nome: "d1", dia: 1 });
    await semearContaFixa(a, c.empresa, { nome: "d31", dia: 31 });
    const inicio = await erroDe(
      semearContaFixa(a, c.empresa, { nome: "i", inicioMes: "2026-12-02" }),
    );
    expect(inicio.constraint).toBe("contas_fixas_inicio_dia_1");
    const dup = await erroDe(semearContaFixa(a, c.empresa, { nome: "D1" }));
    expect(dup.constraint).toBe("contas_fixas_nome_idx");
    const entrada = await erroDe(
      semearContaFixa(a, c.empresa, { nome: "e", categoriaPadrao: "atendimentos" }),
    );
    expect(entrada.constraint).toBe("contas_fixas_categoria_padrao_valida");
    const deEntrada = await semearCategoria(a, c.empresa, { tipo: "entrou", nome: "Aulas" });
    const errada = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.contas_fixas (empresa_id, nome, categoria_id, dia_vencimento, inicio_mes)
             VALUES ($1, 'z', $2, 5, '2026-12-01')`,
            [c.empresa, deEntrada],
          ),
        { atorId: a.ator },
      ),
    );
    expect(errada.constraint).toBe("contas_fixas_categoria_fk");
  });

  it("conta avulsa: vencimento obrigatório, saída, categoria de saída", async () => {
    const semVencimento = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.contas_avulsas (empresa_id, descricao, categoria_padrao, valor_centavos)
             VALUES ($1, $2, 'outras_saidas', 100)`,
            [c.empresa, cifradoDeTeste(c.empresa, "contas_avulsas.descricao", "x")],
          ),
        { atorId: a.ator },
      ),
    );
    expect(semVencimento.code).toBe("23502");
    const entrada = await erroDe(
      semearContaAvulsa(a, c.empresa, { categoriaPadrao: "atendimentos" }),
    );
    expect(entrada.constraint).toBe("contas_avulsas_categoria_padrao_valida");
  });

  it("financeiro_config: uma linha por empresa", async () => {
    const inserir = () =>
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query("INSERT INTO public.financeiro_config (empresa_id) VALUES ($1)", [c.empresa]),
        { atorId: a.ator },
      );
    await inserir();
    const e = await erroDe(inserir());
    expect(e.code).toBe("23505");
  });
});
