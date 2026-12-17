/**
 * Roteamento de modelos (M1 a M5): funções PURAS e determinísticas, testadas uma a uma, sem
 * classificador por modelo (M4). Quem decide a subida para o Sonnet é o backend, por regras fixas;
 * o `pedir_reforco` do Haiku é só um sinal auxiliar (M3). As listas de termos ficam em
 * `dominio/secretaria.ts`.
 */
import type { ConfigAmbienteSecretaria } from "../config.ts";
import {
  type Esforco,
  type MotivoSubida,
  RECUSAS_SEGUIDAS_PARA_SUBIR,
  REPETICAO_FRACAO_MINIMA,
  REPETICAO_JANELA,
  REPETICAO_PALAVRAS_MINIMAS,
  TERMOS_IRRITACAO,
  TROCAS_SEM_RESOLVER_PARA_SUBIR,
} from "../dominio/secretaria.ts";
import { ehSimClaro } from "./confirmacao.ts";
import { contemTermo, normalizarTexto, palavrasDe } from "./texto.ts";

export type ConfigDeRoteamento = Pick<
  ConfigAmbienteSecretaria,
  "estrategia" | "modeloPadrao" | "modeloReforco" | "esforcoPadrao" | "esforcoReforco"
>;

/** O modelo em que a conversa começa: o padrão, ou o de reforço em `so_sonnet`. */
export function modeloInicial(config: ConfigDeRoteamento): string {
  return config.estrategia === "so_sonnet" ? config.modeloReforco : config.modeloPadrao;
}

/** O esforço da chamada: o do reforço no modelo de reforço, o padrão nos demais. */
export function esforcoDoModelo(config: ConfigDeRoteamento, modelo: string): Esforco {
  return modelo === config.modeloReforco ? config.esforcoReforco : config.esforcoPadrao;
}

/**
 * A conversa ainda pode subir? Só em `haiku_com_subida` (as outras estratégias ignoram os
 * gatilhos), uma vez só (M5: sobe e não desce) e só se o modelo atual não for já o de reforço.
 */
export function podeSubir(
  config: ConfigDeRoteamento,
  conversa: { readonly modeloAtual: string; readonly subiuEm: Date | null },
): boolean {
  return (
    config.estrategia === "haiku_com_subida" &&
    conversa.subiuEm === null &&
    conversa.modeloAtual !== config.modeloReforco
  );
}

// ---------------------------------------------------------------------------------------------
// Sinais da mensagem do cliente
// ---------------------------------------------------------------------------------------------

/**
 * O cliente repetiu a mensagem? Igual (normalizada) a uma das 3 anteriores, ou com 80 % ou mais das
 * palavras em comum (mínimo de 4 palavras nas duas). Um "sim" curto nunca conta como repetição (dois
 * serviços seguidos pedem dois "sim").
 */
export function ehRepeticao(atual: string, anteriores: readonly string[]): boolean {
  const a = normalizarTexto(atual);
  // Um "sim" curto nunca é repetição (dois serviços seguidos pedem dois "sim").
  if (a === "" || (palavrasDe(a).length <= 3 && ehSimClaro(atual))) {
    return false;
  }
  const palavrasA = new Set(palavrasDe(a));
  for (const anterior of anteriores.slice(-REPETICAO_JANELA)) {
    const b = normalizarTexto(anterior);
    if (b === "") {
      continue;
    }
    if (a === b) {
      return true;
    }
    const palavrasB = new Set(palavrasDe(b));
    if (
      palavrasA.size < REPETICAO_PALAVRAS_MINIMAS ||
      palavrasB.size < REPETICAO_PALAVRAS_MINIMAS
    ) {
      continue;
    }
    let comuns = 0;
    for (const p of palavrasA) {
      if (palavrasB.has(p)) {
        comuns += 1;
      }
    }
    if (comuns / Math.max(palavrasA.size, palavrasB.size) >= REPETICAO_FRACAO_MINIMA) {
      return true;
    }
  }
  return false;
}

const LETRAS = /\p{L}/gu;
const MAIUSCULAS = /\p{Lu}/gu;

/**
 * O cliente está irritado? Um termo da lista fechada, 3 ou mais "?" ou "!" seguidos, ou 70 % ou
 * mais de letras maiúsculas numa mensagem com 12 ou mais letras.
 */
export function ehIrritado(texto: string): boolean {
  if (/[?!？！]{3,}/.test(texto)) {
    return true;
  }
  const letras = texto.match(LETRAS)?.length ?? 0;
  if (letras >= 12) {
    const maiusculas = texto.match(MAIUSCULAS)?.length ?? 0;
    if (maiusculas / letras >= 0.7) {
      return true;
    }
  }
  const n = normalizarTexto(texto);
  return TERMOS_IRRITACAO.some((t) => contemTermo(n, t));
}

export interface EntradaGatilhoDeMensagem {
  /** As mensagens do cliente tratadas agora, em ordem. */
  readonly pendentes: readonly string[];
  /** As mensagens anteriores do cliente na conversa (as já tratadas), em ordem. */
  readonly anteriores: readonly string[];
  /** Trocas sem resolver já contando esta. */
  readonly trocasSemResolver: number;
}

/** O gatilho que depende da mensagem, ou `null`. Ordem fixa: repetiu, irritado, 8 trocas. */
export function gatilhoDeMensagem(entrada: EntradaGatilhoDeMensagem): MotivoSubida | null {
  const historico = [...entrada.anteriores];
  let repetiu = false;
  for (const mensagem of entrada.pendentes) {
    if (ehRepeticao(mensagem, historico.slice(-REPETICAO_JANELA))) {
      repetiu = true;
    }
    historico.push(mensagem);
  }
  if (repetiu) {
    return "cliente_repetiu";
  }
  if (entrada.pendentes.some(ehIrritado)) {
    return "cliente_irritado";
  }
  if (entrada.trocasSemResolver >= TROCAS_SEM_RESOLVER_PARA_SUBIR) {
    return "trocas_sem_resolver";
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Sinais das ferramentas
// ---------------------------------------------------------------------------------------------

/** JSON canônico: chaves ordenadas em todos os níveis (duas entradas iguais dão o mesmo texto). */
export function jsonCanonico(valor: unknown): string {
  if (Array.isArray(valor)) {
    return `[${valor.map(jsonCanonico).join(",")}]`;
  }
  if (typeof valor === "object" && valor !== null) {
    const o = valor as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${jsonCanonico(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(valor) ?? "null";
}

export interface ChamadaDeFerramenta {
  readonly nome: string;
  readonly entrada: unknown;
}

/** A mesma ferramenta com entrada idêntica já apareceu antes, no mesmo turno? */
export function ehFerramentaRepetida(
  nova: ChamadaDeFerramenta,
  anterioresDoTurno: readonly ChamadaDeFerramenta[],
): boolean {
  const chave = `${nova.nome}:${jsonCanonico(nova.entrada)}`;
  return anterioresDoTurno.some((c) => `${c.nome}:${jsonCanonico(c.entrada)}` === chave);
}

/** Duas recusas seguidas das ferramentas? */
export function gatilhoDeRecusas(recusasSeguidas: number): MotivoSubida | null {
  return recusasSeguidas >= RECUSAS_SEGUIDAS_PARA_SUBIR ? "recusas_seguidas" : null;
}
