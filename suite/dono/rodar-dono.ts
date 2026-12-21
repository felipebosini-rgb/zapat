/**
 * A execução da suíte de dono: o plano (variante x repetição x roteiro), uma conversa por vez, e o
 * relatório (texto, e Markdown com `--saida`). O banco é um só: nunca roda em paralelo.
 */
import { writeFile } from "node:fs/promises";
import type { ModeloConversa } from "../../src/secretaria/modelo.ts";
import type { Ambiente } from "../../test/ajudantes/agenda.ts";
import type { Secretaria } from "../../test/ajudantes/secretaria.ts";
import type { Variante } from "../tipos.ts";
import type { ArgumentosDono } from "./argumentos-dono.ts";
import { type ContextoModeloDono, executarRoteiroDono } from "./executor-dono.ts";
import { relatorioDonoEmMarkdown, relatorioDonoEmTexto } from "./relatorio-dono.ts";
import type { ExecucaoDono } from "./tipos-dono.ts";

export interface AmbienteDaSuiteDono {
  readonly a: Ambiente;
  readonly s: Secretaria;
  fechar(): Promise<void>;
}

export interface DependenciasDaSuiteDono {
  readonly abrirAmbiente: () => Promise<AmbienteDaSuiteDono>;
  /** O modelo real (no script) ou uma fábrica com o mundo (testes). */
  readonly modelo: ModeloConversa | ((c: ContextoModeloDono) => ModeloConversa);
  /** Nome do banco de testes (nunca a URL). */
  readonly banco: string;
  readonly agora?: () => Date;
  /** Uma linha por conversa terminada (sem texto). */
  readonly aoTerminar?: (e: ExecucaoDono, feitas: number, total: number) => void;
}

/** As variantes da suíte de dono: modo x esforço, sempre com o aviso `system`. */
export function variantesDono(args: ArgumentosDono): Variante[] {
  return args.modos.flatMap((modo) =>
    args.esforcos.map((esforco): Variante => ({ modo, esforco, aviso: "system" })),
  );
}

export async function rodarSuiteDono(
  args: ArgumentosDono,
  deps: DependenciasDaSuiteDono,
): Promise<{
  readonly execucoes: ExecucaoDono[];
  readonly texto: string;
  readonly markdown: string;
}> {
  const agora = deps.agora ?? (() => new Date());
  const variantes = variantesDono(args);
  const total = variantes.length * args.repeticoes * args.roteiros.length;
  const execucoes: ExecucaoDono[] = [];
  const ambiente = await deps.abrirAmbiente();
  try {
    for (const variante of variantes) {
      for (let repeticao = 1; repeticao <= args.repeticoes; repeticao += 1) {
        for (const roteiro of args.roteiros) {
          const e = await executarRoteiroDono(roteiro, variante, {
            a: ambiente.a,
            s: ambiente.s,
            modelo: deps.modelo,
            repeticao,
            agora,
          });
          execucoes.push(e);
          deps.aoTerminar?.(e, execucoes.length, total);
        }
      }
    }
  } finally {
    await ambiente.fechar();
  }
  const parametros = {
    modos: args.modos,
    esforcos: args.esforcos,
    repeticoes: args.repeticoes,
    roteiros: args.roteiros.length,
    banco: deps.banco,
    geradoEm: agora(),
  };
  const texto = relatorioDonoEmTexto(parametros, execucoes);
  const markdown = relatorioDonoEmMarkdown(parametros, execucoes);
  if (args.saida !== null) {
    await writeFile(args.saida, markdown, "utf8");
  }
  return { execucoes, texto, markdown };
}
