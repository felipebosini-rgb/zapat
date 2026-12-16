import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelar,
  criarBloqueio,
  desativarProfissional,
  lerAgendamento,
  marcar,
  remarcar,
} from "../src/db/agenda.ts";
import type { Semana } from "../src/db/configuracao.ts";
import { lerHorarios, substituirHorarios } from "../src/db/configuracao.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  type Cenario,
  cenarioBasico,
  contarAgendamentos,
  diaDeHoje,
  erroDe,
  esperarBloqueioPor,
  fecharAmbiente,
  paresSobrepostos,
  pidDe,
  SQL_INSERIR_AGENDAMENTO,
  semearProfissional,
  sp,
  valoresAgendamento,
} from "./ajudantes/agenda.ts";

// A camada src/db usa o pool padrão (lido de DB_POOL_MAX na primeira consulta): 20 marcações
// simultâneas precisam de 20 conexões de verdade.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
let c: Cenario;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioBasico(a);
});

const D = "2027-01-05";
const AGORA = new Date("2027-01-04T15:00:00Z");
const opcoes = { agora: AGORA };

const marcarEm = (dia: string, hora: string, profissional = c.profissional) =>
  marcar(
    c.empresa,
    a.ator,
    {
      profissionalId: profissional,
      servicoId: c.servico,
      inicio: sp(dia, hora),
      clienteNome: "Maria",
    },
    opcoes,
  );

async function marcarId(dia: string, hora: string, profissional = c.profissional): Promise<string> {
  const r = await marcarEm(dia, hora, profissional);
  if (!r.ok) {
    throw new Error(`marcar falhou: ${r.motivo}`);
  }
  return r.id;
}

/** Soma dias a um "AAAA-MM-DD" (aritmética de calendário, sem fuso). */
function maisDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Abre uma transação zapat_app que SEGURA as travas (a segunda operação vai esperar). */
async function segurar(
  fn: (cx: pg.Client) => Promise<unknown>,
): Promise<{ cx: pg.Client; pid: number }> {
  const cx = await abrirTransacaoApp(c.empresa, a.ator);
  await fn(cx);
  return { cx, pid: await pidDe(cx) };
}

async function liberar(cx: pg.Client, fim: "COMMIT" | "ROLLBACK" = "COMMIT"): Promise<void> {
  await cx.query(fim);
  await cx.end();
}

describe("R1: concorrência determinística (duas conexões zapat_app)", () => {
  it("a segunda marcação espera a primeira (pg_blocking_pids) e, depois do COMMIT, leva 23P01", async () => {
    const c1 = await abrirTransacaoApp(c.empresa, a.ator);
    const c2 = await abrirTransacaoApp(c.empresa, a.ator);
    try {
      const pid1 = await pidDe(c1);
      const pid2 = await pidDe(c2);
      const base = { empresa: c.empresa, profissional: c.profissional, servico: c.servico };
      await c1.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({ ...base, inicio: sp(D, "10:00"), fim: sp(D, "10:30") }),
      );
      // A segunda começa agora e tem de ficar esperando a primeira.
      const segunda = erroDe(
        c2.query(
          SQL_INSERIR_AGENDAMENTO,
          valoresAgendamento({ ...base, inicio: sp(D, "10:15"), fim: sp(D, "10:45") }),
        ),
      );
      const bloqueada = await esperarBloqueioPor(a.dono, pid1);
      expect(bloqueada).toBe(pid2);
      const { rows } = await a.dono.query<{ n: number }>(
        "SELECT cardinality(pg_blocking_pids($1)) AS n",
        [pid2],
      );
      expect(rows[0]?.n).toBeGreaterThan(0);

      await c1.query("COMMIT");
      const e = await segunda;
      expect(e.code).toBe("23P01");
      expect(e.constraint).toBe("agendamentos_sem_sobreposicao");
    } finally {
      await c1.end();
      await c2.query("ROLLBACK");
      await c2.end();
    }
    expect(await contarAgendamentos(a, c.empresa)).toBe(1);
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });

  it("se a primeira desfaz (ROLLBACK), a segunda passa", async () => {
    const c1 = await abrirTransacaoApp(c.empresa, a.ator);
    const c2 = await abrirTransacaoApp(c.empresa, a.ator);
    try {
      const pid1 = await pidDe(c1);
      const base = { empresa: c.empresa, profissional: c.profissional, servico: c.servico };
      await c1.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({ ...base, inicio: sp(D, "10:00"), fim: sp(D, "10:30") }),
      );
      const segunda = c2.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({ ...base, inicio: sp(D, "10:15"), fim: sp(D, "10:45") }),
      );
      await esperarBloqueioPor(a.dono, pid1);
      await c1.query("ROLLBACK");
      await segunda;
      await c2.query("COMMIT");
    } finally {
      await c1.end();
      await c2.end();
    }
    expect(await contarAgendamentos(a, c.empresa)).toBe(1);
  });

  it("rajada: 20 marcar() simultâneos no mesmo horário (e em horários que se sobrepõem), 10 rodadas: exatamente 1 sucesso por rodada", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const dia = maisDias(D, rodada);
      const resultados = await Promise.all(
        Array.from({ length: 20 }, (_, i) => marcarEm(dia, i % 2 === 0 ? "10:00" : "10:15")),
      );
      const ok = resultados.filter((r) => r.ok);
      const recusados = resultados.filter((r) => !r.ok);
      expect(ok, `rodada ${rodada}`).toHaveLength(1);
      expect(recusados, `rodada ${rodada}`).toHaveLength(19);
      for (const r of recusados) {
        expect(r).toEqual({ ok: false, motivo: "ocupado" });
      }
      expect(await paresSobrepostos(a, c.empresa), `rodada ${rodada}`).toBe(0);
    }
    expect(await contarAgendamentos(a, c.empresa, "status = 'confirmado'")).toBe(10);
  });

  it("rajada em vários profissionais: nunca dois ativos sobrepostos do mesmo profissional", async () => {
    const ana = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    const horas = ["09:00", "09:15", "09:30", "09:45", "10:00"];
    const tentativas = Array.from({ length: 60 }, (_, i) =>
      marcarEm(D, horas[i % horas.length] ?? "09:00", i % 2 === 0 ? c.profissional : ana),
    );
    const resultados = await Promise.all(tentativas);
    // Cada profissional comporta no máximo 2 marcações de 30 min na janela 09:00-10:30 (09:00 e 09:30, por exemplo).
    expect(resultados.filter((r) => r.ok).length).toBeGreaterThanOrEqual(2);
    expect(resultados.filter((r) => r.ok).length).toBeLessThanOrEqual(6);
    for (const r of resultados) {
      expect(r.ok || r.motivo === "ocupado").toBe(true);
    }
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });
});

describe("C4: remarcar contra remarcar, e cancelar contra remarcar", () => {
  it("remarcar x remarcar (10 rodadas): um vence, o outro recebe ja_alterado", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const dia = maisDias(D, rodada);
      const id = await marcarId(dia, "10:00");
      const [r1, r2] = await Promise.all([
        remarcar(c.empresa, a.ator, { agendamentoId: id, novoInicio: sp(dia, "14:00") }, opcoes),
        remarcar(c.empresa, a.ator, { agendamentoId: id, novoInicio: sp(dia, "16:00") }, opcoes),
      ]);
      const resultados = [r1, r2];
      expect(
        resultados.filter((r) => r.ok),
        `rodada ${rodada}`,
      ).toHaveLength(1);
      expect(
        resultados.filter((r) => !r.ok),
        `rodada ${rodada}`,
      ).toEqual([{ ok: false, motivo: "ja_alterado" }]);
      expect((await lerAgendamento(c.empresa, id))?.status).toBe("remarcado");
      expect(await paresSobrepostos(a, c.empresa)).toBe(0);
    }
    // 10 rodadas x (antigo remarcado + novo confirmado).
    expect(await contarAgendamentos(a, c.empresa)).toBe(20);
    expect(await contarAgendamentos(a, c.empresa, "status = 'confirmado'")).toBe(10);
  });

  it("cancelar x remarcar (10 rodadas): exatamente um dos dois vence", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const dia = maisDias(D, rodada);
      const id = await marcarId(dia, "10:00");
      const [canc, remar] = await Promise.all([
        cancelar(c.empresa, a.ator, id, "desistiu", opcoes),
        remarcar(c.empresa, a.ator, { agendamentoId: id, novoInicio: sp(dia, "14:00") }, opcoes),
      ]);
      const cancelou = canc === "ok";
      const remarcou = remar.ok;
      expect(cancelou !== remarcou, `rodada ${rodada}: ${canc} / ${JSON.stringify(remar)}`).toBe(
        true,
      );
      if (cancelou) {
        expect(remar).toEqual({ ok: false, motivo: "ja_alterado" });
        expect((await lerAgendamento(c.empresa, id))?.status).toBe("cancelado");
      } else {
        expect(canc).toBe("ja_alterado");
        expect((await lerAgendamento(c.empresa, id))?.status).toBe("remarcado");
      }
      expect(await paresSobrepostos(a, c.empresa)).toBe(0);
    }
  });

  it("determinístico: com a linha segurada por outra transação, cancelar e remarcar esperam e depois dão ja_alterado", async () => {
    const id = await marcarId(D, "10:00");
    const { cx, pid } = await segurar((x) =>
      x.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [id]),
    );
    const cancelando = cancelar(c.empresa, a.ator, id, null, opcoes);
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await cancelando).toBe("ja_alterado");

    const id2 = await marcarId(D, "14:00");
    const segundo = await segurar((x) =>
      x.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [id2]),
    );
    const remarcando = remarcar(
      c.empresa,
      a.ator,
      { agendamentoId: id2, novoInicio: sp(D, "16:00") },
      opcoes,
    );
    await esperarBloqueioPor(a.dono, segundo.pid);
    await liberar(segundo.cx);
    expect(await remarcando).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await contarAgendamentos(a, c.empresa, "status = 'confirmado'")).toBe(0);
  });
});

describe("C5: marcar contra compromisso pessoal", () => {
  it("compromisso criado primeiro: a marcação espera a trava do profissional e é recusada (sobre_bloqueio)", async () => {
    const { cx, pid } = await segurar((x) =>
      x.query(
        `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz), 'Dentista')`,
        [c.empresa, c.profissional, sp(D, "10:00"), sp(D, "11:00")],
      ),
    );
    const marcando = marcarEm(D, "10:30");
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await marcando).toEqual({ ok: false, motivo: "sobre_bloqueio" });
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("marcação feita primeiro: o compromisso espera e é recusado (sobre_agendamento)", async () => {
    const { cx, pid } = await segurar((x) =>
      x.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({
          empresa: c.empresa,
          profissional: c.profissional,
          servico: c.servico,
          inicio: sp(D, "10:00"),
          fim: sp(D, "10:30"),
        }),
      ),
    );
    const bloqueando = criarBloqueio(c.empresa, a.ator, {
      profissionalId: c.profissional,
      quando: { tipo: "instantes", inicio: sp(D, "10:15"), fim: sp(D, "11:00") },
      titulo: "Dentista",
    });
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await bloqueando).toEqual({ ok: false, motivo: "sobre_agendamento" });
  });

  it("rajada: 10 rodadas de marcar x criarBloqueio no mesmo horário; nunca os dois vencem", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const dia = maisDias(D, rodada);
      const [m, b] = await Promise.all([
        marcarEm(dia, "10:00"),
        criarBloqueio(c.empresa, a.ator, {
          profissionalId: c.profissional,
          quando: { tipo: "instantes", inicio: sp(dia, "10:00"), fim: sp(dia, "11:00") },
          titulo: "Compromisso",
        }),
      ]);
      expect(m.ok !== b.ok, `rodada ${rodada}`).toBe(true);
    }
    // Invariante: nenhum agendamento ativo dentro de um compromisso.
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.agendamentos g JOIN public.bloqueios b
           ON b.profissional_id = g.profissional_id AND b.periodo && g.periodo
          WHERE g.status = 'confirmado'`,
      ),
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe("C6: remarcações cruzadas não dão deadlock", () => {
  it("x (de A para B) e y (de B para A) ao mesmo tempo, 15 rodadas: as duas passam", async () => {
    const ana = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    for (let rodada = 0; rodada < 15; rodada++) {
      const dia = maisDias(D, rodada);
      const x = await marcarId(dia, "10:00", c.profissional);
      const y = await marcarId(dia, "10:00", ana);
      const [rx, ry] = await Promise.all([
        remarcar(
          c.empresa,
          a.ator,
          { agendamentoId: x, novoInicio: sp(dia, "15:00"), profissionalId: ana },
          opcoes,
        ),
        remarcar(
          c.empresa,
          a.ator,
          { agendamentoId: y, novoInicio: sp(dia, "16:00"), profissionalId: c.profissional },
          opcoes,
        ),
      ]);
      expect(rx.ok, `rodada ${rodada}`).toBe(true);
      expect(ry.ok, `rodada ${rodada}`).toBe(true);
      expect(await paresSobrepostos(a, c.empresa)).toBe(0);
    }
  });

  it("muitos remarcar e marcar cruzados ao mesmo tempo terminam sem erro inesperado", async () => {
    const ana = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    const ids = [
      await marcarId(D, "09:00", c.profissional),
      await marcarId(D, "09:30", c.profissional),
      await marcarId(D, "09:00", ana),
      await marcarId(D, "09:30", ana),
    ];
    const horas = ["13:00", "13:30", "14:00", "14:30", "15:00", "15:30"];
    const trabalho: Array<Promise<unknown>> = [];
    ids.forEach((id, i) => {
      trabalho.push(
        remarcar(
          c.empresa,
          a.ator,
          {
            agendamentoId: id,
            novoInicio: sp(D, horas[i % 6] ?? "13:00"),
            profissionalId: i % 2 === 0 ? ana : c.profissional,
          },
          opcoes,
        ),
        remarcar(
          c.empresa,
          a.ator,
          { agendamentoId: id, novoInicio: sp(D, horas[(i + 2) % 6] ?? "13:00") },
          opcoes,
        ),
        marcarEm(D, horas[(i + 1) % 6] ?? "13:00", i % 2 === 0 ? c.profissional : ana),
      );
    });
    const r = await Promise.allSettled(trabalho);
    expect(r.filter((x) => x.status === "rejected")).toEqual([]);
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });
});

describe("C7: dois 'substituir horários' simultâneos nunca misturam a semana", () => {
  const semanaA: Semana = {
    1: [{ inicio: "08:00", fim: "12:00" }],
    2: [{ inicio: "08:00", fim: "12:00" }],
    3: [{ inicio: "08:00", fim: "12:00" }],
  };
  const semanaB: Semana = {
    4: [{ inicio: "14:00", fim: "18:00" }],
    5: [{ inicio: "14:00", fim: "18:00" }],
    6: [
      { inicio: "09:00", fim: "10:00" },
      { inicio: "11:00", fim: "12:00" },
    ],
  };

  it("20 rodadas: o resultado é inteiro uma das duas semanas (nunca dias de uma e de outra)", async () => {
    for (let rodada = 0; rodada < 20; rodada++) {
      const quemA = parseContaId(a.ator);
      const [ra, rb] = await Promise.all(
        rodada % 2 === 0
          ? [
              substituirHorarios(c.empresa, quemA, semanaA),
              substituirHorarios(c.empresa, quemA, semanaB),
            ]
          : [
              substituirHorarios(c.empresa, quemA, semanaB),
              substituirHorarios(c.empresa, quemA, semanaA),
            ],
      );
      expect(ra || rb).toBe(true);
      const dias = Object.keys(await lerHorarios(c.empresa)).sort();
      const so = (s: Semana) => Object.keys(s).sort();
      expect([so(semanaA), so(semanaB)], `rodada ${rodada}: ${dias}`).toContainEqual(dias);
      const atual = await lerHorarios(c.empresa);
      expect([semanaA, semanaB], `rodada ${rodada}`).toContainEqual(atual);
    }
  });

  it("determinístico: o segundo salvamento espera o primeiro e o resultado é o do último", async () => {
    const cx = await abrirTransacaoApp(c.empresa, a.ator);
    const pid = await pidDe(cx);
    await cx.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR UPDATE", [c.empresa]);
    const salvando = substituirHorarios(c.empresa, a.ator, semanaB);
    await esperarBloqueioPor(a.dono, pid);
    await cx.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [c.empresa]);
    await cx.query(
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 1, '08:00', '12:00')",
      [c.empresa],
    );
    await cx.query("COMMIT");
    await cx.end();
    expect(await salvando).toBe(true);
    expect(await lerHorarios(c.empresa)).toEqual(semanaB);
  });
});

describe("C8: horário removido contra marcar", () => {
  it("remoção primeiro: a marcação espera a empresa e vê a semana nova (fora_do_funcionamento)", async () => {
    const { cx, pid } = await segurar(async (x) => {
      await x.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR UPDATE", [c.empresa]);
      await x.query(
        "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1 AND dia_semana = 2",
        [c.empresa],
      );
    });
    const marcando = marcarEm(D, "10:00");
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await marcando).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("marcação primeiro: o salvamento espera, e depois a semana nova vale só dali em diante", async () => {
    const { cx, pid } = await segurar((x) =>
      x.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({
          empresa: c.empresa,
          profissional: c.profissional,
          servico: c.servico,
          inicio: sp(D, "10:00"),
          fim: sp(D, "10:30"),
        }),
      ),
    );
    const salvando = substituirHorarios(c.empresa, a.ator, {
      1: [{ inicio: "09:00", fim: "12:00" }],
    });
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await salvando).toBe(true);
    // O que já estava marcado fica; um novo horário na terça agora é recusado.
    expect(await contarAgendamentos(a, c.empresa)).toBe(1);
    expect(await marcarEm(D, "11:00")).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
  });

  it("rajada: 10 rodadas de marcar x remover o horário do dia; nunca marcação fora do funcionamento novo", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const dia = maisDias(D, 7 * rodada); // sempre uma terça
      await substituirHorarios(c.empresa, a.ator, { 2: [{ inicio: "09:00", fim: "12:00" }] });
      const [m] = await Promise.all([
        marcarEm(dia, "10:00"),
        substituirHorarios(c.empresa, a.ator, { 3: [{ inicio: "09:00", fim: "12:00" }] }),
      ]);
      // Ou marcou antes da troca, ou foi recusado: nunca erro.
      expect(m.ok || m.motivo === "fora_do_funcionamento", `rodada ${rodada}`).toBe(true);
    }
  });
});

describe("C9: desativar profissional contra marcar", () => {
  it("marcação primeiro: desativar espera e é recusado (com_agendamento_futuro)", async () => {
    const dia = diaDeHoje(3);
    const { cx, pid } = await segurar((x) =>
      x.query(
        SQL_INSERIR_AGENDAMENTO,
        valoresAgendamento({
          empresa: c.empresa,
          profissional: c.profissional,
          servico: c.servico,
          inicio: sp(dia, "10:00"),
          fim: sp(dia, "10:30"),
        }),
      ),
    );
    const desativando = desativarProfissional(c.empresa, a.ator, c.profissional);
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await desativando).toBe("com_agendamento_futuro");
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ ativo: boolean }>("SELECT ativo FROM public.profissionais"),
    );
    expect(rows[0]?.ativo).toBe(true);
  });

  it("desativação primeiro: a marcação espera e é recusada (profissional_inativo)", async () => {
    const { cx, pid } = await segurar((x) =>
      x.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [c.profissional]),
    );
    const marcando = marcarEm(D, "10:00");
    await esperarBloqueioPor(a.dono, pid);
    await liberar(cx);
    expect(await marcando).toEqual({ ok: false, motivo: "profissional_inativo" });
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("rajada: 10 rodadas de marcar x desativar; nunca profissional inativo com agendamento futuro", async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      const prof = await semearProfissional(a, c.empresa, {
        nome: `Prof ${rodada}`,
        servicos: [c.servico],
      });
      const dia = diaDeHoje(2 + rodada);
      const [m, d] = await Promise.all([
        marcar(
          c.empresa,
          a.ator,
          {
            profissionalId: prof,
            servicoId: c.servico,
            inicio: sp(dia, "10:00"),
            clienteNome: "Maria",
          },
          // Relógio real: o horário é depois de hoje, dentro do funcionamento de qualquer dia.
        ),
        desativarProfissional(c.empresa, a.ator, prof),
      ]);
      expect(
        (m.ok && d === "com_agendamento_futuro") ||
          (!m.ok && m.motivo === "profissional_inativo" && d === "ok"),
        `rodada ${rodada}: ${JSON.stringify(m)} / ${d}`,
      ).toBe(true);
    }
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.profissionais p
          WHERE NOT p.ativo AND EXISTS (SELECT 1 FROM public.agendamentos g
                 WHERE g.profissional_id = p.id AND g.status = 'confirmado')`,
      ),
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe("R3/R9: concorrência determinística só pelo trigger (SQL direto, sem a pré-conferência do TS)", () => {
  const base = () => ({ empresa: c.empresa, profissional: c.profissional, servico: c.servico });

  /** Abre c2, dispara o INSERT sobreposto e prova (pg_blocking_pids) que ele esperou c1. */
  async function inserirEsperando(pid1: number, inicio: Date, fim: Date) {
    const c2 = await abrirTransacaoApp(c.empresa, a.ator);
    const pid2 = await pidDe(c2);
    const resultado = erroDe(
      c2.query(SQL_INSERIR_AGENDAMENTO, valoresAgendamento({ ...base(), inicio, fim })),
    );
    expect(await esperarBloqueioPor(a.dono, pid1)).toBe(pid2);
    return { c2, resultado };
  }

  it("compromisso criado e ainda sem COMMIT: o INSERT espera e depois leva 23P01 sobre_bloqueio", async () => {
    const c1 = await abrirTransacaoApp(c.empresa, a.ator);
    let c2: pg.Client | undefined;
    try {
      const pid1 = await pidDe(c1);
      await c1.query(
        `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'Dentista')`,
        [c.empresa, c.profissional, sp(D, "10:00"), sp(D, "11:00")],
      );
      const e = await inserirEsperando(pid1, sp(D, "10:15"), sp(D, "10:45"));
      c2 = e.c2;
      await c1.query("COMMIT");
      const erro = await e.resultado;
      expect(erro.code).toBe("23P01");
      expect(erro.message).toBe("sobre_bloqueio");
    } finally {
      await c1.end();
      await c2?.query("ROLLBACK");
      await c2?.end();
    }
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("horário do dia removido e ainda sem COMMIT: o INSERT espera e depois leva 23514 fora_do_funcionamento", async () => {
    const c1 = await abrirTransacaoApp(c.empresa, a.ator);
    let c2: pg.Client | undefined;
    try {
      const pid1 = await pidDe(c1);
      await c1.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR UPDATE", [c.empresa]);
      await c1.query(
        "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1 AND dia_semana = 2",
        [c.empresa],
      );
      const e = await inserirEsperando(pid1, sp(D, "10:00"), sp(D, "10:30"));
      c2 = e.c2;
      await c1.query("COMMIT");
      const erro = await e.resultado;
      expect(erro.code).toBe("23514");
      expect(erro.message).toBe("fora_do_funcionamento");
    } finally {
      await c1.end();
      await c2?.query("ROLLBACK");
      await c2?.end();
    }
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("profissional desativado e ainda sem COMMIT: o INSERT espera e depois leva 23514 profissional_inativo", async () => {
    const c1 = await abrirTransacaoApp(c.empresa, a.ator);
    let c2: pg.Client | undefined;
    try {
      const pid1 = await pidDe(c1);
      await c1.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [
        c.profissional,
      ]);
      const e = await inserirEsperando(pid1, sp(D, "10:00"), sp(D, "10:30"));
      c2 = e.c2;
      await c1.query("COMMIT");
      const erro = await e.resultado;
      expect(erro.code).toBe("23514");
      expect(erro.message).toBe("profissional_inativo");
    } finally {
      await c1.end();
      await c2?.query("ROLLBACK");
      await c2?.end();
    }
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });
});
