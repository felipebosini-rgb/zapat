import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as ag from "../src/db/agenda.ts";
import { acharOuCriarCliente } from "../src/db/clientes.ts";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, hashDe } from "./ajudantes/link-marcacao.ts";
import {
  cifradoFalso,
  confirmarComPagamento,
  DIA,
  donoQuery,
  expirarPeloPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Regras do banco da cobrança na reserva que a revisão achou sem teste (correção 1 da PR A): as
 * regras de dinheiro (D1), a migração corrigida (§2) e a conta da devolução. Cada teste troca um
 * caso e espera o código do banco; a transação é desfeita no fim, salvo onde o teste confirma.
 */

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const LINK: ContaId = ATOR_LINK_PUBLICO;
const hora = (h: string) => sp(DIA, h);

/** Código e mensagem (RAISE) de um passo que deve falhar dentro de um SAVEPOINT desfeito ao fim. */
async function tentativa(
  c: pg.Client,
  ator: ContaId,
  fn: (c: pg.Client) => Promise<unknown>,
): Promise<{ code?: string; message: string } | null> {
  await c.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
  await c.query("SAVEPOINT tentativa");
  try {
    await fn(c);
    return null;
  } catch (erro) {
    const x = erro as { code?: string; message: string };
    return { message: x.message, ...(x.code === undefined ? {} : { code: x.code }) };
  } finally {
    await c.query("ROLLBACK TO SAVEPOINT tentativa");
    await c.query("RELEASE SAVEPOINT tentativa");
  }
}

/** Grava (não desfaz) um passo como o ator dado, dentro da transação aberta. */
async function passo(c: pg.Client, ator: ContaId, sql: string, valores: unknown[] = []) {
  await c.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
  return c.query(sql, valores);
}

let sequenciaMp = 5_000_000;

/** INSERT de pagamento na transação aberta (ator de pagamento). Devolve o id. */
async function inserirPag(
  c: pg.Client,
  empresa: EmpresaId,
  cobrancaId: string,
  o: {
    destino?: string;
    situacao?: string;
    valor?: number;
    devolvido?: number;
  } = {},
): Promise<string> {
  sequenciaMp += 1;
  await c.query("SELECT set_config('app.ator_id', $1, true)", [ATOR_PAGAMENTO]);
  const { rows } = await c.query<{ id: string }>(
    `INSERT INTO public.pagamentos
       (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, devolvido_centavos,
        destino, aprovado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     RETURNING id`,
    [
      empresa,
      cobrancaId,
      String(sequenciaMp),
      o.situacao ?? "approved",
      o.valor ?? 8000,
      o.devolvido ?? 0,
      o.destino ?? "nenhum",
    ],
  );
  return rows[0]?.id ?? "";
}

/** Fecha a transação com COMMIT e devolve o erro, se houve (a conexão é fechada). */
async function cometer(c: pg.Client): Promise<{ code?: string; message: string } | null> {
  const erro = await erroDe(c.query("COMMIT"));
  await c.end();
  return erro.message === "" ? null : erro;
}

/** Tabela de auditoria de uma linha (como dono, com a empresa). */
async function auditorias(empresa: EmpresaId, tabela: string, id: string): Promise<number> {
  const linhas = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela = $1 AND registro_id = $2",
    [tabela, id],
    empresa,
  );
  return linhas[0]?.n ?? 0;
}

/** Insere um agendamento `proposto` (ou de outro status) na transação, pelo ator dado. */
function agendar(
  c: pg.Client,
  ator: ContaId,
  m: Mundo,
  o: {
    servico: string;
    origem: string;
    inicio: Date;
    clienteId: string;
    status?: string;
    remarcadoDe?: string;
  },
) {
  return tentativa(c, ator, (cc) =>
    cc.query(
      `INSERT INTO public.agendamentos
         (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
          preco_centavos, origem, cliente_id, remarcado_de_id)
       VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6,
               -- Remarcação: o nome cifrado é o do original (a cifra muda a cada gravação).
               CASE WHEN $10::uuid IS NULL THEN $7::bytea
                    ELSE (SELECT x.cliente_nome FROM public.agendamentos x
                           WHERE x.empresa_id = $1 AND x.id = $10::uuid) END,
               (SELECT preco_centavos FROM public.servicos WHERE id = $3), $8, $9, $10)`,
      [
        m.empresa,
        m.profissional,
        o.servico,
        o.inicio,
        new Date(o.inicio.getTime() + 30 * 60_000),
        o.status ?? "proposto",
        cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Teste"),
        o.origem,
        o.clienteId,
        o.remarcadoDe ?? null,
      ],
    ),
  );
}

describe("R-DEVOLUCAO. devolução do valor do próprio pagamento (correção 1, §2.1)", () => {
  it("valor diferente do pagamento: devolucao_invalida; igual: aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      const pagamento = await inserirPag(c, m.empresa, r.cobrancaId, {
        destino: "devolver",
        valor: 8000,
      });
      const devolver = (valor: number) => (cc: pg.Client) =>
        cc.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', $3)`,
          [m.empresa, pagamento, valor],
        );
      expect(await tentativa(c, ATOR_PAGAMENTO, devolver(7999))).toMatchObject({
        code: "23514",
        message: "devolucao_invalida",
      });
      expect(await tentativa(c, ATOR_PAGAMENTO, devolver(999_999))).toMatchObject({
        message: "devolucao_invalida",
      });
      expect(await tentativa(c, ATOR_PAGAMENTO, devolver(8000))).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("R-COBRANCA-PAGA. a cobrança só vira paga com o pagamento que confirmou (correção 1, §2.2)", () => {
  it("sem pagamento que confirmou: cobranca_imutavel; com ele: aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      const paga = (cc: pg.Client) =>
        cc.query("UPDATE public.cobrancas SET estado = 'paga' WHERE id = $1", [r.cobrancaId]);
      expect(await tentativa(c, ATOR_PAGAMENTO, paga)).toMatchObject({
        code: "23514",
        message: "cobranca_imutavel",
      });
      await inserirPag(c, m.empresa, r.cobrancaId, { destino: "nenhum" });
      expect(await tentativa(c, ATOR_PAGAMENTO, paga)).toMatchObject({
        message: "cobranca_imutavel",
      });
      await inserirPag(c, m.empresa, r.cobrancaId, { destino: "confirmou" });
      expect(await tentativa(c, ATOR_PAGAMENTO, paga)).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("R-COBRANCA-ATOR. a pessoa da empresa só mexe em conferir_em (correção 1, §2.3)", () => {
  it("conferir_em aceito; consultada_em, estado e valor recusados (ator_nao_permitido); o pagamento grava o resto", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: fone(1) });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      const atualizar = (coluna: string, valor: string) => (cc: pg.Client) =>
        cc.query(`UPDATE public.cobrancas SET ${coluna} = ${valor} WHERE id = $1`, [r.cobrancaId]);
      expect(
        await tentativa(c, a.ator, atualizar("conferir_em", "now() + interval '10 minutes'")),
      ).toBeNull();
      // Colunas que o app pode gravar em geral, mas que a pessoa não muda: o gatilho recusa.
      expect(await tentativa(c, a.ator, atualizar("estado", "'encerrada'"))).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      expect(
        await tentativa(c, a.ator, atualizar("conferencias", "conferencias + 1")),
      ).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      // A consulta com sucesso é do pagamento: quem recusa a pessoa é o gatilho (ator_nao_permitido).
      expect(await tentativa(c, a.ator, atualizar("consultada_em", "now()"))).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      expect(await tentativa(c, ATOR_PAGAMENTO, atualizar("consultada_em", "now()"))).toBeNull();
      expect(
        await tentativa(c, ATOR_PAGAMENTO, atualizar("conferencias", "conferencias + 1")),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("R-DESTINO. o COMMIT confere o agendamento do pagamento que confirma (correção 1, §2.4)", () => {
  it("atualizar a taxa de um pagamento confirmado cujo atendimento já foi cancelado não falha", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const pagamentoId = await confirmarComPagamento(a, m, r);
    expect(await ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, { visto: "pago" })).toBe(
      "ok",
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.pagamentos SET taxa_centavos = 300 WHERE id = $1", [pagamentoId]),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });

  it("destino que vira confirmou com atendimento cancelado: destino_sem_efeito no COMMIT", async () => {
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
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    await inserirPag(c, m.empresa, r.cobrancaId, { destino: "confirmou" });
    expect(await cometer(c)).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });

  it("confirmou com atendimento expirado: destino_sem_efeito no COMMIT (só confirmado passa)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    await inserirPag(c, m.empresa, r.cobrancaId, { destino: "confirmou" });
    expect(await cometer(c)).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });
});

describe("D1. regras de dinheiro, uma por linha da tabela (M21, M23, M12, M13, M15, M14)", () => {
  it("M21: o pagamento que confirma tem de ser DESTE agendamento, não o de outra cobrança da empresa", async () => {
    const m = await mundoPagamento(a);
    const aqui = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const outra = await semearReserva(a, m, {
      inicio: hora("11:00"),
      telefone: fone(2),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      await inserirPag(c, m.empresa, outra.cobrancaId, { destino: "confirmou" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            aqui.agendamentoId,
          ]),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_nao_confere" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("M23: destino só sai de 'nenhum': devolver não volta a nenhum, e confirmou não vira devolver", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      const pagamento = await inserirPag(c, m.empresa, r.cobrancaId, { destino: "nenhum" });
      await passo(
        c,
        ATOR_PAGAMENTO,
        "UPDATE public.pagamentos SET destino = 'devolver' WHERE id = $1",
        [pagamento],
      );
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.pagamentos SET destino = 'nenhum' WHERE id = $1", [pagamento]),
        ),
      ).toMatchObject({ message: "pagamento_invalido" });
      const outro = await inserirPag(c, m.empresa, r.cobrancaId, {
        destino: "nenhum",
        valor: 8000,
      });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.pagamentos SET destino = 'confirmou' WHERE id = $1", [outro]),
        ),
      ).toBeNull();
      await passo(
        c,
        ATOR_PAGAMENTO,
        "UPDATE public.pagamentos SET destino = 'confirmou' WHERE id = $1",
        [outro],
      );
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.pagamentos SET destino = 'devolver' WHERE id = $1", [outro]),
        ),
      ).toMatchObject({ message: "pagamento_invalido" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("M12: um só pagamento que confirma por cobrança (índice único)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      await inserirPag(c, m.empresa, r.cobrancaId, { destino: "confirmou" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            `INSERT INTO public.pagamentos (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, destino)
             VALUES ($1, $2, '7999999', 'approved', 8000, 'confirmou')`,
            [m.empresa, r.cobrancaId],
          ),
        ),
      ).toMatchObject({ code: "23505" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("M13: confirmou exige devolvido = 0 (pagamento_invalido); com 0, aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) => inserirPagComo(cc, m, r.cobrancaId, 1000)),
      ).toMatchObject({ code: "23514", message: "pagamento_invalido" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) => inserirPagComo(cc, m, r.cobrancaId, 0)),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("M15: devolver exige pagamento aprovado (pagamento_invalido); aprovado, aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      await inserirPag(c, m.empresa, r.cobrancaId, { destino: "nenhum" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          inserirPagComo(cc, m, r.cobrancaId, 8000, "devolver", "pending"),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_invalido" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          inserirPagComo(cc, m, r.cobrancaId, 8000, "devolver", "approved"),
        ),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("M14: devolução só de pagamento com destino devolver (devolucao_invalida)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      const nenhum = await inserirPag(c, m.empresa, r.cobrancaId, { destino: "nenhum" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
             VALUES ($1, $2, 'valor_diferente', 8000)`,
            [m.empresa, nenhum],
          ),
        ),
      ).toMatchObject({ code: "23514", message: "devolucao_invalida" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

/** Pagamento com valor devolvido, destino e situação escolhidos, na transação (ator de pagamento). */
async function inserirPagComo(
  cc: pg.Client,
  m: Mundo,
  cobrancaId: string,
  devolvido: number,
  destino = "confirmou",
  situacao = "approved",
): Promise<string> {
  sequenciaMp += 1;
  await cc.query("SELECT set_config('app.ator_id', $1, true)", [ATOR_PAGAMENTO]);
  const { rows } = await cc.query<{ id: string }>(
    `INSERT INTO public.pagamentos
       (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, devolvido_centavos, destino, aprovado_em)
     VALUES ($1, $2, $3, $4, 8000, $5, $6, now())
     RETURNING id`,
    [m.empresa, cobrancaId, String(sequenciaMp), situacao, devolvido, destino],
  );
  return rows[0]?.id ?? "";
}

describe("D1. gatilho do proposto e de quem marca (M1, M2, M19, M3)", () => {
  it("proposto só de serviço que cobra, sem remarcação, com a origem do ator; o ator de pagamento não marca", async () => {
    const m = await mundoPagamento(a);
    // O original é uma reserva do link paga e depois remarcada pela pessoa: é o único caminho
    // de remarcado com origem link (a pessoa não grava origem link, e o link não confirma serviço pago).
    const original = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: fone(4),
      checkout: true,
    });
    await confirmarComPagamento(a, m, original);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [
          original.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    const c = await abrirTransacaoApp(m.empresa, LINK);
    try {
      const base = { inicio: hora("14:00"), clienteId: original.clienteId };
      // Controle: proposto do link, serviço que cobra, sem remarcação: aceito.
      expect(
        await agendar(c, LINK, m, { ...base, servico: m.servicoPago, origem: "link" }),
      ).toBeNull();
      // M1: remarcação (remarcado_de_id) não nasce como proposto, mesmo com o original remarcado
      // e tudo igual: a origem e o serviço batem.
      expect(
        await agendar(c, LINK, m, {
          ...base,
          servico: m.servicoPago,
          origem: "link",
          remarcadoDe: original.agendamentoId,
        }),
      ).toMatchObject({ message: "proposto_invalido" });
      // M2: serviço que não cobra não nasce como proposto.
      expect(
        await agendar(c, LINK, m, { ...base, servico: m.servicoLivre, origem: "link" }),
      ).toMatchObject({ message: "proposto_invalido" });
      // M19: a origem tem de ser a do ator (link não marca como secretaria). Quem recusa é o gatilho
      // de origem (agendamento_ator_link), que vem antes; o do proposto também teria recusado.
      expect(
        await agendar(c, LINK, m, { ...base, servico: m.servicoPago, origem: "secretaria" }),
      ).toMatchObject({ code: "42501", message: "ator_link_fora_do_link" });
      // M3: o ator de pagamento não insere agendamento nenhum. Com origem do link ou da secretária,
      // outro gatilho de origem recusa antes; com origem do painel (que nenhum outro gatilho olha),
      // só este recusa, mesmo confirmando.
      expect(
        await agendar(c, ATOR_PAGAMENTO, m, { ...base, servico: m.servicoPago, origem: "link" }),
      ).toMatchObject({ code: "42501", message: "origem_link_sem_ator_link" });
      expect(
        await agendar(c, ATOR_PAGAMENTO, m, {
          ...base,
          servico: m.servicoPago,
          origem: "painel",
          status: "confirmado",
        }),
      ).toMatchObject({ code: "42501", message: "ator_pagamento_nao_marca" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("D1. cobrança só com conta ligada, nascendo criando, de agendamento proposto (M9, M10, M11)", () => {
  it("o INSERT da cobrança recusa conta não ligada, estado que não é criando e agendamento que não é proposto", async () => {
    const m = await mundoPagamento(a);
    const desligada = await ligarConexao(a, m.empresa, {
      estado: "desligada",
      mpUsuario: "999000111",
    });
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Teste",
      telefone: fone(6),
    });
    const c = await abrirTransacaoApp(m.empresa, LINK);
    try {
      // O proposto fica na transação (não é desfeito): as cobranças são tentativas sobre ele.
      const { rows } = await passo(
        c,
        LINK,
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'proposto', $6,
                 8000, 'link', $7)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          m.servicoPago,
          hora("10:00"),
          hora("10:30"),
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Teste"),
          cliente.id,
        ],
      );
      const idProposto = rows[0]?.id as string;
      // M11: um agendamento igual ao proposto em tudo (serviço que cobra, 8000, link), menos o status:
      // cancelado depois de criado (confirmado exige pagamento, e o status inicial é proposto).
      const { rows: linhasCancelado } = await passo(
        c,
        LINK,
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'proposto', $6,
                 8000, 'link', $7)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          m.servicoPago,
          hora("15:00"),
          hora("15:30"),
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Teste"),
          cliente.id,
        ],
      );
      const idCancelado = linhasCancelado[0]?.id as string;
      await passo(c, LINK, "UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
        idCancelado,
      ]);
      const cobrar = (conexao: string, estado: string, agendamento: string | undefined) =>
        tentativa(c, LINK, (cc) =>
          cc.query(
            `INSERT INTO public.cobrancas
               (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate, estado)
             VALUES ($1, $2, $3, $4, 8000, now() + interval '15 minutes', $5)`,
            [m.empresa, agendamento, conexao, gerarCodigoLink(), estado],
          ),
        );
      // Controle: conta ligada, criando, proposto: aceito.
      expect(await cobrar(m.conexao, "criando", idProposto)).toBeNull();
      // M9: conta desligada não cobra.
      expect(await cobrar(desligada, "criando", idProposto)).toMatchObject({
        message: "cobranca_invalida",
      });
      // M10: a cobrança nasce criando, não aguardando.
      expect(await cobrar(m.conexao, "aguardando", idProposto)).toMatchObject({
        message: "cobranca_invalida",
      });
      // M11: agendamento que não é proposto (cancelado) não ganha cobrança.
      expect(await cobrar(m.conexao, "criando", idCancelado)).toMatchObject({
        message: "cobranca_invalida",
      });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("D1. gestão do link só para proposto ou confirmado (M20)", () => {
  it("código de gestão de um atendimento cancelado do link é recusado; o de um confirmado, aceito", async () => {
    const m = await mundoPagamento(a);
    const confirmado = await semearConfirmadoLink(a, m, hora("16:00"), fone(7));
    const cancelado = await semearConfirmadoLink(a, m, hora("17:00"), fone(8));
    expect(await ag.cancelar(m.empresa, a.ator, cancelado.agendamentoId, null)).toBe("ok");
    const c = await abrirTransacaoApp(m.empresa, LINK);
    try {
      const gestao = (agendamento: string) =>
        tentativa(c, LINK, (cc) =>
          cc.query(
            `INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash)
             VALUES ($1, $2, $3)`,
            [agendamento, m.empresa, hashDe(gerarCodigoLink())],
          ),
        );
      expect(await gestao(confirmado.agendamentoId)).toBeNull();
      expect(await gestao(cancelado.agendamentoId)).toMatchObject({
        code: "23514",
        message: "gestao_invalida",
      });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("D1. auditoria de pagamentos e de cobranças (M17, M18)", () => {
  it("todo pagamento gravado gera linha de auditoria; a cobrança só audita quando o estado muda", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: fone(9) });
    const pagamento = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.pagamentos
             (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, destino)
           VALUES ($1, $2, '8888881', 'pending', 8000, 'nenhum') RETURNING id`,
          [m.empresa, r.cobrancaId],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await auditorias(m.empresa, "pagamentos", pagamento)).toBe(1);

    const cobrancaAntes = await auditorias(m.empresa, "cobrancas", r.cobrancaId);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET conferir_em = now() + interval '5 minutes' WHERE id = $1",
          [r.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await auditorias(m.empresa, "cobrancas", r.cobrancaId)).toBe(cobrancaAntes);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [r.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await auditorias(m.empresa, "cobrancas", r.cobrancaId)).toBe(cobrancaAntes + 1);
  });
});

describe("D1. chaves do MP: o ator é obrigatório (M16)", () => {
  it("INSERT em mp_chaves sem ator é recusado (ator_obrigatorio); com ator, aceito", async () => {
    const m = await mundoPagamento(a);
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      const inserir = (cc: pg.Client) =>
        cc.query(
          `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em)
           VALUES ($1, $2, $3, $4, now() + interval '180 days')`,
          [m.conexao, m.empresa, cifradoFalso(), cifradoFalso()],
        );
      // Sem ator: o savepoint desfaz a tentativa, e a transação segue para o caso com ator.
      await c.query("SAVEPOINT sem_ator");
      await c.query("SELECT set_config('app.ator_id', '', true)");
      const semAtor = await erroDe(inserir(c));
      await c.query("ROLLBACK TO SAVEPOINT sem_ator");
      expect(semAtor).toMatchObject({ code: "42501", message: "ator_obrigatorio" });
      expect(await tentativa(c, a.ator, inserir)).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("D1. tarefas do pagamento não reaparecem enquanto estão reservadas (M8, M8b)", () => {
  const vence = async (tarefa: string, id: string): Promise<number | undefined> =>
    (
      await donoQuery<{ v: number }>(
        a,
        "SELECT extract(epoch FROM vence_em)::float8 AS v FROM plataforma.tarefas_pagamento WHERE tarefa = $1 AND id = $2",
        [tarefa, id],
      )
    )[0]?.v;

  it("devolver: o vencimento da tarefa é o do envio reservado (enviando_ate), não o da próxima tentativa", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: fone(10),
      checkout: true,
    });
    const devolucao = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamento = await tx.query<{ id: string }>(
          `INSERT INTO public.pagamentos
             (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, destino)
           VALUES ($1, $2, '8888882', 'approved', 8000, 'devolver') RETURNING id`,
          [m.empresa, r.cobrancaId],
        );
        const d = await tx.query<{ id: string }>(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', 8000) RETURNING id`,
          [m.empresa, pagamento.rows[0]?.id],
        );
        await tx.query(
          "UPDATE public.devolucoes SET enviando_ate = now() + interval '10 minutes' WHERE id = $1",
          [d.rows[0]?.id],
        );
        return d.rows[0]?.id ?? "";
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const enviando = (
      await donoQuery<{ v: number }>(
        a,
        "SELECT extract(epoch FROM enviando_ate)::float8 AS v FROM public.devolucoes WHERE id = $1",
        [devolucao],
        m.empresa,
      )
    )[0]?.v;
    expect(enviando).toBeDefined();
    expect(await vence("devolver", devolucao)).toBe(enviando);
  });

  it("renovar: o vencimento da tarefa é o da renovação reservada (renovando_ate), não o de 30 dias antes", async () => {
    const m = await mundoPagamento(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query(
        `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em)
         VALUES ($1, $2, $3, $4, now() + interval '10 days')`,
        [m.conexao, m.empresa, cifradoFalso(), cifradoFalso()],
      ),
    );
    // Expira em 10 dias: expira_em - 30 dias já passou, então a renovação reservada (1 h) manda.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.mp_chaves SET renovando_ate = now() + interval '1 hour' WHERE conexao_id = $1",
          [m.conexao],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const trava = (
      await donoQuery<{ v: number }>(
        a,
        "SELECT extract(epoch FROM renovando_ate)::float8 AS v FROM public.mp_chaves WHERE conexao_id = $1",
        [m.conexao],
        m.empresa,
      )
    )[0]?.v;
    expect(await vence("renovar", m.conexao)).toBe(trava);
  });
});
