import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { ContextoConversa } from "../src/dominio/secretaria.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  semearConfirmadoLink,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
} from "./ajudantes/secretaria.ts";

/**
 * Leituras da agenda para a guarda de pagamento e para o aviso das reservas (B1, PR C2, correção 1): as
 * reservas que ligam a guarda, os atendimentos que não entram nela, e a outra reserva que morreu (vale só
 * este link). Banco de verdade: cada teste semeia o que a leitura precisa ver.
 */

let a: Ambiente;
let s: Secretaria;
let agendaCobra: SecretariaAgenda;

beforeAll(async () => {
  a = await abrirAmbiente(12);
  s = secretariaDe(a);
  agendaCobra = s.agenda;
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);

async function conversaDe(m: Mundo, n: number): Promise<ContextoConversa> {
  const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });
  return ctxDe(c);
}

/** Cancela uma reserva como o banco a grava (sem pagamento). */
async function cancelar(m: Mundo, agendamentoId: string): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
        agendamentoId,
      ]),
    { atorId: a.ator },
  );
}

describe("reservasSemPagamento: as reservas que ligam a guarda", () => {
  it("sem reserva, a lista é vazia", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([]);
  });

  it("uma aguardando: entra com a situação e o dia e a hora do atendimento", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(5), checkout: true });

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "aguardando", dia: DIA, hora: "10:00" },
    ]);
  });

  it("uma em análise (abrindo, sem endereço ainda) também liga a guarda", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(5) });

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "abrindo", dia: DIA, hora: "10:00" },
    ]);
  });

  it("aguardando antiga e paga mais nova: a paga não entra (ela está confirmada), a aguardando segue ligando a guarda", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 60_000),
    });
    await semearConfirmadoLink(a, m, sp(DIA, "15:00"), fone(5));

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "aguardando", dia: DIA, hora: "11:00" },
    ]);
  });

  it("vencida de mais de 24 h não liga a guarda; vencida de hoje liga, se nenhum atendimento foi criado depois dela", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 20 * 86400_000),
      reservaAte: new Date(Date.now() - 20 * 86400_000 + 15 * 60_000),
    });
    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([]);

    await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(5),
      checkout: true,
      ...vencida(),
    });
    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "vencida", dia: DIA, hora: "15:00" },
    ]);
  });

  it("vencida de hoje não liga a guarda depois de um atendimento confirmado criado depois dela", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(5),
      checkout: true,
      ...vencida(),
    });
    await semearConfirmadoLink(a, m, sp(DIA, "16:00"), fone(5));

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([]);
  });

  it("devolvida de hoje liga a guarda, com a situação devolvida", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(5),
      ...vencida(),
    });
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          situacao: "approved",
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'horario_ocupado', $3)`,
          [m.empresa, pagamentoId, 8000],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'expirado' WHERE id = $1", [
          r.agendamentoId,
        ]),
      { atorId: ATOR_PAGAMENTO },
    );

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "devolvida", dia: DIA, hora: "15:00" },
    ]);
  });

  it("cancelada sem pagamento não liga a guarda, e a lista vem da mais nova para a mais antiga", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    const antiga = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 3 * 60_000),
    });
    await cancelar(m, antiga.agendamentoId);
    await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(5), checkout: true });
    await semearReserva(a, m, { inicio: sp(DIA, "15:00"), telefone: fone(5), checkout: true });

    expect(await agendaCobra.reservasSemPagamento(ctx)).toEqual([
      { situacao: "aguardando", dia: DIA, hora: "15:00" },
      { situacao: "aguardando", dia: DIA, hora: "11:00" },
    ]);
  });
});

describe("temOutraReservaMorta: outra reserva que venceu ou foi cancelada sem pagamento (24 h)", () => {
  it("sem outra reserva, é falso; a própria reserva não conta", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
    });

    expect(await agendaCobra.temOutraReservaMorta(ctx, r.cobrancaId)).toBe(false);
  });

  it("outra cancelada sem pagamento (hoje) conta", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    const cancelada = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
    });
    await cancelar(m, cancelada.agendamentoId);
    const nova = await semearReserva(a, m, {
      inicio: sp(DIA, "16:00"),
      telefone: fone(5),
      checkout: true,
    });

    expect(await agendaCobra.temOutraReservaMorta(ctx, nova.cobrancaId)).toBe(true);
  });

  it("a vencida há 20 dias não conta (fora da janela de 24 h)", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 20 * 86400_000),
      reservaAte: new Date(Date.now() - 20 * 86400_000 + 15 * 60_000),
    });
    const nova = await semearReserva(a, m, {
      inicio: sp(DIA, "16:00"),
      telefone: fone(5),
      checkout: true,
    });

    expect(await agendaCobra.temOutraReservaMorta(ctx, nova.cobrancaId)).toBe(false);
  });

  it("outra vencida de hoje (com endereço) conta", async () => {
    const m = await mundoPagamento(a);
    const ctx = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
      ...vencida(),
    });
    const nova = await semearReserva(a, m, {
      inicio: sp(DIA, "16:00"),
      telefone: fone(5),
      checkout: true,
    });

    expect(await agendaCobra.temOutraReservaMorta(ctx, nova.cobrancaId)).toBe(true);
  });
});
