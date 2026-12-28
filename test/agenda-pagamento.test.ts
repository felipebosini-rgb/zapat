import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as ag from "../src/db/agenda.ts";
import { pagamentosDosAgendamentosNaTransacao } from "../src/db/cobrancas.ts";
import type { Transacao } from "../src/db/com-empresa.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { PagamentoRecebido } from "../src/dominio/pagamento.ts";
import { seloDoPagamento } from "../src/dominio/selo-pagamento.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  confirmarComPagamento,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";

/**
 * Selo e cancelamento com a situação vista (B2a, PR E, etapa 1): leitura dos pagamentos no banco e
 * `cancelar` com `visto`. Banco de verdade, conexões de verdade.
 */

// O compromisso pelo caminho real (src/db/agenda.ts) usa o pool padrão: ele precisa de folga.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const hora = (h: string) => sp(DIA, h);
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Os fatos de pagamento de um atendimento, lidos pela página de cancelar (`lerAgendamento`). */
async function fatosDe(empresa: EmpresaId, agendamentoId: string) {
  return (await ag.lerAgendamento(empresa, agendamentoId))?.pagamento ?? null;
}

/** Quantas linhas de auditoria o atendimento tem (para provar que nada foi gravado). */
async function auditoriasDo(empresa: EmpresaId, agendamentoId: string): Promise<number> {
  const linhas = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM public.auditoria WHERE registro_id = $1",
    [agendamentoId],
    empresa,
  );
  return linhas[0]?.n ?? 0;
}

/**
 * Uma transação do ator de pagamento que segura a linha do agendamento. `depois` roda dentro dela
 * antes de `pronta` ser marcada (é o que o pagamento grava). `soltar` fecha a transação.
 */
interface Segura {
  readonly pronta: Promise<void>;
  readonly soltar: () => void;
  readonly fim: Promise<void>;
}
function segurarLinha(
  empresa: EmpresaId,
  agendamentoId: string,
  depois: (tx: Transacao) => Promise<void> = async () => {},
): Segura {
  let marcarPronta!: () => void;
  const pronta = new Promise<void>((x) => {
    marcarPronta = x;
  });
  let soltar!: () => void;
  const porta = new Promise<void>((x) => {
    soltar = x;
  });
  const fim = a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query("SELECT 1 FROM public.agendamentos WHERE id = $1 FOR UPDATE", [agendamentoId]);
      await depois(tx);
      marcarPronta();
      await porta;
    },
    { atorId: ATOR_PAGAMENTO },
  );
  return { pronta, soltar, fim };
}

/** Espera até haver `n` operações presas numa trava (ordem forçada, sem corrida). */
async function esperarFila(n: number): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted",
    );
    if ((rows[0]?.n ?? 0) >= n) {
      return;
    }
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error(`a fila não chegou a ${n} operações presas numa trava`);
}

/** Pagamento aprovado da reserva pelo caminho real (resolver), com o número do MP dado. */
async function pagar(m: Mundo, r: Reserva, mp: string, extra: Partial<PagamentoRecebido> = {}) {
  return pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, mp, 8000, extra));
}

describe("E2 no banco. selo lido do banco pela página de cancelar", () => {
  it("E3. pago e remarcado duas vezes: as 3 linhas trazem os mesmos fatos; o selo é pago só na atual", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await pagar(m, r, "3101")).toEqual({ efeito: "confirmado" });
    const r1 = await ag.remarcar(m.empresa, a.ator, {
      agendamentoId: r.agendamentoId,
      novoInicio: hora("14:00"),
    });
    expect(r1.ok).toBe(true);
    const id1 = r1.ok ? r1.id : "";
    const r2 = await ag.remarcar(m.empresa, a.ator, {
      agendamentoId: id1,
      novoInicio: hora("15:00"),
    });
    expect(r2.ok).toBe(true);
    const id2 = r2.ok ? r2.id : "";

    const antiga = await ag.lerAgendamento(m.empresa, r.agendamentoId);
    const meio = await ag.lerAgendamento(m.empresa, id1);
    const atual = await ag.lerAgendamento(m.empresa, id2);
    for (const x of [antiga, meio, atual]) {
      expect(x?.pagamento?.pagamentos.map((p) => p.mpPagamento)).toEqual(["3101"]);
      expect(x?.pagamento?.pagamentos[0]?.valorCentavos).toBe(8000);
    }
    expect(seloDoPagamento("confirmado", atual?.pagamento ?? null)?.situacao).toBe("pago");
    expect(seloDoPagamento("remarcado", antiga?.pagamento ?? null)).toBeNull();
    expect(seloDoPagamento("remarcado", meio?.pagamento ?? null)).toBeNull();
  });

  it("E5. cancelada, pagamento atrasado: devolução pendente; depois feita; a outra falhou (motivo e valor)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
        visto: "aguardando_pagamento",
      }),
    ).toBe("ok");
    expect(await pagar(m, r, "5101")).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    const pendente = await fatosDe(m.empresa, r.agendamentoId);
    expect(pendente?.pagamentos[0]?.devolucao).toEqual({
      estado: "pendente",
      motivo: "reserva_cancelada",
      valorCentavos: 8000,
    });
    expect(seloDoPagamento("cancelado", pendente)?.situacao).toBe("devolucao_pendente");

    const primeiro = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.devolucoes WHERE empresa_id = $1 ORDER BY criado_em",
      [m.empresa],
      m.empresa,
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'feita' WHERE id = $1", [
          primeiro[0]?.id ?? "",
        ]),
      { atorId: ATOR_PAGAMENTO },
    );
    expect((await fatosDe(m.empresa, r.agendamentoId))?.pagamentos[0]?.devolucao?.estado).toBe(
      "feita",
    );

    // Um segundo pagamento da mesma reserva cancelada: a devolução dele acaba falhando.
    expect(await pagar(m, r, "5102")).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    const segundo = await donoQuery<{ id: string }>(
      a,
      "SELECT d.id FROM public.devolucoes d JOIN public.pagamentos p ON p.id = d.pagamento_id WHERE p.mp_pagamento = '5102'",
      [],
      m.empresa,
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'falhou' WHERE id = $1", [
          segundo[0]?.id ?? "",
        ]),
      { atorId: ATOR_PAGAMENTO },
    );
    const fatos = await fatosDe(m.empresa, r.agendamentoId);
    expect(fatos?.pagamentos.map((p) => [p.mpPagamento, p.devolucao?.estado])).toEqual([
      ["5101", "feita"],
      ["5102", "falhou"],
    ]);
    for (const p of fatos?.pagamentos ?? []) {
      expect(p.devolucao).toMatchObject({ motivo: "reserva_cancelada", valorCentavos: 8000 });
    }
    expect(seloDoPagamento("cancelado", fatos)?.situacao).toBe("devolucao_falhou");
  });

  it("E6b. pago, e um segundo pagamento aprovado da mesma cobrança: devolução pagamento_repetido", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await pagar(m, r, "6101")).toEqual({ efeito: "confirmado" });
    expect(await pagar(m, r, "6102")).toEqual({ efeito: "devolver", motivo: "pagamento_repetido" });
    const fatos = await fatosDe(m.empresa, r.agendamentoId);
    expect(fatos?.pagamentos.map((p) => p.mpPagamento)).toEqual(["6101", "6102"]);
    expect(fatos?.pagamentos[1]?.devolucao).toMatchObject({
      estado: "pendente",
      motivo: "pagamento_repetido",
    });
    expect(seloDoPagamento("confirmado", fatos)?.situacao).toBe("pago");
  });

  it("E7. pago pelo resolver; de novo com refunded; com devolvido 3000; charged_back (um mundo cada)", async () => {
    const casos: [Partial<PagamentoRecebido>, string, number[]][] = [
      [{ situacao: "refunded" }, "devolvido", [8000, 8000, 0]],
      [{ devolvidoCentavos: 3000 }, "devolvido_em_parte", [8000, 3000, 5000]],
      [{ situacao: "charged_back" }, "contestado", [8000, 0, 8000]],
    ];
    for (const [extra, situacao, valores] of casos) {
      const m = await mundoPagamento(a);
      const r = await semearReserva(a, m, {
        inicio: hora("10:00"),
        telefone: fone(1),
        checkout: true,
      });
      expect(await pagar(m, r, "7101")).toEqual({ efeito: "confirmado" });
      expect(await pagar(m, r, "7101", extra)).toEqual({ efeito: "ja_resolvido" });
      const selo = seloDoPagamento("confirmado", await fatosDe(m.empresa, r.agendamentoId));
      expect(selo?.situacao, JSON.stringify(extra)).toBe(situacao);
      expect(selo?.confirmado).toMatchObject({
        valorCentavos: valores[0],
        devolvidoCentavos: valores[1],
        restanteCentavos: valores[2],
      });
    }
  });

  it("E7b. pago; o resolver de novo com cancelled e com rejected: continua pago", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await pagar(m, r, "7201")).toEqual({ efeito: "confirmado" });
    await pagar(m, r, "7201", { situacao: "cancelled" });
    expect(seloDoPagamento("confirmado", await fatosDe(m.empresa, r.agendamentoId))?.situacao).toBe(
      "pago",
    );
    await pagar(m, r, "7201", { situacao: "rejected" });
    expect(seloDoPagamento("confirmado", await fatosDe(m.empresa, r.agendamentoId))?.situacao).toBe(
      "pago",
    );
  });

  it("E8. serviço que não cobra: o pagamento é nulo", async () => {
    const m = await mundoPagamento(a);
    const livre = await semearConfirmadoLink(a, m, hora("15:00"), fone(2));
    expect(await fatosDe(m.empresa, livre.agendamentoId)).toBeNull();
  });

  it("E11. outra empresa: a leitura em lote volta vazia e lerAgendamento volta nulo", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, m, r);
    const outra = await mundoPagamento(a);
    const mapa = await a.comEmpresa(
      outra.empresa,
      (tx) => pagamentosDosAgendamentosNaTransacao(tx, outra.empresa, [r.agendamentoId]),
      { atorId: a.ator },
    );
    expect(mapa.size).toBe(0);
    expect(await ag.lerAgendamento(outra.empresa, r.agendamentoId)).toBeNull();
  });
});

describe("E9. leitura do dia: consultas fixas, uma leitura de pagamentos para o dia inteiro", () => {
  it("50 atendimentos, 20 pagos: 3 consultas com agendamentos ou bloqueios, e 20 com fatos", async () => {
    const m = await mundoPagamento(a);
    const profissionais = [
      m.profissional,
      await semearProfissional(a, m.empresa, {
        nome: "Bia",
        servicos: [m.servicoPago, m.servicoLivre],
      }),
      await semearProfissional(a, m.empresa, {
        nome: "Ana",
        servicos: [m.servicoPago, m.servicoLivre],
      }),
      await semearProfissional(a, m.empresa, {
        nome: "Lu",
        servicos: [m.servicoPago, m.servicoLivre],
      }),
    ];
    // 16 horários por profissional (09:00 a 12:00 e 13:00 a 18:00, de 30 em 30 min): 13 por profissional.
    const horarios = [
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "13:00",
      "13:30",
      "14:00",
      "14:30",
      "15:00",
      "15:30",
      "16:00",
      "16:30",
      "17:00",
      "17:30",
    ];
    for (let i = 0; i < 50; i += 1) {
      const profissional = profissionais[i % 4] ?? m.profissional;
      const inicio = sp(DIA, horarios[Math.floor(i / 4)] ?? "09:00");
      const mundo = { ...m, profissional };
      if (i < 20) {
        const r = await semearReserva(a, mundo, {
          inicio,
          telefone: fone(100 + i),
          checkout: true,
        });
        await confirmarComPagamento(a, mundo, r);
      } else {
        await semearConfirmadoLink(a, mundo, inicio, fone(100 + i));
      }
    }

    // O espião conta as consultas antes de desfazer: mockRestore também limpa as chamadas.
    const espiao = vi.spyOn(pg.Client.prototype, "query");
    let lido: Awaited<ReturnType<typeof ag.agendaDoDia>>;
    let consultas = 0;
    try {
      lido = await ag.agendaDoDia(m.empresa, { dia: DIA });
      consultas = espiao.mock.calls.filter((c) =>
        /agendamentos|bloqueios/.test(String(c[0])),
      ).length;
    } finally {
      espiao.mockRestore();
    }
    expect(consultas).toBe(3);
    expect(lido.agendamentos.length).toBe(50);
    expect(lido.agendamentos.filter((x) => x.pagamento !== null).length).toBe(20);
    expect(lido.agendamentos.filter((x) => x.pagamento?.pagamentos.length === 1).length).toBe(20);
  });

  it("E10. dia vazio: 2 consultas (agenda e compromissos), sem a de pagamentos", async () => {
    const m = await mundoPagamento(a);
    const espiao = vi.spyOn(pg.Client.prototype, "query");
    let lido: Awaited<ReturnType<typeof ag.agendaDoDia>>;
    let consultas = 0;
    try {
      lido = await ag.agendaDoDia(m.empresa, { dia: diaDeHoje(9) });
      consultas = espiao.mock.calls.filter((c) =>
        /agendamentos|bloqueios/.test(String(c[0])),
      ).length;
    } finally {
      espiao.mockRestore();
    }
    expect(consultas).toBe(2);
    expect(lido).toEqual({ agendamentos: [], bloqueios: [] });
  });
});

describe("cancelar com visto: a situação vista é comparada com a de agora, antes de gravar", () => {
  it("E13. pago, visto pago: ok; cancelado; o pagamento segue confirmou e não há devolução", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, m, r);
    expect(await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe(
      "ok",
    );
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.map((p) => p.destino)).toEqual(["confirmou"]);
    expect(pagos.filter((p) => p.motivo !== null)).toEqual([]);
  });

  it("E14. proposto, visto aguardando: ok; o pagamento que chega depois é devolvido (reserva cancelada)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
        visto: "aguardando_pagamento",
      }),
    ).toBe("ok");
    expect(await pagar(m, r, "14101")).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
  });

  it("E15. sem visto sobre um pago: acabou_de_pagar; sobre um proposto: situacao_mudou; nada gravado", async () => {
    const pago = await mundoPagamento(a);
    const rp = await semearReserva(a, pago, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, pago, rp);
    const antesPago = await auditoriasDo(pago.empresa, rp.agendamentoId);
    expect(await ag.cancelar(pago.empresa, a.ator, rp.agendamentoId, null)).toBe("acabou_de_pagar");
    expect(await statusDoAgendamento(a, pago.empresa, rp.agendamentoId)).toBe("confirmado");
    expect(await auditoriasDo(pago.empresa, rp.agendamentoId)).toBe(antesPago);

    const proposto = await mundoPagamento(a);
    const rq = await semearReserva(a, proposto, {
      inicio: hora("11:00"),
      telefone: fone(3),
      checkout: true,
    });
    const antesProposto = await auditoriasDo(proposto.empresa, rq.agendamentoId);
    expect(await ag.cancelar(proposto.empresa, a.ator, rq.agendamentoId, null)).toBe(
      "situacao_mudou",
    );
    expect(await statusDoAgendamento(a, proposto.empresa, rq.agendamentoId)).toBe("proposto");
    expect(await auditoriasDo(proposto.empresa, rq.agendamentoId)).toBe(antesProposto);
  });

  it("E12. visto aguardando sobre um que já foi pago: acabou_de_pagar; continua confirmado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, m, r);
    expect(
      await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
        visto: "aguardando_pagamento",
      }),
    ).toBe("acabou_de_pagar");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("E16. visto pago ou aguardando sobre confirmado comum, e pago sobre proposto: situacao_mudou nos três", async () => {
    const comum = await mundoPagamento(a);
    const livre = await semearConfirmadoLink(a, comum, hora("15:00"), fone(4));
    expect(
      await ag.cancelar(comum.empresa, a.ator, livre.agendamentoId, null, { visto: "pago" }),
    ).toBe("situacao_mudou");
    expect(
      await ag.cancelar(comum.empresa, a.ator, livre.agendamentoId, null, {
        visto: "aguardando_pagamento",
      }),
    ).toBe("situacao_mudou");

    const proposto = await semearReserva(a, comum, {
      inicio: hora("11:00"),
      telefone: fone(5),
      checkout: true,
    });
    expect(
      await ag.cancelar(comum.empresa, a.ator, proposto.agendamentoId, null, { visto: "pago" }),
    ).toBe("situacao_mudou");
    expect(await statusDoAgendamento(a, comum.empresa, proposto.agendamentoId)).toBe("proposto");
  });

  it("E17a. pagamento segura a trava; o cancelar (visto aguardando) espera e o pagamento grava: acabou_de_pagar", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const pagamento = segurarLinha(m.empresa, r.agendamentoId, async (tx) => {
      await inserirPagamento(tx, m.empresa, r.cobrancaId, {
        mpPagamento: "17101",
        destino: "confirmou",
        valorCentavos: 8000,
      });
      await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
        r.agendamentoId,
      ]);
    });
    await pagamento.pronta;
    const cancelando = ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
      visto: "aguardando_pagamento",
    });
    await esperarFila(1);
    pagamento.soltar();
    await pagamento.fim;
    expect(await cancelando).toBe("acabou_de_pagar");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("E17b. cancelar entra na fila antes do resolver: ok, e o resolver devolve (reserva cancelada)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const segura = segurarLinha(m.empresa, r.agendamentoId);
    await segura.pronta;
    const cancelando = ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
      visto: "aguardando_pagamento",
    });
    await esperarFila(1);
    const resolvendo = pagar(m, r, "17201");
    await esperarFila(2);
    segura.soltar();
    await segura.fim;
    expect(await cancelando).toBe("ok");
    expect(await resolvendo).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
  });

  it("E17c. 20 rodadas em paralelo: (ok, devolução) ou (acabou_de_pagar, confirmado); nunca cancelado com confirmou; sem erro", async () => {
    const resultados: string[] = [];
    const erros: unknown[] = [];
    for (let i = 0; i < 20; i += 1) {
      const m = await mundoPagamento(a);
      const r = await semearReserva(a, m, {
        inicio: hora("10:00"),
        telefone: fone(200 + i),
        checkout: true,
      });
      const [c, e] = await Promise.allSettled([
        ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
          visto: "aguardando_pagamento",
        }),
        pagar(m, r, String(170_000 + i)),
      ]);
      if (c.status === "rejected") {
        erros.push(c.reason);
      }
      if (e.status === "rejected") {
        erros.push(e.reason);
      }
      if (c.status !== "fulfilled" || e.status !== "fulfilled") continue;
      const status = await statusDoAgendamento(a, m.empresa, r.agendamentoId);
      const destinos = (await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).map(
        (p) => p.destino,
      );
      if (c.value === "ok") {
        expect(e.value).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
        expect(status).toBe("cancelado");
        expect(destinos).toEqual(["devolver"]);
      } else {
        expect(c.value).toBe("acabou_de_pagar");
        expect(e.value).toEqual({ efeito: "confirmado" });
        expect(status).toBe("confirmado");
        expect(destinos).toEqual(["confirmou"]);
      }
      resultados.push(c.value);
    }
    expect(erros.map((x) => String((x as { code?: unknown }).code ?? x))).toEqual([]);
    expect(resultados.length).toBe(20);
  });

  it("E18. pago e remarcado: a linha nova, sem visto, é acabou_de_pagar; com visto pago, ok", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await pagar(m, r, "18101");
    const nova = await ag.remarcar(m.empresa, a.ator, {
      agendamentoId: r.agendamentoId,
      novoInicio: hora("14:00"),
    });
    expect(nova.ok).toBe(true);
    const id = nova.ok ? nova.id : "";
    expect(await ag.cancelar(m.empresa, a.ator, id, null)).toBe("acabou_de_pagar");
    expect(await ag.cancelar(m.empresa, a.ator, id, null, { visto: "pago" })).toBe("ok");
  });

  it("E19. confirmado comum, sem visto: ok", async () => {
    const m = await mundoPagamento(a);
    const livre = await semearConfirmadoLink(a, m, hora("15:00"), fone(6));
    expect(await ag.cancelar(m.empresa, a.ator, livre.agendamentoId, null)).toBe("ok");
  });

  it("E22. empresa B cancela o atendimento da A com visto pago: nao_encontrado", async () => {
    const dona = await mundoPagamento(a);
    const r = await semearReserva(a, dona, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, dona, r);
    const outra = await mundoPagamento(a);
    expect(await ag.cancelar(outra.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe(
      "nao_encontrado",
    );
    expect(await statusDoAgendamento(a, dona.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("E27. visto pago sobre devolvido, devolvido em parte e contestado: ok nos três; pagamentos e devoluções não mudam", async () => {
    const casos: Partial<PagamentoRecebido>[] = [
      { situacao: "refunded" },
      { devolvidoCentavos: 3000 },
      { situacao: "charged_back" },
    ];
    for (const extra of casos) {
      const m = await mundoPagamento(a);
      const r = await semearReserva(a, m, {
        inicio: hora("10:00"),
        telefone: fone(1),
        checkout: true,
      });
      await pagar(m, r, "27101");
      await pagar(m, r, "27101", extra);
      const antes = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
      expect(
        await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" }),
        JSON.stringify(extra),
      ).toBe("ok");
      expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual(antes);
    }
  });

  it("E28. visto errado sobre um já cancelado: ja_alterado; sobre um que já começou ({ agora }): ja_comecou", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
        visto: "aguardando_pagamento",
      }),
    ).toBe("ok");
    expect(await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe(
      "ja_alterado",
    );

    const pago = await mundoPagamento(a);
    const rp = await semearReserva(a, pago, {
      inicio: hora("10:00"),
      telefone: fone(2),
      checkout: true,
    });
    await confirmarComPagamento(a, pago, rp);
    expect(
      await ag.cancelar(pago.empresa, a.ator, rp.agendamentoId, null, {
        visto: "aguardando_pagamento",
        agora: hora("11:00"),
      }),
    ).toBe("ja_comecou");
  });
});

/**
 * E35 (achado 4): em cada leitura, a consulta de pagamentos (a da cadeia de remarcações, `WITH
 * RECURSIVE`) vem depois da do agendamento e é a última que cita tabela do banco. Espião nas
 * consultas do cliente, como o E9: se a ordem se inverte, o teste acusa.
 */
describe("E35. a leitura do pagamento vem depois da do agendamento, nas três funções", () => {
  /** Textos das consultas feitas pelo cliente durante `fazer`, na ordem em que saíram. */
  async function consultasDe(fazer: () => Promise<unknown>): Promise<string[]> {
    const espiao = vi.spyOn(pg.Client.prototype, "query");
    try {
      await fazer();
      return espiao.mock.calls.map((c) => String(c[0]));
    } finally {
      espiao.mockRestore();
    }
  }

  /** O agendamento é a consulta com `JOIN public.servicos` (a `SELECT_AGENDAMENTO`). */
  function conferirOrdem(consultas: readonly string[]): void {
    const iAgendamento = consultas.findIndex((q) => q.includes("JOIN public.servicos s"));
    const iPagamento = consultas.findIndex((q) => q.includes("WITH RECURSIVE cadeia"));
    expect(iAgendamento).toBeGreaterThanOrEqual(0);
    expect(iPagamento).toBeGreaterThan(iAgendamento);
    const comTabela = consultas.filter((q) => /public\./.test(q));
    expect(comTabela.at(-1)).toContain("WITH RECURSIVE cadeia");
  }

  it("E35a. lerAgendamento: o pagamento é lido depois do agendamento e é a última consulta", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const consultas = await consultasDe(() => ag.lerAgendamento(m.empresa, r.agendamentoId));
    conferirOrdem(consultas);
  });

  it("E35b. detalheAgendamento: o pagamento é lido depois do agendamento e do histórico", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:30"), telefone: fone(2) });
    await confirmarComPagamento(a, m, r);
    const consultas = await consultasDe(() => ag.detalheAgendamento(m.empresa, r.agendamentoId));
    conferirOrdem(consultas);
    expect(consultas.findIndex((q) => q.includes("public.auditoria"))).toBeLessThan(
      consultas.findIndex((q) => q.includes("WITH RECURSIVE cadeia")),
    );
  });

  it("E35c. agendaDoDia: o pagamento dos atendimentos é lido depois dos agendamentos e dos bloqueios", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("11:00"), telefone: fone(3) });
    await confirmarComPagamento(a, m, r);
    const consultas = await consultasDe(() => ag.agendaDoDia(m.empresa, { dia: DIA }));
    conferirOrdem(consultas);
    expect(consultas.findIndex((q) => q.includes("public.bloqueios"))).toBeLessThan(
      consultas.findIndex((q) => q.includes("WITH RECURSIVE cadeia")),
    );
  });
});
