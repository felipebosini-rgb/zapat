import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { criarDevolucoes, type Devolucoes } from "../src/db/devolucoes.ts";
import {
  criarDevolucoesAbertas,
  type DevolucaoAberta,
  type DevolucoesAbertas,
} from "../src/db/devolucoes-abertas.ts";
import { criarMpConexoes } from "../src/db/mp-conexoes.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  cofreDeTeste,
  comConexao,
  devolucaoVencida,
  vencerApagar,
} from "./ajudantes/mercado-pago-banco.ts";
import {
  cifradoFalso,
  confirmarComPagamento,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";

/**
 * A lista de devoluções abertas e a volta de uma `falhou` para a fila (B2a, PR F, etapa A1). Banco de
 * verdade; o Mercado Pago é o falso, e nada sai para a rede. Dinheiro em centavos, com o esperado exato.
 */

let a: Ambiente;
let devolucoes: Devolucoes;
let abertas: DevolucoesAbertas;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  devolucoes = criarDevolucoes({ comEmpresa: a.comEmpresa });
  abertas = criarDevolucoesAbertas({ comEmpresa: a.comEmpresa, cofre: cofreDeTeste(a) });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

type Motivo = "valor_diferente" | "pagamento_repetido" | "horario_ocupado" | "reserva_cancelada";

interface OpcoesAberta {
  readonly estado?: "pendente" | "falhou" | "feita";
  readonly erro?: string;
  readonly criadoEm?: Date;
  readonly motivo?: Motivo;
  readonly situacao?: string;
  readonly valorCentavos?: number;
  readonly devolvidoCentavos?: number;
  readonly mpPagamento?: string;
}

/**
 * Um pagamento a devolver e a devolução dele, como ator de pagamento (o caminho que o MP usa). O
 * estado, o erro e a data de criação vêm das opções.
 */
async function semearAberta(
  empresa: EmpresaId,
  cobrancaId: string,
  o: OpcoesAberta = {},
): Promise<{ readonly pagamentoId: string; readonly devolucaoId: string }> {
  const valor = o.valorCentavos ?? 8000;
  return a.comEmpresa(
    empresa,
    async (tx) => {
      // Nasce `approved` (o banco não aceita outra situação no INSERT de uma devolução); a situação e o
      // devolvido que o MP mandou entram depois, por UPDATE, como o `resolver` faz.
      const pagamentoId = await inserirPagamento(tx, empresa, cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: valor,
        ...(o.mpPagamento === undefined ? {} : { mpPagamento: o.mpPagamento }),
      });
      if (o.situacao !== undefined || o.devolvidoCentavos !== undefined) {
        await tx.query(
          "UPDATE public.pagamentos SET situacao = $3, devolvido_centavos = $4 WHERE empresa_id = $1 AND id = $2",
          [empresa, pagamentoId, o.situacao ?? "approved", o.devolvidoCentavos ?? 0],
        );
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos, criado_em)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))
         RETURNING id`,
        [empresa, pagamentoId, o.motivo ?? "valor_diferente", valor, o.criadoEm ?? null],
      );
      const devolucaoId = rows[0]?.id ?? "";
      await tx.query(
        "UPDATE public.devolucoes SET estado = $3, erro = $4 WHERE empresa_id = $1 AND id = $2",
        [empresa, devolucaoId, o.estado ?? "pendente", o.erro ?? null],
      );
      return { pagamentoId, devolucaoId };
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** A devolução como uma linha (para comparar antes e depois, coluna a coluna). */
async function linhaDaDevolucao(empresa: EmpresaId, devolucaoId: string): Promise<unknown> {
  const rows = await donoQuery<Record<string, unknown>>(
    a,
    "SELECT row_to_json(d)::jsonb AS linha FROM public.devolucoes d WHERE d.id = $1",
    [devolucaoId],
    empresa,
  );
  return rows[0]?.linha;
}

/** Estado, rodada e erro da devolução, como o banco grava. */
async function estadoDaDevolucao(
  empresa: EmpresaId,
  devolucaoId: string,
): Promise<{ estado: string; rodada: number; erro: string | null }> {
  const rows = await donoQuery<{ estado: string; rodada: number; erro: string | null }>(
    a,
    "SELECT estado, rodada, erro FROM public.devolucoes WHERE id = $1",
    [devolucaoId],
    empresa,
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new Error("devolução sumiu");
  }
  return linha;
}

/** Como dono: muda a conta do MP da empresa (estado e problema), no mesmo jeito que os testes de conta. */
function mudarConta(
  empresa: EmpresaId,
  conexaoId: string,
  mudanca: { estado: string; problema: string | null },
): Promise<void> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query(
      `UPDATE public.mp_conexoes
          SET estado = $3, problema = $4,
              apagar_chave_em = CASE WHEN $3 = 'encerrando' THEN now() + interval '30 days' END
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, conexaoId, mudanca.estado, mudanca.problema],
    );
  });
}

/** Pega o item da lista pelo id da devolução, ou falha. */
function itemDe(itens: readonly DevolucaoAberta[], devolucaoId: string): DevolucaoAberta {
  const item = itens.find((i) => i.id === devolucaoId);
  if (item === undefined) {
    throw new Error("devolução fora da lista");
  }
  return item;
}

/** Um mundo com a conta ligada e uma reserva paga pelo falso, com a devolução gravada no banco. */
async function cenarioFalso(
  mp: MercadoPagoFalso,
  nome = "Ana",
): Promise<{ m: Mundo; reserva: Reserva; mpPagamento: string; conexaoId: string }> {
  const base = await mundoPagamento(a, { conexao: false });
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa);
  const m = comConexao(base, conexaoId);
  const reserva = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone: fone(1),
    nome,
    checkout: true,
  });
  await mp.criarCheckout(
    credencial.acesso,
    {
      referencia: reserva.referencia,
      valorCentavos: reserva.valorCentavos,
      servicoNome: "Corte",
      criadoEm: new Date(),
      reservaAte: new Date(Date.now() + 15 * 60_000),
      chaveIdempotencia: reserva.cobrancaId,
      avisoUrl: "https://painel.teste.exemplo/avisos",
      voltaUrl: "https://painel.teste.exemplo/pagamento",
    },
    new AbortController().signal,
  );
  const mpPagamento = mp.controle.pagar(reserva.referencia);
  return { m, reserva, mpPagamento, conexaoId };
}

describe("F11. a lista e o que ela mostra", () => {
  it("pendente, falhou e feita de reservas diferentes: 2 itens de 8000, na ordem de criado_em", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(1),
      nome: "Ana Souza",
    });
    const r2 = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "11:00"),
      telefone: fone(2),
      nome: "Bia Lima",
    });
    const r3 = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "15:00"),
      telefone: fone(3),
      nome: "Caio",
    });
    const base = Date.now() - 3_600_000;
    const d2 = await semearAberta(m.empresa, r2.cobrancaId, {
      estado: "falhou",
      erro: "saldo_insuficiente",
      criadoEm: new Date(base + 1000),
    });
    const d1 = await semearAberta(m.empresa, r1.cobrancaId, {
      estado: "pendente",
      criadoEm: new Date(base),
    });
    await semearAberta(m.empresa, r3.cobrancaId, {
      estado: "feita",
      criadoEm: new Date(base + 2000),
    });

    const { itens, haMais } = await abertas.listar(m.empresa);
    expect(haMais).toBe(false);
    expect(itens.map((i) => i.id)).toEqual([d1.devolucaoId, d2.devolucaoId]);
    expect(itens.map((i) => i.valorCentavos)).toEqual([8000, 8000]);
    expect(itens.map((i) => i.devolvidoCentavos)).toEqual([0, 0]);

    const primeiro = itemDe(itens, d1.devolucaoId);
    expect(primeiro.clienteNome).toBe("Ana Souza");
    expect(primeiro.servicoNome).toBe("Corte");
    expect(primeiro.agendamentoId).toBe(r1.agendamentoId);
    expect(primeiro.inicio.getTime()).toBe(sp(diaDeHoje(5), "10:00").getTime());
    expect(primeiro.motivo).toBe("valor_diferente");
    expect(primeiro.situacao.tipo).toBe("em_andamento");

    const segundo = itemDe(itens, d2.devolucaoId);
    expect(segundo.situacao).toEqual({ tipo: "falhou", codigo: "saldo_insuficiente" });
    expect(segundo.clienteNome).toBe("Bia Lima");
    expect(segundo.agendamentoId).toBe(r2.agendamentoId);
  });
});

describe("F11g. a hora da próxima tentativa", () => {
  it("pendente vencida não mostra hora; com a próxima tentativa no futuro, mostra a hora", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(24) });
    const r2 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "11:00"), telefone: fone(25) });
    const vencida = await semearAberta(m.empresa, r1.cobrancaId, { estado: "pendente" });
    const futura = await semearAberta(m.empresa, r2.cobrancaId, { estado: "pendente" });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET proxima_em = clock_timestamp() + interval '10 minutes' WHERE empresa_id = $1 AND id = $2",
          [m.empresa, futura.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, vencida.devolucaoId).situacao).toEqual({
      tipo: "em_andamento",
      proximaEm: null,
    });
    const situacao = itemDe(itens, futura.devolucaoId).situacao;
    expect(situacao.tipo).toBe("em_andamento");
    if (situacao.tipo === "em_andamento") {
      expect(situacao.proximaEm?.getTime() ?? 0).toBeGreaterThan(Date.now() + 9 * 60_000);
    }
  });
});

describe("F11b e F11c. o que sai da lista e o que fica", () => {
  it("falhou com pagamento refunded e falhou com devolvido igual ao valor ficam fora", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(4) });
    const r2 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "11:00"), telefone: fone(5) });
    await semearAberta(m.empresa, r1.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      situacao: "refunded",
      devolvidoCentavos: 8000,
    });
    await semearAberta(m.empresa, r2.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      devolvidoCentavos: 8000,
    });
    const { itens } = await abertas.listar(m.empresa);
    expect(itens).toEqual([]);
  });

  it("falhou com pagamento refunded e devolvido zero (só a situação) fica fora", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(26) });
    await semearAberta(m.empresa, r.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      situacao: "refunded",
      devolvidoCentavos: 0,
    });
    const { itens } = await abertas.listar(m.empresa);
    expect(itens).toEqual([]);
  });

  it("falhou com devolvido de 3000 fica na lista, com devolvidoCentavos 3000", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(6) });
    const d = await semearAberta(m.empresa, r.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      devolvidoCentavos: 3000,
    });
    const { itens } = await abertas.listar(m.empresa);
    expect(itens.map((i) => i.id)).toEqual([d.devolucaoId]);
    expect(itens[0]?.devolvidoCentavos).toBe(3000);
    expect(itens[0]?.valorCentavos).toBe(8000);
  });
});

describe("F11d. atendimento remarcado", () => {
  it("pago, remarcado e com segundo pagamento a devolver: o horário é o do atual", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(7),
      nome: "Dani",
    });
    await confirmarComPagamento(a, m, r);
    const novoInicio = sp(diaDeHoje(6), "15:00");
    const novoFim = sp(diaDeHoje(6), "15:30");
    const novo = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        await tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [
          r.agendamentoId,
        ]);
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome, preco_centavos,
              origem, cliente_id, remarcado_de_id)
           SELECT empresa_id, profissional_id, servico_id,
                  tstzrange($2::timestamptz, $3::timestamptz, '[)'), 'confirmado', cliente_nome,
                  preco_centavos, origem, cliente_id, id
             FROM public.agendamentos WHERE id = $1
           RETURNING id`,
          [r.agendamentoId, novoInicio, novoFim],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: a.ator },
    );
    const d = await semearAberta(m.empresa, r.cobrancaId, {
      motivo: "pagamento_repetido",
      estado: "pendente",
    });
    const { itens } = await abertas.listar(m.empresa);
    const item = itemDe(itens, d.devolucaoId);
    expect(item.agendamentoId).toBe(novo);
    expect(item.inicio.getTime()).toBe(novoInicio.getTime());
    expect(item.clienteNome).toBe("Dani");
    expect(item.motivo).toBe("pagamento_repetido");
  });
});

describe("F11e. nome que não abre", () => {
  it("nome cifrado com bytes ruins vira 'nome indisponível' só naquele item", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(8),
      nome: "Eva",
    });
    const r2 = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "11:00"),
      telefone: fone(9),
      nome: "Fabi",
    });
    const d1 = await semearAberta(m.empresa, r1.cobrancaId);
    const d2 = await semearAberta(m.empresa, r2.cobrancaId);
    // O gatilho de transição recusa trocar o nome (`agendamento_imutavel`). Como dono, desliga-o só
    // para esta semente e liga de volta na mesma transação.
    await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      await c.query("ALTER TABLE public.agendamentos DISABLE TRIGGER agendamentos_1_transicao");
      await c.query("UPDATE public.agendamentos SET cliente_nome = $2 WHERE id = $1", [
        r2.agendamentoId,
        cifradoFalso(),
      ]);
      await c.query("ALTER TABLE public.agendamentos ENABLE TRIGGER agendamentos_1_transicao");
    });
    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, d1.devolucaoId).clienteNome).toBe("Eva");
    expect(itemDe(itens, d2.devolucaoId).clienteNome).toBe("nome indisponível");
  });
});

describe("F11f. limite de 100 e haMais", () => {
  it("101 abertas: 100 itens e haMais, sem a mais nova; com uma feita, 100 e sem haMais", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(10) });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          `WITH seq AS (SELECT g FROM generate_series(1, 101) g),
                p AS (
                  INSERT INTO public.pagamentos
                    (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos,
                     devolvido_centavos, destino, aprovado_em)
                  SELECT $1, $2, (7000000 + seq.g)::text, 'approved', 8000, 0, 'devolver', now()
                    FROM seq
                  RETURNING id, mp_pagamento
                )
           INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos, criado_em)
           SELECT $1, p.id, 'valor_diferente', 8000,
                  now() - make_interval(secs => 200 - (p.mp_pagamento::int - 7000000))
             FROM p`,
          [m.empresa, r.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const { itens, haMais } = await abertas.listar(m.empresa);
    expect(itens).toHaveLength(100);
    expect(haMais).toBe(true);
    const [maisNova] = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.devolucoes WHERE empresa_id = $1 ORDER BY criado_em DESC LIMIT 1",
      [m.empresa],
      m.empresa,
    );
    expect(itens.some((i) => i.id === maisNova?.id)).toBe(false);

    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET estado = 'feita' WHERE empresa_id = $1 AND id = $2",
          [m.empresa, maisNova?.id],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const depois = await abertas.listar(m.empresa);
    expect(depois.itens).toHaveLength(100);
    expect(depois.haMais).toBe(false);
  });
});

describe("F12. reabrir e devolver", () => {
  it("falhou vira pendente com rodada 1; o devolver consulta antes e usa a chave <id>-1; depois feita", async () => {
    const mp = mpFalsoDeProducao();
    const { m, reserva, mpPagamento } = await cenarioFalso(mp);
    const d = await semearAberta(m.empresa, reserva.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      mpPagamento,
    });
    expect(await abertas.reabrir(m.empresa, a.ator, d.devolucaoId)).toBe("reaberta");
    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "pendente",
      rodada: 1,
      erro: "recusado",
    });

    const pecas = pecasDePagamento(a, mp, logCapturado());
    expect(mp.controle.chamadas.consultarPagamento).toBe(0);
    expect(await pecas.devolucao.devolver(m.empresa, d.devolucaoId)).toBe("feita");
    expect(mp.controle.chamadas.consultarPagamento).toBe(1);
    expect(mp.controle.devolucoes.map((x) => x.chaveIdempotencia)).toEqual([`${d.devolucaoId}-1`]);
    expect((await estadoDaDevolucao(m.empresa, d.devolucaoId)).estado).toBe("feita");
    expect(await abertas.reabrir(m.empresa, a.ator, d.devolucaoId)).toBe("ja_feita");
  });
});

describe("F13. a resposta do MP se perdeu", () => {
  it("o MP já devolveu: reabrir e devolver registram feita, sem segunda devolução no MP", async () => {
    const mp = mpFalsoDeProducao();
    const { m, reserva, mpPagamento } = await cenarioFalso(mp, "Gil");
    const d = await semearAberta(m.empresa, reserva.cobrancaId, {
      estado: "pendente",
      mpPagamento,
    });
    const pecas = pecasDePagamento(a, mp, logCapturado());
    mp.controle.perderRespostas.devolver = 1;
    expect(await pecas.devolucao.devolver(m.empresa, d.devolucaoId)).toBe("repetir");
    expect(mp.controle.devolucoes).toHaveLength(1);

    // Simula as doze tentativas gastas: a devolução ficou falhou.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET estado = 'falhou', tentativas = 0 WHERE empresa_id = $1 AND id = $2",
          [m.empresa, d.devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await abertas.reabrir(m.empresa, a.ator, d.devolucaoId)).toBe("reaberta");
    expect(await pecas.devolucao.devolver(m.empresa, d.devolucaoId)).toBe("feita");
    expect(mp.controle.devolucoes).toHaveLength(1);
  });
});

describe("F14. duas reaberturas", () => {
  it("em sequência: a segunda acha em andamento; em paralelo, 20 rodadas: um reaberta e um em andamento, rodada 1", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(12) });
    const seq = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    expect(await abertas.reabrir(m.empresa, a.ator, seq.devolucaoId)).toBe("reaberta");
    expect(await abertas.reabrir(m.empresa, a.ator, seq.devolucaoId)).toBe("ja_em_andamento");
    expect((await estadoDaDevolucao(m.empresa, seq.devolucaoId)).rodada).toBe(1);

    for (let i = 0; i < 20; i += 1) {
      const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
      const [x, y] = await Promise.all([
        abertas.reabrir(m.empresa, a.ator, d.devolucaoId),
        abertas.reabrir(m.empresa, a.ator, d.devolucaoId),
      ]);
      expect([x, y].sort()).toEqual(["ja_em_andamento", "reaberta"]);
      expect((await estadoDaDevolucao(m.empresa, d.devolucaoId)).rodada).toBe(1);
    }
  });
});

describe("F15. o que não muda nada", () => {
  it("pendente, feita, id inexistente e id malformado: respostas certas e linha igual", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(13) });
    const r2 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "11:00"), telefone: fone(14) });
    const pendente = await semearAberta(m.empresa, r1.cobrancaId, { estado: "pendente" });
    const feita = await semearAberta(m.empresa, r2.cobrancaId, { estado: "feita" });
    const antesP = await linhaDaDevolucao(m.empresa, pendente.devolucaoId);
    const antesF = await linhaDaDevolucao(m.empresa, feita.devolucaoId);

    expect(await abertas.reabrir(m.empresa, a.ator, pendente.devolucaoId)).toBe("ja_em_andamento");
    expect(await abertas.reabrir(m.empresa, a.ator, feita.devolucaoId)).toBe("ja_feita");
    expect(await abertas.reabrir(m.empresa, a.ator, randomUUID())).toBeNull();
    expect(await abertas.reabrir(m.empresa, a.ator, "nao-e-um-uuid")).toBeNull();

    expect(await linhaDaDevolucao(m.empresa, pendente.devolucaoId)).toEqual(antesP);
    expect(await linhaDaDevolucao(m.empresa, feita.devolucaoId)).toEqual(antesF);
  });
});

describe("F16. outra empresa", () => {
  it("empresa B não lista nem reabre o que é da A; a A fica igual", async () => {
    const ma = await mundoPagamento(a);
    const mb = await mundoPagamento(a);
    const ra = await semearReserva(a, ma, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(15),
    });
    const d = await semearAberta(ma.empresa, ra.cobrancaId, { estado: "falhou", erro: "recusado" });
    const antes = await linhaDaDevolucao(ma.empresa, d.devolucaoId);

    expect((await abertas.listar(mb.empresa)).itens).toEqual([]);
    expect(await abertas.reabrir(mb.empresa, a.ator, d.devolucaoId)).toBeNull();
    expect(await linhaDaDevolucao(ma.empresa, d.devolucaoId)).toEqual(antes);
    expect((await abertas.listar(ma.empresa)).itens.map((i) => i.id)).toEqual([d.devolucaoId]);
  });
});

describe("F17. a rodada nova sem saldo", () => {
  it("reabrir e tentar até acabar: volta a falhou, rodada 1, erro recusado", async () => {
    const mp = mpFalsoDeProducao();
    const { m, reserva, mpPagamento } = await cenarioFalso(mp, "Hugo");
    const d = await semearAberta(m.empresa, reserva.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      mpPagamento,
    });
    mp.controle.semSaldo = true;
    expect(await abertas.reabrir(m.empresa, a.ator, d.devolucaoId)).toBe("reaberta");
    const pecas = pecasDePagamento(a, mp, logCapturado());
    let resultado = "";
    for (let i = 0; i < 12 && resultado !== "falhou"; i += 1) {
      await devolucaoVencida(a, m.empresa, d.devolucaoId);
      resultado = await pecas.devolucao.devolver(m.empresa, d.devolucaoId);
    }
    expect(resultado).toBe("falhou");
    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "falhou",
      rodada: 1,
      erro: "recusado",
    });
    expect(mp.controle.devolucoes).toHaveLength(0);
  });
});

describe("F18. conta parada", () => {
  it("pendente e falhou, com conta sem_acesso e com conta encerrando sem acesso: conta_parada com o número", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(16) });
    const r2 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "11:00"), telefone: fone(17) });
    const pendente = await semearAberta(m.empresa, r1.cobrancaId, { estado: "pendente" });
    const falhou = await semearAberta(m.empresa, r2.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
    });

    await mudarConta(m.empresa, m.conexao, { estado: "sem_acesso", problema: null });
    let { itens } = await abertas.listar(m.empresa);
    for (const d of [pendente, falhou]) {
      expect(itemDe(itens, d.devolucaoId).situacao).toEqual({
        tipo: "conta_parada",
        mpUsuario: "1234567890",
      });
    }

    await mudarConta(m.empresa, m.conexao, { estado: "encerrando", problema: "sem_acesso" });
    ({ itens } = await abertas.listar(m.empresa));
    for (const d of [pendente, falhou]) {
      expect(itemDe(itens, d.devolucaoId).situacao).toEqual({
        tipo: "conta_parada",
        mpUsuario: "1234567890",
      });
    }
  });
});

describe("F22. contestação e código", () => {
  it("pagamento charged_back vira contestada; a falha 'contestado' com pagamento approved vira falhou com o código; em_andamento e codigo_novo viram falhou", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(18) });
    const r2 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "11:00"), telefone: fone(19) });
    const r3 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "15:00"), telefone: fone(20) });
    const r4 = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "16:00"), telefone: fone(23) });
    const contestado = await semearAberta(m.empresa, r1.cobrancaId, {
      estado: "falhou",
      erro: "contestado",
      situacao: "charged_back",
    });
    const encerrada = await semearAberta(m.empresa, r4.cobrancaId, {
      estado: "falhou",
      erro: "contestado",
    });
    const emAndamento = await semearAberta(m.empresa, r2.cobrancaId, {
      estado: "falhou",
      erro: "em_andamento",
    });
    const novo = await semearAberta(m.empresa, r3.cobrancaId, {
      estado: "falhou",
      erro: "codigo_novo",
    });
    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, contestado.devolucaoId).situacao).toEqual({ tipo: "contestada" });
    expect(itemDe(itens, encerrada.devolucaoId).situacao).toEqual({
      tipo: "falhou",
      codigo: "contestado",
    });
    expect(itemDe(itens, emAndamento.devolucaoId).situacao).toEqual({
      tipo: "falhou",
      codigo: "em_andamento",
    });
    expect(itemDe(itens, novo.devolucaoId).situacao).toEqual({
      tipo: "falhou",
      codigo: "codigo_novo",
    });
  });

  it("pagamento charged_back, devolução pendente e conta sem_acesso: contestada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(21) });
    const d = await semearAberta(m.empresa, r.cobrancaId, {
      estado: "pendente",
      situacao: "charged_back",
    });
    await mudarConta(m.empresa, m.conexao, { estado: "sem_acesso", problema: null });
    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, d.devolucaoId).situacao).toEqual({ tipo: "contestada" });
  });
});

describe("F23. conta desligada", () => {
  it("conta desligada (chave apagada, como no DV7) vira conta_desligada com o número", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(22) });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [r.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    const mp = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: cofreDeTeste(a) });
    await mp.desligar(m.empresa, a.ator);
    await vencerApagar(a, m.empresa, m.conexao);
    // A chave só se apaga sem devolução pendente da conta: a devolução entra depois.
    expect(await mp.apagarChave(m.empresa, m.conexao)).toBe("apagada");
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "pendente" });

    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, d.devolucaoId).situacao).toEqual({
      tipo: "conta_desligada",
      mpUsuario: "1234567890",
    });
  });
});

describe("F24. reabrir com a conta parada", () => {
  it("reaberta, rodada 1; o laço responde parada sem chamar o devolver do MP; a lista segue conta_parada", async () => {
    const mp = mpFalsoDeProducao();
    const { m, reserva, mpPagamento } = await cenarioFalso(mp, "Ivo");
    const d = await semearAberta(m.empresa, reserva.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      mpPagamento,
    });
    await mudarConta(m.empresa, m.conexao, { estado: "sem_acesso", problema: null });

    expect(await abertas.reabrir(m.empresa, a.ator, d.devolucaoId)).toBe("reaberta");
    expect((await estadoDaDevolucao(m.empresa, d.devolucaoId)).rodada).toBe(1);

    const pecas = pecasDePagamento(a, mp, logCapturado());
    expect(await pecas.devolucao.devolver(m.empresa, d.devolucaoId)).toBe("parada");
    expect(mp.controle.chamadas.devolver).toBe(0);
    expect(mp.controle.devolucoes).toHaveLength(0);

    const { itens } = await abertas.listar(m.empresa);
    expect(itemDe(itens, d.devolucaoId).situacao.tipo).toBe("conta_parada");
  });
});

describe("Equivalência. a lista e o laço dizem o mesmo", () => {
  it("para cada estado de conta e problema, reservar responde parada se e só se a lista diz conta parada ou desligada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(23) });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "pendente" });
    const estados = ["ligada", "encerrando", "sem_acesso", "desligada"] as const;
    const problemas = [null, "sem_acesso"] as const;
    for (const estado of estados) {
      for (const problema of problemas) {
        await mudarConta(m.empresa, m.conexao, { estado, problema });
        await devolucaoVencida(a, m.empresa, d.devolucaoId);
        const { itens } = await abertas.listar(m.empresa);
        const tipo = itemDe(itens, d.devolucaoId).situacao.tipo;
        const resposta = await devolucoes.reservar(m.empresa, d.devolucaoId);
        const parada = resposta.tipo === "parada";
        const listaDiz = tipo === "conta_parada" || tipo === "conta_desligada";
        expect(parada, `${estado}/${problema ?? "nulo"}`).toBe(listaDiz);
      }
    }
  });
});

describe("Fachada. tentarDevolucaoDeNovo acorda o laço só quando reabre", () => {
  it("acorda em reaberta; não acorda em em andamento, feita, inexistente ou sem id", async () => {
    const mp = mpFalsoDeProducao();
    const pagamento = pagamentoOnlineDeTeste(a, mp, logCapturado());
    const acordar = vi.spyOn(pagamento.laco, "acordar").mockImplementation(() => undefined);
    const { m, reserva, mpPagamento } = await cenarioFalso(mp, "Lia");
    const falhou = await semearAberta(m.empresa, reserva.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      mpPagamento,
    });
    const feita = await semearAberta(m.empresa, reserva.cobrancaId, { estado: "feita" });

    expect(await pagamento.tentarDevolucaoDeNovo(m.empresa, a.ator, falhou.devolucaoId)).toBe(
      "reaberta",
    );
    expect(acordar).toHaveBeenCalledTimes(1);
    expect(await pagamento.tentarDevolucaoDeNovo(m.empresa, a.ator, falhou.devolucaoId)).toBe(
      "ja_em_andamento",
    );
    expect(await pagamento.tentarDevolucaoDeNovo(m.empresa, a.ator, feita.devolucaoId)).toBe(
      "ja_feita",
    );
    expect(await pagamento.tentarDevolucaoDeNovo(m.empresa, a.ator, randomUUID())).toBeNull();
    expect(acordar).toHaveBeenCalledTimes(1);
    acordar.mockRestore();
  });
});
