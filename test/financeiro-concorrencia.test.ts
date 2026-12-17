import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  comoDonoAtor,
  fecharAmbiente,
} from "./ajudantes/agenda.ts";
import {
  cenarioFinanceiro,
  donoDe,
  lancamentosDe,
  semearAtendimento,
  semearContaAvulsa,
  semearContaFixa,
  servicosDe,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5a, concorrência: FC1 a FC5 (pool de 8 conexões, Promise.all). */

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

const contar = (rs: readonly { ok: boolean }[]) => rs.filter((r) => r.ok).length;

describe("FC1 receber o mesmo atendimento ao mesmo tempo", () => {
  it.each([2, 8])(
    "%i recebimentos simultâneos: um grava, os outros dizem ja_recebido",
    async (n) => {
      await cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 499 });
      const ag = await semearAtendimento(a, c, { preco: 10000 });
      const rs = await Promise.all(
        Array.from({ length: n }, () =>
          fin.receberAtendimento(quem, { agendamentoId: ag, forma: "cartao_credito" }),
        ),
      );
      expect(contar(rs)).toBe(1);
      for (const r of rs) {
        if (!r.ok) {
          expect(r.motivo).toBe("ja_recebido");
        }
      }
      const linhas = await lancamentosDe(a, c.empresa);
      expect(linhas.filter((l) => l.origem === "atendimento")).toHaveLength(1);
      expect(linhas.filter((l) => l.origem === "taxa_cartao")).toHaveLength(1);
      expect(linhas).toHaveLength(2);
    },
  );
});

describe("FC2 pagar a mesma conta fixa ao mesmo tempo", () => {
  it("8 pagamentos simultâneos do mesmo mês: um grava, os outros dizem ja_pago", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const rs = await Promise.all(
      Array.from({ length: 8 }, () =>
        fin.pagarContaFixa(quem, {
          contaFixaId: fx,
          mes: "2026-11",
          valorCentavos: 1000,
          forma: "pix",
        }),
      ),
    );
    expect(contar(rs)).toBe(1);
    for (const r of rs) {
      if (!r.ok) {
        expect(r.motivo).toBe("ja_pago");
      }
    }
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
  });

  it("meses diferentes ao mesmo tempo passam todos", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const meses = ["2026-01", "2026-02", "2026-03", "2026-04"];
    const rs = await Promise.all(
      meses.map((mes) =>
        fin.pagarContaFixa(quem, { contaFixaId: fx, mes, valorCentavos: 1000, forma: "pix" }),
      ),
    );
    expect(contar(rs)).toBe(4);
  });

  it("8 pagamentos simultâneos da mesma conta avulsa: um grava", async () => {
    const id = await semearContaAvulsa(a, c.empresa);
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" })),
    );
    expect(contar(rs)).toBe(1);
    for (const r of rs) {
      if (!r.ok) {
        expect(r.motivo).toBe("ja_pago");
      }
    }
  });
});

describe("FC3 desfazer ao mesmo tempo", () => {
  it("8 desfazeres simultâneos de uma entrada com taxa: um estorno e uma taxa estornada", async () => {
    await cad.salvarTaxas(quem, { debitoBp: null, creditoBp: 499 });
    const r = await fin.lancar(quem, {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "outras_entradas" },
    });
    if (!r.ok) {
      throw new Error("lançar recusado");
    }
    const rs = await Promise.all(
      Array.from({ length: 8 }, () => fin.desfazer(quem, r.lancamentoId)),
    );
    expect(contar(rs)).toBe(1);
    for (const x of rs) {
      if (!x.ok) {
        expect(x.motivo).toBe("ja_desfeito");
      }
    }
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas.filter((l) => l.estorno_de !== null)).toHaveLength(2);
    expect(linhas).toHaveLength(4);
  });
});

describe("FC4 desfazer contra receber", () => {
  it("em 20 rodadas, nunca há dois recebimentos ativos do mesmo atendimento", async () => {
    // Funcionamento o dia todo: 20 atendimentos de hoje sem cair em pausa.
    const semana = Object.fromEntries(
      [0, 1, 2, 3, 4, 5, 6].map((d) => [d, [["00:00", "23:59"]] as const]),
    );
    const cc = await cenarioFinanceiro(a, { semana });
    const q = donoDe(a, cc.empresa);
    const hh = (min: number) =>
      `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
    for (let i = 0; i < 20; i += 1) {
      const ag = await semearAtendimento(a, cc, { ini: hh(i * 30), fim: hh(i * 30 + 20) });
      const primeiro = await fin.receberAtendimento(q, { agendamentoId: ag, forma: "pix" });
      if (!primeiro.ok) {
        throw new Error(`primeiro recebimento recusado: ${primeiro.motivo}`);
      }
      const [d, r] = await Promise.all([
        fin.desfazer(q, primeiro.lancamentoId),
        fin.receberAtendimento(q, { agendamentoId: ag, forma: "dinheiro" }),
      ]);
      expect(d.ok).toBe(true);
      // Quem chegou antes do desfazer foi recusado; quem chegou depois gravou a vez 2.
      expect(r.ok || r.motivo === "ja_recebido").toBe(true);
      const ativos = await comoDonoAtor(a.dono, cc.empresa, a.ator, async (cx) => {
        const { rows } = await cx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.lancamentos l
            WHERE l.agendamento_id = $1 AND l.estorno_de IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.lancamentos e WHERE e.estorno_de = l.id)`,
          [ag],
        );
        return rows[0]?.n ?? -1;
      });
      expect(ativos).toBe(r.ok ? 1 : 0);
    }
  }, 60_000);
});

describe("FC5 cancelar contra pagar a conta avulsa", () => {
  it("em 20 rodadas, a conta ou foi paga ou foi cancelada, nunca as duas coisas", async () => {
    for (let i = 0; i < 20; i += 1) {
      const id = await semearContaAvulsa(a, c.empresa, { descricao: `Conta ${i}` });
      const [pagou, cancelou] = await Promise.all([
        fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" }),
        cad.cancelarContaAvulsa(quem, id, true),
      ]);
      expect(pagou.ok).not.toBe(cancelou.ok);
      if (!pagou.ok) {
        expect(pagou.motivo).toBe("conta_cancelada");
      }
      if (!cancelou.ok) {
        expect(cancelou.motivo).toBe("conta_paga");
      }
      const estado = await comoDonoAtor(a.dono, c.empresa, a.ator, async (cx) => {
        const { rows } = await cx.query<{ cancelada: boolean; pagamentos: number }>(
          `SELECT ca.cancelada_em IS NOT NULL AS cancelada,
                  (SELECT count(*)::int FROM public.lancamentos l
                    WHERE l.conta_avulsa_id = ca.id AND l.estorno_de IS NULL) AS pagamentos
             FROM public.contas_avulsas ca WHERE ca.id = $1`,
          [id],
        );
        return rows[0];
      });
      expect(estado?.cancelada).toBe(!pagou.ok);
      expect(estado?.pagamentos).toBe(pagou.ok ? 1 : 0);
    }
  }, 60_000);
});
