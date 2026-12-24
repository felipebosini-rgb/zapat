/** A execução da suíte: o plano (variantes x roteiros), o laço de conversas e o relatório. */
import { writeFile } from "node:fs/promises";
import type { ModeloConversa } from "../src/secretaria/modelo.ts";
import type { Ambiente } from "../test/ajudantes/agenda.ts";
import type { Secretaria } from "../test/ajudantes/secretaria.ts";
import { type ArgumentosDaSuite, variantesDe } from "./argumentos.ts";
import { type Execucao, executarRoteiro } from "./executor.ts";
import { formatarReais, formatarSegundos } from "./formato.ts";
import { rotuloDaVariante } from "./modos.ts";
import { type ParametrosDaRodada, relatorioEmMarkdown, relatorioEmTexto } from "./relatorio.ts";
import type { Variante } from "./tipos.ts";

/** O banco de cada trabalhador: a conexão de dono é uma só por `Ambiente`, então não se divide. */
export interface AmbienteDaSuite {
  readonly a: Ambiente;
  readonly s: Secretaria;
  fechar(): Promise<void>;
}

export interface DependenciasDaSuite {
  /** Chamada uma vez por trabalhador (conversas ao mesmo tempo não dividem a conexão de dono). */
  readonly abrirAmbiente: () => Promise<AmbienteDaSuite>;
  readonly modelo: ModeloConversa;
  readonly banco: string;
  /** Uma linha por conversa terminada (sem texto do cliente). */
  readonly aoTerminar?: (e: Execucao, feitas: number, total: number) => void;
  readonly agora?: () => Date;
}

/** Roda as conversas (`paralelo` ao mesmo tempo) e devolve as execuções na ordem do plano. */
export async function executarPlano(
  args: ArgumentosDaSuite,
  deps: DependenciasDaSuite,
): Promise<Execucao[]> {
  const tarefas: Array<{ readonly variante: Variante; readonly indice: number }> = [];
  for (const variante of variantesDe(args)) {
    // Cada repetição é uma execução separada: o relatório lista todas (uma linha por falha).
    for (let repeticao = 0; repeticao < args.repeticoes; repeticao += 1) {
      for (const [indice] of args.roteiros.entries()) {
        tarefas.push({ variante, indice });
      }
    }
  }
  const resultados: Array<Execucao | undefined> = new Array(tarefas.length).fill(undefined);
  let proxima = 0;
  let feitas = 0;
  const trabalhador = async (): Promise<void> => {
    const ambiente = await deps.abrirAmbiente();
    try {
      await trabalhar(ambiente);
    } finally {
      await ambiente.fechar();
    }
  };
  const trabalhar = async (ambiente: AmbienteDaSuite): Promise<void> => {
    for (;;) {
      const i = proxima;
      proxima += 1;
      const tarefa = tarefas[i];
      if (tarefa === undefined) {
        return;
      }
      const roteiro = args.roteiros[tarefa.indice];
      if (roteiro === undefined) {
        return;
      }
      const execucao = await executarRoteiro(roteiro, tarefa.variante, {
        a: ambiente.a,
        s: ambiente.s,
        modelo: deps.modelo,
        ...(deps.agora === undefined ? {} : { agora: deps.agora }),
      });
      resultados[i] = execucao;
      feitas += 1;
      deps.aoTerminar?.(execucao, feitas, tarefas.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.paralelo, tarefas.length) }, trabalhador));
  return resultados.filter((r): r is Execucao => r !== undefined);
}

/** A linha de progresso: roteiro, variante, resultado, custo e tempo. Sem texto de conversa. */
export function linhaDeProgresso(e: Execucao, feitas: number, total: number): string {
  const tempo =
    e.temposDeTurnoMs.length === 0
      ? null
      : e.temposDeTurnoMs.reduce((a, b) => a + b, 0) / e.temposDeTurnoMs.length;
  return `[${feitas}/${total}] ${e.aprovado ? "ok   " : "FALHA"} ${e.roteiro}  ${rotuloDaVariante(
    e.variante,
  )}  ${formatarReais(e.custoMicrocentavos)}  ${e.chamadas.length} chamadas  ${formatarSegundos(tempo)}/turno${
    e.aprovado ? "" : `  ${e.falhas.join("; ")}`
  }`;
}

export async function rodarSuite(
  args: ArgumentosDaSuite,
  deps: DependenciasDaSuite,
): Promise<{ readonly execucoes: Execucao[]; readonly texto: string; readonly markdown: string }> {
  const execucoes = await executarPlano(args, deps);
  const parametros: ParametrosDaRodada = {
    modos: args.modos,
    esforcos: args.esforcos,
    avisos: args.avisos,
    roteiros: args.roteiros.length,
    ...(args.repeticoes > 1 ? { repeticoes: args.repeticoes } : {}),
    conjunto: args.conjunto,
    banco: deps.banco,
    geradoEm: (deps.agora ?? (() => new Date()))(),
  };
  const texto = relatorioEmTexto(parametros, execucoes);
  const markdown = relatorioEmMarkdown(parametros, execucoes);
  if (args.saida !== null) {
    await writeFile(args.saida, markdown, "utf8");
  }
  return { execucoes, texto, markdown };
}
