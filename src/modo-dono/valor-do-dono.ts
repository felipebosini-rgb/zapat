/**
 * O valor de um orçamento conferido contra o TEXTO DO DONO (R18, plano 8). Puro: sem banco, sem
 * modelo. O modelo só COPIA o número que o dono escreveu; o backend confere que ele está mesmo numa
 * das mensagens do dono deste turno e só então o lê como dinheiro (`lerPreco`).
 *
 * "Está no texto" quer dizer: aparece como um NÚMERO INTEIRO, isolado (a maior sequência de
 * dígitos, pontos e vírgulas), e vale o mesmo dinheiro que o do modelo. "350" não aceita "3500"
 * nem "35" (pedaço de outro número); "350" aceita "350,00" e "R$ 350" (o mesmo valor). Números que
 * não são dinheiro por onde aparecem não contam: letra colada antes ("O1", "A3"), data e hora
 * ("26/12", "10:30", "14h"), porcentagem ("15%", "15 por cento") e "mil"/"k" ("1,5 mil" não é
 * R$ 1,50). Número seguido de unidade de tempo ("30 min", "2 horas", "7 dias", "1 mês") também não
 * é preço (fatia 2.1c-1): a unidade tem de terminar ali, então "55 hoje" e "55 minha irmã" valem.
 *
 * Recusas fechadas, em ordem: ilegível, zero (D7), alto, e por fim "não está no texto".
 */
import { lerPreco } from "../dominio/dinheiro.ts";
import { VALOR_ORCAMENTO_MAX_CENTAVOS } from "../dominio/orcamentos.ts";

export type MotivoValorDoDono =
  /** O dono não escreveu esse número (ou o modelo não mandou nada): peça para ele escrever o valor. */
  | "valor_nao_escrito"
  /** O número não é um preço legível ("350.50", "trezentos"): peça para escrever "350,00". */
  | "valor_ilegivel"
  /** R$ 0 não se aprova (D7). */
  | "valor_zero"
  /** Acima de R$ 1.000.000,00. */
  | "valor_alto";

export type ResultadoValorDoDono =
  | { readonly ok: true; readonly centavos: number }
  | { readonly ok: false; readonly motivo: MotivoValorDoDono };

/** Uma sequência de dígitos que pode levar pontos e vírgulas no meio ("1.200,50"). */
const NUMERO = /\d+(?:[.,]\d+)*/gu;

/** "R$" na frente e "reais" atrás saem; o resto é o número. */
function numeroDoModelo(escrito: string): string {
  return escrito.replace(/\s*\b(?:reais|real)\s*$/iu, "").trim();
}

/**
 * Unidade de tempo ou "por cento" logo depois do número. A unidade tem de terminar ali: `(?!\p{L})`
 * (com `iu`, porque o `\b` do JavaScript não casa depois de letra acentuada, fatos-da-base).
 */
const UNIDADE_DEPOIS_DO_NUMERO =
  /^\s*(?:min|mins|minuto|minutos|h|hs|hr|hrs|hora|horas|dia|dias|semana|semanas|ano|anos|mês|mes|meses|por\s+cento|porcento|pct)(?!\p{L})/iu;

/** O número encontrado na posição `inicio..fim` do texto pode ser um preço? */
export function podeSerPreco(texto: string, inicio: number, fim: number): boolean {
  const anterior = texto[inicio - 1] ?? "";
  const anteAnterior = texto[inicio - 2] ?? "";
  // Letra colada ("O1", "A3"), barra, dois-pontos, arroba ou cerquilha antes: não é dinheiro.
  if (/[\p{L}/:@#]/u.test(anterior)) {
    return false;
  }
  // "26-12", "10-11": dígito, traço, número.
  if (/[-\u2013]/u.test(anterior) && /\d/u.test(anteAnterior)) {
    return false;
  }
  const depois = texto.slice(fim);
  // Porcentagem, "mil" e "k" depois: o valor não é o que está escrito.
  if (/^\s*(?:%|\u2030)/u.test(depois) || /^\s*(?:mil|k)\b/iu.test(depois)) {
    return false;
  }
  // Tempo ou "por cento" depois ("30 min", "2 horas", "15 por cento"): não é dinheiro.
  if (UNIDADE_DEPOIS_DO_NUMERO.test(depois)) {
    return false;
  }
  // Data, hora e faixa: "26/12", "10:30", "2026-12-26", "10-12".
  if (/^[/:\-\u2013]\d/u.test(depois)) {
    return false;
  }
  // Letra colada depois ("14h", "7dias"), salvo "350reais".
  if (/^\p{L}/u.test(depois) && !/^(?:reais|real)\b/iu.test(depois)) {
    return false;
  }
  return true;
}

/** Todos os valores (em centavos) que o texto do dono pode estar dizendo, números isolados e legíveis. */
export function valoresEscritosPeloDono(mensagens: readonly string[]): Set<number> {
  const valores = new Set<number>();
  for (const mensagem of mensagens) {
    for (const achado of mensagem.matchAll(NUMERO)) {
      const inicio = achado.index ?? 0;
      const fim = inicio + achado[0].length;
      if (!podeSerPreco(mensagem, inicio, fim)) {
        continue;
      }
      const lido = lerPreco(achado[0]);
      if (lido.ok) {
        valores.add(lido.centavos);
      }
    }
  }
  return valores;
}

/**
 * Confere o `valor_escrito_pelo_dono` que o modelo mandou contra as mensagens do dono deste turno
 * (as pendentes, que só o backend conhece). Devolve os centavos ou a recusa fechada.
 */
export function conferirValorDoDono(
  valorDoModelo: string,
  mensagensDoDono: readonly string[],
): ResultadoValorDoDono {
  const lido = lerPreco(numeroDoModelo(valorDoModelo));
  if (!lido.ok) {
    if (lido.motivo === "vazio") {
      return { ok: false, motivo: "valor_nao_escrito" };
    }
    return { ok: false, motivo: lido.motivo === "grande" ? "valor_alto" : "valor_ilegivel" };
  }
  if (lido.centavos === 0) {
    return { ok: false, motivo: "valor_zero" };
  }
  if (lido.centavos > VALOR_ORCAMENTO_MAX_CENTAVOS) {
    return { ok: false, motivo: "valor_alto" };
  }
  if (!valoresEscritosPeloDono(mensagensDoDono).has(lido.centavos)) {
    return { ok: false, motivo: "valor_nao_escrito" };
  }
  return { ok: true, centavos: lido.centavos };
}
