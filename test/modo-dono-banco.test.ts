import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
} from "./ajudantes/agenda.ts";
import {
  autorizarTelefone,
  desligarTelefone,
  envelhecerAcao,
  indiceDe,
  type MundoDono,
  mundoDono,
  semearConta,
  telefonePessoal,
} from "./ajudantes/modo-dono.ts";
import {
  apagarPasta,
  aprovarComoDono,
  cenaOrcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  semearPedido,
} from "./ajudantes/orcamentos.ts";
import { ctxDe, secretariaDe, vezDe } from "./ajudantes/secretaria.ts";

/** Fatia 2.1b, banco: DA1 a DA9. Integração com o PostgreSQL real, pelos papéis zapat_app e zapat_owner. */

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

const TABELAS = [
  "acoes_dono",
  "chamadas_dono",
  "conversas_dono",
  "historico_dono",
  "mensagens_dono",
  "referencias_dono",
  "telefones_dono",
] as const;

// ---------------------------------------------------------------------------------------------
// Semeadura direta (dono do banco, com a conta como ator)
// ---------------------------------------------------------------------------------------------

interface OpcoesConversaSql {
  conta?: ContaId;
  canal?: "simulador" | "whatsapp";
  indice?: Buffer | null;
  ator?: ContaId;
}

async function inserirConversa(m: MundoDono, o: OpcoesConversaSql = {}): Promise<string> {
  const canal = o.canal ?? "simulador";
  const indice =
    o.indice !== undefined
      ? o.indice
      : canal === "whatsapp"
        ? await indiceDe(m.empresa, telefonePessoal(1))
        : null;
  return comoDonoAtor(a.dono, m.empresa, o.ator ?? o.conta ?? m.conta, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.conversas_dono
         (empresa_id, conta_id, canal, telefone_indice, modelo_atual, contexto_empresa, versao_prompt)
       VALUES ($1, $2, $3, $4, 'claude-haiku-5-5', 'Contexto', 'v1') RETURNING id`,
      [m.empresa, o.conta ?? m.conta, canal, indice],
    );
    return rows[0]?.id ?? "";
  });
}

async function comoApp<T>(
  m: MundoDono,
  ator: ContaId | null,
  fn: (
    q: (sql: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>,
  ) => Promise<T>,
): Promise<T> {
  return a.comEmpresa(
    m.empresa,
    (tx) => fn((sql, v) => tx.query(sql, v) as Promise<{ rows: Record<string, unknown>[] }>),
    ator === null ? {} : { atorId: ator },
  );
}

async function inserirMensagem(
  m: MundoDono,
  conversa: string,
  seq: number,
  autor: "dono" | "secretaria" = "dono",
  idExterno: string | null = null,
): Promise<string> {
  const texto = cifradoDeTeste(m.empresa, "mensagens_dono.texto", `mensagem ${seq} de teste`);
  return comoApp(m, m.conta, async (q) => {
    const r = await q(
      `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto, id_externo)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [m.empresa, conversa, seq, autor, texto, idExterno],
    );
    return String(r.rows[0]?.id);
  });
}

async function inserirAcao(
  m: MundoDono,
  conversa: string,
  tipo = "bloquear",
  seq = 2,
): Promise<string> {
  const dados = cifradoDeTeste(m.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"dados"}');
  const resumo = cifradoDeTeste(
    m.empresa,
    "acoes_dono.resumo",
    "Bloquear a agenda da Ju na sexta.",
  );
  return comoApp(m, m.conta, async (q) => {
    const r = await q(
      `INSERT INTO public.acoes_dono
         (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [m.empresa, conversa, m.conta, tipo, dados, resumo, seq],
    );
    return String(r.rows[0]?.id);
  });
}

async function mudarEstadoAcao(
  m: MundoDono,
  acao: string,
  estado: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await comoApp(m, m.conta, async (q) => {
    await q(
      `UPDATE public.acoes_dono SET estado = $2, resultado = $3, alvo_id = $4 WHERE id = $1`,
      [acao, estado, extra.resultado ?? null, extra.alvo ?? null],
    );
    return null;
  });
}

// ---------------------------------------------------------------------------------------------
// DA1. catálogo
// ---------------------------------------------------------------------------------------------

describe("DA1. catálogo das 7 tabelas, das 2 funções DEFINER e de auditoria.canal", () => {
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
    expect(rows.map((r) => r.tabela)).toEqual([...TABELAS]);
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  it("privilégios exatos: nunca DELETE nem TRUNCATE; telefones só SELECT; UPDATE só nas colunas listadas (R10, R19)", async () => {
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
    const leituraEInsercao = {
      SELECT: true,
      INSERT: true,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
    };
    expect(await privilegios("telefones_dono")).toEqual({
      SELECT: true,
      INSERT: false,
      UPDATE: false,
      DELETE: false,
      TRUNCATE: false,
    });
    for (const t of ["historico_dono", "chamadas_dono", "referencias_dono"]) {
      expect(await privilegios(t), t).toEqual(leituraEInsercao);
      expect(await colunasComUpdate(t), t).toEqual([]);
    }
    for (const t of ["conversas_dono", "mensagens_dono", "acoes_dono"]) {
      const p = await privilegios(t);
      expect(p.SELECT && p.INSERT, t).toBe(true);
      expect(p.DELETE || p.TRUNCATE, t).toBe(false);
    }
    expect(await colunasComUpdate("telefones_dono")).toEqual([]);
    expect(await colunasComUpdate("mensagens_dono")).toEqual(["processada_em"]);
    expect(await colunasComUpdate("acoes_dono")).toEqual([
      "alvo_id",
      "estado",
      "resolvida_em",
      "resultado",
    ]);
    expect(await colunasComUpdate("conversas_dono")).toEqual([
      "alerta_custo_em",
      "custo_microcentavos",
      "custo_nano_usd",
      "mensagens_dono",
      "modelo_atual",
      "motivo_subida",
      "recusas_seguidas",
      "subiu_em",
      "teto_em",
      "trocas_sem_resolver",
      "turno_desde",
      "turno_id",
    ]);
  });

  it("gatilhos exatos, por tabela", async () => {
    const triggers = async (tabela: string) => {
      const { rows } = await a.dono.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger
          WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname COLLATE "C"`,
        [`public.${tabela}`],
      );
      return rows.map((r) => r.tgname);
    };
    const base = (t: string) => [`${t}_0_exigir_ator`, `${t}_1_ator_pessoa`];
    expect(await triggers("telefones_dono")).toEqual([
      ...base("telefones_dono"),
      "telefones_dono_2_so_de_dono",
      "telefones_dono_3_transicao",
      "telefones_dono_auditoria",
    ]);
    expect(await triggers("conversas_dono")).toEqual([
      ...base("conversas_dono"),
      "conversas_dono_2_so_do_dono",
      "conversas_dono_3_transicao",
      "conversas_dono_4_atualizado_em",
    ]);
    expect(await triggers("mensagens_dono")).toEqual([
      ...base("mensagens_dono"),
      "mensagens_dono_2_valida",
    ]);
    for (const t of ["historico_dono", "chamadas_dono", "referencias_dono"]) {
      expect(await triggers(t), t).toEqual(base(t));
    }
    expect(await triggers("acoes_dono")).toEqual([
      ...base("acoes_dono"),
      "acoes_dono_2_nova",
      "acoes_dono_2_transicao",
      "acoes_dono_auditoria",
    ]);
  });

  it("auditoria.canal: coluna text anulável e CHECK só NULL ou 'modo_dono'", async () => {
    const { rows } = await a.dono.query<{ tipo: string; anulavel: string }>(
      `SELECT data_type AS tipo, is_nullable AS anulavel FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'auditoria' AND column_name = 'canal'`,
    );
    expect(rows).toEqual([{ tipo: "text", anulavel: "YES" }]);
    const def = await a.dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'auditoria_canal_valido' AND conrelid = 'public.auditoria'::regclass`,
    );
    expect(def.rows[0]?.def).toContain("modo_dono");
    // Um canal fora da lista é recusado pelo banco, no gatilho de auditoria.
    const conta = await semearConta(a, w.empresa);
    const erro = await erroDe(
      comoDonoAtor(a.dono, w.empresa, conta, async (c) => {
        await c.query("SELECT set_config('app.canal', 'telegram', true)");
        await c.query(
          `INSERT INTO public.telefones_dono (empresa_id, conta_id, posicao, telefone, telefone_indice)
           VALUES ($1, $2, 1, $3, $4)`,
          [
            w.empresa,
            conta,
            cifradoDeTeste(w.empresa, "telefones_dono.telefone", "+5511999990001"),
            await indiceDe(w.empresa, "+5511999990001"),
          ],
        );
      }),
    );
    expect(erro.constraint).toBe("auditoria_canal_valido");
  });

  it("as duas funções DEFINER (V3): dono zapat_owner, prosecdef, search_path fixo, sem EXECUTE para PUBLIC, EXECUTE só para o app", async () => {
    const { rows } = await a.dono.query<{
      nome: string;
      dono: string;
      prosecdef: boolean;
      config: string[] | null;
      public_executa: boolean;
      app_executa: boolean;
      quem: string[];
    }>(
      `SELECT p.proname AS nome, pg_get_userbyid(p.proowner) AS dono, p.prosecdef,
              p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_executa,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app_executa,
              array(SELECT pg_get_userbyid(x.grantee)::text
                      FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                     WHERE x.privilege_type = 'EXECUTE' ORDER BY 1) AS quem
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('conta_pode_ser_dona', 'conta_pode_modo_dono')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.nome)).toEqual(["conta_pode_modo_dono", "conta_pode_ser_dona"]);
    for (const f of rows) {
      expect(f.dono, f.nome).toBe("zapat_owner");
      expect(f.prosecdef, f.nome).toBe(true);
      expect(f.config, f.nome).toEqual(["search_path=pg_catalog"]);
      expect(f.public_executa, f.nome).toBe(false);
      expect(f.app_executa, f.nome).toBe(true);
      expect(f.quem, f.nome).toEqual(["zapat_app", "zapat_owner"]);
    }
  });

  it("nada novo no schema plataforma (C2c e C2d ficam como estão)", async () => {
    const { rows } = await a.dono.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma' AND p.proname ~ 'dono'`,
    );
    expect(rows).toEqual([]);
  });

  it("as funções de gatilho são invoker, com search_path fixo e sem EXECUTE para PUBLIC nem para o app", async () => {
    const nomes = [
      "modo_dono_ator_pessoa",
      "telefones_dono_so_de_dono",
      "telefones_dono_transicao",
      "conversas_dono_so_do_dono",
      "conversas_dono_transicao",
      "mensagens_dono_valida",
      "acoes_dono_transicao",
      "auditar",
    ];
    const { rows } = await a.dono.query<{
      nome: string;
      prosecdef: boolean;
      config: string[] | null;
      public_executa: boolean;
      app_executa: boolean;
    }>(
      `SELECT p.proname AS nome, p.prosecdef, p.proconfig AS config,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_executa,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app_executa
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
    }
  });

  it("as duas funções DEFINER respondem como esperado quando o app as chama direto", async () => {
    const funcionario = await semearConta(a, w.empresa, { papel: "funcionario" });
    const inativa = await semearConta(a, w.empresa, { ativo: false });
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    const outra = b.conta;
    const consulta = (conta: string, empresa: EmpresaId, canal: string) =>
      a.comEmpresa(w.empresa, async (tx) => {
        const r = await tx.query<{ ser: boolean; modo: boolean }>(
          `SELECT app.conta_pode_ser_dona($1::uuid, $2::uuid) AS ser,
                  app.conta_pode_modo_dono($1::uuid, $2::uuid, $3::text) AS modo`,
          [conta, empresa, canal],
        );
        return r.rows[0];
      });
    expect(await consulta(w.conta, w.empresa, "whatsapp")).toEqual({ ser: true, modo: true });
    expect(await consulta(w.conta, w.empresa, "simulador")).toEqual({ ser: true, modo: true });
    expect(await consulta(funcionario, w.empresa, "simulador")).toEqual({
      ser: false,
      modo: false,
    });
    expect(await consulta(inativa, w.empresa, "simulador")).toEqual({ ser: false, modo: false });
    expect(await consulta(outra, w.empresa, "simulador")).toEqual({ ser: false, modo: false });
    expect(await consulta(admin, w.empresa, "simulador")).toEqual({ ser: false, modo: true });
    expect(await consulta(admin, w.empresa, "whatsapp")).toEqual({ ser: false, modo: false });
    expect(await consulta(w.conta, w.empresa, "telegram")).toEqual({ ser: true, modo: false });
  });
});

// ---------------------------------------------------------------------------------------------
// DA2. isolamento (R2)
// ---------------------------------------------------------------------------------------------

describe("DA2. isolamento entre empresas (R2)", () => {
  it("a empresa B não lê nem grava nada que é da A, em nenhuma das 7 tabelas", async () => {
    const conv = await inserirConversa(w);
    await inserirMensagem(w, conv, 1);
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    await inserirAcao(w, conv);
    const vistoPorB = async (tabela: string) =>
      comoApp(b, b.conta, async (q) => (await q(`SELECT id FROM public.${tabela}`)).rows.length);
    for (const t of TABELAS) {
      expect(await vistoPorB(t), t).toBe(0);
    }
    const doA = await a.comEmpresa(w.empresa, async (tx) => {
      const r = await tx.query("SELECT id FROM public.conversas_dono");
      return r.rows.length;
    });
    expect(doA).toBe(1);
    // Gravar na empresa A com o contexto da B é recusado pela política.
    const erro = await erroDe(
      comoApp(b, b.conta, async (q) => {
        await q(
          `INSERT INTO public.conversas_dono
             (empresa_id, conta_id, canal, modelo_atual, contexto_empresa, versao_prompt)
           VALUES ($1, $2, 'simulador', 'm', 'c', 'v')`,
          [w.empresa, w.conta],
        );
        return null;
      }),
    );
    expect(erro.code).toBe("42501");
  });

  it("a chave estrangeira composta recusa mensagem, código e ação de outra empresa (23503)", async () => {
    const convA = await inserirConversa(w);
    // A conversa é da A; a linha é da B: a (empresa, conversa) não existe.
    const msg = await erroDe(
      comoApp(b, b.conta, async (q) => {
        await q(
          `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto)
           VALUES ($1, $2, 1, 'dono', $3)`,
          [
            b.empresa,
            convA,
            cifradoDeTeste(b.empresa, "mensagens_dono.texto", "texto de teste aqui"),
          ],
        );
        return null;
      }),
    );
    expect(msg.code).toBe("23503");
    const cod = await erroDe(
      comoApp(b, b.conta, async (q) => {
        await q(
          `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
           VALUES ($1, $2, 'P1', 'profissional', $3)`,
          [b.empresa, convA, b.profissional],
        );
        return null;
      }),
    );
    expect(cod.code).toBe("23503");
    const acao = await erroDe(
      comoApp(b, b.conta, async (q) => {
        await q(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
           VALUES ($1, $2, $3, 'bloquear', $4, $5, 1)`,
          [
            b.empresa,
            convA,
            b.conta,
            cifradoDeTeste(b.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"dados"}'),
            cifradoDeTeste(b.empresa, "acoes_dono.resumo", "resumo de teste da ação"),
          ],
        );
        return null;
      }),
    );
    expect(acao.code).toBe("23503");
  });
});

// ---------------------------------------------------------------------------------------------
// DA3. ator
// ---------------------------------------------------------------------------------------------

describe("DA3. quem é o ator (R16, R19)", () => {
  it("os literais dos atores de sistema na migração combinam com src/dominio/atores.ts", async () => {
    const { rows } = await a.dono.query<{ def: string }>(
      `SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = 'modo_dono_ator_pessoa'`,
    );
    const def = rows[0]?.def ?? "";
    expect(def).toContain(ATOR_LINK_PUBLICO);
    expect(def).toContain(ATOR_SECRETARIA);
  });

  it("os dois atores de sistema são recusados em todas as 7 tabelas, até pelo dono do banco", async () => {
    const conv = await inserirConversa(w);
    const inserts: Record<string, (ator: ContaId) => Promise<unknown>> = {
      telefones_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.telefones_dono (empresa_id, conta_id, posicao, telefone, telefone_indice)
             VALUES ($1, $2, 1, $3, $4)`,
            [
              w.empresa,
              w.conta,
              cifradoDeTeste(w.empresa, "telefones_dono.telefone", "+5511999990001"),
              Buffer.alloc(32, 1),
            ],
          ),
        ),
      conversas_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.conversas_dono
               (empresa_id, conta_id, canal, modelo_atual, contexto_empresa, versao_prompt)
             VALUES ($1, $2, 'simulador', 'm', 'c', 'v')`,
            [w.empresa, w.conta],
          ),
        ),
      mensagens_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto)
             VALUES ($1, $2, 1, 'dono', $3)`,
            [
              w.empresa,
              conv,
              cifradoDeTeste(w.empresa, "mensagens_dono.texto", "texto de teste aqui"),
            ],
          ),
        ),
      historico_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.historico_dono (empresa_id, conversa_dono_id, seq, papel, blocos)
             VALUES ($1, $2, 1, 'user', $3)`,
            [
              w.empresa,
              conv,
              cifradoDeTeste(w.empresa, "historico_dono.blocos", '[{"type":"text","text":"x"}]'),
            ],
          ),
        ),
      chamadas_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.chamadas_dono
               (empresa_id, conversa_dono_id, turno_id, modelo, esforco, motivo, tokens_entrada,
                tokens_saida, tokens_cache_leitura, tokens_cache_escrita_5m, tokens_cache_escrita_1h,
                custo_nano_usd, cambio_centavos_por_dolar, custo_microcentavos, duracao_ms)
             VALUES ($1, $2, uuidv7(), 'm', 'low', 'padrao', 1, 1, 0, 0, 0, 0, 500, 0, 1)`,
            [w.empresa, conv],
          ),
        ),
      referencias_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
             VALUES ($1, $2, 'P1', 'profissional', $3)`,
            [w.empresa, conv, w.profissional],
          ),
        ),
      acoes_dono: (ator) =>
        comoDonoAtor(a.dono, w.empresa, ator, (c) =>
          c.query(
            `INSERT INTO public.acoes_dono
               (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
             VALUES ($1, $2, $3, 'bloquear', $4, $5, 1)`,
            [
              w.empresa,
              conv,
              w.conta,
              cifradoDeTeste(w.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"dados"}'),
              cifradoDeTeste(w.empresa, "acoes_dono.resumo", "resumo de teste da ação"),
            ],
          ),
        ),
    };
    expect(Object.keys(inserts).sort()).toEqual([...TABELAS]);
    for (const [tabela, inserir] of Object.entries(inserts)) {
      for (const ator of [ATOR_LINK_PUBLICO, ATOR_SECRETARIA]) {
        const erro = await erroDe(inserir(ator));
        expect(erro.code, `${tabela} com ${ator}`).toBe("42501");
        expect(erro.message, `${tabela} com ${ator}`).toContain("ator_de_sistema_no_modo_dono");
      }
    }
  });

  it("sem ator, qualquer gravação é recusada (42501)", async () => {
    const erro = await erroDe(
      comoApp(w, null, async (q) => {
        await q(
          `INSERT INTO public.conversas_dono
             (empresa_id, conta_id, canal, modelo_atual, contexto_empresa, versao_prompt)
           VALUES ($1, $2, 'simulador', 'm', 'c', 'v')`,
          [w.empresa, w.conta],
        );
        return null;
      }),
    );
    expect(erro.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------------------------
// DA4. telefones (R16)
// ---------------------------------------------------------------------------------------------

describe("DA4. telefones autorizados (R16)", () => {
  it("a conta dono da empresa passa, nas duas posições", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 1);
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(2), 2);
    const { rows } = await a.dono.query("SELECT 1");
    expect(rows).toHaveLength(1);
  });

  it("funcionário, administrador, dono de outra empresa e conta inativa são recusados, também como dono do banco", async () => {
    const funcionario = await semearConta(a, w.empresa, { papel: "funcionario" });
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    const inativa = await semearConta(a, w.empresa, { ativo: false });
    for (const [nome, conta] of [
      ["funcionário", funcionario],
      ["administrador", admin],
      ["dono de outra empresa", b.conta],
      ["conta inativa", inativa],
    ] as const) {
      const erro = await erroDe(autorizarTelefone(a, w.empresa, conta, telefonePessoal(3)));
      expect(erro.code, nome).toBe("42501");
      expect(erro.message, nome).toContain("telefone_so_de_dono");
    }
  });

  it("um terceiro telefone ativo é recusado, e o mesmo telefone ativo duas vezes também", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 1);
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(2), 2);
    const terceiro = await erroDe(
      autorizarTelefone(a, w.empresa, await semearConta(a, w.empresa), telefonePessoal(3), 1),
    );
    expect(terceiro.code).toBe("23505");
    const repetido = await erroDe(autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 2));
    expect(repetido.code).toBe("23505");
  });

  it("desligar vale uma vez e não volta; a posição liberada aceita outro telefone; o resto da linha é imutável", async () => {
    const id = await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 1);
    await desligarTelefone(a, w.empresa, w.conta, id);
    const { rows } = await a.dono.query("SELECT 1");
    expect(rows).toHaveLength(1);
    const volta = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.telefones_dono SET ativo = true, desligado_em = NULL WHERE id = $1",
          [id],
        ),
      ),
    );
    expect(volta.message).toContain("telefone_desligado_nao_volta");
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(2), 1);
    const ativo = await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(3), 2);
    const troca = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query("UPDATE public.telefones_dono SET posicao = 1 WHERE id = $1", [ativo]),
      ),
    );
    expect(troca.message).toContain("telefone_imutavel");
  });

  it("uma conta que deixou de ser dona ainda pode ter o telefone desligado", async () => {
    const outra = await semearConta(a, w.empresa);
    const id = await autorizarTelefone(a, w.empresa, outra, telefonePessoal(1), 1);
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [outra]);
    await desligarTelefone(a, w.empresa, outra, id);
    const { rows } = await a.dono.query("SELECT 1");
    expect(rows).toHaveLength(1);
  });

  it("o app só lê: INSERT e UPDATE em telefones_dono são negados", async () => {
    const id = await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 1);
    const inserir = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q(
          `INSERT INTO public.telefones_dono (empresa_id, conta_id, posicao, telefone, telefone_indice)
           VALUES ($1, $2, 2, $3, $4)`,
          [
            w.empresa,
            w.conta,
            cifradoDeTeste(w.empresa, "telefones_dono.telefone", "+5511999990002"),
            Buffer.alloc(32, 2),
          ],
        );
        return null;
      }),
    );
    expect(inserir.code).toBe("42501");
    const alterar = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q("UPDATE public.telefones_dono SET ativo = false WHERE id = $1", [id]);
        return null;
      }),
    );
    expect(alterar.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------------------------
// DA5. conversas do dono
// ---------------------------------------------------------------------------------------------

describe("DA5. conversas do dono", () => {
  it("o dono abre em qualquer canal; o administrador só no simulador; o funcionário nunca", async () => {
    await inserirConversa(w, { canal: "simulador" });
    await inserirConversa(w, { canal: "whatsapp" });
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    await inserirConversa(w, { conta: admin, canal: "simulador" });
    const adminZap = await erroDe(inserirConversa(w, { conta: admin, canal: "whatsapp" }));
    expect(adminZap.message).toContain("modo_dono_so_do_dono");
    const funcionario = await semearConta(a, w.empresa, { papel: "funcionario" });
    for (const canal of ["simulador", "whatsapp"] as const) {
      const erro = await erroDe(inserirConversa(w, { conta: funcionario, canal }));
      expect(erro.code).toBe("42501");
    }
    const outraEmpresa = await erroDe(inserirConversa(w, { conta: b.conta }));
    expect(outraEmpresa.code).toBe("42501");
  });

  it("o telefone combina com o canal e a janela é de 24 horas", async () => {
    const simuladorComTelefone = await erroDe(
      inserirConversa(w, { canal: "simulador", indice: Buffer.alloc(32, 1) }),
    );
    expect(simuladorComTelefone.constraint).toBe("conversas_dono_telefone_do_canal");
    const zapSemTelefone = await erroDe(inserirConversa(w, { canal: "whatsapp", indice: null }));
    expect(zapSemTelefone.constraint).toBe("conversas_dono_telefone_do_canal");
    const id = await inserirConversa(w);
    const { rows } = await a.dono.query("SELECT 1");
    expect(rows).toHaveLength(1);
    const janela = await comoApp(w, w.conta, async (q) => {
      const r = await q(
        "SELECT (janela_fim - aberta_em = interval '24 hours') AS ok FROM public.conversas_dono WHERE id = $1",
        [id],
      );
      return r.rows[0]?.ok;
    });
    expect(janela).toBe(true);
  });

  it("transições: o modelo sobe uma vez e não desce; custo e mensagens só crescem; teto e alerta não se desfazem; o resto é imutável", async () => {
    const id = await inserirConversa(w);
    const atualizar = (sql: string, v: unknown[] = []) =>
      erroDe(
        comoApp(w, w.conta, async (q) => {
          await q(sql, [id, ...v]);
          return null;
        }),
      );
    // Trocar de modelo sem registrar a subida
    expect(
      (await atualizar("UPDATE public.conversas_dono SET modelo_atual = 'outro' WHERE id = $1"))
        .message,
    ).toContain("modelo_so_sobe_uma_vez");
    // Subida de verdade: uma vez
    await comoApp(w, w.conta, async (q) => {
      await q(
        `UPDATE public.conversas_dono
            SET modelo_atual = 'claude-sonnet-5-5', subiu_em = now(), motivo_subida = 'pedir_reforco'
          WHERE id = $1`,
        [id],
      );
      return null;
    });
    expect(
      (
        await atualizar(
          "UPDATE public.conversas_dono SET modelo_atual = 'claude-haiku-5-5' WHERE id = $1",
        )
      ).message,
    ).toContain("modelo_so_sobe_uma_vez");
    expect(
      (
        await atualizar(
          "UPDATE public.conversas_dono SET motivo_subida = 'erro_modelo' WHERE id = $1",
        )
      ).message,
    ).toContain("subida_so_uma_vez");
    // Custo e mensagens só crescem
    await comoApp(w, w.conta, async (q) => {
      await q(
        "UPDATE public.conversas_dono SET custo_nano_usd = 1000, custo_microcentavos = 500, mensagens_dono = 2 WHERE id = $1",
        [id],
      );
      return null;
    });
    expect(
      (await atualizar("UPDATE public.conversas_dono SET custo_nano_usd = 10 WHERE id = $1"))
        .message,
    ).toContain("custo_so_cresce");
    expect(
      (await atualizar("UPDATE public.conversas_dono SET mensagens_dono = 1 WHERE id = $1"))
        .message,
    ).toContain("mensagens_so_crescem");
    // Teto e alerta uma vez só
    await comoApp(w, w.conta, async (q) => {
      await q(
        "UPDATE public.conversas_dono SET teto_em = now(), alerta_custo_em = now() WHERE id = $1",
        [id],
      );
      return null;
    });
    expect(
      (await atualizar("UPDATE public.conversas_dono SET teto_em = NULL WHERE id = $1")).message,
    ).toContain("teto_so_uma_vez");
    expect(
      (await atualizar("UPDATE public.conversas_dono SET alerta_custo_em = NULL WHERE id = $1"))
        .message,
    ).toContain("alerta_so_uma_vez");
    // Imutáveis: o app nem tem o privilégio da coluna; o dono do banco esbarra no gatilho
    const imutavel = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          "UPDATE public.conversas_dono SET janela_fim = janela_fim + interval '1 hour' WHERE id = $1",
          [id],
        ),
      ),
    );
    expect(imutavel.message).toMatch(/conversa_dono_imutavel|conversas_dono_janela_24h/);
    const semPrivilegio = await atualizar(
      "UPDATE public.conversas_dono SET canal = 'whatsapp' WHERE id = $1",
    );
    expect(semPrivilegio.code).toBe("42501");
  });

  it("a empresa da conversa é imutável, até para o dono do banco", async () => {
    const id = await inserirConversa(w);
    const erro = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query("UPDATE public.conversas_dono SET empresa_id = $2 WHERE id = $1", [id, b.empresa]),
      ),
    );
    expect(erro.message).toContain("conversa_dono_imutavel");
    expect(erro.code).toBe("23514");
  });

  it("os contadores e o custo recusam negativos (CHECK)", async () => {
    const id = await inserirConversa(w);
    const erro = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q("UPDATE public.conversas_dono SET recusas_seguidas = -1 WHERE id = $1", [id]);
        return null;
      }),
    );
    expect(erro.constraint).toBe("conversas_dono_contadores_validos");
  });
});

// ---------------------------------------------------------------------------------------------
// DA6. mensagens e histórico
// ---------------------------------------------------------------------------------------------

describe("DA6. mensagens e histórico", () => {
  it("seq sem repetição, autor válido, texto só cifrado e processada_em uma vez", async () => {
    const conv = await inserirConversa(w);
    await inserirMensagem(w, conv, 1);
    await inserirMensagem(w, conv, 2, "secretaria");
    const repetida = await erroDe(inserirMensagem(w, conv, 2));
    expect(repetida.constraint).toBe("mensagens_dono_seq_key");
    const claro = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q(
          `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto)
           VALUES ($1, $2, 3, 'dono', $3)`,
          [w.empresa, conv, Buffer.from("texto em claro, sem cifra nenhuma aqui")],
        );
        return null;
      }),
    );
    expect(claro.constraint).toBe("mensagens_dono_texto_cifrado");
    const autor = await erroDe(inserirMensagem(w, conv, 4, "cliente" as never));
    expect(autor.constraint).toBe("mensagens_dono_autor_valido");
    const id = await inserirMensagem(w, conv, 3);
    await comoApp(w, w.conta, async (q) => {
      await q("UPDATE public.mensagens_dono SET processada_em = now() WHERE id = $1", [id]);
      return null;
    });
    const denovo = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q("UPDATE public.mensagens_dono SET processada_em = now() WHERE id = $1", [id]);
        return null;
      }),
    );
    expect(denovo.message).toContain("mensagem_ja_tratada");
    const daSecretaria = await erroDe(
      comoApp(w, w.conta, async (q) => {
        const sec = await inserirMensagem(w, conv, 5, "secretaria");
        await q("UPDATE public.mensagens_dono SET processada_em = now() WHERE id = $1", [sec]);
        return null;
      }),
    );
    expect(daSecretaria.constraint).toBe("mensagens_dono_processada_so_do_dono");
  });

  it("a mensagem já nasce não tratada e o id_externo repetido é recusado na empresa", async () => {
    const conv = await inserirConversa(w);
    await inserirMensagem(w, conv, 1, "dono", "wamid.AAA");
    const repetido = await erroDe(inserirMensagem(w, conv, 2, "dono", "wamid.AAA"));
    expect(repetido.constraint).toBe("mensagens_dono_id_externo_key");
    const nasceTratada = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q(
          `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto, processada_em)
           VALUES ($1, $2, 9, 'dono', $3, now())`,
          [
            w.empresa,
            conv,
            cifradoDeTeste(w.empresa, "mensagens_dono.texto", "texto de teste aqui"),
          ],
        );
        return null;
      }),
    );
    expect(nasceTratada.message).toContain("mensagem_nasce_nao_tratada");
  });

  it("o histórico só cresce: sem UPDATE nem DELETE, papel válido e seq único", async () => {
    const conv = await inserirConversa(w);
    const blocos = cifradoDeTeste(
      w.empresa,
      "historico_dono.blocos",
      '[{"type":"text","text":"oi"}]',
    );
    const inserir = (seq: number, papel: string) =>
      comoApp(w, w.conta, async (q) => {
        await q(
          `INSERT INTO public.historico_dono (empresa_id, conversa_dono_id, seq, papel, blocos)
           VALUES ($1, $2, $3, $4, $5)`,
          [w.empresa, conv, seq, papel, blocos],
        );
        return null;
      });
    await inserir(1, "user");
    await inserir(2, "assistant");
    expect((await erroDe(inserir(2, "user"))).constraint).toBe("historico_dono_seq_key");
    expect((await erroDe(inserir(3, "tool"))).constraint).toBe("historico_dono_papel_valido");
    for (const sql of [
      "UPDATE public.historico_dono SET papel = 'user'",
      "DELETE FROM public.historico_dono",
    ]) {
      const erro = await erroDe(
        comoApp(w, w.conta, async (q) => {
          await q(sql);
          return null;
        }),
      );
      expect(erro.code, sql).toBe("42501");
    }
  });

  it("chamadas_dono: custo em inteiros e coerente com o câmbio (R13)", async () => {
    const conv = await inserirConversa(w);
    const inserir = (nano: number, cambio: number, micro: number) =>
      comoApp(w, w.conta, async (q) => {
        await q(
          `INSERT INTO public.chamadas_dono
             (empresa_id, conversa_dono_id, turno_id, modelo, esforco, motivo, tokens_entrada, tokens_saida,
              tokens_cache_leitura, tokens_cache_escrita_5m, tokens_cache_escrita_1h, custo_nano_usd,
              cambio_centavos_por_dolar, custo_microcentavos, duracao_ms)
           VALUES ($1, $2, uuidv7(), 'm', 'low', 'padrao', 1, 1, 0, 0, 0, $3, $4, $5, 10)`,
          [w.empresa, conv, nano, cambio, micro],
        );
        return null;
      });
    await inserir(1001, 500, 501); // teto(1001 * 500 / 1000) = 501 (500,5 arredondado para cima)
    expect((await erroDe(inserir(1001, 500, 500))).constraint).toBe("chamadas_dono_custo_coerente");
  });
});

// ---------------------------------------------------------------------------------------------
// DA7. ações (R17)
// ---------------------------------------------------------------------------------------------

describe("DA7. ações esperando o sim (R17)", () => {
  it("uma ação ativa por conversa; depois de resolvida, outra pode nascer", async () => {
    const conv = await inserirConversa(w);
    const primeira = await inserirAcao(w, conv);
    const segunda = await erroDe(inserirAcao(w, conv));
    expect(segunda.constraint).toBe("acoes_dono_uma_ativa_idx");
    await mudarEstadoAcao(w, primeira, "descartada");
    await inserirAcao(w, conv);
    const outraConv = await inserirConversa(w, { canal: "whatsapp" });
    await inserirAcao(w, outraConv);
  });

  it("a validade é de 15 minutos (CHECK) e o tipo e o estado são de listas fechadas", async () => {
    const conv = await inserirConversa(w);
    const dados = cifradoDeTeste(w.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"dados"}');
    const resumo = cifradoDeTeste(
      w.empresa,
      "acoes_dono.resumo",
      "Bloquear a agenda da Ju na sexta.",
    );
    const outraConversa = await inserirConversa(w, { canal: "whatsapp" });
    // O gatilho de INSERT ignora o prazo pedido e usa o relógio do banco (15 minutos): o app não
    // ganha prazo maior. O CHECK `acoes_dono_validade_15min` fica como segunda barreira.
    const comValidade = (minutos: number) =>
      comoApp(w, w.conta, async (q) => {
        const r = await q(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo, expira_em)
           VALUES ($1, $2, $3, 'bloquear', $4, $5, 1, now() + make_interval(mins => $6::int))
           RETURNING (expira_em - criada_em = interval '15 minutes') AS quinze`,
          [w.empresa, outraConversa, w.conta, dados, resumo, minutos],
        );
        return r.rows[0]?.quinze;
      });
    expect(await comValidade(60)).toBe(true);
    expect((await erroDe(inserirAcao(w, conv, "pagar_conta"))).constraint).toBe(
      "acoes_dono_tipo_valido",
    );
    const id = await inserirAcao(w, conv);
    const estado = await erroDe(mudarEstadoAcao(w, id, "feita"));
    expect(estado.message).toContain("acao_transicao_invalida");
  });

  it("INSERT direto não contorna estado nem prazo: nasce aberta, sem resultado nem alvo, com o prazo do relógio do banco", async () => {
    const conv = await inserirConversa(w);
    const dados = cifradoDeTeste(w.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"dados"}');
    const resumo = cifradoDeTeste(w.empresa, "acoes_dono.resumo", "Bloquear a agenda da Ju.");
    const inserir = (extra: string, valor: unknown, conversa = conv) =>
      comoApp(w, w.conta, async (q) => {
        const r = await q(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo, ${extra})
           VALUES ($1, $2, $3, 'bloquear', $4, $5, 1, ${valor})
           RETURNING estado, resultado, (criada_em <= now() AND expira_em = criada_em + interval '15 minutes') AS prazo_do_banco`,
          [w.empresa, conversa, w.conta, dados, resumo],
        );
        return r.rows[0];
      });
    // Já confirmada, com resultado, com alvo ou já resolvida: recusado antes de gravar.
    for (const [coluna, valor] of [
      ["estado", "'confirmada'"],
      ["estado", "'executando'"],
      ["resultado", "'ok'"],
      ["alvo_id", "uuidv7()"],
      ["resolvida_em", "now()"],
    ] as const) {
      const erro = await erroDe(inserir(coluna, valor));
      expect(erro.message, `${coluna} ${valor}`).toContain("acao_nova_invalida");
      expect(erro.code).toBe("23514");
    }
    // Criada daqui a um dia: o relógio do app não vale; a ação nasce agora, com 15 minutos.
    expect(await inserir("criada_em", "now() + interval '1 day'")).toMatchObject({
      estado: "aberta",
      resultado: null,
      prazo_do_banco: true,
    });
    const futuro = await comoApp(w, w.conta, async (q) => {
      const r = await q(
        `SELECT (criada_em BETWEEN now() - interval '1 minute' AND now() + interval '1 minute')
                AS dentro_da_janela
           FROM public.acoes_dono WHERE conversa_dono_id = $1`,
        [conv],
      );
      return r.rows;
    });
    expect(futuro).toEqual([{ dentro_da_janela: true }]);
    // Criada no passado com prazo largo: também ignorada (nem ganha prazo, nem nasce vencida).
    const outra = await inserirConversa(w, { canal: "whatsapp" });
    expect(
      await comoApp(w, w.conta, async (q) => {
        const r = await q(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo, criada_em, expira_em)
           VALUES ($1, $2, $3, 'bloquear', $4, $5, 1, now() - interval '2 days', now() - interval '2 days' + interval '15 minutes')
           RETURNING (expira_em > now()) AS ainda_vale`,
          [w.empresa, outra, w.conta, dados, resumo],
        );
        return r.rows[0];
      }),
    ).toEqual({ ainda_vale: true });
  });

  it("executando depois do prazo dá acao_vencida; vencida antes do prazo dá acao_ainda_valida", async () => {
    const conv = await inserirConversa(w);
    const nova = await inserirAcao(w, conv);
    const antes = await erroDe(mudarEstadoAcao(w, nova, "vencida"));
    expect(antes.message).toContain("acao_ainda_valida");
    await envelhecerAcao(a, w.empresa, w.conta, nova, 16);
    const tarde = await erroDe(mudarEstadoAcao(w, nova, "executando"));
    expect(tarde.message).toContain("acao_vencida");
    await mudarEstadoAcao(w, nova, "vencida");
  });

  it("as transições seguem o caminho: aberta, executando, estado final; um final nunca muda", async () => {
    const conv = await inserirConversa(w);
    const id = await inserirAcao(w, conv);
    const pulo = await erroDe(mudarEstadoAcao(w, id, "confirmada"));
    expect(pulo.message).toContain("acao_transicao_invalida");
    await mudarEstadoAcao(w, id, "executando");
    const volta = await erroDe(mudarEstadoAcao(w, id, "aberta"));
    expect(volta.message).toContain("acao_transicao_invalida");
    await mudarEstadoAcao(w, id, "falhou", { resultado: "horario_ocupado" });
    for (const destino of ["executando", "confirmada", "descartada"]) {
      const erro = await erroDe(mudarEstadoAcao(w, id, destino));
      expect(erro.message, destino).toContain("acao_ja_resolvida");
    }
  });

  it("dados, resumo, tipo, seq, conta e conversa são imutáveis, até para o dono do banco", async () => {
    const conv = await inserirConversa(w);
    const id = await inserirAcao(w, conv);
    const novo = cifradoDeTeste(w.empresa, "acoes_dono.dados", '{"tipo":"bloquear","x":"outros"}');
    for (const [coluna, valor] of [
      ["dados", novo],
      ["resumo", novo],
      ["tipo", "cancelar"],
      ["seq_resumo", 9],
    ] as const) {
      const erro = await erroDe(
        comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
          c.query(`UPDATE public.acoes_dono SET ${coluna} = $2 WHERE id = $1`, [id, valor]),
        ),
      );
      expect(erro.message, coluna).toContain("acao_imutavel");
    }
    // O app nem tem o privilégio de coluna.
    const semPrivilegio = await erroDe(
      comoApp(w, w.conta, async (q) => {
        await q("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [id, novo]);
        return null;
      }),
    );
    expect(semPrivilegio.code).toBe("42501");
  });

  it("resolvida_em só no fim, resultado só no fim e alvo só na confirmada", async () => {
    const conv = await inserirConversa(w);
    const id = await inserirAcao(w, conv);
    await mudarEstadoAcao(w, id, "executando");
    const alvoNaFalha = await erroDe(
      mudarEstadoAcao(w, id, "falhou", { resultado: "recusado", alvo: w.profissional }),
    );
    expect(alvoNaFalha.constraint).toBe("acoes_dono_alvo_so_confirmada");
    const resultadoRuim = await erroDe(
      mudarEstadoAcao(w, id, "falhou", { resultado: "Erro Feio!" }),
    );
    expect(resultadoRuim.constraint).toBe("acoes_dono_resultado_valido");
    await mudarEstadoAcao(w, id, "confirmada", { resultado: "ok", alvo: w.profissional });
    const linha = await comoApp(w, w.conta, async (q) => {
      const r = await q(
        "SELECT estado, resultado, alvo_id, resolvida_em FROM public.acoes_dono WHERE id = $1",
        [id],
      );
      return r.rows[0];
    });
    expect(linha).toMatchObject({ estado: "confirmada", resultado: "ok", alvo_id: w.profissional });
    expect(linha?.resolvida_em).toBeInstanceOf(Date);
  });

  it("a criação, o sim e o resultado ficam na auditoria, sem texto em claro", async () => {
    const conv = await inserirConversa(w);
    const id = await inserirAcao(w, conv);
    await mudarEstadoAcao(w, id, "executando");
    await mudarEstadoAcao(w, id, "confirmada", { resultado: "ok", alvo: w.profissional });
    const linhas = await comoApp(w, w.conta, async (q) => {
      const r = await q(
        `SELECT acao, ator_id, depois::text AS depois FROM public.auditoria
          WHERE tabela = 'acoes_dono' AND registro_id = $1 ORDER BY criado_em, id`,
        [id],
      );
      return r.rows;
    });
    expect(linhas.map((l) => l.acao)).toEqual(["inserir", "alterar", "alterar"]);
    for (const l of linhas) {
      expect(l.ator_id).toBe(w.conta);
      expect(String(l.depois)).not.toContain("Bloquear a agenda");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// DA8. códigos curtos
// ---------------------------------------------------------------------------------------------

describe("DA8. códigos curtos", () => {
  const inserirCodigo = (conv: string, codigo: string, tipo: string, alvo: string) =>
    comoApp(w, w.conta, async (q) => {
      await q(
        `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [w.empresa, conv, codigo, tipo, alvo],
      );
      return null;
    });

  it("o formato é uma letra do tipo e um número de 1 a 999", async () => {
    const conv = await inserirConversa(w);
    await inserirCodigo(conv, "P1", "profissional", w.profissional);
    await inserirCodigo(conv, "S999", "servico", w.servico);
    for (const ruim of ["P0", "P01", "P1000", "p1", "X1", "1P", "P", "P1 ", "PP1"]) {
      const erro = await erroDe(inserirCodigo(conv, ruim, "profissional", crypto.randomUUID()));
      expect(erro.constraint, ruim).toBe("referencias_dono_codigo_valido");
    }
  });

  it("a letra vem do tipo", async () => {
    const conv = await inserirConversa(w);
    const erro = await erroDe(inserirCodigo(conv, "S1", "profissional", w.profissional));
    expect(erro.constraint).toBe("referencias_dono_letra_do_tipo");
    const tipo = await erroDe(inserirCodigo(conv, "P1", "cliente", w.profissional));
    expect(tipo.constraint).toBe("referencias_dono_tipo_valido");
  });

  it("o mesmo alvo mantém um código só e o código é único por conversa, mas se repete em outra conversa", async () => {
    const conv = await inserirConversa(w);
    await inserirCodigo(conv, "P1", "profissional", w.profissional);
    const mesmoAlvo = await erroDe(inserirCodigo(conv, "P2", "profissional", w.profissional));
    expect(mesmoAlvo.constraint).toBe("referencias_dono_alvo_key");
    const mesmoCodigo = await erroDe(
      inserirCodigo(conv, "P1", "profissional", crypto.randomUUID()),
    );
    expect(mesmoCodigo.constraint).toBe("referencias_dono_codigo_key");
    const outra = await inserirConversa(w, { canal: "whatsapp" });
    await inserirCodigo(outra, "P1", "profissional", crypto.randomUUID());
  });

  it("não há UPDATE nem DELETE em referencias_dono", async () => {
    const conv = await inserirConversa(w);
    await inserirCodigo(conv, "P1", "profissional", w.profissional);
    for (const sql of [
      "UPDATE public.referencias_dono SET codigo = 'P2'",
      "DELETE FROM public.referencias_dono",
    ]) {
      const erro = await erroDe(
        comoApp(w, w.conta, async (q) => {
          await q(sql);
          return null;
        }),
      );
      expect(erro.code, sql).toBe("42501");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// DA9. R$ 0 (D7)
// ---------------------------------------------------------------------------------------------

describe("DA9. orçamento aprovado com R$ 0 (D7)", () => {
  it("o CHECK recusa aprovar (aprovado_por preenchido) com valor 0, e aceita R$ 0,01", async () => {
    const s = secretariaDe(a);
    const c = await cenaOrcamentos(a, s);
    const zero = await semearPedido(a, c.empresa, c.conv, { servicoId: c.mechas });
    const erro = await erroDe(aprovarComoDono(a, c.empresa, zero, c.conta, { valor: 0 }));
    expect(erro.constraint).toBe("orcamentos_valor_valido_aprovado_positivo");
    await aprovarComoDono(a, c.empresa, zero, c.conta, { valor: 1 });
    expect((await orcamentoDoBanco(a, c.empresa, zero)).valor_centavos).toBe(1);
  });

  it("o desconto de 100 % pela regra (sem aprovado_por) vai ao dono e não dá R$ 0 (decisão 7)", async () => {
    const s = secretariaDe(a);
    const o = await orcamentosDe(a);
    try {
      const c = await cenaOrcamentos(a, s, { desconto: 100, limite: null });
      const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 100);
      expect(r).toMatchObject({ ok: true, situacao: "esperando_dono" });
    } finally {
      await apagarPasta(o);
    }
  });
});
