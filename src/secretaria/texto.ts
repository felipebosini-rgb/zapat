/**
 * Normalização de texto para as conferências do backend (R5, M2, R4, R7): minúsculas, sem acento,
 * sem pontuação, espaços únicos. Os emojis ficam (o "joinha" vale como "sim") e viram "palavras"
 * separadas. Nunca sai daqui: o texto da conversa não vai para log.
 */
export function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\u200D|[\u{1F3FB}-\u{1F3FF}]/gu, "")
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\s]/gu, " ")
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
