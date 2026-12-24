/** Os argumentos de `pnpm secretaria:suite` e o plano que eles montam. */
import { parseArgs } from "node:util";
import {
  ehNomeDeConjunto,
  NOMES_DE_CONJUNTO,
  type NomeDeConjunto,
  roteirosDoConjunto,
} from "./conjuntos.ts";
import {
  type AvisoDasGuardas,
  type EsforcoDaSuite,
  MODOS,
  type Modo,
  type Roteiro,
  type Variante,
} from "./tipos.ts";

export const FRASE_SEM_CHAVE = "Suíte pulada: ANTHROPIC_API_KEY não definida.";

export const AJUDA = `Uso: pnpm secretaria:suite [opções]

  --modo so_haiku|so_sonnet|haiku_com_subida|todos   (padrão: haiku_com_subida)
  --conjunto padrao|orcamentos|todos|respostas|pagamento   quais roteiros rodar (padrão: padrao, os
                          22 de sempre; orcamentos: os 8 da fatia de orçamentos, orc-01 a orc-08;
                          todos: os 42; respostas: os 4 das respostas guardadas, res-01 a res-04;
                          pagamento: os 8 da reserva com link de pagamento, pag-01 a pag-08)
  --roteiro NOME     um roteiro (nome inteiro ou o número, ex.: 03, orc-03, res-02 ou pag-01); vários
                     separados por vírgula. Com --conjunto, só os do conjunto; sem ele, qualquer um dos 42
  --repeticoes N     de 1 a 20 (padrão 1): cada roteiro roda N vezes em cada variante
  --saida ARQUIVO.md relatório em Markdown (o texto sempre vai para a tela)
  --esforco medium|high   esforço do raciocínio nos dois modelos (padrão: o da configuração, medium);
                          "medium,high" roda os dois e acrescenta a comparação ao relatório
  --aviso system|user     como o aviso das guardas volta ao modelo (padrão: system);
                          "system,user" roda os dois e acrescenta a comparação ao relatório
  --paralelo N       conversas ao mesmo tempo (padrão 1; o tempo por turno só vale com 1)
  --ajuda

Sem ANTHROPIC_API_KEY a suíte é pulada (código 0). Usa só o banco de testes (nome termina em
_teste), que é zerado e migrado de novo a cada rodada. Custa dinheiro de verdade: cada variante
roda os roteiros escolhidos, e o modo haiku_esforco não existe aqui.`;

export class ErroDeArgumento extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "ErroDeArgumento";
  }
}

export interface ArgumentosDaSuite {
  readonly ajuda: boolean;
  readonly modos: readonly Modo[];
  readonly conjunto: NomeDeConjunto;
  readonly roteiros: readonly Roteiro[];
  /** Quantas vezes cada roteiro roda em cada variante (1 a 20). */
  readonly repeticoes: number;
  readonly saida: string | null;
  readonly esforcos: readonly (EsforcoDaSuite | null)[];
  readonly avisos: readonly AvisoDasGuardas[];
  readonly paralelo: number;
}

function lista(valor: string | undefined): string[] {
  return (valor ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "");
}

function unicos<T>(itens: readonly T[]): T[] {
  return [...new Set(itens)];
}

/**
 * `roteiros` (opcional) troca o universo de roteiros: usado só por testes; sem ele, vale o conjunto
 * de `--conjunto` (padrão: `padrao`, os 22).
 */
export function lerArgumentos(
  argv: readonly string[],
  roteiros?: readonly Roteiro[],
): ArgumentosDaSuite {
  let valores: ReturnType<typeof parseArgs>["values"];
  try {
    valores = parseArgs({
      args: [...argv],
      options: {
        modo: { type: "string" },
        conjunto: { type: "string" },
        roteiro: { type: "string" },
        repeticoes: { type: "string" },
        saida: { type: "string" },
        esforco: { type: "string" },
        aviso: { type: "string" },
        paralelo: { type: "string" },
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
  } else if (modoBruto === "haiku_esforco") {
    throw new ErroDeArgumento("o modo haiku_esforco não existe nesta suíte");
  } else if ((MODOS as readonly string[]).includes(modoBruto)) {
    modos = [modoBruto as Modo];
  } else {
    throw new ErroDeArgumento(`--modo inválido: use ${[...MODOS, "todos"].join(", ")}`);
  }

  const conjuntoBruto = textoDe(valores.conjunto);
  if (conjuntoBruto !== undefined && !ehNomeDeConjunto(conjuntoBruto)) {
    throw new ErroDeArgumento(`--conjunto inválido: use ${NOMES_DE_CONJUNTO.join(", ")}`);
  }
  const conjunto: NomeDeConjunto = conjuntoBruto ?? "padrao";

  const nomes = lista(textoDe(valores.roteiro));
  // Sem --roteiro: o conjunto inteiro. Com --roteiro e sem --conjunto: qualquer um dos 42.
  const universo: readonly Roteiro[] =
    roteiros ??
    roteirosDoConjunto(nomes.length > 0 && conjuntoBruto === undefined ? "todos" : conjunto);
  let escolhidos: Roteiro[] = [...universo];
  if (nomes.length > 0) {
    escolhidos = nomes.map((n) => {
      const achado = universo.find((r) => r.nome === n || r.nome.startsWith(`${n}-`));
      if (achado === undefined) {
        throw new ErroDeArgumento(
          `--roteiro desconhecido "${n}". Roteiros: ${universo.map((r) => r.nome).join(", ")}`,
        );
      }
      return achado;
    });
  }

  const repBruto = textoDe(valores.repeticoes);
  const repeticoes = repBruto === undefined ? 1 : Number(repBruto);
  if (repBruto !== undefined && !/^\d+$/.test(repBruto)) {
    throw new ErroDeArgumento("--repeticoes deve ser um inteiro de 1 a 20");
  }
  if (!Number.isInteger(repeticoes) || repeticoes < 1 || repeticoes > 20) {
    throw new ErroDeArgumento("--repeticoes deve ser um inteiro de 1 a 20");
  }

  const esforcoBruto = lista(textoDe(valores.esforco));
  const esforcos: (EsforcoDaSuite | null)[] =
    esforcoBruto.length === 0
      ? [null]
      : unicos(
          esforcoBruto.map((e) => {
            if (e !== "medium" && e !== "high") {
              throw new ErroDeArgumento("--esforco inválido: use medium ou high");
            }
            return e;
          }),
        );

  const avisoBruto = lista(textoDe(valores.aviso));
  const avisos: AvisoDasGuardas[] =
    avisoBruto.length === 0
      ? ["system"]
      : unicos(
          avisoBruto.map((a) => {
            if (a !== "system" && a !== "user") {
              throw new ErroDeArgumento("--aviso inválido: use system ou user");
            }
            return a;
          }),
        );

  const paraleloBruto = textoDe(valores.paralelo);
  const paralelo = paraleloBruto === undefined ? 1 : Number(paraleloBruto);
  if (!Number.isInteger(paralelo) || paralelo < 1 || paralelo > 8) {
    throw new ErroDeArgumento("--paralelo deve ser um inteiro de 1 a 8");
  }

  return {
    ajuda: valores.ajuda === true,
    modos,
    conjunto,
    roteiros: unicos(escolhidos),
    repeticoes,
    saida: textoDe(valores.saida) ?? null,
    esforcos,
    avisos,
    paralelo,
  };
}

/** Todas as combinações de modo, esforço e aviso, na ordem de execução. */
export function variantesDe(a: ArgumentosDaSuite): Variante[] {
  return a.modos.flatMap((modo) =>
    a.esforcos.flatMap((esforco) => a.avisos.map((aviso): Variante => ({ modo, esforco, aviso }))),
  );
}
