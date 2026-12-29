import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MpConexoes } from "../src/db/mp-conexoes.ts";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { type AcessoMp, criarAcessoMp } from "../src/pagamento/acesso.ts";
import { criarMercadoPagoFalso, type MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { ErroMercadoPago, type ProvedorPagamento } from "../src/pagamento/provedor.ts";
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
  chaveVenceEm,
  cofreDeTeste,
  comConexao,
  novaConta,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import { mundoPagamento, statusDoAgendamento } from "./ajudantes/pagamento.ts";
import {
  CONFIG_FALSA,
  type LogCapturado,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  type Pecas,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
  textoDoLog,
} from "./ajudantes/pagamento-online.ts";

/** A condição que a página de confirmar mostrava para o serviço pago de `mundoPagamento` (8000 centavos, cobra ao reservar, preços escondidos). */
const VISTO_PAGO = { condicao: "8000-online", mostrarPrecos: false };

/**
 * O acesso à conta do Mercado Pago (fatia B1, PR B, etapa 3a): o 401 que renova uma vez, a renovação
 * que chega ao mesmo tempo, a renovação que o MP recusa ou que fica fora do ar, a conta sem acesso, e
 * a abertura do pagamento e da ligação pelo módulo `online`. Banco de verdade e o Mercado Pago falso.
 * No fim, uma varredura do log de tudo que estes testes geraram: nenhum segredo nem código passa.
 */

let a: Ambiente;
/** Um só log para o teste de varredura do fim do arquivo. */
const logGeral: LogCapturado = logCapturado();
/** Valores que nunca podem aparecer no log (a varredura confere cada um). */
const segredos: string[] = [CONFIG_FALSA.segredoAviso];

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Conta {
  readonly m: ReturnType<typeof comConexao>;
  readonly mp: MercadoPagoFalso;
  readonly pecas: Pecas;
  readonly acessoInicial: string;
  readonly renovacaoInicial: string;
}

/** Uma empresa com a conta do falso ligada e com chave (pelo cofre), e as peças de pagamento. */
async function contaLigada(mp: MercadoPagoFalso = mpFalsoDeProducao()): Promise<Conta> {
  const base = await mundoPagamento(a, { conexao: false });
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa);
  segredos.push(credencial.acesso, credencial.renovacao);
  return {
    m: comConexao(base, conexaoId),
    mp,
    pecas: pecasDePagamento(a, mp, logGeral),
    acessoInicial: credencial.acesso,
    renovacaoInicial: credencial.renovacao,
  };
}

/** Código do erro do MP, ou `undefined` se a promessa cumpriu (sem ler a mensagem). */
function codigoDe(resultado: PromiseSettledResult<unknown>): string | undefined {
  if (resultado.status === "fulfilled") {
    return undefined;
  }
  const erro = resultado.reason;
  return erro instanceof ErroMercadoPago ? erro.codigo : "erro_interno";
}

/** Chama `fn` com a chave da conexão (o caminho que o pagamento usa para tudo). */
const consultaQualquer = (mp: MercadoPagoFalso) => (acesso: string) =>
  mp.buscarPorReferencia(acesso, "A".repeat(22));

/** Versão atual da chave da conexão (a que a renovação incrementa). */
async function versaoDaChave(pecas: Pecas, m: Conta["m"]): Promise<number> {
  const chave = await pecas.conexoes.chave(m.empresa, m.conexao);
  return chave?.versao ?? -1;
}

/** Faz a renovação vencer agora (a reserva anterior passou), como o tempo faria. */
function expirarReservaRenovacao(empresa: EmpresaId, conexaoId: string): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `UPDATE public.mp_chaves SET renovando_ate = clock_timestamp() - interval '1 second'
          WHERE empresa_id = $1 AND conexao_id = $2`,
        [empresa, conexaoId],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

describe("PG50. renovação ao mesmo tempo", () => {
  it("PG50: tarefa de renovar × 401 ao mesmo tempo: uma só renovação, versão + 1 (três rodadas)", async () => {
    for (let rodada = 0; rodada < 3; rodada += 1) {
      const c = await contaLigada();
      await chaveVenceEm(a, c.m.empresa, c.m.conexao, 0);
      c.mp.controle.revogar(c.acessoInicial);

      const [tarefa, chamada] = await Promise.allSettled([
        c.pecas.acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao),
        c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)),
      ]);

      expect(c.mp.controle.chamadas.renovar).toBe(1);
      expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
      // A chamada do 401 ou acha a versão nova, ou espera a reserva: nunca vira sem acesso.
      expect(codigoDe(chamada) ?? "ok").not.toBe("sem_acesso");
      expect(["renovada", "nada"]).toContain(tarefa.status === "fulfilled" ? tarefa.value : "x");
    }
  });

  it("PG50 (401 × 401): duas chamadas que tomam a chave revogada juntas geram uma renovação", async () => {
    const c = await contaLigada();
    c.mp.controle.revogar(c.acessoInicial);

    const resultados = await Promise.allSettled([
      c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)),
      c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)),
    ]);

    expect(c.mp.controle.chamadas.renovar).toBe(1);
    expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
    for (const r of resultados) {
      expect(codigoDe(r) ?? "ok").not.toBe("sem_acesso");
    }
  });

  it("PG50b: 401, renova, e o MP responde 401 de novo: duas chamadas de fn, uma de renovar, conta sem acesso", async () => {
    const c = await contaLigada();
    const novoRevogado: ProvedorPagamento = {
      ...c.mp,
      async renovar(p, sinal) {
        const nova = await c.mp.renovar(p, sinal);
        c.mp.controle.revogar(nova.acesso);
        return nova;
      },
    };
    const acesso: AcessoMp = criarAcessoMp({
      conexoes: c.pecas.conexoes,
      provedor: novoRevogado,
      ambiente: "producao",
    });
    let chamadasDeFn = 0;

    c.mp.controle.revogar(c.acessoInicial);
    const resultado = await acesso
      .comAcesso(c.m.empresa, c.m.conexao, async (chave) => {
        chamadasDeFn += 1;
        return c.mp.buscarPorReferencia(chave, "A".repeat(22));
      })
      .then(
        () => "ok",
        (erro: unknown) => (erro instanceof ErroMercadoPago ? erro.codigo : "outro"),
      );

    expect(resultado).toBe("sem_acesso");
    expect(chamadasDeFn).toBe(2);
    expect(c.mp.controle.chamadas.renovar).toBe(1);
    expect((await c.pecas.conexoes.situacao(c.m.empresa))?.estado).toBe("sem_acesso");
  });

  it("PG50c: 401 e a renovação fora do ar: erro passageiro (sem_rede); a conta continua ligada", async () => {
    const c = await contaLigada();
    c.mp.controle.revogar(c.acessoInicial);
    const foraNaRenovacao: ProvedorPagamento = {
      ...c.mp,
      async renovar() {
        throw new ErroMercadoPago("sem_rede");
      },
    };
    const acesso = criarAcessoMp({
      conexoes: c.pecas.conexoes,
      provedor: foraNaRenovacao,
      ambiente: "producao",
    });

    const erro = await acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)).then(
      () => null,
      (e: unknown) => e,
    );

    expect(erro).toBeInstanceOf(ErroMercadoPago);
    expect((erro as ErroMercadoPago).codigo).toBe("sem_rede");
    expect((await c.pecas.conexoes.situacao(c.m.empresa))?.estado).toBe("ligada");
  });

  it("PG50d: renovação recusada pela tarefa, acesso ainda vale: conta ligada com problema; depois do revogar, sem acesso sem nova renovação", async () => {
    const c = await contaLigada();
    await chaveVenceEm(a, c.m.empresa, c.m.conexao, 0);
    c.mp.controle.revogarRenovacao(c.renovacaoInicial);

    expect(await c.pecas.acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao)).toBe("recusada");
    const depois = await c.pecas.conexoes.situacao(c.m.empresa);
    expect(depois).toMatchObject({ estado: "ligada", problema: "renovacao_recusada" });

    // O acesso ainda vale: a chamada funciona sem renovar.
    const chamadasDeRenovar = c.mp.controle.chamadas.renovar;
    await expect(
      c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)),
    ).resolves.toBeDefined();

    c.mp.controle.revogar(c.acessoInicial);
    const erro = await c.pecas.acesso
      .comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp))
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect((erro as ErroMercadoPago).codigo).toBe("sem_acesso");
    expect(c.mp.controle.chamadas.renovar).toBe(chamadasDeRenovar);
    expect((await c.pecas.conexoes.situacao(c.m.empresa))?.estado).toBe("sem_acesso");
  });
});

describe("B1. 401 com chave de validade curta renova uma vez", () => {
  /** Conta ligada com chave de `segundos` de validade (o falso dá 180 dias; a chave da conta é esta). */
  async function contaComValidade(segundos: number): Promise<Conta> {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const pecas = pecasDePagamento(a, mp, logGeral);
    const credencial = { ...mp.controle.credencial("1234567890"), expiraEmSegundos: segundos };
    const { conexaoId } = await pecas.conexoes.ligar(base.empresa, a.ator, credencial);
    segredos.push(credencial.acesso, credencial.renovacao);
    return {
      m: comConexao(base, conexaoId),
      mp,
      pecas,
      acessoInicial: credencial.acesso,
      renovacaoInicial: credencial.renovacao,
    };
  }

  it.each([
    ["6 h", 21_600],
    ["30 dias", 2_592_000],
  ])("401 com chave de %s: uma renovação e a chamada segue", async (_, validade) => {
    const c = await contaComValidade(validade);
    c.mp.controle.revogar(c.acessoInicial);
    let chamadasDeFn = 0;

    const resultado = await c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, (acesso) => {
      chamadasDeFn += 1;
      return consultaQualquer(c.mp)(acesso);
    });

    expect(resultado).toMatchObject({ invalidos: 0 });
    expect(chamadasDeFn).toBe(2);
    expect(c.mp.controle.chamadas.renovar).toBe(1);
    expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
  });
});

describe("PG53c (renovar). queda do processo na renovação", () => {
  it("PG53c (renovar): queda depois da reserva; a reserva vence e a renovação retoma", async () => {
    const c = await contaLigada();
    await chaveVenceEm(a, c.m.empresa, c.m.conexao, 0);
    const reservandoCai: MpConexoes = {
      ...c.pecas.conexoes,
      async reservarRenovacao(e, conexao, versao) {
        const r = await c.pecas.conexoes.reservarRenovacao(e, conexao, versao);
        if (r.tipo === "reservada") {
          throw new Error("queda");
        }
        return r;
      },
    };
    const caiu = criarAcessoMp({ conexoes: reservandoCai, provedor: c.mp, ambiente: "producao" });
    await expect(caiu.renovarPelaTarefa(c.m.empresa, c.m.conexao)).rejects.toThrow("queda");

    await expirarReservaRenovacao(c.m.empresa, c.m.conexao);
    expect(await c.pecas.acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao)).toBe("renovada");
    expect(c.mp.controle.chamadas.renovar).toBe(1);
    expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
  });

  it("PG53c (renovar): resposta do MP recebida e processo cai antes de gravar: a chave de uso ainda vale; a renovação seguinte é recusada", async () => {
    const c = await contaLigada();
    await chaveVenceEm(a, c.m.empresa, c.m.conexao, 0);
    const renovouCai: ProvedorPagamento = {
      ...c.mp,
      async renovar(p, sinal) {
        await c.mp.renovar(p, sinal);
        throw new Error("queda depois da resposta");
      },
    };
    // A queda depois do MP: a tarefa trata como falha passageira (a chave de uso antiga não foi tocada).
    const acesso = criarAcessoMp({
      conexoes: c.pecas.conexoes,
      provedor: renovouCai,
      ambiente: "producao",
    });
    expect(await acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao)).toBe("adiada");
    expect(await versaoDaChave(c.pecas, c.m)).toBe(1);
    await expect(
      c.pecas.acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp)),
    ).resolves.toBeDefined();

    // A renovação seguinte usa a chave de renovação antiga, que o MP já consumiu: é recusada.
    await expirarReservaRenovacao(c.m.empresa, c.m.conexao);
    expect(await c.pecas.acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao)).toBe("recusada");
    expect((await c.pecas.conexoes.situacao(c.m.empresa))?.estado).toBe("ligada");
  });
});

describe("PG52. o MP fora do ar ao abrir o pagamento, e a ligação pelo módulo online", () => {
  it("PG52: MP fora ao criar o checkout: abrirPagamento recusa, o agendamento vai a expirado e o horário fica livre", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    const m = comConexao(base, conexaoId);
    const online = pagamentoOnlineDeTeste(a, mp, logGeral);
    const dados = {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: sp(diaDeHoje(5), "10:00"),
      nome: "Maria da Silva",
    };
    const marcado = await online.marcarPeloLink(
      m.empresa,
      { ...dados, telefone: fone(1) },
      gerarCodigoLink(),
      VISTO_PAGO,
    );
    expect(marcado.ok).toBe(true);
    if (!marcado.ok || marcado.pagamento === null) {
      throw new Error("sem cobrança");
    }

    mp.controle.fora = true;
    expect(await online.abrirPagamento(m.empresa, marcado.pagamento.cobrancaId)).toEqual({
      ok: false,
    });
    expect(
      await statusDoAgendamento(a, m.empresa, await agendamentoDoToken(m, marcado.token)),
    ).toBe("expirado");

    mp.controle.fora = false;
    const outro = await online.marcarPeloLink(
      m.empresa,
      { ...dados, telefone: fone(2) },
      gerarCodigoLink(),
      VISTO_PAGO,
    );
    expect(outro.ok).toBe(true);
  });

  it("abrirPagamento sem chave da conta: recusa sem chamar o MP", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a);
    const online = pagamentoOnlineDeTeste(a, mp, logGeral);
    const marcado = await online.marcarPeloLink(
      base.empresa,
      {
        servicoId: base.servicoPago,
        profissionalId: base.profissional,
        inicio: sp(diaDeHoje(5), "11:00"),
        nome: "Sem Chave",
        telefone: fone(3),
      },
      gerarCodigoLink(),
      VISTO_PAGO,
    );
    expect(marcado.ok).toBe(true);
    if (!marcado.ok || marcado.pagamento === null) {
      throw new Error("sem cobrança");
    }
    expect(await online.abrirPagamento(base.empresa, marcado.pagamento.cobrancaId)).toEqual({
      ok: false,
    });
    expect(mp.controle.chamadas.criarCheckout).toBe(0);
  });
});

describe("A2 e A4. a conta parada não chama o MP", () => {
  it("A4: conta em sem_acesso: comAcesso recusa sem chamar fn", async () => {
    const c = await contaLigada();
    const chave = await c.pecas.conexoes.chave(c.m.empresa, c.m.conexao);
    if (chave === null) {
      throw new Error("sem chave");
    }
    await c.pecas.conexoes.marcarSemAcesso(c.m.empresa, c.m.conexao, chave.versao);
    const acesso: AcessoMp = criarAcessoMp({
      conexoes: c.pecas.conexoes,
      provedor: c.mp,
      ambiente: "producao",
    });
    let chamadasDeFn = 0;

    const resultado = await acesso
      .comAcesso(c.m.empresa, c.m.conexao, async () => {
        chamadasDeFn += 1;
        return "ok";
      })
      .then(
        () => "ok",
        (erro: unknown) => (erro instanceof ErroMercadoPago ? erro.codigo : "outro"),
      );

    expect(resultado).toBe("sem_acesso");
    expect(chamadasDeFn).toBe(0);
  });

  it("A2: renovou, e a chave relida já está parada: fn não se repete (uma chamada só)", async () => {
    const c = await contaLigada();
    let leituras = 0;
    const conexoes: MpConexoes = {
      ...c.pecas.conexoes,
      async chave(empresaId, conexaoId) {
        const chave = await c.pecas.conexoes.chave(empresaId, conexaoId);
        leituras += 1;
        // A primeira leitura é a da chave em uso; a segunda, depois da renovação, já vem parada.
        return leituras === 2 && chave !== null ? { ...chave, parada: true } : chave;
      },
    };
    const acesso: AcessoMp = criarAcessoMp({ conexoes, provedor: c.mp, ambiente: "producao" });
    let chamadasDeFn = 0;

    c.mp.controle.revogar(c.acessoInicial);
    const resultado = await acesso
      .comAcesso(c.m.empresa, c.m.conexao, async (chave) => {
        chamadasDeFn += 1;
        return c.mp.buscarPorReferencia(chave, "A".repeat(22));
      })
      .then(
        () => "ok",
        (erro: unknown) => (erro instanceof ErroMercadoPago ? erro.codigo : "outro"),
      );

    expect(resultado).toBe("sem_acesso");
    expect(chamadasDeFn).toBe(1);
  });
});

describe("O1 a O3. a ligação da conta pelo módulo online", () => {
  it("O2: ligar de ponta a ponta com o falso: ligada; a situação mostra a conta; as chaves no banco são cifradas", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "teste" });
    const empresa = (await mundoPagamento(a, { conexao: false })).empresa;
    const online = pagamentoOnlineDeTeste(a, mp, logGeral, undefined, undefined, "teste");
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();

    const { url } = await online.iniciarLigacao(empresa, { contaId: conta, sessaoHash: sessao });
    const endereco = new URL(url);
    const codigo = endereco.searchParams.get("code") ?? "";
    const estado = endereco.searchParams.get("state") ?? "";
    segredos.push(codigo, estado);

    expect(
      await online.autorizarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado,
        codigo,
      }),
    ).toBe("autorizada");
    expect(await online.situacao(empresa)).toBeNull();
    const espera = await online.pendencia(empresa, { contaId: conta, sessaoHash: sessao });
    expect(espera).not.toBeNull();
    expect(
      await online.confirmarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        pedido: espera?.pedido ?? "",
      }),
    ).toBe("ligada");
    expect(await online.situacao(empresa)).toMatchObject({
      mpUsuario: "1234567890",
      estado: "ligada",
    });

    const linhas = await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query<{ acesso: Buffer; renovacao: Buffer }>(
        "SELECT acesso, renovacao FROM public.mp_chaves WHERE empresa_id = $1",
        [empresa],
      ),
    );
    expect(linhas.rows).toHaveLength(1);
    const { acesso, renovacao } = linhas.rows[0] ?? {
      acesso: Buffer.alloc(0),
      renovacao: Buffer.alloc(0),
    };
    expect(acesso[0]).toBe(1);
    expect(renovacao[0]).toBe(1);
    expect(acesso.toString("latin1")).not.toContain("falso-acesso");
    expect(renovacao.toString("latin1")).not.toContain("falso-renovacao");
  });

  it("O2b: conta de outro ambiente (produção) numa configuração de teste: falhou e nada fica ligado", async () => {
    const mp = mpFalsoDeProducao();
    const empresa = (await mundoPagamento(a, { conexao: false })).empresa;
    const online = pagamentoOnlineDeTeste(a, mp, logGeral, undefined, undefined, "teste");
    const conta = await novaConta(a);
    const sessao = sessaoDeTeste();
    const { url } = await online.iniciarLigacao(empresa, { contaId: conta, sessaoHash: sessao });
    const u = new URL(url);
    const estado = u.searchParams.get("state") ?? "";
    const codigo = u.searchParams.get("code") ?? "";
    segredos.push(estado, codigo);

    expect(
      await online.autorizarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado,
        codigo,
      }),
    ).toBe("falhou");
    expect(await online.pendencia(empresa, { contaId: conta, sessaoHash: sessao })).toBeNull();
    expect(await online.situacao(empresa)).toBeNull();
  });

  it("O1: código repetido, vencido, de outra sessão, de outra conta e de outra empresa: expirada, sem troca", async () => {
    const mp = criarMercadoPagoFalso({ ambiente: "teste" });
    const empresa = (await mundoPagamento(a, { conexao: false })).empresa;
    const outraEmpresa = (await mundoPagamento(a, { conexao: false })).empresa;
    const online = pagamentoOnlineDeTeste(a, mp, logGeral, undefined, undefined, "teste");
    const conta = await novaConta(a);
    const outraConta = await novaConta(a);
    const sessao = sessaoDeTeste();

    const iniciar = async (
      e: EmpresaId,
      c = conta,
      s: Buffer = sessao,
    ): Promise<{ estado: string; codigo: string }> => {
      const { url } = await online.iniciarLigacao(e, { contaId: c, sessaoHash: s });
      const u = new URL(url);
      const par = {
        estado: u.searchParams.get("state") ?? "",
        codigo: u.searchParams.get("code") ?? "",
      };
      segredos.push(par.estado, par.codigo);
      return par;
    };
    const trocas = () => mp.controle.chamadas.trocarCodigo;

    // Repetido: a primeira ligação usa a tentativa; a segunda, com o mesmo código, não troca.
    const primeiro = await iniciar(empresa);
    expect(
      await online.autorizarLigacao(empresa, { contaId: conta, sessaoHash: sessao, ...primeiro }),
    ).toBe("autorizada");
    const espera = await online.pendencia(empresa, { contaId: conta, sessaoHash: sessao });
    expect(espera).not.toBeNull();
    expect(
      await online.confirmarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        pedido: espera?.pedido ?? "",
      }),
    ).toBe("ligada");
    const antesRepetido = trocas();
    expect(
      await online.autorizarLigacao(empresa, { contaId: conta, sessaoHash: sessao, ...primeiro }),
    ).toBe("expirada");
    expect(trocas()).toBe(antesRepetido);

    // Vencido: uma tentativa já passada do prazo (semeada como dono, como faz o teste de conexões).
    const estadoVencido = gerarCodigoLink();
    await autorizacaoVencida(empresa, conta, sessao, estadoVencido);
    const antesVencido = trocas();
    expect(
      await online.autorizarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessao,
        estado: estadoVencido,
        codigo: "codigo-qualquer",
      }),
    ).toBe("expirada");
    expect(trocas()).toBe(antesVencido);

    // Outra sessão (o navegador de outra pessoa com o mesmo link).
    const daOutraSessao = await iniciar(empresa);
    const antesSessao = trocas();
    expect(
      await online.autorizarLigacao(empresa, {
        contaId: conta,
        sessaoHash: sessaoDeTeste(),
        ...daOutraSessao,
      }),
    ).toBe("expirada");
    expect(trocas()).toBe(antesSessao);

    // Outra conta.
    const daOutraConta = await iniciar(empresa);
    const antesConta = trocas();
    expect(
      await online.autorizarLigacao(empresa, {
        contaId: outraConta,
        sessaoHash: sessao,
        ...daOutraConta,
      }),
    ).toBe("expirada");
    expect(trocas()).toBe(antesConta);

    // Outra empresa com o mesmo código: a tentativa é de outra empresa, não existe aqui.
    const daOutraEmpresa = await iniciar(empresa);
    const antesEmpresa = trocas();
    expect(
      await online.autorizarLigacao(outraEmpresa, {
        contaId: conta,
        sessaoHash: sessao,
        ...daOutraEmpresa,
      }),
    ).toBe("expirada");
    expect(trocas()).toBe(antesEmpresa);
  });

  it("O3: varredura do log de todos os cenários deste arquivo: nenhuma chave, código, estado, segredo nem referência", () => {
    const texto = textoDoLog(logGeral.linhas);
    expect(texto.length).toBeGreaterThan(0);
    for (const segredo of segredos) {
      expect(segredo.length).toBeGreaterThan(0);
      expect(texto).not.toContain(segredo);
    }
    expect(texto).not.toMatch(/falso-(acesso|renovacao|codigo)/);
  });
});

/** Uma tentativa de ligar já vencida, gravada como dono (o app não consegue criar uma assim). */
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

/** O agendamento de um token de gestão (para conferir o estado sem depender da ordem das linhas). */
async function agendamentoDoToken(m: Conta["m"], token: string): Promise<string> {
  const { rows } = await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
    c.query<{ id: string }>(
      `SELECT g.agendamento_id AS id FROM public.agendamentos_gestao g
        WHERE g.empresa_id = $1 AND g.token_hash = $2`,
      [m.empresa, sha256(token)],
    ),
  );
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("sem agendamento do token");
  }
  return id;
}

describe("S-g. gravar a renovação que lança (banco piscou)", () => {
  /** As conexões reais, com `gravarRenovacao` lançando as primeiras `falhas` vezes. */
  function gravacaoQueFalha(
    c: Conta,
    falhas: number,
  ): { conexoes: MpConexoes; chamadas: { n: number } } {
    const chamadas = { n: 0 };
    const conexoes: MpConexoes = {
      ...c.pecas.conexoes,
      async gravarRenovacao(empresaId, conexaoId, reserva, credencial) {
        chamadas.n += 1;
        if (chamadas.n <= falhas) {
          throw new ErroPagamentos("erro_interno");
        }
        return c.pecas.conexoes.gravarRenovacao(empresaId, conexaoId, reserva, credencial);
      },
    };
    return { conexoes, chamadas };
  }

  it("uma falha da gravação: tenta de novo na hora e a chamada passa com a chave nova", async () => {
    const c = await contaLigada();
    const { conexoes, chamadas } = gravacaoQueFalha(c, 1);
    const acesso = criarAcessoMp({ conexoes, provedor: c.mp, ambiente: "producao" });
    c.mp.controle.revogar(c.acessoInicial);

    const resultado = await acesso.comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp));

    expect(resultado).toBeDefined();
    expect(chamadas.n).toBe(2);
    expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
  });

  it("N12: a tarefa tenta de novo a gravação que lança uma vez: renovada, com a chave nova", async () => {
    const c = await contaLigada();
    await chaveVenceEm(a, c.m.empresa, c.m.conexao, 0);
    const { conexoes, chamadas } = gravacaoQueFalha(c, 1);
    const acesso = criarAcessoMp({ conexoes, provedor: c.mp, ambiente: "producao" });

    expect(await acesso.renovarPelaTarefa(c.m.empresa, c.m.conexao)).toBe("renovada");
    expect(chamadas.n).toBe(2);
    expect(await versaoDaChave(c.pecas, c.m)).toBe(2);
  });

  it("a gravação lança duas vezes: sobe o erro (não fica engolido)", async () => {
    const c = await contaLigada();
    const { conexoes, chamadas } = gravacaoQueFalha(c, 2);
    const acesso = criarAcessoMp({ conexoes, provedor: c.mp, ambiente: "producao" });
    c.mp.controle.revogar(c.acessoInicial);

    const erro: unknown = await acesso
      .comAcesso(c.m.empresa, c.m.conexao, consultaQualquer(c.mp))
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(erro).toBeInstanceOf(ErroPagamentos);
    expect(chamadas.n).toBe(2);
  });
});
