import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarDevolucao } from "../src/pagamento/devolucao.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { ProvedorPagamento } from "../src/pagamento/provedor.ts";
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
import { comConexao, devolucaoVencida } from "./ajudantes/mercado-pago-banco.ts";
import {
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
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
 * Devolver um pagamento ao Mercado Pago (fatia B1, PR B, etapa 3a): a resposta que se perde, a falta
 * de saldo até acabarem as repetições, a conta trocada no meio, a queda do processo em cada passo, e
 * o pagamento que o MP não acha. Banco de verdade e o Mercado Pago falso.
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

interface Cenario {
  readonly m: Mundo;
  readonly pecas: Pecas;
  readonly log: LogCapturado;
  readonly devolucaoId: string;
  readonly mpPagamento: string;
  readonly reserva: Reserva;
}

/**
 * Um pagamento aprovado no falso (com a conta da empresa) e a devolução pendente dele no banco.
 * `mpPagamento` vem do falso, para que a consulta e a devolução achem o mesmo pagamento.
 */
async function cenario(
  mp: MercadoPagoFalso,
  mpUsuario = "1234567890",
  opcoes: { mpPagamentoNoBanco?: string } = {},
): Promise<Cenario> {
  const log = logCapturado();
  const base = await mundoPagamento(a, { conexao: false });
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa, mpUsuario);
  const m = comConexao(base, conexaoId);
  const reserva = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone: fone(1),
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
  const pagoNoFalso = mp.controle.pagar(reserva.referencia);
  const mpPagamento = opcoes.mpPagamentoNoBanco ?? pagoNoFalso;
  const devolucaoId = await pagamentoParaDevolver(m.empresa, reserva.cobrancaId, mpPagamento);
  return {
    m,
    pecas: pecasDePagamento(a, mp, log),
    log,
    devolucaoId,
    mpPagamento,
    reserva,
  };
}

/** Grava como ator de pagamento o pagamento a devolver e a devolução pendente dele. */
function pagamentoParaDevolver(
  empresa: EmpresaId,
  cobrancaId: string,
  mpPagamento: string,
): Promise<string> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, empresa, cobrancaId, {
        mpPagamento,
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, 'valor_diferente', 8000) RETURNING id`,
        [empresa, pagamentoId],
      );
      return rows[0]?.id ?? "";
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

interface EstadoDevolucao {
  readonly estado: string;
  readonly tentativas: number;
  readonly erro: string | null;
  readonly mp_devolucao: string | null;
}

async function estadoDaDevolucao(
  empresa: EmpresaId,
  devolucaoId: string,
): Promise<EstadoDevolucao> {
  const { rows } = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query<EstadoDevolucao>(
      "SELECT estado, tentativas, erro, mp_devolucao FROM public.devolucoes WHERE id = $1",
      [devolucaoId],
    ),
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new Error("sem devolução");
  }
  return linha;
}

/** Um provedor que grava a chave de idempotência de cada devolução enviada. */
function gravandoChaves(mp: ProvedorPagamento, chaves: string[]): ProvedorPagamento {
  return {
    ...mp,
    devolver(acesso, p, sinal) {
      chaves.push(p.chaveIdempotencia);
      return mp.devolver(acesso, p, sinal);
    },
  };
}

describe("PG47 e PG48. resposta perdida e falta de saldo", () => {
  it("PG47: resposta perdida; repete com a mesma chave; a consulta antes dá feita; uma devolução no falso", async () => {
    const mp = mpFalsoDeProducao();
    const { m, devolucaoId, pecas } = await cenario(mp);
    const chaves: string[] = [];
    const devolucoes = criarDevolucao({
      devolucoes: pecas.devolucoes,
      acesso: pecas.acesso,
      provedor: gravandoChaves(mp, chaves),
      log: logCapturado(),
    });
    mp.controle.perderRespostas.devolver = 1;

    expect(await devolucoes.devolver(m.empresa, devolucaoId)).toBe("repetir");
    expect(mp.controle.devolucoes).toHaveLength(1);
    expect((await estadoDaDevolucao(m.empresa, devolucaoId)).erro).toBe("prazo");

    await devolucaoVencida(a, m.empresa, devolucaoId);
    const consultasAntes = mp.controle.chamadas.consultarPagamento;
    expect(await devolucoes.devolver(m.empresa, devolucaoId)).toBe("feita");

    expect(mp.controle.chamadas.consultarPagamento).toBeGreaterThan(consultasAntes);
    expect(mp.controle.devolucoes).toHaveLength(1);
    expect(chaves).toHaveLength(1);
    expect(await estadoDaDevolucao(m.empresa, devolucaoId)).toMatchObject({ estado: "feita" });
  });

  it("PG47 (consulta ainda dizendo approved): a segunda chamada leva a MESMA chave e o falso segue com uma devolução", async () => {
    const mp = mpFalsoDeProducao();
    const { m, devolucaoId, pecas } = await cenario(mp);
    const chaves: string[] = [];
    // O MP responde `approved` mesmo depois de devolver: só a chave de idempotência protege a conta.
    const provedorAtrasado: ProvedorPagamento = {
      ...gravandoChaves(mp, chaves),
      async consultarPagamento(acesso, id, sinal) {
        const p = await mp.consultarPagamento(acesso, id, sinal);
        return p === null ? null : { ...p, situacao: "approved", devolvidoCentavos: 0 };
      },
    };
    const devolucoes = criarDevolucao({
      devolucoes: pecas.devolucoes,
      acesso: pecas.acesso,
      provedor: provedorAtrasado,
      log: logCapturado(),
    });
    mp.controle.perderRespostas.devolver = 1;

    expect(await devolucoes.devolver(m.empresa, devolucaoId)).toBe("repetir");
    await devolucaoVencida(a, m.empresa, devolucaoId);
    expect(await devolucoes.devolver(m.empresa, devolucaoId)).toBe("feita");

    expect(chaves).toHaveLength(2);
    expect(chaves[0]).toBe(chaves[1]);
    expect(mp.controle.devolucoes).toHaveLength(1);
  });

  it("PG48: falta de saldo: 11 repetições, a 12ª vira falhou com o código recusado; nenhuma devolução no falso", async () => {
    const mp = mpFalsoDeProducao();
    const { m, devolucaoId, pecas } = await cenario(mp);
    mp.controle.semSaldo = true;

    const resultados: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      if (i > 0) {
        await devolucaoVencida(a, m.empresa, devolucaoId);
      }
      resultados.push(await pecas.devolucao.devolver(m.empresa, devolucaoId));
    }

    expect(resultados.slice(0, 11)).toEqual(Array(11).fill("repetir"));
    expect(resultados[11]).toBe("falhou");
    const estado = await estadoDaDevolucao(m.empresa, devolucaoId);
    expect(estado).toMatchObject({ estado: "falhou", erro: "recusado" });
    expect(mp.controle.devolucoes).toHaveLength(0);
  });
});

describe("PG51 e PG53c. conta trocada e queda do processo", () => {
  it("PG51: troca de conta com devolução pendente: a devolução usa a chave da conta antiga; religar a antiga revive a mesma linha", async () => {
    const mp = mpFalsoDeProducao();
    const { m, devolucaoId, pecas } = await cenario(mp);
    const contaAntiga = mp.controle.credencial("1234567890");
    const { conexaoId: antiga } = await pecas.conexoes.ligar(m.empresa, a.ator, contaAntiga);
    expect(antiga).toBe(m.conexao);

    // Troca: a antiga vira encerrando; a nova fica ligada.
    await pecas.conexoes.ligar(m.empresa, a.ator, mp.controle.credencial("9876543210"));
    expect((await pecas.conexoes.situacao(m.empresa))?.mpUsuario).toBe("9876543210");

    expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("feita");
    expect(mp.controle.devolucoes).toHaveLength(1);

    const { conexaoId: revivida } = await pecas.conexoes.ligar(
      m.empresa,
      a.ator,
      mp.controle.credencial("1234567890"),
    );
    expect(revivida).toBe(m.conexao);
  });

  it("PG53c (devolver): queda depois da reserva, depois do envio e depois da resposta; a retomada faz uma devolução no falso", async () => {
    // Queda depois da reserva: a tentativa foi contada, nada foi enviado.
    {
      const mp = mpFalsoDeProducao();
      const { m, devolucaoId, pecas } = await cenario(mp);
      const reservando = {
        ...pecas.devolucoes,
        async reservar(e: EmpresaId, d: string) {
          const r = await pecas.devolucoes.reservar(e, d);
          if (r.tipo === "reservada") {
            throw new Error("queda");
          }
          return r;
        },
      };
      const caiu = criarDevolucao({
        devolucoes: reservando,
        acesso: pecas.acesso,
        provedor: mp,
        log: logCapturado(),
      });
      await expect(caiu.devolver(m.empresa, devolucaoId)).rejects.toThrow("queda");
      await devolucaoVencida(a, m.empresa, devolucaoId);
      expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("feita");
      expect(mp.controle.devolucoes).toHaveLength(1);
    }

    // Queda depois do envio: o MP devolveu, e o processo cai antes de gravar.
    {
      const mp = mpFalsoDeProducao();
      const { m, devolucaoId, pecas } = await cenario(mp);
      const enviadoQueCai: ProvedorPagamento = {
        ...mp,
        async devolver(acesso, p, sinal) {
          await mp.devolver(acesso, p, sinal);
          throw new Error("queda depois do envio");
        },
      };
      const caiu = criarDevolucao({
        devolucoes: pecas.devolucoes,
        acesso: pecas.acesso,
        provedor: enviadoQueCai,
        log: logCapturado(),
      });
      await expect(caiu.devolver(m.empresa, devolucaoId)).rejects.toThrow("queda");
      expect((await estadoDaDevolucao(m.empresa, devolucaoId)).estado).toBe("pendente");
      await devolucaoVencida(a, m.empresa, devolucaoId);
      expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("feita");
      expect(mp.controle.devolucoes).toHaveLength(1);
    }

    // Queda depois da resposta: o MP respondeu, o banco não registra a devolução.
    {
      const mp = mpFalsoDeProducao();
      const { m, devolucaoId, pecas } = await cenario(mp);
      const registroQueCai = {
        ...pecas.devolucoes,
        async registrarFeita() {
          throw new Error("queda");
        },
      };
      const caiu = criarDevolucao({
        devolucoes: registroQueCai,
        acesso: pecas.acesso,
        provedor: mp,
        log: logCapturado(),
      });
      await expect(caiu.devolver(m.empresa, devolucaoId)).rejects.toThrow("queda");
      expect(mp.controle.devolucoes).toHaveLength(1);
      await devolucaoVencida(a, m.empresa, devolucaoId);
      expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("feita");
      // A consulta antes mostra o pagamento já devolvido: nenhum pedido novo.
      expect(mp.controle.devolucoes).toHaveLength(1);
    }
  });

  it("pagamento que o MP não acha: a segunda tentativa falha com pagamento_nao_encontrado", async () => {
    const mp = mpFalsoDeProducao();
    const { m, devolucaoId, pecas } = await cenario(mp, "1234567890", {
      mpPagamentoNoBanco: "99999999",
    });
    // A primeira tentativa vai ao MP (sem consulta antes) e o MP recusa: o pagamento não é dele.
    expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("repetir");
    await devolucaoVencida(a, m.empresa, devolucaoId);
    expect(await pecas.devolucao.devolver(m.empresa, devolucaoId)).toBe("repetir");
    expect((await estadoDaDevolucao(m.empresa, devolucaoId)).erro).toBe("pagamento_nao_encontrado");
    expect(mp.controle.devolucoes).toHaveLength(0);
  });
});

/** O falso (com o id numérico) e a consulta antes trocada por `ajuste`; o resto é o falso de verdade. */
function consultaAjustada(
  mp: MercadoPagoFalso,
  ajuste: { situacao?: "approved" | "refunded" | "charged_back"; devolvidoCentavos?: number },
): ProvedorPagamento {
  const base = mp;
  return {
    ...base,
    async consultarPagamento(acesso, id, sinal) {
      const pagamento = await base.consultarPagamento(acesso, id, sinal);
      return pagamento === null ? null : { ...pagamento, ...ajuste };
    },
  };
}

describe("M7. conta encerrando marcada sem acesso não devolve", () => {
  it("a devolução para (parada) e nenhum pedido vai ao MP, mesmo com a devolução pendente", async () => {
    const mp = mpFalsoDeProducao();
    const cen = await cenario(mp);
    await ligarComChave(a, mp, cen.m.empresa, "1110000021");
    const chave = await cen.pecas.conexoes.chave(cen.m.empresa, cen.m.conexao);
    if (chave === null) {
      throw new Error("a conta antiga tinha chave");
    }
    expect(
      await cen.pecas.conexoes.marcarSemAcesso(cen.m.empresa, cen.m.conexao, chave.versao),
    ).toBe(true);
    const chamadasAntes = mp.controle.chamadas.devolver;

    expect(await cen.pecas.devolucao.devolver(cen.m.empresa, cen.devolucaoId)).toBe("parada");

    expect(mp.controle.chamadas.devolver).toBe(chamadasAntes);
    expect(await estadoDaDevolucao(cen.m.empresa, cen.devolucaoId)).toMatchObject({
      estado: "pendente",
    });
  });
});

describe("C6 (S-b). pagamento contestado não recebe pedido de devolução", () => {
  it("consulta prévia diz charged_back: registra a falha 'contestado' e NÃO manda o pedido de devolução", async () => {
    const mp = mpFalsoDeProducao();
    const cen = await cenario(mp);
    mp.controle.perderRespostas.devolver = 1;
    expect(await cen.pecas.devolucao.devolver(cen.m.empresa, cen.devolucaoId)).toBe("repetir");
    await devolucaoVencida(a, cen.m.empresa, cen.devolucaoId);
    const noMp = mp.controle.devolucoes.length;
    const chamadasDeDevolver = mp.controle.chamadas.devolver;
    const devolucoes = criarDevolucao({
      devolucoes: cen.pecas.devolucoes,
      acesso: cen.pecas.acesso,
      provedor: consultaAjustada(mp, { situacao: "charged_back", devolvidoCentavos: 0 }),
      log: cen.log,
    });

    expect(await devolucoes.devolver(cen.m.empresa, cen.devolucaoId)).toBe("repetir");

    expect(mp.controle.chamadas.devolver).toBe(chamadasDeDevolver);
    expect(mp.controle.devolucoes).toHaveLength(noMp);
    expect(await estadoDaDevolucao(cen.m.empresa, cen.devolucaoId)).toMatchObject({
      estado: "pendente",
      erro: "contestado",
    });
  });
});

describe("PG47b a PG47d. a consulta antes no limite, reembolsada e em andamento", () => {
  /** A primeira tentativa com a resposta perdida (o MP recebe o pedido); a segunda terá consulta antes. */
  async function comPedidoJaRecebido(mp: MercadoPagoFalso) {
    const cen = await cenario(mp);
    mp.controle.perderRespostas.devolver = 1;
    expect(await cen.pecas.devolucao.devolver(cen.m.empresa, cen.devolucaoId)).toBe("repetir");
    await devolucaoVencida(a, cen.m.empresa, cen.devolucaoId);
    return cen;
  }

  it("PG47b: consulta diz aprovada com devolvido igual ao valor (no limite): feita, sem pedido novo", async () => {
    const mp = mpFalsoDeProducao();
    const cen = await comPedidoJaRecebido(mp);
    const noMp = mp.controle.devolucoes.length;
    const chamadasNoMp = mp.controle.chamadas.devolver;
    const devolucoes = criarDevolucao({
      devolucoes: cen.pecas.devolucoes,
      acesso: cen.pecas.acesso,
      provedor: consultaAjustada(mp, {
        situacao: "approved",
        devolvidoCentavos: cen.reserva.valorCentavos,
      }),
      log: cen.log,
    });

    expect(await devolucoes.devolver(cen.m.empresa, cen.devolucaoId)).toBe("feita");
    expect(mp.controle.devolucoes).toHaveLength(noMp);
    // Nem pede a devolução: a consulta antes já diz que está feita.
    expect(mp.controle.chamadas.devolver).toBe(chamadasNoMp);
  });

  it("PG47c: consulta diz reembolsada (refunded) sem valor devolvido somado: feita, sem pedido novo", async () => {
    const mp = mpFalsoDeProducao();
    const cen = await comPedidoJaRecebido(mp);
    const noMp = mp.controle.devolucoes.length;
    const chamadasNoMp = mp.controle.chamadas.devolver;
    const devolucoes = criarDevolucao({
      devolucoes: cen.pecas.devolucoes,
      acesso: cen.pecas.acesso,
      provedor: consultaAjustada(mp, { situacao: "refunded", devolvidoCentavos: 0 }),
      log: cen.log,
    });

    expect(await devolucoes.devolver(cen.m.empresa, cen.devolucaoId)).toBe("feita");
    expect(mp.controle.devolucoes).toHaveLength(noMp);
    // Nem pede a devolução: a consulta antes já diz que está feita.
    expect(mp.controle.chamadas.devolver).toBe(chamadasNoMp);
  });

  it("PG47d: o MP responde em andamento ao pedido: não é feita (repetir, com o erro em_andamento)", async () => {
    const mp = mpFalsoDeProducao();
    const cen = await cenario(mp);
    const base = mp;
    const emAndamento: ProvedorPagamento = {
      ...base,
      async devolver() {
        return { id: "1234", situacao: "em_andamento" as const };
      },
    };
    const devolucoes = criarDevolucao({
      devolucoes: cen.pecas.devolucoes,
      acesso: cen.pecas.acesso,
      provedor: emAndamento,
      log: cen.log,
    });

    // Falha que repete (falhar só vira "falhou" na 12ª tentativa): aqui a primeira já conta como repetir.
    expect(await devolucoes.devolver(cen.m.empresa, cen.devolucaoId)).toBe("repetir");
    expect(await estadoDaDevolucao(cen.m.empresa, cen.devolucaoId)).toMatchObject({
      erro: "em_andamento",
    });
  });
});
