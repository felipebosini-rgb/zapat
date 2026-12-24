import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarSecretariaAgenda, type PagamentoDaReserva } from "../src/db/secretaria-agenda.ts";
import type { Conversa } from "../src/db/secretaria-conversas.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  aprovado,
  confirmarComPagamento,
  expirarPeloPagamento,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  contar,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * PG62 completo: o "sim" repetido de uma proposta de serviço pago lê a situação do momento, uma linha
 * da tabela do plano (§3.4) por teste, com a mesma referência, 1 reserva raiz e 1 cobrança. Nenhuma
 * linha grava nada na leitura. Banco de verdade; o estado de cada linha é levado por SQL ou pelas
 * transições reais (o que a tabela não alcança por fluxo: prazo passado e as devoluções).
 */

let a: Ambiente;
let s: Secretaria;
/** A secretária com a opção de cobrança (conta de produção). */
let sCobra: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
  sCobra = {
    ...s,
    agenda: criarSecretariaAgenda({
      comEmpresa: a.comEmpresa,
      cofre: obterCofre(),
      cobranca: { ambiente: "producao" },
    }),
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const NOME = "Maria da Silva";
const VALOR = 8000;

/** A reserva que o "sim" criou: proposta confirmada, agendamento `proposto` e cobrança `criando`. */
interface Reserva {
  readonly m: Mundo;
  readonly c: Conversa;
  readonly propostaId: string;
  readonly agendamentoId: string;
  readonly cobrancaId: string;
  readonly referencia: string;
}

async function conversaReal(m: Mundo): Promise<Conversa> {
  return abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
}

/** Propõe e confirma o serviço pago às 10:00 com a secretária de cobrança: a reserva do "sim". */
async function simDaReserva(m: Mundo, c: Conversa): Promise<Reserva> {
  const p = await sCobra.agenda.proporMarcacao(
    ctxDe(c),
    await vezDe(sCobra, c),
    {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: sp(DIA, "10:00"),
      nomeCliente: NOME,
    },
    1,
  );
  if (!p.ok) {
    throw new Error(`proposta recusada: ${p.motivo}`);
  }
  const r = await sCobra.agenda.confirmarProposta(ctxDe(c), await vezDe(sCobra, c), p.propostaId);
  if (!r.ok || r.pagamento === undefined) {
    throw new Error("o 'sim' do serviço pago não devolveu a cobrança");
  }
  return {
    m,
    c,
    propostaId: p.propostaId,
    agendamentoId: r.agendamentoId,
    cobrancaId: r.pagamento.cobrancaId,
    referencia: r.pagamento.referencia,
  };
}

/** O "sim" de novo, com a mesma proposta. Confere o que vale em toda linha e devolve o pagamento. */
async function simRepetido(r: Reserva): Promise<PagamentoDaReserva> {
  const x = await sCobra.agenda.confirmarProposta(
    ctxDe(r.c),
    await vezDe(sCobra, r.c),
    r.propostaId,
  );
  if (!x.ok || x.pagamento === undefined) {
    throw new Error("o 'sim' repetido não devolveu a reserva");
  }
  expect(x.repetido).toBe(true);
  expect(x.agendamentoId).toBe(r.agendamentoId);
  expect(x.pagamento.referencia).toBe(r.referencia);
  expect(x.pagamento.valorCentavos).toBe(VALOR);
  expect(await contar(a, r.m.empresa, "cobrancas")).toBe(1);
  expect(await contar(a, r.m.empresa, "agendamentos", "remarcado_de_id IS NULL")).toBe(1);
  return x.pagamento;
}

/** Cobrança `aguardando` com o endereço de checkout, como o laço grava depois do MP. */
async function irParaAguardando(r: Reserva): Promise<void> {
  const checkoutId = `pref-${r.referencia.slice(0, 16)}`;
  await a.comEmpresa(
    r.m.empresa,
    (tx) =>
      tx.query(
        `UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3
          WHERE id = $1`,
        [
          r.cobrancaId,
          checkoutId,
          `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${checkoutId}`,
        ],
      ),
    { atorId: ATOR_PAGAMENTO },
  );
}

/**
 * Reserva com o prazo já passado e ninguém a liberou: a cobrança ainda `criando`, com a janela
 * fechada. A gravação normal não deixa recuar `reserva_ate` (cobrancas_2_transicao), por isso o
 * gatilho fica desligado só nesta transação de semente, como em C1-2.
 */
async function prazoPassou(r: Reserva): Promise<void> {
  await comoDonoAtor(a.dono, r.m.empresa, ATOR_PAGAMENTO, async (c) => {
    await c.query("ALTER TABLE public.cobrancas DISABLE TRIGGER cobrancas_2_transicao");
    await c.query(
      `UPDATE public.cobrancas
          SET criado_em = clock_timestamp() - interval '2 minutes',
              reserva_ate = clock_timestamp() - interval '1 minute'
        WHERE id = $1`,
      [r.cobrancaId],
    );
    await c.query("ALTER TABLE public.cobrancas ENABLE TRIGGER cobrancas_2_transicao");
  });
}

/** Remarca o agendamento `agendamentoId` para `hora` (mesmo dia) e confirma; devolve o novo id. */
async function remarcar(r: Reserva, agendamentoId: string, hora: string, seq: number) {
  const x = await sCobra.agenda.proporRemarcacao(
    ctxDe(r.c),
    await vezDe(sCobra, r.c),
    agendamentoId,
    { inicio: sp(DIA, hora) },
    seq,
  );
  if (!x.ok) {
    throw new Error(`remarcação recusada: ${x.motivo}`);
  }
  const y = await sCobra.agenda.confirmarProposta(
    ctxDe(r.c),
    await vezDe(sCobra, r.c),
    x.propostaId,
  );
  if (!y.ok) {
    throw new Error(`remarcação não confirmou: ${y.motivo}`);
  }
  return y.agendamentoId;
}

/** Desiste (cancela) o agendamento `agendamentoId` pela conversa e confirma o cancelamento. */
async function desistir(r: Reserva, agendamentoId: string, seq: number): Promise<void> {
  const x = await sCobra.agenda.proporCancelamento(
    ctxDe(r.c),
    await vezDe(sCobra, r.c),
    agendamentoId,
    seq,
  );
  if (!x.ok) {
    throw new Error(`cancelamento recusado: ${x.motivo}`);
  }
  const y = await sCobra.agenda.confirmarProposta(
    ctxDe(r.c),
    await vezDe(sCobra, r.c),
    x.propostaId,
  );
  if (!y.ok) {
    throw new Error(`cancelamento não confirmou: ${y.motivo}`);
  }
}

/**
 * Cancela um atendimento pago pelo dono (o painel). A secretária não cancela pago (`pago_fale_com_a_empresa`):
 * quem faz é a empresa, como no C1-23 do plano.
 */
async function canceladoPeloDono(r: Reserva, agendamentoId: string): Promise<void> {
  await a.comEmpresa(
    r.m.empresa,
    (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
        agendamentoId,
      ]),
    { atorId: a.ator },
  );
}

/** Uma devolução `estado` da reserva expirada, do jeito que o pagamento grava (destino devolver). */
async function devolucaoDaReserva(
  r: Reserva,
  estado: "pendente" | "feita" | "falhou",
  motivo: "horario_ocupado",
): Promise<void> {
  await a.comEmpresa(
    r.m.empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, r.m.empresa, r.cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: VALOR,
      });
      await tx.query(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, $3, $4)`,
        [r.m.empresa, pagamentoId, motivo, VALOR],
      );
      if (estado !== "pendente") {
        await tx.query("UPDATE public.devolucoes SET estado = $2 WHERE pagamento_id = $1", [
          pagamentoId,
          estado,
        ]);
      }
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

describe("PG62. 'sim' repetido em cada linha da tabela do plano (§3.4)", () => {
  it("proposto dentro do prazo, cobrança criando, conversa real: abrindo", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    expect((await simRepetido(r)).situacao).toBe("abrindo");
  });

  it("cobrança criando em conversa de teste com conta de produção: teste, sem endereço", async () => {
    const m = await mundoPagamento(a);
    const c = await abrirConversa(s, m.empresa, {
      canal: "simulador",
      telefone: telefoneTeste(1),
    });
    const r = await simDaReserva(m, c);
    const p = await simRepetido(r);
    expect(p.situacao).toBe("teste");
    expect(await contar(a, m.empresa, "cobrancas", "checkout_url IS NOT NULL")).toBe(0);
  });

  it("proposto dentro do prazo, cobrança aguardando: aguardando, com a mesma referência", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await irParaAguardando(r);
    expect((await simRepetido(r)).situacao).toBe("aguardando");
  });

  it("proposto com o prazo passado e sem liberar: vencida", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await prazoPassou(r);
    expect((await simRepetido(r)).situacao).toBe("vencida");
  });

  it("pago: confirmada, com o agendamento ainda único", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await confirmarComPagamento(a, m, {
      agendamentoId: r.agendamentoId,
      cobrancaId: r.cobrancaId,
      valorCentavos: VALOR,
    });
    expect((await simRepetido(r)).situacao).toBe("confirmada");
  });

  it("pago e remarcado: confirmada, com o dia e a hora do atual da cadeia", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await confirmarComPagamento(a, m, {
      agendamentoId: r.agendamentoId,
      cobrancaId: r.cobrancaId,
      valorCentavos: VALOR,
    });
    await remarcar(r, r.agendamentoId, "15:00", 2);
    const p = await simRepetido(r);
    expect(p.situacao).toBe("confirmada");
    expect(p.dia).toBe(DIA);
    expect(p.hora).toBe("15:00");
  });

  it("pago e cancelado: paga_e_cancelada", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await confirmarComPagamento(a, m, {
      agendamentoId: r.agendamentoId,
      cobrancaId: r.cobrancaId,
      valorCentavos: VALOR,
    });
    await canceladoPeloDono(r, r.agendamentoId);
    expect((await simRepetido(r)).situacao).toBe("paga_e_cancelada");
  });

  it("C1-23: pago, remarcado e depois cancelado: paga_e_cancelada, com a cadeia de dois agendamentos", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await confirmarComPagamento(a, m, {
      agendamentoId: r.agendamentoId,
      cobrancaId: r.cobrancaId,
      valorCentavos: VALOR,
    });
    const novo = await remarcar(r, r.agendamentoId, "15:00", 2);
    await canceladoPeloDono(r, novo);
    expect((await simRepetido(r)).situacao).toBe("paga_e_cancelada");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(2);
  });

  it("expirado sem devolução: vencida", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await expirarPeloPagamento(a, m, r.agendamentoId);
    expect((await simRepetido(r)).situacao).toBe("vencida");
  });

  it("cancelado sem devolução: cancelada", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await desistir(r, r.agendamentoId, 2);
    expect((await simRepetido(r)).situacao).toBe("cancelada");
  });

  for (const estado of ["pendente", "feita", "falhou"] as const) {
    it(`expirado com devolução ${estado}: devolvida, com o motivo e o estado`, async () => {
      const m = await mundoPagamento(a);
      const r = await simDaReserva(m, await conversaReal(m));
      await expirarPeloPagamento(a, m, r.agendamentoId);
      await devolucaoDaReserva(r, estado, "horario_ocupado");
      const p = await simRepetido(r);
      expect(p.situacao).toBe("devolvida");
      expect(p.devolucao).toEqual({ motivo: "horario_ocupado", estado });
    });
  }

  it("cancelado com devolução: devolvida (o Pix que chegou depois do desisti volta como reserva_cancelada)", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await irParaAguardando(r);
    await desistir(r, r.agendamentoId, 2);
    const pix = await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "880001", VALOR),
    );
    expect(pix).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    const p = await simRepetido(r);
    expect(p.situacao).toBe("devolvida");
    expect(p.devolucao).toEqual({ motivo: "reserva_cancelada", estado: "pendente" });
  });

  it("duas devoluções feitas com motivos diferentes: a devolvida mostra o motivo da mais nova", async () => {
    const m = await mundoPagamento(a);
    const r = await simDaReserva(m, await conversaReal(m));
    await expirarPeloPagamento(a, m, r.agendamentoId);
    // Uma transação por devolução, com uma pausa: `criado_em` precisa separar as duas.
    for (const motivo of ["horario_ocupado", "valor_diferente"] as const) {
      await a.comEmpresa(
        m.empresa,
        async (tx) => {
          const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
            destino: "devolver",
            situacao: "approved",
            valorCentavos: VALOR,
          });
          await tx.query(
            `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
             VALUES ($1, $2, $3, $4)`,
            [m.empresa, pagamentoId, motivo, VALOR],
          );
          await tx.query("UPDATE public.devolucoes SET estado = 'feita' WHERE pagamento_id = $1", [
            pagamentoId,
          ]);
        },
        { atorId: ATOR_PAGAMENTO },
      );
      await new Promise((pausa) => setTimeout(pausa, 5));
    }
    const p = await simRepetido(r);
    expect(p.situacao).toBe("devolvida");
    expect(p.devolucao).toEqual({ motivo: "valor_diferente", estado: "feita" });
  });
});
