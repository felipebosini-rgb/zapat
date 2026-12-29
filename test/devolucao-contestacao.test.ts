import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerReservasNaTransacao } from "../src/db/cobrancas.ts";
import type { ReservaDevolucao } from "../src/db/devolucoes.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarDevolucao } from "../src/pagamento/devolucao.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { ProvedorPagamento } from "../src/pagamento/provedor.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  diaDeHoje,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { fone, linkDe, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import { urlGestao } from "./ajudantes/link-web.ts";
import { comConexao, devolucaoVencida } from "./ajudantes/mercado-pago-banco.ts";
import {
  aprovado,
  donoQuery,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  type Pecas,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * A contestação do pagamento, pelo caminho real (B2a, PR F, correção 2): o laço vê `charged_back`, o
 * aviso `approved` chega depois, a tentativa seguinte falha por rede, a conta perde o acesso. O MP é o
 * falso; o banco e o servidor HTTP são de verdade. Nada de `UPDATE` do `erro` nem da situação: o que
 * muda o pagamento é o laço ou o aviso.
 */

const TEXTO_CONTESTADO_LINK =
  "Este pagamento foi contestado no cartão. O Mercado Pago está tratando do valor.";
const TEXTO_CONTESTADO_DONO = "O cliente contestou este pagamento no cartão";
const URL_BASE = "https://painel.teste";

let a: Ambiente;
const ABERTOS: ServidorDeTeste[] = [];

beforeAll(async () => {
  a = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});
afterEach(async () => {
  for (const s of ABERTOS.splice(0)) {
    await s.fechar();
  }
});

interface Cenario {
  readonly m: Mundo;
  readonly r: Reserva;
  readonly mp: MercadoPagoFalso;
  readonly pecas: Pecas;
  readonly devolucaoId: string;
  readonly mpPagamento: string;
  readonly codigoLink: string;
}

/**
 * Uma reserva paga e cancelada pelo link: o aviso `approved` cria a devolução pendente (motivo
 * `reserva_cancelada`), como no caminho real. A gestão do link vale para o token criado com o link ligado.
 */
async function cenario(): Promise<Cenario> {
  const mp = mpFalsoDeProducao();
  const base = await mundoPagamento(a, { conexao: false });
  const codigoLink = await semearLink(a.dono, base.empresa);
  await permitirMarcar(a, base.empresa);
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa);
  const m = comConexao(base, conexaoId);
  const r = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone: fone(1),
    checkout: true,
  });
  await mp.criarCheckout(
    credencial.acesso,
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
  expect(await linkDe(a, undefined, true).cancelarPeloLink(m.empresa, r.token)).toBe("ok");
  const mpPagamento = mp.controle.pagar(r.referencia);
  await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
    m.empresa,
    r.cobrancaId,
    aprovado(r.referencia, mpPagamento, 8000),
  );
  const [linha] = await donoQuery<{ id: string }>(
    a,
    "SELECT id FROM public.devolucoes",
    [],
    m.empresa,
  );
  if (linha === undefined) {
    throw new Error("sem devolução");
  }
  return {
    m,
    r,
    mp,
    pecas: pecasDePagamento(a, mp, logCapturado()),
    devolucaoId: linha.id,
    mpPagamento,
    codigoLink,
  };
}

/** O Mercado Pago que já diz `charged_back` na consulta (o que o laço vê antes de pedir a devolução). */
function contestadoNoMp(mp: MercadoPagoFalso): ProvedorPagamento {
  return {
    ...mp,
    async consultarPagamento(acesso, id, sinal) {
      const pagamento = await mp.consultarPagamento(acesso, id, sinal);
      return pagamento === null ? null : { ...pagamento, situacao: "charged_back" };
    },
  };
}

/** Uma tentativa do laço: a devolução volta a valer agora e o laço (com o provedor dado) tenta. */
async function tentativa(c: Cenario, provedor?: ProvedorPagamento): Promise<string> {
  await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
  const laco =
    provedor === undefined
      ? c.pecas.devolucao
      : criarDevolucao({
          devolucoes: c.pecas.devolucoes,
          acesso: c.pecas.acesso,
          provedor,
          log: logCapturado(),
        });
  return laco.devolver(c.m.empresa, c.devolucaoId);
}

/** O aviso `approved` do MP (o mesmo pagamento), pelo caminho real. */
function avisoAprovado(c: Cenario, extra: Parameters<typeof aprovado>[3] = {}): Promise<unknown> {
  return criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
    c.m.empresa,
    c.r.cobrancaId,
    aprovado(c.r.referencia, c.mpPagamento, 8000, extra),
  );
}

async function situacaoDoPagamento(c: Cenario): Promise<string> {
  const rows = await donoQuery<{ situacao: string }>(
    a,
    "SELECT situacao FROM public.pagamentos WHERE cobranca_id = $1",
    [c.r.cobrancaId],
    c.m.empresa,
  );
  return rows[0]?.situacao ?? "";
}

async function estadoDaDevolucao(c: Cenario): Promise<{ estado: string; erro: string | null }> {
  const rows = await donoQuery<{ estado: string; erro: string | null }>(
    a,
    "SELECT estado, erro FROM public.devolucoes WHERE id = $1",
    [c.devolucaoId],
    c.m.empresa,
  );
  return rows[0] ?? { estado: "", erro: null };
}

async function devolucoesNoMp(c: Cenario): Promise<number> {
  return c.mp.controle.devolucoes.length;
}

/** O servidor com a tela de pagamento (com o Mercado Pago falso dado) e os limites soltos. */
async function montar(mp: MercadoPagoFalso): Promise<ServidorDeTeste> {
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento: pagamentoOnlineDeTeste(
      a,
      falsoComEscolha(mp).provedor,
      logCapturado(),
      undefined,
      URL_BASE,
    ),
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  ABERTOS.push(s);
  return s;
}

/** O dono da empresa, logado no servidor dado (o navegador tem a sessão). */
async function logado(s: ServidorDeTeste, empresa: EmpresaId): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email: "dono@a.test",
    papel: "dono",
    empresaId: empresa,
    nome: "dono@a.test",
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, "dono@a.test");
  return navegador;
}

/**
 * As quatro telas que mostram a devolução: Pagamento, agenda, gestão do link e a página do cliente.
 * Dizem contestado, e nenhuma tela oferece o botão de tentar de novo (a contestação não tem botão).
 */
async function quatroTelasDizemContestado(c: Cenario, s: ServidorDeTeste): Promise<void> {
  const dono = await logado(s, c.m.empresa);
  const pagamento = await obter(dono, "/painel/pagamento");
  expect(pagamento.body).toContain(TEXTO_CONTESTADO_DONO);
  expect(pagamento.body).not.toContain(`/painel/pagamento/devolucoes/${c.devolucaoId}/tentar`);
  expect(pagamento.body).not.toContain("devolva direto no Mercado Pago");

  const agenda = await obter(dono, `/painel/agenda/${c.r.agendamentoId}`);
  expect(agenda.body).toContain('<span class="ax-selo alerta">Pagamento contestado</span>');
  expect(agenda.body).not.toContain("Devolução falhou");
  expect(agenda.body).not.toContain("Devolução em andamento");

  const gestao = await obter(s, urlGestao(c.codigoLink, c.r.token));
  expect(gestao.body).toContain(TEXTO_CONTESTADO_LINK);
  expect(gestao.body).not.toContain("Não conseguimos devolver");
  expect(gestao.body).not.toContain("Em andamento");

  const cliente = await obter(s, `/pagamento/${c.r.referencia}`);
  expect(cliente.body).toContain(TEXTO_CONTESTADO_LINK);
  expect(cliente.body).not.toContain("Não conseguimos devolver");
}

describe("P1. o laço vê a contestação e a devolução chega a falhou", () => {
  it("P1: charged_back visto pelo laço: pagamento charged_back, falha 'contestado', nenhum pedido novo; a 12ª tentativa vira falhou; as telas dizem contestado; a secretária lê falhou", async () => {
    const c = await cenario();
    const contestando = contestadoNoMp(c.mp);
    // A primeira tentativa não consulta antes (é a primeira): a rede cai, e a conta tenta de novo.
    c.mp.controle.fora = true;
    const resultados = [await tentativa(c)];
    c.mp.controle.fora = false;
    const pedidosAntes = c.mp.controle.chamadas.devolver;
    for (let i = 1; i < 12; i += 1) {
      resultados.push(await tentativa(c, contestando));
    }

    expect(resultados.slice(0, 11)).toEqual(Array(11).fill("repetir"));
    expect(resultados[11]).toBe("falhou");
    expect(c.mp.controle.chamadas.devolver).toBe(pedidosAntes);
    expect(await devolucoesNoMp(c)).toBe(0);
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "falhou", erro: "contestado" });

    const lida = await a.comEmpresa(c.m.empresa, (tx) =>
      lerReservasNaTransacao(tx, c.m.empresa, { cobrancaId: c.r.cobrancaId }),
    );
    expect(lida[0]?.devolucao).toEqual({ motivo: "reserva_cancelada", estado: "falhou" });
    expect(lida[0]?.devolucaoContestada).toBe(true);

    await quatroTelasDizemContestado(c, await montar(c.mp));
  });

  it("P1b: depois, até falhou, o aviso 'approved' encerra a contestação: 'Não foi possível devolver', com botão; o clique devolve: feita, refunded e uma devolução no MP", async () => {
    const c = await cenario();
    const contestando = contestadoNoMp(c.mp);
    c.mp.controle.fora = true;
    await tentativa(c);
    c.mp.controle.fora = false;
    for (let i = 1; i < 12; i += 1) {
      await tentativa(c, contestando);
    }
    expect(await estadoDaDevolucao(c)).toMatchObject({ estado: "falhou" });

    await avisoAprovado(c);
    expect(await situacaoDoPagamento(c)).toBe("approved");

    const s = await montar(c.mp);
    const dono = await logado(s, c.m.empresa);
    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("<p>Não foi possível devolver.</p>");
    expect(tela.body).toContain(`action="/painel/pagamento/devolucoes/${c.devolucaoId}/tentar"`);
    expect(tela.body).not.toContain(TEXTO_CONTESTADO_DONO);

    const pedido = await postarLogado(
      dono,
      `/painel/pagamento/devolucoes/${c.devolucaoId}/tentar`,
      {},
    );
    expect(pedido.headers.location).toBe("/painel/pagamento?ok=devolucao");
    await c.pecas.laco.rodadaRede();

    expect(await estadoDaDevolucao(c)).toEqual({ estado: "feita", erro: null });
    expect(await situacaoDoPagamento(c)).toBe("refunded");
    expect(await devolucoesNoMp(c)).toBe(1);
  });

  it("P1c: devolução ainda pendente e o MP volta a approved: a tentativa seguinte devolve sozinha; uma devolução no MP", async () => {
    const c = await cenario();
    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "contestado" });

    // Só muda a resposta do MP à consulta (o falso volta a dizer approved); o banco segue charged_back.
    expect(await tentativa(c)).toBe("feita");
    expect(await devolucoesNoMp(c)).toBe(1);
    expect(await situacaoDoPagamento(c)).toBe("refunded");
  });
});

describe("P2. a contestação continua depois da tentativa que falha", () => {
  it("P2a: visto charged_back; na próxima a rede cai: continua contestado nas quatro telas", async () => {
    const c = await cenario();
    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");

    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;

    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "sem_rede" });
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    await quatroTelasDizemContestado(c, await montar(c.mp));
  });

  it("P2b: visto charged_back; a conta perde o acesso: continua contestado; Pagamento não diz 'devolva direto no Mercado Pago'", async () => {
    const c = await cenario();
    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");

    await comoDonoAtor(a.dono, c.m.empresa, a.ator, (cl) =>
      cl.query(
        "UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE empresa_id = $1 AND id = $2",
        [c.m.empresa, c.m.conexao],
      ),
    );
    const chamadasAntes = c.mp.controle.chamadas.devolver;
    expect(await tentativa(c)).toBe("parada");
    expect(c.mp.controle.chamadas.devolver).toBe(chamadasAntes);

    await quatroTelasDizemContestado(c, await montar(c.mp));
  });

  it("P2c: a última tentativa cai na rede: falhou, e as telas dizem contestado, sem botão", async () => {
    const c = await cenario();
    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;
    for (let i = 2; i <= 11; i += 1) {
      expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");
    }
    c.mp.controle.fora = true;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("falhou");
    c.mp.controle.fora = false;

    expect(await estadoDaDevolucao(c)).toEqual({ estado: "falhou", erro: "sem_rede" });
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    await quatroTelasDizemContestado(c, await montar(c.mp));
  });
});

describe("P3 a P6. a marca, o pagamento já devolvido, outro código e a corrida", () => {
  it("P3: 'contestado' com a marca perdida: 'perdida' e o pagamento não muda", async () => {
    const c = await cenario();
    await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
    const reservado = await c.pecas.devolucoes.reservar(c.m.empresa, c.devolucaoId);
    if (reservado.tipo !== "reservada") {
      throw new Error(`sem reserva: ${reservado.tipo}`);
    }
    const resultado = await c.pecas.devolucoes.registrarFalha(
      c.m.empresa,
      { ...reservado.reserva, marca: "2000-01-01 00:00:00+00" },
      "contestado",
    );

    expect(resultado).toBe("perdida");
    expect(await situacaoDoPagamento(c)).toBe("approved");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: null });
  });

  it("P4: 'contestado' com o pagamento já refunded: continua refunded", async () => {
    const c = await cenario();
    await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
    const reservado = await c.pecas.devolucoes.reservar(c.m.empresa, c.devolucaoId);
    if (reservado.tipo !== "reservada") {
      throw new Error(`sem reserva: ${reservado.tipo}`);
    }
    await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      c.m.empresa,
      c.r.cobrancaId,
      aprovado(c.r.referencia, c.mpPagamento, 8000, {
        situacao: "refunded",
        devolvidoCentavos: 8000,
      }),
    );
    expect(await situacaoDoPagamento(c)).toBe("refunded");

    const resultado = await c.pecas.devolucoes.registrarFalha(
      c.m.empresa,
      reservado.reserva,
      "contestado",
    );

    expect(resultado).toBe("repetir");
    expect(await situacaoDoPagamento(c)).toBe("refunded");
  });

  it("P5: outro código (sem_rede): a situação do pagamento não muda", async () => {
    const c = await cenario();
    c.mp.controle.fora = true;
    expect(await tentativa(c)).toBe("repetir");
    c.mp.controle.fora = false;

    expect(await situacaoDoPagamento(c)).toBe("approved");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "sem_rede" });
  });

  it("P6: 'contestado' e o aviso do mesmo pagamento ao mesmo tempo, 10 vezes: sem impasse (40P01) nem erro", async () => {
    const c = await cenario();
    for (let i = 0; i < 10; i += 1) {
      await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
      const reservado = await c.pecas.devolucoes.reservar(c.m.empresa, c.devolucaoId);
      if (reservado.tipo !== "reservada") {
        throw new Error(`rodada ${i}: ${reservado.tipo}`);
      }
      const [falha, aviso] = await Promise.allSettled([
        c.pecas.devolucoes.registrarFalha(c.m.empresa, reservado.reserva, "contestado"),
        avisoAprovado(c),
      ]);
      expect(falha.status, `rodada ${i}`).toBe("fulfilled");
      expect(aviso.status, `rodada ${i}`).toBe("fulfilled");
    }
    expect(await estadoDaDevolucao(c)).toMatchObject({ erro: "contestado" });
  });
});

/** O aviso do MP que já chega dizendo que o pagamento foi contestado (antes de qualquer tentativa). */
function avisoContestado(c: Cenario): Promise<unknown> {
  return avisoAprovado(c, { situacao: "charged_back" });
}

describe("S. a primeira tentativa com o pagamento já contestado", () => {
  it("SC: aviso charged_back antes da 1ª tentativa: uma consulta, nenhum pedido de devolução, pagamento charged_back", async () => {
    const c = await cenario();
    await avisoContestado(c);
    expect(await situacaoDoPagamento(c)).toBe("charged_back");

    const consultasAntes = c.mp.controle.chamadas.consultarPagamento;
    const pedidosAntes = c.mp.controle.chamadas.devolver;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");

    expect(c.mp.controle.chamadas.consultarPagamento - consultasAntes).toBe(1);
    expect(c.mp.controle.chamadas.devolver - pedidosAntes).toBe(0);
    expect(await devolucoesNoMp(c)).toBe(0);
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "contestado" });
  });

  it("SC2: conta sem acesso com devolução nunca tentada; o cliente contesta; o dono religa e o laço roda: contestado, nenhum pedido", async () => {
    const c = await cenario();
    await comoDonoAtor(a.dono, c.m.empresa, a.ator, (cl) =>
      cl.query(
        "UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE empresa_id = $1 AND id = $2",
        [c.m.empresa, c.m.conexao],
      ),
    );
    expect(await tentativa(c)).toBe("parada");

    // O MP registra a contestação e manda o aviso (chega com a conta parada: a conferência espera).
    c.mp.controle.mudar(c.mpPagamento, { situacao: "charged_back" });
    expect(
      await c.pecas.conferencias.receberAviso(c.m.empresa, c.r.cobrancaId, c.mpPagamento),
    ).toBe(true);
    await ligarComChave(a, c.mp, c.m.empresa);

    // A conferência vem antes: é ela que grava `charged_back` no pagamento. A ordem de tarefas da fila
    // não é fixa, então ela roda aqui direto; depois, uma volta do laço tenta a devolução, que nunca
    // foi tentada.
    expect(await c.pecas.conferencia.conferir(c.m.empresa, c.r.cobrancaId)).toBe("feita");
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
    await c.pecas.laco.rodadaRede();

    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "contestado" });
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    expect(await devolucoesNoMp(c)).toBe(0);
  });

  it("SC3: 1ª tentativa com o pagamento approved: nenhuma consulta prévia; devolve sozinha, uma vez", async () => {
    const c = await cenario();
    const consultasAntes = c.mp.controle.chamadas.consultarPagamento;
    expect(await tentativa(c)).toBe("feita");

    expect(c.mp.controle.chamadas.consultarPagamento - consultasAntes).toBe(0);
    expect(await devolucoesNoMp(c)).toBe(1);
    expect(await situacaoDoPagamento(c)).toBe("refunded");
  });

  it("SC4: aviso refunded (8000 devolvidos) antes da 1ª tentativa, e o MP também: 'feita', nenhum pedido, devolução feita sem erro", async () => {
    const c = await cenario();
    await avisoAprovado(c, { situacao: "refunded", devolvidoCentavos: 8000 });
    c.mp.controle.mudar(c.mpPagamento, { situacao: "refunded", devolvidoCentavos: 8000 });
    expect(await situacaoDoPagamento(c)).toBe("refunded");

    const pedidosAntes = c.mp.controle.chamadas.devolver;
    expect(await tentativa(c)).toBe("feita");

    expect(c.mp.controle.chamadas.devolver - pedidosAntes).toBe(0);
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "feita", erro: null });
  });

  it("SC5: aviso in_mediation antes da 1ª tentativa, e o MP já contestado na consulta: 'repetir', nenhum pedido, pagamento charged_back, devolução contestada", async () => {
    const c = await cenario();
    await avisoAprovado(c, { situacao: "in_mediation" });
    expect(await situacaoDoPagamento(c)).toBe("in_mediation");

    const pedidosAntes = c.mp.controle.chamadas.devolver;
    expect(await tentativa(c, contestadoNoMp(c.mp))).toBe("repetir");

    expect(c.mp.controle.chamadas.devolver - pedidosAntes).toBe(0);
    expect(await devolucoesNoMp(c)).toBe(0);
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
    expect(await estadoDaDevolucao(c)).toEqual({ estado: "pendente", erro: "contestado" });
  });
});

describe("T. a ordem das travas: o pagamento antes da devolução", () => {
  /**
   * A operação espera num pagamento travado por outra sessão. Enquanto ela espera, a devolução tem de
   * estar livre (o `NOWAIT` passa): se a operação já a tivesse travado, a ordem estaria invertida.
   */
  async function esperarNoPagamento(
    c: Cenario,
    operacao: (reserva: ReservaDevolucao) => Promise<unknown>,
  ): Promise<unknown> {
    await devolucaoVencida(a, c.m.empresa, c.devolucaoId);
    const reservado = await c.pecas.devolucoes.reservar(c.m.empresa, c.devolucaoId);
    if (reservado.tipo !== "reservada") {
      throw new Error(`sem reserva: ${reservado.tipo}`);
    }
    const linhas = await donoQuery<{ pagamento_id: string }>(
      a,
      "SELECT pagamento_id FROM public.devolucoes WHERE id = $1",
      [c.devolucaoId],
      c.m.empresa,
    );
    const pagamentoId = linhas[0]?.pagamento_id;
    if (pagamentoId === undefined) {
      throw new Error("sem pagamento da devolução");
    }

    const t1 = await abrirTransacaoApp(c.m.empresa, ATOR_PAGAMENTO);
    const t2 = await abrirTransacaoApp(c.m.empresa, ATOR_PAGAMENTO);
    try {
      await t1.query("SELECT 1 FROM public.pagamentos WHERE id = $1 FOR UPDATE", [pagamentoId]);
      const pid = await pidDe(t1);
      const resposta = operacao(reservado.reserva);
      resposta.catch(() => undefined);
      await esperarBloqueioPor(a.dono, pid);

      const livre = await t2.query(
        "SELECT 1 FROM public.devolucoes WHERE id = $1 FOR UPDATE NOWAIT",
        [c.devolucaoId],
      );
      expect(livre.rows).toHaveLength(1);
      await t2.query("ROLLBACK");
      await t1.query("ROLLBACK");
      return await resposta;
    } finally {
      await t2.query("ROLLBACK").catch(() => undefined);
      await t1.query("ROLLBACK").catch(() => undefined);
      await t2.end();
      await t1.end();
    }
  }

  it("T1: 'contestado' espera o pagamento, com a devolução livre; ao soltar, responde 'repetir'", async () => {
    const c = await cenario();
    const resultado = await esperarNoPagamento(c, (reserva) =>
      c.pecas.devolucoes.registrarFalha(c.m.empresa, reserva, "contestado"),
    );
    expect(resultado).toBe("repetir");
    expect(await situacaoDoPagamento(c)).toBe("charged_back");
  });

  it("T2: registrarFeita espera o pagamento, com a devolução livre; ao soltar, responde true", async () => {
    const c = await cenario();
    const resultado = await esperarNoPagamento(c, (reserva) =>
      c.pecas.devolucoes.registrarFeita(c.m.empresa, reserva, "20000001"),
    );
    expect(resultado).toBe(true);
    expect(await situacaoDoPagamento(c)).toBe("refunded");
  });
});
