import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import { ErroFinanceiro } from "../src/db/financeiro.ts";
import { criarFinanceiroDia } from "../src/db/financeiro-dia.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { type Solicitante, somarMeses } from "../src/dominio/financeiro.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  type Cenario,
  comoDonoAtor,
  esperarBloqueioPor,
  fecharAmbiente,
  pidDe,
  type SemanaTeste,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  cenarioFinanceiro,
  diaDeHoje,
  donoDe,
  lancamentosDe,
  mesDe,
  semearAtendimento,
  semearContaFixa,
  servicosDe,
} from "./ajudantes/financeiro.ts";

/**
 * Fatia 2.5b-1, etapa 1 (serviço): FL1 a FL6. Os limites do "Paguei" da conta fixa (ajuste 1), o
 * "Recebido" não antes do atendimento (ajuste 3), a taxa do cartão lançada à mão (ajuste 2) e o
 * "hoje" da empresa para a tela (`hojeDoFinanceiro`).
 */

let a: Ambiente;
let c: Cenario;
let fin: ReturnType<typeof servicosDe>["fin"];
let cad: ReturnType<typeof servicosDe>["cad"];
let quem: ReturnType<typeof donoDe>;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioFinanceiro(a);
  ({ fin, cad } = servicosDe(a));
  quem = donoDe(a, c.empresa);
});

const SEMANA_NOITE: SemanaTeste = Object.fromEntries(
  ([0, 1, 2, 3, 4, 5, 6] as const).map((d) => [d, [["09:00", "23:59"]] as const]),
);

const pagamento = (contaFixaId: string, mes: string, extra: Record<string, unknown> = {}) => ({
  contaFixaId,
  mes,
  valorCentavos: 1000,
  forma: "pix" as const,
  ...extra,
});

describe("somarMeses (pura)", () => {
  it("soma e subtrai meses, virando o ano", () => {
    expect(somarMeses("2026-12-01", 1)).toBe("2027-01-01");
    expect(somarMeses("2026-12-01", 2)).toBe("2027-02-01");
    expect(somarMeses("2027-01-01", -1)).toBe("2026-12-01");
    expect(somarMeses("2026-06-01", 0)).toBe("2026-06-01");
    expect(somarMeses("2026-06-01", 25)).toBe("2028-07-01");
    expect(somarMeses("2026-06-01", -18)).toBe("2024-12-01");
  });

  it("lança RangeError para formato inválido", () => {
    for (const ruim of ["2026-12", "2026-12-15", "2026-13-01", "lixo", ""]) {
      expect(() => somarMeses(ruim, 1), ruim).toThrow(RangeError);
    }
    expect(() => somarMeses("2026-12-01", 1.5)).toThrow(RangeError);
  });
});

describe("FL1 pagar conta fixa: limites do mês (ajuste 1)", () => {
  it("mês antes do início da conta: conta_nao_comecou", async () => {
    const fx = await semearContaFixa(a, c.empresa, { inicioMes: `${mesDe(-1)}-01` });
    expect(await fin.pagarContaFixa(quem, pagamento(fx, mesDe(-2)))).toEqual({
      ok: false,
      motivo: "conta_nao_comecou",
    });
  });

  it("o próprio mês de início da conta passa", async () => {
    const fx = await semearContaFixa(a, c.empresa, { inicioMes: `${mesDe(-1)}-01` });
    expect((await fin.pagarContaFixa(quem, pagamento(fx, mesDe(-1)))).ok).toBe(true);
  });

  it("mês atual mais 1 passa; mês atual mais 2 é mes_adiantado", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    expect((await fin.pagarContaFixa(quem, pagamento(fx, mesDe(1)))).ok).toBe(true);
    expect(await fin.pagarContaFixa(quem, pagamento(fx, mesDe(2)))).toEqual({
      ok: false,
      motivo: "mes_adiantado",
    });
  });

  it("sem informar o mês, paga o mês atual", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const r = await fin.pagarContaFixa(quem, {
      contaFixaId: fx,
      valorCentavos: 1000,
      forma: "pix",
    });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.referencia_mes).toBe(`${mesDe()}-01`);
  });

  it("conta desativada: conta_desativada, até no mês atual; reativada, paga", async () => {
    const fx = await semearContaFixa(a, c.empresa, { ativa: false });
    expect(await fin.pagarContaFixa(quem, pagamento(fx, mesDe()))).toEqual({
      ok: false,
      motivo: "conta_desativada",
    });
    expect((await cad.ativarContaFixa(quem, fx, true)).ok).toBe(true);
    expect((await fin.pagarContaFixa(quem, pagamento(fx, mesDe()))).ok).toBe(true);
  });

  it("conta desativada vem antes das outras recusas de mês", async () => {
    const fx = await semearContaFixa(a, c.empresa, { ativa: false });
    expect(await fin.pagarContaFixa(quem, pagamento(fx, mesDe(5)))).toEqual({
      ok: false,
      motivo: "conta_desativada",
    });
  });

  it("as recusas não gravam nada", async () => {
    const parada = await semearContaFixa(a, c.empresa, { nome: "Parada", ativa: false });
    const nova = await semearContaFixa(a, c.empresa, {
      nome: "Nova",
      inicioMes: `${mesDe()}-01`,
    });
    await fin.pagarContaFixa(quem, pagamento(parada, mesDe()));
    await fin.pagarContaFixa(quem, pagamento(nova, mesDe(-1)));
    await fin.pagarContaFixa(quem, pagamento(nova, mesDe(2)));
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("conta que não existe continua nao_encontrado", async () => {
    expect(
      await fin.pagarContaFixa(quem, pagamento("00000000-0000-7000-8000-000000000000", mesDe())),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
  });
});

describe("FL2 'mês atual' no fuso da empresa", () => {
  it("o limite segue o dia local lido do banco, não o do servidor", async () => {
    // Kiritimati (UTC+14) quase sempre está um dia à frente do UTC; o mês só difere perto da
    // virada do mês. Como o dia do teste não é estável, o esperado vem do próprio banco.
    const empresa = await semearEmpresa(a, { fuso: "Pacific/Kiritimati" });
    const servico = await semearServico(a, empresa);
    await semearProfissional(a, empresa, { servicos: [servico] });
    const q = donoDe(a, empresa);
    const { hoje } = await comoDonoAtor(a.dono, empresa, a.ator, async (cx) => {
      const { rows } = await cx.query<{ hoje: string }>(
        `SELECT to_char((clock_timestamp() AT TIME ZONE e.fuso_horario)::date, 'YYYY-MM-DD') AS hoje
           FROM public.empresas e WHERE e.id = $1`,
        [empresa],
      );
      return rows[0] ?? { hoje: "" };
    });
    const atual = `${hoje.slice(0, 7)}-01`;
    const fx = await semearContaFixa(a, empresa, { inicioMes: "2026-01-01" });
    const mesQueVem = somarMeses(atual, 1).slice(0, 7);
    const depois = somarMeses(atual, 2).slice(0, 7);
    expect((await fin.pagarContaFixa(q, pagamento(fx, mesQueVem))).ok).toBe(true);
    expect(await fin.pagarContaFixa(q, pagamento(fx, depois))).toEqual({
      ok: false,
      motivo: "mes_adiantado",
    });
  });

  describe("com o relógio do Node longe do presente", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("o mês atual vem do banco: +1 passa, +2 é mes_adiantado, sem mês grava o do banco", async () => {
      const empresa = await semearEmpresa(a, { fuso: "America/Sao_Paulo" });
      const q = donoDe(a, empresa);
      const fx = await semearContaFixa(a, empresa, { inicioMes: "2026-01-01" });
      const { hoje } = await comoDonoAtor(a.dono, empresa, a.ator, async (cx) => {
        const { rows } = await cx.query<{ hoje: string }>(
          `SELECT to_char((clock_timestamp() AT TIME ZONE e.fuso_horario)::date, 'YYYY-MM-DD') AS hoje
             FROM public.empresas e WHERE e.id = $1`,
          [empresa],
        );
        return rows[0] ?? { hoje: "" };
      });
      const atual = `${hoje.slice(0, 7)}-01`;
      // Só o `Date` do Node vai para 2031 (timers e I/O do driver pg seguem reais). Se o código
      // lesse o mês do relógio do Node, o mês do banco + 1 seria recusado como conta_nao_comecou
      // ou aceito o errado.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime("2031-06-15T12:00:00Z");
      expect(new Date().getUTCFullYear()).toBe(2031);
      expect(
        (await fin.pagarContaFixa(q, pagamento(fx, somarMeses(atual, 1).slice(0, 7)))).ok,
      ).toBe(true);
      expect(await fin.pagarContaFixa(q, pagamento(fx, somarMeses(atual, 2).slice(0, 7)))).toEqual({
        ok: false,
        motivo: "mes_adiantado",
      });
      const r = await fin.pagarContaFixa(q, { contaFixaId: fx, valorCentavos: 1000, forma: "pix" });
      expect(r.ok).toBe(true);
      vi.useRealTimers();
      const ls = await lancamentosDe(a, empresa);
      expect(ls).toHaveLength(2);
      expect(ls.map((l) => l.referencia_mes).sort()).toEqual([atual, somarMeses(atual, 1)].sort());
    });
  });

  it("sem o mês, a referência é o mês local da empresa (Pago_Pago, UTC-11)", async () => {
    const empresa = await semearEmpresa(a, { fuso: "Pacific/Pago_Pago" });
    const q = donoDe(a, empresa);
    const fx = await semearContaFixa(a, empresa, { inicioMes: "2026-01-01" });
    const dia = await criarFinanceiroDia({ comEmpresa: a.comEmpresa }).hojeDoFinanceiro(q);
    expect(dia.fuso).toBe("Pacific/Pago_Pago");
    const r = await fin.pagarContaFixa(q, { contaFixaId: fx, valorCentavos: 1000, forma: "pix" });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, empresa);
    expect(l?.referencia_mes).toBe(`${dia.hoje.slice(0, 7)}-01`);
  });
});

describe("FL3 pagar contra 'parar de cobrar' ao mesmo tempo", () => {
  it("o pagamento espera o UPDATE em andamento e é recusado como conta_desativada", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const tx = await abrirTransacaoApp(c.empresa, a.ator);
    try {
      await tx.query("UPDATE public.contas_fixas SET ativa = false WHERE id = $1", [fx]);
      const pid = await pidDe(tx);
      const pagando = fin.pagarContaFixa(quem, pagamento(fx, mesDe()));
      // Prova de que o pagamento realmente esbarrou na trava (FOR SHARE) do UPDATE.
      await esperarBloqueioPor(a.dono, pid);
      await tx.query("COMMIT");
      expect(await pagando).toEqual({ ok: false, motivo: "conta_desativada" });
    } finally {
      await tx.end();
    }
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("se o pagamento trava primeiro, 'parar de cobrar' espera e o pagamento fica valendo", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const tx = await abrirTransacaoApp(c.empresa, a.ator);
    try {
      await tx.query("SELECT 1 FROM public.contas_fixas WHERE id = $1 FOR SHARE", [fx]);
      const pid = await pidDe(tx);
      const parando = cad.ativarContaFixa(quem, fx, false);
      await esperarBloqueioPor(a.dono, pid);
      await tx.query("COMMIT");
      expect((await parando).ok).toBe(true);
    } finally {
      await tx.end();
    }
  });
});

describe("FL4 Recebido não antes do atendimento (ajuste 3)", () => {
  it("atendimento de ontem recebido com data de anteontem: antes_do_atendimento", async () => {
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(-1) });
    expect(
      await fin.receberAtendimento(quem, {
        agendamentoId: ag,
        forma: "pix",
        data: diaDeHoje(-2),
      }),
    ).toEqual({ ok: false, motivo: "antes_do_atendimento" });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("com a data do atendimento, passa e grava essa data", async () => {
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(-1) });
    const r = await fin.receberAtendimento(quem, {
      agendamentoId: ag,
      forma: "pix",
      data: diaDeHoje(-1),
    });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.data).toBe(diaDeHoje(-1));
  });

  it("depois do dia do atendimento (hoje) também passa", async () => {
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(-3) });
    expect(
      (await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix", data: diaDeHoje() }))
        .ok,
    ).toBe(true);
  });

  it("sem data, recebe hoje: o caso comum nunca é recusado", async () => {
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(-1) });
    const r = await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.data).toBe(diaDeHoje());
  });

  it("atendimento de hoje (já passou), sem data: passa", async () => {
    // 09:00 é o início do expediente: o atendimento é de hoje, nunca de amanhã.
    const ag = await semearAtendimento(a, c, { ini: "09:00", fim: "09:30" });
    expect((await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" })).ok).toBe(true);
  });

  it("23:30 de ontem em São Paulo (já é hoje em UTC) com data de ontem: passa", async () => {
    // Nesse horário o dia em UTC já é "hoje"; o dia do atendimento tem de ser o da empresa.
    // O expediente vai até 23:59 em todos os dias, só para este caso.
    const noite = await cenarioFinanceiro(a, { semana: SEMANA_NOITE });
    c = noite;
    quem = donoDe(a, noite.empresa);
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(-1), ini: "23:30", fim: "23:59" });
    expect(
      (
        await fin.receberAtendimento(quem, {
          agendamentoId: ag,
          forma: "pix",
          data: diaDeHoje(-1),
        })
      ).ok,
    ).toBe(true);
    const ag2 = await semearAtendimento(a, c, { dia: diaDeHoje(-1), ini: "23:00", fim: "23:20" });
    expect(
      await fin.receberAtendimento(quem, {
        agendamentoId: ag2,
        forma: "pix",
        data: diaDeHoje(-2),
      }),
    ).toEqual({ ok: false, motivo: "antes_do_atendimento" });
  });
});

describe("FL5 taxa do cartão lançada à mão (ajuste 2)", () => {
  it("saída manual em taxa_cartao: ok, origem manual e aparece no balanço com o rótulo", async () => {
    const r = await fin.lancar(quem, {
      tipo: "saiu",
      valorCentavos: 350,
      forma: "pix",
      categoria: { padrao: "taxa_cartao" },
    });
    expect(r.ok).toBe(true);
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l).toMatchObject({ origem: "manual", categoria_padrao: "taxa_cartao", tipo: "saiu" });
    const b = await fin.balancoDoMes(quem);
    expect(b.saiuPorCategoria).toEqual([
      { chave: "taxa_cartao", rotulo: "Taxa do cartão", centavos: 350 },
    ]);
  });

  it("entrada em taxa_cartao continua recusada (a categoria é de saída)", async () => {
    expect(
      await fin.lancar(quem, {
        tipo: "entrou",
        valorCentavos: 350,
        forma: "pix",
        categoria: { padrao: "taxa_cartao" },
      }),
    ).toEqual({ ok: false, motivo: "categoria" });
  });
});

describe("FL6 hojeDoFinanceiro", () => {
  const ID = "00000000-0000-7000-8000-000000000001" as ContaId;

  it("dono recebe o hoje e o fuso da empresa", async () => {
    const dia = criarFinanceiroDia({ comEmpresa: a.comEmpresa });
    expect(await dia.hojeDoFinanceiro(quem)).toEqual({
      hoje: diaDeHoje(),
      fuso: "America/Sao_Paulo",
    });
  });

  it("administrador atuando na empresa também recebe", async () => {
    const dia = criarFinanceiroDia({ comEmpresa: a.comEmpresa });
    const admin: Solicitante = { contaId: a.ator, papel: "admin_axiordos", empresaId: c.empresa };
    expect(await dia.hojeDoFinanceiro(admin)).toEqual({
      hoje: diaDeHoje(),
      fuso: "America/Sao_Paulo",
    });
  });

  it("usa o fuso da empresa e não o do servidor", async () => {
    const empresa = await semearEmpresa(a, { fuso: "Pacific/Kiritimati" });
    const dia = criarFinanceiroDia({ comEmpresa: a.comEmpresa });
    const r = await dia.hojeDoFinanceiro(donoDe(a, empresa));
    expect(r.fuso).toBe("Pacific/Kiritimati");
    expect(r.hoje).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("funcionário e administrador sem empresa: sem_acesso, sem chamar o banco", async () => {
    let chamadas = 0;
    const espiao: ComEmpresa = async () => {
      chamadas += 1;
      throw new Error("comEmpresa não deveria ser chamado");
    };
    const dia = criarFinanceiroDia({ comEmpresa: espiao });
    const funcionario: Solicitante = { contaId: ID, papel: "funcionario", empresaId: c.empresa };
    const adminSemEmpresa: Solicitante = { contaId: ID, papel: "admin_axiordos", empresaId: null };
    const donoSemEmpresa: Solicitante = { contaId: ID, papel: "dono", empresaId: null };
    for (const q of [funcionario, adminSemEmpresa, donoSemEmpresa]) {
      const erro = await dia.hojeDoFinanceiro(q).catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(ErroFinanceiro);
      expect((erro as ErroFinanceiro).codigo).toBe("sem_acesso");
    }
    expect(chamadas).toBe(0);
  });

  it("erro do banco vira erro_interno, sem o texto do banco na mensagem", async () => {
    const quebrado: ComEmpresa = async () => {
      throw Object.assign(new Error("detalhe secreto: relation foo does not exist"), {
        code: "42P01",
      });
    };
    const dia = criarFinanceiroDia({ comEmpresa: quebrado });
    const erro = await dia.hojeDoFinanceiro(quem).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroFinanceiro);
    const e = erro as ErroFinanceiro;
    expect(e.codigo).toBe("erro_interno");
    expect(e.message).toBe("erro_interno");
    expect(e.message).not.toContain("secreto");
    expect((e.cause as Error).message).toContain("secreto");
  });

  it("empresa sem linha vira erro_interno", async () => {
    const semLinha: ComEmpresa = async (_e, fn) =>
      fn({ query: async () => ({ rows: [] }) } as never);
    const dia = criarFinanceiroDia({ comEmpresa: semLinha });
    const erro = await dia.hojeDoFinanceiro(quem).catch((e: unknown) => e);
    expect((erro as ErroFinanceiro).codigo).toBe("erro_interno");
  });
});

describe("FL7 chave do pedido: toque duplo em Entrou e Saiu (decisão 1)", () => {
  const manual = (pedido?: unknown, extra: Record<string, unknown> = {}) => ({
    tipo: "entrou" as const,
    valorCentavos: 8000,
    forma: "pix" as const,
    categoria: { padrao: "outras_entradas" as const },
    ...(pedido === undefined ? {} : { pedido: pedido as string }),
    ...extra,
  });

  /** O `pedido` das linhas da empresa (lido como dono, que também é filtrado pela RLS). */
  async function pedidosGravados(empresa = c.empresa): Promise<(string | null)[]> {
    return comoDonoAtor(a.dono, empresa, a.ator, async (cx) => {
      const { rows } = await cx.query<{ pedido: string | null }>(
        "SELECT pedido FROM public.lancamentos ORDER BY id",
      );
      return rows.map((r) => r.pedido);
    });
  }

  it("o mesmo pedido duas vezes: a segunda devolve ja_lancado e há uma linha só", async () => {
    const pedido = randomUUID();
    expect((await fin.lancar(quem, manual(pedido))).ok).toBe(true);
    expect(await fin.lancar(quem, manual(pedido))).toEqual({ ok: false, motivo: "ja_lancado" });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
    expect(await pedidosGravados()).toEqual([pedido]);
  });

  it("o pedido vale também para a saída, e em maiúsculas é o mesmo pedido", async () => {
    const pedido = randomUUID();
    const saida = manual(pedido, {
      tipo: "saiu",
      categoria: { padrao: "outras_saidas" as const },
    });
    expect((await fin.lancar(quem, saida)).ok).toBe(true);
    expect(await fin.lancar(quem, { ...saida, pedido: pedido.toUpperCase() })).toEqual({
      ok: false,
      motivo: "ja_lancado",
    });
  });

  it("oito toques ao mesmo tempo: só um grava", async () => {
    const pedido = randomUUID();
    const rs = await Promise.all(Array.from({ length: 8 }, () => fin.lancar(quem, manual(pedido))));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    for (const r of rs) {
      if (!r.ok) {
        expect(r.motivo).toBe("ja_lancado");
      }
    }
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
  });

  it("entrada de cartão com taxa: o toque duplo não grava a entrada nem a taxa de novo", async () => {
    await cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 399 });
    const pedido = randomUUID();
    const cartao = manual(pedido, { forma: "cartao_credito" as const });
    const r1 = await fin.lancar(quem, cartao);
    expect(r1.ok && r1.taxa !== null).toBe(true);
    expect(await fin.lancar(quem, cartao)).toEqual({ ok: false, motivo: "ja_lancado" });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(2);
  });

  it("pedidos diferentes, ou sem pedido, gravam normalmente", async () => {
    expect((await fin.lancar(quem, manual(randomUUID()))).ok).toBe(true);
    expect((await fin.lancar(quem, manual(randomUUID()))).ok).toBe(true);
    expect((await fin.lancar(quem, manual())).ok).toBe(true);
    expect((await fin.lancar(quem, manual())).ok).toBe(true);
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(4);
  });

  it("outra empresa pode usar o mesmo número", async () => {
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const pedido = randomUUID();
    expect((await fin.lancar(quem, manual(pedido))).ok).toBe(true);
    expect((await fin.lancar(donoDe(a, outra), manual(pedido))).ok).toBe(true);
  });

  it("desfazer não copia o pedido, e desfazer a entrada não libera o pedido", async () => {
    const pedido = randomUUID();
    const r = await fin.lancar(quem, manual(pedido));
    if (!r.ok) {
      throw new Error("esperava ok");
    }
    expect((await fin.desfazer(quem, r.lancamentoId)).ok).toBe(true);
    // Original com o pedido, estorno sem: só uma linha tem o número.
    expect((await pedidosGravados()).filter((p) => p !== null)).toEqual([pedido]);
    // O toque duplo que chega depois do desfazer continua sendo repetido.
    expect(await fin.lancar(quem, manual(pedido))).toEqual({ ok: false, motivo: "ja_lancado" });
  });

  it("a taxa gerada junto com a entrada não leva o pedido", async () => {
    await cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 399 });
    const pedido = randomUUID();
    const r = await fin.lancar(quem, manual(pedido, { forma: "cartao_debito" as const }));
    expect(r.ok && r.taxa !== null).toBe(true);
    expect((await pedidosGravados()).filter((p) => p !== null)).toEqual([pedido]);
  });

  it("o CHECK do banco recusa pedido fora de origem manual (SQL como dono)", async () => {
    const ag = await semearAtendimento(a, c);
    const erro = await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
      cx.query(
        `INSERT INTO public.lancamentos
           (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, origem, agendamento_id,
            pedido)
         VALUES ($1, 'entrou', 100, $2::date, 'pix', 'atendimentos', 'atendimento', $3, $4)`,
        [c.empresa, diaDeHoje(), ag, randomUUID()],
      ),
    ).catch((e: unknown) => e);
    expect((erro as { constraint?: string }).constraint).toBe("lancamentos_pedido_so_manual");
  });

  it("o CHECK do banco recusa pedido num estorno (SQL como dono)", async () => {
    const r = await fin.lancar(quem, manual(randomUUID()));
    if (!r.ok) {
      throw new Error("esperava ok");
    }
    const erro = await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
      cx.query(
        "INSERT INTO public.lancamentos (empresa_id, estorno_de, pedido) VALUES ($1, $2, $3)",
        [c.empresa, r.lancamentoId, randomUUID()],
      ),
    ).catch((e: unknown) => e);
    expect((erro as { constraint?: string }).constraint).toBe("lancamentos_pedido_so_manual");
  });

  it("pedido inválido: motivo pedido, sem gravar nada", async () => {
    for (const ruim of ["abc", "", "   ", 123, null, "00000000-0000-0000-0000-000000000000x"]) {
      expect(await fin.lancar(quem, manual(ruim)), String(ruim)).toEqual({
        ok: false,
        motivo: "pedido",
      });
    }
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });
});
