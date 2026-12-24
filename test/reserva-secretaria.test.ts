import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarMpConexoes } from "../src/db/mp-conexoes.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarSecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import { diaPorExtenso } from "../src/secretaria/cobranca.ts";
import { type AmbienteFerramentas, executarFerramenta } from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, type LinkDeTeste, linkDe, tokenNovo } from "./ajudantes/link-marcacao.ts";
import { novaConta } from "./ajudantes/mercado-pago-banco.ts";
import { apagarPasta, type Orcamentos, orcamentosDe } from "./ajudantes/orcamentos.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
  confirmarComPagamento,
  donoQuery,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  semearOrcamentoAceito,
  semearPropostaComOrcamento,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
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
 * A secretária reserva (fatia B1, PR C, C1 etapa 2): a proposta e a confirmação de serviço pago, a
 * situação da reserva, o "sim" repetido, os limites de duas reservas, o serviço que muda de forma de
 * pagamento entre a proposta e o "sim", e o que a conversa pode ver (`reservasDoCliente`). Banco de
 * verdade; a conversa é a do WhatsApp (ou do simulador, para o teste de conversa de teste).
 */

let a: Ambiente;
let s: Secretaria;
/** A secretária com a opção de cobrança (conta de produção). A padrão, sem a opção, não cobra. */
let sCobra: Secretaria;
let linkCobra: LinkDeTeste;
let orc: Orcamentos;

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
  linkCobra = linkDe(a, undefined, true);
  orc = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(orc);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const NOME = "Maria da Silva";
const liberar = (m: Mundo, agendamentoId: string) =>
  criarPagamentos({ comEmpresa: a.comEmpresa }).liberar(m.empresa, agendamentoId);

/** Conversa do WhatsApp do cliente de número `n` (o mesmo telefone da reserva que o link grava). */
const conversaDe = (m: Mundo, n: number) =>
  abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });

/** Propõe marcar o serviço pago pela secretária com cobrança. */
async function proporCobrando(
  c: Awaited<ReturnType<typeof conversaDe>>,
  m: Mundo,
  servicoId: string,
  hora: string,
  seq = 1,
) {
  return sCobra.agenda.proporMarcacao(
    ctxDe(c),
    await vezDe(sCobra, c),
    { servicoId, profissionalId: m.profissional, inicio: sp(DIA, hora), nomeCliente: NOME },
    seq,
  );
}

/** Confirma a proposta pela secretária com cobrança. */
async function confirmarCobrando(c: Awaited<ReturnType<typeof conversaDe>>, propostaId: string) {
  return sCobra.agenda.confirmarProposta(ctxDe(c), await vezDe(sCobra, c), propostaId);
}

/** Proposta + confirmação com cobrança; devolve o resultado da confirmação (que deve ser ok). */
async function marcarCobrando(
  c: Awaited<ReturnType<typeof conversaDe>>,
  m: Mundo,
  servicoId: string,
  hora: string,
) {
  const p = await proporCobrando(c, m, servicoId, hora);
  if (!p.ok) {
    throw new Error(`proposta recusada: ${p.motivo}`);
  }
  return confirmarCobrando(c, p.propostaId);
}

/** O agendamento do cliente em `hora` (o id), lido como dono. */
async function agendamentoEm(m: Mundo, hora: string): Promise<string> {
  const linhas = await donoQuery<{ id: string }>(
    a,
    `SELECT id FROM public.agendamentos
      WHERE empresa_id = $1 AND lower(periodo) = $2::timestamptz`,
    [m.empresa, sp(DIA, hora).toISOString()],
    m.empresa,
  );
  return linhas[0]?.id ?? "";
}

describe("PG60a. 'sim' a serviço pago: proposto, cobrança criando e reserva de 15 min", () => {
  it("1 proposto, 1 cobrança criando de 8000, reserva_ate = criação + 15 min, situação abrindo", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const r = await marcarCobrando(c, m, m.servicoPago, "10:00");
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(r.pagamento?.situacao).toBe("abrindo");
    expect(r.pagamento?.valorCentavos).toBe(8000);
    const agendamento = await agendamentoEm(m, "10:00");
    expect(await statusDoAgendamento(a, m.empresa, agendamento)).toBe("proposto");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, agendamento);
    expect(cobranca?.estado).toBe("criando");
    expect(cobranca?.valor_centavos).toBe(8000);
    const rows = await donoQuery<{ minutos: number }>(
      a,
      `SELECT (extract(epoch FROM reserva_ate - criado_em) / 60)::int AS minutos
         FROM public.cobrancas WHERE agendamento_id = $1`,
      [agendamento],
      m.empresa,
    );
    expect(rows[0]?.minutos).toBe(15);
    expect(r.pagamento?.reservaRotulo).toMatch(/^\d{2}:\d{2}$/);
    expect(r.pagamento?.hora).toBe("10:00");
  });

  it("o resultado não leva endereço do checkout, nome nem telefone", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const r = await marcarCobrando(c, m, m.servicoPago, "10:00");
    const texto = JSON.stringify(r);
    expect(texto).not.toMatch(/checkout|mercadopago|https?:/i);
    expect(texto).not.toMatch(/Maria|119\d{8}|Profissional/);
  });
});

describe("PG61. 'sim' a serviço que não cobra: igual a hoje, sem cobrança", () => {
  it("confirmado, sem cobrança e sem o campo pagamento", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const r = await marcarCobrando(c, m, m.servicoLivre, "10:00");
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect("pagamento" in r).toBe(false);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await contar(a, m.empresa, "cobrancas")).toBe(0);
  });
});

describe("PG62. 'sim' repetido: a situação do momento, com a mesma referência", () => {
  it("abrindo, aguardando e confirmada, cada uma com a mesma referência", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const primeiro = await marcarCobrando(c, m, m.servicoPago, "10:00");
    if (!primeiro.ok) {
      throw new Error("sem resultado");
    }
    const propostaId = await propostaDoAgendamento(m.empresa, primeiro.agendamentoId);
    const referencia = primeiro.pagamento?.referencia ?? "";
    const cobrancaId = primeiro.pagamento?.cobrancaId ?? "";
    expect(primeiro.pagamento?.situacao).toBe("abrindo");

    // Mesma proposta confirmada de novo: o estado atual, sem gravar nada.
    const repetido = await confirmarCobrando(c, propostaId);
    expect(repetido.ok && repetido.repetido).toBe(true);
    expect(repetido.ok && repetido.pagamento?.situacao).toBe("abrindo");
    expect(repetido.ok && repetido.pagamento?.referencia).toBe(referencia);

    // Com endereço (como o laço gravaria depois do MP): aguardando, mesma referência.
    const checkoutId = `pref-${referencia.slice(0, 16)}`;
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          `UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3
            WHERE id = $1`,
          [
            cobrancaId,
            checkoutId,
            `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${checkoutId}`,
          ],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const aguardando = await confirmarCobrando(c, propostaId);
    expect(aguardando.ok && aguardando.pagamento?.situacao).toBe("aguardando");
    expect(aguardando.ok && aguardando.pagamento?.referencia).toBe(referencia);

    // Pago: confirmada, e ainda um agendamento só.
    await confirmarComPagamento(a, m, {
      agendamentoId: primeiro.agendamentoId,
      cobrancaId,
      valorCentavos: 8000,
    });
    const paga = await confirmarCobrando(c, propostaId);
    expect(paga.ok && paga.pagamento?.situacao).toBe("confirmada");
    expect(await contar(a, m.empresa, "agendamentos")).toBe(1);
  });
});

/** Id da proposta que confirmou um agendamento, lido como dono. */
async function propostaDoAgendamento(empresa: EmpresaId, agendamentoId: string): Promise<string> {
  const linhas = await donoQuery<{ id: string }>(
    a,
    "SELECT id FROM public.propostas_agendamento WHERE agendamento_id = $1",
    [agendamentoId],
    empresa,
  );
  return linhas[0]?.id ?? "";
}

describe("PG65. 'sim' com orçamento aceito: a cobrança e o agendamento pelo valor do orçamento", () => {
  it("cobrança de 6400 e agendamento de 6400", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1) });
    const p = await proporCobrando(o.conversa, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    const r = await confirmarCobrando(o.conversa, p.propostaId);
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(r.pagamento?.valorCentavos).toBe(6400);
    const agendamento = await agendamentoEm(m, "10:00");
    const rows = await donoQuery<{ preco_centavos: number }>(
      a,
      "SELECT preco_centavos FROM public.agendamentos WHERE id = $1",
      [agendamento],
      m.empresa,
    );
    expect(rows[0]?.preco_centavos).toBe(6400);
  });
});

describe("PG66. sem conta, ou conta de outro ambiente: pagamento indisponível na proposta", () => {
  it("sem conta ligada, a proposta recusa com pagamento_indisponivel e nada é gravado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
    expect(await contar(a, m.empresa, "propostas_agendamento")).toBe(0);
  });

  it("conta desligada pelo caminho do painel (desligar): pagamento_indisponivel, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    await criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: obterCofre() }).desligar(
      m.empresa,
      await novaConta(a),
    );
    expect(
      await donoQuery<{ estado: string }>(
        a,
        "SELECT estado FROM public.mp_conexoes WHERE empresa_id = $1",
        [m.empresa],
        m.empresa,
      ),
    ).toEqual([{ estado: "encerrando" }]);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
    expect(await contar(a, m.empresa, "propostas_agendamento")).toBe(0);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "cobrancas")).toBe(0);
  });

  it("conta de outro ambiente (teste) não cobra em produção", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const sTeste: Secretaria = {
      ...s,
      agenda: criarSecretariaAgenda({
        comEmpresa: a.comEmpresa,
        cofre: obterCofre(),
        cobranca: { ambiente: "teste" },
      }),
    };
    const p = await sTeste.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(sTeste, c),
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nomeCliente: NOME,
      },
      1,
    );
    expect(p).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
  });

  it("conta trocada para o teste entre a proposta e o 'sim': pagamento_indisponivel, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query("UPDATE public.mp_conexoes SET estado = 'desligada' WHERE empresa_id = $1", [
        m.empresa,
      ]),
    );
    await ligarConexao(a, m.empresa, { ambiente: "teste", mpUsuario: "999" });
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "cobrancas")).toBe(0);
  });

  it("abertura do checkout falha numa reserva da secretária com orçamento: expirado, orçamento solto, a nova sai a 6400", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "producao" });
    const sem = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, sem.empresa);
    const m: Mundo = { ...sem, conexao: conexaoId };
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1) });
    const r1 = await marcarCobrando(o.conversa, m, m.servicoPago, "10:00");
    if (!r1.ok || r1.pagamento === undefined) {
      throw new Error("reserva com cobrança não criada");
    }
    mp.controle.fora = true;
    const ab = await pagamentoOnlineDeTeste(a, mp, logCapturado()).abrirPagamento(
      m.empresa,
      r1.pagamento.cobrancaId,
    );
    expect(ab.ok).toBe(false);
    expect(await statusDoAgendamento(a, m.empresa, r1.agendamentoId)).toBe("expirado");
    const liberadas = await donoQuery<{ l: boolean }>(
      a,
      "SELECT orcamento_liberado_em IS NOT NULL AS l FROM public.propostas_agendamento WHERE orcamento_id IS NOT NULL",
      [],
      m.empresa,
    );
    expect(liberadas).toEqual([{ l: true }]);
    mp.controle.fora = false;
    const r2 = await marcarCobrando(o.conversa, m, m.servicoPago, "10:00");
    expect(r2.ok && r2.pagamento?.valorCentavos).toBe(6400);
  });
});

describe("PG67 e C1-20. limite de duas reservas aguardando pagamento, e a secretária sem a opção", () => {
  it("3º proposto da secretária recusa com limite_reservas; nunca 3", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    await marcarCobrando(c, m, m.servicoPago, "10:00");
    await marcarCobrando(c, m, m.servicoPago, "11:00");
    const terceiro = await proporCobrando(c, m, m.servicoPago, "12:00", 2);
    expect(terceiro).toEqual({ ok: false, motivo: "limite_reservas" });
    expect(await contar(a, m.empresa, "agendamentos", "status = 'proposto'")).toBe(2);
  });

  it("2 pelo link + 1 da secretária: recusa; o link também recusa o 3º", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    for (const hora of ["10:00", "11:00"]) {
      const l = await linkCobra.marcarPeloLink(
        m.empresa,
        {
          servicoId: m.servicoPago,
          profissionalId: m.profissional,
          inicio: sp(DIA, hora),
          nome: NOME,
          telefone: fone(1),
        },
        tokenNovo(),
      );
      expect(l.ok).toBe(true);
    }
    const p = await proporCobrando(c, m, m.servicoPago, "12:00");
    expect(p).toEqual({ ok: false, motivo: "limite_reservas" });
    const l3 = await linkCobra.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "13:00"),
        nome: NOME,
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(l3.ok).toBe(false);
  });

  it("2 da secretária + o link: o link recusa o 3º, e a secretária recusa o 3º depois dele", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    await marcarCobrando(c, m, m.servicoPago, "10:00");
    await marcarCobrando(c, m, m.servicoPago, "11:00");
    const l = await linkCobra.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "14:00"),
        nome: NOME,
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(l.ok).toBe(false);
    expect(await contar(a, m.empresa, "agendamentos", "status = 'proposto'")).toBe(2);
  });

  it("1 da secretária, e a 2ª proposta dela e o link disputando a última vaga, 20 rodadas: sempre 2, nunca 3", async () => {
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const c = await conversaDe(m, 1);
      await marcarCobrando(c, m, m.servicoPago, "10:00");
      const p = await proporCobrando(c, m, m.servicoPago, "11:00", 2);
      if (!p.ok) {
        throw new Error(`proposta recusada: ${p.motivo}`);
      }
      const esperar = (ms: number) => new Promise((x) => setTimeout(x, ms));
      await Promise.all([
        confirmarCobrando(c, p.propostaId),
        esperar(i % 8).then(() =>
          linkCobra.marcarPeloLink(
            m.empresa,
            {
              servicoId: m.servicoPago,
              profissionalId: m.profissional,
              inicio: sp(DIA, "14:00"),
              nome: NOME,
              telefone: fone(1),
            },
            tokenNovo(),
          ),
        ),
      ]);
      expect(await contar(a, m.empresa, "agendamentos", "status = 'proposto'"), `rodada ${i}`).toBe(
        2,
      );
    }
  }, 240_000);

  it("C1-20: sem a opção de cobrança, a secretária recusa serviço pago com exige_pagamento", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await s.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(s, c),
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nomeCliente: NOME,
      },
      1,
    );
    expect(p).toEqual({ ok: false, motivo: "exige_pagamento" });
    expect(await contar(a, m.empresa, "propostas_agendamento")).toBe(0);
  });
});

describe("C1-15 e C1-16. o serviço muda de forma de pagamento entre a proposta e o 'sim'", () => {
  it("C1-15: serviço que não cobra passa a cobrar: pagamento_mudou, nada gravado", async () => {
    const m = await mundoPagamento(a, { semCobrar: true });
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoLivre, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [m.servicoLivre]),
    );
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r).toEqual({ ok: false, motivo: "pagamento_mudou" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });

  it("C1-16: serviço pago deixa de cobrar: pagamento_mudou nos dois sentidos", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [m.servicoPago]),
    );
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r).toEqual({ ok: false, motivo: "pagamento_mudou" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
  });
});

describe("R2-4. recusas da confirmação: nada grava e o cliente novo não fica", () => {
  it("conta desligada entre a proposta e o 'sim': pagamento_indisponivel, proposta indisponível, 0 clientes", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const clientesAntes = await contar(a, m.empresa, "clientes");
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query("UPDATE public.mp_conexoes SET estado = 'desligada' WHERE empresa_id = $1", [
        m.empresa,
      ]),
    );
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "cobrancas")).toBe(0);
    expect(await contar(a, m.empresa, "clientes")).toBe(clientesAntes);
    const rows = await donoQuery<{ estado: string }>(
      a,
      "SELECT estado FROM public.propostas_agendamento WHERE id = $1",
      [p.propostaId],
      m.empresa,
    );
    expect(rows[0]?.estado).toBe("indisponivel");
  });

  it("limite de duas reservas que aparece entre a proposta e o 'sim': limite_reservas", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    // Duas reservas do link para o mesmo cliente, depois da proposta e antes do "sim".
    for (const hora of ["14:00", "15:00"]) {
      await semearReserva(a, m, { inicio: sp(DIA, hora), telefone: fone(1), checkout: true });
    }
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r).toEqual({ ok: false, motivo: "limite_reservas" });
    expect(await contar(a, m.empresa, "agendamentos", "origem = 'secretaria'")).toBe(0);
  });
});

describe("R2-5. o preço do serviço muda entre a proposta e o 'sim': vale o da proposta", () => {
  it("reserva e cobrança de 8000, não 9000", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query("UPDATE public.servicos SET preco_centavos = 9000 WHERE id = $1", [m.servicoPago]),
    );
    const r = await confirmarCobrando(c, p.propostaId);
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(r.pagamento?.valorCentavos).toBe(8000);
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(cobranca?.valor_centavos).toBe(8000);
    const rows = await donoQuery<{ preco_centavos: number }>(
      a,
      "SELECT preco_centavos FROM public.agendamentos WHERE id = $1",
      [r.agendamentoId],
      m.empresa,
    );
    expect(rows[0]?.preco_centavos).toBe(8000);
  });
});

describe("C1-12 e C1-13 (uso pela secretária). conversa de teste", () => {
  it("conversa do simulador com conta de produção: situação teste, sem endereço", async () => {
    const m = await mundoPagamento(a);
    const c = await abrirConversa(s, m.empresa, { canal: "simulador", telefone: telefoneTeste(1) });
    const r = await marcarCobrando(c, m, m.servicoPago, "10:00");
    expect(r.ok).toBe(true);
    if (!r.ok) {
      return;
    }
    expect(r.pagamento?.situacao).toBe("teste");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(cobranca?.estado).toBe("criando");
    expect(cobranca?.checkout_url).toBeNull();
  });

  it("conversa do simulador com conta de teste: abre normalmente (situação abrindo)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await ligarConexao(a, m.empresa, { ambiente: "teste" });
    const c = await abrirConversa(s, m.empresa, { canal: "simulador", telefone: telefoneTeste(1) });
    const sTeste: Secretaria = {
      ...s,
      agenda: criarSecretariaAgenda({
        comEmpresa: a.comEmpresa,
        cofre: obterCofre(),
        cobranca: { ambiente: "teste" },
      }),
    };
    const p = await sTeste.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(sTeste, c),
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nomeCliente: NOME,
      },
      1,
    );
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    const r = await sTeste.agenda.confirmarProposta(ctxDe(c), await vezDe(sTeste, c), p.propostaId);
    expect(r.ok && r.pagamento?.situacao).toBe("abrindo");
  });
});

describe("R2-2. reservasDoCliente: o que a conversa pode ver", () => {
  it("de link e de secretária; vencida sem endereço fora; de 25 h fora; de outro telefone fora; de outra empresa fora", async () => {
    const m = await mundoPagamento(a);
    const outra = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const daSecretaria = await marcarCobrando(c, m, m.servicoPago, "10:00");
    if (!daSecretaria.ok) {
      throw new Error("sem resultado");
    }
    const doLink = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
    });
    const vencidaComEndereco = await semearReserva(a, m, {
      inicio: sp(DIA, "13:00"),
      telefone: fone(5),
      checkout: true,
      ...vencida(),
    });
    await semearReserva(a, m, {
      inicio: sp(DIA, "14:00"),
      telefone: fone(5),
      checkout: false,
      ...vencida(),
    });
    const ha25h = new Date(Date.now() - 25 * 3_600_000);
    await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: ha25h,
      reservaAte: new Date(ha25h.getTime() + 15 * 60_000),
    });
    await semearReserva(a, m, { inicio: sp(DIA, "16:00"), telefone: fone(6), checkout: true });
    await semearReserva(a, outra, { inicio: sp(DIA, "10:00"), telefone: fone(5), checkout: true });

    const lista = await s.agenda.reservasDoCliente(ctxDe(c));
    const ids = lista.map((r) => r.agendamentoId).sort();
    expect(ids).toEqual(
      [daSecretaria.agendamentoId, doLink.agendamentoId, vencidaComEndereco.agendamentoId].sort(),
    );
    const porAgendamento = new Map(lista.map((r) => [r.agendamentoId, r.situacao]));
    expect(porAgendamento.get(daSecretaria.agendamentoId)).toBe("abrindo");
    expect(porAgendamento.get(doLink.agendamentoId)).toBe("aguardando");
    expect(porAgendamento.get(vencidaComEndereco.agendamentoId)).toBe("vencida");
  });

  it("no máximo 5, as mais novas primeiro", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const horas = ["09:00", "10:00", "11:00", "13:00", "14:00", "15:00"];
    const ids: string[] = [];
    for (const [i, hora] of horas.entries()) {
      const criada = new Date(Date.now() - (horas.length - i) * 60_000);
      const r = await semearReserva(a, m, {
        inicio: sp(DIA, hora),
        telefone: fone(5),
        checkout: true,
        criadaEm: criada,
        reservaAte: new Date(Date.now() + 10 * 60_000),
      });
      ids.push(r.agendamentoId);
    }
    const lista = await s.agenda.reservasDoCliente(ctxDe(c));
    expect(lista).toHaveLength(5);
    // A mais nova é a última criada (a de 14:00); a mais antiga (09:00) fica de fora.
    expect(lista[0]?.agendamentoId).toBe(ids[5]);
    expect(lista.map((r) => r.agendamentoId)).not.toContain(ids[0]);
  });
});

describe("R2-2 (contexto trocado). reservasDoCliente lê só o telefone do contexto", () => {
  it("conversa de um cliente com reserva, e o telefone de outro sem reserva no contexto: nada; sem o troque, a reserva", async () => {
    const m = await mundoPagamento(a);
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(7), checkout: true });
    const doCliente = await conversaDe(m, 7);
    const doOutro = await conversaDe(m, 8);
    const trocado = { ...ctxDe(doCliente), telefoneIndice: ctxDe(doOutro).telefoneIndice };
    expect(await s.agenda.reservasDoCliente(trocado)).toEqual([]);
    expect(await s.agenda.reservasDoCliente(ctxDe(doCliente))).toHaveLength(1);
  });
});

describe("R2-7. o que a secretária recebe de reserva não leva endereço, nome, telefone nem profissional", () => {
  it("JSON de reservasDoCliente sem endereço, nome, telefone nem profissional", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(5), checkout: true });
    const lista = await s.agenda.reservasDoCliente(ctxDe(c));
    const texto = JSON.stringify(lista);
    expect(lista.length).toBe(1);
    expect(texto).not.toMatch(/checkout|mercadopago|https?:/i);
    expect(texto).not.toMatch(/Maria|Profissional/);
    expect(texto).not.toContain(fone(5));
  });
});

describe("C1-1, C1-4 e C1-5 pela secretária. o orçamento volta quando a reserva dele vence", () => {
  it("C1-1: reserva de 6400 vence; a nova proposta sai a 6400 (o orçamento está livre)", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await liberar(m, antiga.agendamentoId)).toBe("liberado");
    const p = await proporCobrando(antiga.conversa, m, m.servicoPago, "11:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      return;
    }
    expect(p.resumo).toContain("R$ 64,00");
    const r = await confirmarCobrando(antiga.conversa, p.propostaId);
    expect(r.ok && r.pagamento?.valorCentavos).toBe(6400);
  });

  it("C1-5: Pix antigo chega depois, sem outra reserva: confirmado e o orçamento volta a estar em uso", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await liberar(m, antiga.agendamentoId)).toBe("liberado");
    const pix = await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      m.empresa,
      antiga.cobrancaId,
      aprovado(antiga.referencia, "910001", 6400),
    );
    expect(pix).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, antiga.agendamentoId)).toBe("confirmado");
    const livre = await donoQuery<{ v: boolean }>(
      a,
      "SELECT app.orcamento_livre($1::uuid) AS v",
      [antiga.orcamentoId],
      m.empresa,
    );
    expect(livre[0]?.v).toBe(false);
    const liberada = await donoQuery<{ liberado: Date | null }>(
      a,
      "SELECT orcamento_liberado_em AS liberado FROM public.propostas_agendamento WHERE id = $1",
      [antiga.propostaId],
      m.empresa,
    );
    expect(liberada[0]?.liberado).toBeNull();
  });

  it("C1-4: reserva com o orçamento vence; a nova (pela secretária) usa o orçamento; o Pix antigo cai com motivo orcamento_usado e a nova fica", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await liberar(m, antiga.agendamentoId)).toBe("liberado");
    const p = await proporCobrando(antiga.conversa, m, m.servicoPago, "11:00");
    if (!p.ok) {
      throw new Error(`proposta recusada: ${p.motivo}`);
    }
    const nova = await confirmarCobrando(antiga.conversa, p.propostaId);
    expect(nova.ok && nova.pagamento?.valorCentavos).toBe(6400);
    const novaId = nova.ok ? nova.agendamentoId : "";
    const pix = await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      m.empresa,
      antiga.cobrancaId,
      aprovado(antiga.referencia, "910002", 6400),
    );
    expect(pix).toEqual({ efeito: "devolver", motivo: "orcamento_usado" });
    expect(await statusDoAgendamento(a, m.empresa, novaId)).toBe("proposto");
    expect(await statusDoAgendamento(a, m.empresa, antiga.agendamentoId)).toBe("expirado");
  });
});

describe("C1-2 e C1-21 pela secretária. orçamento com validade passada; Pix antigo com reserva nova no mesmo horário", () => {
  it("C1-2: reserva vencida e orçamento com valido_ate passado; a nova proposta sai a 8000", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await liberar(m, antiga.agendamentoId)).toBe("liberado");
    await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      await c.query("ALTER TABLE public.orcamentos DISABLE TRIGGER orcamentos_1_transicao");
      await c.query(
        "UPDATE public.orcamentos SET valido_ate = clock_timestamp() - interval '1 day' WHERE id = $1",
        [antiga.orcamentoId],
      );
      await c.query("ALTER TABLE public.orcamentos ENABLE TRIGGER orcamentos_1_transicao");
    });
    const lista = await orc.sec.orcamentosDoCliente(ctxDe(antiga.conversa));
    const linha = lista.find((l) => l.id === antiga.orcamentoId);
    expect(linha?.estado).toBe("vencido");
    expect(linha?.usado).toBe(false);
    const p = await proporCobrando(antiga.conversa, m, m.servicoPago, "11:00");
    if (!p.ok) {
      throw new Error(`proposta recusada: ${p.motivo}`);
    }
    expect(p.resumo).toContain("R$ 80,00");
    const r = await confirmarCobrando(antiga.conversa, p.propostaId);
    expect(r.ok && r.pagamento?.valorCentavos).toBe(8000);
  });

  it("C1-21: Pix antigo chega depois de a reserva nova ocupar o mesmo horário: antigo devolvido, nova proposto", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await liberar(m, antiga.agendamentoId)).toBe("liberado");
    const p = await proporCobrando(antiga.conversa, m, m.servicoPago, "10:00");
    if (!p.ok) {
      throw new Error(`proposta recusada: ${p.motivo}`);
    }
    const nova = await confirmarCobrando(antiga.conversa, p.propostaId);
    expect(nova.ok).toBe(true);
    const novaId = nova.ok ? nova.agendamentoId : "";
    const pix = await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      m.empresa,
      antiga.cobrancaId,
      aprovado(antiga.referencia, "910021", 6400),
    );
    expect(pix).toEqual({ efeito: "devolver", motivo: "horario_ocupado" });
    expect(await statusDoAgendamento(a, m.empresa, novaId)).toBe("proposto");
  });
});

describe("R2-9. confirmar_agendamento pela ferramenta, com cobrança: nunca 'ok' nem 'confirmado'", () => {
  it("a agenda com cobrança grava a reserva e a ferramenta devolve erro, sem ok", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    const p = await proporCobrando(c, m, m.servicoPago, "10:00");
    if (!p.ok) {
      throw new Error(`proposta recusada: ${p.motivo}`);
    }
    const amb: AmbienteFerramentas = {
      ctx: ctxDe(c),
      vez: await vezDe(sCobra, c),
      agenda: sCobra.agenda,
      conversas: sCobra.conversas,
      log: { error: () => undefined },
      conferirConfirmacao: async () => true,
      pedirReforco: async () => "subiu",
      turno: { chamouDono: false, resumoDaProposta: null },
    };
    const res = await executarFerramenta(amb, "confirmar_agendamento", {
      proposta_id: p.propostaId,
    });
    expect(res.erro).toBe(true);
    expect(res.conteudo).not.toContain('"ok":true');
    expect(res.conteudo).not.toContain("confirmado");
    // O banco já gravou a reserva antes de a ferramenta recusar: a proposta é de pagamento aberto.
    expect(await contar(a, m.empresa, "agendamentos", "status = 'proposto'")).toBe(1);
  });
});

describe("C2. reservasSemPagamento: só o que liga a guarda (correção 2, achado 6)", () => {
  it("paga: não liga a guarda (a confirmada não espera pagamento)", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
    });
    await confirmarComPagamento(a, m, r);
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([]);
  });

  it("paga depois de uma vencida: a vencida não liga a guarda (um atendimento confirmado veio depois dela)", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 3 * 60_000),
      reservaAte: new Date(Date.now() - 2 * 60_000),
    });
    const paga = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
    });
    await confirmarComPagamento(a, m, paga);
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([]);
  });

  it("vencida depois de uma paga: liga a guarda como vencida (a paga não entra)", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const paga = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 3 * 60_000),
    });
    await confirmarComPagamento(a, m, paga);
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 60_000),
      reservaAte: new Date(Date.now() - 30_000),
    });
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([
      {
        situacao: "vencida",
        dia: DIA,
        hora: "11:00",
      },
    ]);
  });

  it("cancelada mais nova que uma aguardando: liga a guarda como aguardando (a cancelada não entra)", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(5),
      checkout: true,
      criadaEm: new Date(Date.now() - 3 * 60_000),
    });
    const cancelada = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(5),
      checkout: true,
    });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
          cancelada.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([
      {
        situacao: "aguardando",
        dia: DIA,
        hora: "10:00",
      },
    ]);
  });

  it("sem reserva: lista vazia; reserva de outro telefone: lista vazia", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([]);
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(6), checkout: true });
    expect(await s.agenda.reservasSemPagamento(ctxDe(c))).toEqual([]);
  });
});

describe("C2. resumo da proposta: 'pago ao reservar' só no serviço que cobra", () => {
  it("serviço que cobra: o resumo termina em ', pago ao reservar' e a proposta leva pagaAoReservar", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const r = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(r).toEqual({
      ok: true,
      propostaId: expect.any(String),
      resumo: `Corte com Ju, ${diaPorExtenso(DIA)} às 10:00, R$ 80,00, pago ao reservar`,
      pagaAoReservar: true,
    });
  });

  it("serviço que não cobra: o resumo não leva o aviso e a proposta não tem pagaAoReservar", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 5);
    const r = await s.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(s, c),
      {
        servicoId: m.servicoLivre,
        profissionalId: m.profissional,
        inicio: sp(DIA, "11:00"),
        nomeCliente: NOME,
      },
      1,
    );
    expect(r).toEqual({
      ok: true,
      propostaId: expect.any(String),
      resumo: `Barba com Ju, ${diaPorExtenso(DIA)} às 11:00, R$ 50,00`,
    });
    expect(r.ok && "pagaAoReservar" in r).toBe(false);
  });
});

describe("C2. resumo de serviço pago com informarPrecos desligado", () => {
  it("resumo de serviço pago com informarPrecos desligado termina em 'pago ao reservar' e não traz valor", async () => {
    const m = await mundoPagamento(a);
    await sCobra.config.salvarConfigSecretaria(m.empresa, a.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: false,
      informacoesNegocio: "Atendemos de segunda a sábado.",
    });
    const c = await conversaDe(m, 5);
    const r = await proporCobrando(c, m, m.servicoPago, "10:00");
    expect(r).toEqual({
      ok: true,
      propostaId: expect.any(String),
      resumo: `Corte com Ju, ${diaPorExtenso(DIA)} às 10:00, pago ao reservar`,
      pagaAoReservar: true,
    });
  });
});
