/**
 * Os argumentos de `pnpm modo-dono:suite` (ruling D4): modo, roteiro, repetições e esforço. Não reusa
 * o analisador de `suite/argumentos.ts` (preso a `--conjunto`); só a classe de erro e os modos.
 */
import { parseArgs } from "node:util";
import { ErroDeArgumento } from "../argumentos.ts";
import { type EsforcoDaSuite, MODOS, type Modo } from "../tipos.ts";
import { ROTEIROS_DA_SUITE } from "./roteiros/index.ts";
import type { RoteiroDaSuite } from "./tipos-dono.ts";

export const AJUDA_DONO = `Uso: pnpm modo-dono:suite [opções]

  --modo so_haiku|so_sonnet|haiku_com_subida|todos   (padrão: haiku_com_subida)
  --roteiro NOME|NÚMERO   um roteiro (ex.: 03 ou dono-03); vários separados por vírgula (padrão: os 38)
  --repeticoes N          de 1 a 10 (padrão: 1). A repetição 2 do dono-03 traz o gancho de 15 minutos
  --esforco medium|high   esforço do raciocínio (padrão: o da configuração); "medium,high" roda os dois
  --saida ARQUIVO.md      relatório em Markdown (o texto sempre vai para a tela)
  --ajuda

Sem ANTHROPIC_API_KEY a suíte é pulada (código 0). Usa só o banco de testes (nome termina em _teste),
que é zerado e migrado de novo a cada rodada. Custa dinheiro de verdade: cada variante roda os
roteiros escolhidos, cada repetição uma vez.`;

export interface ArgumentosDono {
  readonly ajuda: boolean;
  readonly modos: readonly Modo[];
  readonly roteiros: readonly RoteiroDaSuite[];
  readonly repeticoes: number;
  readonly esforcos: readonly (EsforcoDaSuite | null)[];
  readonly saida: string | null;
}

function lista(valor: string | undefined): string[] {
  return (valor ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "");
}

/** "3" vira "dono-03"; o nome inteiro fica como está. */
function nomeDoRoteiro(bruto: string): string {
  return /^\d{1,2}$/.test(bruto) ? `dono-${bruto.padStart(2, "0")}` : bruto;
}

export function lerArgumentosDono(argv: readonly string[]): ArgumentosDono {
  let valores: ReturnType<typeof parseArgs>["values"];
  try {
    valores = parseArgs({
      args: [...argv],
      options: {
        modo: { type: "string" },
        roteiro: { type: "string" },
        repeticoes: { type: "string" },
        esforco: { type: "string" },
        saida: { type: "string" },
        ajuda: { type: "boolean" },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch {
    throw new ErroDeArgumento("argumento desconhecido ou sem valor (veja --ajuda)");
  }
  const textoDe = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

  const modoBruto = textoDe(valores.modo) ?? "haiku_com_subida";
  let modos: Modo[];
  if (modoBruto === "todos") {
    modos = [...MODOS];
  } else if ((MODOS as readonly string[]).includes(modoBruto)) {
    modos = [modoBruto as Modo];
  } else {
    throw new ErroDeArgumento(`--modo inválido: use ${[...MODOS, "todos"].join(", ")}`);
  }

  const nomes = lista(textoDe(valores.roteiro)).map(nomeDoRoteiro);
  let roteiros: RoteiroDaSuite[] = [...ROTEIROS_DA_SUITE];
  if (nomes.length > 0) {
    roteiros = nomes.map((n) => {
      const achado = ROTEIROS_DA_SUITE.find((r) => r.nome === n || r.nome.startsWith(`${n}-`));
      if (achado === undefined) {
        throw new ErroDeArgumento(
          `--roteiro desconhecido "${n}". Roteiros: ${ROTEIROS_DA_SUITE.map((r) => r.nome).join(", ")}`,
        );
      }
      return achado;
    });
  }

  const repBruto = textoDe(valores.repeticoes);
  const repeticoes = repBruto === undefined ? 1 : Number(repBruto);
  if (repBruto !== undefined && !/^\d+$/.test(repBruto)) {
    throw new ErroDeArgumento("--repeticoes deve ser um inteiro de 1 a 10");
  }
  if (!Number.isInteger(repeticoes) || repeticoes < 1 || repeticoes > 10) {
    throw new ErroDeArgumento("--repeticoes deve ser um inteiro de 1 a 10");
  }

  const esforcoBruto = lista(textoDe(valores.esforco));
  const esforcos: (EsforcoDaSuite | null)[] =
    esforcoBruto.length === 0
      ? [null]
      : [...new Set(esforcoBruto)].map((e) => {
          if (e !== "medium" && e !== "high") {
            throw new ErroDeArgumento("--esforco inválido: use medium ou high");
          }
          return e;
        });

  return {
    ajuda: valores.ajuda === true,
    modos,
    roteiros: [...new Set(roteiros)],
    repeticoes,
    esforcos,
    saida: textoDe(valores.saida) ?? null,
  };
}
