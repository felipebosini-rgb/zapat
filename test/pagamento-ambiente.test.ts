import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import { ErroMercadoPago } from "../src/pagamento/provedor.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { agendamentosDe, fone, tokenNovo } from "./ajudantes/link-marcacao.ts";
import { comConexao, prepararConferencia } from "./ajudantes/mercado-pago-banco.ts";
import {
  donoQuery,
  mundoPagamento,
  pagamentosDaCobranca,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";

/** A condição que a página de confirmar mostrava para o serviço pago de `mundoPagamento` (8000 centavos, cobra ao reservar, preços escondidos). */
const VISTO_PAGO = { condicao: "8000-online", mostrarPrecos: false };

/**
 * C1 (A1, bloqueia): a conta do Mercado Pago de um ambiente nunca cobra num sistema configurado para o
 * outro. A conta de teste aceita cartão de teste; com o painel em produção, ela não pode marcar, abrir
 * checkout, conferir nem devolver. Banco de verdade e o MP falso (sem rede).
 */

const URL = "https://painel.teste.exemplo";
const log = () => logCapturado();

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

/** Nenhuma chamada ao MP (nem de criar, consultar, buscar, renovar ou devolver). */
function semNenhumaChamada(mp: ReturnType<typeof criarMercadoPagoFalso>): boolean {
  return Object.values(mp.controle.chamadas).every((n) => n === 0);
}

describe("C1. a conta de um ambiente não cobra com a configuração do outro", () => {
  it("(a) conta de TESTE ligada, configuração de PRODUÇÃO: serviço pago recusado, 0 cobranças, 0 agendamentos, 0 chamadas ao MP", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "teste" });
    const base = await mundoPagamento(a, { conexao: false });
    await ligarComChave(a, mp, base.empresa);
    const online = pagamentoOnlineDeTeste(a, mp, log(), undefined, URL, "producao");

    const r = await online.marcarPeloLink(
      base.empresa,
      {
        servicoId: base.servicoPago,
        profissionalId: base.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(1),
      },
      tokenNovo(),
      VISTO_PAGO,
    );

    expect(r).toEqual({ ok: false });
    expect(await agendamentosDe(a, base.empresa)).toHaveLength(0);
    expect(
      await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM public.cobrancas",
        [],
        base.empresa,
      ),
    ).toEqual([{ n: 0 }]);
    expect(semNenhumaChamada(mp)).toBe(true);
  });

  it("(a') conta de PRODUÇÃO ligada, configuração de TESTE: serviço pago recusado (o outro sentido)", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    await ligarComChave(a, mp, base.empresa);
    const online = pagamentoOnlineDeTeste(a, mp, log(), undefined, URL, "teste");

    const r = await online.marcarPeloLink(
      base.empresa,
      {
        servicoId: base.servicoPago,
        profissionalId: base.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(2),
      },
      tokenNovo(),
      VISTO_PAGO,
    );

    expect(r).toEqual({ ok: false });
    expect(await agendamentosDe(a, base.empresa)).toHaveLength(0);
    expect(semNenhumaChamada(mp)).toBe(true);
  });

  it("(b) cobrança aberta na conta de TESTE, configuração trocada para PRODUÇÃO: a conferência não confirma e não chama o MP", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "teste" });
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa);
    const m = comConexao(base, conexaoId);
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(3), "10:00"), telefone: fone(3) });
    // O cliente paga na conta de teste: o MP falso já tem o pagamento aprovado.
    await mp.criarCheckout(credencial.acesso, {
      referencia: r.referencia,
      valorCentavos: 8000,
      servicoNome: "Corte",
      criadoEm: new Date(),
      reservaAte: new Date(Date.now() + 15 * 60_000),
      chaveIdempotencia: r.cobrancaId,
      avisoUrl: `${URL}/avisos/mercado-pago/${r.referencia}`,
      voltaUrl: `${URL}/pagamento/${r.referencia}`,
    });
    mp.controle.pagar(r.referencia);
    await prepararConferencia(a, m.empresa, r.cobrancaId);
    // Zera os contadores do que aconteceu até aqui (criar o checkout e pagar no falso).
    for (const nome of Object.keys(mp.controle.chamadas) as (keyof typeof mp.controle.chamadas)[]) {
      mp.controle.chamadas[nome] = 0;
    }

    const pecas = pecasDePagamento(a, mp, log(), { ambiente: "producao" });
    const resultado = await pecas.conferencia.conferir(m.empresa, r.cobrancaId);

    expect(resultado).toBe("falhou");
    expect(mp.controle.chamadas.consultarPagamento).toBe(0);
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(0);
    expect(mp.controle.chamadas.renovar).toBe(0);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(0);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("(c) o par certo segue: conta de PRODUÇÃO com configuração de PRODUÇÃO marca, abre o pagamento e a conferência confirma", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    const m = comConexao(base, conexaoId);
    const online = pagamentoOnlineDeTeste(a, mp, log(), undefined, URL, "producao");

    const marcada = await online.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(4),
      },
      tokenNovo(),
      VISTO_PAGO,
    );
    expect(marcada.ok && marcada.pagamento !== null).toBe(true);
    if (!marcada.ok || marcada.pagamento === null) {
      throw new Error("a marcação com o par certo tinha de dar certo");
    }
    const cobrancaId = marcada.pagamento.cobrancaId;
    const aberto = await online.abrirPagamento(m.empresa, cobrancaId);
    expect(aberto.ok).toBe(true);
    expect(mp.controle.chamadas.criarCheckout).toBe(1);

    const ck = mp.controle.checkouts[0];
    if (ck === undefined) {
      throw new Error("o falso devia ter recebido o checkout");
    }
    mp.controle.pagar(ck.pedido.referencia);
    await prepararConferencia(a, m.empresa, cobrancaId);
    const pecas = pecasDePagamento(a, mp, log(), { ambiente: "producao" });
    expect(await pecas.conferencia.conferir(m.empresa, cobrancaId)).toBe("feita");
    const pagos = await pagamentosDaCobranca(a, m.empresa, cobrancaId);
    expect(pagos.map((p) => p.destino)).toEqual(["confirmou"]);
  });

  it("(c') o par certo segue no teste: conta de TESTE com configuração de TESTE marca e abre o pagamento", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "teste" });
    const base = await mundoPagamento(a, { conexao: false });
    await ligarComChave(a, mp, base.empresa);
    const online = pagamentoOnlineDeTeste(a, mp, log(), undefined, URL, "teste");

    const marcada = await online.marcarPeloLink(
      base.empresa,
      {
        servicoId: base.servicoPago,
        profissionalId: base.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(5),
      },
      tokenNovo(),
      VISTO_PAGO,
    );
    expect(marcada.ok && marcada.pagamento !== null).toBe(true);
  });

  it("(d) a situação mostra só a conta do ambiente configurado: outra conta vira null", async () => {
    const mpTeste = criarMercadoPagoFalso({ ambiente: "teste" });
    const base = await mundoPagamento(a, { conexao: false });
    await ligarComChave(a, mpTeste, base.empresa);

    const emProducao = pagamentoOnlineDeTeste(a, mpTeste, log(), undefined, URL, "producao");
    expect(await emProducao.situacao(base.empresa)).toBeNull();

    const emTeste = pagamentoOnlineDeTeste(a, mpTeste, log(), undefined, URL, "teste");
    expect((await emTeste.situacao(base.empresa))?.ambiente).toBe("teste");
  });

  it("comAcesso com chave de outro ambiente: sem_acesso, sem chamar o MP, sem renovar e sem marcar a conta", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    const pecas = pecasDePagamento(a, mp, log(), { ambiente: "teste" });

    let chamou = false;
    const erro: unknown = await pecas.acesso
      .comAcesso(base.empresa, conexaoId, async () => {
        chamou = true;
        return 1;
      })
      .catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ErroMercadoPago);
    expect((erro as ErroMercadoPago).codigo).toBe("sem_acesso");
    expect(chamou).toBe(false);
    expect(semNenhumaChamada(mp)).toBe(true);
    const situacao = await pecas.conexoes.situacao(base.empresa);
    expect(situacao?.estado).toBe("ligada");
    expect(situacao?.problema).toBeNull();
  });
});
