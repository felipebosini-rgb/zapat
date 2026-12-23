import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarSecretariaConfig } from "../src/db/secretaria-config.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { abrirApp, criarConta } from "./ajudantes/banco.ts";
import { comEmpresaComGancho, forcarLigadaComoDono, ligacaoDe } from "./ajudantes/ligar.ts";
import {
  abrirConversa,
  contar,
  inserirConversaDireta,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * A ligação da secretária no banco (fatia 2.1c-2, PR A): o mínimo, o gatilho que recusa ligar sem
 * ele, `primeira_ligacao_em`, os privilégios, o aviso `ligada` e a migração sobre base com dados.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const NOME = {
  nomeAtendente: "Ana",
  tom: "informal" as const,
  informarPrecos: true,
  informacoesNegocio: null,
};

/** Empresa com as peças do mínimo que se pedir (as que faltam ficam de fora). */
async function empresaCom(
  p: { nome?: boolean; servico?: boolean; horario?: boolean; profissional?: boolean } = {},
): Promise<EmpresaId> {
  const empresa = await semearEmpresa(a, p.horario === false ? { semana: {} } : {});
  if (p.servico !== false) {
    const servico = await semearServico(a, empresa);
    if (p.profissional !== false) {
      await semearProfissional(a, empresa, { servicos: [servico] });
    }
  }
  if (p.nome !== false) {
    await criarSecretariaConfig({ comEmpresa: a.comEmpresa }).salvarConfigSecretaria(
      empresa,
      a.ator,
      NOME,
    );
  }
  return empresa;
}

/** Uma transação como zapat_app, com o contexto da empresa e (se houver) do ator. Sempre fecha. */
async function comoApp<T>(
  empresa: EmpresaId | null,
  ator: string | null,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const c = await abrirApp();
  try {
    await c.query("BEGIN");
    if (empresa !== null) {
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
    }
    if (ator !== null) {
      await c.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
    }
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (erro) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw erro;
  } finally {
    await c.end();
  }
}

const SQL_LIGAR = "UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1";

async function primeiraDe(empresa: EmpresaId): Promise<Date | null> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ primeira_ligacao_em: Date | null }>(
      "SELECT primeira_ligacao_em FROM public.secretaria_config WHERE empresa_id = $1",
      [empresa],
    );
    return rows[0]?.primeira_ligacao_em ?? null;
  });
}

async function versaoDe(empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ versao: number }>(
      "SELECT versao FROM public.secretaria_config WHERE empresa_id = $1",
      [empresa],
    );
    return rows[0]?.versao ?? 0;
  });
}

async function auditoriaDe(empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela = 'secretaria_config'",
    );
    return rows[0]?.n ?? 0;
  });
}

describe("R20 banco: o mínimo no gatilho (23514, secretaria_config_minimo)", () => {
  it.each([
    ["nome", { nome: false }],
    ["serviço ativo", { servico: false }],
    ["horário de funcionamento", { horario: false }],
    ["profissional que faz serviço ativo", { profissional: false }],
  ])("ligar por SQL como app sem %s é recusado", async (_rotulo, p) => {
    const empresa = await empresaCom(p);
    if ("nome" in p) {
      await comoApp(empresa, a.ator, (c) =>
        c.query("INSERT INTO public.secretaria_config (empresa_id) VALUES ($1)", [empresa]),
      );
    }
    const erro = await erroDe(comoApp(empresa, a.ator, (c) => c.query(SQL_LIGAR, [empresa])));
    expect(erro).toMatchObject({ code: "23514", constraint: "secretaria_config_minimo" });
    expect(await primeiraDe(empresa)).toBeNull();
  });

  it("profissional ativo ligado só a serviço desativado não conta", async () => {
    const empresa = await semearEmpresa(a);
    const servico = await semearServico(a, empresa, { ativo: false });
    await semearProfissional(a, empresa, { servicos: [servico] });
    await criarSecretariaConfig({ comEmpresa: a.comEmpresa }).salvarConfigSecretaria(
      empresa,
      a.ator,
      NOME,
    );
    const erro = await erroDe(comoApp(empresa, a.ator, (c) => c.query(SQL_LIGAR, [empresa])));
    expect(erro).toMatchObject({ code: "23514", constraint: "secretaria_config_minimo" });
  });

  it("profissional desativado, mesmo com serviço ativo, não conta", async () => {
    const empresa = await semearEmpresa(a);
    const servico = await semearServico(a, empresa);
    await semearProfissional(a, empresa, { ativo: false, servicos: [servico] });
    await criarSecretariaConfig({ comEmpresa: a.comEmpresa }).salvarConfigSecretaria(
      empresa,
      a.ator,
      NOME,
    );
    const erro = await erroDe(comoApp(empresa, a.ator, (c) => c.query(SQL_LIGAR, [empresa])));
    expect(erro).toMatchObject({ code: "23514", constraint: "secretaria_config_minimo" });
  });

  it("completa: UPDATE como app liga e preenche primeira_ligacao_em", async () => {
    const empresa = await empresaCom();
    await comoApp(empresa, a.ator, (c) => c.query(SQL_LIGAR, [empresa]));
    expect(await primeiraDe(empresa)).toBeInstanceOf(Date);
  });

  it("completa: INSERT com ligada = true como app liga", async () => {
    const empresa = await empresaCom({ nome: false });
    await comoApp(empresa, a.ator, (c) =>
      c.query(
        "INSERT INTO public.secretaria_config (empresa_id, nome_atendente, ligada) VALUES ($1, 'Ana', true)",
        [empresa],
      ),
    );
    expect(await primeiraDe(empresa)).toBeInstanceOf(Date);
  });

  it("INSERT com ligada = false e primeira_ligacao_em escrita: a primeira fica nula", async () => {
    const empresa = await empresaCom({ nome: false });
    await comoApp(empresa, a.ator, (c) =>
      c.query(
        `INSERT INTO public.secretaria_config (empresa_id, nome_atendente, ligada, primeira_ligacao_em)
         VALUES ($1, 'Ana', false, now())`,
        [empresa],
      ),
    );
    expect(await primeiraDe(empresa)).toBeNull();
  });

  it("desligar e religar: primeira_ligacao_em continua a da primeira vez", async () => {
    const empresa = await empresaCom();
    await ligacaoDe(a).ligar(empresa, a.ator);
    const primeira = await primeiraDe(empresa);
    await ligacaoDe(a).desligar(empresa, a.ator);
    await ligacaoDe(a).ligar(empresa, a.ator);
    expect((await primeiraDe(empresa))?.getTime()).toBe(primeira?.getTime());
  });

  it("o app não escreve primeira_ligacao_em: UPDATE dela dá 42501", async () => {
    const empresa = await empresaCom();
    const erro = await erroDe(
      comoApp(empresa, a.ator, (c) =>
        c.query(
          "UPDATE public.secretaria_config SET primeira_ligacao_em = now() WHERE empresa_id = $1",
          [empresa],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "42501" });
  });

  it("o ator da secretária não liga a secretária (42501)", async () => {
    const empresa = await empresaCom();
    const erro = await erroDe(
      comoApp(empresa, ATOR_SECRETARIA, (c) => c.query(SQL_LIGAR, [empresa])),
    );
    expect(erro).toMatchObject({ code: "42501" });
  });

  it("sem ator, a ligação é recusada pelo exigir_ator (42501)", async () => {
    const empresa = await empresaCom();
    const erro = await erroDe(comoApp(empresa, null, (c) => c.query(SQL_LIGAR, [empresa])));
    expect(erro).toMatchObject({ code: "42501" });
  });

  it("o mínimo é de uma empresa só: B completa e A vazia dá tudo falso, numa linha só", async () => {
    const vazia = await empresaCom({
      nome: false,
      servico: false,
      horario: false,
      profissional: false,
    });
    await empresaCom();
    const { rows } = await comoApp(vazia, a.ator, (c) =>
      c.query<{
        tem_nome: boolean;
        tem_servico: boolean;
        tem_horario: boolean;
        tem_profissional: boolean;
      }>(
        "SELECT tem_nome, tem_servico, tem_horario, tem_profissional FROM app.minimo_da_secretaria()",
      ),
    );
    expect(rows).toEqual([
      { tem_nome: false, tem_servico: false, tem_horario: false, tem_profissional: false },
    ]);
  });

  it("sem empresa no contexto, o mínimo nunca dá verdadeiro (tudo falso, ou erro)", async () => {
    await empresaCom();
    let rodou = false;
    try {
      const { rows } = await comoApp(null, a.ator, (c) =>
        c.query<Record<string, boolean>>(
          "SELECT tem_nome, tem_servico, tem_horario, tem_profissional FROM app.minimo_da_secretaria()",
        ),
      );
      rodou = true;
      expect(rows).toHaveLength(1);
      for (const valor of Object.values(rows[0] ?? {})) {
        expect(valor).toBe(false);
      }
    } catch (erro) {
      expect(rodou).toBe(false);
      expect(erro).toBeInstanceOf(Error);
    }
  });
});

describe("aviso de ligada no banco (avisos_email, tipo 'ligada')", () => {
  const CONTEUDO = '{"autorNome":"Ana","servicos":[],"totalServicos":0,"descontoMaximoPct":0}';

  it("um aviso ligada por dono: o segundo do mesmo dono é recusado (23505)", async () => {
    const empresa = await empresaCom();
    const conta = await criarConta(a.dono, {
      email: "dono.ligada@teste.local",
      empresaId: empresa,
    });
    const inserir = () =>
      comoApp(empresa, a.ator, (c) =>
        c.query(
          "INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo) VALUES ($1, $2, 'ligada', $3::jsonb)",
          [empresa, conta, CONTEUDO],
        ),
      );
    await inserir();
    expect(await erroDe(inserir())).toMatchObject({ code: "23505" });
  });

  // Cada caso: o tipo, o mudanca_id e o conteúdo, como SQL (valores fixos do próprio teste).
  const CASOS_RECUSADOS: ReadonlyArray<readonly [string, string, string, string]> = [
    ["mudança sem mudanca_id", "'mudanca'", "NULL", "NULL"],
    ["mudança com conteúdo", "'mudanca'", "gen_random_uuid()", "'{\"a\": 1}'::jsonb"],
    ["ligada com mudanca_id", "'ligada'", "gen_random_uuid()", "'{\"a\": 1}'::jsonb"],
    ["ligada sem conteúdo", "'ligada'", "NULL", "NULL"],
    ["tipo desconhecido", "'outro'", "NULL", "'{\"a\": 1}'::jsonb"],
    ["conteúdo que é lista", "'ligada'", "NULL", "'[]'::jsonb"],
    [
      "conteúdo acima de 90.000 bytes",
      "'ligada'",
      "NULL",
      "jsonb_build_object('x', repeat('a', 90001))",
    ],
  ];

  it.each(CASOS_RECUSADOS)("recusa %s (23514)", async (_rotulo, tipo, mudanca, conteudo) => {
    const empresa = await empresaCom();
    const conta = await criarConta(a.dono, {
      email: "dono.recusa@teste.local",
      empresaId: empresa,
    });
    const erro = await erroDe(
      comoApp(empresa, a.ator, (c) =>
        c.query(
          `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, mudanca_id, conteudo)
           VALUES ($1, $2, ${tipo}, ${mudanca}, ${conteudo})`,
          [empresa, conta],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "23514" });
  });
});

describe("a migração sobre base com dados (como dono, numa transação que termina em ROLLBACK)", () => {
  const MIGRACAO = readFileSync(
    new URL("../db/migracoes/20270105000001_ligar_secretaria.sql", import.meta.url),
    "utf8",
  );

  /** O trecho `migrate:up` do próprio arquivo (o que o dbmate roda). */
  function trechoUp(): string {
    const inicio = MIGRACAO.indexOf("-- migrate:up") + "-- migrate:up".length;
    const fim = MIGRACAO.indexOf("-- migrate:down");
    return MIGRACAO.slice(inicio, fim);
  }

  it("com nome: ligada e primeira preenchida; sem nome: desligada e nula; versão igual", async () => {
    // As empresas são criadas antes da transação (o helper abre a sua própria).
    const comNome = await semearEmpresa(a);
    const semNome = await semearEmpresa(a);
    const dono = a.dono;
    await dono.query("BEGIN");
    try {
      // Desfaz o que a migração criou.
      await dono.query(`
        DROP TRIGGER secretaria_config_1b_ligar ON public.secretaria_config;
        DROP FUNCTION app.secretaria_config_ligar();
        DROP FUNCTION app.minimo_da_secretaria();
        DROP INDEX public.avisos_email_ligada_conta_key;
        ALTER TABLE public.avisos_email DROP CONSTRAINT avisos_email_conteudo_valido,
          DROP CONSTRAINT avisos_email_tipo_coerente, DROP CONSTRAINT avisos_email_tipo_valido;
        ALTER TABLE public.avisos_email DROP COLUMN conteudo, DROP COLUMN tipo;
        ALTER TABLE public.avisos_email ALTER COLUMN mudanca_id SET NOT NULL;
        ALTER TABLE public.secretaria_config DROP COLUMN primeira_ligacao_em, DROP COLUMN ligada;
      `);
      // Semeia a configuração de cada empresa, como o banco era antes da migração.
      for (const [empresa, nome] of [
        [comNome, "Ana"],
        [semNome, null],
      ] as const) {
        await dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
        await dono.query("SELECT set_config('app.ator_id', $1, true)", [a.ator]);
        if (nome !== null) {
          await dono.query(
            "INSERT INTO public.secretaria_config (empresa_id, nome_atendente) VALUES ($1, $2)",
            [empresa, nome],
          );
        } else {
          await dono.query("INSERT INTO public.secretaria_config (empresa_id) VALUES ($1)", [
            empresa,
          ]);
        }
      }
      const versoesAntes = new Map<EmpresaId, number>();
      for (const empresa of [comNome, semNome]) {
        await dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
        const { rows } = await dono.query<{ versao: number }>(
          "SELECT versao FROM public.secretaria_config WHERE empresa_id = $1",
          [empresa],
        );
        versoesAntes.set(empresa, rows[0]?.versao ?? -1);
      }

      await dono.query(trechoUp());

      for (const [empresa, comNomeEsperado] of [
        [comNome, true],
        [semNome, false],
      ] as const) {
        await dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresa]);
        const { rows } = await dono.query<{
          ligada: boolean;
          primeira_ligacao_em: Date | null;
          versao: number;
        }>(
          "SELECT ligada, primeira_ligacao_em, versao FROM public.secretaria_config WHERE empresa_id = $1",
          [empresa],
        );
        expect(rows[0]?.ligada).toBe(comNomeEsperado);
        expect(rows[0]?.primeira_ligacao_em !== null).toBe(comNomeEsperado);
        expect(rows[0]?.versao).toBe(versoesAntes.get(empresa));
      }
    } finally {
      await dono.query("ROLLBACK");
    }
  });
});

describe("ligar, desligar e a situação (módulo de banco)", () => {
  /** Pendentes (mensagens de cliente sem processada_em), por conversa, lidas como dono da empresa. */
  const pendentesPorConversa = (empresa: EmpresaId) =>
    comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ conversa_id: string }>(
        "SELECT conversa_id::text AS conversa_id FROM public.mensagens WHERE autor = 'cliente' AND processada_em IS NULL",
      );
      return rows.map((r) => r.conversa_id);
    });

  it("ligar, passando de desligada para ligada, tira da fila só as pendentes de WhatsApp ativas desta empresa", async () => {
    const empresa = await empresaCom();
    const outra = await empresaCom();
    const s = secretariaDe(a);
    const ativa = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(1),
      canal: "whatsapp",
    });
    const dono = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(2),
      canal: "whatsapp",
    });
    const simulador = await inserirConversaDireta(a, empresa, {
      telefone: telefoneTeste(3),
      canal: "simulador",
    });
    const deOutra = await inserirConversaDireta(a, outra, {
      telefone: telefoneReal(4),
      canal: "whatsapp",
    });
    await s.conversas.gravarMensagemCliente(empresa, ativa, "já tratada");
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.mensagens SET processada_em = now() WHERE conversa_id = $1", [ativa]),
    );
    await s.conversas.gravarMensagemCliente(empresa, ativa, "pendente de ativa");
    await s.conversas.gravarMensagemCliente(empresa, dono, "pendente de dono");
    await s.conversas.gravarMensagemCliente(empresa, simulador, "pendente de teste");
    await s.conversas.gravarMensagemCliente(outra, deOutra, "pendente de outra");
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.conversas SET estado = 'precisa_do_dono', motivo_dono = 'outro' WHERE id = $1",
        [dono],
      ),
    );
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: true });
    expect(await pendentesPorConversa(empresa)).toEqual(expect.arrayContaining([dono, simulador]));
    expect(await pendentesPorConversa(empresa)).not.toContain(ativa);
    expect(
      await comoDonoAtor(a.dono, outra, a.ator, (c) =>
        c.query(
          "SELECT count(*)::int AS n FROM public.mensagens WHERE processada_em IS NULL AND autor = 'cliente'",
        ),
      ),
    ).toMatchObject({ rows: [{ n: 1 }] });
  });

  it("ligar o que já está ligado não marca nenhuma pendente", async () => {
    const empresa = await empresaCom();
    const s = secretariaDe(a);
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: true });
    const ativa = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(1),
      canal: "whatsapp",
    });
    await s.conversas.gravarMensagemCliente(empresa, ativa, "pendente");
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: false });
    expect(await pendentesPorConversa(empresa)).toEqual([ativa]);
  });

  it("responder uma mensagem, desligar e ligar de novo: ligar devolve ok e a resposta da secretária segue sem processada_em", async () => {
    const empresa = await empresaCom();
    const s = secretariaDe(a);
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: true });
    const conversa = await abrirConversa(s, empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
    });
    await s.conversas.gravarMensagemCliente(empresa, conversa.id, "oi");
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.mensagens SET processada_em = now() WHERE autor = 'cliente'"),
    );
    await s.conversas.gravarMensagemSecretaria(
      await vezDe(s, conversa),
      "Olá, em que posso ajudar?",
    );
    await ligacaoDe(a).desligar(empresa, a.ator);
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: false });
    const linhas = await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ autor: string; processada_em: Date | null }>(
        "SELECT autor, processada_em FROM public.mensagens ORDER BY seq",
      );
      return rows;
    });
    expect(linhas.map((l) => [l.autor, l.processada_em !== null])).toEqual([
      ["cliente", true],
      ["secretaria", false],
    ]);
  });

  it("corrida: o único serviço sai entre a leitura do mínimo e o UPDATE: minimo_incompleto com o mínimo certo, nada gravado", async () => {
    const empresa = await empresaCom();
    const gancho = comEmpresaComGancho(
      a,
      (t) => t.includes("app.minimo_da_secretaria"),
      async () => {
        await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
          c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empresa]),
        );
      },
    );
    const resultado = await ligacaoDe({ ...a, comEmpresa: gancho }).ligar(empresa, a.ator);
    expect(resultado).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
      minimo: { nome: true, servico: false, horario: true, profissional: false },
    });
    expect((await ligacaoDe(a).lerSituacao(empresa)).ligada).toBe(false);
    expect(await contar(a, empresa, "avisos_email", "tipo = 'ligada'")).toBe(0);
  });

  it("sem linha de configuração: desligada, sem mínimo e sem atender", async () => {
    const empresa = await semearEmpresa(a);
    const situacao = await ligacaoDe(a).lerSituacao(empresa);
    expect(situacao).toMatchObject({
      ligada: false,
      atende: false,
      primeiraLigacaoEm: null,
      // A empresa de teste já nasce com horário de funcionamento (semana padrão).
      minimo: { nome: false, servico: false, horario: true, profissional: false },
    });
  });

  it("ligada e completa atende; ligada e depois sem um item do mínimo, não", async () => {
    const empresa = await empresaCom();
    await ligacaoDe(a).ligar(empresa, a.ator);
    expect((await ligacaoDe(a).lerSituacao(empresa)).atende).toBe(true);
    // Tira o único serviço do ar: a secretária continua ligada, mas parada (o gatilho só confere na ligação).
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empresa]),
    );
    expect(await ligacaoDe(a).lerSituacao(empresa)).toMatchObject({
      ligada: true,
      atende: false,
      minimo: { servico: false, nome: true, horario: true, profissional: false },
    });
  });

  it("o dono do banco também não liga sem o mínimo (o gatilho vale para todos)", async () => {
    const empresa = await empresaCom({ horario: false });
    await expect(forcarLigadaComoDono(a, empresa)).rejects.toThrow();
    expect((await ligacaoDe(a).lerSituacao(empresa)).ligada).toBe(false);
  });

  it("ligar devolve primeira: true na primeira vez e false depois, sem versão nova nem auditoria", async () => {
    const empresa = await empresaCom();
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: true });
    const versao = await versaoDe(empresa);
    const auditoria = await auditoriaDe(empresa);
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: false });
    expect(await versaoDe(empresa)).toBe(versao);
    expect(await auditoriaDe(empresa)).toBe(auditoria);
  });

  it("ligar de novo com a secretária já ligada devolve ok mesmo que o mínimo tenha caído depois", async () => {
    const empresa = await empresaCom();
    expect((await ligacaoDe(a).ligar(empresa, a.ator)).ok).toBe(true);
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [empresa]),
    );
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({ ok: true, primeira: false });
    expect((await ligacaoDe(a).lerSituacao(empresa)).ligada).toBe(true);
  });

  it("ligar sem o mínimo devolve minimo_incompleto com o que está pronto", async () => {
    const empresa = await empresaCom({ horario: false });
    expect(await ligacaoDe(a).ligar(empresa, a.ator)).toEqual({
      ok: false,
      motivo: "minimo_incompleto",
      minimo: { nome: true, servico: true, horario: false, profissional: true },
    });
    expect((await ligacaoDe(a).lerSituacao(empresa)).ligada).toBe(false);
  });

  it("duas ligações ao mesmo tempo: uma só primeira, e um aviso por dono", async () => {
    const empresa = await empresaCom();
    await criarConta(a.dono, { email: "dono.um@teste.local", empresaId: empresa });
    await criarConta(a.dono, { email: "dono.dois@teste.local", empresaId: empresa });
    const [x, y] = await Promise.all([
      ligacaoDe(a).ligar(empresa, a.ator),
      ligacaoDe(a).ligar(empresa, a.ator),
    ]);
    expect([x, y].filter((r) => r.ok && r.primeira)).toHaveLength(1);
    const avisos = await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.avisos_email WHERE tipo = 'ligada'",
      );
      return rows[0]?.n ?? 0;
    });
    expect(avisos).toBe(2);
  });

  it("desligar o desligado: mudou falso; desligar a ligada: mudou verdadeiro", async () => {
    const empresa = await empresaCom();
    expect(await ligacaoDe(a).desligar(empresa, a.ator)).toEqual({ ok: true, mudou: false });
    await ligacaoDe(a).ligar(empresa, a.ator);
    expect(await ligacaoDe(a).desligar(empresa, a.ator)).toEqual({ ok: true, mudou: true });
    expect((await ligacaoDe(a).lerSituacao(empresa)).ligada).toBe(false);
  });

  it("ator de sistema não liga nem desliga: ator_invalido, antes de qualquer consulta", async () => {
    const empresa = await empresaCom();
    for (const ator of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO]) {
      await expect(ligacaoDe(a).ligar(empresa, ator)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(ligacaoDe(a).desligar(empresa, ator)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
    }
  });

  it("conversas de clientes abertas: só whatsapp com janela aberta, desta empresa", async () => {
    const empresa = await empresaCom();
    const outra = await empresaCom();
    await inserirConversaDireta(a, empresa, { telefone: telefoneReal(1), canal: "whatsapp" });
    await inserirConversaDireta(a, empresa, { telefone: telefoneReal(2), canal: "whatsapp" });
    await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(3),
      canal: "whatsapp",
      horasAtras: -25,
    });
    await inserirConversaDireta(a, empresa, { telefone: telefoneTeste(4), canal: "simulador" });
    await inserirConversaDireta(a, outra, { telefone: telefoneReal(5), canal: "whatsapp" });
    expect(await ligacaoDe(a).conversasDeClientesAbertas(empresa)).toBe(2);
    expect(await ligacaoDe(a).conversasDeClientesAbertas(outra)).toBe(1);
  });
});

describe("ficouSemResposta: a pendente sem resposta pela hora do banco", () => {
  /** Uma conversa de WhatsApp com a mensagem 1 do cliente já no histórico do modelo. */
  async function conversaComHistorico() {
    const empresa = await empresaCom();
    const s = secretariaDe(a);
    const conversa = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(1),
      canal: "whatsapp",
    });
    await s.conversas.gravarMensagemCliente(empresa, conversa, "primeira");
    const vez = await vezDe(s, { id: conversa, empresaId: empresa });
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "primeira" }]);
    return { empresa, conversa, s };
  }

  it("sem histórico do modelo: false", async () => {
    const empresa = await empresaCom();
    const s = secretariaDe(a);
    const conversa = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(1),
      canal: "whatsapp",
    });
    await s.conversas.gravarMensagemCliente(empresa, conversa, "pendente");
    expect(await s.conversas.ficouSemResposta(empresa, conversa, 1)).toBe(false);
  });

  it("com outra empresa: false", async () => {
    const { empresa, conversa, s } = await conversaComHistorico();
    const outra = await empresaCom();
    await s.conversas.gravarMensagemCliente(empresa, conversa, "pendente");
    expect(await s.conversas.ficouSemResposta(outra, conversa, 2)).toBe(false);
    expect(await s.conversas.ficouSemResposta(empresa, conversa, 2)).toBe(true);
  });

  it("pendente posterior ao histórico, sem resposta da secretária: true", async () => {
    const { empresa, conversa, s } = await conversaComHistorico();
    await s.conversas.gravarMensagemCliente(empresa, conversa, "pendente");
    expect(await s.conversas.ficouSemResposta(empresa, conversa, 2)).toBe(true);
  });

  it("com resposta da secretária depois da última linha do histórico: false", async () => {
    const { empresa, conversa, s } = await conversaComHistorico();
    await s.conversas.gravarMensagemCliente(empresa, conversa, "pendente");
    const vez = await vezDe(s, { id: conversa, empresaId: empresa });
    await s.conversas.gravarMensagemSecretaria(vez, "resposta");
    expect(await s.conversas.ficouSemResposta(empresa, conversa, 2)).toBe(false);
  });

  it("resposta e histórico de outra conversa da mesma empresa não contam", async () => {
    const { empresa, conversa, s } = await conversaComHistorico();
    await s.conversas.gravarMensagemCliente(empresa, conversa, "pendente");
    const outra = await inserirConversaDireta(a, empresa, {
      telefone: telefoneReal(2),
      canal: "whatsapp",
    });
    const vez = await vezDe(s, { id: outra, empresaId: empresa });
    await s.conversas.gravarMensagemSecretaria(vez, "resposta a outro cliente");
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "de outro cliente" }]);
    // Segunda linha: com uma só, o seq empata com o da primeira conversa e o teste não vê a troca.
    await s.conversas.anexarHistorico(vez, "assistant", [{ type: "text", text: "x" }]);
    expect(await s.conversas.ficouSemResposta(empresa, conversa, 2)).toBe(true);
  });
});
