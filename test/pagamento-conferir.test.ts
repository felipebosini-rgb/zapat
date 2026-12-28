import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarConferencia } from "../src/pagamento/conferencia.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import {
  type CredencialMp,
  ErroMercadoPago,
  type ProvedorPagamento,
} from "../src/pagamento/provedor.ts";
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
  comConexao,
  expirarReservaConferencia,
  prepararConferencia,
} from "./ajudantes/mercado-pago-banco.ts";
import {
  cobrancaDoAgendamento,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import {
  type LogCapturado,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  type Pecas,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";

/**
 * Conferir uma cobrança com o Mercado Pago (fatia B1, PR B, etapa 3a): aviso que chega, pagamento
 * pendente, pagamento que chega pela busca, duplo aviso em paralelo, queda do MP e do processo.
 * Banco de verdade e o Mercado Pago falso (com conta e chave de verdade, pelo cofre).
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

interface ReservaComConta {
  readonly m: Mundo;
  readonly r: Reserva;
  readonly credencial: CredencialMp;
  readonly pecas: Pecas;
  readonly log: LogCapturado;
}

/** Registra no falso o checkout dessa reserva (o pagamento só existe se o checkout existir). */
async function registrarCheckout(mp: MercadoPagoFalso, acesso: string, r: Reserva): Promise<void> {
  await mp.criarCheckout(
    acesso,
    {
      referencia: r.referencia,
      valorCentavos: r.valorCentavos,
      servicoNome: "Corte",
      criadoEm: new Date(),
      reservaAte: new Date(Date.now() + 15 * 60_000),
      chaveIdempotencia: r.cobrancaId,
      avisoUrl: "https://painel.teste.exemplo/avisos",
      voltaUrl: "https://painel.teste.exemplo/pagamento",
    },
    new AbortController().signal,
  );
}

/** Uma empresa com conta ligada (com chave) e uma reserva aguardando pagamento, já vencida para conferir. */
async function cenario(
  mp: MercadoPagoFalso,
  telefone: string,
  o: { mpUsuario?: string; criadaEm?: Date; reservaAte?: Date } = {},
): Promise<ReservaComConta> {
  const log = logCapturado();
  const base = await mundoPagamento(a, { conexao: false });
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa, o.mpUsuario);
  const m = comConexao(base, conexaoId);
  const r = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone,
    checkout: true,
    ...(o.criadaEm === undefined ? {} : { criadaEm: o.criadaEm }),
    ...(o.reservaAte === undefined ? {} : { reservaAte: o.reservaAte }),
  });
  await registrarCheckout(mp, credencial.acesso, r);
  await prepararConferencia(a, m.empresa, r.cobrancaId);
  return { m, r, credencial, pecas: pecasDePagamento(a, mp, log), log };
}

/** Outra reserva na mesma empresa (mesma conta), com o checkout já no falso. */
async function outraReserva(
  mp: MercadoPagoFalso,
  m: Mundo,
  telefone: string,
  inicio: Date,
  acesso: string,
): Promise<Reserva> {
  const r = await semearReserva(a, m, { inicio, telefone, checkout: true });
  await registrarCheckout(mp, acesso, r);
  await prepararConferencia(a, m.empresa, r.cobrancaId);
  return r;
}

interface EstadoCobranca {
  readonly estado: string;
  readonly conferencias: number;
  readonly falhas: number;
  readonly consultada_em: Date | null;
}

async function estadoDaCobranca(empresa: EmpresaId, cobrancaId: string): Promise<EstadoCobranca> {
  const linhas = await donoQuery<EstadoCobranca>(
    a,
    "SELECT estado, conferencias, falhas, consultada_em FROM public.cobrancas WHERE id = $1",
    [cobrancaId],
    empresa,
  );
  const linha = linhas[0];
  if (linha === undefined) {
    throw new Error("sem cobrança");
  }
  return linha;
}

async function quantidadeDe(
  empresa: EmpresaId,
  tabela: "pagamentos" | "devolucoes",
): Promise<number> {
  const linhas = await donoQuery<{ n: number }>(
    a,
    `SELECT count(*)::int AS n FROM public.${tabela}`,
    [],
    empresa,
  );
  return linhas[0]?.n ?? -1;
}

/** Um provedor que, na busca pela referência, roda `depois` uma vez (o aviso que chega no meio). */
function comGanchoNaBusca(mp: MercadoPagoFalso, depois: () => Promise<void>): ProvedorPagamento {
  let disparou = false;
  return {
    urlDeAutorizacao: (p) => mp.urlDeAutorizacao(p),
    trocarCodigo: (p, s) => mp.trocarCodigo(p, s),
    renovar: (p, s) => mp.renovar(p, s),
    consultarConta: (acesso, s) => mp.consultarConta(acesso, s),
    criarCheckout: (acesso, p, s) => mp.criarCheckout(acesso, p, s),
    consultarPagamento: (acesso, id, s) => mp.consultarPagamento(acesso, id, s),
    devolver: (acesso, p, s) => mp.devolver(acesso, p, s),
    async buscarPorReferencia(acesso, referencia, sinal) {
      const achado = await mp.buscarPorReferencia(acesso, referencia, sinal);
      if (!disparou) {
        disparou = true;
        await depois();
      }
      return achado;
    },
  };
}

describe("PG43 a PG46. aviso, pendente e duplicidade", () => {
  it("PG43: aviso gravado e o MP diz pending: segue proposto, cobrança aguardando, nenhuma devolução", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia, { situacao: "pending" });
    expect(await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago)).toBe(true);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    expect((await estadoDaCobranca(m.empresa, r.cobrancaId)).estado).toBe("aguardando");
    expect(await quantidadeDe(m.empresa, "devolucoes")).toBe(0);
  });

  it("PG44: aviso com o id de pagamento de outra cobrança (mesma empresa e outra empresa): nada confirma nem devolve", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas, credencial } = await cenario(mp, fone(1));
    const outra = await outraReserva(mp, m, fone(2), sp(diaDeHoje(5), "11:00"), credencial.acesso);
    const pagoDaOutra = mp.controle.pagar(outra.referencia);
    await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pagoDaOutra);
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    // Outra empresa, com outra conta: o aviso é da cobrança de lá, entregue à cobrança daqui.
    const b = await cenario(mp, fone(3), { mpUsuario: "1234567891" });
    const pagoDeB = mp.controle.pagar(b.r.referencia);
    await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pagoDeB);
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    for (const reserva of [r, outra, b.r]) {
      const dono = reserva === b.r ? b.m.empresa : m.empresa;
      expect(await statusDoAgendamento(a, dono, reserva.agendamentoId)).toBe("proposto");
      expect((await estadoDaCobranca(dono, reserva.cobrancaId)).estado).toBe("aguardando");
      expect(await pagamentosDaCobranca(a, dono, reserva.cobrancaId)).toHaveLength(0);
    }
    expect(await quantidadeDe(m.empresa, "devolucoes")).toBe(0);
    expect(await quantidadeDe(b.m.empresa, "devolucoes")).toBe(0);
  });

  it("PG45: pago sem aviso, com o ponto do minuto 3 vencido: confirmado, cobrança paga, um pagamento 'confirmou'", async () => {
    const mp = mpFalsoDeProducao();
    const criadaEm = new Date(Date.now() - (3 * 60 + 10) * 1000);
    const { m, r, pecas } = await cenario(mp, fone(1), { criadaEm });
    mp.controle.pagar(r.referencia);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(cobranca?.estado).toBe("paga");
    const pagamentos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagamentos.map((p) => p.destino)).toEqual(["confirmou"]);
    expect(await quantidadeDe(m.empresa, "devolucoes")).toBe(0);
  });

  it("PG45b: aviso chega entre a consulta e o fechamento: de_novo; a conferência seguinte confirma", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia);
    // Um gancho no meio da conferência: o aviso chega depois da consulta e antes do fechamento.
    const conferenciasDoTeste = pecas.conferencias;
    const provedor = comGanchoNaBusca(mp, async () => {
      await conferenciasDoTeste.receberAviso(m.empresa, r.cobrancaId, pago);
    });
    const conferencia = criarConferencia({
      conferencias: conferenciasDoTeste,
      pagamentos: pecas.pagamentos,
      acesso: pecas.acesso,
      provedor,
      log: logCapturado(),
    });

    // O pagamento já é resolvido na mesma passagem; o aviso que chegou só pede uma passagem nova.
    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("de_novo");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
  });

  it("PG46: 20 avisos iguais em paralelo e três rodadas de conferência em paralelo: uma confirmação, um pagamento", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia);

    await Promise.all(
      Array.from({ length: 20 }, () =>
        pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago),
      ),
    );
    const resultados = await Promise.all([
      pecas.conferencia.conferir(m.empresa, r.cobrancaId),
      pecas.conferencia.conferir(m.empresa, r.cobrancaId),
      pecas.conferencia.conferir(m.empresa, r.cobrancaId),
    ]);

    expect(resultados).not.toContain("falhou");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect((await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).map((p) => p.destino)).toEqual([
      "confirmou",
    ]);
    expect(await quantidadeDe(m.empresa, "devolucoes")).toBe(0);
  });
});

describe("PG53. a queda do Mercado Pago e do processo", () => {
  it("PG53: MP fora por uma hora: falhas não gastam ponto; a reserva é liberada; na volta o pagamento da queda é confirmado", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1), {
      criadaEm: new Date(Date.now() - 20 * 60_000),
      reservaAte: new Date(Date.now() - 5 * 60_000),
    });
    const antes = await estadoDaCobranca(m.empresa, r.cobrancaId);

    mp.controle.fora = true;
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");
    const depois = await estadoDaCobranca(m.empresa, r.cobrancaId);
    expect(depois.conferencias).toBe(antes.conferencias);
    expect(depois.falhas).toBe(antes.falhas + 1);
    expect(depois.consultada_em).toBeNull();

    mp.controle.pagar(r.referencia);
    expect(await pecas.laco.rodadaLiberar()).toBe(1);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    expect((await estadoDaCobranca(m.empresa, r.cobrancaId)).estado).toBe("aguardando");

    mp.controle.fora = false;
    await prepararConferencia(a, m.empresa, r.cobrancaId);
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect((await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).map((p) => p.destino)).toEqual([
      "confirmou",
    ]);
  });

  it("PG53 (horário ocupado): na volta, o pagamento do horário já tomado vira devolução pendente", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas, credencial } = await cenario(mp, fone(1), {
      criadaEm: new Date(Date.now() - 20 * 60_000),
      reservaAte: new Date(Date.now() - 5 * 60_000),
    });
    mp.controle.fora = true;
    await pecas.conferencia.conferir(m.empresa, r.cobrancaId);
    mp.controle.pagar(r.referencia);
    await pecas.laco.rodadaLiberar();
    mp.controle.fora = false;

    // Outro cliente toma o horário que a reserva liberou.
    await outraReserva(mp, m, fone(2), sp(diaDeHoje(5), "10:00"), credencial.acesso);

    await prepararConferencia(a, m.empresa, r.cobrancaId);
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
    const pagamentos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagamentos.map((p) => [p.destino, p.motivo])).toEqual([["devolver", "horario_ocupado"]]);
  });

  it("PG53b: conta sem acesso: nada vira encerrado; ao religar a mesma conta, a rodada resolve o pagamento", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas, credencial } = await cenario(mp, fone(1));
    mp.controle.pagar(r.referencia);
    mp.controle.revogar(credencial.acesso);
    mp.controle.revogarRenovacao(credencial.renovacao);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");
    expect((await pecas.conexoes.situacao(m.empresa))?.estado).toBe("sem_acesso");
    expect((await estadoDaCobranca(m.empresa, r.cobrancaId)).estado).toBe("aguardando");

    const { conexaoId } = await pecas.conexoes.ligar(
      m.empresa,
      a.ator,
      mp.controle.credencial("1234567890"),
    );
    expect(conexaoId).toBe(m.conexao);

    expect(await pecas.laco.rodadaRede()).toBeGreaterThanOrEqual(1);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("PG53c (conferir): queda depois da reserva, depois do envio e depois da resposta; a reserva vence e a conferência retoma", async () => {
    // Queda depois da reserva: o processo cai com a conferência reservada.
    {
      const mp = mpFalsoDeProducao();
      const { m, r, pecas } = await cenario(mp, fone(1));
      mp.controle.pagar(r.referencia);
      const reservando = {
        ...pecas.conferencias,
        async reservar(e: EmpresaId, c: string) {
          const res = await pecas.conferencias.reservar(e, c);
          if (res.tipo === "reservada") {
            throw new Error("queda");
          }
          return res;
        },
      };
      const caiu = criarConferencia({
        conferencias: reservando,
        pagamentos: pecas.pagamentos,
        acesso: pecas.acesso,
        provedor: mp,
        log: logCapturado(),
      });
      await expect(caiu.conferir(m.empresa, r.cobrancaId)).rejects.toThrow("queda");
      await expirarReservaConferencia(a, m.empresa, r.cobrancaId);
      expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
      expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
      expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
    }

    // Queda depois do envio: a busca responde com erro, a conferência trata como falha e repete.
    {
      const mp = mpFalsoDeProducao();
      const { m, r, pecas } = await cenario(mp, fone(2));
      mp.controle.pagar(r.referencia);
      const envioQueFalha: ProvedorPagamento = {
        ...mp,
        async buscarPorReferencia(acesso, referencia, sinal) {
          await mp.buscarPorReferencia(acesso, referencia, sinal);
          throw new Error("queda depois do envio");
        },
      };
      const conferencia = criarConferencia({
        conferencias: pecas.conferencias,
        pagamentos: pecas.pagamentos,
        acesso: pecas.acesso,
        provedor: envioQueFalha,
        log: logCapturado(),
      });
      expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");
      expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
      await prepararConferencia(a, m.empresa, r.cobrancaId);
      expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
      expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    }

    // Queda depois da resposta: o banco não fecha a conferência.
    {
      const mp = mpFalsoDeProducao();
      const { m, r, pecas } = await cenario(mp, fone(3));
      mp.controle.pagar(r.referencia);
      const fechaQueCai = {
        ...pecas.conferencias,
        // Cai antes de fechar: o pagamento já foi gravado (resposta recebida), a reserva fica presa.
        async fecharComSucesso() {
          throw new Error("queda");
        },
      };
      const caiu = criarConferencia({
        conferencias: fechaQueCai,
        pagamentos: pecas.pagamentos,
        acesso: pecas.acesso,
        provedor: mp,
        log: logCapturado(),
      });
      await expect(caiu.conferir(m.empresa, r.cobrancaId)).rejects.toThrow("queda");
      await expirarReservaConferencia(a, m.empresa, r.cobrancaId);
      expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
      expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
      expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
      expect(await quantidadeDe(m.empresa, "devolucoes")).toBe(0);
    }
  });
});

describe("PG54. a consulta por id que falha, e se a busca roda ou para", () => {
  /** Um aviso gravado (com o id do pagamento) e o provedor da consulta por id trocado por `erro`. */
  async function comConsultaQueFalha(codigo: "recusado" | "sem_rede") {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas, log } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia, { situacao: "pending" });
    expect(await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago)).toBe(true);
    const contagem = { buscas: 0 };
    const provedor: ProvedorPagamento = {
      ...mp,
      async consultarPagamento() {
        throw new ErroMercadoPago(codigo);
      },
      async buscarPorReferencia(acesso, referencia, sinal) {
        contagem.buscas += 1;
        return mp.buscarPorReferencia(acesso, referencia, sinal);
      },
    };
    const conferencia = pecasDePagamento(a, provedor, log).conferencia;
    return { m, r, conferencia, contagem };
  }

  it("PG54a: consulta por id recusada não para: a busca roda mesmo assim", async () => {
    const { m, r, conferencia, contagem } = await comConsultaQueFalha("recusado");

    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");
    expect(contagem.buscas).toBe(1);
  });

  it("PG54b: consulta por id com falha de rede para a conferência: a busca não roda", async () => {
    const { m, r, conferencia, contagem } = await comConsultaQueFalha("sem_rede");

    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");
    expect(contagem.buscas).toBe(0);
  });

  it("PG54c: prazo de 45 s: a busca travada só é cortada aos 45 s, nem antes", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r } = await cenario(mp, fone(1));
    mp.controle.demora = 60_000;
    // O sinal da busca é o que o prazo corta: marca quando ele é cortado.
    let cortada = false;
    const provedor: ProvedorPagamento = {
      ...mp,
      async buscarPorReferencia(acesso, referencia, sinal) {
        sinal?.addEventListener("abort", () => {
          cortada = true;
        });
        return mp.buscarPorReferencia(acesso, referencia, sinal);
      },
    };
    const conferencia = pecasDePagamento(a, provedor, logCapturado()).conferencia;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const resultado = conferencia.conferir(m.empresa, r.cobrancaId);
      // A busca só começa depois de algumas idas ao banco: espera ela chegar ao MP falso.
      while (mp.controle.chamadas.buscarPorReferencia === 0) {
        await new Promise((x) => setImmediate(x));
      }
      await vi.advanceTimersByTimeAsync(44_999);
      expect(cortada).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(cortada).toBe(true);
      expect(await resultado).toBe("falhou");
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Provedor do falso com a busca trocada (por `busca`, que recebe o que o falso acharia). */
function comBusca(
  mp: MercadoPagoFalso,
  busca: (
    acesso: string,
    referencia: string,
  ) => Promise<{ pagamentos: PagamentoRecebidoDoFalso[]; invalidos: number }>,
): ProvedorPagamento {
  return {
    ...mp,
    buscarPorReferencia: (acesso, referencia) => busca(acesso, referencia),
  };
}

type PagamentoRecebidoDoFalso = Awaited<
  ReturnType<ProvedorPagamento["buscarPorReferencia"]>
>["pagamentos"][number];

describe("C7. os mutantes vivos da revisão 1 e a conta antiga depois da troca", () => {
  // M2: depois de uma consulta que deu certo, o aviso fica consultado (não volta a ser consultado sem fim).
  it("M2: aviso consultado com sucesso fica com consultado_em preenchido", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia, { situacao: "pending" });
    await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    const avisos = await donoQuery<{ consultado_em: Date | null }>(
      a,
      "SELECT consultado_em FROM public.cobrancas_avisos WHERE cobranca_id = $1 AND mp_pagamento = $2",
      [r.cobrancaId, pago],
      m.empresa,
    );
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.consultado_em).not.toBeNull();
  });

  // M3: o que a consulta por id achou é resolvido mesmo quando a busca falhou depois.
  it("M3: pagamento achado pela consulta por id é confirmado mesmo quando a busca cai", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia);
    await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago);
    const provedor = comBusca(mp, async () => {
      throw new ErroMercadoPago("sem_rede");
    });
    const conferencia = pecasDePagamento(a, provedor, logCapturado()).conferencia;

    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");

    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.map((p) => [p.mp_pagamento, p.destino])).toEqual([[pago, "confirmou"]]);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  // M4 (C2 também): item ilegível da busca conta como falha e deixa aviso no log, sem o valor.
  it("M4: busca com item ilegível: a conferência falha (repete) e registra item_invalido com a quantidade", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r } = await cenario(mp, fone(1));
    const log = logCapturado();
    const provedor = comBusca(mp, async () => ({ pagamentos: [], invalidos: 2 }));
    const conferencia = pecasDePagamento(a, provedor, log).conferencia;

    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");

    const avisos = log.linhas.filter((l) => l.campos.codigo === "item_invalido");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.nivel).toBe("warn");
    expect(avisos[0]?.campos).toEqual({
      empresaId: m.empresa,
      cobrancaId: r.cobrancaId,
      codigo: "item_invalido",
      quantos: 2,
    });
    expect(await estadoDaCobranca(m.empresa, r.cobrancaId)).toMatchObject({ falhas: 1 });
  });

  // M4 com um item só (o caso comum): a conferência também falha, e não encerra com o que a busca trouxe.
  it("M4 (um item): busca com um item ilegível e nenhum legível: a conferência falha e registra quantos: 1", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r } = await cenario(mp, fone(1));
    const log = logCapturado();
    const provedor = comBusca(mp, async () => ({ pagamentos: [], invalidos: 1 }));
    const conferencia = pecasDePagamento(a, provedor, log).conferencia;

    expect(await conferencia.conferir(m.empresa, r.cobrancaId)).toBe("falhou");

    const avisos = log.linhas.filter((l) => l.campos.codigo === "item_invalido");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.campos).toMatchObject({ quantos: 1 });
    expect(await estadoDaCobranca(m.empresa, r.cobrancaId)).toMatchObject({ falhas: 1 });
  });

  // M38: o pagamento em aberto é consultado pelo id, mesmo que a busca não o mostre.
  it("M38: pagamento em aberto (in_process) é consultado pelo id: confirma sem depender da busca", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia);
    mp.controle.mudar(pago, { situacao: "approved" });
    mp.controle.esconderDaBusca(pago);
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        inserirPagamento(tx, m.empresa, r.cobrancaId, {
          mpPagamento: pago,
          situacao: "in_process",
          destino: "nenhum",
        }),
      { atorId: ATOR_PAGAMENTO },
    );
    await prepararConferencia(a, m.empresa, r.cobrancaId);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(1);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  // M6: conta encerrando com o problema "sem acesso" não conta como conferível: a conferência para.
  it("M6: conta encerrando marcada sem acesso: a conferência para e não chama o MP", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const { conexaoId: outra } = await ligarComChave(a, mp, m.empresa, "1110000006");
    expect(outra).not.toBe(m.conexao);
    const antiga = await pecas.conexoes.chave(m.empresa, m.conexao);
    if (antiga === null) {
      throw new Error("a conta antiga tinha chave");
    }
    expect(await pecas.conexoes.marcarSemAcesso(m.empresa, m.conexao, antiga.versao)).toBe(true);
    await prepararConferencia(a, m.empresa, r.cobrancaId);
    for (const nome of Object.keys(mp.controle.chamadas) as (keyof typeof mp.controle.chamadas)[]) {
      mp.controle.chamadas[nome] = 0;
    }

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("parada");
    expect(mp.controle.chamadas.consultarPagamento).toBe(0);
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(0);
  });

  // C5 (sonda S4): o aviso chega com a conta desligada; a conferência, parada, solta a cobrança; ao
  // religar a mesma conta, a conferência volta e confirma. Antes, o aviso se perdia.
  it("C5: aviso com a conta desligada; religar a mesma conta e a conferência confirma o pagamento", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas, credencial } = await cenario(mp, fone(9));
    const pago = mp.controle.pagar(r.referencia);
    expect(await pecas.conferencias.receberAviso(m.empresa, r.cobrancaId, pago)).toBe(true);
    // Conta desligada (o estado que a chave apagada deixa): como dono, pois a apagada não tem o caminho do app.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.mp_conexoes SET estado = 'desligada' WHERE id = $1", [m.conexao]),
    );
    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("parada");

    await ligarComChave(a, mp, m.empresa, credencial.mpUsuario);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");
    expect((await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).map((p) => p.destino)).toEqual([
      "confirmou",
    ]);
  });

  // A7: reserva aberta; o dono troca de conta; o cliente paga na conta antiga; a conferência usa a
  // chave da ANTIGA (a nova está revogada para provar) e confirma.
  it("A7: troca de conta com reserva aberta: o pagamento na conta antiga é conferido com a chave dela e confirma", async () => {
    const mp = mpFalsoDeProducao();
    const { m, r, pecas } = await cenario(mp, fone(1));
    const pago = mp.controle.pagar(r.referencia);
    const nova = await ligarComChave(a, mp, m.empresa, "1110000007");
    mp.controle.revogar(nova.credencial.acesso);
    await prepararConferencia(a, m.empresa, r.cobrancaId);

    expect(await pecas.conferencia.conferir(m.empresa, r.cobrancaId)).toBe("feita");

    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual([
      expect.objectContaining({ mp_pagamento: pago, destino: "confirmou" }),
    ]);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });
});
