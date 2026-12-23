/**
 * Respostas guardadas (PR A de "responda assim sempre"): as regras puras, sem banco e sem modelo. A
 * secretária do cliente também importa daqui, por isso este arquivo só importa `dominio/*`.
 *
 * A lista tem até 4.000 letras somadas (pontos de código) no formato de `formatarRespostas`, que é o
 * MESMO que a função `app.tamanho_das_respostas()` do banco conta (migração 20270112000001). O teste
 * compara os dois, com acento, quebra de linha e emoji.
 */
import { lerTextoObrigatorio } from "./agenda.ts";

export const RESPOSTA_PERGUNTA_MAX = 200;
export const RESPOSTA_TEXTO_MAX = 600;
export const RESPOSTAS_TOTAL_MAX = 4000;
export const PERGUNTAS_ESPERANDO_MAX = 3;

export interface TextoDaResposta {
  readonly pergunta: string;
  readonly texto: string;
}

/**
 * Lê um texto de até `limite` LETRAS (pontos de código, como o banco conta). `lerTextoObrigatorio`
 * conta unidades UTF-16 (um emoji conta 2), então a leitura aceita até o dobro e a conta de letras
 * é feita depois. Nenhum ponto de código passa de 2 unidades, então o dobro não recusa texto válido.
 */
function lerTextoPorLetras(valor: string, limite: number, multilinha: boolean): string | null {
  const t = lerTextoObrigatorio(valor, limite * 2, multilinha);
  return t !== null && [...t].length <= limite ? t : null;
}

/** A pergunta guardada: uma linha só, de 1 a 200 letras, sem espaço nas pontas. `null` = inválida. */
export function lerPerguntaDaResposta(v: unknown): string | null {
  if (typeof v !== "string") {
    return null;
  }
  return lerTextoPorLetras(v, RESPOSTA_PERGUNTA_MAX, false);
}

/**
 * O texto guardado: quebras de linha são aceitas (`\r\n` e `\r` viram `\n`), até 600 letras. `null` =
 * inválido.
 */
export function lerTextoDaResposta(v: unknown): string | null {
  if (typeof v !== "string") {
    return null;
  }
  return lerTextoPorLetras(v.replace(/\r\n|\r/gu, "\n"), RESPOSTA_TEXTO_MAX, true);
}

/** Valor escrito no texto (R$, reais, porcentagem)? Número de endereço e de telefone passa (D49). */
export function textoTemValor(texto: string): boolean {
  // M2 (rodada 2): número com vírgula e duas casas ("50,00") também é valor; "Rua X, 123" não.
  return /R\$\s*\d|\d\s*(?:reais|real)(?!\p{L})|\d\s*%|\d\s*por\s*cento|\d\s*porcento|\d,\d{2}(?!\d)/iu.test(
    texto,
  );
}

/** O bloco que a secretária lê: uma entrada por resposta, na ordem dada. Lista vazia = "". */
export function formatarRespostas(rs: readonly TextoDaResposta[]): string {
  return rs.map((r) => `- Pergunta: ${r.pergunta}\n  Resposta: ${r.texto}\n`).join("");
}

/** Quantas letras (pontos de código) o bloco ocupa. Igual a `app.tamanho_das_respostas()`. */
export function tamanhoDasRespostas(rs: readonly TextoDaResposta[]): number {
  return [...formatarRespostas(rs)].length;
}

/** A frase que o cliente recebe quando a resposta vem do dono. */
export function textoParaCliente(pergunta: string, texto: string): string {
  return `Sobre a sua pergunta "${pergunta}": ${texto}`;
}

/**
 * A pergunta comparada com ela mesma: sem acento, minúsculas, cada sequência de caracteres que não
 * são letra nem número vira um espaço, e sem espaço nas pontas. Só serve para achar a pergunta repetida
 * do MESMO telefone.
 */
export function perguntaNormalizada(p: string): string {
  return p
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Parece contato (e-mail, telefone, CPF, CNPJ)? E-mail: `algo@algo.algo`. Ou 8 ou mais algarismos,
 * com até 3 separadores (espaço, ponto, hífen, barra ou parênteses) entre um e outro. Antes da conta,
 * NFKC (algarismo de largura total vira algarismo comum) e os traços que não são o hífen comum (U+2010
 * a U+2015 e o sinal de menos, U+2212) viram hífen: número colado de site ou de agenda (achado 6).
 * Limite conhecido: data com ano ("24/12/2026") é recusada.
 */
export function temContato(t: string): boolean {
  const n = t.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu, "-");
  return /\S+@\S+\.\S+/u.test(n) || /\d(?:[\s.\-/()]{0,3}\d){7,}/u.test(n);
}
