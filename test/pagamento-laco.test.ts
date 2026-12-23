import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conferencia } from "../src/pagamento/conferencia.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { criarLacoPagamentos, type LacoPagamentos } from "../src/pagamento/laco.ts";
import type { ProvedorPagamento } from "../src/pagamento/provedor.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  chaveVenceEm,
  comConexao,
  expirarReservaConferencia,
  prepararConferencia,
  vencerApagar,
} from "./ajudantes/mercado-pago-banco.ts";
import {
  donoQuery,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
  statusDoAgendamento,
  vencida,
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
 * O laço dos pagamentos (fatia B1, PR B, etapa 3a): os limites de tarefas em curso (no processo e por
 * empresa), a empresa lenta que não trava as outras, a tarefa que lança erro e fica de quarentena, o
 * parar que cancela a rede, e as três tarefas de banco e de conta (liberar, renovar e apagar chave).
 * Banco de verdade e o Mercado Pago falso (com o atraso `demora`).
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
afterEach(() => {
  vi.useRealTimers();
});

interface EmpresaComReserva {
  readonly m: Mundo;
  readonly r: Reserva;
  readonly acesso: string;
}

/** Uma empresa com conta ligada (com chave) e uma reserva aguardando, vencida para conferir. */
async function empresaComReserva(
  mp: MercadoPagoFalso,
  telefone: string,
  mpUsuario = "1234567890",
): Promise<EmpresaComReserva> {
  const base = await mundoPagamento(a, { conexao: false });
  const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa, mpUsuario);
  const m = comConexao(base, conexaoId);
  const r = await semearReserva(a, m, {
    inicio: sp(diaDeHoje(5), "10:00"),
    telefone,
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
  mp.controle.pagar(r.referencia);
  await prepararConferencia(a, m.empresa, r.cobrancaId);
  return { m, r, acesso: credencial.acesso };
}

/** Espera até `condicao` ser verdadeira (com prazo, para o teste não ficar pendurado). */
async function esperarAte(condicao: () => boolean, prazoMs = 5_000): Promise<void> {
  const fim = Date.now() + prazoMs;
  while (!condicao()) {
    if (Date.now() > fim) {
      throw new Error("prazo de espera estourou");
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Mede quantas conferências rodam ao mesmo tempo, no processo e por empresa. */
function medindo(
  real: Conferencia,
  onde: { maximo: number; maximoPorEmpresa: number; ativos: number },
): Conferencia {
  const porEmpresa = new Map<string, number>();
  return {
    async conferir(empresa, cobranca, sinal) {
      onde.ativos += 1;
      onde.maximo = Math.max(onde.maximo, onde.ativos);
      const n = (porEmpresa.get(empresa) ?? 0) + 1;
      porEmpresa.set(empresa, n);
      onde.maximoPorEmpresa = Math.max(onde.maximoPorEmpresa, n);
      try {
        return await real.conferir(empresa, cobranca, sinal);
      } finally {
        onde.ativos -= 1;
        porEmpresa.set(empresa, (porEmpresa.get(empresa) ?? 1) - 1);
      }
    },
  };
}

/** O laço das peças, com outra conferência (a que mede ou atrasa) e o mesmo resto. */
function lacoCom(
  pecas: Pecas,
  conferencia: Conferencia,
  log: LogCapturado,
  simultaneas = 4,
  intervaloMs = 50,
): LacoPagamentos {
  return criarLacoPagamentos({
    fila: pecas.fila,
    pagamentos: pecas.pagamentos,
    conferencia,
    devolucao: pecas.devolucao,
    acesso: pecas.acesso,
    conexoes: pecas.conexoes,
    log,
    simultaneas,
    intervaloMs,
  });
}

describe("L1 e L2. limites e a empresa lenta", () => {
  it("L1: cinco empresas com tarefa lenta: no máximo quatro em curso, e uma por empresa", async () => {
    const mp = mpFalsoDeProducao();
    mp.controle.demora = 300;
    const empresas: EmpresaComReserva[] = [];
    for (let i = 0; i < 5; i += 1) {
      empresas.push(await empresaComReserva(mp, fone(i + 1), `11100000${i}`));
    }
    // A primeira empresa tem uma segunda tarefa vencida: as duas não podem rodar juntas.
    const primeira = empresas[0];
    if (primeira === undefined) {
      throw new Error("sem empresa");
    }
    const segunda = await semearReserva(a, primeira.m, {
      inicio: sp(diaDeHoje(5), "11:00"),
      telefone: fone(9),
      checkout: true,
    });
    await mp.criarCheckout(
      primeira.acesso,
      {
        referencia: segunda.referencia,
        valorCentavos: segunda.valorCentavos,
        servicoNome: "Corte",
        criadoEm: new Date(),
        reservaAte: new Date(Date.now() + 15 * 60_000),
        chaveIdempotencia: segunda.cobrancaId,
        avisoUrl: "https://painel.teste.exemplo/avisos",
        voltaUrl: "https://painel.teste.exemplo/pagamento",
      },
      new AbortController().signal,
    );
    await prepararConferencia(a, primeira.m.empresa, segunda.cobrancaId);
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const medida = { maximo: 0, maximoPorEmpresa: 0, ativos: 0 };
    const laco = lacoCom(pecas, medindo(pecas.conferencia, medida), log);

    // Seis tarefas em cinco empresas: a primeira varredura inicia quatro (uma por empresa).
    expect(await laco.rodadaRede()).toBe(4);
    expect(medida.maximo).toBe(4);
    expect(medida.maximoPorEmpresa).toBe(1);
    // A segunda da primeira empresa e a quinta empresa, na varredura seguinte.
    expect(await laco.rodadaRede()).toBe(2);
    expect(medida.maximoPorEmpresa).toBe(1);
    await laco.parar();
  });

  it("L2: empresa A trava, B tem tarefa vencida e o laço está iniciado: B termina antes de A", async () => {
    const mp = mpFalsoDeProducao();
    const empresaA = await empresaComReserva(mp, fone(1), "1110000002");
    const empresaB = await empresaComReserva(mp, fone(2), "1110000003");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    let liberarA: () => void = () => undefined;
    const travada = new Promise<void>((r) => {
      liberarA = r;
    });
    let fimB = false;
    let fimA = false;
    const conferencia: Conferencia = {
      async conferir(empresa, cobranca, sinal) {
        if (empresa === empresaA.m.empresa) {
          await travada;
          const resultado = await pecas.conferencia.conferir(empresa, cobranca, sinal);
          fimA = true;
          return resultado;
        }
        const resultado = await pecas.conferencia.conferir(empresa, cobranca, sinal);
        fimB = true;
        return resultado;
      },
    };
    const laco = lacoCom(pecas, conferencia, log);

    laco.iniciar();
    await esperarAte(() => fimB);
    expect(fimA).toBe(false);
    expect(await statusDoAgendamento(a, empresaB.m.empresa, empresaB.r.agendamentoId)).toBe(
      "confirmado",
    );

    liberarA();
    await esperarAte(() => fimA);
    await laco.parar();
  });
});

describe("L3 e L4. tarefa que lança erro, e o parar", () => {
  it("L3: a tarefa que lança fica de quarentena por 60 s; as outras empresas rodam", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mp = mpFalsoDeProducao();
    const ruim = await empresaComReserva(mp, fone(1), "1110000004");
    const boa = await empresaComReserva(mp, fone(2), "1110000005");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    let tentativasDaRuim = 0;
    const conferencia: Conferencia = {
      async conferir(empresa, cobranca, sinal) {
        if (empresa === ruim.m.empresa) {
          tentativasDaRuim += 1;
          throw new Error("falha interna de teste");
        }
        return pecas.conferencia.conferir(empresa, cobranca, sinal);
      },
    };
    const laco = lacoCom(pecas, conferencia, log);

    expect(await laco.rodadaRede()).toBe(2);
    expect(tentativasDaRuim).toBe(1);
    expect(await statusDoAgendamento(a, boa.m.empresa, boa.r.agendamentoId)).toBe("confirmado");
    expect(log.linhas.filter((l) => l.nivel === "error")).toEqual([
      expect.objectContaining({
        msg: "tarefa de pagamento falhou",
        campos: expect.objectContaining({ tarefa: "conferir", codigo: "erro_interno" }),
      }),
    ]);

    // Ainda na quarentena: a varredura seguinte não tenta a empresa de novo.
    expect(await laco.rodadaRede()).toBe(0);
    expect(tentativasDaRuim).toBe(1);

    // Um instante antes dos 60 s, ainda em quarentena; passados 60 s, a tarefa volta às varreduras.
    vi.advanceTimersByTime(59_999);
    expect(await laco.rodadaRede()).toBe(0);
    expect(tentativasDaRuim).toBe(1);
    vi.advanceTimersByTime(1);
    expect(await laco.rodadaRede()).toBe(1);
    expect(tentativasDaRuim).toBe(2);
    await laco.parar();
  });

  it("L4: parar com rede em curso (demora de 30 s): resolve em menos de 2 s e nada começa depois", async () => {
    const mp = mpFalsoDeProducao();
    await empresaComReserva(mp, fone(1), "1110000006");
    await empresaComReserva(mp, fone(2), "1110000007");
    mp.controle.demora = 30_000;
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const laco = lacoCom(pecas, pecas.conferencia, log);

    const emCurso = laco.rodadaRede();
    await esperarAte(() => mp.controle.chamadas.buscarPorReferencia > 0);
    const inicio = Date.now();
    await laco.parar();
    expect(Date.now() - inicio).toBeLessThan(2_000);
    await emCurso;

    const chamadasAntes = mp.controle.chamadas.buscarPorReferencia;
    expect(await laco.rodadaRede()).toBe(0);
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(chamadasAntes);
    // Parar de novo não faz nada e não lança.
    await expect(laco.parar()).resolves.toBeUndefined();
  });
});

describe("L5. liberar, renovar e apagar chave na rodada certa", () => {
  it("L5: a reserva vencida é liberada pela rodada de liberar; a chave vencida é renovada e a conta encerrada tem a chave apagada pela rede", async () => {
    const mp = mpFalsoDeProducao();
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const laco = lacoCom(pecas, pecas.conferencia, log);

    // Liberar: uma reserva já vencida, sem consulta (a rodada de liberar é só banco).
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "1110000008");
    const m = comConexao(base, conexaoId);
    const v = vencida();
    const reservaVencida = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "09:00"),
      telefone: fone(1),
      criadaEm: v.criadaEm,
      reservaAte: v.reservaAte,
    });
    expect(await laco.rodadaLiberar()).toBe(1);
    expect(await statusDoAgendamento(a, m.empresa, reservaVencida.agendamentoId)).toBe("expirado");
    expect(await laco.rodadaLiberar()).toBe(0);

    // Renovar: a chave já venceu para renovar (o laço só age nesse caso).
    const renovar = await empresaComReserva(mp, fone(2), "1110000009");
    await chaveVenceEm(a, renovar.m.empresa, renovar.m.conexao, 0);
    // Apagar: a conta antiga, trocada e sem nada aberto, com o prazo de guarda já vencido.
    const deApagar = await mundoPagamento(a, { conexao: false });
    const antiga = await ligarComChave(a, mp, deApagar.empresa, "1110000011");
    await ligarComChave(a, mp, deApagar.empresa, "1110000012");
    await vencerApagar(a, deApagar.empresa, antiga.conexaoId);

    expect(await laco.rodadaRede()).toBeGreaterThanOrEqual(2);

    expect(await pecas.conexoes.chave(renovar.m.empresa, renovar.m.conexao)).toMatchObject({
      versao: 2,
    });
    expect(await pecas.conexoes.chave(deApagar.empresa, antiga.conexaoId)).toBeNull();
    await laco.parar();
  });
});

/** Espera até `condicao` (assíncrona) ser verdadeira, com prazo. */
async function esperarAsync(condicao: () => Promise<boolean>, prazoMs = 5_000): Promise<void> {
  const fim = Date.now() + prazoMs;
  while (!(await condicao())) {
    if (Date.now() > fim) {
      throw new Error("prazo de espera estourou");
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Uma empresa com a conta antiga (guarda vencida, já trocada por outra): a antiga vai ser apagada. */
async function contaParaApagar(
  mp: MercadoPagoFalso,
  mpUsuarioAntiga: string,
  mpUsuarioNova: string,
): Promise<{ empresa: Mundo["empresa"]; conexaoId: string }> {
  const base = await mundoPagamento(a, { conexao: false });
  const antiga = await ligarComChave(a, mp, base.empresa, mpUsuarioAntiga);
  await ligarComChave(a, mp, base.empresa, mpUsuarioNova);
  await vencerApagar(a, base.empresa, antiga.conexaoId);
  return { empresa: base.empresa, conexaoId: antiga.conexaoId };
}

describe("L6 a L9. empresa ocupada, varredura pedida e parar a liberação", () => {
  it("L6: empresa com tarefa em curso não ganha outra nas varreduras seguintes (intervalo de 50 ms)", async () => {
    const mp = mpFalsoDeProducao();
    mp.controle.demora = 300;
    const empresa = await empresaComReserva(mp, fone(1), "1110000013");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const medida = { maximo: 0, maximoPorEmpresa: 0, ativos: 0 };
    const laco = lacoCom(pecas, medindo(pecas.conferencia, medida), log);

    try {
      laco.iniciar();
      await esperarAte(() => medida.ativos === 1);
      // A reserva da conferência vence com a tarefa ainda em curso: a fila a lista de novo, mas a
      // empresa está ocupada e a varredura não a toma (a checagem por empresa, além da reserva).
      await expirarReservaConferencia(a, empresa.m.empresa, empresa.r.cobrancaId);
      // Dentro da demora de 300 ms passam várias varreduras de 50 ms pela mesma empresa.
      await new Promise((r) => setTimeout(r, 200));
      expect(medida.maximoPorEmpresa).toBe(1);
      await esperarAsync(
        async () =>
          (await statusDoAgendamento(a, empresa.m.empresa, empresa.r.agendamentoId)) ===
          "confirmado",
      );
    } finally {
      await laco.parar();
    }
  });

  it("L7: tarefa que andou pede nova varredura: com uma vaga, a outra empresa sai sem esperar o intervalo", async () => {
    const mp = mpFalsoDeProducao();
    const primeira = await empresaComReserva(mp, fone(1), "1110000014");
    const segunda = await empresaComReserva(mp, fone(2), "1110000015");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    // Uma vaga e intervalo de 60 s: a segunda empresa só sai se a primeira pedir nova varredura.
    const laco = lacoCom(pecas, pecas.conferencia, log, 1, 60_000);

    try {
      laco.iniciar();
      await esperarAsync(
        async () =>
          (await statusDoAgendamento(a, primeira.m.empresa, primeira.r.agendamentoId)) ===
            "confirmado" &&
          (await statusDoAgendamento(a, segunda.m.empresa, segunda.r.agendamentoId)) ===
            "confirmado",
      );
    } finally {
      await laco.parar();
    }
  });

  it("L8: tarefa de apagar que andou pede nova varredura: com uma vaga, a segunda conta sai sem esperar o intervalo", async () => {
    const mp = mpFalsoDeProducao();
    const primeira = await contaParaApagar(mp, "1110000016", "1110000017");
    const segunda = await contaParaApagar(mp, "1110000018", "1110000019");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const laco = lacoCom(pecas, pecas.conferencia, log, 1, 60_000);

    try {
      laco.iniciar();
      await esperarAsync(
        async () =>
          (await pecas.conexoes.chave(primeira.empresa, primeira.conexaoId)) === null &&
          (await pecas.conexoes.chave(segunda.empresa, segunda.conexaoId)) === null,
      );
    } finally {
      await laco.parar();
    }
  });

  it("L9: depois de parar, a rodada de liberar não lê a fila nem libera a reserva vencida", async () => {
    const mp = mpFalsoDeProducao();
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    // A fila contada: a rodada de liberar, depois de parar, não pode nem ler a fila.
    let leiturasDaFila = 0;
    const filaContada = {
      ...pecas.fila,
      async aFazer(...args: Parameters<typeof pecas.fila.aFazer>) {
        leiturasDaFila += 1;
        return pecas.fila.aFazer(...args);
      },
    };
    const laco = criarLacoPagamentos({
      fila: filaContada,
      pagamentos: pecas.pagamentos,
      conferencia: pecas.conferencia,
      devolucao: pecas.devolucao,
      acesso: pecas.acesso,
      conexoes: pecas.conexoes,
      log,
      intervaloMs: 50,
    });
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa, "1110000020");
    const m = comConexao(base, conexaoId);
    const v = vencida();
    const reserva = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "09:00"),
      telefone: fone(1),
      criadaEm: v.criadaEm,
      reservaAte: v.reservaAte,
    });

    await laco.parar();
    const lidas = leiturasDaFila;
    expect(await laco.rodadaLiberar()).toBe(0);
    expect(leiturasDaFila).toBe(lidas);
    expect(await statusDoAgendamento(a, m.empresa, reserva.agendamentoId)).not.toBe("expirado");
  });
});

describe("Degenerados. o laço sem iniciar e iniciado duas vezes", () => {
  it("acordar() sem iniciar() não faz nada; iniciar() duas vezes vale como uma", async () => {
    const mp = mpFalsoDeProducao();
    await empresaComReserva(mp, fone(1), "1110000012");
    const log = logCapturado();
    const pecas = pecasDePagamento(a, mp, log);
    const laco = lacoCom(pecas, pecas.conferencia, log);

    laco.acordar();
    await new Promise((r) => setTimeout(r, 100));
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(0);

    laco.iniciar();
    laco.iniciar();
    await esperarAte(() => mp.controle.chamadas.buscarPorReferencia >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(mp.controle.chamadas.buscarPorReferencia).toBe(1);
    await laco.parar();
  });
});

describe("C3 (laço). chave de validade curta não gira", () => {
  it("chave de 6 h vencida para renovar, laço iniciado por 2 s: UMA renovação, não várias", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    await chaveVenceEm(a, base.empresa, conexaoId, 10);
    const validadeDe6h: ProvedorPagamento = {
      ...mp,
      async renovar(p, sinal) {
        return { ...(await mp.renovar(p, sinal)), expiraEmSegundos: 21_600 };
      },
    };
    const pecas = pecasDePagamento(a, validadeDe6h, logCapturado(), { intervaloMs: 50 });

    pecas.laco.iniciar();
    await new Promise((resolver) => setTimeout(resolver, 2_000));
    await pecas.laco.parar();

    expect(mp.controle.chamadas.renovar).toBe(1);
    const versoes = await donoQuery<{ versao: number }>(
      a,
      "SELECT versao FROM public.mp_chaves",
      [],
      base.empresa,
    );
    expect(versoes).toEqual([{ versao: 2 }]);
  });
});
