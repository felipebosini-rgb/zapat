import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar } from "../src/db/agenda.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { vencerPrazo } from "./ajudantes/orcamentos.ts";
import {
  aprovado,
  confirmarComPagamento,
  DIA,
  donoQuery,
  expirarPeloPagamento,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type PropostaComOrcamento,
  pagamentosDaCobranca,
  semearOrcamentoAceito,
  semearPropostaComOrcamento,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import { ctxDe, secretariaDe, vezDe } from "./ajudantes/secretaria.ts";

/**
 * O orçamento que volta (fatia C1 do link de pagamento, etapa 1, banco): a devolução de
 * `orcamento_liberado_em` pelos caminhos da reserva, o "vencido na volta", a corrida com o pagamento
 * antigo e as recusas do banco. Banco de verdade. A tela e a secretária ficam em
 * `orcamento-devolvido.test.ts`.
 */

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

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Lê como dono, com o contexto da empresa (a RLS vale até para o dono). */
const ler = <T extends Record<string, unknown>>(
  empresa: Mundo["empresa"],
  sql: string,
  params: unknown[] = [],
): Promise<T[]> => donoQuery<T & Record<string, unknown>>(a, sql, params, empresa) as Promise<T[]>;

async function liberacaoDa(empresa: Mundo["empresa"], propostaId: string): Promise<Date | null> {
  const rows = await ler<{ l: Date | null }>(
    empresa,
    "SELECT orcamento_liberado_em AS l FROM public.propostas_agendamento WHERE id = $1",
    [propostaId],
  );
  return rows[0]?.l ?? null;
}

async function livre(empresa: Mundo["empresa"], orcamentoId: string): Promise<boolean> {
  const rows = await ler<{ v: boolean }>(empresa, "SELECT app.orcamento_livre($1::uuid) AS v", [
    orcamentoId,
  ]);
  return rows[0]?.v === true;
}

async function vencidoNaVolta(empresa: Mundo["empresa"], orcamentoId: string): Promise<boolean> {
  const rows = await ler<{ v: boolean }>(
    empresa,
    "SELECT app.orcamento_vencido_na_volta($1::uuid) AS v",
    [orcamentoId],
  );
  return rows[0]?.v === true;
}

/** Quantas propostas confirmadas usam o orçamento agora (o máximo tem de ser 1). */
async function usosDo(empresa: Mundo["empresa"], orcamentoId: string): Promise<number> {
  const rows = await ler<{ n: number }>(
    empresa,
    `SELECT count(*)::int AS n FROM public.propostas_agendamento
      WHERE orcamento_id = $1 AND estado = 'confirmada' AND orcamento_liberado_em IS NULL`,
    [orcamentoId],
  );
  return rows[0]?.n ?? 0;
}

/** Faz a reserva vencer (proposto -> expirado, pelo pagamento): o orçamento é devolvido. */
async function vencerReserva(m: Mundo, r: PropostaComOrcamento): Promise<void> {
  await expirarPeloPagamento(a, m, r.agendamentoId);
}

/** Erro SQL que o banco lança: código e restrição, como o pg entrega. */
async function erroDoBanco(
  p: Promise<unknown>,
): Promise<{ code: string | undefined; constraint: string | undefined }> {
  try {
    await p;
  } catch (erro) {
    const { code, constraint } = erro as { code?: string; constraint?: string };
    return { code, constraint };
  }
  throw new Error("esperava erro do banco e não houve");
}

/** SQL direto do app (não dono) para um UPDATE de proposta: o caso que o banco tem de recusar. */
const atualizarComoApp = (m: Mundo, sql: string, params: unknown[]) =>
  a.comEmpresa(m.empresa, (tx) => tx.query(sql, params), { atorId: ATOR_SECRETARIA });

describe("OD-1. os quatro caminhos que soltam o orçamento", () => {
  it("liberar (prazo vencido) solta o orçamento e ele volta a ser livre", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    expect(await liberacaoDa(m.empresa, r.propostaId)).not.toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(true);
  });

  it("desistir do checkout solta o orçamento", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    expect(await pagamentos().desistirDoCheckout(m.empresa, r.cobrancaId)).toBe(true);
    expect(await liberacaoDa(m.empresa, r.propostaId)).not.toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(true);
  });

  it("cancelar como a pessoa (painel) solta o orçamento", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
          r.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
    expect(await liberacaoDa(m.empresa, r.propostaId)).not.toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(true);
  });
});

describe("OD-2 e OD-3. o vencido na volta e o aceito nunca usado", () => {
  it("devolvido e com o prazo passado: vencido na volta, não livre", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await vencerReserva(m, r);
    await vencerPrazo(a, m.empresa, r.orcamentoId, 5);
    expect(await vencidoNaVolta(m.empresa, r.orcamentoId)).toBe(true);
    expect(await livre(m.empresa, r.orcamentoId)).toBe(false);
  });

  it("devolvido com o prazo ainda valendo: livre e não vencido", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await vencerReserva(m, r);
    expect(await vencidoNaVolta(m.empresa, r.orcamentoId)).toBe(false);
    expect(await livre(m.empresa, r.orcamentoId)).toBe(true);
  });

  it("aceito nunca usado com o prazo passado segue livre (como hoje)", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1) });
    await vencerPrazo(a, m.empresa, o.orcamentoId, 5);
    expect(await livre(m.empresa, o.orcamentoId)).toBe(true);
    expect(await vencidoNaVolta(m.empresa, o.orcamentoId)).toBe(false);
  });

  it("devolvido e de novo em uso por outra reserva, com o prazo passado: não é vencido na volta (o uso atual vale)", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, antiga);
    await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      orcamentoExistente: { orcamentoId: antiga.orcamentoId, valorCentavos: antiga.valorCentavos },
    });
    await vencerPrazo(a, m.empresa, antiga.orcamentoId, 5);
    expect(await vencidoNaVolta(m.empresa, antiga.orcamentoId)).toBe(false);
    expect(await livre(m.empresa, antiga.orcamentoId)).toBe(false);
    expect(await usosDo(m.empresa, antiga.orcamentoId)).toBe(1);
  });

  it("orçamento que não existe não é livre (a RLS esconde, e a função confere a existência)", async () => {
    const m = await mundoPagamento(a);
    const inexistente = "00000000-0000-4000-8000-0000000000ff";
    expect(await livre(m.empresa, inexistente)).toBe(false);
    expect(await vencidoNaVolta(m.empresa, inexistente)).toBe(false);
  });
});

describe("OD-4 a OD-6. em uso, cancelado e pago depois", () => {
  it("em uso (atendimento confirmado), mesmo com o prazo passado: não é livre", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await confirmarComPagamento(a, m, r);
    await vencerPrazo(a, m.empresa, r.orcamentoId, 5);
    expect(await liberacaoDa(m.empresa, r.propostaId)).toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(false);
    expect(await vencidoNaVolta(m.empresa, r.orcamentoId)).toBe(false);
    expect(await usosDo(m.empresa, r.orcamentoId)).toBe(1);
  });

  it("atendimento confirmado comum com orçamento, cancelado: o orçamento NÃO volta", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await confirmarComPagamento(a, m, r);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
          r.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    expect(await liberacaoDa(m.empresa, r.propostaId)).toBeNull();
    expect(await livre(m.empresa, r.orcamentoId)).toBe(false);
  });

  it("venceu, pago depois com o horário livre e sem outro uso: confirmado e o orçamento volta a prender", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, r);
    expect(await liberacaoDa(m.empresa, r.propostaId)).not.toBeNull();
    await confirmarComPagamento(a, m, r);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await liberacaoDa(m.empresa, r.propostaId)).toBeNull();
    expect(await usosDo(m.empresa, r.orcamentoId)).toBe(1);
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.filter((p) => p.destino === "confirmou")).toHaveLength(1);
  });
});

describe("OD-7. o pagamento antigo cai com o orçamento já usado em outra reserva", () => {
  it("devolve com motivo orcamento_usado; a nova fica intacta; 1 uso só", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, antiga);
    const nova = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      orcamentoExistente: { orcamentoId: antiga.orcamentoId, valorCentavos: antiga.valorCentavos },
    });

    const efeito = await pagamentos().resolver(
      m.empresa,
      antiga.cobrancaId,
      aprovado(antiga.referencia, "700001", antiga.valorCentavos),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "orcamento_usado" });
    const pagos = await pagamentosDaCobranca(a, m.empresa, antiga.cobrancaId);
    expect(pagos).toHaveLength(1);
    expect(pagos[0]?.destino).toBe("devolver");
    expect(pagos[0]?.motivo).toBe("orcamento_usado");
    expect(pagos[0]?.devolucao_estado).toBe("pendente");
    expect(pagos[0]?.valor_centavos).toBe(6400);
    expect(await statusDoAgendamento(a, m.empresa, antiga.agendamentoId)).toBe("expirado");
    expect(await statusDoAgendamento(a, m.empresa, nova.agendamentoId)).toBe("proposto");
    expect(await usosDo(m.empresa, antiga.orcamentoId)).toBe(1);
  });

  it("sem outra reserva, o mesmo pagamento antigo confirma e o orçamento volta a prender (OD-6 pelo resolver)", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, antiga);
    const efeito = await pagamentos().resolver(
      m.empresa,
      antiga.cobrancaId,
      aprovado(antiga.referencia, "700002", antiga.valorCentavos),
    );
    expect(efeito).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, antiga.agendamentoId)).toBe("confirmado");
    expect(await usosDo(m.empresa, antiga.orcamentoId)).toBe(1);
  });
});

describe("OD-8. o pagamento antigo e a proposta nova disputam o mesmo orçamento", () => {
  it("20 rodadas: nunca os dois com o orçamento, e nenhum 40P01 nem erro interno", async () => {
    for (let rodada = 0; rodada < 20; rodada += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const antiga = await semearPropostaComOrcamento(a, m, {
        inicio: sp(DIA, "10:00"),
        telefone: fone(1),
        reservaVencida: true,
      });
      await vencerReserva(m, antiga);

      const [resolvido, nova] = await Promise.allSettled([
        pagamentos().resolver(
          m.empresa,
          antiga.cobrancaId,
          aprovado(antiga.referencia, `8${rodada}0001`, antiga.valorCentavos),
        ),
        semearPropostaComOrcamento(a, m, {
          inicio: sp(DIA, "11:00"),
          telefone: fone(2),
          orcamentoExistente: {
            orcamentoId: antiga.orcamentoId,
            valorCentavos: antiga.valorCentavos,
          },
        }),
      ]);

      expect(resolvido.status, `rodada ${rodada}`).toBe("fulfilled");
      if (nova.status === "rejected") {
        const { code, constraint } = nova.reason as { code?: string; constraint?: string };
        expect(code, `rodada ${rodada}`).toBe("23505");
        expect(constraint, `rodada ${rodada}`).toBe("propostas_orcamento_usado_idx");
      }
      expect(await usosDo(m.empresa, antiga.orcamentoId), `rodada ${rodada}`).toBe(1);
    }
  }, 240_000);
});

describe("OD-9. o app não mexe em orcamento_liberado_em por fora das duas transições", () => {
  it("UPDATE do app em agendamento proposto ou confirmado: 23514", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    const erro = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(erro.code).toBe("23514");
    await confirmarComPagamento(a, m, r);
    const erro2 = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(erro2.code).toBe("23514");
  });

  it("expirado -> limpar a data (e a volta sem confirmar): 23514; preenchida -> outra data: 23514", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, r);
    const limpar = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = NULL WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(limpar.code).toBe("23514");
    const outraData = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() + interval '1 hour' WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(outraData.code).toBe("23514");
  });

  it("atendimento pago e depois cancelado pelo dono: SQL do app não solta o orçamento (23514)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    const pago = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "77", 6400),
    );
    expect(pago.efeito).toBe("confirmado");
    expect(await cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe("ok");
    expect(await liberacaoDa(m.empresa, r.propostaId)).toBeNull();
    const erro = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(erro.code).toBe("23514");
    expect(await liberacaoDa(m.empresa, r.propostaId)).toBeNull();
  });

  it("atendimento comum (sem cobrança) com orçamento, cancelado: SQL do app não solta (23514)", async () => {
    const m = await mundoPagamento(a, { semCobrar: true });
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1), servico: "livre" });
    const s = secretariaDe(a);
    const c = o.conversa;
    const p = await s.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(s, c),
      {
        servicoId: m.servicoLivre,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nomeCliente: "Cli",
      },
      1,
    );
    if (!p.ok) {
      throw new Error(p.motivo);
    }
    const r = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), p.propostaId);
    if (!r.ok) {
      throw new Error(r.motivo);
    }
    expect(await cancelar(m.empresa, a.ator, r.agendamentoId, null)).toBe("ok");
    const erro = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
        [p.propostaId],
      ),
    );
    expect(erro.code).toBe("23514");
    expect(await liberacaoDa(m.empresa, p.propostaId)).toBeNull();
  });

  it("o CHECK recusa a data de devolução em proposta sem orçamento (gatilho desligado, ROLLBACK no fim)", async () => {
    const m = await mundoPagamento(a);
    const o = await semearOrcamentoAceito(a, m, { telefone: fone(1) });
    const semOrcamento = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.propostas_agendamento
             (empresa_id, conversa_id, tipo, servico_id, profissional_id, inicio, duracao_min,
              preco_centavos, cliente_nome, seq_mensagem_cliente)
           VALUES ($1, $2, 'marcar', $3, $4, $5, 30, 8000, $6, 1)
           RETURNING id`,
          [
            m.empresa,
            o.conversa.id,
            m.servicoPago,
            m.profissional,
            sp(DIA, "12:00"),
            Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)]),
          ],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_SECRETARIA },
    );
    await a.dono.query("BEGIN");
    try {
      await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [m.empresa]);
      await a.dono.query("ALTER TABLE public.propostas_agendamento DISABLE TRIGGER USER");
      const erro = await erroDoBanco(
        a.dono.query(
          "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
          [semOrcamento],
        ),
      );
      expect(erro).toEqual({ code: "23514", constraint: "propostas_orcamento_liberado_valido" });
    } finally {
      await a.dono.query("ROLLBACK");
    }
  });

  it("junto com outra coluna, e em proposta aberta, e em proposta sem orçamento: 23514", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, r);
    const junto = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = NULL, resolvida_em = now() WHERE id = $1",
        [r.propostaId],
      ),
    );
    expect(junto.code).toBe("23514");

    // Proposta aberta com orçamento (só marcar): não pode ter a data de devolução.
    const conversaId = r.conversa.id;
    const abertaId = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.propostas_agendamento
             (empresa_id, conversa_id, tipo, servico_id, profissional_id, inicio, duracao_min,
              preco_centavos, cliente_nome, seq_mensagem_cliente, orcamento_id)
           VALUES ($1, $2, 'marcar', $3, $4, $5, 30, 6400, $6, 1, $7)
           RETURNING id`,
          [
            m.empresa,
            conversaId,
            m.servicoPago,
            m.profissional,
            sp(DIA, "12:00"),
            Buffer.concat([Buffer.from([1]), Buffer.alloc(40, 7)]),
            r.orcamentoId,
          ],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_SECRETARIA },
    );
    const aberta = await erroDoBanco(
      atualizarComoApp(
        m,
        "UPDATE public.propostas_agendamento SET orcamento_liberado_em = now() WHERE id = $1",
        [abertaId],
      ),
    );
    expect(aberta.code).toBe("23514");
  });
});

describe("OD-10. o motivo novo e a lista fechada", () => {
  it("grava orcamento_usado pelo ator de pagamento; motivo desconhecido: 23514", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    const pagamentoId = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const id = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          valorCentavos: r.valorCentavos,
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'orcamento_usado', $3)`,
          [m.empresa, id, r.valorCentavos],
        );
        return id;
      },
      { atorId: ATOR_PAGAMENTO },
    );
    expect(pagamentoId).not.toBe("");
    const erro = await erroDoBanco(
      a.comEmpresa(
        m.empresa,
        async (tx) => {
          const id = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
            destino: "devolver",
            valorCentavos: r.valorCentavos,
            mpPagamento: "710009",
          });
          await tx.query(
            `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
             VALUES ($1, $2, 'motivo_inventado', $3)`,
            [m.empresa, id, r.valorCentavos],
          );
        },
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(erro.code).toBe("23514");
    expect(erro.constraint).toBe("devolucoes_motivo_valido");
  });
});

describe("OD-11. outra empresa não enxerga o orçamento desta", () => {
  it("as duas funções devolvem falso para o id de outra empresa", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    await vencerReserva(m, r);
    await vencerPrazo(a, m.empresa, r.orcamentoId, 5);
    expect(await vencidoNaVolta(m.empresa, r.orcamentoId)).toBe(true);

    const outra = await mundoPagamento(a);
    expect(await livre(outra.empresa, r.orcamentoId)).toBe(false);
    expect(await vencidoNaVolta(outra.empresa, r.orcamentoId)).toBe(false);
  });
});

describe("OD-12. outro 23505 no resolver sobe, sem devolução", () => {
  it("um 23505 que não é o índice do orçamento não vira devolução", async () => {
    const m = await mundoPagamento(a);
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    await vencerReserva(m, antiga);

    // Injeta um 23505 de outra restrição no UPDATE que confirma o agendamento (a transação
    // embrulhada é a de sempre; só a consulta dessa linha falha).
    const comFalhaInjetada = criarPagamentos({
      comEmpresa: (empresa, fn, opcoes) =>
        a.comEmpresa(
          empresa,
          (tx) =>
            fn({
              query: (sql: string, params?: unknown[]) =>
                sql.includes("SET status = 'confirmado'")
                  ? Promise.reject(
                      Object.assign(new Error("choque de outra restrição"), {
                        code: "23505",
                        constraint: "outra_restricao_qualquer",
                      }),
                    )
                  : tx.query(sql, params),
            } as unknown as Parameters<typeof fn>[0]),
          opcoes,
        ),
    });
    await expect(
      comFalhaInjetada.resolver(
        m.empresa,
        antiga.cobrancaId,
        aprovado(antiga.referencia, "720001", antiga.valorCentavos),
      ),
    ).rejects.toMatchObject({
      codigo: "erro_interno",
      cause: { code: "23505", constraint: "outra_restricao_qualquer" },
    });
    expect(await pagamentosDaCobranca(a, m.empresa, antiga.cobrancaId)).toEqual([]);
    expect(await statusDoAgendamento(a, m.empresa, antiga.agendamentoId)).toBe("expirado");
  });
});

describe("OD-13. a migração sobre uma base com linhas (desfeita no fim da transação)", () => {
  it("a proposta confirmada que já usa o orçamento segue em uso depois do arquivo da migração", async () => {
    const m = await mundoPagamento(a);
    const r = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
    });
    const migracao = readFileSync(
      fileURLToPath(
        new URL("../db/migracoes/20270113000001_orcamento_devolvido.sql", import.meta.url),
      ),
      "utf-8",
    );
    await a.dono.query("BEGIN");
    try {
      // Volta o banco ao que era antes da migração (só nesta transação, que termina em ROLLBACK).
      await a.dono.query(`
        DROP TRIGGER agendamentos_5_orcamento ON public.agendamentos;
        DROP FUNCTION app.agendamento_orcamento();
        DROP FUNCTION app.orcamento_livre(uuid);
        DROP FUNCTION app.orcamento_vencido_na_volta(uuid);
        DROP INDEX public.propostas_agendamento_resultado_idx;
        DROP INDEX public.propostas_orcamento_liberado_idx;
        DROP INDEX public.propostas_orcamento_usado_idx;
        CREATE UNIQUE INDEX propostas_orcamento_usado_idx
          ON public.propostas_agendamento (empresa_id, orcamento_id)
          WHERE estado = 'confirmada' AND orcamento_id IS NOT NULL;
        ALTER TABLE public.propostas_agendamento
          DROP CONSTRAINT propostas_orcamento_liberado_valido,
          DROP COLUMN orcamento_liberado_em,
          DROP COLUMN paga_ao_reservar;
        ALTER TABLE public.devolucoes DROP CONSTRAINT devolucoes_motivo_valido,
          ADD CONSTRAINT devolucoes_motivo_valido CHECK (motivo IN (
            'horario_ocupado', 'pagamento_repetido', 'reserva_cancelada', 'valor_diferente'));
      `);
      await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [m.empresa]);
      // A base com a reserva confirmada e o orçamento em uso: o arquivo da migração, como ele é.
      await a.dono.query(migracao);

      expect(await livre(m.empresa, r.orcamentoId)).toBe(false);
      const usos = await donoQuery<{ n: number }>(
        a,
        `SELECT count(*)::int AS n FROM public.propostas_agendamento
          WHERE orcamento_id = $1 AND estado = 'confirmada' AND orcamento_liberado_em IS NULL`,
        [r.orcamentoId],
        m.empresa,
      );
      expect(usos[0]?.n).toBe(1);
      const linha = await donoQuery<{ paga: boolean }>(
        a,
        "SELECT paga_ao_reservar AS paga FROM public.propostas_agendamento WHERE id = $1",
        [r.propostaId],
        m.empresa,
      );
      expect(linha[0]?.paga).toBe(false);
      const indice = await donoQuery<{ definicao: string }>(
        a,
        `SELECT indexdef AS definicao FROM pg_indexes
          WHERE schemaname = 'public' AND indexname = 'propostas_orcamento_usado_idx'`,
      );
      expect(indice[0]?.definicao).toContain("orcamento_liberado_em IS NULL");
    } finally {
      await a.dono.query("ROLLBACK");
    }
  });
});

describe("OD-14. o índice das propostas com orçamento devolvido existe, com o predicado da migração", () => {
  it("propostas_orcamento_liberado_idx: (empresa_id, orcamento_id) WHERE orcamento_liberado_em IS NOT NULL", async () => {
    const indice = await donoQuery<{ definicao: string }>(
      a,
      `SELECT indexdef AS definicao FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'propostas_orcamento_liberado_idx'`,
    );
    expect(indice).toHaveLength(1);
    expect(indice[0]?.definicao).toContain("(empresa_id, orcamento_id)");
    expect(indice[0]?.definicao).toContain("WHERE (orcamento_liberado_em IS NOT NULL)");
    expect(indice[0]?.definicao).not.toContain("UNIQUE");
  });
});
