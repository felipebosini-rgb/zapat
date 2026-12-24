import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPagamentos } from "../src/db/pagamentos.ts";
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
  aprovado,
  cobrancaDoAgendamento,
  confirmarComPagamento,
  expirarPeloPagamento,
  mundoPagamento,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * "Desisti" e "remarcar" de reserva ainda não paga, pela secretária (fatia B1, PR C, C1 etapa 2).
 * Desistir de `proposto` não tem prazo nem devolução; a cobrança não é tocada; o dinheiro que chegar
 * depois volta como `reserva_cancelada`. Remarcar `proposto` recusa com `aguardando_pagamento`.
 * Banco de verdade.
 */

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

describe("R2-3 e C1-9. 'desisti' de reserva do link, pela secretária", () => {
  it("cancelado; a cobrança não muda; Pix depois volta como reserva_cancelada", async () => {
    const m = await mundoPagamento(a);
    const reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const proposta = await s.agenda.proporCancelamento(
      ctxDe(c),
      await vezDe(s, c),
      reserva.agendamentoId,
      1,
    );
    expect(proposta.ok).toBe(true);
    if (!proposta.ok) {
      return;
    }
    const r = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), proposta.propostaId);
    expect(r.ok && r.tipo).toBe("cancelar");
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("cancelado");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, reserva.agendamentoId);
    expect(cobranca?.estado).toBe("aguardando");
    expect(cobranca?.valor_centavos).toBe(8000);

    const pix = await pagamentos().resolver(
      m.empresa,
      reserva.cobrancaId,
      aprovado(reserva.referencia, "700001"),
    );
    expect(pix).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
  });
});

describe("C1-10 (sequencial). 'desisti' e pagamento: quem chegou primeiro vale", () => {
  it("pago entre a proposta e o 'desisti': pago_fale_com_a_empresa, e o agendamento segue confirmado", async () => {
    const m = await mundoPagamento(a);
    const reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const proposta = await s.agenda.proporCancelamento(
      ctxDe(c),
      await vezDe(s, c),
      reserva.agendamentoId,
      1,
    );
    expect(proposta.ok).toBe(true);
    if (!proposta.ok) {
      return;
    }
    await confirmarComPagamento(a, m, reserva);
    const r = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), proposta.propostaId);
    expect(r).toEqual({ ok: false, motivo: "pago_fale_com_a_empresa" });
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("confirmado");
  });

  it("a reserva venceu e foi liberada entre a proposta e o 'desisti': ja_alterado", async () => {
    const m = await mundoPagamento(a);
    const reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const proposta = await s.agenda.proporCancelamento(
      ctxDe(c),
      await vezDe(s, c),
      reserva.agendamentoId,
      1,
    );
    expect(proposta.ok).toBe(true);
    if (!proposta.ok) {
      return;
    }
    await expirarPeloPagamento(a, m, reserva.agendamentoId);
    const r = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), proposta.propostaId);
    expect(r).toEqual({ ok: false, motivo: "ja_alterado" });
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("expirado");
  });
});

describe("C1-11. remarcar reserva que ainda não foi paga", () => {
  it("proposto: aguardando_pagamento, e nada é proposto", async () => {
    const m = await mundoPagamento(a);
    const reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const r = await s.agenda.proporRemarcacao(
      ctxDe(c),
      await vezDe(s, c),
      reserva.agendamentoId,
      { inicio: sp(DIA, "13:00") },
      1,
    );
    expect(r).toEqual({ ok: false, motivo: "aguardando_pagamento" });
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("proposto");
  });
});
