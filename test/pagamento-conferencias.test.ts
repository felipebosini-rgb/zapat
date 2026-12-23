import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Conferencias,
  criarConferencias,
  type ReservaConferencia,
} from "../src/db/conferencias.ts";
import { criarFilaPagamentos } from "../src/db/fila-pagamentos.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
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
import { expirarReservaConferencia, prepararConferencia } from "./ajudantes/mercado-pago-banco.ts";
import {
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Conferências do pagamento (fatia B1, PR B, etapa 1): o aviso, reservar, fechar com sucesso, com
 * falha, ou perdido; os pontos do tempo, as esperas, o pagamento em análise; e a fila de tarefas.
 * Os casos de tempo andam para trás com `criadaEm` (a data de criação fica no passado) e comparam
 * no SQL, para não perder microssegundos no Node.
 */

let a: Ambiente;
let conferencias: Conferencias;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  conferencias = criarConferencias({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Uma reserva com checkout, e a conferência já vencida (pode ser reservada agora). */
async function reservaAguardando(
  m: Mundo,
  o: { readonly telefone: string; readonly criadaEm?: Date; readonly reservaAte?: Date },
): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone: o.telefone,
    checkout: true,
    ...(o.criadaEm === undefined ? {} : { criadaEm: o.criadaEm }),
    ...(o.reservaAte === undefined ? {} : { reservaAte: o.reservaAte }),
  });
  await prepararConferencia(a, m.empresa, r.cobrancaId);
  return r;
}

/** Reserva e fecha com sucesso; devolve a reserva usada. */
async function conferirComSucesso(
  empresa: EmpresaId,
  cobrancaId: string,
): Promise<ReservaConferencia> {
  const r = await conferencias.reservar(empresa, cobrancaId);
  expect(r.tipo).toBe("reservada");
  if (r.tipo !== "reservada") {
    throw new Error("sem reserva");
  }
  expect(await conferencias.fecharComSucesso(empresa, r.reserva)).toBe("fechada");
  return r.reserva;
}

/** Consulta como dono (com a empresa no contexto) e devolve a primeira linha. */
async function sqlDono<T extends Record<string, unknown>>(
  empresa: EmpresaId,
  texto: string,
  valores: unknown[],
): Promise<T> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) => c.query<T>(texto, valores));
  const linha = rows[0];
  if (linha === undefined) {
    throw new Error("sem linha");
  }
  return linha;
}

describe("CF1 a CF3. os pontos do tempo", () => {
  it("CF1: criada há 3 min 10 s, consulta com sucesso: o próximo é criação + 6 min", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, {
      telefone: fone(1),
      criadaEm: new Date(Date.now() - (3 * 60 + 10) * 1000),
    });
    await conferirComSucesso(m.empresa, r.cobrancaId);
    const { ok } = await sqlDono<{ ok: boolean }>(
      m.empresa,
      "SELECT conferir_em = criado_em + interval '6 minutes' AS ok FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(ok).toBe(true);
  });

  it("CF2: criada há 14 min 30 s: o próximo é a reserva (nunca antes dela)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, {
      telefone: fone(2),
      criadaEm: new Date(Date.now() - (14 * 60 + 30) * 1000),
    });
    await conferirComSucesso(m.empresa, r.cobrancaId);
    const { ok } = await sqlDono<{ ok: boolean }>(
      m.empresa,
      "SELECT conferir_em = reserva_ate AND conferir_em > clock_timestamp() - interval '1 minute' AS ok FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(ok).toBe(true);
  });

  it("CF3: 48 min vai a 165; 166 min vai a 1485; 1486 min sem nada à frente encerra", async () => {
    const casos: { minutos: number; alvo: string | null; encerra: boolean }[] = [
      { minutos: 48, alvo: "165", encerra: false },
      { minutos: 166, alvo: "1485", encerra: false },
      { minutos: 1486, alvo: null, encerra: true },
    ];
    for (const [i, caso] of casos.entries()) {
      const m = await mundoPagamento(a);
      const r = await reservaAguardando(m, {
        telefone: fone(30 + i),
        criadaEm: new Date(Date.now() - caso.minutos * 60_000),
      });
      await conferirComSucesso(m.empresa, r.cobrancaId);
      const linha = await sqlDono<{
        alvo_ok: boolean | null;
        estado: string;
        sem_conferir: boolean;
      }>(
        m.empresa,
        `SELECT conferir_em = criado_em + make_interval(mins => $2::integer) AS alvo_ok,
                estado, conferir_em IS NULL AS sem_conferir
           FROM public.cobrancas WHERE id = $1`,
        [r.cobrancaId, caso.alvo === null ? 0 : Number(caso.alvo)],
      );
      if (caso.alvo !== null) {
        expect(linha.alvo_ok).toBe(true);
        expect(linha.estado).toBe("aguardando");
      } else {
        expect(linha.sem_conferir).toBe(true);
        expect(linha.estado).toBe("encerrada");
      }
    }
  });
});

describe("CF4. pagamento em análise", () => {
  it("CF4: com pagamento pending dentro da janela, vai a um dia depois da consulta; depois da janela, encerra", async () => {
    // Dentro da janela (1486 min de criação).
    const dentro = await mundoPagamento(a);
    const rd = await reservaAguardando(dentro, {
      telefone: fone(40),
      criadaEm: new Date(Date.now() - 1486 * 60_000),
    });
    await a.comEmpresa(
      dentro.empresa,
      (tx) => inserirPagamento(tx, dentro.empresa, rd.cobrancaId, { situacao: "pending" }),
      { atorId: ATOR_PAGAMENTO },
    );
    await conferirComSucesso(dentro.empresa, rd.cobrancaId);
    const dentroOk = await sqlDono<{ ok: boolean; estado: string }>(
      dentro.empresa,
      `SELECT conferir_em = consultada_em + interval '1 day' AS ok, estado
         FROM public.cobrancas WHERE id = $1`,
      [rd.cobrancaId],
    );
    expect(dentroOk).toEqual({ ok: true, estado: "aguardando" });

    // Depois da janela: 1485 min + 5 dias + 1 min de criação.
    const fora = await mundoPagamento(a);
    const minutosFora = 1485 + 5 * 24 * 60 + 1;
    const rf = await reservaAguardando(fora, {
      telefone: fone(41),
      criadaEm: new Date(Date.now() - minutosFora * 60_000),
    });
    await a.comEmpresa(
      fora.empresa,
      (tx) => inserirPagamento(tx, fora.empresa, rf.cobrancaId, { situacao: "pending" }),
      { atorId: ATOR_PAGAMENTO },
    );
    await conferirComSucesso(fora.empresa, rf.cobrancaId);
    const foraOk = await sqlDono<{ estado: string; sem_conferir: boolean }>(
      fora.empresa,
      "SELECT estado, conferir_em IS NULL AS sem_conferir FROM public.cobrancas WHERE id = $1",
      [rf.cobrancaId],
    );
    expect(foraOk).toEqual({ estado: "encerrada", sem_conferir: true });
  });
});

describe("CF5 a CF7. falhas", () => {
  it("CF5: seis falhas seguidas com criação há 100 min: esperas 1, 2, 5, 15, 60, 60 a partir de cada reserva", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, {
      telefone: fone(50),
      criadaEm: new Date(Date.now() - 100 * 60_000),
    });
    // Depois da última espera, a 6ª e as seguintes continuam em 60 min (a partir da própria reserva).
    const esperas = [1, 2, 5, 15, 60, 60];
    for (const [indice, espera] of esperas.entries()) {
      await prepararConferencia(a, m.empresa, r.cobrancaId);
      const res = await conferencias.reservar(m.empresa, r.cobrancaId);
      expect(res.tipo).toBe("reservada");
      if (res.tipo !== "reservada") {
        return;
      }
      expect(await conferencias.fecharComFalha(m.empresa, res.reserva)).toBe("fechada");
      const { ok, falhas } = await sqlDono<{ ok: boolean; falhas: number }>(
        m.empresa,
        `SELECT conferir_em = $2::timestamptz + make_interval(mins => $3::integer) AS ok, falhas
           FROM public.cobrancas WHERE id = $1`,
        [r.cobrancaId, res.reserva.inicio, espera],
      );
      expect({ indice, ok, falhas }).toEqual({ indice, ok: true, falhas: indice + 1 });
    }
    // O ponto dos 165 só vence quando a espera passaria dele: aqui, criação + 100 min, nunca.
    const fim = await sqlDono<{ consultada: boolean }>(
      m.empresa,
      "SELECT consultada_em IS NOT NULL AS consultada FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(fim.consultada).toBe(false);
  });

  it("CF6: falha com a reserva há 13 min 50 s: o ponto dos 14 min vem antes da espera de 1 min", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, {
      telefone: fone(51),
      criadaEm: new Date(Date.now() - (13 * 60 + 50) * 1000),
    });
    const res = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(res.tipo).toBe("reservada");
    if (res.tipo !== "reservada") {
      return;
    }
    await conferencias.fecharComFalha(m.empresa, res.reserva);
    const { ok } = await sqlDono<{ ok: boolean }>(
      m.empresa,
      "SELECT conferir_em = criado_em + interval '14 minutes' AS ok FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(ok).toBe(true);
  });

  it("CF7: três dias só com falhas continua aguardando; a primeira consulta com sucesso encerra", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, {
      telefone: fone(52),
      criadaEm: new Date(Date.now() - 3 * 24 * 60 * 60_000),
    });
    for (let i = 0; i < 2; i += 1) {
      await prepararConferencia(a, m.empresa, r.cobrancaId);
      const res = await conferencias.reservar(m.empresa, r.cobrancaId);
      expect(res.tipo).toBe("reservada");
      if (res.tipo === "reservada") {
        await conferencias.fecharComFalha(m.empresa, res.reserva);
      }
    }
    expect(
      (
        await sqlDono<{ estado: string }>(
          m.empresa,
          "SELECT estado FROM public.cobrancas WHERE id = $1",
          [r.cobrancaId],
        )
      ).estado,
    ).toBe("aguardando");

    await prepararConferencia(a, m.empresa, r.cobrancaId);
    await conferirComSucesso(m.empresa, r.cobrancaId);
    const fim = await sqlDono<{ estado: string; sem_conferir: boolean }>(
      m.empresa,
      "SELECT estado, conferir_em IS NULL AS sem_conferir FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(fim).toEqual({ estado: "encerrada", sem_conferir: true });
  });
});

describe("CF8 a CF10. avisos", () => {
  it("CF8: aviso entre reservar e fechar: chegou_aviso, sem conferir_em no futuro, e o aviso segue para consultar", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(60) });
    const res = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(res.tipo).toBe("reservada");
    if (res.tipo !== "reservada") {
      return;
    }
    expect(await conferencias.receberAviso(m.empresa, r.cobrancaId, "900001")).toBe(true);
    expect(await conferencias.fecharComSucesso(m.empresa, res.reserva)).toBe("chegou_aviso");

    const { ok } = await sqlDono<{ ok: boolean }>(
      m.empresa,
      `SELECT conferir_em <= clock_timestamp() AND conferindo_ate IS NULL AND consultada_em IS NULL AS ok
         FROM public.cobrancas WHERE id = $1`,
      [r.cobrancaId],
    );
    expect(ok).toBe(true);
    const de2 = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(de2.tipo === "reservada" && de2.reserva.consultar.includes("900001")).toBe(true);
  });

  it("CF9: vinte avisos, o 21º (não grava, não falha) e a repetição de um dos 20 (volta a consultar)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(61) });
    for (let i = 1; i <= 20; i += 1) {
      expect(await conferencias.receberAviso(m.empresa, r.cobrancaId, String(900_000 + i))).toBe(
        true,
      );
    }
    await conferirComSucesso(m.empresa, r.cobrancaId);
    expect(await conferencias.receberAviso(m.empresa, r.cobrancaId, "900021")).toBe(true);
    expect(await conferencias.receberAviso(m.empresa, r.cobrancaId, "900005")).toBe(true);

    const { n, seq } = await sqlDono<{ n: number; seq: number }>(
      m.empresa,
      `SELECT (SELECT count(*)::int FROM public.cobrancas_avisos WHERE cobranca_id = $1) AS n,
              (SELECT avisos_seq FROM public.cobrancas WHERE id = $1) AS seq`,
      [r.cobrancaId],
    );
    expect(n).toBe(20);
    expect(seq).toBe(22);
    const repetido = await sqlDono<{ consultado: boolean }>(
      m.empresa,
      "SELECT consultado_em IS NOT NULL AS consultado FROM public.cobrancas_avisos WHERE cobranca_id = $1 AND mp_pagamento = '900005'",
      [r.cobrancaId],
    );
    expect(repetido.consultado).toBe(false);
  });

  it("CF10: reserva vencida tomada por outro; o primeiro a fechar não muda nada", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(62) });
    const primeira = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(primeira.tipo).toBe("reservada");
    if (primeira.tipo !== "reservada") {
      return;
    }
    await expirarReservaConferencia(a, m.empresa, r.cobrancaId);
    const segunda = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(segunda.tipo).toBe("reservada");
    if (segunda.tipo !== "reservada") {
      return;
    }

    expect(await conferencias.fecharComSucesso(m.empresa, primeira.reserva)).toBe("perdida");
    const antes = await sqlDono<{ consultada: boolean; conferencias: number }>(
      m.empresa,
      `SELECT consultada_em IS NOT NULL AS consultada, conferencias FROM public.cobrancas WHERE id = $1`,
      [r.cobrancaId],
    );
    expect(antes).toEqual({ consultada: false, conferencias: 0 });
    expect(await conferencias.fecharComSucesso(m.empresa, segunda.reserva)).toBe("fechada");
  });
});

describe("CF11. duas reservas em paralelo", () => {
  it("uma reservada, a outra nada", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(63) });
    const duas = await Promise.all([
      conferencias.reservar(m.empresa, r.cobrancaId),
      conferencias.reservar(m.empresa, r.cobrancaId),
    ]);
    expect(duas.map((x) => x.tipo).sort()).toEqual(["nada", "reservada"]);
    const estado = await sqlDono<{ estado: string }>(
      m.empresa,
      "SELECT estado FROM public.cobrancas WHERE id = $1",
      [r.cobrancaId],
    );
    expect(estado.estado).toBe("aguardando");
  });
});

describe("FI1. a fila de tarefas", () => {
  it("duas empresas com tarefas: aFazer acha as duas, só com ids; empresaDaCobranca acha pela referência", async () => {
    const m1 = await mundoPagamento(a);
    const m2 = await mundoPagamento(a);
    const r1 = await semearReserva(a, m1, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(70),
      ...vencida(),
    });
    const r2 = await semearReserva(a, m2, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(71),
      ...vencida(),
    });

    const fila = criarFilaPagamentos({ executor: a.pool });
    const tarefas = await fila.aFazer(["liberar"], 500);
    const achadas = tarefas.filter((t) => t.id === r1.agendamentoId || t.id === r2.agendamentoId);
    expect(achadas).toHaveLength(2);
    for (const t of achadas) {
      expect(Object.keys(t).sort()).toEqual(["empresaId", "id", "tarefa"]);
      expect(t.tarefa).toBe("liberar");
    }
    expect(achadas.find((t) => t.id === r1.agendamentoId)?.empresaId).toBe(m1.empresa);
    expect(achadas.find((t) => t.id === r2.agendamentoId)?.empresaId).toBe(m2.empresa);

    expect(await fila.empresaDaCobranca(r1.referencia)).toEqual({
      empresaId: m1.empresa,
      cobrancaId: r1.cobrancaId,
    });
    expect(await fila.empresaDaCobranca("curta")).toBeNull();
    expect(await fila.empresaDaCobranca("a".repeat(22))).toBeNull();
  });
});

describe("CF12 a CF14. prazos da reserva, da conta parada e da janela", () => {
  it("CF12: a reserva dura exatamente 60 segundos", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(50) });
    const res = await conferencias.reservar(m.empresa, r.cobrancaId);
    expect(res.tipo).toBe("reservada");
    if (res.tipo !== "reservada") {
      return;
    }
    const prazo = await sqlDono<{ exato: boolean }>(
      m.empresa,
      `SELECT conferindo_ate = $2::timestamptz + interval '60 seconds' AS exato
         FROM public.cobrancas WHERE id = $1`,
      [r.cobrancaId, res.reserva.inicio],
    );
    expect(prazo).toEqual({ exato: true });
  });

  it("CF13: conta sem acesso: a conferência não reserva e adia 24 horas", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAguardando(m, { telefone: fone(51) });
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE id = $1", [m.conexao]),
    );
    expect((await conferencias.reservar(m.empresa, r.cobrancaId)).tipo).toBe("parada");
    const { horas } = await sqlDono<{ horas: number }>(
      m.empresa,
      `SELECT extract(epoch FROM (conferir_em - clock_timestamp())) / 3600 AS horas
         FROM public.cobrancas WHERE id = $1`,
      [r.cobrancaId],
    );
    expect(Number(horas)).toBeGreaterThan(23.99);
    expect(Number(horas)).toBeLessThan(24.01);
  });

  it("CF14: em análise, a cinco dias menos um minuto da janela ainda segue sendo conferido", async () => {
    const m = await mundoPagamento(a);
    const minutos = 1485 + 5 * 24 * 60 - 1;
    const r = await reservaAguardando(m, {
      telefone: fone(52),
      criadaEm: new Date(Date.now() - minutos * 60_000),
    });
    await a.comEmpresa(
      m.empresa,
      (tx) => inserirPagamento(tx, m.empresa, r.cobrancaId, { situacao: "pending" }),
      { atorId: ATOR_PAGAMENTO },
    );
    await conferirComSucesso(m.empresa, r.cobrancaId);
    const fim = await sqlDono<{ ok: boolean; estado: string }>(
      m.empresa,
      `SELECT conferir_em = consultada_em + interval '1 day' AS ok, estado
         FROM public.cobrancas WHERE id = $1`,
      [r.cobrancaId],
    );
    expect(fim).toEqual({ ok: true, estado: "aguardando" });
  });
});
