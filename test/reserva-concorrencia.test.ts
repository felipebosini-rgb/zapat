import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarPagamentos, type EfeitoResolucao } from "../src/db/pagamentos.ts";
import {
  criarSecretariaAgenda,
  type ResultadoConfirmacao,
  type SecretariaAgenda,
} from "../src/db/secretaria-agenda.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, type LinkDeTeste, linkDe, tokenNovo } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  donoQuery,
  type Mundo,
  mundoPagamento,
  semearPropostaComOrcamento,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  contar,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * Concorrência da reserva com cobrança (fatia B1, PR C, C1 etapa 2): a secretária e o link disputando
 * o mesmo horário; o "sim" e a conta do Mercado Pago sendo desligada; e três operações juntas no
 * mesmo profissional (o "sim", a marcação pelo link e o pagamento atrasado de uma reserva liberada).
 * Banco de verdade, conexões de verdade. Nenhuma rodada pode dar erro interno nem `40P01`.
 */

let a: Ambiente;
let s: Secretaria;
let sCobra: SecretariaAgenda;
let link: LinkDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
  sCobra = criarSecretariaAgenda({
    comEmpresa: a.comEmpresa,
    cofre: obterCofre(),
    cobranca: { ambiente: "producao" },
  });
  link = linkDe(a, undefined, true);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Uma conversa do WhatsApp do cliente `n`; a proposta de marcar o serviço pago às 10:00 com cobrança. */
async function propostaCobrada(
  m: Mundo,
  n: number,
  servico = m.servicoPago,
): Promise<{ c: Awaited<ReturnType<typeof abrirConversa>>; propostaId: string }> {
  const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });
  const p = await sCobra.proporMarcacao(
    ctxDe(c),
    await vezDe(s, c),
    {
      servicoId: servico,
      profissionalId: m.profissional,
      inicio: sp(DIA, "10:00"),
      nomeCliente: "Cliente",
    },
    1,
  );
  if (!p.ok) {
    throw new Error(`proposta recusada: ${p.motivo}`);
  }
  return { c, propostaId: p.propostaId };
}

async function confirmarCobrada(c: Awaited<ReturnType<typeof abrirConversa>>, propostaId: string) {
  return sCobra.confirmarProposta(ctxDe(c), await vezDe(s, c), propostaId);
}

describe("2ª leitura do serviço. o serviço passa a cobrar enquanto a confirmação espera o profissional", () => {
  it("a 1ª leitura não cobra e a 2ª cobra: indisponivel (e não exige_pagamento), nada gravado", async () => {
    const m = await mundoPagamento(a);
    // Serviço que não cobra: a proposta nasce sem pagamento (paga_ao_reservar falso).
    const { c, propostaId } = await propostaCobrada(m, 1, m.servicoLivre);
    // A transação do dono trava o profissional: a confirmação lê o serviço (cobra) e espera.
    await a.dono.query("BEGIN");
    let r: Awaited<ReturnType<typeof confirmarCobrada>>;
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [m.empresa, a.ator],
      );
      await a.dono.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
        m.profissional,
      ]);
      const espera = confirmarCobrada(c, propostaId);
      await esperarTravaNaConfirmacao();
      // O serviço passa a cobrar por outra conexão, depois da 1ª leitura. Sem a 2ª leitura, o
      // INSERT sem pagamento cairia no gatilho (exige_pagamento); com ela, a recusa é indisponivel.
      await a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
            m.servicoLivre,
          ]),
        { atorId: a.ator },
      );
      await a.dono.query("COMMIT");
      r = await espera;
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    expect(r).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await contar(a, m.empresa, "agendamentos")).toBe(0);
    expect(await contar(a, m.empresa, "cobrancas")).toBe(0);
  });
});

/** Espera até alguma operação ficar presa numa trava (a confirmação já leu e está no profissional). */
async function esperarTravaNaConfirmacao(): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted",
    );
    if ((rows[0]?.n ?? 0) > 0) {
      return;
    }
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error("a confirmação não chegou à trava do profissional");
}

describe("PG63. secretária e link no mesmo horário, em paralelo, 20 rodadas", () => {
  it("sempre exatamente um agendamento ocupando o horário; nenhum erro interno nem 40P01", async () => {
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const { c, propostaId } = await propostaCobrada(m, 1);
      const [confirmou, marcou] = await Promise.all([
        confirmarCobrada(c, propostaId),
        link.marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servicoPago,
            profissionalId: m.profissional,
            inicio: sp(DIA, "10:00"),
            nome: "Outra cliente",
            telefone: fone(2),
          },
          tokenNovo(),
        ),
      ]);
      const ocupando = await contar(
        a,
        m.empresa,
        "agendamentos",
        "status IN ('proposto', 'confirmado')",
      );
      expect(ocupando, `rodada ${i}`).toBe(1);
      expect((confirmou.ok ? 1 : 0) + (marcou.ok ? 1 : 0), `rodada ${i}`).toBe(1);
    }
  }, 240_000);
});

describe("R2-8. conta desligada em paralelo com o 'sim', 20 rodadas", () => {
  it("ou a reserva com a conta ligada na hora, ou pagamento_indisponivel; sem erro interno", async () => {
    let reservas = 0;
    let recusas = 0;
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const { c, propostaId } = await propostaCobrada(m, 1);
      const [r] = await Promise.all([
        confirmarCobrada(c, propostaId),
        comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
          d.query("UPDATE public.mp_conexoes SET estado = 'desligada' WHERE empresa_id = $1", [
            m.empresa,
          ]),
        ),
      ]);
      if (r.ok) {
        reservas += 1;
        expect(r.pagamento?.situacao, `rodada ${i}`).toBe("abrindo");
        expect(await contar(a, m.empresa, "cobrancas"), `rodada ${i}`).toBe(1);
      } else {
        recusas += 1;
        expect(r, `rodada ${i}`).toEqual({ ok: false, motivo: "pagamento_indisponivel" });
        expect(await contar(a, m.empresa, "agendamentos"), `rodada ${i}`).toBe(0);
      }
    }
    expect(reservas + recusas).toBe(20);
  }, 240_000);
});

describe("R2-6. secretária, link e pagamento atrasado do mesmo profissional, 40 rodadas", () => {
  it("nenhum 40P01 nem erro; cada operação dá certo em pelo menos 10 rodadas", async () => {
    let sucessosSim = 0;
    let sucessosLink = 0;
    let sucessosPix = 0;
    for (let i = 0; i < 40; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const { c, propostaId } = await propostaCobrada(m, 100 + i * 3);
      // Reserva liberada às 16:00 (o Pix dela chega depois, do mesmo profissional).
      const antiga = await semearReserva(a, m, {
        inicio: sp(DIA, "16:00"),
        telefone: fone(100 + i * 3 + 1),
        checkout: true,
        ...vencida(),
      });
      expect(await pagamentos().liberar(m.empresa, antiga.agendamentoId)).toBe("liberado");

      const [sim, marcou, pix] = await Promise.all([
        confirmarCobrada(c, propostaId),
        link.marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servicoLivre,
            profissionalId: m.profissional,
            inicio: sp(DIA, "11:00"),
            nome: "Outra cliente",
            telefone: fone(100 + i * 3 + 2),
          },
          tokenNovo(),
        ),
        pagamentos().resolver(
          m.empresa,
          antiga.cobrancaId,
          aprovado(antiga.referencia, String(800_000 + i)),
        ),
      ]);
      if (sim.ok) {
        sucessosSim += 1;
      }
      if (marcou.ok) {
        sucessosLink += 1;
      }
      if (pix.efeito === "confirmado") {
        sucessosPix += 1;
      }
    }
    expect(sucessosSim).toBeGreaterThanOrEqual(10);
    expect(sucessosLink).toBeGreaterThanOrEqual(10);
    expect(sucessosPix).toBeGreaterThanOrEqual(10);
  }, 480_000);
});

describe("C1-10 em paralelo. 'desisti' e pagamento da mesma reserva, 20 rodadas", () => {
  it("ou confirmado (e o 'desisti' recusa) ou cancelado com o Pix devolvido; nunca cancelado com o dinheiro retido", async () => {
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const reserva = await semearReserva(a, m, {
        inicio: sp(DIA, "10:00"),
        telefone: fone(1),
        checkout: true,
      });
      const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
      // Com a opção de cobrança: sem ela a reserva `proposto` não é achada (nao_encontrado).
      const proposta = await sCobra.proporCancelamento(
        ctxDe(c),
        await vezDe(s, c),
        reserva.agendamentoId,
        1,
      );
      if (!proposta.ok) {
        throw new Error(`proposta de desistir recusada: ${proposta.motivo} (rodada ${i})`);
      }
      const vez = await vezDe(s, c);
      const [desisti, pix] = await Promise.all([
        s.agenda.confirmarProposta(ctxDe(c), vez, proposta.propostaId),
        pagamentos().resolver(
          m.empresa,
          reserva.cobrancaId,
          aprovado(reserva.referencia, `92${String(i).padStart(4, "0")}`),
        ),
      ]);
      const status = await statusDoAgendamento(a, m.empresa, reserva.agendamentoId);
      if (pix.efeito === "confirmado") {
        expect(status, `rodada ${i}`).toBe("confirmado");
        expect(desisti.ok, `rodada ${i}`).toBe(false);
      } else {
        expect(pix, `rodada ${i}`).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
        expect(status, `rodada ${i}`).toBe("cancelado");
        expect(desisti.ok, `rodada ${i}`).toBe(true);
      }
    }
  }, 240_000);
});

/** Espera `ms` milissegundos (a corrida de C1-6 precisa de atrasos pequenos e variados). */
const esperar = (ms: number): Promise<void> => new Promise((resolver) => setTimeout(resolver, ms));

/** O código do banco (ou da regra) de um erro, sem ler a mensagem. */
function codigoDe(erro: unknown): string {
  const x = erro as { code?: string; codigo?: string };
  return x.code ?? x.codigo ?? "sem_codigo";
}

type Liquidado<T> =
  { readonly ok: true; readonly valor: T } | { readonly ok: false; readonly codigo: string };

/** Roda `f` já (a partida conta para a corrida) e devolve o valor ou o código do erro. */
function liquidar<T>(f: () => Promise<T>): Promise<Liquidado<T>> {
  return f().then(
    (valor): Liquidado<T> => ({ ok: true, valor }),
    (erro: unknown): Liquidado<T> => ({ ok: false, codigo: codigoDe(erro) }),
  );
}

/** Dispara o Pix e o "sim" na ordem `primeiro` e devolve os dois, sempre na ordem (pix, sim). */
async function emParalelo(
  primeiro: "pix" | "sim",
  pixF: () => Promise<EfeitoResolucao>,
  simF: () => Promise<ResultadoConfirmacao>,
): Promise<[Liquidado<EfeitoResolucao>, Liquidado<ResultadoConfirmacao>]> {
  if (primeiro === "pix") {
    const pix = liquidar(pixF);
    const sim = liquidar(simF);
    return [await pix, await sim];
  }
  const sim = liquidar(simF);
  const pix = liquidar(pixF);
  return [await pix, await sim];
}

/**
 * Uma reserva de 6400 vencida, com o orçamento liberado, e em paralelo: o Pix dela (`resolver`) e o
 * "sim" de uma proposta nova com o mesmo orçamento, na mesma conversa. Quem chega primeiro fica com o
 * orçamento; o outro perde com `orcamento_usado`. Em cada rodada: um só ganha, o Pix que perde volta
 * como devolução de 6400, e só uma proposta confirmada usa o orçamento (`orcamento_liberado_em` nula).
 * Nenhum erro, nem `40P01`, pode sair de qualquer das duas pontas.
 */
async function rodadasDoOrcamento(mesmoProfissional: boolean): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await limparTudo(a);
    const m = await mundoPagamento(a);
    const outro = mesmoProfissional
      ? m.profissional
      : await semearProfissional(a, m.empresa, {
          nome: "Ana",
          servicos: [m.servicoPago, m.servicoLivre],
        });
    const antiga = await semearPropostaComOrcamento(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      reservaVencida: true,
    });
    expect(await pagamentos().liberar(m.empresa, antiga.agendamentoId), `rodada ${i}`).toBe(
      "liberado",
    );
    const c = antiga.conversa;
    // O "sim" novo é da mesma conversa (o orçamento é do telefone) e do outro horário ou profissional.
    const p = await sCobra.proporMarcacao(
      ctxDe(c),
      await vezDe(s, c),
      {
        servicoId: m.servicoPago,
        profissionalId: outro,
        inicio: sp(DIA, mesmoProfissional ? "11:00" : "10:00"),
        nomeCliente: "Cliente",
      },
      2,
    );
    if (!p.ok) {
      throw new Error(`rodada ${i}: proposta recusada: ${p.motivo}`);
    }
    const vez = await vezDe(s, c);
    // O Pix chega ao banco entre 0 e 15 ms depois, conforme a rodada, e a ordem de partida alterna.
    // Sem isso, o "sim" (que lê o estado antes de travar) chega sempre depois e só o Pix ganha: o
    // ramo da devolução nunca roda. Medido na cópia de mutantes: 8 rodadas com o Pix e 32 com o "sim".
    const atrasoDoPix = [0, 1, 2, 3, 4, 6, 8, 10, 12, 15][i % 10] ?? 0;
    const pixF = () =>
      esperar(atrasoDoPix).then(() =>
        pagamentos().resolver(
          m.empresa,
          antiga.cobrancaId,
          aprovado(antiga.referencia, String(910_000 + i), 6400),
        ),
      );
    const simF = () => sCobra.confirmarProposta(ctxDe(c), vez, p.propostaId);
    const [pix, sim] =
      i % 2 === 0 ? await emParalelo("pix", pixF, simF) : await emParalelo("sim", pixF, simF);
    expect(
      [pix.ok ? null : pix.codigo, sim.ok ? null : sim.codigo],
      `rodada ${i}: erro interno ou 40P01`,
    ).toEqual([null, null]);

    const pixValor = pix.ok ? pix.valor : null;
    const simValor = sim.ok ? sim.valor : null;
    const pixGanhou = pixValor?.efeito === "confirmado";
    const simGanhou = simValor?.ok === true;
    expect(Number(pixGanhou) + Number(simGanhou), `rodada ${i}: quem ficou com o orçamento`).toBe(
      1,
    );
    if (pixGanhou) {
      expect(simValor, `rodada ${i}`).toEqual({ ok: false, motivo: "orcamento_usado" });
    } else {
      expect(pixValor, `rodada ${i}`).toEqual({ efeito: "devolver", motivo: "orcamento_usado" });
      expect(simValor?.ok === true && simValor.pagamento?.valorCentavos, `rodada ${i}`).toBe(6400);
    }

    const devolvidos = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.devolucoes WHERE motivo = 'orcamento_usado' AND valor_centavos = 6400",
      [],
      m.empresa,
    );
    expect(devolvidos[0]?.n, `rodada ${i}: devolução do Pix que perdeu`).toBe(pixGanhou ? 0 : 1);

    const emUso = await donoQuery<{ n: number }>(
      a,
      `SELECT count(*)::int AS n FROM public.propostas_agendamento
        WHERE empresa_id = $1 AND orcamento_id = $2 AND estado = 'confirmada'
          AND orcamento_liberado_em IS NULL`,
      [m.empresa, antiga.orcamentoId],
      m.empresa,
    );
    expect(emUso[0]?.n, `rodada ${i}: propostas confirmadas com o orçamento em uso`).toBe(1);
    const livre = await donoQuery<{ v: boolean }>(
      a,
      "SELECT app.orcamento_livre($1::uuid) AS v",
      [antiga.orcamentoId],
      m.empresa,
    );
    expect(livre[0]?.v, `rodada ${i}`).toBe(false);
  }
}

describe("C1-6. Pix antigo e 'sim' novo com o mesmo orçamento, em paralelo, profissionais diferentes", () => {
  it("20 rodadas: sempre um só fica com o orçamento; nenhum 40P01 nem erro interno", async () => {
    await rodadasDoOrcamento(false);
  }, 240_000);
});

describe("C1-6b. Pix antigo e 'sim' novo com o mesmo orçamento, em paralelo, no mesmo profissional", () => {
  it("20 rodadas: sempre um só fica com o orçamento; nenhum 40P01 nem erro interno", async () => {
    await rodadasDoOrcamento(true);
  }, 240_000);
});
