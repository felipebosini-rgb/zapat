import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import { criarLacoPagamentos } from "../src/pagamento/laco.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import type { CodigoErroMp, ProvedorPagamento } from "../src/pagamento/provedor.ts";
import { gerarCodigoLink, gerarToken, sha256 } from "../src/seguranca/token.ts";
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
  novaConta,
  recuarEspera,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import {
  donoQuery,
  type Mundo,
  mundoPagamento,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  iniciarVolta,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
  textoDoLog,
} from "./ajudantes/pagamento-online.ts";

/**
 * A conta a confirmar, pela fachada `PagamentoOnline` (B2a, PR A, etapa 4): a volta que guarda a conta
 * à espera, a reserva com a conta antiga até a confirmação, a confirmação, o descarte, o aviso de cada
 * falha, e o laço que vence a espera depois do prazo. Banco de verdade e o Mercado Pago falso; sem rede.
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

type Escolha = ReturnType<typeof falsoComEscolha>;

/** Quem clica: a conta do link e a sessão do navegador. */
interface Pessoa {
  readonly conta: ContaId;
  readonly sessao: Buffer;
}

interface LinhaDaEspera {
  readonly desfecho: string | null;
  readonly acesso: Buffer | null;
  readonly renovacao: Buffer | null;
}

type Tabela = "agendamentos" | "cobrancas" | "mp_chaves" | "mp_conexoes";

function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
}

async function pessoaNova(): Promise<Pessoa> {
  return { conta: await novaConta(a), sessao: sessaoDeTeste() };
}

/** Inicia a ligação dessa pessoa com a conta `mpUsuario` e autoriza na fachada (a volta do MP). */
async function autorizarVolta(
  online: PagamentoOnline,
  escolha: Escolha,
  empresa: EmpresaId,
  p: Pessoa,
  mpUsuario: string,
): Promise<{
  readonly volta: { readonly estado: string; readonly codigo: string };
  readonly resultado: string;
}> {
  const volta = await iniciarVolta(online, escolha, empresa, {
    conta: p.conta,
    sessao: p.sessao,
    mpUsuario,
  });
  const resultado = await online.autorizarLigacao(empresa, {
    contaId: p.conta,
    sessaoHash: p.sessao,
    ...volta,
  });
  return { volta, resultado };
}

/** O `pedido` da espera desta pessoa: o id que a tela mostraria. */
async function pedidoDe(online: PagamentoOnline, empresa: EmpresaId, p: Pessoa): Promise<string> {
  const pendente = await online.pendencia(empresa, { contaId: p.conta, sessaoHash: p.sessao });
  return naoNulo(pendente).pedido;
}

async function linhaDaEspera(empresa: EmpresaId, pedido: string): Promise<LinhaDaEspera> {
  const rows = await donoQuery<LinhaDaEspera>(
    a,
    "SELECT desfecho, acesso, renovacao FROM public.mp_autorizacoes WHERE id = $1",
    [pedido],
    empresa,
  );
  return naoNulo(rows[0]);
}

/** Esperas da empresa que ainda guardam chaves (o que a tela de confirmação deixa de mostrar). */
async function esperasComChave(empresa: EmpresaId): Promise<number> {
  const rows = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM public.mp_autorizacoes WHERE acesso IS NOT NULL",
    [],
    empresa,
  );
  return naoNulo(rows[0]).n;
}

async function contarNaEmpresa(empresa: EmpresaId, tabela: Tabela): Promise<number> {
  const rows = await donoQuery<{ n: number }>(
    a,
    `SELECT count(*)::int AS n FROM public.${tabela} WHERE empresa_id = $1`,
    [empresa],
    empresa,
  );
  return naoNulo(rows[0]).n;
}

/** Tarefas `descartar_autorizacao` ainda na fila para esta espera. */
async function tarefasDeVencer(pedido: string): Promise<number> {
  const rows = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM plataforma.tarefas_pagamento WHERE tarefa = 'descartar_autorizacao' AND id = $1",
    [pedido],
  );
  return naoNulo(rows[0]).n;
}

/** Tentativa de ligar já vencida (semeada como dono, como faz o teste de conexões). */
async function autorizacaoVencida(
  empresa: EmpresaId,
  conta: ContaId,
  sessao: Buffer,
  estado: string,
): Promise<void> {
  const verificador = (await cofreDeTeste(a).daEmpresa(empresa)).cifrar(
    "mp_autorizacoes.verificador",
    gerarToken(),
  );
  await comoDonoAtor(a.dono, empresa, conta, (c) =>
    c.query(
      `INSERT INTO public.mp_autorizacoes
         (empresa_id, conta_id, estado_hash, sessao_hash, verificador, criado_em, expira_em)
       VALUES ($1, $2, $3, $4, $5, now() - interval '20 minutes', now() - interval '10 minutes')`,
      [empresa, conta, sha256(estado), sessao, verificador],
    ),
  );
}

/** Dados de uma reserva do serviço pago, pelo link, no horário dado. */
function reservaDoLink(m: Mundo, inicio: Date, telefone: string) {
  return {
    servicoId: m.servicoPago,
    profissionalId: m.profissional,
    inicio,
    nome: "Maria da Silva",
    telefone,
  };
}

async function cobrancaDaReserva(
  empresa: EmpresaId,
  cobrancaId: string,
): Promise<{ conexao_id: string }> {
  const rows = await donoQuery<{ conexao_id: string }>(
    a,
    "SELECT conexao_id FROM public.cobrancas WHERE id = $1",
    [cobrancaId],
    empresa,
  );
  return naoNulo(rows[0]);
}

describe("A. a volta guarda a conta à espera, sem ligar", () => {
  it("A1. volta com a 111 (nome e e-mail): autorizada, com o rótulo; sem conexão, sem chave, sem laço, sem aviso", async () => {
    const mp = mpFalsoDeProducao();
    mp.controle.definirConta("111", { nome: "Maria Souza", email: "maria@exemplo.com.br" });
    const escolha = falsoComEscolha(mp);
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, log);
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    const acordar = vi.spyOn(online.laco, "acordar");

    expect((await autorizarVolta(online, escolha, base.empresa, pessoa, "111")).resultado).toBe(
      "autorizada",
    );
    expect(
      await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
    ).toMatchObject({ mpUsuario: "111", rotulo: "Maria Souza (m***@exemplo.com.br)" });
    expect(await contarNaEmpresa(base.empresa, "mp_conexoes")).toBe(0);
    expect(await contarNaEmpresa(base.empresa, "mp_chaves")).toBe(0);
    expect(await online.situacao(base.empresa)).toBeNull();
    expect(mp.controle.chamadas.consultarConta).toBe(1);
    expect(acordar).not.toHaveBeenCalled();
    expect(log.linhas).toEqual([]);
  });

  it("A2. 111 ligada; volta com a 222 sem confirmar: a reserva segue na 111 e o checkout é da 111", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    const pessoa = await pessoaNova();
    expect((await autorizarVolta(online, escolha, m.empresa, pessoa, "222")).resultado).toBe(
      "autorizada",
    );

    const marcado = await online.marcarPeloLink(
      m.empresa,
      reservaDoLink(m, sp(diaDeHoje(5), "10:00"), fone(1)),
      gerarCodigoLink(),
    );
    expect(marcado.ok).toBe(true);
    if (!marcado.ok || marcado.pagamento === null) {
      throw new Error("sem cobrança");
    }
    const cobrancaId = marcado.pagamento.cobrancaId;
    expect(await online.abrirPagamento(m.empresa, cobrancaId)).toMatchObject({ ok: true });

    expect(await cobrancaDaReserva(m.empresa, cobrancaId)).toEqual({ conexao_id: conexaoId });
    expect(mp.controle.checkouts).toHaveLength(1);
    expect(mp.controle.checkouts[0]).toMatchObject({
      mpUsuario: "111",
      pedido: { valorCentavos: 8000 },
    });
    expect(await online.situacao(m.empresa)).toMatchObject({ conexaoId, mpUsuario: "111" });
  });

  it("A2b. depois de A2, confirmar a 222 e reservar outro horário: a cobrança nova é da 222, a antiga segue da 111", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, m.empresa, pessoa, "222");
    const primeira = await online.marcarPeloLink(
      m.empresa,
      reservaDoLink(m, sp(diaDeHoje(5), "10:00"), fone(1)),
      gerarCodigoLink(),
    );
    if (!primeira.ok || primeira.pagamento === null) {
      throw new Error("sem cobrança");
    }
    expect(await online.abrirPagamento(m.empresa, primeira.pagamento.cobrancaId)).toMatchObject({
      ok: true,
    });

    const pedido = await pedidoDe(online, m.empresa, pessoa);
    expect(
      await online.confirmarLigacao(m.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        pedido,
      }),
    ).toBe("ligada");
    const conexao222 = naoNulo(await online.situacao(m.empresa)).conexaoId;
    expect(conexao222).not.toBe(conexaoId);

    const segunda = await online.marcarPeloLink(
      m.empresa,
      reservaDoLink(m, sp(diaDeHoje(5), "10:30"), fone(2)),
      gerarCodigoLink(),
    );
    if (!segunda.ok || segunda.pagamento === null) {
      throw new Error("sem cobrança");
    }
    expect(await online.abrirPagamento(m.empresa, segunda.pagamento.cobrancaId)).toMatchObject({
      ok: true,
    });
    expect(await cobrancaDaReserva(m.empresa, segunda.pagamento.cobrancaId)).toEqual({
      conexao_id: conexao222,
    });
    expect(await cobrancaDaReserva(m.empresa, primeira.pagamento.cobrancaId)).toEqual({
      conexao_id: conexaoId,
    });
    expect(mp.controle.checkouts).toHaveLength(2);
    expect(mp.controle.checkouts[1]).toMatchObject({ mpUsuario: "222" });
  });

  it("A3. sem conta ligada, volta com a 222 sem confirmar: o serviço pago não é reservado", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    expect((await autorizarVolta(online, escolha, base.empresa, pessoa, "222")).resultado).toBe(
      "autorizada",
    );

    expect(
      await online.marcarPeloLink(
        base.empresa,
        reservaDoLink(base, sp(diaDeHoje(5), "10:00"), fone(3)),
        gerarCodigoLink(),
      ),
    ).toEqual({ ok: false });
    expect(await contarNaEmpresa(base.empresa, "agendamentos")).toBe(0);
    expect(await contarNaEmpresa(base.empresa, "cobrancas")).toBe(0);
    expect(mp.controle.checkouts).toHaveLength(0);
  });
});

describe("A7. o laço vence a espera depois do prazo, e só ela", () => {
  it("A7. a espera da 222: antes do prazo a rodada não toca nela; depois, vence (chaves nulas, desfecho vencida)", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, base.empresa, pessoa);

    expect(await online.laco.rodadaLiberar()).toBe(0);
    expect(await linhaDaEspera(base.empresa, pedido)).toMatchObject({ desfecho: null });
    expect((await linhaDaEspera(base.empresa, pedido)).acesso).not.toBeNull();

    await recuarEspera(a, base.empresa, pedido, 960);
    expect(await online.laco.rodadaLiberar()).toBe(0);
    expect(await linhaDaEspera(base.empresa, pedido)).toMatchObject({
      desfecho: "vencida",
      acesso: null,
      renovacao: null,
    });
    expect(await tarefasDeVencer(pedido)).toBe(0);
  });

  it("A7b. na mesma rodada, uma reserva vencida e uma espera vencida: devolve 1, as duas resolvidas", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    const reserva = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "09:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, m.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, m.empresa, pessoa);
    await recuarEspera(a, m.empresa, pedido, 960);

    expect(await online.laco.rodadaLiberar()).toBe(1);
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("expirado");
    expect(await linhaDaEspera(m.empresa, pedido)).toMatchObject({
      desfecho: "vencida",
      acesso: null,
    });
    expect(await online.laco.rodadaLiberar()).toBe(0);
  });

  it("A7c. vencer que lança: a reserva é liberada, 1 erro só com os ids e o código, e a tarefa não volta na rodada seguinte", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    const reserva = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "09:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, m.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, m.empresa, pessoa);
    await recuarEspera(a, m.empresa, pedido, 960);

    let chamadas = 0;
    const laco = criarLacoPagamentos({
      fila: pecas.fila,
      pagamentos: pecas.pagamentos,
      conferencia: pecas.conferencia,
      devolucao: pecas.devolucao,
      acesso: pecas.acesso,
      log,
      conexoes: {
        ...pecas.conexoes,
        vencerAutorizada: async () => {
          chamadas += 1;
          throw new Error("falha de teste");
        },
      },
    });

    expect(await laco.rodadaLiberar()).toBe(1);
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).toBe("expirado");
    expect(log.linhas).toEqual([
      {
        nivel: "error",
        campos: {
          tarefa: "descartar_autorizacao",
          id: pedido,
          empresaId: m.empresa,
          codigo: "erro_interno",
        },
        msg: "tarefa de pagamento falhou",
      },
    ]);
    expect(await laco.rodadaLiberar()).toBe(0);
    expect(chamadas).toBe(1);
    expect(log.linhas).toHaveLength(1);
  });

  it("A7d. laço sem vencerAutorizada: a tarefa não age, não loga e a espera segue com as chaves", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, base.empresa, pessoa);
    await recuarEspera(a, base.empresa, pedido, 960);

    const laco = criarLacoPagamentos({
      fila: pecas.fila,
      pagamentos: pecas.pagamentos,
      conferencia: pecas.conferencia,
      devolucao: pecas.devolucao,
      acesso: pecas.acesso,
      log,
      conexoes: { apagarChave: pecas.conexoes.apagarChave },
    });

    expect(await laco.rodadaLiberar()).toBe(0);
    expect(log.linhas).toEqual([]);
    expect((await linhaDaEspera(base.empresa, pedido)).acesso).not.toBeNull();
  });
  it("A7e. o laço vence a espera pelo pedido e pela empresa, e a liberação de reserva nunca recebe o id dela", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "09:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, m.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, m.empresa, pessoa);
    await recuarEspera(a, m.empresa, pedido, 960);

    const pecas = pecasDePagamento(a, mp, logCapturado());
    const vencer = vi.fn(pecas.conexoes.vencerAutorizada);
    const liberar = vi.fn(pecas.pagamentos.liberar);
    const laco = criarLacoPagamentos({
      fila: pecas.fila,
      pagamentos: { liberar },
      conferencia: pecas.conferencia,
      devolucao: pecas.devolucao,
      acesso: pecas.acesso,
      conexoes: { ...pecas.conexoes, vencerAutorizada: vencer },
      log: logCapturado(),
    });

    expect(await laco.rodadaLiberar()).toBe(1);
    expect(vencer).toHaveBeenCalledTimes(1);
    expect(vencer).toHaveBeenCalledWith(m.empresa, pedido);
    expect(liberar).toHaveBeenCalledTimes(1);
    expect(liberar.mock.calls.map((chamada) => chamada[1])).not.toContain(pedido);
  });
});

describe("A8. a volta repetida e a volta de quem não pode", () => {
  it("A8. volta repetida com a espera viva: autorizada e o mesmo pedido; depois de descartar, expirada; uma troca só", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    const { volta, resultado } = await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    expect(resultado).toBe("autorizada");
    const pedido = await pedidoDe(online, base.empresa, pessoa);

    const repetida = { contaId: pessoa.conta, sessaoHash: pessoa.sessao, ...volta };
    expect(await online.autorizarLigacao(base.empresa, repetida)).toBe("autorizada");
    expect(await pedidoDe(online, base.empresa, pessoa)).toBe(pedido);

    expect(
      await online.descartarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        pedido,
      }),
    ).toBe(true);
    expect(await online.autorizarLigacao(base.empresa, repetida)).toBe("expirada");
    expect(mp.controle.chamadas.trocarCodigo).toBe(1);
  });

  it("A8c. volta repetida depois de confirmar: expirada; a conta segue ligada e o código não é trocado de novo", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    const { volta } = await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, base.empresa, pessoa);
    expect(
      await online.confirmarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        pedido,
      }),
    ).toBe("ligada");

    expect(
      await online.autorizarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        ...volta,
      }),
    ).toBe("expirada");
    expect(await online.situacao(base.empresa)).toMatchObject({ mpUsuario: "222" });
    expect(mp.controle.chamadas.trocarCodigo).toBe(1);
  });

  it("A8b. state de outra sessão, de outra pessoa, de outra empresa ou de tentativa vencida: expirada, sem trocar o código", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const outraEmpresa = (await mundoPagamento(a, { conexao: false })).empresa;
    const pessoa = await pessoaNova();
    const outraPessoa = await pessoaNova();
    const volta = await iniciarVolta(online, escolha, base.empresa, {
      conta: pessoa.conta,
      sessao: pessoa.sessao,
      mpUsuario: "222",
    });

    expect(
      await online.autorizarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: sessaoDeTeste(),
        ...volta,
      }),
    ).toBe("expirada");
    expect(
      await online.autorizarLigacao(base.empresa, {
        contaId: outraPessoa.conta,
        sessaoHash: pessoa.sessao,
        ...volta,
      }),
    ).toBe("expirada");
    expect(
      await online.autorizarLigacao(outraEmpresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        ...volta,
      }),
    ).toBe("expirada");
    expect(mp.controle.chamadas.trocarCodigo).toBe(0);

    const estadoVencido = gerarCodigoLink();
    await autorizacaoVencida(base.empresa, pessoa.conta, pessoa.sessao, estadoVencido);
    expect(
      await online.autorizarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        estado: estadoVencido,
        codigo: "codigo-qualquer",
      }),
    ).toBe("expirada");
    expect(mp.controle.chamadas.trocarCodigo).toBe(0);
  });
});

describe("A13 e A14. a conta que o MP não informa, ou informa outra", () => {
  it.each<CodigoErroMp>([
    "sem_rede",
    "prazo",
    "sem_acesso",
    "recusado",
    "resposta_invalida",
    "limite",
  ])(
    "A13. consultarConta falha com um código do MP: autorizada, sem rótulo, 1 aviso só com o código",
    async (codigo) => {
      const mp = mpFalsoDeProducao();
      mp.controle.falhaDaConta = codigo;
      const escolha = falsoComEscolha(mp);
      const log = logCapturado();
      const online = pagamentoOnlineDeTeste(a, escolha.provedor, log);
      const base = await mundoPagamento(a, { conexao: false });
      const pessoa = await pessoaNova();

      const { volta, resultado } = await autorizarVolta(
        online,
        escolha,
        base.empresa,
        pessoa,
        "222",
      );
      expect(resultado).toBe("autorizada");
      expect(
        await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
      ).toMatchObject({ rotulo: null });
      expect(log.linhas).toEqual([
        {
          nivel: "warn",
          campos: { empresaId: base.empresa, codigo },
          msg: "nome da conta indisponível",
        },
      ]);
      expect(textoDoLog(log.linhas)).not.toContain(volta.codigo);
      expect(textoDoLog(log.linhas)).not.toContain(volta.estado);
    },
  );

  it("A13. consultarConta que lança Error comum: autorizada, sem rótulo, e o aviso sai como erro_interno", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const provedor: ProvedorPagamento = {
      ...escolha.provedor,
      async consultarConta() {
        throw new Error("falha de teste");
      },
    };
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, provedor, log);
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();

    expect((await autorizarVolta(online, escolha, base.empresa, pessoa, "222")).resultado).toBe(
      "autorizada",
    );
    expect(
      await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
    ).toMatchObject({ rotulo: null });
    expect(log.linhas).toEqual([
      {
        nivel: "warn",
        campos: { empresaId: base.empresa, codigo: "erro_interno" },
        msg: "nome da conta indisponível",
      },
    ]);
  });

  it("A13b. conta sem nome, apelido nem e-mail: autorizada, sem rótulo e sem aviso", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, log);
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();

    expect((await autorizarVolta(online, escolha, base.empresa, pessoa, "222")).resultado).toBe(
      "autorizada",
    );
    expect(
      await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
    ).toMatchObject({ rotulo: null });
    expect(log.linhas).toEqual([]);
  });

  it("A14. o MP informa outra conta: falhou, nada guardado com chave, a 111 segue ligada", async () => {
    const mp = mpFalsoDeProducao();
    mp.controle.outroIdDaConta = "999";
    const escolha = falsoComEscolha(mp);
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, log);
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const m = comConexao(base, conexaoId);
    const pessoa = await pessoaNova();
    const volta = await iniciarVolta(online, escolha, m.empresa, {
      conta: pessoa.conta,
      sessao: pessoa.sessao,
      mpUsuario: "222",
    });

    expect(
      await online.autorizarLigacao(m.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        ...volta,
      }),
    ).toBe("falhou");
    expect(await esperasComChave(m.empresa)).toBe(0);
    expect(await contarNaEmpresa(m.empresa, "mp_chaves")).toBe(1);
    expect(await online.situacao(m.empresa)).toMatchObject({ conexaoId, mpUsuario: "111" });
    expect(log.linhas).toEqual([
      {
        nivel: "warn",
        campos: { empresaId: m.empresa, codigo: "conta_diferente" },
        msg: "a conta informada não é a autorizada",
      },
    ]);
  });
});

describe("F. confirmar, descartar, a configuração e a troca que falha", () => {
  it("F1. a troca que falha (sem rede, código recusado, conta de outro ambiente): falhou, nada guardado, sem consultar a conta", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, log);
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    const tentativa = (mpUsuario: string) =>
      iniciarVolta(online, escolha, base.empresa, {
        conta: pessoa.conta,
        sessao: pessoa.sessao,
        mpUsuario,
      });
    const porPessoa = (volta: { estado: string; codigo: string }) => ({
      contaId: pessoa.conta,
      sessaoHash: pessoa.sessao,
      ...volta,
    });

    mp.controle.fora = true;
    expect(await online.autorizarLigacao(base.empresa, porPessoa(await tentativa("222")))).toBe(
      "falhou",
    );
    mp.controle.fora = false;

    const recusada = await tentativa("222");
    expect(
      await online.autorizarLigacao(base.empresa, {
        ...porPessoa(recusada),
        codigo: "codigo-inventado",
      }),
    ).toBe("falhou");

    const mpTeste = criarMercadoPagoFalso({ ambiente: "teste" });
    const escolhaTeste = falsoComEscolha(mpTeste);
    const onlineDeProducao = pagamentoOnlineDeTeste(a, escolhaTeste.provedor, log);
    const deTeste = await iniciarVolta(onlineDeProducao, escolhaTeste, base.empresa, {
      conta: pessoa.conta,
      sessao: pessoa.sessao,
      mpUsuario: "333",
    });
    expect(await onlineDeProducao.autorizarLigacao(base.empresa, porPessoa(deTeste))).toBe(
      "falhou",
    );

    expect(mp.controle.chamadas.consultarConta).toBe(0);
    expect(mpTeste.controle.chamadas.consultarConta).toBe(0);
    expect(await esperasComChave(base.empresa)).toBe(0);
    expect(log.linhas).toEqual([
      {
        nivel: "warn",
        campos: { empresaId: base.empresa, codigo: "sem_rede" },
        msg: "troca do código falhou",
      },
      {
        nivel: "warn",
        campos: { empresaId: base.empresa, codigo: "recusado" },
        msg: "troca do código falhou",
      },
      {
        nivel: "warn",
        campos: { empresaId: base.empresa, codigo: "ambiente_diferente" },
        msg: "conta de outro ambiente",
      },
    ]);
  });

  it("F2. confirmar: a certa liga; de novo, já confirmada; pedido malformado, expirada; acorda o laço uma vez", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, base.empresa, pessoa);
    const acordar = vi.spyOn(online.laco, "acordar");
    const confirmar = (p: string) =>
      online.confirmarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        pedido: p,
      });

    expect(await confirmar(pedido)).toBe("ligada");
    expect(await confirmar(pedido)).toBe("ja_confirmada");
    expect(await confirmar("abc")).toBe("expirada");
    expect(acordar).toHaveBeenCalledTimes(1);
  });

  it("F3. descartar: só a espera mostrada, na sessão certa; de outra sessão, não; depois, a pendência some", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    await autorizarVolta(online, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(online, base.empresa, pessoa);

    expect(
      await online.descartarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: sessaoDeTeste(),
        pedido,
      }),
    ).toBe(false);
    expect(
      await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
    ).not.toBeNull();

    expect(
      await online.descartarLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        pedido,
      }),
    ).toBe(true);
    expect(
      await online.pendencia(base.empresa, { contaId: pessoa.conta, sessaoHash: pessoa.sessao }),
    ).toBeNull();
  });

  it("F4. espera gravada em produção, vista por uma fachada da configuração de teste: pendência null, volta repetida e confirmação expiradas, nada ligado; a fachada de produção ainda confirma", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const deProducao = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const deTeste = pagamentoOnlineDeTeste(
      a,
      escolha.provedor,
      logCapturado(),
      undefined,
      undefined,
      "teste",
    );
    const base = await mundoPagamento(a, { conexao: false });
    const pessoa = await pessoaNova();
    const quem = { contaId: pessoa.conta, sessaoHash: pessoa.sessao };
    const { volta } = await autorizarVolta(deProducao, escolha, base.empresa, pessoa, "222");
    const pedido = await pedidoDe(deProducao, base.empresa, pessoa);
    const espera = await linhaDaEspera(base.empresa, pedido);
    const acordar = vi.spyOn(deTeste.laco, "acordar");

    expect(await deTeste.pendencia(base.empresa, quem)).toBeNull();
    expect(await deTeste.autorizarLigacao(base.empresa, { ...quem, ...volta })).toBe("expirada");
    expect(mp.controle.chamadas.trocarCodigo).toBe(1);
    expect(await deTeste.confirmarLigacao(base.empresa, { ...quem, pedido })).toBe("expirada");
    expect(await contarNaEmpresa(base.empresa, "mp_conexoes")).toBe(0);
    expect(await linhaDaEspera(base.empresa, pedido)).toEqual(espera);
    expect(espera.acesso).not.toBeNull();
    expect(acordar).not.toHaveBeenCalled();

    // A configuração voltou dentro do prazo: a mesma espera ainda serve.
    expect(await deProducao.autorizarLigacao(base.empresa, { ...quem, ...volta })).toBe(
      "autorizada",
    );
    expect(await deProducao.confirmarLigacao(base.empresa, { ...quem, pedido })).toBe("ligada");
    expect(await contarNaEmpresa(base.empresa, "mp_conexoes")).toBe(1);
  });

  it("F5. concluirLigacao com a 222, com a 111 ligada: liga direto, a 111 vai a encerrando, sem consultar a conta e sem espera", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    const online = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado());
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "111");
    const pessoa = await pessoaNova();
    const volta = await iniciarVolta(online, escolha, base.empresa, {
      conta: pessoa.conta,
      sessao: pessoa.sessao,
      mpUsuario: "222",
    });

    expect(
      await online.concluirLigacao(base.empresa, {
        contaId: pessoa.conta,
        sessaoHash: pessoa.sessao,
        ...volta,
      }),
    ).toBe("ligada");
    expect(await online.situacao(base.empresa)).toMatchObject({
      mpUsuario: "222",
      estado: "ligada",
    });
    const antiga = await donoQuery<{ estado: string }>(
      a,
      "SELECT estado FROM public.mp_conexoes WHERE id = $1",
      [conexaoId],
      base.empresa,
    );
    expect(naoNulo(antiga[0]).estado).toBe("encerrando");
    expect(mp.controle.chamadas.consultarConta).toBe(0);
    expect(await esperasComChave(base.empresa)).toBe(0);
  });
});
