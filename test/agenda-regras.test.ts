import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  criarBloqueio,
  criarProfissional,
  definirServicosDoProfissional,
  desativarProfissional,
  editarProfissional,
  lerProfissional,
  listarProfissionais,
  marcar,
  reativarProfissional,
} from "../src/db/agenda.ts";
import {
  lerAntecedencia,
  lerEmpresa,
  salvarAntecedencia,
  salvarEmpresa,
} from "../src/db/configuracao.ts";
import { horariosLivres } from "../src/db/disponibilidade.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  cenarioBasico,
  contarAgendamentos,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  paresSobrepostos,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";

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

// Terça-feira, 05/01/2027. "Agora" é segunda à noite (12:00 em São Paulo): antecedência de 60 min.
const D = "2027-01-05";
const AGORA = new Date("2027-01-04T15:00:00Z");

/** Rótulos "HH:MM" de início a cada `passo` minutos em [ini, fim), com duração `dur` cabendo no intervalo. */
function grade(ini: string, fim: string, dur: number, passo = 15): string[] {
  const m = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
  const rot = (x: number) =>
    `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  const r: string[] = [];
  for (let t = m(ini); t + dur <= m(fim); t += passo) {
    r.push(rot(t));
  }
  return r;
}

const livres = (extra: Partial<Parameters<typeof horariosLivres>[1]> = {}, empresa = c.empresa) =>
  horariosLivres(empresa, {
    profissionalId: c.profissional,
    servicoId: c.servico,
    dia: D,
    agora: AGORA,
    ...extra,
  });
const rotulos = async (extra: Partial<Parameters<typeof horariosLivres>[1]> = {}) =>
  (await livres(extra)).map((h) => h.rotulo);

const marcarEm = (
  inicio: Date,
  extra: { servico?: string; profissional?: string; agora?: Date } = {},
  empresa = c.empresa,
) =>
  marcar(
    empresa,
    a.ator,
    {
      profissionalId: extra.profissional ?? c.profissional,
      servicoId: extra.servico ?? c.servico,
      inicio,
      clienteNome: "Maria",
    },
    { agora: extra.agora ?? AGORA },
  );

const TODOS_DIAS_9_12_13_18 = grade("09:00", "12:00", 30).concat(grade("13:00", "18:00", 30));

describe("R3: funcionamento, pausa e dia fechado", () => {
  it("horários livres: abre às 09:00, fecha às 18:00, não atravessa a pausa (grade de 15 min)", async () => {
    const r = await livres();
    expect(r.map((h) => h.rotulo)).toEqual(TODOS_DIAS_9_12_13_18);
    expect(r[0]?.inicio.toISOString()).toBe("2027-01-05T12:00:00.000Z"); // 09:00 em UTC-3
    expect(r.at(-1)?.rotulo).toBe("17:30"); // 17:30 + 30 min = 18:00 exato
    expect(r.map((h) => h.rotulo)).not.toContain("11:45"); // terminaria 12:15, dentro da pausa
    expect(r.map((h) => h.rotulo)).not.toContain("12:00");
    expect(r.map((h) => h.rotulo)).not.toContain("12:30");
  });

  it("a duração do serviço decide o último horário de cada intervalo", async () => {
    const longo = await semearServico(a, c.empresa, { nome: "Escova", duracaoMin: 45 });
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
          [c.empresa, c.profissional, longo],
        ),
      { atorId: a.ator },
    );
    expect(await rotulos({ servicoId: longo })).toEqual(
      grade("09:00", "12:00", 45).concat(grade("13:00", "18:00", 45)),
    );
    // Serviço de 720 min (limite) nunca cabe num intervalo de 3 ou 5 horas.
    expect(await rotulos({ duracaoMin: 720 })).toEqual([]);
  });

  it("marcar: início exato, fim exato, e fora ou atravessando a pausa são recusados", async () => {
    expect((await marcarEm(sp(D, "09:00"))).ok).toBe(true);
    expect((await marcarEm(sp(D, "17:30"))).ok).toBe(true);
    expect(await marcarEm(sp(D, "08:59"))).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
    expect(await marcarEm(sp(D, "17:31"))).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
    expect(await marcarEm(sp(D, "11:45"))).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
    expect(await marcarEm(sp(D, "12:00"))).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
    // Fora da grade, mas dentro do funcionamento: marcar não exige a grade.
    expect((await marcarEm(sp(D, "10:07"))).ok).toBe(true);
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });

  it("dia fechado: sem horários e marcar recusado", async () => {
    const empresa = await semearEmpresa(a, {
      nome: "Segunda",
      semana: { 1: [["09:00", "12:00"]] },
    });
    const servico = await semearServico(a, empresa);
    const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
    const consulta = { profissionalId: profissional, servicoId: servico, agora: AGORA };
    expect(await horariosLivres(empresa, { ...consulta, dia: D })).toEqual([]); // terça: fechada
    expect((await horariosLivres(empresa, { ...consulta, dia: "2027-01-11" })).length).toBe(11);
    expect(
      await marcar(
        empresa,
        a.ator,
        {
          profissionalId: profissional,
          servicoId: servico,
          inicio: sp(D, "10:00"),
          clienteNome: "X",
        },
        { agora: AGORA },
      ),
    ).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
  });

  it("o funcionamento mudou: a lista e o marcar acompanham (o banco lê a semana atual)", async () => {
    const { substituirHorarios } = await import("../src/db/configuracao.ts");
    await substituirHorarios(c.empresa, a.ator, { 2: [{ inicio: "10:00", fim: "11:00" }] });
    expect(await rotulos()).toEqual(["10:00", "10:15", "10:30"]);
    expect(await marcarEm(sp(D, "09:00"))).toEqual({ ok: false, motivo: "fora_do_funcionamento" });
  });
});

describe("R3: antecedência, passado e horizonte", () => {
  it("antecedência exata: 60 min depois de agora é livre, 59 não", async () => {
    // Agora = 09:00 em São Paulo no próprio dia.
    const agora = sp(D, "09:00");
    const r = await rotulos({ agora });
    expect(r[0]).toBe("10:00");
    expect(r).not.toContain("09:45");
    expect((await marcarEm(sp(D, "10:00"), { agora })).ok).toBe(true);
    expect(await marcarEm(sp(D, "09:59"), { agora })).toEqual({
      ok: false,
      motivo: "antecedencia",
    });
    expect(await marcarEm(sp(D, "09:30"), { agora })).toEqual({
      ok: false,
      motivo: "antecedencia",
    });
  });

  it("passado: horários anteriores a agora não existem e marcar dá no_passado", async () => {
    const agora = sp(D, "14:00");
    expect(await marcarEm(sp(D, "09:00"), { agora })).toEqual({ ok: false, motivo: "no_passado" });
    expect(await marcarEm(sp(D, "13:59"), { agora })).toEqual({ ok: false, motivo: "no_passado" });
    const r = await rotulos({ agora });
    expect(r[0]).toBe("15:00");
  });

  it("antecedência 0 aceita marcar exatamente agora", async () => {
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.empresas SET antecedencia_min = 0"),
      {
        atorId: a.ator,
      },
    );
    const agora = sp(D, "10:00");
    expect((await rotulos({ agora }))[0]).toBe("10:00");
    expect((await marcarEm(sp(D, "10:00"), { agora })).ok).toBe(true);
  });

  it("antecedência grande (7 dias) tira os dias seguintes", async () => {
    expect(await salvarAntecedencia(c.empresa, a.ator, 10080)).toBe("ok");
    expect(await rotulos()).toEqual([]); // D está a 21 h de agora
    expect(await marcarEm(sp(D, "10:00"))).toEqual({ ok: false, motivo: "antecedencia" });
    expect((await marcarEm(sp("2027-01-11", "16:00"))).ok).toBe(true); // mais de 7 dias depois
  });

  it("horizonte de 180 dias: o último dia vale, o seguinte não (dias locais)", async () => {
    // Agora = 2027-01-04 12:00 em São Paulo. Hoje + 180 dias = 2027-07-03.
    expect((await marcarEm(sp("2027-07-03", "10:00"))).ok).toBe(true);
    expect(await marcarEm(sp("2027-07-04", "10:00"))).toEqual({
      ok: false,
      motivo: "alem_do_horizonte",
    });
    expect((await rotulos({ dia: "2027-07-03" })).length).toBeGreaterThan(0);
    expect(await rotulos({ dia: "2027-07-04" })).toEqual([]);
    expect(await rotulos({ dia: "2027-01-03" })).toEqual([]); // antes de hoje
  });

  it("minuto fracionado, texto e ids inválidos viram dados_invalidos", async () => {
    expect(await marcarEm(new Date(sp(D, "10:00").getTime() + 1000))).toEqual({
      ok: false,
      motivo: "dados_invalidos",
    });
    expect(await marcarEm(new Date(Number.NaN))).toEqual({ ok: false, motivo: "dados_invalidos" });
    expect(await marcarEm(sp(D, "10:00"), { profissional: "não-é-uuid" })).toEqual({
      ok: false,
      motivo: "dados_invalidos",
    });
    const r = await marcar(
      c.empresa,
      a.ator,
      {
        profissionalId: c.profissional,
        servicoId: c.servico,
        inicio: sp(D, "10:00"),
        clienteNome: "  ",
      },
      { agora: AGORA },
    );
    expect(r).toEqual({ ok: false, motivo: "dados_invalidos" });
  });
});

describe("R3: compromisso pessoal", () => {
  it("parcial: horários que sobrepõem somem; encostar no início e no fim é permitido", async () => {
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      inicio: sp(D, "10:00"),
      fim: sp(D, "11:00"),
    });
    const r = await rotulos();
    expect(r).toContain("09:30"); // [09:30, 10:00) encosta no início
    expect(r).not.toContain("09:45");
    expect(r).not.toContain("10:00");
    expect(r).not.toContain("10:30");
    expect(r).not.toContain("10:45"); // [10:45, 11:15) invade
    expect(r).toContain("11:00"); // encosta no fim
    expect(await marcarEm(sp(D, "10:30"))).toEqual({ ok: false, motivo: "sobre_bloqueio" });
    expect(await marcarEm(sp(D, "09:45"))).toEqual({ ok: false, motivo: "sobre_bloqueio" });
    expect((await marcarEm(sp(D, "09:30"))).ok).toBe(true);
    expect((await marcarEm(sp(D, "11:00"))).ok).toBe(true);
  });

  it("total (dia inteiro, calculado no banco): nenhum horário e marcar recusado", async () => {
    expect(
      await criarBloqueio(c.empresa, a.ator, {
        profissionalId: c.profissional,
        quando: { tipo: "dia", dia: D },
        titulo: "Folga",
      }),
    ).toMatchObject({ ok: true });
    expect(await rotulos()).toEqual([]);
    expect(await marcarEm(sp(D, "10:00"))).toEqual({ ok: false, motivo: "sobre_bloqueio" });
    // O dia seguinte segue livre; o dia inteiro é de meia-noite a meia-noite no fuso da empresa.
    expect((await rotulos({ dia: "2027-01-06" })).length).toBeGreaterThan(0);
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ ini: Date; fim: Date }>(
        "SELECT lower(periodo) AS ini, upper(periodo) AS fim FROM public.bloqueios",
      ),
    );
    expect(rows[0]?.ini.toISOString()).toBe("2027-01-05T03:00:00.000Z");
    expect(rows[0]?.fim.toISOString()).toBe("2027-01-06T03:00:00.000Z");
  });

  it("de outro profissional não afeta este", async () => {
    const outra = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: outra,
      inicio: sp(D, "09:00"),
      fim: sp(D, "18:00"),
    });
    expect(await rotulos()).toEqual(TODOS_DIAS_9_12_13_18);
    expect(await rotulos({ profissionalId: outra })).toEqual([]);
  });

  it("criar compromisso sobre agendamento ativo é recusado com resultado tipado", async () => {
    await marcarEm(sp(D, "10:00"));
    expect(
      await criarBloqueio(c.empresa, a.ator, {
        profissionalId: c.profissional,
        quando: { tipo: "instantes", inicio: sp(D, "10:15"), fim: sp(D, "11:00") },
        titulo: "Dentista",
      }),
    ).toEqual({ ok: false, motivo: "sobre_agendamento" });
    expect(
      await criarBloqueio(c.empresa, a.ator, {
        profissionalId: c.profissional,
        quando: { tipo: "instantes", inicio: sp(D, "10:30"), fim: sp(D, "11:00") },
        titulo: "Dentista",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await criarBloqueio(c.empresa, a.ator, {
        profissionalId: c.profissional,
        quando: { tipo: "dia", dia: "2027-02-30" },
        titulo: "Dia que não existe",
      }),
    ).toEqual({ ok: false, motivo: "dados_invalidos" });
  });
});

describe("R3: profissional e serviço", () => {
  it("profissional inativo: sem horários e marcar recusado; reativar volta ao normal", async () => {
    expect(await desativarProfissional(c.empresa, a.ator, c.profissional)).toBe("ok");
    expect(await rotulos()).toEqual([]);
    expect(await marcarEm(sp(D, "10:00"))).toEqual({ ok: false, motivo: "profissional_inativo" });
    expect(await reativarProfissional(c.empresa, a.ator, c.profissional)).toBe(true);
    expect((await marcarEm(sp(D, "10:00"))).ok).toBe(true);
  });

  it("serviço inativo ou inexistente recusa; os agendamentos que já existem continuam", async () => {
    const id = await marcarEm(sp(D, "10:00"));
    expect(id.ok).toBe(true);
    await a.comEmpresa(c.empresa, (tx) => tx.query("UPDATE public.servicos SET ativo = false"), {
      atorId: a.ator,
    });
    expect(await rotulos()).toEqual([]);
    expect(await marcarEm(sp(D, "11:00"))).toEqual({ ok: false, motivo: "servico_inativo" });
    expect(
      await marcarEm(sp(D, "11:00"), { servico: "0190f3d1-0000-7000-8000-000000000000" }),
    ).toEqual({ ok: false, motivo: "servico_inexistente" });
    expect(await contarAgendamentos(a, c.empresa, "status = 'confirmado'")).toBe(1);
  });

  it("profissional que não faz o serviço: sem horários e marcar recusado", async () => {
    const outro = await semearServico(a, c.empresa, { nome: "Barba" });
    expect(await rotulos({ servicoId: outro })).toEqual([]);
    expect(await marcarEm(sp(D, "10:00"), { servico: outro })).toEqual({
      ok: false,
      motivo: "profissional_nao_faz_servico",
    });
    expect(await definirServicosDoProfissional(c.empresa, a.ator, c.profissional, [outro])).toBe(
      "ok",
    );
    expect((await marcarEm(sp(D, "10:00"), { servico: outro })).ok).toBe(true);
    expect(await marcarEm(sp(D, "12:00"))).toEqual({
      ok: false,
      motivo: "profissional_nao_faz_servico",
    });
  });

  it("profissional ou serviço de outra empresa não existem para esta (RLS)", async () => {
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const s2 = await semearServico(a, outra);
    const p2 = await semearProfissional(a, outra, { servicos: [s2] });
    expect(await marcarEm(sp(D, "10:00"), { profissional: p2 })).toEqual({
      ok: false,
      motivo: "profissional_inexistente",
    });
    expect(await marcarEm(sp(D, "10:00"), { servico: s2 })).toEqual({
      ok: false,
      motivo: "servico_inexistente",
    });
    expect(await rotulos({ profissionalId: p2 })).toEqual([]);
    expect(await lerProfissional(c.empresa, p2)).toBeNull();
  });

  it("marcar copia a duração e o preço do serviço; mudar o serviço depois não altera o agendamento", async () => {
    const r = await marcarEm(sp(D, "10:00"));
    if (!r.ok) {
      throw new Error("devia marcar");
    }
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.servicos SET preco_centavos = 9900, duracao_min = 60"),
      { atorId: a.ator },
    );
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ preco_centavos: number; minutos: number; origem: string; status: string }>(
        `SELECT preco_centavos, (extract(epoch FROM upper(periodo) - lower(periodo)) / 60)::int AS minutos,
                origem, status FROM public.agendamentos WHERE id = $1`,
        [r.id],
      ),
    );
    expect(rows[0]).toEqual({
      preco_centavos: 5000,
      minutos: 30,
      origem: "painel",
      status: "confirmado",
    });
  });
});

describe("R3: fusos horários e horário de verão (a conversão acontece só no PostgreSQL)", () => {
  async function empresaEm(fuso: string, semana: Parameters<typeof semearEmpresa>[1] = {}) {
    await limparTudo(a);
    const empresa = await semearEmpresa(a, { fuso, ...semana });
    const servico = await semearServico(a, empresa);
    const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
    return { empresa, servico, profissional };
  }

  it("São Paulo (UTC-3) e Manaus (UTC-4): o mesmo 09:00 local é outro instante", async () => {
    const sao = await empresaEm("America/Sao_Paulo");
    const manaus = await empresaEm("America/Manaus");
    const consulta = (e: typeof sao) =>
      horariosLivres(e.empresa, {
        profissionalId: e.profissional,
        servicoId: e.servico,
        dia: D,
        agora: AGORA,
      });
    const m = await consulta(manaus);
    expect(m[0]?.rotulo).toBe("09:00");
    expect(m[0]?.inicio.toISOString()).toBe("2027-01-05T13:00:00.000Z"); // 09:00 em UTC-4
    expect(m.map((h) => h.rotulo)).toEqual(TODOS_DIAS_9_12_13_18);
    // Marcar às 09:00 de Manaus (13:00Z) funciona; às 09:00 de São Paulo (12:00Z) seria 08:00 local.
    const dados = (inicio: Date) => ({
      profissionalId: manaus.profissional,
      servicoId: manaus.servico,
      inicio,
      clienteNome: "Maria",
    });
    expect(
      await marcar(manaus.empresa, a.ator, dados(new Date("2027-01-05T12:00:00Z")), {
        agora: AGORA,
      }),
    ).toEqual({
      ok: false,
      motivo: "fora_do_funcionamento",
    });
    expect(
      (
        await marcar(manaus.empresa, a.ator, dados(new Date("2027-01-05T13:00:00Z")), {
          agora: AGORA,
        })
      ).ok,
    ).toBe(true);
    // O dia local de uma agenda também segue o fuso: 22:30 em Manaus de terça já é quarta em UTC.
    const noite = await empresaEm("America/Manaus", { semana: { 2: [["20:00", "23:30"]] } });
    const r = await horariosLivres(noite.empresa, {
      profissionalId: noite.profissional,
      servicoId: noite.servico,
      dia: D,
      agora: AGORA,
    });
    expect(r.at(-1)?.rotulo).toBe("23:00");
    expect(r.at(-1)?.inicio.toISOString()).toBe("2027-01-06T03:00:00.000Z");
  });

  it("Nova York, 14/03/2027 (adianta 1 h às 02:00): a hora que não existe não vira horário", async () => {
    const e = await empresaEm("America/New_York", { semana: { 0: [["01:00", "04:00"]] } });
    const r = await horariosLivres(e.empresa, {
      profissionalId: e.profissional,
      servicoId: e.servico,
      dia: "2027-03-14",
      agora: new Date("2027-03-10T12:00:00Z"),
    });
    // O intervalo 01:00-04:00 tem só 2 h reais (06:00Z a 08:00Z): 7 horários de 30 min, e o rótulo
    // pula de 01:45 para 03:00.
    expect(r.map((h) => h.inicio.toISOString())).toEqual([
      "2027-03-14T06:00:00.000Z",
      "2027-03-14T06:15:00.000Z",
      "2027-03-14T06:30:00.000Z",
      "2027-03-14T06:45:00.000Z",
      "2027-03-14T07:00:00.000Z",
      "2027-03-14T07:15:00.000Z",
      "2027-03-14T07:30:00.000Z",
    ]);
    expect(r.map((h) => h.rotulo)).toEqual([
      "01:00",
      "01:15",
      "01:30",
      "01:45",
      "03:00",
      "03:15",
      "03:30",
    ]);
    // Marcar cruzando o salto (01:45 EST a 02:15 -> 03:15 EDT, 30 min reais) cabe; fora do intervalo não.
    const dados = (inicio: string) => ({
      profissionalId: e.profissional,
      servicoId: e.servico,
      inicio: new Date(inicio),
      clienteNome: "Maria",
    });
    const agora = { agora: new Date("2027-03-10T12:00:00Z") };
    expect((await marcar(e.empresa, a.ator, dados("2027-03-14T06:45:00Z"), agora)).ok).toBe(true);
    expect(await marcar(e.empresa, a.ator, dados("2027-03-14T07:45:00Z"), agora)).toEqual({
      ok: false,
      motivo: "fora_do_funcionamento",
    });
  });

  it("Nova York, 07/11/2027 (atrasa 1 h às 02:00): a hora que se repete aparece duas vezes", async () => {
    const e = await empresaEm("America/New_York", { semana: { 0: [["00:00", "03:00"]] } });
    const r = await horariosLivres(e.empresa, {
      profissionalId: e.profissional,
      servicoId: e.servico,
      dia: "2027-11-07",
      agora: new Date("2027-11-03T12:00:00Z"),
    });
    // 00:00 EDT (04:00Z) a 03:00 EST (08:00Z): 4 h reais, 15 horários de 30 min.
    expect(r).toHaveLength(15);
    expect(r[0]?.inicio.toISOString()).toBe("2027-11-07T04:00:00.000Z");
    expect(r.at(-1)?.inicio.toISOString()).toBe("2027-11-07T07:30:00.000Z");
    expect(r.map((h) => h.rotulo)).toEqual([
      "00:00",
      "00:15",
      "00:30",
      "00:45",
      "01:00",
      "01:15",
      "01:30",
      "01:45", // 01:xx EDT
      "01:00",
      "01:15",
      "01:30",
      "01:45", // 01:xx EST (repetida)
      "02:00",
      "02:15",
      "02:30",
    ]);
    // Os instantes são todos diferentes (a hora repetida não colapsa).
    expect(new Set(r.map((h) => h.inicio.getTime())).size).toBe(15);
  });

  it("São Paulo, 04/11/2018 (verão de então: 00:00 pulou para 01:00)", async () => {
    const e = await empresaEm("America/Sao_Paulo", { semana: { 0: [["00:00", "03:00"]] } });
    const r = await horariosLivres(e.empresa, {
      profissionalId: e.profissional,
      servicoId: e.servico,
      dia: "2018-11-04",
      agora: new Date("2018-11-01T12:00:00Z"),
    });
    // "00:00" não existiu: o PostgreSQL usa o deslocamento de antes do salto (03:00Z = 01:00 -02).
    expect(r.map((h) => h.inicio.toISOString())).toEqual([
      "2018-11-04T03:00:00.000Z",
      "2018-11-04T03:15:00.000Z",
      "2018-11-04T03:30:00.000Z",
      "2018-11-04T03:45:00.000Z",
      "2018-11-04T04:00:00.000Z",
      "2018-11-04T04:15:00.000Z",
      "2018-11-04T04:30:00.000Z",
    ]);
    expect(r.map((h) => h.rotulo)).toEqual([
      "01:00",
      "01:15",
      "01:30",
      "01:45",
      "02:00",
      "02:15",
      "02:30",
    ]);
  });
});

describe("R3: propriedade e encaixe colado", () => {
  it("encaixe colado: o fim de uma ocupação é horário livre mesmo fora da grade de 15 min", async () => {
    // Agendamento de 40 min às 09:00 (fim às 09:40, fora da grade).
    const quarenta = await semearServico(a, c.empresa, { nome: "Progressiva", duracaoMin: 40 });
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
          [c.empresa, c.profissional, quarenta],
        ),
      { atorId: a.ator },
    );
    expect((await marcarEm(sp(D, "09:00"), { servico: quarenta })).ok).toBe(true);
    const r = await rotulos();
    expect(r.slice(0, 4)).toEqual(["09:40", "09:45", "10:00", "10:15"]);
    expect(r).not.toContain("09:00");
    expect(r).not.toContain("09:15");
    expect(r).not.toContain("09:30");
    // Fim de ocupação que cai no fim do intervalo (12:00) não gera horário: não cabe nada depois.
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(D, "11:40"),
      fim: sp(D, "12:00"),
    });
    expect(await rotulos()).not.toContain("12:00");
    // Fim de ocupação no intervalo da tarde também encaixa: 14:10 a 14:50 libera 14:50.
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(D, "14:10"),
      fim: sp(D, "14:50"),
    });
    const tarde = await rotulos();
    expect(tarde).toContain("14:50");
    expect(tarde).toContain("15:00");
    expect(tarde).not.toContain("14:15");
  });

  it("ignorar o agendamento que está sendo remarcado libera o horário dele", async () => {
    const r = await marcarEm(sp(D, "10:00"));
    if (!r.ok) {
      throw new Error("devia marcar");
    }
    expect(await rotulos()).not.toContain("10:00");
    expect(await rotulos({ ignorarAgendamentoId: r.id })).toEqual(TODOS_DIAS_9_12_13_18);
  });

  it("propriedade: todo horário livre tem motivo NULL, e todo minuto com motivo NULL na grade ou colado está na lista", async () => {
    // Agendamentos e compromissos fora de grade, mais um de outro profissional que não deve influir.
    const outra = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    const bloco = (profissional: string, ini: string, fim: string) => ({
      empresa: c.empresa,
      profissional,
      servico: c.servico,
      inicio: sp(D, ini),
      fim: sp(D, fim),
    });
    await inserirAgendamento(a, bloco(c.profissional, "09:20", "10:05"));
    await inserirAgendamento(a, bloco(c.profissional, "14:10", "14:40"));
    await inserirAgendamento(a, bloco(outra, "10:00", "12:00"));
    await inserirBloqueio(a, { ...bloco(c.profissional, "11:00", "11:20"), titulo: "Banco" });
    await inserirBloqueio(a, { ...bloco(c.profissional, "16:00", "17:00"), titulo: "Escola" });
    const DUR = 30;
    const lista = await livres();
    const listados = new Set(lista.map((h) => h.inicio.getTime()));

    // Oráculo: cada minuto do dia, perguntado à função que confere a agenda.
    const { rows } = await a.comEmpresa(c.empresa, (tx) =>
      tx.query<{ t: Date; motivo: string | null }>(
        `SELECT t, app.motivo_fora_da_agenda($1, tstzrange(t, t + make_interval(mins => $2), '[)')) AS motivo
           FROM generate_series($3::timestamptz, $4::timestamptz, interval '1 minute') AS t`,
        [c.profissional, DUR, sp(D, "00:00"), sp(D, "23:59")],
      ),
    );
    const minutosLocais = (d: Date) => (d.getTime() - sp(D, "00:00").getTime()) / 60_000;
    const intervalos = [
      [9 * 60, 12 * 60],
      [13 * 60, 18 * 60],
    ] as const;
    const fimsDeOcupacao = new Set(
      [
        [10, 5],
        [14, 40],
        [11, 20],
        [17, 0],
      ].map(([h, m]) => (h ?? 0) * 60 + (m ?? 0)),
    );
    const esperados = new Set<number>();
    for (const l of rows) {
      const m = minutosLocais(l.t);
      const doIntervalo = intervalos.find(([ini, fim]) => m >= ini && m < fim);
      const naGrade = doIntervalo !== undefined && (m - doIntervalo[0]) % 15 === 0;
      const colado = doIntervalo !== undefined && fimsDeOcupacao.has(m);
      const comAntecedencia = l.t.getTime() >= AGORA.getTime() + 60 * 60_000;
      if (l.motivo === null && comAntecedencia && (naGrade || colado)) {
        esperados.add(l.t.getTime());
      }
    }
    expect(esperados.size).toBeGreaterThan(10);
    expect(listados).toEqual(esperados);
    // Solidez: nenhum horário listado tem motivo.
    const motivos = new Map(rows.map((l) => [l.t.getTime(), l.motivo]));
    for (const h of lista) {
      expect(motivos.get(h.inicio.getTime()), h.rotulo).toBeNull();
    }
    // E o marcar aceita cada um (amostra: primeiro, meio e último).
    for (const h of [lista[0], lista[Math.floor(lista.length / 2)], lista.at(-1)]) {
      expect((await marcarEm(h?.inicio ?? new Date(0))).ok).toBe(true);
    }
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });
});

describe("profissionais", () => {
  it("sem lista, todos os serviços ATIVOS vêm marcados; com lista, só os dela", async () => {
    await limparTudo(a);
    const empresa = await semearEmpresa(a);
    const corte = await semearServico(a, empresa, { nome: "Corte" });
    const barba = await semearServico(a, empresa, { nome: "Barba" });
    const velho = await semearServico(a, empresa, { nome: "Antigo", ativo: false });
    const todos = await criarProfissional(empresa, a.ator, { nome: "Ju" });
    expect(todos.ok).toBe(true);
    if (!todos.ok) {
      return;
    }
    expect((await lerProfissional(empresa, todos.id))?.servicoIds).toEqual([barba, corte].sort());
    const so = await criarProfissional(empresa, a.ator, { nome: "Ana", servicoIds: [velho] });
    if (!so.ok) {
      throw new Error("devia criar");
    }
    expect((await lerProfissional(empresa, so.id))?.servicoIds).toEqual([velho]);
    const nenhum = await criarProfissional(empresa, a.ator, { nome: "Bia", servicoIds: [] });
    if (!nenhum.ok) {
      throw new Error("devia criar");
    }
    expect((await lerProfissional(empresa, nenhum.id))?.servicoIds).toEqual([]);
    expect((await listarProfissionais(empresa)).map((p) => p.nome)).toEqual(["Ana", "Bia", "Ju"]);
  });

  it("nome repetido (sem diferenciar maiúsculas), inválido e serviço de outra empresa", async () => {
    expect(await criarProfissional(c.empresa, a.ator, { nome: "JU" })).toEqual({
      ok: false,
      motivo: "nome_repetido",
    });
    expect(await criarProfissional(c.empresa, a.ator, { nome: "   " })).toEqual({
      ok: false,
      motivo: "nome_invalido",
    });
    expect(await criarProfissional(c.empresa, a.ator, { nome: "x".repeat(121) })).toEqual({
      ok: false,
      motivo: "nome_invalido",
    });
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const alheio = await semearServico(a, outra);
    expect(
      await criarProfissional(c.empresa, a.ator, { nome: "Bia", servicoIds: [alheio] }),
    ).toEqual({
      ok: false,
      motivo: "servico_inexistente",
    });
    // Nada ficou pela metade.
    expect((await listarProfissionais(c.empresa)).map((p) => p.nome)).toEqual(["Ju"]);
  });

  it("editar nome, definir serviços e desativar", async () => {
    expect(await editarProfissional(c.empresa, a.ator, c.profissional, { nome: "Juliana" })).toBe(
      "ok",
    );
    const ana = await criarProfissional(c.empresa, a.ator, { nome: "Ana" });
    if (!ana.ok) {
      throw new Error("devia criar");
    }
    expect(await editarProfissional(c.empresa, a.ator, ana.id, { nome: "juliana" })).toBe(
      "nome_repetido",
    );
    expect(await editarProfissional(c.empresa, a.ator, ana.id, { nome: "Ana" })).toBe("ok");
    expect(
      await editarProfissional(c.empresa, a.ator, "0190f3d1-0000-7000-8000-000000000000", {
        nome: "Z",
      }),
    ).toBe("nao_encontrado");
    expect(await definirServicosDoProfissional(c.empresa, a.ator, ana.id, [])).toBe("ok");
    expect((await lerProfissional(c.empresa, ana.id))?.servicoIds).toEqual([]);
    expect(
      await definirServicosDoProfissional(c.empresa, a.ator, ana.id, [
        "0190f3d1-0000-7000-8000-000000000000",
      ]),
    ).toBe("servico_inexistente");
    expect(await desativarProfissional(c.empresa, a.ator, ana.id)).toBe("ok");
    expect((await lerProfissional(c.empresa, ana.id))?.ativo).toBe(false);
  });

  it("desativar com agendamento futuro ativo é recusado; só passado ou cancelado, não", async () => {
    const futuro = diaDeHoje(3);
    const ag = await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(futuro, "10:00"),
      fim: sp(futuro, "10:30"),
    });
    expect(await desativarProfissional(c.empresa, a.ator, c.profissional)).toBe(
      "com_agendamento_futuro",
    );
    expect((await lerProfissional(c.empresa, c.profissional))?.ativo).toBe(true);
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [ag]),
      { atorId: a.ator },
    );
    expect(await desativarProfissional(c.empresa, a.ator, c.profissional)).toBe("ok");
    // O banco também recusa a desativação direta (defesa em profundidade).
    await reativarProfissional(c.empresa, a.ator, c.profissional);
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(futuro, "11:00"),
      fim: sp(futuro, "11:30"),
    });
    await expect(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [c.profissional]),
        { atorId: a.ator },
      ),
    ).rejects.toMatchObject({ code: "23P01", message: "profissional_com_agendamento_futuro" });
  });

  it("agendamento no passado (já terminou) não impede desativar", async () => {
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp("2020-01-07", "10:00"),
      fim: sp("2020-01-07", "10:30"),
    });
    expect(await desativarProfissional(c.empresa, a.ator, c.profissional)).toBe("ok");
  });
});

describe("configuração: antecedência e troca de fuso", () => {
  it("antecedência: padrão 60, salva de 0 a 10080, recusa fora disso", async () => {
    expect(await lerAntecedencia(c.empresa)).toBe(60);
    expect(await salvarAntecedencia(c.empresa, a.ator, 0)).toBe("ok");
    expect(await lerAntecedencia(c.empresa)).toBe(0);
    expect(await salvarAntecedencia(c.empresa, a.ator, 10080)).toBe("ok");
    for (const ruim of [-1, 10081, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await salvarAntecedencia(c.empresa, a.ator, ruim), String(ruim)).toBe("invalido");
    }
    expect(await lerAntecedencia(c.empresa)).toBe(10080);
    expect(
      await salvarAntecedencia("0190f3d1-0000-7000-8000-000000000000" as never, a.ator, 5),
    ).toBe("inexistente");
  });

  it("trocar o fuso com agendamento futuro ativo é recusado; sem ele, ou só com passado, passa", async () => {
    const dados = (fuso: string) => ({ nome: "Salão da Ju", endereco: null, fusoHorario: fuso });
    const futuro = diaDeHoje(5);
    const ag = await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(futuro, "10:00"),
      fim: sp(futuro, "10:30"),
    });
    expect(await salvarEmpresa(c.empresa, a.ator, dados("America/Manaus"))).toBe(
      "fuso_com_agendamentos",
    );
    expect((await lerEmpresa(c.empresa))?.fusoHorario).toBe("America/Sao_Paulo");
    // Salvar sem trocar o fuso continua valendo.
    expect(await salvarEmpresa(c.empresa, a.ator, dados("America/Sao_Paulo"))).toBe("ok");
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [ag]),
      { atorId: a.ator },
    );
    expect(await salvarEmpresa(c.empresa, a.ator, dados("America/Manaus"))).toBe("ok");
    expect((await lerEmpresa(c.empresa))?.fusoHorario).toBe("America/Manaus");
  });
});
