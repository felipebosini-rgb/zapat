import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  agendaDoDia,
  cancelar,
  criarBloqueio,
  detalheAgendamento,
  lerAgendamento,
  lerProfissional,
  listarProfissionais,
  marcar,
  remarcar,
  removerBloqueio,
} from "../src/db/agenda.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { horariosLivres } from "../src/db/disponibilidade.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { abrirApp } from "./ajudantes/banco.ts";
import { AGORA_EQUIPE, DIA_EQUIPE, type Equipe, semearEquipe } from "./ajudantes/profissional.ts";

let ag: Ambiente;
let eq: Equipe;

beforeAll(async () => {
  ag = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(ag);
});
beforeEach(async () => {
  await limparTudo(ag);
  eq = await semearEquipe(ag);
});

/** Transação como zapat_app com empresa, ator e (se houver) profissional no contexto. Sempre desfaz. */
async function comoApp<T>(
  profissional: string | null,
  fn: (c: pg.Client) => Promise<T>,
  empresa: EmpresaId = eq.empresa,
): Promise<T> {
  const c = await abrirApp();
  try {
    await c.query("BEGIN");
    await c.query(
      "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
      [empresa, ag.ator],
    );
    if (profissional !== null) {
      await c.query("SELECT set_config('app.profissional_id', $1, true)", [profissional]);
    }
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id).sort();

describe("RLS estreitada pelo profissional (D3)", () => {
  it("com app.profissional_id = A, o SELECT nas 4 tabelas só traz A", async () => {
    await comoApp(eq.a, async (c) => {
      expect(ids((await c.query("SELECT id FROM public.profissionais")).rows)).toEqual([eq.a]);
      const ps = await c.query<{ profissional_id: string }>(
        "SELECT profissional_id FROM public.profissionais_servicos",
      );
      expect(ps.rows.map((r) => r.profissional_id)).toEqual([eq.a]);
      expect(ids((await c.query("SELECT id FROM public.agendamentos")).rows)).toEqual([eq.agA]);
      expect(ids((await c.query("SELECT id FROM public.bloqueios")).rows)).toEqual([eq.blqA]);
    });
  });

  it("sem escopo (dono), a RLS continua mostrando tudo da empresa", async () => {
    await comoApp(null, async (c) => {
      expect(ids((await c.query("SELECT id FROM public.profissionais")).rows)).toEqual(
        [eq.a, eq.b].sort(),
      );
      expect((await c.query("SELECT 1 FROM public.profissionais_servicos")).rowCount).toBe(2);
      expect(ids((await c.query("SELECT id FROM public.agendamentos")).rows)).toEqual(
        [eq.agA, eq.agB].sort(),
      );
      expect(ids((await c.query("SELECT id FROM public.bloqueios")).rows)).toEqual(
        [eq.blqA, eq.blqB].sort(),
      );
    });
  });

  it("com string vazia no contexto o escopo some (igual a sem escopo)", async () => {
    await comoApp("", async (c) => {
      expect((await c.query("SELECT 1 FROM public.agendamentos")).rowCount).toBe(2);
    });
  });

  it("A não consegue INSERT para B (viola a RLS) em agendamentos, bloqueios e profissionais_servicos", async () => {
    await comoApp(eq.a, async (c) => {
      const e = await erroDe(
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'X', 100)`,
          [eq.empresa, eq.b, eq.servico, sp(DIA_EQUIPE, "16:00"), sp(DIA_EQUIPE, "16:30")],
        ),
      );
      expect(e.code).toBe("42501");
      expect(e.message).toMatch(/row-level security/);
    });
    await comoApp(eq.a, async (c) => {
      const e = await erroDe(
        c.query(
          `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
           VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'X')`,
          [eq.empresa, eq.b, sp(DIA_EQUIPE, "16:00"), sp(DIA_EQUIPE, "16:30")],
        ),
      );
      expect(e.code).toBe("42501");
      expect(e.message).toMatch(/row-level security/);
    });
    // O dono (sem escopo) insere para B normalmente: a mesma linha é aceita.
    await comoApp(null, async (c) => {
      const r = await c.query(
        `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'X')`,
        [eq.empresa, eq.b, sp(DIA_EQUIPE, "16:00"), sp(DIA_EQUIPE, "16:30")],
      );
      expect(r.rowCount).toBe(1);
    });
  });

  it("A não consegue mover uma linha própria para B (WITH CHECK)", async () => {
    // O app só tem UPDATE em status e motivo; por isso a prova é com o dono do banco, que
    // também está sujeito à política, com o mesmo escopo no contexto.
    const dono = ag.dono;
    await dono.query("BEGIN");
    try {
      await dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true), set_config('app.profissional_id', $3, true)",
        [eq.empresa, ag.ator, eq.a],
      );
      const e = await erroDe(
        dono.query("UPDATE public.bloqueios SET profissional_id = $1 WHERE id = $2", [
          eq.b,
          eq.blqA,
        ]),
      );
      expect(e.code).toBe("42501");
      expect(e.message).toMatch(/row-level security/);
    } finally {
      await dono.query("ROLLBACK");
    }
  });

  it("UPDATE e DELETE em linhas de B afetam 0 linhas", async () => {
    await comoApp(eq.a, async (c) => {
      const up = await c.query(
        "UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1",
        [eq.agB],
      );
      expect(up.rowCount).toBe(0);
      const del = await c.query("DELETE FROM public.bloqueios WHERE id = $1", [eq.blqB]);
      expect(del.rowCount).toBe(0);
      const ps = await c.query(
        "DELETE FROM public.profissionais_servicos WHERE profissional_id = $1",
        [eq.b],
      );
      expect(ps.rowCount).toBe(0);
      const pr = await c.query("UPDATE public.profissionais SET nome = 'Invadido' WHERE id = $1", [
        eq.b,
      ]);
      expect(pr.rowCount).toBe(0);
    });
    // Nada mudou no banco.
    await comoApp(null, async (c) => {
      const r = await c.query<{ status: string }>(
        "SELECT status FROM public.agendamentos WHERE id = $1",
        [eq.agB],
      );
      expect(r.rows[0]?.status).toBe("confirmado");
      expect(
        (await c.query("SELECT 1 FROM public.bloqueios WHERE id = $1", [eq.blqB])).rowCount,
      ).toBe(1);
    });
  });

  it("A mexe nas próprias linhas (cancela o seu, apaga o seu compromisso)", async () => {
    await comoApp(eq.a, async (c) => {
      const up = await c.query(
        "UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1",
        [eq.agA],
      );
      expect(up.rowCount).toBe(1);
      const del = await c.query("DELETE FROM public.bloqueios WHERE id = $1", [eq.blqA]);
      expect(del.rowCount).toBe(1);
    });
  });

  it("R1 continua valendo com escopo: dois agendamentos de A no mesmo horário dão 23P01", async () => {
    await comoApp(eq.a, async (c) => {
      const e = await erroDe(
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'Outro', 100)`,
          [eq.empresa, eq.a, eq.servico, sp(DIA_EQUIPE, "10:00"), sp(DIA_EQUIPE, "10:30")],
        ),
      );
      expect(e.code).toBe("23P01");
      expect(e.constraint).toBe("agendamentos_sem_sobreposicao");
    });
  });

  it("outra empresa continua invisível mesmo com o id do profissional certo no escopo", async () => {
    const outra = await semearEquipe(ag, undefined, { a: "Clara", b: "Davi" });
    // Contexto da empresa errada + profissional da empresa certa: nada aparece.
    await comoApp(
      eq.a,
      async (c) => {
        expect((await c.query("SELECT 1 FROM public.agendamentos")).rowCount).toBe(0);
        expect((await c.query("SELECT 1 FROM public.profissionais")).rowCount).toBe(0);
      },
      outra.empresa,
    );
  });

  it("as políticas das 4 tabelas contêm profissional_atual e seguem sendo uma só, isolamento_empresa", async () => {
    const { rows } = await ag.dono.query<{
      tabela: string;
      polname: string;
      polcmd: string;
      usando: string;
      com_check: string;
    }>(
      `SELECT p.polrelid::regclass::text AS tabela, p.polname, p.polcmd,
              pg_get_expr(p.polqual, p.polrelid) AS usando,
              pg_get_expr(p.polwithcheck, p.polrelid) AS com_check
         FROM pg_policy p
        WHERE p.polrelid IN ('public.profissionais'::regclass, 'public.profissionais_servicos'::regclass,
                             'public.agendamentos'::regclass, 'public.bloqueios'::regclass)
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.tabela)).toEqual([
      "agendamentos",
      "bloqueios",
      "profissionais",
      "profissionais_servicos",
    ]);
    for (const r of rows) {
      expect(r.polname, r.tabela).toBe("isolamento_empresa");
      expect(r.polcmd, r.tabela).toBe("*");
      for (const texto of [r.usando, r.com_check]) {
        expect(texto, r.tabela).toMatch(/app\.empresa_atual\(\)/);
        expect(texto, r.tabela).toMatch(/app\.profissional_atual\(\)/);
      }
    }
    const coluna = (t: string) => (t === "profissionais" ? "id" : "profissional_id");
    for (const r of rows) {
      expect(r.usando, r.tabela).toMatch(
        new RegExp(`[( ]${coluna(r.tabela)} = \\(\\s*SELECT app\\.profissional_atual`),
      );
    }
  });

  it("app.profissional_atual: o app executa, PUBLIC não; sem contexto devolve NULL; uuid ruim falha fechado", async () => {
    const { rows } = await ag.dono.query<{ app: boolean; publico: boolean }>(
      `SELECT has_function_privilege('zapat_app', 'app.profissional_atual()', 'EXECUTE') AS app,
              has_function_privilege('public', 'app.profissional_atual()', 'EXECUTE') AS publico`,
    );
    expect(rows[0]).toEqual({ app: true, publico: false });
    await comoApp(null, async (c) => {
      const r = await c.query<{ v: string | null }>("SELECT app.profissional_atual() AS v");
      expect(r.rows[0]?.v).toBeNull();
    });
    await comoApp("isto-nao-e-uuid", async (c) => {
      const e = await erroDe(c.query("SELECT id FROM public.agendamentos"));
      expect(e.code).toBe("22P02");
    });
  });
});

describe("cinto: com profissional no contexto, a configuração recusa escrita (42501 so_dono)", () => {
  const escritas: ReadonlyArray<readonly [string, (eq: Equipe) => [string, unknown[]]]> = [
    [
      "INSERT em servicos",
      (e) => [
        "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'Novo', 30, 100)",
        [e.empresa],
      ],
    ],
    [
      "UPDATE em servicos",
      (e) => ["UPDATE public.servicos SET ativo = false WHERE id = $1", [e.servico]],
    ],
    [
      "INSERT em horarios_funcionamento",
      (e) => [
        "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 0, '08:00', '09:00')",
        [e.empresa],
      ],
    ],
    ["DELETE em horarios_funcionamento", () => ["DELETE FROM public.horarios_funcionamento", []]],
    [
      "INSERT em profissionais",
      (e) => [
        "INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, 'Intruso')",
        [e.empresa],
      ],
    ],
    [
      "UPDATE em profissionais (a própria linha)",
      (e) => [
        "UPDATE public.profissionais SET ativo = true, nome = 'Ana Renomeada' WHERE id = $1",
        [e.a],
      ],
    ],
    [
      "INSERT em profissionais_servicos",
      (e) => [
        "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) SELECT $1, $2, s.id FROM public.servicos s ON CONFLICT DO NOTHING",
        [e.empresa, e.a],
      ],
    ],
    [
      "DELETE em profissionais_servicos (a própria linha)",
      (e) => ["DELETE FROM public.profissionais_servicos WHERE profissional_id = $1", [e.a]],
    ],
    [
      "UPDATE em empresas",
      (e) => ["UPDATE public.empresas SET nome = 'Outro nome' WHERE id = $1", [e.empresa]],
    ],
  ];

  it.each(escritas)("%s", async (_nome, montar) => {
    const [sql, valores] = montar(eq);
    await comoApp(eq.a, async (c) => {
      const e = await erroDe(c.query(sql, valores));
      expect(e.code).toBe("42501");
      expect(e.message).toBe("so_dono");
    });
  });

  it("sem escopo (o dono) as mesmas escritas passam", async () => {
    await comoApp(null, async (c) => {
      expect(
        (await c.query("UPDATE public.servicos SET descricao = 'ok' WHERE id = $1", [eq.servico]))
          .rowCount,
      ).toBe(1);
      expect(
        (await c.query("UPDATE public.profissionais SET nome = 'Ana 2' WHERE id = $1", [eq.a]))
          .rowCount,
      ).toBe(1);
      expect(
        (await c.query("UPDATE public.empresas SET nome = 'Novo nome' WHERE id = $1", [eq.empresa]))
          .rowCount,
      ).toBe(1);
    });
  });

  it("o cinto está ligado nas 5 tabelas e a função não tem EXECUTE para PUBLIC", async () => {
    const { rows } = await ag.dono.query<{ tabela: string }>(
      `SELECT DISTINCT t.tgrelid::regclass::text AS tabela
         FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = 'recusar_com_profissional' AND NOT t.tgisinternal
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.tabela)).toEqual([
      "empresas",
      "horarios_funcionamento",
      "profissionais",
      "profissionais_servicos",
      "servicos",
    ]);
    const p = await ag.dono.query<{ publico: boolean; invoker: boolean }>(
      `SELECT has_function_privilege('public', 'app.recusar_com_profissional()', 'EXECUTE') AS publico,
              NOT prosecdef AS invoker
         FROM pg_proc WHERE oid = 'app.recusar_com_profissional()'::regprocedure`,
    );
    expect(p.rows[0]).toEqual({ publico: false, invoker: true });
  });
});

describe("app.profissional_id não vaza no pool", () => {
  it("depois de uma transação com escopo, a mesma conexão volta sem escopo", async () => {
    const pool1 = ag.pool;
    const ce = criarComEmpresa(pool1);
    // Uma conexão por vez: o pool reaproveita a mesma, então um vazamento apareceria.
    for (let i = 0; i < 6; i += 1) {
      await ce({ empresaId: eq.empresa, profissionalId: eq.a }, async (tx) => {
        const r = await tx.query("SELECT id FROM public.agendamentos");
        expect(r.rowCount).toBe(1);
      });
      await ce(eq.empresa, async (tx) => {
        const r = await tx.query("SELECT id FROM public.agendamentos");
        expect(r.rowCount).toBe(2);
        const s = await tx.query<{ v: string }>(
          "SELECT coalesce(current_setting('app.profissional_id', true), '') AS v",
        );
        expect(s.rows[0]?.v).toBe("");
      });
    }
  });

  it("escopo com profissional que não é UUID é recusado antes de abrir a transação", async () => {
    const ce = criarComEmpresa(ag.pool);
    await expect(
      ce({ empresaId: eq.empresa, profissionalId: "nao-e-uuid" }, async () => 1),
    ).rejects.toThrow();
  });
});

describe("camada TS com escopo: A não vê nem altera B", () => {
  const alvoA = () => ({ empresaId: eq.empresa, profissionalId: eq.a });
  const opcoes = { agora: AGORA_EQUIPE };

  it("marcar para B dá profissional_inexistente; para A funciona", async () => {
    const r = await marcar(
      alvoA(),
      ag.ator,
      {
        profissionalId: eq.b,
        servicoId: eq.servico,
        inicio: sp(DIA_EQUIPE, "16:00"),
        clienteNome: "Cliente",
      },
      opcoes,
    );
    expect(r).toEqual({ ok: false, motivo: "profissional_inexistente" });
    const certo = await marcar(
      alvoA(),
      ag.ator,
      {
        profissionalId: eq.a,
        servicoId: eq.servico,
        inicio: sp(DIA_EQUIPE, "16:00"),
        clienteNome: "Cliente",
      },
      opcoes,
    );
    expect(certo.ok).toBe(true);
  });

  it("criarBloqueio para B dá profissional_inexistente; removerBloqueio de B dá false", async () => {
    const r = await criarBloqueio(alvoA(), ag.ator, {
      profissionalId: eq.b,
      quando: { tipo: "instantes", inicio: sp(DIA_EQUIPE, "16:00"), fim: sp(DIA_EQUIPE, "16:30") },
      titulo: "X",
    });
    expect(r).toEqual({ ok: false, motivo: "profissional_inexistente" });
    expect(await removerBloqueio(alvoA(), ag.ator, eq.blqB)).toBe(false);
    expect(await removerBloqueio(alvoA(), ag.ator, eq.blqA)).toBe(true);
  });

  it("remarcar e cancelar um id de B dão nao_encontrado; remarcar para B dá profissional_inexistente", async () => {
    const r = await remarcar(
      alvoA(),
      ag.ator,
      { agendamentoId: eq.agB, novoInicio: sp(DIA_EQUIPE, "16:00") },
      opcoes,
    );
    expect(r).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await cancelar(alvoA(), ag.ator, eq.agB, null, opcoes)).toBe("nao_encontrado");
    const paraB = await remarcar(
      alvoA(),
      ag.ator,
      { agendamentoId: eq.agA, novoInicio: sp(DIA_EQUIPE, "16:00"), profissionalId: eq.b },
      opcoes,
    );
    expect(paraB).toEqual({ ok: false, motivo: "profissional_inexistente" });
    // O de A continua no lugar e remarca normalmente.
    const ok = await remarcar(
      alvoA(),
      ag.ator,
      { agendamentoId: eq.agA, novoInicio: sp(DIA_EQUIPE, "16:00") },
      opcoes,
    );
    expect(ok.ok).toBe(true);
  });

  it("as leituras só trazem A", async () => {
    expect((await listarProfissionais(alvoA())).map((p) => p.id)).toEqual([eq.a]);
    expect(await lerProfissional(alvoA(), eq.b)).toBeNull();
    expect((await lerProfissional(alvoA(), eq.a))?.id).toBe(eq.a);
    expect(await lerAgendamento(alvoA(), eq.agB)).toBeNull();
    expect(await detalheAgendamento(alvoA(), eq.agB)).toBeNull();
    const dia = await agendaDoDia(alvoA(), { dia: DIA_EQUIPE });
    expect(dia.agendamentos.map((x) => x.id)).toEqual([eq.agA]);
    expect(dia.bloqueios.map((x) => x.id)).toEqual([eq.blqA]);
    // Pedir o profissional B no filtro não traz nada dele.
    const filtrado = await agendaDoDia(alvoA(), { dia: DIA_EQUIPE, profissionalId: eq.b });
    expect(filtrado.agendamentos).toEqual([]);
    expect(filtrado.bloqueios).toEqual([]);
    expect(
      await horariosLivres(alvoA(), {
        profissionalId: eq.b,
        servicoId: eq.servico,
        dia: DIA_EQUIPE,
        agora: AGORA_EQUIPE,
      }),
    ).toEqual([]);
    expect(
      (
        await horariosLivres(alvoA(), {
          profissionalId: eq.a,
          servicoId: eq.servico,
          dia: DIA_EQUIPE,
          agora: AGORA_EQUIPE,
        })
      ).length,
    ).toBeGreaterThan(0);
  });

  it("o dono (EmpresaId puro, sem escopo) vê e altera tudo, como antes", async () => {
    expect((await listarProfissionais(eq.empresa)).map((p) => p.id).sort()).toEqual(
      [eq.a, eq.b].sort(),
    );
    const dia = await agendaDoDia(eq.empresa, { dia: DIA_EQUIPE });
    expect(dia.agendamentos).toHaveLength(2);
    expect(dia.bloqueios).toHaveLength(2);
    expect(await cancelar(eq.empresa, ag.ator, eq.agB, null, opcoes)).toBe("ok");
  });

  it("'remarcado de' de A para B não vaza: o detalhe só mostra o vínculo se a linha antiga é visível", async () => {
    // O dono remarca o horário de A para B: a linha antiga (de A) fica 'remarcado' e a nova é de B.
    const r = await remarcar(
      eq.empresa,
      ag.ator,
      { agendamentoId: eq.agA, novoInicio: sp(DIA_EQUIPE, "16:00"), profissionalId: eq.b },
      opcoes,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    const alvoB = { empresaId: eq.empresa, profissionalId: eq.b };
    const comoB = await detalheAgendamento(alvoB, r.id);
    expect(comoB?.agendamento.id).toBe(r.id);
    expect(comoB?.remarcadoDeId).toBeNull();
    // Para A, o horário novo (de B) nem aparece; o antigo mostra "remarcado para" nulo.
    expect(await detalheAgendamento(alvoA(), r.id)).toBeNull();
    const antigoParaA = await detalheAgendamento(alvoA(), eq.agA);
    expect(antigoParaA?.remarcadoParaId).toBeNull();
    // O dono vê os dois lados.
    const dono = await detalheAgendamento(eq.empresa, r.id);
    expect(dono?.remarcadoDeId).toBe(eq.agA);
  });

  it("escopo com profissional de outra empresa não enxerga nada (nem a própria)", async () => {
    const outra = await semearEquipe(ag, undefined, { a: "Clara", b: "Davi" });
    const alvo = { empresaId: eq.empresa, profissionalId: outra.a };
    expect(await listarProfissionais(alvo)).toEqual([]);
    expect((await agendaDoDia(alvo, { dia: DIA_EQUIPE })).agendamentos).toEqual([]);
  });

  it("agendamentos novos feitos como A ficam com o ator e só A os vê", async () => {
    const certo = await marcar(
      alvoA(),
      ag.ator,
      {
        profissionalId: eq.a,
        servicoId: eq.servico,
        inicio: sp(DIA_EQUIPE, "16:00"),
        clienteNome: "Nova",
      },
      opcoes,
    );
    expect(certo.ok).toBe(true);
    const alvoB = { empresaId: eq.empresa, profissionalId: eq.b };
    const dia = await agendaDoDia(alvoB, { dia: DIA_EQUIPE });
    expect(dia.agendamentos.map((x) => x.clienteNome)).toEqual(["Cliente do Beto"]);
  });

  it("outro cenário com profissional sem agendamento algum não quebra as listagens", async () => {
    const solo = await semearEmpresa(ag, { nome: "Solo" });
    const sv = await semearServico(ag, solo, {});
    const p = await semearProfissional(ag, solo, { nome: "Zé", servicos: [sv] });
    await inserirAgendamento(ag, {
      empresa: solo,
      profissional: p,
      servico: sv,
      inicio: sp(DIA_EQUIPE, "10:00"),
      fim: sp(DIA_EQUIPE, "10:30"),
    });
    const alvo = { empresaId: solo, profissionalId: p };
    expect((await agendaDoDia(alvo, { dia: DIA_EQUIPE })).agendamentos).toHaveLength(1);
  });
});
