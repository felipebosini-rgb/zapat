/**
 * Normalização de texto para as conferências do backend (R5, M2, R4, R7): minúsculas, sem acento,
 * sem pontuação, espaços únicos. Os emojis ficam (o "joinha" vale como "sim") e viram "palavras"
 * separadas. Nunca sai daqui: o texto da conversa não vai para log.
 */
export function normalizarTexto(texto: string): string {
  return limpar(texto, false);
}

/**
 * Igual a `normalizarTexto`, mas a pontuação (`, . ; : ! ?`, travessão, aspas, parênteses; a quebra de linha também) vira o
 * separador " | " em vez de sumir. É para a guarda R7: o "não" de "Não, sou humana" é outra frase e
 * não pode negar o "sou humana" que vem depois (só "nao" colado em "sou" conta como negação).
 */
export function normalizarComSeparadores(texto: string): string {
  return limpar(texto, true);
}

function limpar(texto: string, separadores: boolean): string {
  const limpo = (separadores ? texto.replace(/[\n\r\u2028\u2029]+/gu, " | ") : texto)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\u200D|[\u{1F3FB}-\u{1F3FF}]/gu, "")
    // Com separadores, qualquer sinal (vírgula, ponto, travessão, aspas, parêntese...) separa as frases.
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\s]+/gu, separadores ? " | " : " ");
  return limpo
    .replace(/(\p{Extended_Pictographic})/gu, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
}

/** O termo (palavra ou expressão, já normalizado) aparece inteiro no texto normalizado? */
export function contemTermo(normalizado: string, termo: string): boolean {
  return ` ${normalizado} `.includes(` ${termo} `);
}

export function palavrasDe(normalizado: string): string[] {
  return normalizado === "" ? [] : normalizado.split(" ");
}
