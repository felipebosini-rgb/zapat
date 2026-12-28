import type { FilaPagamentos, TarefaAFazer } from "../db/fila-pagamentos.ts";
import type { MpConexoes } from "../db/mp-conexoes.ts";
import type { Pagamentos } from "../db/pagamentos.ts";
import type { AcessoMp, LogPagamento } from "./acesso.ts";
import type { Conferencia } from "./conferencia.ts";
import type { Devolucao } from "./devolucao.ts";

/**
 * O laço dos pagamentos (fatia B1, PR B, etapa 3a): duas voltas independentes. *Liberar* só mexe no
 * banco (reservas vencidas e contas autorizadas que ninguém confirmou). *Rede* confere, devolve, renova
 * e apaga chaves, e tem limites: no máximo `simultaneas` tarefas no processo e no máximo uma por
 * empresa, valendo também entre varreduras (uma tarefa lenta não impede as outras empresas de andar). Uma tarefa que lança erro fica 60 s fora das
 * varreduras, para não girar sem parar.
 *
 * Quem chama `iniciar()` é só `main.ts`. `parar()` cancela a rede em curso pelo sinal e espera tudo.
 */

export interface LacoPagamentos {
  /** Quantas reservas liberou nesta rodada. */
  rodadaLiberar(): Promise<number>;
  /** Uma varredura de rede: inicia o que couber e espera o que iniciou. Devolve quantas iniciou. */
  rodadaRede(): Promise<number>;
  /** Pede uma varredura de rede já. Sem `iniciar()`, não faz nada. */
  acordar(): void;
  /** Liga as duas voltas. Só `main.ts` chama. Chamar de novo não faz nada. */
  iniciar(): void;
  /** Não inicia mais nada, cancela a rede em curso e espera tudo terminar. Idempotente. */
  parar(): Promise<void>;
}

export interface OpcoesLaco {
  readonly fila: Pick<FilaPagamentos, "aFazer">;
  readonly pagamentos: Pick<Pagamentos, "liberar">;
  readonly conferencia: Pick<Conferencia, "conferir">;
  readonly devolucao: Pick<Devolucao, "devolver">;
  readonly acesso: Pick<AcessoMp, "renovarPelaTarefa">;
  /** `vencerAutorizada` só falta em teste que não monta a espera da conta: a tarefa então não age. */
  readonly conexoes: Pick<MpConexoes, "apagarChave"> &
    Partial<Pick<MpConexoes, "vencerAutorizada">>;
  readonly log: LogPagamento;
  readonly intervaloMs?: number;
  readonly simultaneas?: number;
}

/** Tamanho da leitura da fila a cada varredura (o máximo que a função do banco aceita). */
const LIMITE_DA_FILA = 500;
const TAREFAS_REDE = ["conferir", "devolver", "renovar", "apagar_chave"] as const;
const TAREFAS_LIBERAR = ["liberar", "descartar_autorizacao"] as const;
/** Tempo que uma tarefa que lançou erro fica fora das varreduras. */
const QUARENTENA_MS = 60_000;
/** Resultados que andaram: quem terminou um deles dispara uma varredura nova já. */
const ANDOU: ReadonlySet<string> = new Set(["feita", "de_novo", "renovada", "apagada"]);

type Relogio = ReturnType<typeof setTimeout>;

export function criarLacoPagamentos({
  fila,
  pagamentos,
  conferencia,
  devolucao,
  acesso,
  conexoes,
  log,
  intervaloMs = 5_000,
  simultaneas = 4,
}: OpcoesLaco): LacoPagamentos {
  let iniciado = false;
  let parado = false;
  const controle = new AbortController();

  // Uma leitura da fila (e o início das tarefas dela) de cada vez, em fila de espera. A rede e a
  // liberação têm filas separadas: uma liberação demorada não atrasa a rede, nem o contrário.
  let cadeiaRede: Promise<unknown> = Promise.resolve();
  let cadeiaLiberar: Promise<unknown> = Promise.resolve();
  function exclusivoRede<T>(fn: () => Promise<T>): Promise<T> {
    const r = cadeiaRede.then(fn);
    cadeiaRede = r.catch(() => undefined);
    return r;
  }
  function exclusivoLiberar<T>(fn: () => Promise<T>): Promise<T> {
    const r = cadeiaLiberar.then(fn);
    cadeiaLiberar = r.catch(() => undefined);
    return r;
  }

  // Tarefas de rede em curso, e as empresas que já têm uma em curso (no máximo uma por empresa).
  const ativas = new Set<Promise<void>>();
  const empresasOcupadas = new Set<string>();

  // Tarefas que lançaram erro: chave `tarefa:id` -> relógio que as tira da quarentena.
  const quarentena = new Map<string, Relogio>();

  let temporizadorLiberar: Relogio | undefined;
  let temporizadorRede: Relogio | undefined;
  // Uma varredura já pedida que ainda não começou: pedir outra agora não duplica a fila.
  let varreduraNaFila = false;

  function chaveDe(t: TarefaAFazer): string {
    return `${t.tarefa}:${t.id}`;
  }

  function emQuarentena(t: TarefaAFazer): boolean {
    return quarentena.has(chaveDe(t));
  }

  function colocarEmQuarentena(t: TarefaAFazer): void {
    const chave = chaveDe(t);
    const anterior = quarentena.get(chave);
    if (anterior !== undefined) {
      clearTimeout(anterior);
    }
    const relogio = setTimeout(() => {
      quarentena.delete(chave);
    }, QUARENTENA_MS);
    relogio.unref();
    quarentena.set(chave, relogio);
  }

  /** Erro de tarefa: log só com ids e o código fixo, e quarentena. */
  function registrarErro(t: TarefaAFazer): void {
    log.error(
      { tarefa: t.tarefa, id: t.id, empresaId: t.empresaId, codigo: "erro_interno" },
      "tarefa de pagamento falhou",
    );
    colocarEmQuarentena(t);
  }

  async function rodadaLiberarSegura(): Promise<number> {
    return exclusivoLiberar(async () => {
      if (parado) {
        return 0;
      }
      let tarefas: TarefaAFazer[];
      try {
        tarefas = await fila.aFazer(TAREFAS_LIBERAR, LIMITE_DA_FILA);
      } catch {
        log.error({ codigo: "erro_interno", tarefa: "liberar" }, "não foi possível ler a fila");
        return 0;
      }
      let liberadas = 0;
      for (const t of tarefas) {
        if (parado) {
          break;
        }
        if (emQuarentena(t)) {
          continue;
        }
        try {
          if (t.tarefa === "descartar_autorizacao") {
            // Apaga as chaves da espera vencida. Não entra na contagem de reservas liberadas.
            await conexoes.vencerAutorizada?.(t.empresaId, t.id);
            continue;
          }
          if ((await pagamentos.liberar(t.empresaId, t.id)) === "liberado") {
            liberadas += 1;
          }
        } catch {
          registrarErro(t);
        }
      }
      return liberadas;
    });
  }

  /** Roda uma tarefa de rede. Erro vira log e quarentena; o resultado é o da tarefa. */
  async function executarRede(t: TarefaAFazer): Promise<string> {
    try {
      switch (t.tarefa) {
        case "conferir":
          return await conferencia.conferir(t.empresaId, t.id, controle.signal);
        case "devolver":
          return await devolucao.devolver(t.empresaId, t.id, controle.signal);
        case "renovar":
          return await acesso.renovarPelaTarefa(t.empresaId, t.id, controle.signal);
        case "apagar_chave":
          return await conexoes.apagarChave(t.empresaId, t.id);
        default:
          return "nada";
      }
    } catch {
      registrarErro(t);
      return "erro";
    }
  }

  /** Começa uma tarefa de rede (sem esperar). A empresa fica ocupada até ela terminar. */
  function comecar(t: TarefaAFazer): Promise<void> {
    empresasOcupadas.add(t.empresaId);
    const execucao: Promise<void> = executarRede(t)
      .then((resultado) => {
        if (ANDOU.has(resultado)) {
          pedirVarredura();
        }
      })
      .finally(() => {
        ativas.delete(execucao);
        empresasOcupadas.delete(t.empresaId);
      });
    ativas.add(execucao);
    return execucao;
  }

  /** Uma varredura de rede: lê a fila e inicia o que couber. Não espera as tarefas. */
  async function varrerRede(): Promise<Promise<void>[]> {
    if (parado) {
      return [];
    }
    let tarefas: TarefaAFazer[];
    try {
      tarefas = await fila.aFazer(TAREFAS_REDE, LIMITE_DA_FILA);
    } catch {
      log.error({ codigo: "erro_interno", tarefa: "rede" }, "não foi possível ler a fila");
      return [];
    }
    const iniciadas: Promise<void>[] = [];
    for (const t of tarefas) {
      if (parado || ativas.size >= simultaneas) {
        break;
      }
      if (emQuarentena(t) || empresasOcupadas.has(t.empresaId)) {
        continue;
      }
      iniciadas.push(comecar(t));
    }
    return iniciadas;
  }

  function agendarRede(atrasoMs: number): void {
    if (parado) {
      return;
    }
    if (temporizadorRede !== undefined) {
      clearTimeout(temporizadorRede);
    }
    temporizadorRede = setTimeout(() => {
      temporizadorRede = undefined;
      pedirVarredura();
    }, atrasoMs);
    temporizadorRede.unref();
  }

  /** Uma varredura pela volta do laço (com `iniciar`). Não espera as tarefas que iniciou. */
  function pedirVarredura(): void {
    if (parado || !iniciado || varreduraNaFila) {
      return;
    }
    varreduraNaFila = true;
    if (temporizadorRede !== undefined) {
      clearTimeout(temporizadorRede);
      temporizadorRede = undefined;
    }
    void exclusivoRede(async () => {
      varreduraNaFila = false;
      await varrerRede();
    }).then(
      () => agendarRede(intervaloMs),
      () => agendarRede(intervaloMs),
    );
  }

  function agendarLiberar(atrasoMs: number): void {
    if (parado) {
      return;
    }
    temporizadorLiberar = setTimeout(() => {
      temporizadorLiberar = undefined;
      void rodadaLiberarSegura()
        .catch(() => 0)
        .then(() => agendarLiberar(intervaloMs));
    }, atrasoMs);
    temporizadorLiberar.unref();
  }

  return {
    async rodadaLiberar() {
      return rodadaLiberarSegura();
    },

    async rodadaRede() {
      const iniciadas = await exclusivoRede(varrerRede);
      await Promise.allSettled(iniciadas);
      return iniciadas.length;
    },

    acordar() {
      pedirVarredura();
    },

    iniciar() {
      if (iniciado || parado) {
        return;
      }
      iniciado = true;
      void rodadaLiberarSegura()
        .catch(() => 0)
        .then(() => agendarLiberar(intervaloMs));
      pedirVarredura();
    },

    async parar() {
      parado = true;
      if (temporizadorLiberar !== undefined) {
        clearTimeout(temporizadorLiberar);
        temporizadorLiberar = undefined;
      }
      if (temporizadorRede !== undefined) {
        clearTimeout(temporizadorRede);
        temporizadorRede = undefined;
      }
      for (const relogio of quarentena.values()) {
        clearTimeout(relogio);
      }
      quarentena.clear();
      controle.abort();
      await cadeiaLiberar;
      await cadeiaRede;
      while (ativas.size > 0) {
        await Promise.allSettled([...ativas]);
      }
    },
  };
}
