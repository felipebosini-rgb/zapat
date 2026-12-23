import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarDevolucoes, type Devolucoes, type ReservaDevolucao } from "../src/db/devolucoes.ts";
import { criarMpConexoes } from "../src/db/mp-conexoes.ts";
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
import {
  cofreDeTeste,
  devolucaoVencida,
  semearDevolucao,
  vencerApagar,
} from "./ajudantes/mercado-pago-banco.ts";
import { mundoPagamento, semearReserva } from "./ajudantes/pagamento.ts";

/**
 * Devoluções ao Mercado Pago no banco (fatia B1, PR B, etapa 1): as esperas de cada falha, a rodada
 * nova, a chave de idempotência e a consulta antes de repetir, a devolução feita (mesmo depois de a
 * reserva ser tomada), e a reserva perdida. Banco de verdade; o MP não é chamado.
 */

let a: Ambiente;
let devolucoes: Devolucoes;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  devolucoes = criarDevolucoes({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Uma empresa com uma cobrança e uma devolução pendente desse pagamento. */
async function cenario(telefone: string): Promise<{ empresa: EmpresaId; devolucaoId: string }> {
  const m = await mundoPagamento(a);
  const r = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone,
    checkout: true,
  });
  const { devolucaoId } = await semearDevolucao(a, m.empresa, r.cobrancaId);
  return { empresa: m.empresa, devolucaoId };
}

/** Pega a reserva ou falha o teste. */
async function reservarOuFalhar(
  empresa: EmpresaId,
  devolucaoId: string,
): Promise<ReservaDevolucao> {
  const r = await devolucoes.reservar(empresa, devolucaoId);
  expect(r.tipo).toBe("reservada");
  if (r.tipo !== "reservada") {
    throw new Error("sem reserva");
  }
  return r.reserva;
}

/** Minutos que faltam para a devolução voltar a valer (como o banco vê). */
async function minutosAteProxima(empresa: EmpresaId, devolucaoId: string): Promise<number> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query<{ min: number }>(
      "SELECT extract(epoch FROM (proxima_em - clock_timestamp())) / 60 AS min FROM public.devolucoes WHERE id = $1",
      [devolucaoId],
    ),
  );
  return Number(rows[0]?.min ?? Number.NaN);
}

describe("DV1. doze falhas", () => {
  it("as esperas da tabela; a 12ª vira falhou com tentativas = 0; as 11 primeiras repetem", async () => {
    const { empresa, devolucaoId } = await cenario(fone(1));
    const esperas = [1, 5, 30, 120, 360, 1440, 1440, 1440, 1440, 1440, 1440];
    for (let tentativa = 1; tentativa <= 12; tentativa += 1) {
      await devolucaoVencida(a, empresa, devolucaoId);
      const reserva = await reservarOuFalhar(empresa, devolucaoId);
      const resultado = await devolucoes.registrarFalha(empresa, reserva, "saldo_insuficiente");
      if (tentativa < 12) {
        expect(resultado).toBe("repetir");
        const espera = esperas[tentativa - 1] ?? Number.NaN;
        const faltam = await minutosAteProxima(empresa, devolucaoId);
        // Tolerância de meio minuto (o relógio do banco anda entre a reserva e aqui).
        expect(Math.abs(faltam - espera)).toBeLessThan(0.5);
      } else {
        expect(resultado).toBe("falhou");
      }
    }
    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ estado: string; tentativas: number; erro: string }>(
        "SELECT estado, tentativas, erro FROM public.devolucoes WHERE id = $1",
        [devolucaoId],
      ),
    );
    expect(rows[0]).toEqual({ estado: "falhou", tentativas: 0, erro: "saldo_insuficiente" });
  });
});

describe("DV2. rodada nova depois de falhou", () => {
  it("consulta antes, chave com a rodada, e a contagem recomeça", async () => {
    const { empresa, devolucaoId } = await cenario(fone(2));
    for (let i = 0; i < 12; i += 1) {
      await devolucaoVencida(a, empresa, devolucaoId);
      const reserva = await reservarOuFalhar(empresa, devolucaoId);
      await devolucoes.registrarFalha(empresa, reserva, "saldo_insuficiente");
    }
    // A pessoa pede nova rodada (pendente, rodada + 1, agora).
    await a.comEmpresa(
      empresa,
      (tx) =>
        tx.query(
          `UPDATE public.devolucoes SET estado = 'pendente', rodada = rodada + 1,
                  proxima_em = clock_timestamp()
            WHERE id = $1`,
          [devolucaoId],
        ),
      { atorId: a.ator },
    );
    const reserva = await reservarOuFalhar(empresa, devolucaoId);
    expect(reserva.consultarAntes).toBe(true);
    expect(reserva.chaveIdempotencia).toBe(`${devolucaoId}-1`);
    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ tentativas: number }>("SELECT tentativas FROM public.devolucoes WHERE id = $1", [
        devolucaoId,
      ]),
    );
    expect(rows[0]?.tentativas).toBe(1);
  });
});

describe("DV3. primeira tentativa e a segunda", () => {
  it("a primeira não consulta antes; a segunda sim; a chave é a mesma", async () => {
    const { empresa, devolucaoId } = await cenario(fone(3));
    const primeira = await reservarOuFalhar(empresa, devolucaoId);
    expect(primeira.consultarAntes).toBe(false);
    expect(primeira.chaveIdempotencia).toBe(devolucaoId);
    expect(await devolucoes.registrarFalha(empresa, primeira, "tempo_esgotado")).toBe("repetir");

    await devolucaoVencida(a, empresa, devolucaoId);
    const segunda = await reservarOuFalhar(empresa, devolucaoId);
    expect(segunda.consultarAntes).toBe(true);
    expect(segunda.chaveIdempotencia).toBe(primeira.chaveIdempotencia);
  });
});

describe("DV4. devolução feita", () => {
  it("vale mesmo depois de a reserva ser tomada; uma vez só; quem perdeu a reserva não registra falha", async () => {
    const { empresa, devolucaoId } = await cenario(fone(4));
    const reservaA = await reservarOuFalhar(empresa, devolucaoId);

    // A reserva A vence; outro processo toma a devolução.
    await devolucaoVencida(a, empresa, devolucaoId);
    const reservaB = await reservarOuFalhar(empresa, devolucaoId);
    expect(reservaB.marca).not.toBe(reservaA.marca);

    expect(await devolucoes.registrarFalha(empresa, reservaA, "tempo_esgotado")).toBe("perdida");

    // Mesmo com a reserva A tomada, a devolução feita vale, uma só vez.
    expect(await devolucoes.registrarFeita(empresa, reservaA, "987654")).toBe(true);
    expect(await devolucoes.registrarFeita(empresa, reservaA, "987654")).toBe(false);
    expect(await devolucoes.registrarFeita(empresa, reservaB, "987654")).toBe(false);

    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{
        estado: string;
        mp_devolucao: string;
        situacao: string;
        devolvido: number;
        valor: number;
      }>(
        `SELECT d.estado, d.mp_devolucao, p.situacao, p.devolvido_centavos AS devolvido,
                p.valor_centavos AS valor
           FROM public.devolucoes d JOIN public.pagamentos p
             ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
          WHERE d.id = $1`,
        [devolucaoId],
      ),
    );
    expect(rows[0]).toEqual({
      estado: "feita",
      mp_devolucao: "987654",
      situacao: "refunded",
      devolvido: 8000,
      valor: 8000,
    });
  });
});

describe("DV5 a DV7. prazo da reserva e conta parada", () => {
  it("DV5: a reserva da devolução dura 60 segundos", async () => {
    const { empresa, devolucaoId } = await cenario(fone(60));
    await reservarOuFalhar(empresa, devolucaoId);
    const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ dentro: boolean }>(
        `SELECT enviando_ate > clock_timestamp() + interval '59 seconds'
                AND enviando_ate <= clock_timestamp() + interval '60 seconds' AS dentro
           FROM public.devolucoes WHERE id = $1`,
        [devolucaoId],
      ),
    );
    expect(rows[0]?.dentro).toBe(true);
  });

  it("DV6: conta sem acesso: a devolução não é reservada e adia 24 horas", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "10:00"),
      telefone: fone(61),
      checkout: true,
    });
    const { devolucaoId } = await semearDevolucao(a, m.empresa, r.cobrancaId);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE id = $1", [m.conexao]),
    );
    expect((await devolucoes.reservar(m.empresa, devolucaoId)).tipo).toBe("parada");
    const { rows } = await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query<{ horas: number }>(
        `SELECT extract(epoch FROM (proxima_em - clock_timestamp())) / 3600 AS horas
           FROM public.devolucoes WHERE id = $1`,
        [devolucaoId],
      ),
    );
    expect(Number(rows[0]?.horas)).toBeGreaterThan(23.99);
    expect(Number(rows[0]?.horas)).toBeLessThan(24.01);
  });

  it("DV7: conta desligada (chave já apagada): a devolução nova também não é reservada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(5), "10:00"), telefone: fone(62) });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.cobrancas SET estado = 'encerrada' WHERE id = $1", [r.cobrancaId]),
      { atorId: ATOR_PAGAMENTO },
    );
    const mp = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: cofreDeTeste(a) });
    await mp.desligar(m.empresa, a.ator);
    await vencerApagar(a, m.empresa, m.conexao);
    expect(await mp.apagarChave(m.empresa, m.conexao)).toBe("apagada");

    const { devolucaoId } = await semearDevolucao(a, m.empresa, r.cobrancaId);
    expect((await devolucoes.reservar(m.empresa, devolucaoId)).tipo).toBe("parada");
  });
});
