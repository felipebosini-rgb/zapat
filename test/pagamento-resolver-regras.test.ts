import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as ag from "../src/db/agenda.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, linkDe, tokenNovo } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  donoQuery,
  mundoPagamento,
  pagamentosDaCobranca,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Regras do resolver que a revisão achou sem teste (correção 1 da PR A, D1 e "também vivos"): o
 * pagamento decidido não muda de situação (T10), a resposta velha de um pagamento contestado ou
 * devolvido não confirma (T7, T8), empresa inativa não confirma reserva vencida (T2), e liberar uma
 * cobrança criando espera a folga (T12). Banco real, pelo `resolver` e `liberar` do módulo.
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

const pg = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const hora = (h: string) => sp(diaDeHoje(5), h);

describe("T10. situação de um pagamento já decidido não muda com resposta velha", () => {
  it("confirmou; depois chega 'rejected' do mesmo pagamento: ja_resolvido, e a situação segue approved", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await pg().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "10001"))).toEqual({
      efeito: "confirmado",
    });
    expect(
      await pg().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "10001", 8000, { situacao: "rejected" }),
      ),
    ).toEqual({ efeito: "ja_resolvido" });
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos).toHaveLength(1);
    expect(pagos[0]).toMatchObject({ situacao: "approved", destino: "confirmou" });
  });
});

describe("T7 e T8. resposta velha de pagamento contestado ou devolvido em parte não confirma (regra g)", () => {
  it("T7: contestado (charged_back) e depois 'aprovado' de novo: registrado, sem confirmar", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await pg().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "70001", 8000, { situacao: "charged_back" }),
      ),
    ).toEqual({ efeito: "registrado" });
    expect(await pg().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "70001"))).toEqual({
      efeito: "registrado",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.map((p) => p.destino)).toEqual(["nenhum"]);
  });

  it("T8: devolvido em parte (gravado antes) e depois a resposta sem devolução: registrado, sem confirmar", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await pg().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "80001", 8000, { devolvidoCentavos: 1000 }),
      ),
    ).toEqual({ efeito: "registrado" });
    expect(await pg().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "80001"))).toEqual({
      efeito: "registrado",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos[0]).toMatchObject({ destino: "nenhum", devolvido_centavos: 1000 });
  });
});

describe("T2. empresa inativa: pagamento atrasado não confirma a reserva que expirou", () => {
  it("expirado + empresa desativada: devolve (horario_ocupado), e o atendimento fica expirado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    expect(await pg().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [m.empresa]),
    );
    expect(await pg().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2001"))).toEqual({
      efeito: "devolver",
      motivo: "horario_ocupado",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
  });
});

describe("T12. liberar uma cobrança criando espera a folga (ou acaba a reserva e libera)", () => {
  it("criando com a reserva acabada há 10 s: liberado (não espera a folga, a reserva já acabou); com a reserva ainda valendo: ainda não", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    // Reserva acabada há 10 s: a conta de criando libera sem a folga, só depois do fim da reserva.
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 15 * 60_000),
      reservaAte: new Date(agora - 10_000),
    });
    expect(await pg().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    const outra = await semearReserva(a, m, {
      inicio: hora("11:00"),
      telefone: fone(2),
      criadaEm: new Date(agora - 15 * 60_000),
      reservaAte: new Date(agora + 10 * 60_000),
    });
    expect(await pg().liberar(m.empresa, outra.agendamentoId)).toBe("ainda_nao");
  });
});

describe("L5. 'pago' na gestão só com o atendimento confirmado", () => {
  it("paga e depois cancelada: pago verdadeiro enquanto confirmado, falso depois de cancelado", async () => {
    const m = await mundoPagamento(a);
    const link = linkDe(a, undefined, true);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await pg().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "50001"))).toEqual({
      efeito: "confirmado",
    });
    expect(await link.gestaoPorToken(m.empresa, r.token, true)).toMatchObject({
      estado: "ativo",
      pago: true,
    });
    expect(await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe(
      "ok",
    );
    expect(await link.gestaoPorToken(m.empresa, r.token, true)).toMatchObject({
      estado: "cancelado",
      pago: false,
    });
  });
});

describe("L7. duplo clique depois de confirmado não devolve a cobrança", () => {
  it("mesmo token: antes de pagar, a cobrança; depois de pago, repetido sem cobrança", async () => {
    const m = await mundoPagamento(a);
    const link = linkDe(a, undefined, true);
    const token = tokenNovo();
    const pedido = {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: hora("14:00"),
      nome: "Duplo clique",
      telefone: fone(3),
    };
    const primeiro = await link.marcarPeloLink(m.empresa, pedido, token);
    expect(primeiro).toMatchObject({ ok: true, repetido: false });
    const cobranca = await donoQuery<{ id: string; referencia: string }>(
      a,
      "SELECT id, referencia FROM public.cobrancas WHERE empresa_id = $1",
      [m.empresa],
      m.empresa,
    );
    const { id: cobrancaId, referencia } = cobranca[0] ?? { id: "", referencia: "" };
    // Antes de pagar, o duplo clique ainda recebe a cobrança da reserva.
    expect(await link.marcarPeloLink(m.empresa, pedido, token)).toMatchObject({
      ok: true,
      repetido: true,
      pagamento: { cobrancaId },
    });
    expect(await pg().resolver(m.empresa, cobrancaId, aprovado(referencia, "50002"))).toEqual({
      efeito: "confirmado",
    });
    // Depois de pago, o mesmo clique não devolve cobrança nenhuma.
    expect(await link.marcarPeloLink(m.empresa, pedido, token)).toMatchObject({
      ok: true,
      repetido: true,
      pagamento: null,
    });
  });
});
