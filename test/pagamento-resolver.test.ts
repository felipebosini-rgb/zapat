import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarBloqueio } from "../src/db/agenda.ts";
import type { Transacao } from "../src/db/com-empresa.ts";
import { criarPagamentos, ErroPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import {
  agendamentosDe,
  fone,
  type LinkDeTeste,
  linkDe,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
  donoQuery,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  RECEBEDOR_TESTE,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Resolver, liberar e o checkout no banco (fatia B1, PR A, etapa 2a): as regras a–m, o "sem voltar
 * atrás", a liberação em cada combinação, o endereço gravado ou desfeito, e o isolamento entre
 * empresas. Banco de verdade; o MP é simulado pelo que `aprovado()` informa.
 */

let a: Ambiente;
let linkCobra: LinkDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  linkCobra = linkDe(a, undefined, true);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const DIA = diaDeHoje(3);

/** Uma reserva paga recém-criada (proposto, cobrança criando) no horário de teste. */
async function reserva(m: Mundo, hora = "10:00", telefone = fone(1)): Promise<Reserva> {
  return semearReserva(a, m, { inicio: sp(DIA, hora), telefone });
}

/** Uma reserva vencida (a cobrança com endereço, ou sem), já liberada: expirado. */
async function reservaExpirada(m: Mundo, checkout: boolean, hora = "10:00"): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(DIA, hora),
    telefone: fone(9),
    checkout,
    ...vencida(),
  });
  expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  return r;
}

const estadoDaCobranca = async (m: Mundo, cobrancaId: string) =>
  (
    await donoQuery<{ estado: string }>(
      a,
      "SELECT estado FROM public.cobrancas WHERE id = $1",
      [cobrancaId],
      m.empresa,
    )
  )[0]?.estado;

describe("PG11. pago na hora", () => {
  it("confirmado; 1 pagamento confirou; 0 devoluções; cobrança paga", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "11"),
    );
    expect(efeito).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("paga");
    const pags = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pags).toHaveLength(1);
    expect(pags[0]?.destino).toBe("confirmou");
    expect(pags.filter((p) => p.destino === "devolver")).toHaveLength(0);
  });
});

describe("PG12 e PG13. paralelismo do mesmo pagamento e de dois pagamentos", () => {
  it("PG12: o mesmo pagamento dez vezes em paralelo: 1 confirmado, 9 já resolvidos, 0 devoluções", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const rs = await Promise.all(
      Array.from({ length: 10 }, () =>
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "12")),
      ),
    );
    expect(rs.filter((x) => x.efeito === "confirmado")).toHaveLength(1);
    expect(rs.filter((x) => x.efeito === "ja_resolvido")).toHaveLength(9);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
    const devolucoes = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.devolucoes",
      [],
      m.empresa,
    );
    expect(devolucoes[0]?.n).toBe(0);
  });

  it("PG13: dois pagamentos aprovados da mesma cobrança em paralelo: 1 confirou, 1 devolução pagamento_repetido", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const rs = await Promise.all([
      pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "1301")),
      pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "1302")),
    ]);
    expect(rs.filter((x) => x.efeito === "confirmado")).toHaveLength(1);
    expect(rs).toContainEqual({ efeito: "devolver", motivo: "pagamento_repetido" });
    const pags = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pags.filter((p) => p.destino === "confirmou")).toHaveLength(1);
    expect(pags.filter((p) => p.motivo === "pagamento_repetido")).toHaveLength(1);
  });
});

describe("PG14 a PG17 e PG31. pagamento depois da reserva", () => {
  it("PG14: venceu, ninguém ocupou, pagou: volta a confirmado", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaExpirada(m, true);
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "14"),
    );
    expect(efeito).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("paga");
  });

  it("PG15: venceu, outro cliente marcou o horário, pagou: devolução horario_ocupado; o outro intacto", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaExpirada(m, true);
    const outro = await semearConfirmadoLink(a, m, sp(DIA, "10:00"), fone(2));
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "15"),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "horario_ocupado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await statusDoAgendamento(a, m.empresa, outro.agendamentoId)).toBe("confirmado");
    const pags = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pags[0]).toMatchObject({
      destino: "devolver",
      motivo: "horario_ocupado",
      devolucao_estado: "pendente",
    });
  });

  it("PG17: venceu, o dono criou um compromisso no horário, pagou: devolução", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaExpirada(m, true);
    const bloqueio = await criarBloqueio(m.empresa, a.ator, {
      profissionalId: m.profissional,
      quando: { tipo: "instantes", inicio: sp(DIA, "10:00"), fim: sp(DIA, "10:30") },
      titulo: "Compromisso do dono",
    });
    expect(bloqueio.ok).toBe(true);
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "17"),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "horario_ocupado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
  });

  it("PG31: o horário já começou quando o pagamento chega: devolução", async () => {
    const m = await mundoPagamento(a);
    const ontem = diaDeHoje(-1);
    const r = await semearReserva(a, m, {
      inicio: sp(ontem, "10:00"),
      telefone: fone(3),
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "31"),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "horario_ocupado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
  });
});

describe("PG32. a volta do horário não exige a antecedência de novo", () => {
  it("reservado com antecedência atendida, a empresa sobe a antecedência, pagou depois: confirmado", async () => {
    const m = await mundoPagamento(a);
    const amanha = diaDeHoje(1);
    const r = await semearReserva(a, m, {
      inicio: sp(amanha, "10:00"),
      telefone: fone(4),
      ...vencida(),
    });
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET antecedencia_min = 10080 WHERE id = $1", [m.empresa]),
    );
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    // O horário fica dentro da nova antecedência (7 dias) e, mesmo assim, a volta confirma.
    expect(sp(amanha, "10:00").getTime()).toBeLessThan(Date.now() + 10_080 * 60_000);
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "32"),
    );
    expect(efeito).toEqual({ efeito: "confirmado" });
  });
});

describe("PG37. segundo pagamento depois de remarcar", () => {
  it("devolução pagamento_repetido; o novo agendamento segue confirmado", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "3701"));
    const novoToken = tokenNovo();
    const remarcado = await linkCobra.remarcarPeloLink(
      m.empresa,
      r.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "14:00") },
      novoToken,
    );
    expect(remarcado?.ok).toBe(true);
    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "3702"),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "pagamento_repetido" });
    const ags = await agendamentosDe(a, m.empresa);
    const novo = ags.find((x) => x.status === "confirmado");
    expect(novo?.inicio.getTime()).toBe(sp(DIA, "14:00").getTime());
  });
});

describe("as regras a–m da tabela", () => {
  it("a. não é desta cobrança (referência, conta ou ambiente): ignorado, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const errados = [
      aprovado("OUTRAREFERENCIA22", "2101"),
      aprovado(r.referencia, "2102", 8000, { recebedor: "999999" }),
      aprovado(r.referencia, "2103", 8000, { ambiente: "teste" }),
    ];
    const efeitos = [];
    for (const e of errados) {
      efeitos.push(await pagamentos().resolver(m.empresa, r.cobrancaId, e));
    }
    expect(efeitos).toEqual([
      { efeito: "ignorado", codigo: "referencia" },
      { efeito: "ignorado", codigo: "recebedor" },
      { efeito: "ignorado", codigo: "ambiente" },
    ]);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(0);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("b. o mesmo pagamento do MP já está em outra cobrança: ignorado outra_cobranca", async () => {
    const m = await mundoPagamento(a);
    const r1 = await reserva(m, "10:00", fone(1));
    const r2 = await reserva(m, "11:00", fone(2));
    expect(
      await pagamentos().resolver(m.empresa, r1.cobrancaId, aprovado(r1.referencia, "2001")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(
      await pagamentos().resolver(m.empresa, r2.cobrancaId, aprovado(r2.referencia, "2001")),
    ).toEqual({
      efeito: "ignorado",
      codigo: "outra_cobranca",
    });
    expect(await pagamentosDaCobranca(a, m.empresa, r2.cobrancaId)).toHaveLength(0);
    expect(await statusDoAgendamento(a, m.empresa, r2.agendamentoId)).toBe("proposto");
  });

  it("c. linha que já tem destino: ja_resolvido, e a situação só atualiza sem voltar atrás", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2002"));
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2002")),
    ).toEqual({
      efeito: "ja_resolvido",
    });
    expect(
      await pagamentos().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "2002", 8000, { situacao: "refunded" }),
      ),
    ).toEqual({ efeito: "ja_resolvido" });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ destino: "confirmou", situacao: "refunded" });
  });

  it("d. recusado ou cancelado: ignorado nao_aprovado; uma linha existente grava a nova situação", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "2003", 8000, { situacao: "rejected" }),
      ),
    ).toEqual({ efeito: "ignorado", codigo: "nao_aprovado" });
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(0);

    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2004", 8000, { situacao: "pending" }),
    );
    expect(
      await pagamentos().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "2004", 8000, { situacao: "cancelled" }),
      ),
    ).toEqual({ efeito: "ignorado", codigo: "nao_aprovado" });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "cancelled", destino: "nenhum" });
  });

  it("e. pendente: aguardando; depois aprovado confirma a mesma linha", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "2005", 8000, { situacao: "pending" }),
      ),
    ).toEqual({ efeito: "aguardando" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2005")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
  });

  it("f. estornado: registrado, sem confirmar nem devolver", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "2006", 8000, { situacao: "refunded" }),
      ),
    ).toEqual({ efeito: "registrado" });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "refunded", destino: "nenhum" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("g. resposta velha 'aprovado' de um pagamento já estornado: registrado, sem confirmar", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2007", 8000, { situacao: "refunded" }),
    );
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2007")),
    ).toEqual({
      efeito: "registrado",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("h. valor diferente do cobrado: devolução valor_diferente pelo valor do pagamento", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2008", 7999)),
    ).toEqual({
      efeito: "devolver",
      motivo: "valor_diferente",
    });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({
      destino: "devolver",
      valor_centavos: 7999,
      motivo: "valor_diferente",
      devolucao_estado: "pendente",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("i. já há outro pagamento confirmado: devolução pagamento_repetido", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2009")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2010")),
    ).toEqual({
      efeito: "devolver",
      motivo: "pagamento_repetido",
    });
  });

  it("j. reserva cancelada: devolução reserva_cancelada", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(await linkCobra.cancelarPeloLink(m.empresa, r.token)).toBe("ok");
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2011")),
    ).toEqual({
      efeito: "devolver",
      motivo: "reserva_cancelada",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });
});

describe("sem voltar atrás", () => {
  it("com destino nenhum, cada situação recebida é gravada (a última vence), inclusive cancelada", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2012", 8000, { situacao: "pending" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2012", 8000, { situacao: "in_process" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2012", 8000, { situacao: "authorized" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2012", 8000, { situacao: "cancelled" }),
    );
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "cancelled", destino: "nenhum" });
  });

  it("pending que vira cancelled ou rejected é gravado (a conferência não consulta para sempre)", async () => {
    const m = await mundoPagamento(a);
    const r1 = await reserva(m, "10:00", fone(1));
    await pagamentos().resolver(
      m.empresa,
      r1.cobrancaId,
      aprovado(r1.referencia, "2013", 8000, { situacao: "pending" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r1.cobrancaId,
      aprovado(r1.referencia, "2013", 8000, { situacao: "cancelled" }),
    );
    const [p1] = await pagamentosDaCobranca(a, m.empresa, r1.cobrancaId);
    expect(p1).toMatchObject({ situacao: "cancelled", destino: "nenhum" });

    const r2 = await reserva(m, "11:00", fone(2));
    await pagamentos().resolver(
      m.empresa,
      r2.cobrancaId,
      aprovado(r2.referencia, "2014", 8000, { situacao: "pending" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r2.cobrancaId,
      aprovado(r2.referencia, "2014", 8000, { situacao: "rejected" }),
    );
    const [p2] = await pagamentosDaCobranca(a, m.empresa, r2.cobrancaId);
    expect(p2).toMatchObject({ situacao: "rejected", destino: "nenhum" });
  });

  it("in_process que vira pending é gravado", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2015", 8000, { situacao: "in_process" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2015", 8000, { situacao: "pending" }),
    );
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "pending", destino: "nenhum" });
  });

  it("refunded nunca vira cancelled, mesmo com destino nenhum", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2016", 8000, { situacao: "refunded" }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2016", 8000, { situacao: "cancelled" }),
    );
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "refunded", destino: "nenhum" });
  });

  it("com destino confirmou, cancelled não muda a situação gravada", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2017")),
    ).toEqual({ efeito: "confirmado" });
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2017", 8000, { situacao: "cancelled" }),
    );
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ situacao: "approved", destino: "confirmou" });
  });

  it("estornado nunca sai do estado: aprovado depois de estornado não confirma nem muda", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2013", 8000, { situacao: "refunded" }),
    );
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2013")),
    ).toEqual({
      efeito: "registrado",
    });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p?.situacao).toBe("refunded");
  });

  it("devolvido só sobe, e taxa e líquido só mudam se vierem não nulos", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2014", 8000, { taxaCentavos: 300, liquidoCentavos: 7700 }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2014", 8000, { devolvidoCentavos: 1000 }),
    );
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2014", 8000, { devolvidoCentavos: 500 }),
    );
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    const linha = await donoQuery<{
      devolvido_centavos: number;
      taxa_centavos: number;
      liquido_centavos: number;
    }>(
      a,
      "SELECT devolvido_centavos, taxa_centavos, liquido_centavos FROM public.pagamentos WHERE mp_pagamento = '2014'",
      [],
      m.empresa,
    );
    expect(p?.destino).toBe("confirmou");
    expect(linha[0]).toEqual({
      devolvido_centavos: 1000,
      taxa_centavos: 300,
      liquido_centavos: 7700,
    });
  });

  it("valor de um pagamento já gravado não muda: dado incoerente", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "2015", 8000, { situacao: "pending" }),
    );
    await expect(
      pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2015", 9000)),
    ).rejects.toMatchObject({ codigo: "dado_incoerente" });
    await expect(
      pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2015", 9000)),
    ).rejects.toBeInstanceOf(ErroPagamentos);
  });
});

describe("liberar, em cada combinação", () => {
  it("pagamento que não existe, ou reserva que já não é proposto: nada_a_fazer", async () => {
    const m = await mundoPagamento(a);
    expect(await pagamentos().liberar(m.empresa, randomUUID())).toBe("nada_a_fazer");
    const r = await reserva(m);
    await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "2016"));
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("nada_a_fazer");
  });

  it("proposto dentro da reserva: ainda_nao, nada muda", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("ainda_nao");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("criando");
  });

  it("vencida e criando: liberado; o horário expira e a cobrança encerra", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("encerrada");
  });

  it("aguardando, vencida há menos de 60 s e sem consulta: ainda_nao", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 10_000),
      checkout: true,
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("ainda_nao");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("aguardando, vencida há mais de 60 s (folga): liberado, e a cobrança segue aguardando", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaExpirada(m, true);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("aguardando");
  });

  it("aguardando, com consulta depois do fim da reserva: liberado sem esperar a folga", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 10_000),
      checkout: true,
    });
    await comoDonoAtor(a.dono, m.empresa, ATOR_PAGAMENTO, (c) =>
      c.query("UPDATE public.cobrancas SET consultada_em = now() WHERE id = $1", [r.cobrancaId]),
    );
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  });

  it("de outra empresa: nada_a_fazer, e o horário da dona segue proposto", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const outra = await semearEmpresa(a);
    expect(await pagamentos().liberar(outra, r.agendamentoId)).toBe("nada_a_fazer");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("aguardando, vencida há 90 s (passou da folga de 60 s): liberado", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 90_000),
      checkout: true,
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  });

  it("aguardando, vencida há 30 s (dentro da folga): ainda_nao", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 30_000),
      checkout: true,
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("ainda_nao");
  });

  it("aguardando, consulta exatamente no fim da reserva: conta como consulta depois (liberado)", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 10_000),
      checkout: true,
    });
    await comoDonoAtor(a.dono, m.empresa, ATOR_PAGAMENTO, (c) =>
      c.query("UPDATE public.cobrancas SET consultada_em = reserva_ate WHERE id = $1", [
        r.cobrancaId,
      ]),
    );
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  });

  it("aguardando, consulta 1 ms antes do fim da reserva (folga não passou): ainda_nao", async () => {
    const m = await mundoPagamento(a);
    const agora = Date.now();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      criadaEm: new Date(agora - 30 * 60_000),
      reservaAte: new Date(agora - 10_000),
      checkout: true,
    });
    await comoDonoAtor(a.dono, m.empresa, ATOR_PAGAMENTO, (c) =>
      c.query(
        "UPDATE public.cobrancas SET consultada_em = reserva_ate - interval '1 millisecond' WHERE id = $1",
        [r.cobrancaId],
      ),
    );
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("ainda_nao");
  });
});

describe("o endereço do checkout, gravado ou desfeito", () => {
  const URL = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=x";

  it("gravar: só com criando e proposto; a conferência começa em 1 minuto", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "x", url: URL })).toBe(
      true,
    );
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("aguardando");
    expect(await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "y", url: URL })).toBe(
      false,
    );
  });

  it("gravar: endereço que não é https, muito longo ou sem id: false, sem gravar", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const longo = `https://x.test/${"a".repeat(2000)}`;
    for (const c of [
      { id: "x", url: "http://www.mercadopago.com.br/x" },
      { id: "x", url: longo },
      { id: "", url: URL },
    ]) {
      expect(await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, c)).toBe(false);
    }
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("criando");
  });

  it("gravar: se a reserva já não é proposto, encerra a cobrança e devolve false", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await linkCobra.cancelarPeloLink(m.empresa, r.token);
    expect(await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "x", url: URL })).toBe(
      false,
    );
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("encerrada");
  });

  it("gravar: cobrança que já não está criando (aguardando, encerrada) não muda", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "x", url: URL });
    expect(await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "z", url: URL })).toBe(
      false,
    );
    const linha = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(linha?.checkout_url).toBe(URL);
  });

  it("desistir: proposto vira expirado e a cobrança encerra", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    expect(await pagamentos().desistirDoCheckout(m.empresa, r.cobrancaId)).toBe(true);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("encerrada");
  });

  it("desistir: se a reserva já não era proposto, só encerra a cobrança", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await linkCobra.cancelarPeloLink(m.empresa, r.token);
    expect(await pagamentos().desistirDoCheckout(m.empresa, r.cobrancaId)).toBe(true);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
    expect(await estadoDaCobranca(m, r.cobrancaId)).toBe("encerrada");
  });

  it("desistir: cobrança que já tem endereço (aguardando) não muda: false", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "x", url: URL });
    expect(await pagamentos().desistirDoCheckout(m.empresa, r.cobrancaId)).toBe(false);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("dadosDoCheckout: só com criando e proposto, e só o que o checkout precisa", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const dados = await pagamentos().dadosDoCheckout(m.empresa, r.cobrancaId);
    expect(dados).not.toBeNull();
    expect(Object.keys(dados ?? {}).sort()).toEqual(
      [
        "ambiente",
        "conexaoId",
        "cobrancaId",
        "criadoEm",
        "mpUsuario",
        "referencia",
        "reservaAte",
        "servicoNome",
        "valorCentavos",
      ].sort(),
    );
    expect(dados).toMatchObject({
      valorCentavos: 8000,
      mpUsuario: RECEBEDOR_TESTE,
      referencia: r.referencia,
    });
    await pagamentos().gravarCheckout(m.empresa, r.cobrancaId, { id: "x", url: URL });
    expect(await pagamentos().dadosDoCheckout(m.empresa, r.cobrancaId)).toBeNull();
  });
});

describe("isolamento entre empresas", () => {
  it("a empresa B não enxerga nada da A: nao_encontrada, nada_a_fazer, null e false", async () => {
    const m = await mundoPagamento(a);
    const r = await reserva(m);
    const outra: EmpresaId = await semearEmpresa(a);
    expect(
      await pagamentos().resolver(outra, r.cobrancaId, aprovado(r.referencia, "2017")),
    ).toEqual({
      efeito: "nao_encontrada",
    });
    expect(await pagamentos().liberar(outra, r.agendamentoId)).toBe("nada_a_fazer");
    expect(await pagamentos().dadosDoCheckout(outra, r.cobrancaId)).toBeNull();
    expect(
      await pagamentos().gravarCheckout(outra, r.cobrancaId, { id: "x", url: "https://x.test/a" }),
    ).toBe(false);
    expect(await pagamentos().desistirDoCheckout(outra, r.cobrancaId)).toBe(false);
    // Nada mudou na empresa dona.
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(0);
  });
});

describe("PG38. erro do banco ao confirmar a reserva liberada: 23514 é defeito, 23P01 é horário", () => {
  /**
   * Um `comEmpresa` que simula o banco recusando o UPDATE que confirma o agendamento com o código dado.
   * O resto da transação passa como está (o SAVEPOINT e o pagamento gravado antes do UPDATE).
   */
  function comFalhaNoAgendamento(codigo: string) {
    return criarPagamentos({
      comEmpresa: (empresa, fn, opcoes) =>
        a.comEmpresa(
          empresa,
          (tx) =>
            fn({
              query: (texto: string, valores?: readonly unknown[]) => {
                if (texto.includes("UPDATE public.agendamentos SET status = 'confirmado'")) {
                  return Promise.reject(Object.assign(new Error("simulado"), { code: codigo }));
                }
                return tx.query(texto, valores);
              },
            } as unknown as Transacao),
          opcoes,
        ),
    });
  }

  /** Reserva vencida e liberada (expirado), com o endereço de pagamento: o caminho do pagamento tardio. */
  async function liberadaComEndereco(m: Mundo) {
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    return r;
  }

  it("23514 no UPDATE do agendamento: erro_interno, nada gravado, e a tentativa seguinte confirma", async () => {
    const m = await mundoPagamento(a);
    const r = await liberadaComEndereco(m);
    const antes = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    const erro = await comFalhaNoAgendamento("23514")
      .resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "81001"))
      .catch((x: unknown) => x);
    expect(erro).toBeInstanceOf(ErroPagamentos);
    expect((erro as ErroPagamentos).codigo).toBe("erro_interno");
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual([]);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId)).toEqual(antes);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "81001")),
    ).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("23P01 no mesmo UPDATE: é horário ocupado, a devolução é gravada e o agendamento segue expirado", async () => {
    const m = await mundoPagamento(a);
    const r = await liberadaComEndereco(m);
    expect(
      await comFalhaNoAgendamento("23P01").resolver(
        m.empresa,
        r.cobrancaId,
        aprovado(r.referencia, "81002"),
      ),
    ).toEqual({ efeito: "devolver", motivo: "horario_ocupado" });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toMatchObject([
      {
        destino: "devolver",
        situacao: "approved",
        motivo: "horario_ocupado",
        devolucao_estado: "pendente",
      },
    ]);
  });
});
