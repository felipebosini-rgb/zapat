import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { remarcar } from "../src/db/agenda.ts";
import { acharOuCriarCliente } from "../src/db/clientes.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  paresSobrepostos,
  sp,
} from "./ajudantes/agenda.ts";
import { agendamentosDe, linkDe, type MundoLink, tokenNovo } from "./ajudantes/link-marcacao.ts";
import {
  abrirConversa,
  contar,
  ctxDe,
  envelhecerProposta,
  guardarVez,
  marcarPelaSecretaria,
  mundoSecretaria,
  proporOk,
  propostasDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;
let dono: pg.Client;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
  dono = a.dono;
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const TABELAS = [
  "secretaria_config",
  "conversas",
  "mensagens",
  "historico_modelo",
  "propostas_agendamento",
  "chamadas_modelo",
  "avisos_dono",
] as const;

/** Colunas que o app pode alterar (UPDATE por coluna) em cada tabela; as demais não têm UPDATE. */
const COLUNAS_ALTERAVEIS: Record<(typeof TABELAS)[number], readonly string[]> = {
  secretaria_config: ["informacoes_negocio", "informar_precos", "ligada", "nome_atendente", "tom"],
  conversas: [
    "alerta_custo_em",
    "cliente_id",
    "custo_microcentavos",
    "custo_nano_usd",
    "desfecho",
    "estado",
    "excedente",
    "mensagens_cliente",
    "modelo_atual",
    "motivo_dono",
    "motivo_subida",
    "recusas_seguidas",
    "subiu_em",
    "trocas_sem_resolver",
    "turno_desde",
    "turno_id",
  ],
  mensagens: ["processada_em"],
  historico_modelo: [],
  propostas_agendamento: ["agendamento_id", "estado", "orcamento_liberado_em", "resolvida_em"],
  chamadas_modelo: [],
  avisos_dono: ["resolvido_em", "resolvido_por"],
};

const FUNCOES_DE_TRIGGER = [
  "agendamento_ator_secretaria",
  "avisos_transicao",
  "conversas_transicao",
  "mensagens_valida",
  "propostas_transicao",
  "secretaria_config_ator",
  "secretaria_config_ligar",
  "secretaria_config_versao",
] as const;

const TRIGGERS_ESPERADOS: Record<(typeof TABELAS)[number], readonly string[]> = {
  secretaria_config: [
    "secretaria_config_0_exigir_ator",
    "secretaria_config_1_ator",
    "secretaria_config_1b_ligar",
    "secretaria_config_2_versao",
    "secretaria_config_3_atualizado_em",
    "secretaria_config_auditoria",
  ],
  conversas: ["conversas_0_exigir_ator", "conversas_1_transicao", "conversas_2_atualizado_em"],
  mensagens: ["mensagens_0_exigir_ator", "mensagens_1_valida"],
  historico_modelo: ["historico_modelo_0_exigir_ator"],
  propostas_agendamento: [
    "propostas_agendamento_0_exigir_ator",
    "propostas_agendamento_1_transicao",
  ],
  chamadas_modelo: ["chamadas_modelo_0_exigir_ator"],
  avisos_dono: ["avisos_dono_0_exigir_ator", "avisos_dono_1_transicao", "avisos_dono_auditoria"],
};

/** Insere uma linha como dono, com o ator da secretária (falha com o erro do banco). */
async function inserirDireto(
  empresa: EmpresaId,
  tabela: string,
  colunas: Record<string, unknown>,
  ator = ATOR_SECRETARIA,
): Promise<string> {
  const nomes = Object.keys(colunas);
  return comoDonoAtor(dono, empresa, ator, async (c) => {
    const { rows } = await c.query<{ id: string | null }>(
      `INSERT INTO public.${tabela} (${nomes.join(", ")})
       VALUES (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`,
      nomes.map((n) => colunas[n]),
    );
    return String((rows[0] as Record<string, unknown> | undefined)?.id ?? "");
  });
}

/** O que o app (zapat_app, com empresa e ator) consegue: roda `fn` numa transação normal. */
const comoApp = <T>(
  empresa: EmpresaId,
  fn: (tx: import("../src/db/com-empresa.ts").Transacao) => Promise<T>,
  ator = ATOR_SECRETARIA,
) => a.comEmpresa(empresa, fn, { atorId: ator });

// ---------------------------------------------------------------------------------------------
// S1. catálogo
// ---------------------------------------------------------------------------------------------

describe("S1. catálogo: as 7 tabelas novas, privilégios, triggers, CHECK e funções", () => {
  it("as 7 tabelas têm ENABLE + FORCE RLS e só a política isolamento_empresa", async () => {
    const { rows } = await dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: string[];
    }>(
      `SELECT c.relname AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              array(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY 1`,
      [[...TABELAS]],
    );
    expect(rows.map((r) => r.tabela)).toEqual([...TABELAS].sort());
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  it("privilégios exatos do app: sem DELETE nem TRUNCATE; UPDATE só nas colunas listadas", async () => {
    for (const tabela of TABELAS) {
      const tabelaPriv = async (p: string): Promise<boolean> =>
        (
          await dono.query<{ x: boolean }>(
            "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
            [`public.${tabela}`, p],
          )
        ).rows[0]?.x ?? false;
      expect(await tabelaPriv("SELECT"), `${tabela} SELECT`).toBe(true);
      expect(await tabelaPriv("INSERT"), `${tabela} INSERT`).toBe(true);
      expect(await tabelaPriv("DELETE"), `${tabela} DELETE`).toBe(false);
      expect(await tabelaPriv("TRUNCATE"), `${tabela} TRUNCATE`).toBe(false);
      expect(await tabelaPriv("UPDATE"), `${tabela} UPDATE da tabela inteira`).toBe(false);
      const { rows } = await dono.query<{ coluna: string }>(
        `SELECT a.attname AS coluna
           FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE')
          ORDER BY 1`,
        [`public.${tabela}`],
      );
      expect(
        rows.map((r) => r.coluna),
        `${tabela} UPDATE por coluna`,
      ).toEqual([...COLUNAS_ALTERAVEIS[tabela]].sort());
    }
  });

  it("historico_modelo e chamadas_modelo só têm SELECT e INSERT (só crescem)", async () => {
    for (const tabela of ["historico_modelo", "chamadas_modelo"] as const) {
      const { rows } = await dono.query<{ privilegio_type: string }>(
        `SELECT DISTINCT privilege_type AS privilegio_type
           FROM information_schema.role_table_grants
          WHERE grantee = 'zapat_app' AND table_name = $1 ORDER BY 1`,
        [tabela],
      );
      expect(rows.map((r) => r.privilegio_type)).toEqual(["INSERT", "SELECT"]);
    }
  });

  it("triggers exatos por tabela (o dos agendamentos entra na ordem alfabética certa)", async () => {
    for (const tabela of TABELAS) {
      const { rows } = await dono.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
        [`public.${tabela}`],
      );
      expect(
        rows.map((r) => r.tgname),
        tabela,
      ).toEqual([...TRIGGERS_ESPERADOS[tabela]].sort());
    }
    const { rows } = await dono.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.agendamentos'::regclass
          AND NOT tgisinternal ORDER BY tgname`,
    );
    const nomes = rows.map((r) => r.tgname);
    expect(nomes).toContain("agendamentos_2_ator_secretaria");
    expect(nomes.indexOf("agendamentos_1_ator_link")).toBeLessThan(
      nomes.indexOf("agendamentos_2_ator_secretaria"),
    );
  });

  it("origem aceita painel, link e secretaria (e nada mais); secretaria exige cliente", async () => {
    const { rows } = await dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'agendamentos_origem_valida'`,
    );
    expect(rows).toHaveLength(1);
    for (const origem of ["painel", "link", "secretaria"]) {
      expect(rows[0]?.def).toContain(origem);
    }
    expect(rows[0]?.def).not.toContain("whatsapp");
    expect(rows[0]?.def).not.toContain("simulador");
    const tem = await dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'agendamentos_secretaria_tem_cliente'`,
    );
    expect(tem.rows[0]?.def).toMatch(/origem <> 'secretaria'.*cliente_id IS NOT NULL/);
    const m = await mundoSecretaria(a);
    const e = await erroDe(
      comoDonoAtor(dono, m.empresa, ATOR_SECRETARIA, (c) =>
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000, 'secretaria')`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(3), "10:00"),
            sp(diaDeHoje(3), "10:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Sem Cliente"),
          ],
        ),
      ),
    );
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("agendamentos_secretaria_tem_cliente");
    const whatsapp = await erroDe(
      comoDonoAtor(dono, m.empresa, parseContaId(a.ator), (c) =>
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000, 'whatsapp')`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(3), "10:00"),
            sp(diaDeHoje(3), "10:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Whats"),
          ],
        ),
      ),
    );
    expect(whatsapp.constraint).toBe("agendamentos_origem_valida");
  });

  it("empresas.cota_conversas_mes: sem UPDATE para o app e só aceita valor positivo", async () => {
    const { rows } = await dono.query<{ x: boolean }>(
      "SELECT has_column_privilege('zapat_app', 'public.empresas', 'cota_conversas_mes', 'UPDATE') AS x",
    );
    expect(rows[0]?.x).toBe(false);
    const m = await mundoSecretaria(a);
    const e = await erroDe(
      comoApp(m.empresa, (tx) => tx.query("UPDATE public.empresas SET cota_conversas_mes = 10")),
    );
    expect(e.code).toBe("42501");
    const zero = await erroDe(
      comoDonoAtor(dono, m.empresa, ATOR_SECRETARIA, (c) =>
        c.query("UPDATE public.empresas SET cota_conversas_mes = 0 WHERE id = $1", [m.empresa]),
      ),
    );
    expect(zero.constraint).toBe("empresas_cota_conversas_valida");
    // As colunas alteráveis de empresas continuam as de antes.
    const alteraveis = await dono.query<{ coluna: string }>(
      `SELECT a.attname AS coluna FROM pg_attribute a
        WHERE a.attrelid = 'public.empresas'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE') ORDER BY 1`,
    );
    expect(alteraveis.rows.map((r) => r.coluna)).toEqual([
      "antecedencia_min",
      "cor_principal",
      "endereco",
      "estilo",
      "fuso_horario",
      "id",
      "nome",
    ]);
  });

  it("as funções de trigger novas são invoker, com search_path = pg_catalog, sem EXECUTE para PUBLIC nem para o app", async () => {
    const { rows } = await dono.query<{
      nome: string;
      prosecdef: boolean;
      config: string[] | null;
      app_executa: boolean;
      public_executa: boolean;
    }>(
      `SELECT p.proname AS nome, p.prosecdef, p.proconfig AS config,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app_executa,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_executa
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = ANY($1::text[]) ORDER BY 1`,
      [[...FUNCOES_DE_TRIGGER]],
    );
    expect(rows.map((r) => r.nome)).toEqual([...FUNCOES_DE_TRIGGER]);
    for (const f of rows) {
      expect(f.prosecdef, `${f.nome} é invoker`).toBe(false);
      expect(f.config, `${f.nome} search_path`).toEqual(["search_path=pg_catalog"]);
      expect(f.public_executa, `${f.nome} sem EXECUTE para PUBLIC`).toBe(false);
      expect(f.app_executa, `${f.nome} sem EXECUTE para o app`).toBe(false);
    }
  });

  describe("CHECK de enums, tamanhos e formato cifrado (recusados pelo banco, com o nome da restrição)", () => {
    const TEL_OK = Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)]);
    const conversaBase = (empresa: EmpresaId): Record<string, unknown> => ({
      empresa_id: empresa,
      canal: "whatsapp",
      teste: false,
      telefone: TEL_OK,
      telefone_indice: Buffer.alloc(32, 9),
      modelo_atual: "claude-haiku-5-5",
      conta_na_cota: true,
      contexto_empresa: "ctx",
      versao_prompt: "v1",
    });

    const casosConversa: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ["canal fora da lista", { canal: "sms" }, "conversas_canal_valido"],
      ["simulador que não é teste", { canal: "simulador" }, "conversas_simulador_e_teste"],
      [
        "telefone sem o byte de formato",
        { telefone: Buffer.alloc(40, 7) },
        "conversas_telefone_cifrado",
      ],
      [
        "telefone grande demais",
        { telefone: Buffer.concat([Buffer.from([1]), Buffer.alloc(90)]) },
        "conversas_telefone_cifrado",
      ],
      [
        "índice com 31 bytes",
        { telefone_indice: Buffer.alloc(31) },
        "conversas_telefone_indice_32",
      ],
      ["estado fora da lista", { estado: "pausada" }, "conversas_estado_valido"],
      ["precisa do dono sem motivo", { estado: "precisa_do_dono" }, "conversas_estado_e_motivo"],
      ["motivo sem estado", { motivo_dono: "desconto" }, "conversas_estado_e_motivo"],
      [
        "motivo do dono fora da lista",
        { estado: "precisa_do_dono", motivo_dono: "tedio" },
        "conversas_motivo_dono_valido",
      ],
      [
        "motivo de subida fora da lista",
        { subiu_em: new Date(), motivo_subida: "tedio" },
        "conversas_motivo_subida_valido",
      ],
      ["subiu_em sem motivo", { subiu_em: new Date() }, "conversas_subida_completa"],
      ["contador negativo", { recusas_seguidas: -1 }, "conversas_contadores_validos"],
      ["custo negativo", { custo_nano_usd: -1 }, "conversas_custos_validos"],
      [
        "teste que conta na cota",
        { canal: "simulador", teste: true },
        "conversas_cota_so_fora_de_teste",
      ],
      [
        "excedente de conversa que não conta",
        { teste: true, canal: "simulador", conta_na_cota: false, excedente: true },
        "conversas_excedente_so_na_cota",
      ],
      ["contexto vazio", { contexto_empresa: "" }, "conversas_contexto_tamanho"],
      [
        "contexto com 12.001 caracteres",
        { contexto_empresa: "x".repeat(12_001) },
        "conversas_contexto_tamanho",
      ],
      [
        "turno_id sem turno_desde",
        { turno_id: "0198d3a0-0000-7000-8000-000000000001" },
        "conversas_turno_completo",
      ],
      ["desfecho fora da lista", { desfecho: "sumiu" }, "conversas_desfecho_valido"],
    ];
    it.each(casosConversa)("conversas: %s", async (_nome, mudanca, restricao) => {
      const m = await mundoSecretaria(a);
      const e = await erroDe(
        inserirDireto(m.empresa, "conversas", { ...conversaBase(m.empresa), ...mudanca }),
      );
      expect(e.code).toBe("23514");
      expect(e.constraint).toBe(restricao);
    });

    it("conversas: a janela tem de ser de exatamente 24 horas", async () => {
      const m = await mundoSecretaria(a);
      const agora = new Date();
      const e = await erroDe(
        inserirDireto(m.empresa, "conversas", {
          ...conversaBase(m.empresa),
          aberta_em: agora,
          janela_fim: new Date(agora.getTime() + 23 * 3_600_000),
        }),
      );
      expect(e.constraint).toBe("conversas_janela_24h");
    });

    it("mensagens, histórico, propostas, chamadas e avisos: enums, tamanhos e formato", async () => {
      const m = await mundoSecretaria(a);
      const conv = await abrirConversa(s, m.empresa);
      const txt = (n: number): Buffer => Buffer.concat([Buffer.from([1]), Buffer.alloc(n - 1, 5)]);
      const verificar = async (
        tabela: string,
        colunas: Record<string, unknown>,
        restricao: string,
      ) => {
        const e = await erroDe(inserirDireto(m.empresa, tabela, colunas));
        expect([e.code, e.constraint ?? e.message], `${tabela}: ${restricao}`).toEqual([
          "23514",
          restricao,
        ]);
      };
      const msg = {
        empresa_id: m.empresa,
        conversa_id: conv.id,
        seq: 1,
        autor: "cliente",
        texto: txt(40),
      };
      await verificar("mensagens", { ...msg, autor: "robo" }, "mensagens_autor_valido");
      await verificar("mensagens", { ...msg, seq: 0 }, "mensagens_seq_valida");
      await verificar("mensagens", { ...msg, texto: txt(33) }, "mensagens_texto_cifrado");
      await verificar("mensagens", { ...msg, texto: txt(12_034) }, "mensagens_texto_cifrado");
      await verificar(
        "mensagens",
        { ...msg, texto: Buffer.alloc(40, 5) },
        "mensagens_texto_cifrado",
      );
      await verificar(
        "mensagens",
        { ...msg, autor: "secretaria", processada_em: new Date() },
        "mensagem_nasce_nao_tratada",
      );
      const hist = {
        empresa_id: m.empresa,
        conversa_id: conv.id,
        seq: 1,
        papel: "user",
        blocos: txt(50),
      };
      await verificar(
        "historico_modelo",
        { ...hist, papel: "tool" },
        "historico_modelo_papel_valido",
      );
      await verificar(
        "historico_modelo",
        { ...hist, blocos: txt(262_145) },
        "historico_modelo_blocos_cifrados",
      );
      await verificar(
        "historico_modelo",
        { ...hist, blocos: Buffer.alloc(50) },
        "historico_modelo_blocos_cifrados",
      );
      const cham = {
        empresa_id: m.empresa,
        conversa_id: conv.id,
        turno_id: "0198d3a0-0000-7000-8000-000000000001",
        modelo: "claude-haiku-5-5",
        esforco: "medium",
        motivo: "padrao",
        tokens_entrada: 1,
        tokens_saida: 1,
        tokens_cache_leitura: 0,
        tokens_cache_escrita_5m: 0,
        tokens_cache_escrita_1h: 0,
        custo_nano_usd: 1000,
        cambio_centavos_por_dolar: 550,
        custo_microcentavos: 550,
        duracao_ms: 5,
      };
      await verificar(
        "chamadas_modelo",
        { ...cham, esforco: "max" },
        "chamadas_modelo_esforco_valido",
      );
      await verificar(
        "chamadas_modelo",
        { ...cham, motivo: "outro" },
        "chamadas_modelo_motivo_valido",
      );
      await verificar(
        "chamadas_modelo",
        { ...cham, tokens_saida: -1 },
        "chamadas_modelo_tokens_validos",
      );
      await verificar(
        "chamadas_modelo",
        { ...cham, cambio_centavos_por_dolar: 0, custo_microcentavos: 0 },
        "chamadas_modelo_cambio_valido",
      );
      await verificar(
        "chamadas_modelo",
        { ...cham, custo_microcentavos: 549 },
        "chamadas_modelo_custo_coerente",
      );
      await verificar(
        "chamadas_modelo",
        { ...cham, erro: "Erro com texto livre" },
        "chamadas_modelo_erro_valido",
      );
      const aviso = {
        empresa_id: m.empresa,
        tipo: "precisa_do_dono",
        conversa_id: conv.id,
        motivo: "desconto",
      };
      await verificar("avisos_dono", { ...aviso, tipo: "outro" }, "avisos_dono_forma_do_tipo");
      await verificar("avisos_dono", { ...aviso, conversa_id: null }, "avisos_dono_forma_do_tipo");
      await verificar("avisos_dono", { ...aviso, motivo: "tedio" }, "avisos_dono_motivo_valido");
      await verificar(
        "avisos_dono",
        { ...aviso, resumo: Buffer.alloc(40) },
        "avisos_dono_resumo_cifrado",
      );
      await verificar(
        "avisos_dono",
        { empresa_id: m.empresa, tipo: "cota_80" },
        "avisos_dono_forma_do_tipo",
      );
      await verificar(
        "avisos_dono",
        { ...aviso, resolvido_em: new Date() },
        "avisos_dono_resolucao_completa",
      );
    });

    it("propostas: forma de cada tipo, duração, preço, nome cifrado e validade de 15 minutos", async () => {
      const m = await mundoSecretaria(a);
      const conv = await abrirConversa(s, m.empresa);
      const nome = Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 3)]);
      const marcar = {
        empresa_id: m.empresa,
        conversa_id: conv.id,
        tipo: "marcar",
        servico_id: m.servico,
        profissional_id: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        duracao_min: 30,
        preco_centavos: 5000,
        cliente_nome: nome,
        seq_mensagem_cliente: 1,
      };
      const verificar = async (colunas: Record<string, unknown>, restricao: string) => {
        const e = await erroDe(inserirDireto(m.empresa, "propostas_agendamento", colunas));
        expect([e.code, e.constraint], restricao).toEqual(["23514", restricao]);
      };
      await verificar({ ...marcar, tipo: "trocar" }, "propostas_forma_do_tipo");
      await verificar({ ...marcar, estado: "talvez" }, "propostas_estado_valido");
      await verificar({ ...marcar, cliente_nome: null }, "propostas_forma_do_tipo");
      await verificar({ ...marcar, agendamento_alvo_id: m.servico }, "propostas_forma_do_tipo");
      await verificar({ ...marcar, tipo: "cancelar" }, "propostas_forma_do_tipo");
      await verificar({ ...marcar, duracao_min: 4 }, "propostas_duracao_valida");
      await verificar({ ...marcar, preco_centavos: -1 }, "propostas_preco_valido");
      await verificar({ ...marcar, cliente_nome: Buffer.alloc(40) }, "propostas_nome_cifrado");
      await verificar({ ...marcar, seq_mensagem_cliente: -1 }, "propostas_seq_valida");
      const agora = new Date();
      await verificar(
        { ...marcar, criada_em: agora, expira_em: new Date(agora.getTime() + 16 * 60_000) },
        "propostas_validade_15min",
      );
      await verificar(
        { ...marcar, estado: "confirmada", resolvida_em: new Date() },
        "propostas_confirmada_tem_agendamento",
      );
      await verificar({ ...marcar, estado: "vencida" }, "propostas_resolvida_so_fora_de_aberta");
    });

    it("secretaria_config: nome, tom e tamanhos", async () => {
      const m = await mundoSecretaria(a);
      const verificar = async (colunas: Record<string, unknown>, restricao: string) => {
        await limparConfig(m.empresa);
        const e = await erroDe(
          inserirDireto(
            m.empresa,
            "secretaria_config",
            { empresa_id: m.empresa, ...colunas },
            parseContaId(a.ator),
          ),
        );
        expect([e.code, e.constraint], restricao).toEqual(["23514", restricao]);
      };
      await verificar({ nome_atendente: "Ana3" }, "secretaria_config_nome_valido");
      await verificar({ nome_atendente: " Ana" }, "secretaria_config_nome_valido");
      await verificar({ nome_atendente: "A".repeat(41) }, "secretaria_config_nome_valido");
      await verificar({ nome_atendente: "<b>" }, "secretaria_config_nome_valido");
      await verificar({ nome_atendente: "--'" }, "secretaria_config_nome_valido");
      await verificar({ tom: "gritado" }, "secretaria_config_tom_valido");
      await verificar(
        { informacoes_negocio: "x".repeat(4001) },
        "secretaria_config_informacoes_tamanho",
      );
      await verificar({ informacoes_negocio: "" }, "secretaria_config_informacoes_tamanho");
    });
  });

  /** Apaga a configuração da empresa (como dono; só para o teste repetir o INSERT). */
  async function limparConfig(empresa: EmpresaId): Promise<void> {
    await comoDonoAtor(dono, empresa, parseContaId(a.ator), (c) =>
      c.query("DELETE FROM public.secretaria_config WHERE empresa_id = $1", [empresa]),
    );
  }
});

// ---------------------------------------------------------------------------------------------
// S2. isolamento (R2)
// ---------------------------------------------------------------------------------------------

describe("S2. isolamento (R2): uma empresa não vê nem altera linha de outra", () => {
  /** Empresa com uma linha em cada uma das 7 tabelas, toda feita pela camada da aplicação. */
  async function mundoCompleto(nome: string): Promise<{ m: MundoLink; conversaId: string }> {
    const m = await mundoSecretaria(a, { nome });
    await s.config.salvarConfigSecretaria(m.empresa, parseContaId(a.ator), {
      nomeAtendente: "Duda",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
    const conv = await abrirConversa(s, m.empresa);
    const msg = await s.conversas.gravarMensagemCliente(m.empresa, conv.id, "oi");
    expect(msg.ok).toBe(true);
    const vez = await s.conversas.pegarVez(m.empresa, conv.id);
    expect(vez).not.toBeNull();
    if (vez === null) {
      throw new Error("sem vez");
    }
    guardarVez(vez);
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }]);
    await s.conversas.registrarChamada(vez, {
      modelo: "claude-haiku-5-5",
      esforco: "medium",
      motivo: "padrao",
      motivoSubida: null,
      uso: { entrada: 10, saida: 5, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
      custoNanoUsd: 1_000n,
      cambioCentavosPorDolar: 550,
      stopReason: "end_turn",
      erro: null,
      duracaoMs: 12,
    });
    await proporOk(s, m, conv, diaDeHoje(3), "10:00");
    await s.conversas.chamarDono(vez, { motivo: "desconto", resumo: "pediu desconto" });
    return { m, conversaId: conv.id };
  }

  it("A lê só as linhas dela em todas as 7 tabelas (e B, as dela)", async () => {
    const A = await mundoCompleto("Empresa A");
    const B = await mundoCompleto("Empresa B");
    for (const tabela of TABELAS) {
      for (const [mundo, outro] of [
        [A, B],
        [B, A],
      ] as const) {
        const { rows } = await a.comEmpresa(mundo.m.empresa, (tx) =>
          tx.query<{ empresa_id: string }>(`SELECT empresa_id FROM public.${tabela}`),
        );
        expect(rows.length, `${tabela} tem linhas`).toBeGreaterThan(0);
        for (const r of rows) {
          expect(r.empresa_id, tabela).toBe(mundo.m.empresa);
          expect(r.empresa_id, tabela).not.toBe(outro.m.empresa);
        }
      }
    }
  });

  it("A não altera linha de B: UPDATE de linha de B afeta 0 linhas; INSERT com empresa de B é recusado", async () => {
    const A = await mundoCompleto("Empresa A");
    const B = await mundoCompleto("Empresa B");
    await a.comEmpresa(
      A.m.empresa,
      async (tx) => {
        const r1 = await tx.query(
          "UPDATE public.conversas SET mensagens_cliente = 99 WHERE id = $1",
          [B.conversaId],
        );
        expect(r1.rowCount).toBe(0);
        const r2 = await tx.query(
          "UPDATE public.avisos_dono SET resolvido_em = now(), resolvido_por = $1 WHERE empresa_id = $2",
          [A.m.empresa, B.m.empresa],
        );
        expect(r2.rowCount).toBe(0);
        const r3 = await tx.query(
          "UPDATE public.secretaria_config SET tom = 'formal' WHERE empresa_id = $1",
          [B.m.empresa],
        );
        expect(r3.rowCount).toBe(0);
        const r4 = await tx.query(
          "UPDATE public.propostas_agendamento SET estado = 'vencida' WHERE empresa_id = $1",
          [B.m.empresa],
        );
        expect(r4.rowCount).toBe(0);
      },
      { atorId: ATOR_SECRETARIA },
    );
    const e = await erroDe(
      comoApp(A.m.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto)
           VALUES ($1, $2, 50, 'cliente', $3)`,
          [B.m.empresa, B.conversaId, cifradoDeTeste(A.m.empresa, "mensagens.texto", "invasão")],
        ),
      ),
    );
    expect(e.code).toBe("42501");
    // B continua como estava.
    expect(await contar(a, B.m.empresa, "conversas", "mensagens_cliente = 0")).toBe(1);
  });

  it("sem contexto de empresa, o app não vê nenhuma linha das 7 tabelas", async () => {
    await mundoCompleto("Empresa A");
    const app = await (await import("./ajudantes/banco.ts")).abrirApp();
    try {
      for (const tabela of TABELAS) {
        const { rows } = await app.query(`SELECT 1 FROM public.${tabela}`);
        expect(rows, tabela).toHaveLength(0);
      }
    } finally {
      await app.end();
    }
  });

  it("FK composta: conversa, cliente, proposta, serviço e agendamento de outra empresa dão 23503", async () => {
    const A = await mundoCompleto("Empresa A");
    const B = await mundoCompleto("Empresa B");
    const clienteB = (
      await acharOuCriarCliente(B.m.empresa, a.ator, { nome: "Cli B", telefone: telefoneReal(7) })
    ).id;
    const agendaB = await marcarPelaSecretaria(
      s,
      B.m,
      await abrirConversa(s, B.m.empresa, { telefone: telefoneTeste(2) }),
      diaDeHoje(4),
      "11:00",
    );
    const txt = Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 4)]);
    const casos: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
      [
        "mensagens",
        "conversa de B",
        { conversa_id: B.conversaId, seq: 99, autor: "cliente", texto: txt },
        "mensagens_conversa_fk",
      ],
      [
        "historico_modelo",
        "conversa de B",
        { conversa_id: B.conversaId, seq: 99, papel: "user", blocos: txt },
        "historico_modelo_conversa_fk",
      ],
      [
        "chamadas_modelo",
        "conversa de B",
        {
          conversa_id: B.conversaId,
          turno_id: "0198d3a0-0000-7000-8000-000000000001",
          modelo: "m",
          esforco: "low",
          motivo: "padrao",
          tokens_entrada: 0,
          tokens_saida: 0,
          tokens_cache_leitura: 0,
          tokens_cache_escrita_5m: 0,
          tokens_cache_escrita_1h: 0,
          custo_nano_usd: 0,
          cambio_centavos_por_dolar: 550,
          custo_microcentavos: 0,
          duracao_ms: 1,
        },
        "chamadas_modelo_conversa_fk",
      ],
      [
        "avisos_dono",
        "conversa de B",
        { tipo: "precisa_do_dono", conversa_id: B.conversaId, motivo: "outro" },
        "avisos_dono_conversa_fk",
      ],
      [
        "conversas",
        "cliente de B",
        {
          canal: "whatsapp",
          teste: false,
          telefone: txt,
          telefone_indice: Buffer.alloc(32, 1),
          modelo_atual: "m",
          conta_na_cota: true,
          contexto_empresa: "c",
          versao_prompt: "v",
          cliente_id: clienteB,
        },
        "conversas_cliente_fk",
      ],
      [
        "propostas_agendamento",
        "conversa de B",
        {
          conversa_id: B.conversaId,
          tipo: "cancelar",
          agendamento_alvo_id: agendaB,
          seq_mensagem_cliente: 1,
        },
        "propostas_conversa_fk",
      ],
    ];
    for (const [tabela, quem, colunas, restricao] of casos) {
      const e = await erroDe(
        inserirDireto(A.m.empresa, tabela, { empresa_id: A.m.empresa, ...colunas }),
      );
      expect([e.code, e.constraint], `${tabela} com ${quem}`).toEqual(["23503", restricao]);
    }
    // Proposta de A com o alvo, o serviço e o profissional de B: também recusados.
    const convA = await abrirConversa(s, A.m.empresa, { telefone: telefoneTeste(3) });
    const base = { empresa_id: A.m.empresa, conversa_id: convA.id, seq_mensagem_cliente: 1 };
    const alvo = await erroDe(
      inserirDireto(A.m.empresa, "propostas_agendamento", {
        ...base,
        tipo: "cancelar",
        agendamento_alvo_id: agendaB,
      }),
    );
    expect(alvo.constraint).toBe("propostas_alvo_fk");
    const servico = await erroDe(
      inserirDireto(A.m.empresa, "propostas_agendamento", {
        ...base,
        tipo: "marcar",
        servico_id: B.m.servico,
        profissional_id: A.m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        duracao_min: 30,
        preco_centavos: 5000,
        cliente_nome: txt,
      }),
    );
    expect(servico.constraint).toBe("propostas_servico_fk");
    const prof = await erroDe(
      inserirDireto(A.m.empresa, "propostas_agendamento", {
        ...base,
        tipo: "marcar",
        servico_id: A.m.servico,
        profissional_id: B.m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        duracao_min: 30,
        preco_centavos: 5000,
        cliente_nome: txt,
      }),
    );
    expect(prof.constraint).toBe("propostas_profissional_fk");
  });
});

// ---------------------------------------------------------------------------------------------
// S3. ator da secretária
// ---------------------------------------------------------------------------------------------

describe("S3. ator da secretária: só ela fabrica 'pela secretária', e ela só mexe no que é do cliente", () => {
  const insertAgendamento = (
    m: MundoLink,
    ator: typeof ATOR_SECRETARIA,
    origem: string,
    extra: { cliente?: string | null; remarcadoDe?: string | null; hora?: string } = {},
  ) =>
    comoDonoAtor(dono, m.empresa, ator, (c) =>
      c.query(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem,
            cliente_id, remarcado_de_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000, $7, $8, $9)`,
        [
          m.empresa,
          m.profissional,
          m.servico,
          sp(diaDeHoje(5), extra.hora ?? "10:00"),
          sp(diaDeHoje(5), extra.hora === undefined ? "10:30" : `${extra.hora.slice(0, 2)}:30`),
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Maria"),
          origem,
          extra.cliente ?? null,
          extra.remarcadoDe ?? null,
        ],
      ),
    );

  it("a constante do TypeScript é a do SQL, é um ator válido e não existe em plataforma.contas", async () => {
    expect(ATOR_SECRETARIA).toBe("00000000-0000-4000-8000-000000000002");
    expect(parseContaId(ATOR_SECRETARIA)).toBe(ATOR_SECRETARIA);
    expect(ATOR_SECRETARIA).not.toBe(ATOR_LINK_PUBLICO);
    const { rows } = await dono.query<{ prosrc: string }>(
      `SELECT p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('agendamento_ator_secretaria', 'secretaria_config_ator')`,
    );
    expect(rows).toHaveLength(2);
    for (const f of rows) {
      expect(f.prosrc).toContain(ATOR_SECRETARIA);
    }
    const conta = await dono.query("SELECT 1 FROM plataforma.contas WHERE id = $1", [
      ATOR_SECRETARIA,
    ]);
    expect(conta.rowCount).toBe(0);
  });

  it("o ator da secretária não insere origem 'painel' nem 'link'", async () => {
    const m = await mundoSecretaria(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Maria",
      telefone: telefoneReal(3),
    });
    for (const origem of ["painel", "link"]) {
      const e = await erroDe(
        insertAgendamento(m, ATOR_SECRETARIA, origem, { cliente: cliente.id }),
      );
      expect(e.code, origem).toBe("42501");
    }
    const ok = await insertAgendamento(m, ATOR_SECRETARIA, "secretaria", { cliente: cliente.id });
    expect(ok.rowCount).toBe(1);
  });

  it("ninguém mais fabrica 'secretaria': nem conta, nem o link, nem sem ator", async () => {
    const m = await mundoSecretaria(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Maria",
      telefone: telefoneReal(3),
    });
    for (const ator of [parseContaId(a.ator), ATOR_LINK_PUBLICO]) {
      const e = await erroDe(insertAgendamento(m, ator, "secretaria", { cliente: cliente.id }));
      expect(e.code, ator).toBe("42501");
    }
    const semAtor = await erroDe(
      a.comEmpresa(m.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem, cliente_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000, 'secretaria', $7)`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(5), "10:00"),
            sp(diaDeHoje(5), "10:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Maria"),
            cliente.id,
          ],
        ),
      ),
    );
    expect(semAtor.code).toBe("42501");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });

  it("a remarcação feita no painel de um agendamento da secretária continua 'secretaria'", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const id = await marcarPelaSecretaria(s, m, conv, diaDeHoje(5), "10:00");
    const r = await remarcar(m.empresa, a.ator, {
      agendamentoId: id,
      profissionalId: m.profissional,
      novoInicio: sp(diaDeHoje(5), "15:00"),
    });
    expect(r.ok).toBe(true);
    const linhas = await agendamentosDe(a, m.empresa);
    expect(linhas.map((l) => [l.status, l.origem])).toEqual([
      ["remarcado", "secretaria"],
      ["confirmado", "secretaria"],
    ]);
  });

  it("o ator da secretária não altera agendamento sem cliente; com cliente, altera", async () => {
    const m = await mundoSecretaria(a);
    const semCliente = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(diaDeHoje(5), "10:00"),
      fim: sp(diaDeHoje(5), "10:30"),
    });
    const e = await erroDe(
      comoApp(m.empresa, (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [semCliente]),
      ),
    );
    expect(e.code).toBe("42501");
    expect(await contar(a, m.empresa, "agendamentos", "status = 'confirmado'")).toBe(1);
    const conv = await abrirConversa(s, m.empresa);
    const comCliente = await marcarPelaSecretaria(s, m, conv, diaDeHoje(5), "14:00");
    const ok = await comoApp(m.empresa, (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [comCliente]),
    );
    expect(ok.rowCount).toBe(1);
  });

  it("o ator da secretária não grava secretaria_config (nem pelo TypeScript)", async () => {
    const m = await mundoSecretaria(a);
    const e = await erroDe(
      comoApp(m.empresa, (tx) =>
        tx.query("INSERT INTO public.secretaria_config (empresa_id, tom) VALUES ($1, 'formal')", [
          m.empresa,
        ]),
      ),
    );
    expect(e.code).toBe("42501");
    expect(e.message).toBe("secretaria_nao_configura_a_si");
    await expect(
      s.config.salvarConfigSecretaria(m.empresa, ATOR_SECRETARIA, {
        nomeAtendente: "Duda",
        tom: "informal",
        informarPrecos: true,
        informacoesNegocio: null,
      }),
    ).rejects.toMatchObject({ codigo: "ator_invalido" });
    expect(await contar(a, m.empresa, "secretaria_config")).toBe(0);
    // O dono configura; a secretária então não consegue alterar nem apagar a linha.
    await s.config.salvarConfigSecretaria(m.empresa, parseContaId(a.ator), {
      nomeAtendente: "Duda",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
    const upd = await erroDe(
      comoApp(m.empresa, (tx) => tx.query("UPDATE public.secretaria_config SET tom = 'formal'")),
    );
    expect(upd.message).toBe("secretaria_nao_configura_a_si");
  });

  it("sem ator, gravar em qualquer das 7 tabelas dá 42501", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const txt = Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 4)]);
    const sqls: ReadonlyArray<readonly [string, string, unknown[]]> = [
      [
        "secretaria_config",
        "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1)",
        [m.empresa],
      ],
      [
        "conversas",
        `INSERT INTO public.conversas (empresa_id, canal, teste, telefone, telefone_indice, modelo_atual,
           conta_na_cota, contexto_empresa, versao_prompt) VALUES ($1, 'whatsapp', false, $2, $3, 'm', true, 'c', 'v')`,
        [m.empresa, txt, Buffer.alloc(32, 2)],
      ],
      [
        "mensagens",
        "INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto) VALUES ($1, $2, 9, 'cliente', $3)",
        [m.empresa, conv.id, txt],
      ],
      [
        "historico_modelo",
        "INSERT INTO public.historico_modelo (empresa_id, conversa_id, seq, papel, blocos) VALUES ($1, $2, 9, 'user', $3)",
        [m.empresa, conv.id, txt],
      ],
      [
        "propostas_agendamento",
        `INSERT INTO public.propostas_agendamento (empresa_id, conversa_id, tipo, agendamento_alvo_id, seq_mensagem_cliente)
         VALUES ($1, $2, 'cancelar', $3, 1)`,
        [m.empresa, conv.id, m.servico],
      ],
      [
        "chamadas_modelo",
        `INSERT INTO public.chamadas_modelo (empresa_id, conversa_id, turno_id, modelo, esforco, motivo, tokens_entrada,
           tokens_saida, tokens_cache_leitura, tokens_cache_escrita_5m, tokens_cache_escrita_1h, custo_nano_usd,
           cambio_centavos_por_dolar, custo_microcentavos, duracao_ms)
         VALUES ($1, $2, $2, 'm', 'low', 'padrao', 0, 0, 0, 0, 0, 0, 550, 0, 1)`,
        [m.empresa, conv.id],
      ],
      [
        "avisos_dono",
        "INSERT INTO public.avisos_dono (empresa_id, tipo, conversa_id, motivo) VALUES ($1, 'precisa_do_dono', $2, 'outro')",
        [m.empresa, conv.id],
      ],
    ];
    for (const [tabela, sql, valores] of sqls) {
      const e = await erroDe(a.comEmpresa(m.empresa, (tx) => tx.query(sql, valores)));
      expect([e.code, e.message], tabela).toEqual(["42501", "ator_obrigatorio"]);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// S4. propostas (R5)
// ---------------------------------------------------------------------------------------------

describe("S4. propostas: 15 minutos, uma aberta por conversa, transições e não ocupam a agenda", () => {
  it("vale exatamente 15 minutos (pelo relógio do banco) e nasce aberta com o resumo canônico", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const dia = diaDeHoje(3);
    const { propostaId, resumo } = await proporOk(s, m, conv, dia, "15:00", { seq: 4 });
    const [p] = await propostasDe(a, m.empresa);
    expect(p?.id).toBe(propostaId);
    expect(p?.estado).toBe("aberta");
    expect(p?.tipo).toBe("marcar");
    expect(p?.seq_mensagem_cliente).toBe(4);
    expect((p?.expira_em.getTime() ?? 0) - (p?.criada_em.getTime() ?? 0)).toBe(15 * 60_000);
    expect(p?.preco_centavos).toBe(5000);
    expect(resumo).toMatch(
      /^Corte com Ju, (domingo|segunda|terça|quarta|quinta|sexta|sábado) \d{2}\/\d{2} às 15:00, R\$ 50,00$/,
    );
    expect(await s.agenda.propostaAberta(ctxDe(conv))).toMatchObject({
      id: propostaId,
      tipo: "marcar",
      seqMensagemCliente: 4,
    });
  });

  it("uma aberta por conversa: a nova substitui a anterior; direto no banco, a segunda aberta dá 23505", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const dia = diaDeHoje(3);
    const p1 = await proporOk(s, m, conv, dia, "10:00");
    const p2 = await proporOk(s, m, conv, dia, "11:00");
    const todas = await propostasDe(a, m.empresa);
    expect(todas.map((p) => [p.id, p.estado])).toEqual([
      [p1.propostaId, "substituida"],
      [p2.propostaId, "aberta"],
    ]);
    const e = await erroDe(
      inserirDireto(m.empresa, "propostas_agendamento", {
        empresa_id: m.empresa,
        conversa_id: conv.id,
        tipo: "cancelar",
        agendamento_alvo_id: p1.propostaId,
        seq_mensagem_cliente: 1,
      }),
    );
    expect(e.constraint === "propostas_uma_aberta_idx" || e.code === "23503").toBe(true);
    // A proposta substituída não confirma.
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), p1.propostaId),
    ).toEqual({
      ok: false,
      motivo: "vencida",
    });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });

  it("transições: só sai de 'aberta' e nunca volta; o resto da linha é imutável (até para o dono do banco)", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(3), "10:00");
    const atualizar = (sql: string) =>
      comoDonoAtor(dono, m.empresa, ATOR_SECRETARIA, (c) => c.query(sql, [propostaId]));
    const reabrir = await erroDe(
      atualizar("UPDATE public.propostas_agendamento SET estado = 'aberta' WHERE id = $1"),
    );
    expect(reabrir.message).toBe("proposta_nao_reabre");
    const mudarSeq = await erroDe(
      atualizar(
        "UPDATE public.propostas_agendamento SET seq_mensagem_cliente = 9, estado = 'substituida' WHERE id = $1",
      ),
    );
    expect(mudarSeq.message).toBe("proposta_imutavel");
    const ainda = await erroDe(
      atualizar("UPDATE public.propostas_agendamento SET estado = 'vencida' WHERE id = $1"),
    );
    expect(ainda.message).toBe("proposta_ainda_valida");
    await atualizar("UPDATE public.propostas_agendamento SET estado = 'substituida' WHERE id = $1");
    const [p] = await propostasDe(a, m.empresa);
    expect(p?.estado).toBe("substituida");
    expect(p?.resolvida_em).not.toBeNull();
    const depois = await erroDe(
      atualizar("UPDATE public.propostas_agendamento SET estado = 'indisponivel' WHERE id = $1"),
    );
    expect(depois.message).toBe("proposta_ja_resolvida");
    const apagar = await erroDe(
      comoApp(m.empresa, (tx) => tx.query("DELETE FROM public.propostas_agendamento")),
    );
    expect(apagar.code).toBe("42501");
  });

  it("depois de 15 minutos a proposta vence (relógio do banco): a confirmação é recusada e nada é gravado", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(3), "10:00");
    await envelhecerProposta(a, m.empresa, propostaId, 16);
    expect(await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId)).toEqual(
      {
        ok: false,
        motivo: "vencida",
      },
    );
    expect((await propostasDe(a, m.empresa))[0]?.estado).toBe("vencida");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    // Mesmo que o código errasse, o banco recusa confirmar uma proposta vencida.
    const outra = await proporOk(s, m, conv, diaDeHoje(3), "11:00");
    await envelhecerProposta(a, m.empresa, outra.propostaId, 20);
    const e = await erroDe(
      comoApp(m.empresa, (tx) =>
        tx.query(
          "UPDATE public.propostas_agendamento SET estado = 'confirmada', agendamento_id = $2 WHERE id = $1",
          [outra.propostaId, outra.propostaId],
        ),
      ),
    );
    expect(e.message).toBe("proposta_vencida");
  });

  it("a proposta não ocupa a agenda: o link marca o mesmo horário enquanto ela está aberta, e ela então falha", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const dia = diaDeHoje(3);
    const { propostaId } = await proporOk(s, m, conv, dia, "10:00");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    const doLink = await linkDe(a).marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servico,
        profissionalId: m.profissional,
        inicio: sp(dia, "10:00"),
        nome: "Ana",
        telefone: telefoneReal(9),
      },
      tokenNovo(),
    );
    expect(doLink.ok).toBe(true);
    const r = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
    expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    expect((await propostasDe(a, m.empresa))[0]?.estado).toBe("indisponivel");
    const linhas = await agendamentosDe(a, m.empresa);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.origem).toBe("link");
    // E a recusa não deixou cadastro de cliente da secretária para trás.
    expect(await contar(a, m.empresa, "clientes")).toBe(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("a proposta confirmada só tem agendamento se não for cancelamento; estado inválido da proposta alheia dá 'nao_encontrada'", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const outra = await abrirConversa(s, m.empresa, { telefone: telefoneTeste(2) });
    const { propostaId } = await proporOk(s, m, conv, diaDeHoje(3), "10:00");
    // Id de uma proposta que é de OUTRA conversa não se confirma por esta.
    expect(
      await s.agenda.confirmarProposta(ctxDe(outra), await vezDe(s, outra), propostaId),
    ).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
    expect(
      await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), "nao-e-uuid"),
    ).toEqual({
      ok: false,
      motivo: "nao_encontrada",
    });
    const ok = await s.agenda.confirmarProposta(ctxDe(conv), await vezDe(s, conv), propostaId);
    expect(ok).toMatchObject({ ok: true, repetido: false, tipo: "marcar" });
    const [p] = await propostasDe(a, m.empresa);
    expect(p?.estado).toBe("confirmada");
    expect(p?.agendamento_id).not.toBeNull();
  });
});
