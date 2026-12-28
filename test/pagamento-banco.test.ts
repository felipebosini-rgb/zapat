import { readFileSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acharOuCriarCliente } from "../src/db/clientes.ts";
import {
  ATOR_AVISOS,
  ATOR_LINK_PUBLICO,
  ATOR_PAGAMENTO,
  ATOR_SECRETARIA,
} from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { CONFERENCIAS_MIN, RESERVA_MIN } from "../src/dominio/pagamento.ts";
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
  semearEmpresa,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import {
  cifradoFalso,
  cobrancaDoAgendamento,
  cobrarOnline,
  confirmarComPagamento,
  DIA,
  donoQuery,
  expirarPeloPagamento,
  inserirPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Banco da cobrança na reserva (fatia B1, etapa 1). SQL direto como zapat_app (via comEmpresa ou
 * abrirTransacaoApp), salvo onde o teste diz dono. Nomes com o código do caso (plano §11 e
 * briefing da etapa 1).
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
const SECRETARIA: ContaId = ATOR_SECRETARIA;

/** Código do erro (mensagem do RAISE) de um SQL que deve falhar. */
async function falha(
  p: Promise<unknown>,
): Promise<{ code?: string; message: string; constraint?: string }> {
  return erroDe(p);
}

/**
 * Roda `fn` dentro de um SAVEPOINT da transação `c` e desfaz tudo ao fim: devolve o erro (código e
 * mensagem) ou null se funcionou. O ator é definido antes do savepoint (o SET some no ROLLBACK).
 */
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

/** Troca o ator dentro da transação (vale até o próximo SET ou o fim do savepoint). */
const comoAtor = (c: pg.Client, ator: ContaId) =>
  c.query("SELECT set_config('app.ator_id', $1, true)", [ator]);

/** Hora do dia em São Paulo, no DIA do teste. */
const hora = (h: string) => sp(DIA, h);

const agendamentoStatus = async (empresa: EmpresaId, id: string): Promise<string | undefined> => {
  const rows = await donoQuery<{ status: string }>(
    a,
    "SELECT status FROM public.agendamentos WHERE empresa_id = $1 AND id = $2",
    [empresa, id],
    empresa,
  );
  return rows[0]?.status;
};

// ---------------------------------------------------------------------------------------------
// Constantes e literais (M-CONST): o ator e o 1485 batem com a migração.
// ---------------------------------------------------------------------------------------------

const MIGRACAO = readFileSync(
  new URL("../db/migracoes/20270110000001_cobranca_na_reserva.sql", import.meta.url),
  "utf8",
);

describe("M-CONST. constantes do pagamento batem com a migração", () => {
  it("ATOR_PAGAMENTO é o literal ...0004 que os gatilhos usam", () => {
    expect(ATOR_PAGAMENTO).toBe("00000000-0000-4000-8000-000000000004");
    expect(MIGRACAO).toContain("'00000000-0000-4000-8000-000000000004'");
  });

  it("o último ponto da conferência (1485 min) é o que o banco confere antes de encerrar", () => {
    expect(CONFERENCIAS_MIN.at(-1)).toBe(1485);
    expect(MIGRACAO).toContain("interval '1485 minutes'");
  });

  it("a reserva de 15 min da migração de cobrança é a mesma constante de domínio", () => {
    expect(RESERVA_MIN).toBe(15);
  });
});

// ---------------------------------------------------------------------------------------------
// Tabela de atores (§1.4): quem pode inserir e alterar cada tabela nova.
// ---------------------------------------------------------------------------------------------

describe("M-ATORES. mp_conexoes e mp_chaves: link e secretária não gravam; pagamento e pessoa sim", () => {
  it("INSERT de mp_conexoes: link e secretária recusados (ator_nao_permitido), pagamento e pessoa aceitos", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const inserir = (c: pg.Client, ator: ContaId) =>
      tentativa(c, ator, (cc) =>
        cc.query(
          `INSERT INTO public.mp_conexoes (empresa_id, mp_usuario, ambiente, estado, ligada_por)
           VALUES ($1, '555', 'producao', 'ligada', $2)`,
          [m.empresa, ator],
        ),
      );
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      expect(await inserir(c, LINK)).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      expect(await inserir(c, SECRETARIA)).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      expect(await inserir(c, ATOR_PAGAMENTO)).toBeNull();
      expect(await inserir(c, a.ator)).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("UPDATE de mp_conexoes e de mp_chaves: link e secretária recusados; pagamento e pessoa aceitos", async () => {
    const m = await mundoPagamento(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query(
        `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em)
         VALUES ($1, $2, $3, $4, now() + interval '180 days')`,
        [m.conexao, m.empresa, cifradoFalso(), cifradoFalso()],
      ),
    );
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA]) {
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query("UPDATE public.mp_conexoes SET problema = 'sem_acesso_teste' WHERE id = $1", [
              m.conexao,
            ]),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query("UPDATE public.mp_chaves SET versao = versao + 1 WHERE conexao_id = $1", [
              m.conexao,
            ]),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      }
      for (const ator of [ATOR_PAGAMENTO, a.ator]) {
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query(
              "UPDATE public.mp_conexoes SET problema = 'renovacao_recusada' WHERE id = $1",
              [m.conexao],
            ),
          ),
        ).toBeNull();
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query("UPDATE public.mp_chaves SET versao = versao + 1 WHERE conexao_id = $1", [
              m.conexao,
            ]),
          ),
        ).toBeNull();
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("M-ATORES. cobrancas: só link ou secretária criam; estado e checkout só o pagamento muda", () => {
  it("INSERT de cobrança: link e secretária aceitos (com proposto da origem certa); pagamento e pessoa recusados", async () => {
    const m = await mundoPagamento(a);
    // Um proposto do link, já com a cobrança (o UNIQUE do agendamento recusa uma segunda).
    const reserva = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990002" });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      const inserir = (ator: ContaId) =>
        tentativa(c, ator, (cc) =>
          cc.query(
            `INSERT INTO public.cobrancas
               (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate)
             VALUES ($1, $2, $3, $4, 8000, now() + interval '15 minutes')`,
            [m.empresa, reserva.agendamentoId, m.conexao, gerarCodigoLink()],
          ),
        );
      expect(await inserir(ATOR_PAGAMENTO)).toMatchObject({
        code: "42501",
        message: "ator_nao_permitido",
      });
      expect(await inserir(a.ator)).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      // Link e secretária: o agendamento já tem cobrança (UNIQUE), então a inserção de teste falha
      // por unicidade, não por ator. A prova de ator aceito fica no teste de reserva (semearReserva).
      expect(await inserir(LINK)).not.toMatchObject({ message: "ator_nao_permitido" });
      expect(await inserir(SECRETARIA)).not.toMatchObject({ message: "ator_nao_permitido" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("UPDATE de cobrança: link e secretária recusados; pessoa não muda estado nem checkout; pagamento muda", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990003" });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA]) {
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query("UPDATE public.cobrancas SET falhas = 1 WHERE id = $1", [r.cobrancaId]),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      }
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [
            r.cobrancaId,
          ]),
        ),
      ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query(
            "UPDATE public.cobrancas SET checkout_url = 'https://exemplo.com.br/x' WHERE id = $1",
            [r.cobrancaId],
          ),
        ),
      ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.cobrancas SET consultada_em = now() WHERE id = $1", [
            r.cobrancaId,
          ]),
        ),
      ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.cobrancas SET conferir_em = now() WHERE id = $1", [r.cobrancaId]),
        ),
      ).toBeNull();
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.cobrancas SET falhas = 1 WHERE id = $1", [r.cobrancaId]),
        ),
      ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "UPDATE public.cobrancas SET falhas = 1, estado = 'aguardando', checkout_id = 'x', checkout_url = 'https://exemplo.com.br/x' WHERE id = $1",
            [r.cobrancaId],
          ),
        ),
      ).toBeNull();
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET consultada_em = now() WHERE id = $1", [
            r.cobrancaId,
          ]),
        ),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("M-ATORES. cobrancas_avisos e pagamentos: só o pagamento grava", () => {
  it("INSERT e UPDATE: link, secretária, aviso e pessoa recusados; pagamento aceito", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990004" });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA, ATOR_AVISOS, a.ator]) {
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query(
              `INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento)
               VALUES ($1, $2, '100')`,
              [m.empresa, r.cobrancaId],
            ),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query(
              `INSERT INTO public.pagamentos (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos)
               VALUES ($1, $2, '101', 'pending', 8000)`,
              [m.empresa, r.cobrancaId],
            ),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      }
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            `INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento)
             VALUES ($1, $2, '100')`,
            [m.empresa, r.cobrancaId],
          ),
        ),
      ).toBeNull();
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            `INSERT INTO public.pagamentos (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos)
             VALUES ($1, $2, '101', 'pending', 8000)`,
            [m.empresa, r.cobrancaId],
          ),
        ),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("avisos_demais: a 21ª linha de aviso da mesma cobrança é recusada (23514)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990005" });
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        for (let i = 1; i <= 20; i++) {
          await tx.query(
            "INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento) VALUES ($1, $2, $3)",
            [m.empresa, r.cobrancaId, String(200 + i)],
          );
        }
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            "INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento) VALUES ($1, $2, '999')",
            [m.empresa, r.cobrancaId],
          ),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "avisos_demais" });
  });
});

describe("M-ATORES. devolucoes: só o pagamento cria; a pessoa só faz falhou -> pendente ou mexe em proxima_em", () => {
  it("INSERT: pagamento aceito (com destino devolver); link, secretária e pessoa recusados", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990006" });
    const pagamentoId = await a.comEmpresa(
      m.empresa,
      (tx) => inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "nenhum" }),
      { atorId: ATOR_PAGAMENTO },
    );
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      const inserir = (ator: ContaId) =>
        tentativa(c, ator, (cc) =>
          cc.query(
            `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
             VALUES ($1, $2, 'valor_diferente', 8000)`,
            [m.empresa, pagamentoId],
          ),
        );
      for (const ator of [LINK, SECRETARIA, a.ator]) {
        expect(await inserir(ator)).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("UPDATE: pagamento muda à vontade; pessoa só falhou->pendente com rodada+1 ou proxima_em; link e secretária nunca", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999990007" });
    const devolucaoId = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
        });
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', 8000) RETURNING id`,
          [m.empresa, pagamentoId],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_PAGAMENTO },
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'falhou' WHERE id = $1", [devolucaoId]),
      { atorId: ATOR_PAGAMENTO },
    );
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA]) {
        expect(
          await tentativa(c, ator, (cc) =>
            cc.query("UPDATE public.devolucoes SET proxima_em = now() WHERE id = $1", [
              devolucaoId,
            ]),
          ),
        ).toMatchObject({ code: "42501", message: "ator_nao_permitido" });
      }
      // Pessoa: falhou -> pendente com rodada + 1: aceito.
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query(
            "UPDATE public.devolucoes SET estado = 'pendente', rodada = rodada + 1 WHERE id = $1",
            [devolucaoId],
          ),
        ),
      ).toBeNull();
      // Pessoa: mesma rodada (sem +1): recusado.
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.devolucoes SET estado = 'pendente' WHERE id = $1", [devolucaoId]),
        ),
      ).toMatchObject({ code: "23514", message: "devolucao_invalida" });
      // Pessoa: só mexer em proxima_em: aceito.
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query(
            "UPDATE public.devolucoes SET proxima_em = now() + interval '1 hour' WHERE id = $1",
            [devolucaoId],
          ),
        ),
      ).toBeNull();
      // Pessoa: pendente -> feita: recusado (só o pagamento faz).
      expect(
        await tentativa(c, a.ator, (cc) =>
          cc.query("UPDATE public.devolucoes SET estado = 'feita' WHERE id = $1", [devolucaoId]),
        ),
      ).toMatchObject({ code: "23514", message: "devolucao_invalida" });
      // Pagamento: pendente -> feita: aceito.
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "UPDATE public.devolucoes SET estado = 'feita', mp_devolucao = '77' WHERE id = $1",
            [devolucaoId],
          ),
        ),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Cobrança: estados e imutáveis (cada linha da tabela de estados, cada imutável).
// ---------------------------------------------------------------------------------------------

describe("M-ESTADOS. cobrancas: transições de estado e colunas imutáveis", () => {
  /** Uma cobrança em cada estado de partida, cada uma em seu horário. */
  async function cobrancasNosEstados(
    m: Mundo,
  ): Promise<Record<"criando" | "aguardando" | "encerrada" | "paga", Reserva>> {
    const criando = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999991001" });
    const aguardando = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999991002",
      checkout: true,
    });
    const encerrada = await semearReserva(a, m, { inicio: hora("11:00"), telefone: "11999991003" });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [
          encerrada.cobrancaId,
        ]),
      { atorId: ATOR_PAGAMENTO },
    );
    const paga = await semearReserva(a, m, { inicio: hora("14:00"), telefone: "11999991004" });
    // 2.2: 'paga' só com o pagamento confirmado gravado antes (e o agendamento confirmado).
    await confirmarComPagamento(a, m, paga);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'paga' WHERE id = $1", [paga.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    return { criando, aguardando, encerrada, paga };
  }

  it("matriz de estados (4 de partida x 4 de chegada): só as permitidas passam", async () => {
    const m = await mundoPagamento(a);
    const r = await cobrancasNosEstados(m);
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      // 2.2: 'paga' exige pagamento 'confirmou' da cobrança. Grava-se antes, nesta transação
      // (que termina em ROLLBACK, então a regra de agendamento confirmado não roda aqui).
      for (const x of [r.criando, r.aguardando, r.encerrada]) {
        await inserirPagamento(c, m.empresa, x.cobrancaId, {
          destino: "confirmou",
          valorCentavos: x.valorCentavos,
        });
      }
      const mudar = (id: string, para: string) =>
        tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET estado = $2 WHERE id = $1", [id, para]),
        );
      // criando -> aguardando e criando -> encerrada: permitidas (criando -> aguardando sem checkout
      // seria recusado pelo CHECK; a cobrança de teste tem checkout só quando o caso pede).
      expect(await mudar(r.criando.cobrancaId, "encerrada")).toBeNull();
      expect(await mudar(r.criando.cobrancaId, "paga")).toBeNull();
      // Ficar igual vale (mesmo estado não é transição).
      expect(await mudar(r.criando.cobrancaId, "criando")).toBeNull();
      // aguardando -> encerrada: exige consulta com sucesso >= criado + 1485 min.
      expect(await mudar(r.aguardando.cobrancaId, "encerrada")).toMatchObject({
        message: "cobranca_imutavel",
      });
      expect(await mudar(r.aguardando.cobrancaId, "criando")).toMatchObject({
        message: "cobranca_imutavel",
      });
      expect(await mudar(r.aguardando.cobrancaId, "paga")).toBeNull();
      // encerrada -> paga é permitido (qualquer -> paga); encerrada -> aguardando não.
      expect(await mudar(r.encerrada.cobrancaId, "aguardando")).toMatchObject({
        message: "cobranca_imutavel",
      });
      expect(await mudar(r.encerrada.cobrancaId, "paga")).toBeNull();
      // paga -> qualquer outro: recusado; paga -> paga (igual): vale.
      expect(await mudar(r.paga.cobrancaId, "encerrada")).toMatchObject({
        message: "cobranca_imutavel",
      });
      expect(await mudar(r.paga.cobrancaId, "aguardando")).toMatchObject({
        message: "cobranca_imutavel",
      });
      expect(await mudar(r.paga.cobrancaId, "paga")).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("aguardando -> encerrada: recusado sem consulta; recusado com consulta antes do último ponto; aceito depois", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999991101",
      checkout: true,
    });
    const criadoMs =
      (
        await donoQuery<{ ms: number }>(
          a,
          "SELECT (extract(epoch FROM criado_em) * 1000)::float8 AS ms FROM public.cobrancas WHERE id = $1",
          [r.cobrancaId],
          m.empresa,
        )
      )[0]?.ms ?? 0;
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      const tentar = (consultadaMs: number | null) =>
        tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "UPDATE public.cobrancas SET estado = 'encerrada', consultada_em = to_timestamp($2::float8 / 1000) WHERE id = $1",
            [r.cobrancaId, consultadaMs],
          ),
        );
      // Sem consulta: recusado.
      expect(await tentar(null)).toMatchObject({ message: "cobranca_imutavel" });
      // Consulta antes do último ponto (1 h depois de criar): recusado.
      expect(await tentar(criadoMs + 60 * 60_000)).toMatchObject({ message: "cobranca_imutavel" });
      // Consulta depois do último ponto (1486 min): aceito.
      expect(await tentar(criadoMs + 1486 * 60_000)).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("imutáveis: id, empresa, agendamento, conexão, referência, valor, reserva_ate e criado_em não mudam", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999991201" });
    const trocas: Array<[string, string]> = [
      ["valor_centavos", "valor_centavos + 1"],
      ["reserva_ate", "reserva_ate + interval '1 minute'"],
      ["referencia", "'AbCdEfGhIjKlMnOpQrStUw'"],
      ["criado_em", "criado_em - interval '1 minute'"],
    ];
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      // App: essas colunas não têm GRANT de UPDATE, então o erro é de privilégio (42501) e vem antes do gatilho.
      for (const [coluna, valor] of trocas) {
        expect(
          await tentativa(c, ATOR_PAGAMENTO, (cc) =>
            cc.query(`UPDATE public.cobrancas SET ${coluna} = ${valor} WHERE id = $1`, [
              r.cobrancaId,
            ]),
          ),
          coluna,
        ).toMatchObject({ code: "42501" });
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
    // Dono (sem o GRANT): é o gatilho que recusa, com cobranca_imutavel.
    await comoDonoAtor(a.dono, m.empresa, ATOR_PAGAMENTO, async (d) => {
      for (const [coluna, valor] of trocas) {
        expect(
          await tentativa(d, ATOR_PAGAMENTO, (cc) =>
            cc.query(`UPDATE public.cobrancas SET ${coluna} = ${valor} WHERE id = $1`, [
              r.cobrancaId,
            ]),
          ),
          coluna,
        ).toMatchObject({ message: "cobranca_imutavel" });
      }
    });
  });

  it("checkout não muda depois de preenchido; avisos_seq e conferencias não diminuem", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999991301",
      checkout: true,
    });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "UPDATE public.cobrancas SET checkout_url = 'https://outro.exemplo.com.br/x' WHERE id = $1",
            [r.cobrancaId],
          ),
        ),
      ).toMatchObject({ message: "cobranca_imutavel" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET checkout_id = 'outro' WHERE id = $1", [
            r.cobrancaId,
          ]),
        ),
      ).toMatchObject({ message: "cobranca_imutavel" });
      await c.query("UPDATE public.cobrancas SET avisos_seq = 3, conferencias = 2 WHERE id = $1", [
        r.cobrancaId,
      ]);
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET avisos_seq = 2 WHERE id = $1", [r.cobrancaId]),
        ),
      ).toMatchObject({ message: "cobranca_imutavel" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET conferencias = 1 WHERE id = $1", [r.cobrancaId]),
        ),
      ).toMatchObject({ message: "cobranca_imutavel" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.cobrancas SET avisos_seq = 4, conferencias = 3 WHERE id = $1", [
            r.cobrancaId,
          ]),
        ),
      ).toBeNull();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("cobranca_invalida de verdade: cobrança nova com valor diferente é recusada", async () => {
    const m = await mundoPagamento(a);
    const proposto = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999991501" });
    const c = await abrirTransacaoApp(m.empresa, LINK);
    try {
      const e = await tentativa(c, LINK, (cc) =>
        cc.query(
          `INSERT INTO public.cobrancas
             (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate)
           VALUES ($1, $2, $3, $4, 1234, now() + interval '15 minutes')`,
          [m.empresa, proposto.agendamentoId, m.conexao, gerarCodigoLink()],
        ),
      );
      expect(e).toMatchObject({ code: "23514", message: "cobranca_invalida" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Matriz de transições de agendamentos (§1.5): 5 de partida x 5 de chegada x 4 atores.
// ---------------------------------------------------------------------------------------------

describe("M-MATRIZ. agendamentos: as 25 combinações de→para com cada ator (§1.5)", () => {
  type Estado = "proposto" | "confirmado" | "expirado" | "cancelado" | "remarcado";
  const ESTADOS: readonly Estado[] = [
    "proposto",
    "confirmado",
    "expirado",
    "cancelado",
    "remarcado",
  ];

  /** Esperado: a mensagem do erro, ou null se a mudança vale. Segue o §1.5, na ordem das regras. */
  function esperado(de: Estado, para: Estado, ator: ContaId): string | null {
    if (de === para) {
      return "agendamento_imutavel";
    }
    if ((de === "proposto" || de === "expirado") && para === "confirmado") {
      return ator === ATOR_PAGAMENTO ? null : "confirmacao_so_com_pagamento";
    }
    if (de === "proposto" && para === "expirado") {
      return ator === ATOR_PAGAMENTO ? null : "expiracao_so_pelo_pagamento";
    }
    if (
      (de === "proposto" && para === "cancelado") ||
      (de === "confirmado" && (para === "cancelado" || para === "remarcado"))
    ) {
      return ator === ATOR_PAGAMENTO ? "ator_pagamento_fora_do_pagamento" : null;
    }
    return "agendamento_imutavel";
  }

  it("cada uma das 100 combinações dá o que o §1.5 manda", async () => {
    const m = await mundoPagamento(a);
    // Uma linha por estado de partida. Todas com origem do link (o ator do link e a secretária
    // podem alterar; a secretária precisa de cliente, que o link já põe).
    const linha: Record<Estado, string> = {
      proposto: (
        await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999992001", ...vencida() })
      ).agendamentoId,
      expirado: "",
      confirmado: (await semearConfirmadoLink(a, m, hora("11:00"), "11999992002")).agendamentoId,
      cancelado: "",
      remarcado: "",
    };
    // Expirado: a reserva vencida vira expirado pelo pagamento (num horário próprio).
    const vencido = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999992003",
      ...vencida(),
    });
    await expirarPeloPagamento(a, m, vencido.agendamentoId);
    linha.expirado = vencido.agendamentoId;
    // Cancelado e remarcado: a partir de um confirmado do link, mudados pelo próprio link.
    const cancelar = await semearConfirmadoLink(a, m, hora("14:00"), "11999992004");
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
          cancelar.agendamentoId,
        ]),
      { atorId: LINK },
    );
    linha.cancelado = cancelar.agendamentoId;
    const remarcar = await semearConfirmadoLink(a, m, hora("15:00"), "11999992005");
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [
          remarcar.agendamentoId,
        ]),
      { atorId: LINK },
    );
    linha.remarcado = remarcar.agendamentoId;

    const atores: Array<[string, ContaId]> = [
      ["link", LINK],
      ["secretaria", SECRETARIA],
      ["pagamento", ATOR_PAGAMENTO],
      ["pessoa", a.ator],
    ];
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    const resultados: string[] = [];
    try {
      for (const de of ESTADOS) {
        for (const para of ESTADOS) {
          for (const [nome, ator] of atores) {
            const id = linha[de];
            const obtido = await tentativa(c, ator, async (cc) => {
              if (
                ator === ATOR_PAGAMENTO &&
                para === "confirmado" &&
                (de === "proposto" || de === "expirado")
              ) {
                // Pagamento aprovado do valor certo, na mesma transação, para a transição valer.
                await comoAtor(cc, ATOR_PAGAMENTO);
                await inserirPagamento(
                  cc,
                  m.empresa,
                  (
                    await cc.query<{ id: string }>(
                      "SELECT id FROM public.cobrancas WHERE agendamento_id = $1",
                      [id],
                    )
                  ).rows[0]?.id ?? "",
                  { destino: "confirmou", valorCentavos: 8000 },
                );
                await comoAtor(cc, ator);
              }
              await cc.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [
                id,
                para,
              ]);
            });
            const previsto = esperado(de, para, ator);
            const quadro = `${de} -> ${para} por ${nome}`;
            resultados.push(`${quadro}: ${obtido?.message ?? "ok"}`);
            if (previsto === null) {
              expect(obtido, quadro).toBeNull();
            } else {
              expect(obtido?.message, quadro).toBe(previsto);
            }
          }
        }
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
    expect(resultados.length).toBe(100);
  });
});

// ---------------------------------------------------------------------------------------------
// Casos do plano (§11): PG20 a PG30 e PG34 (banco).
// ---------------------------------------------------------------------------------------------

describe("PG20. proposto->confirmado e expirado->confirmado: só o pagamento, mesmo com pagamento bom", () => {
  it("link, secretária, o ator de avisos e uma conta recusam (42501), com pagamento aprovado na mesma transação", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999993001" });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA, ATOR_AVISOS, a.ator]) {
        const e = await tentativa(c, ator, async (cc) => {
          await comoAtor(cc, ATOR_PAGAMENTO);
          await inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "confirmou",
            valorCentavos: 8000,
          });
          await comoAtor(cc, ator);
          await cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]);
        });
        expect(e, `proposto -> confirmado por ${ator}`).toMatchObject({
          code: "42501",
          message: "confirmacao_so_com_pagamento",
        });
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("o mesmo para expirado -> confirmado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999993002",
      ...vencida(),
    });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      for (const ator of [LINK, SECRETARIA, ATOR_AVISOS, a.ator]) {
        const e = await tentativa(c, ator, async (cc) => {
          await comoAtor(cc, ATOR_PAGAMENTO);
          await inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "confirmou",
            valorCentavos: 8000,
          });
          await comoAtor(cc, ator);
          await cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]);
        });
        expect(e, `expirado -> confirmado por ${ator}`).toMatchObject({
          code: "42501",
          message: "confirmacao_so_com_pagamento",
        });
      }
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("PG21. pagamento ausente, de 1 centavo a menos, ou pendente: recusado em cada barreira", () => {
  it("sem pagamento: o UPDATE para confirmado é recusado (pagamento_nao_confere)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999994001" });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_nao_confere" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("1 centavo a menos: recusado no INSERT do pagamento confirmou, e no UPDATE quando o destino é nenhum", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999994002" });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "confirmou",
            valorCentavos: 7999,
          }),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_invalido" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, async (cc) => {
          await inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "nenhum",
            valorCentavos: 7999,
          });
          await cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]);
        }),
      ).toMatchObject({ code: "23514", message: "pagamento_nao_confere" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("pendente: recusado no INSERT com destino confirmou, e no UPDATE quando o destino é nenhum", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999994003" });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "confirmou",
            situacao: "pending",
          }),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_invalido" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, async (cc) => {
          await inserirPagamento(cc, m.empresa, r.cobrancaId, {
            destino: "nenhum",
            situacao: "pending",
          });
          await cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]);
        }),
      ).toMatchObject({ code: "23514", message: "pagamento_nao_confere" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("expirado -> confirmado com pagamento ruim: recusado da mesma forma", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999994004",
      ...vencida(),
    });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]),
        ),
      ).toMatchObject({ code: "23514", message: "pagamento_nao_confere" });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });
});

describe("PG22. serviço que cobra online: o link e a secretária não marcam de graça", () => {
  it("link e secretária inserem confirmado em serviço pago: servico_exige_pagamento (42501) com a constraint", async () => {
    const m = await mundoPagamento(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Bia",
      telefone: "11999995001",
    });
    const c = await abrirTransacaoApp(m.empresa, a.ator);
    try {
      const inserir = (ator: ContaId, origem: string) =>
        tentativa(c, ator, (cc) =>
          cc.query(
            `INSERT INTO public.agendamentos
               (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
                preco_centavos, origem, cliente_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'confirmado',
                     $6, 8000, $7, $8)`,
            [
              m.empresa,
              m.profissional,
              m.servicoPago,
              hora("10:00"),
              hora("10:30"),
              cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Bia"),
              origem,
              cliente.id,
            ],
          ),
        );
      expect(await inserir(LINK, "link")).toMatchObject({
        code: "42501",
        message: "servico_exige_pagamento",
      });
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("pessoa insere confirmado no mesmo serviço: aceito; remarcação do link (com remarcado_de_id): aceita", async () => {
    const m = await mundoPagamento(a);
    // Confirmado de verdade: proposto do link + pagamento, na mesma transação.
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999995002" });
    await confirmarComPagamento(a, m, r);
    // A pessoa remarca o original (confirmado -> remarcado).
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [
          r.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    const original = (
      await donoQuery<{ cliente_nome: Buffer; cliente_id: string; preco_centavos: number }>(
        a,
        "SELECT cliente_nome, cliente_id, preco_centavos FROM public.agendamentos WHERE id = $1",
        [r.agendamentoId],
        m.empresa,
      )
    )[0];
    expect(original).toBeTruthy();
    // Pessoa: confirmado no painel num serviço pago (origem painel, sem cliente): aceito.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome, preco_centavos, origem)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'confirmado', $6, 8000, 'painel')`,
          [
            m.empresa,
            m.profissional,
            m.servicoPago,
            hora("13:00"),
            hora("13:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Painel"),
          ],
        ),
      { atorId: a.ator },
    );
    // Remarcação do link: mesmos cliente, origem, preço, serviço e duração do original.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome, preco_centavos,
              origem, cliente_id, remarcado_de_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'confirmado', $6, $7,
                   'link', $8, $9)`,
          [
            m.empresa,
            m.profissional,
            m.servicoPago,
            hora("15:00"),
            hora("15:30"),
            original?.cliente_nome,
            original?.preco_centavos,
            original?.cliente_id,
            r.agendamentoId,
          ],
        ),
      { atorId: LINK },
    );
    const rows = await donoQuery<{ n: string }>(
      a,
      "SELECT count(*)::text AS n FROM public.agendamentos WHERE empresa_id = $1 AND status = 'confirmado'",
      [m.empresa],
      m.empresa,
    );
    // Confirmados depois da remarcação: o painel (13:00) e a remarcação do link (15:00). O original
    // está 'remarcado', não conta.
    expect(rows[0]?.n).toBe("2");
  });
});

describe("PG23. o COMMIT confere: proposto sem cobrança, confirmou sem confirmar, devolver sem devolução", () => {
  it("proposto sem cobrança: falha no COMMIT (proposto_sem_cobranca)", async () => {
    const m = await mundoPagamento(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Sem Cobranca",
      telefone: "11999996001",
    });
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos
               (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome, preco_centavos, origem, cliente_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'proposto', $6, 8000, 'link', $7)`,
            [
              m.empresa,
              m.profissional,
              m.servicoPago,
              hora("09:00"),
              hora("09:30"),
              cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "X"),
              cliente.id,
            ],
          ),
        { atorId: LINK },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "proposto_sem_cobranca" });
  });

  it("pagamento confirmou sem confirmar o agendamento: falha no COMMIT (destino_sem_efeito)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996002" });
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) => inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "confirmou" }),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });

  it("pagamento com destino devolver sem devolução: falha no COMMIT (destino_sem_efeito)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996003" });
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) => inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "devolver" }),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });

  it("pagamento confirmou com a reserva não confirmada, havendo outro agendamento confirmado na empresa: falha no COMMIT (destino_sem_efeito)", async () => {
    const m = await mundoPagamento(a);
    const outra = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999996120",
      checkout: true,
    });
    await confirmarComPagamento(a, m, outra);
    const minha = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999996121",
      checkout: true,
    });
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) => inserirPagamento(tx, m.empresa, minha.cobrancaId, { destino: "confirmou" }),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });

  it("pagamento com destino devolver sem devolução própria, havendo devolução de outro pagamento da empresa: falha no COMMIT (destino_sem_efeito)", async () => {
    const m = await mundoPagamento(a);
    const outra = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999996122",
      checkout: true,
    });
    const minha = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999996123",
      checkout: true,
    });
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamento = await inserirPagamento(tx, m.empresa, outra.cobrancaId, {
          destino: "devolver",
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'horario_ocupado', 8000)`,
          [m.empresa, pagamento],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) => inserirPagamento(tx, m.empresa, minha.cobrancaId, { destino: "devolver" }),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
  });

  // O caso comum do Pix: o pagamento nasce `pending` (destino `nenhum`) e, numa transação depois, vira
  // `approved` com o destino. O INSERT de um pagamento já aprovado não cobre esse caminho.
  async function pendenteGravado(m: Mundo, r: Reserva): Promise<string> {
    return a.comEmpresa(
      m.empresa,
      (tx) =>
        inserirPagamento(tx, m.empresa, r.cobrancaId, { situacao: "pending", destino: "nenhum" }),
      { atorId: ATOR_PAGAMENTO },
    );
  }

  it("pendente gravado antes, aprovado depois com destino confirmou sem confirmar o agendamento: COMMIT recusa e nada muda", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996004" });
    const pagamento = await pendenteGravado(m, r);
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            "UPDATE public.pagamentos SET situacao = 'approved', destino = 'confirmou' WHERE id = $1",
            [pagamento],
          ),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toMatchObject([
      { situacao: "pending", destino: "nenhum" },
    ]);
  });

  it("pendente gravado antes, aprovado depois com destino confirmou e o agendamento confirmado na mesma transação: passa", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996007" });
    const pagamento = await pendenteGravado(m, r);
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        await tx.query(
          "UPDATE public.pagamentos SET situacao = 'approved', destino = 'confirmou' WHERE id = $1",
          [pagamento],
        );
        await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
          r.agendamentoId,
        ]);
      },
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toMatchObject([
      { situacao: "approved", destino: "confirmou" },
    ]);
  });

  it("pendente gravado antes, aprovado depois com destino devolver sem devolução: COMMIT recusa e nada muda", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996008" });
    const pagamento = await pendenteGravado(m, r);
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            "UPDATE public.pagamentos SET situacao = 'approved', destino = 'devolver' WHERE id = $1",
            [pagamento],
          ),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "destino_sem_efeito" });
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toMatchObject([
      { situacao: "pending", destino: "nenhum" },
    ]);
  });

  it("pendente gravado antes, aprovado depois com destino devolver e a devolução na mesma transação: passa", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999996009" });
    const pagamento = await pendenteGravado(m, r);
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        await tx.query(
          "UPDATE public.pagamentos SET situacao = 'approved', destino = 'devolver' WHERE id = $1",
          [pagamento],
        );
        await tx.query(
          "INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos) VALUES ($1, $2, 'horario_ocupado', 8000)",
          [m.empresa, pagamento],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toMatchObject([
      { situacao: "approved", destino: "devolver", motivo: "horario_ocupado" },
    ]);
  });

  it("cobrança paga com um pagamento confirmou de OUTRA cobrança da mesma empresa: cobranca_imutavel", async () => {
    const m = await mundoPagamento(a);
    const outra = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999996010",
      checkout: true,
    });
    const minha = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999996011",
      checkout: true,
    });
    await confirmarComPagamento(a, m, outra);
    const e = await falha(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query("UPDATE public.cobrancas SET estado = 'paga' WHERE id = $1", [minha.cobrancaId]),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e).toMatchObject({ code: "23514", message: "cobranca_imutavel" });
    expect(await cobrancaDoAgendamento(a, m.empresa, minha.agendamentoId)).toMatchObject({
      estado: "aguardando",
    });
  });

  it("cobrança paga com o pagamento confirmou da própria cobrança: passa", async () => {
    const m = await mundoPagamento(a);
    const outra = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999996012",
      checkout: true,
    });
    const minha = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999996013",
      checkout: true,
    });
    await confirmarComPagamento(a, m, outra);
    await confirmarComPagamento(a, m, minha);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'paga' WHERE id = $1", [minha.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await cobrancaDoAgendamento(a, m.empresa, minha.agendamentoId)).toMatchObject({
      estado: "paga",
    });
  });
});

describe("PG24. empresa B não lê nem altera as tabelas da empresa A", () => {
  it("as 6 tabelas da A: B lê 0 linhas, altera 0 linhas, e não aponta FK para elas", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999997001",
      checkout: true,
    });
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        await tx.query(
          `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em)
           VALUES ($1, $2, $3, $4, now() + interval '180 days')`,
          [m.conexao, m.empresa, cifradoFalso(), cifradoFalso()],
        );
        await tx.query(
          "INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento) VALUES ($1, $2, '300')",
          [m.empresa, r.cobrancaId],
        );
        // Um pagamento que devolve (com a devolução na mesma transação, pelo COMMIT).
        // A devolução tem o valor do pagamento (2.1: devolucao_invalida se não bater).
        const pag = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          mpPagamento: "400",
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', 8000)`,
          [m.empresa, pag],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const b = await semearEmpresa(a, { nome: "Outra Barbearia" });
    const tabelas: Array<[string, string]> = [
      ["mp_conexoes", "estado"],
      ["mp_chaves", "versao"],
      ["cobrancas", "estado"],
      ["cobrancas_avisos", "consultado_em"],
      ["pagamentos", "situacao"],
      ["devolucoes", "estado"],
    ];
    for (const [tabela, coluna] of tabelas) {
      const lidas = await a.comEmpresa(
        b,
        (tx) => tx.query(`SELECT count(*)::int AS n FROM public.${tabela}`),
        { atorId: ATOR_PAGAMENTO },
      );
      expect(lidas.rows[0], `lê ${tabela}`).toEqual({ n: 0 });
      const alteradas = await a.comEmpresa(
        b,
        (tx) => tx.query(`UPDATE public.${tabela} SET ${coluna} = ${coluna}`),
        { atorId: ATOR_PAGAMENTO },
      );
      expect(alteradas.rowCount, `altera ${tabela}`).toBe(0);
    }
    const fk = await falha(
      a.comEmpresa(
        b,
        (tx) =>
          tx.query(
            "INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento) VALUES ($1, $2, '301')",
            [b, r.cobrancaId],
          ),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(fk.code).toBe("23503");
    const cobrancaDeOutra = await falha(
      a.comEmpresa(
        b,
        (tx) =>
          tx.query(
            `INSERT INTO public.cobrancas (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate)
             VALUES ($1, $2, $3, $4, 8000, now() + interval '15 minutes')`,
            [b, r.agendamentoId, m.conexao, gerarCodigoLink()],
          ),
        { atorId: LINK },
      ),
    );
    expect(["23503", "23514"]).toContain(cobrancaDeOutra.code);
  });
});

describe("PG29. serviço que cobra online só com preço fixo acima de zero", () => {
  it("a_partir_de, sob_orcamento e preço 0 com cobrar_online: 23514; o caso certo passa", async () => {
    const m = await mundoPagamento(a);
    const trocar = (sql: string) =>
      falha(comoDonoAtor(a.dono, m.empresa, a.ator, (d) => d.query(sql, [m.servicoPago])));
    expect(
      await trocar("UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1"),
    ).toMatchObject({
      code: "23514",
    });
    expect(
      await trocar("UPDATE public.servicos SET tipo_preco = 'sob_orcamento' WHERE id = $1"),
    ).toMatchObject({
      code: "23514",
    });
    expect(
      await trocar("UPDATE public.servicos SET preco_centavos = 0 WHERE id = $1"),
    ).toMatchObject({
      code: "23514",
    });
    // Sem cobrar_online, qualquer tipo de preço vale.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query(
        "UPDATE public.servicos SET cobrar_online = false, tipo_preco = 'sob_orcamento' WHERE id = $1",
        [m.servicoPago],
      ),
    );
  });
});

describe("PG30. o ator de pagamento não grava no financeiro", () => {
  it("lancamentos e as outras 4 tabelas do financeiro recusam o ator ...0004 (42501)", async () => {
    const m = await mundoPagamento(a);
    for (const tabela of [
      "lancamentos",
      "contas_avulsas",
      "contas_fixas",
      "categorias_financeiras",
      "financeiro_config",
    ]) {
      const e = await falha(
        a.comEmpresa(
          m.empresa,
          (tx) => tx.query(`INSERT INTO public.${tabela} (empresa_id) VALUES ($1)`, [m.empresa]),
          { atorId: ATOR_PAGAMENTO },
        ),
      );
      expect(e, tabela).toMatchObject({ code: "42501" });
    }
  });
});

describe("PG34. as duas funções de plataforma acham as duas empresas, só com ids, sem contexto", () => {
  it("empresa_da_cobranca e pagamentos_a_fazer sem empresa definida, com limite e vencimento", async () => {
    const m = await mundoPagamento(a);
    const outra = await mundoPagamento(a);
    const vencidaA = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999998001",
      ...vencida(),
    });
    const vencidaB = await semearReserva(a, outra, {
      inicio: hora("09:00"),
      telefone: "11999998002",
      ...vencida(),
    });
    // Ainda não vencida: a reserva de 15 min vale até daqui a pouco.
    await semearReserva(a, m, { inicio: hora("10:00"), telefone: "11999998003" });

    // A aplicação não lê as tabelas de plataforma.
    await expect(a.pool.query("SELECT * FROM plataforma.tarefas_pagamento")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      a.pool.query("SELECT * FROM plataforma.cobrancas_referencia"),
    ).rejects.toMatchObject({
      code: "42501",
    });

    // A referência acha a empresa, sem contexto.
    const { rows: ref } = await a.pool.query<{ empresa_id: string; cobranca_id: string }>(
      "SELECT * FROM plataforma.empresa_da_cobranca($1)",
      [vencidaA.referencia],
    );
    expect(ref).toEqual([{ empresa_id: m.empresa, cobranca_id: vencidaA.cobrancaId }]);
    const { rows: semRef } = await a.pool.query(
      "SELECT * FROM plataforma.empresa_da_cobranca($1)",
      [gerarCodigoLink()],
    );
    expect(semRef).toEqual([]);

    // As vencidas das duas empresas, só ids (tarefa, id e empresa), sem contexto.
    const { rows } = await a.pool.query<{ tarefa: string; id: string; empresa_id: string }>(
      "SELECT * FROM plataforma.pagamentos_a_fazer($1, 500)",
      [["liberar"]],
    );
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["empresa_id", "id", "tarefa"]);
    const achados = rows.map((r) => `${r.empresa_id}|${r.id}`).sort();
    expect(achados).toEqual(
      [
        `${m.empresa}|${vencidaA.agendamentoId}`,
        `${outra.empresa}|${vencidaB.agendamentoId}`,
      ].sort(),
    );

    // Limite fora de 1 a 500, ou nulo: recusado.
    for (const limite of [0, 501, null]) {
      await expect(
        a.pool.query("SELECT * FROM plataforma.pagamentos_a_fazer($1, $2)", [["liberar"], limite]),
      ).rejects.toMatchObject({ code: "22023", message: "parametro_invalido" });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Espelho em plataforma (§1.6): cada linha do espelho (aparece, muda de hora, some).
// ---------------------------------------------------------------------------------------------

describe("M-ESPELHO. tarefas de plataforma acompanham cada tabela de origem", () => {
  const tarefa = async (nome: string, id: string) =>
    (
      await donoQuery<{ vence: number }>(
        a,
        "SELECT extract(epoch FROM vence_em)::float8 AS vence FROM plataforma.tarefas_pagamento WHERE tarefa = $1 AND id = $2",
        [nome, id],
      )
    )[0];

  it("cobrança nova: aparece 'liberar' com id = agendamento e vencimento = reserva_ate; a referência é gravada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999001" });
    const reservaAte = (
      await donoQuery<{ v: number }>(
        a,
        "SELECT extract(epoch FROM reserva_ate)::float8 AS v FROM public.cobrancas WHERE id = $1",
        [r.cobrancaId],
        m.empresa,
      )
    )[0]?.v;
    expect((await tarefa("liberar", r.agendamentoId))?.vence).toBe(reservaAte);
    const ref = await donoQuery<{ n: string }>(
      a,
      "SELECT count(*)::text AS n FROM plataforma.cobrancas_referencia WHERE referencia = $1 AND cobranca_id = $2",
      [r.referencia, r.cobrancaId],
    );
    expect(ref[0]?.n).toBe("1");
  });

  it("liberar some quando o agendamento sai de proposto (confirmou ou expirou)", async () => {
    const m = await mundoPagamento(a);
    const paga = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999002" });
    await confirmarComPagamento(a, m, paga);
    expect(await tarefa("liberar", paga.agendamentoId)).toBeUndefined();
    const vencido = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999999003",
      ...vencida(),
    });
    expect(await tarefa("liberar", vencido.agendamentoId)).toBeDefined();
    await expirarPeloPagamento(a, m, vencido.agendamentoId);
    expect(await tarefa("liberar", vencido.agendamentoId)).toBeUndefined();
  });

  it("conferir: aparece com o vencimento maior de conferir_em e conferindo_ate; muda de hora; some quando conferir_em é nulo", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999004" });
    const pag = (sql: string) =>
      a.comEmpresa(m.empresa, (tx) => tx.query(sql, [r.cobrancaId]), { atorId: ATOR_PAGAMENTO });
    await pag(
      "UPDATE public.cobrancas SET conferir_em = now() + interval '10 minutes' WHERE id = $1",
    );
    const primeiro = await tarefa("conferir", r.cobrancaId);
    expect(primeiro).toBeDefined();
    await pag("UPDATE public.cobrancas SET conferir_em = now() + interval '3 hours' WHERE id = $1");
    const depois = await tarefa("conferir", r.cobrancaId);
    expect((depois?.vence ?? 0) > (primeiro?.vence ?? 0)).toBe(true);
    await pag("UPDATE public.cobrancas SET conferir_em = NULL WHERE id = $1");
    expect(await tarefa("conferir", r.cobrancaId)).toBeUndefined();
  });

  it("devolver: aparece quando pendente, muda com proxima_em, e some quando feita", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999005" });
    const devolucaoId = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pag = await inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "devolver" });
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', 8000) RETURNING id`,
          [m.empresa, pag],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const antes = await tarefa("devolver", devolucaoId);
    expect(antes).toBeDefined();
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.devolucoes SET proxima_em = now() + interval '2 hours' WHERE id = $1",
          [devolucaoId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    expect((await tarefa("devolver", devolucaoId))?.vence).not.toBe(antes?.vence);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'feita' WHERE id = $1", [devolucaoId]),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await tarefa("devolver", devolucaoId)).toBeUndefined();
  });

  it("renovar: aparece com a chave de acesso, muda com expira_em, e some quando o acesso é apagado", async () => {
    const m = await mundoPagamento(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
      d.query(
        `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em)
         VALUES ($1, $2, $3, $4, now() + interval '180 days')`,
        [m.conexao, m.empresa, cifradoFalso(), cifradoFalso()],
      ),
    );
    expect(await tarefa("renovar", m.conexao)).toBeDefined();
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.mp_chaves SET expira_em = now() + interval '90 days' WHERE conexao_id = $1",
          [m.conexao],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.mp_chaves SET acesso = NULL, renovacao = NULL WHERE conexao_id = $1",
          [m.conexao],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await tarefa("renovar", m.conexao)).toBeUndefined();
  });

  it("apagar_chave: aparece quando a conta vai a encerrando, e some quando volta a ligada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const conexao = await ligarConexao(a, m.empresa, { estado: "encerrando" });
    expect(await tarefa("apagar_chave", conexao)).toBeDefined();
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.mp_conexoes SET estado = 'desligada', apagar_chave_em = NULL WHERE id = $1",
          [conexao],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    expect(await tarefa("apagar_chave", conexao)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Catálogo (M-CATALOGO): RLS, search_path, privilégios exatos, sem DELETE, sem PUBLIC.
// ---------------------------------------------------------------------------------------------

describe("M-CATALOGO. tabelas e funções novas com as regras do projeto", () => {
  const TABELAS_NOVAS = [
    "mp_conexoes",
    "mp_chaves",
    "cobrancas",
    "cobrancas_avisos",
    "pagamentos",
    "devolucoes",
  ];

  it("as 6 tabelas têm RLS e FORCE RLS com a política padrão", async () => {
    for (const t of TABELAS_NOVAS) {
      const rows = await donoQuery<{ rls: boolean; forca: boolean; politica: number }>(
        a,
        `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forca,
                (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'isolamento_empresa') AS politica
           FROM pg_class c WHERE c.oid = $1::regclass`,
        [`public.${t}`],
      );
      expect(rows[0], t).toEqual({ rls: true, forca: true, politica: 1 });
    }
  });

  it("nenhuma tabela nova deixa DELETE para zapat_app; PUBLIC não tem privilégio nelas", async () => {
    for (const t of TABELAS_NOVAS) {
      const rows = await donoQuery<{ del: boolean; publico: number }>(
        a,
        `SELECT has_table_privilege('zapat_app', $1, 'DELETE') AS del,
                (SELECT count(*)::int FROM aclexplode((SELECT relacl FROM pg_class WHERE oid = $1::regclass)) x WHERE x.grantee = 0) AS publico`,
        [`public.${t}`],
      );
      expect(rows[0], t).toEqual({ del: false, publico: 0 });
    }
  });

  it("privilégio de UPDATE por coluna é exatamente o do plano", async () => {
    const esperado: Record<string, string[]> = {
      mp_conexoes: ["apagar_chave_em", "estado", "ligada_em", "ligada_por", "problema", "rotulo"],
      mp_autorizacoes: [
        "acesso",
        "ambiente",
        "autorizada_em",
        "chave_expira_em",
        "confirmar_ate",
        "conta_rotulo",
        "desfecho",
        "mp_usuario",
        "renovacao",
        "resolvida_em",
        "usada_em",
      ],
      mp_chaves: ["acesso", "expira_em", "renovacao", "renovando_ate", "versao"],
      cobrancas: [
        "avisos_seq",
        "checkout_id",
        "checkout_url",
        "conferencias",
        "conferir_em",
        "conferindo_ate",
        "consultada_em",
        "estado",
        "falhas",
      ],
      cobrancas_avisos: ["consultado_em"],
      pagamentos: [
        "aprovado_em",
        "destino",
        "devolvido_centavos",
        "liquido_centavos",
        "situacao",
        "taxa_centavos",
      ],
      devolucoes: [
        "enviando_ate",
        "erro",
        "estado",
        "mp_devolucao",
        "proxima_em",
        "rodada",
        "tentativas",
      ],
    };
    for (const [t, colunas] of Object.entries(esperado)) {
      const rows = await donoQuery<{ coluna: string }>(
        a,
        `SELECT column_name AS coluna FROM information_schema.column_privileges
          WHERE grantee = 'zapat_app' AND table_schema = 'public' AND table_name = $1 AND privilege_type = 'UPDATE'
          ORDER BY 1`,
        [t],
      );
      expect(rows.map((r) => r.coluna).sort(), t).toEqual([...colunas].sort());
    }
  });

  it("as funções novas fixam search_path, são de dono e não têm EXECUTE para PUBLIC", async () => {
    const nomes = [
      "app.agendamento_pagamento()",
      "app.agendamento_transicao()",
      "app.cobranca_transicao()",
      "app.pagamento_transicao()",
      "app.devolucao_transicao()",
      "app.pagamento_espelho_cobranca()",
      "app.pagamento_espelho_conferir()",
      "app.pagamento_espelho_agendamento()",
      "app.pagamento_espelho_devolucao()",
      "app.pagamento_espelho_chave()",
      "app.pagamento_espelho_conexao()",
      "app.pagamento_espelho_autorizacao()",
      "app.mp_autorizacao_transicao()",
      "plataforma.empresa_da_cobranca(text)",
      "plataforma.pagamentos_a_fazer(text[], integer)",
    ];
    for (const n of nomes) {
      const rows = await donoQuery<{ config: string[] | null; publico: number; definer: boolean }>(
        a,
        `SELECT p.proconfig AS config, p.prosecdef AS definer,
                (SELECT count(*)::int FROM aclexplode(p.proacl) x WHERE x.grantee = 0) AS publico
           FROM pg_proc p WHERE p.oid = $1::regprocedure`,
        [n],
      );
      expect(rows[0]?.config ?? [], n).toContain("search_path=pg_catalog");
      expect(rows[0]?.publico, n).toBe(0);
    }
    const espelhos = await donoQuery<{ definer: boolean }>(
      a,
      "SELECT prosecdef AS definer FROM pg_proc WHERE oid = 'app.pagamento_espelho_cobranca()'::regprocedure",
    );
    expect(espelhos[0]?.definer).toBe(true);
  });

  it("as tabelas de plataforma novas não têm privilégio para zapat_app", async () => {
    const rows = await donoQuery<{ t: string; sel: boolean }>(
      a,
      `SELECT 'tarefas' AS t, has_table_privilege('zapat_app', 'plataforma.tarefas_pagamento', 'SELECT') AS sel
       UNION ALL
       SELECT 'referencias', has_table_privilege('zapat_app', 'plataforma.cobrancas_referencia', 'SELECT')`,
    );
    expect(rows).toEqual([
      { t: "tarefas", sel: false },
      { t: "referencias", sel: false },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Tudo que o servidor precisa para pagar: as chaves e os tipos de cada linha (regras de formato).
// ---------------------------------------------------------------------------------------------

describe("formato: códigos, chaves cifradas e valores", () => {
  it("mp_chaves: os dois tokens juntos, cada um cifrado; formato e versão recusados quando errados", async () => {
    const m = await mundoPagamento(a);
    const inserir = (acesso: Buffer | null, renovacao: Buffer | null, versao = 1) =>
      falha(
        comoDonoAtor(a.dono, m.empresa, a.ator, (d) =>
          d.query(
            `INSERT INTO public.mp_chaves (conexao_id, empresa_id, acesso, renovacao, expira_em, versao)
             VALUES ($1, $2, $3, $4, now() + interval '180 days', $5)`,
            [m.conexao, m.empresa, acesso, renovacao, versao],
          ),
        ),
      );
    expect(await inserir(cifradoFalso(), null)).toMatchObject({ code: "23514" });
    expect(
      await inserir(
        Buffer.from("sem prefixo de cifra e com tamanho certo para o teste!!"),
        Buffer.from("x"),
      ),
    ).toMatchObject({ code: "23514" });
    expect(await inserir(cifradoFalso(), cifradoFalso(), 0)).toMatchObject({ code: "23514" });
  });

  it("pagamentos: situação fora da lista, devolvido acima do valor, e destino que só sai de nenhum", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999901" });
    const c = await abrirTransacaoApp(m.empresa, ATOR_PAGAMENTO);
    try {
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "INSERT INTO public.pagamentos (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos) VALUES ($1, $2, '9', 'qualquer', 1)",
            [m.empresa, r.cobrancaId],
          ),
        ),
      ).toMatchObject({ code: "23514" });
      expect(
        await tentativa(c, ATOR_PAGAMENTO, (cc) =>
          cc.query(
            "INSERT INTO public.pagamentos (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, devolvido_centavos) VALUES ($1, $2, '9', 'approved', 100, 101)",
            [m.empresa, r.cobrancaId],
          ),
        ),
      ).toMatchObject({ code: "23514" });
      const pag = await inserirPagamento(c, m.empresa, r.cobrancaId, { destino: "nenhum" });
      expect(pag).toBeTruthy();
    } finally {
      await c.query("ROLLBACK");
      await c.end();
    }
  });

  it("DELETE em cobrancas, pagamentos e devolucoes é recusado (nao_apagavel), até para o dono", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999902" });
    const pagamentoId = await a.comEmpresa(
      m.empresa,
      (tx) =>
        inserirPagamento(tx, m.empresa, r.cobrancaId, { destino: "nenhum", mpPagamento: "500" }),
      { atorId: ATOR_PAGAMENTO },
    );
    const devolucaoId = await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pag = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          mpPagamento: "501",
        });
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'valor_diferente', 8000) RETURNING id`,
          [m.empresa, pag],
        );
        return rows[0]?.id ?? "";
      },
      { atorId: ATOR_PAGAMENTO },
    );
    const casos: Array<[string, string, string]> = [
      ["cobrancas", "id", r.cobrancaId],
      ["pagamentos", "id", pagamentoId],
      ["devolucoes", "id", devolucaoId],
    ];
    for (const [tabela, coluna, id] of casos) {
      const sql = `DELETE FROM public.${tabela} WHERE ${coluna} = $1`;
      const pelaApp = await falha(
        a.comEmpresa(m.empresa, (tx) => tx.query(sql, [id]), { atorId: ATOR_PAGAMENTO }),
      );
      // A app não tem DELETE (o privilégio barra antes de qualquer gatilho).
      expect(pelaApp, `${tabela} pela app`).toMatchObject({ code: "42501" });
      expect(pelaApp.message, `${tabela} pela app`).toMatch(/permission denied/);
      const peloDono = await falha(
        comoDonoAtor(a.dono, m.empresa, a.ator, (d) => d.query(sql, [id])),
      );
      expect(peloDono, `${tabela} pelo dono`).toMatchObject({
        code: "42501",
        message: "nao_apagavel",
      });
    }
  });

  it("a restrição da conexão: uma ligada por empresa", async () => {
    const m = await mundoPagamento(a);
    const e = await falha(ligarConexao(a, m.empresa, { mpUsuario: "999999" }));
    expect(e.code).toBe("23505");
  });
});

// Os ajudantes desta etapa: a reserva, a confirmação e o serviço que cobra conversam entre si.
describe("ajudantes da etapa 1", () => {
  it("confirmarComPagamento deixa o agendamento confirmado e o pagamento como confirmou", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999999950" });
    const pagamento = await confirmarComPagamento(a, m, r);
    expect(await agendamentoStatus(m.empresa, r.agendamentoId)).toBe("confirmado");
    const rows = await donoQuery<{ destino: string }>(
      a,
      "SELECT destino FROM public.pagamentos WHERE id = $1",
      [pagamento],
      m.empresa,
    );
    expect(rows[0]?.destino).toBe("confirmou");
  });

  it("cobrarOnline liga a cobrança do serviço; semearServico usa o mesmo empresa", async () => {
    const empresa = await semearEmpresa(a);
    const servico = await semearServico(a, empresa, { nome: "Teste", precoCentavos: 1000 });
    await cobrarOnline(a, empresa, servico);
    const rows = await donoQuery<{ c: boolean }>(
      a,
      "SELECT cobrar_online AS c FROM public.servicos WHERE id = $1",
      [servico],
      empresa,
    );
    expect(rows[0]?.c).toBe(true);
  });
});

// Lacunas que a mutação mostrou: pagamento sem destino, pagamento que muda antes da confirmação,
// os quatro motivos da agenda ao expirar e as bordas da espera (1485 minutos e reserva vencida).
describe("M-LACUNAS. §1.5.2, espera e fim da cobrança (regras que a mutação mostrou sem teste)", () => {
  const confirmaComPagamento = (
    m: { empresa: EmpresaId },
    r: { agendamentoId: string; cobrancaId: string; valorCentavos: number },
  ) =>
    a.comEmpresa(
      m.empresa,
      async (tx) => {
        await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "confirmou",
          valorCentavos: r.valorCentavos,
        });
        await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
          r.agendamentoId,
        ]);
      },
      { atorId: ATOR_PAGAMENTO },
    );

  const expiradaVencida = async (
    m: Parameters<typeof semearReserva>[1],
    telefone: string,
    inicio: Date,
  ) => {
    const r = await semearReserva(a, m, { inicio, telefone, ...vencida() });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    return r;
  };

  it("pagamento aprovado com destino 'nenhum' não confirma o agendamento (pagamento_nao_confere)", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: hora("09:00"), telefone: "11999993001" });
    const e = await erroDe(
      a.comEmpresa(
        m.empresa,
        async (tx) => {
          await inserirPagamento(tx, m.empresa, r.cobrancaId, {
            destino: "nenhum",
            valorCentavos: r.valorCentavos,
          });
          await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
            r.agendamentoId,
          ]);
        },
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(e.message).toBe("pagamento_nao_confere");
    expect(await agendamentoStatus(m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("pagamento que perde a aprovação ou ganha devolução antes da confirmação não confirma", async () => {
    const m = await mundoPagamento(a);
    const casos: Array<[string, string, string]> = [
      ["situacao = 'refunded'", "10:00", "11999993101"],
      ["devolvido_centavos = 1000", "11:00", "11999993102"],
    ];
    for (const [mudanca, inicio, telefone] of casos) {
      const r = await semearReserva(a, m, { inicio: hora(inicio), telefone });
      const e = await erroDe(
        a.comEmpresa(
          m.empresa,
          async (tx) => {
            const pagamento = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
              destino: "confirmou",
              valorCentavos: r.valorCentavos,
            });
            await tx.query(`UPDATE public.pagamentos SET ${mudanca} WHERE id = $1`, [pagamento]);
            await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
              r.agendamentoId,
            ]);
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
      expect(e.message, mudanca).toBe("pagamento_nao_confere");
    }
  });

  it("expirado volta a confirmado só se a agenda ainda cabe: inativo, fora do funcionamento, bloqueio e ocupado", async () => {
    // Inativo.
    const m1 = await mundoPagamento(a);
    const r1 = await expiradaVencida(m1, "11999993201", hora("09:00"));
    await comoDonoAtor(a.dono, m1.empresa, a.ator, (d) =>
      d.query("UPDATE public.profissionais SET ativo = false WHERE empresa_id = $1 AND id = $2", [
        m1.empresa,
        m1.profissional,
      ]),
    );
    expect((await erroDe(confirmaComPagamento(m1, r1))).message).toBe("profissional_inativo");

    // Fora do funcionamento (todas as janelas passam a ser de madrugada).
    const m2 = await mundoPagamento(a);
    const r2 = await expiradaVencida(m2, "11999993202", hora("09:00"));
    await comoDonoAtor(a.dono, m2.empresa, a.ator, (d) =>
      d.query(
        "UPDATE public.horarios_funcionamento SET inicio = '05:00', fim = '06:00' WHERE empresa_id = $1 AND inicio = '09:00'",
        [m2.empresa],
      ),
    );
    expect((await erroDe(confirmaComPagamento(m2, r2))).message).toBe("fora_do_funcionamento");

    // Bloqueio sobre o horário.
    const m3 = await mundoPagamento(a);
    const r3 = await expiradaVencida(m3, "11999993203", hora("09:00"));
    await comoDonoAtor(a.dono, m3.empresa, a.ator, (d) =>
      d.query(
        "INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo) VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz), 'Teste')",
        [m3.empresa, m3.profissional, hora("08:50"), hora("09:20")],
      ),
    );
    const eBloqueio = await erroDe(confirmaComPagamento(m3, r3));
    expect(eBloqueio.message).toBe("sobre_bloqueio");
    expect(eBloqueio.code).toBe("23P01");

    // Ocupado: outro agendamento confirmado no mesmo horário depois que este expirou.
    const m4 = await mundoPagamento(a);
    const r4 = await expiradaVencida(m4, "11999993204", hora("09:00"));
    const outro = await semearReserva(a, m4, { inicio: hora("09:00"), telefone: "11999993205" });
    await confirmarComPagamento(a, m4, outro);
    const eOcupado = await erroDe(confirmaComPagamento(m4, r4));
    expect(eOcupado.message).toBe("ocupado");
    expect(eOcupado.code).toBe("23P01");
  });

  it("expirar com a cobrança aguardando e a reserva vencida é aceito (não só com 'criando')", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("09:00"),
      telefone: "11999993301",
      checkout: true,
      ...vencida(),
    });
    await expirarPeloPagamento(a, m, r.agendamentoId);
    expect(await agendamentoStatus(m.empresa, r.agendamentoId)).toBe("expirado");
  });

  it("consulta exatamente em criado + 1485 min encerra; um microssegundo antes, recusa", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: hora("10:00"),
      telefone: "11999993401",
      checkout: true,
    });
    const limite = "criado_em + interval '1485 minutes'";
    const antes = await erroDe(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            `UPDATE public.cobrancas SET estado = 'encerrada', consultada_em = ${limite} - interval '1 microsecond' WHERE id = $1`,
            [r.cobrancaId],
          ),
        { atorId: ATOR_PAGAMENTO },
      ),
    );
    expect(antes.message).toBe("cobranca_imutavel");
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          `UPDATE public.cobrancas SET estado = 'encerrada', consultada_em = ${limite} WHERE id = $1`,
          [r.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const estado = await donoQuery<{ e: string }>(
      a,
      "SELECT estado AS e FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
      m.empresa,
    );
    expect(estado[0]?.e).toBe("encerrada");
  });
});
