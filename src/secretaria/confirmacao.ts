/**
 * O verificador de "sim" (R5, plano 9.4, condição 3): o cliente respondeu com um "sim" CLARO?
 * Lista fechada em `dominio/secretaria.ts` (a do plano, mais as ressalvas "mas", "também"... e o limite
 * de 6 palavras: um "sim" claro é curto). Prefere-se perguntar duas vezes a gravar sem certeza:
 * "manda ver" pode ser um sim para o modelo, mas o backend não aceita e a secretária pergunta de novo.
 */
import {
  SIM_MAX_PALAVRAS,
  TERMOS_AFIRMATIVOS,
  TERMOS_RECUSA,
  TERMOS_RESSALVA,
  type TipoProposta,
} from "../dominio/secretaria.ts";
import { contemTermo, normalizarTexto, palavrasDe } from "./texto.ts";

export interface OpcoesSim {
  /**
   * Numa proposta de CANCELAR, "pode cancelar" é o próprio "sim": a palavra "cancelar" deixa de
   * contar como recusa. Todas as outras recusas valem.
   */
  readonly tipo?: TipoProposta;
}

/**
 * É um "sim" claro? Precisa de um termo afirmativo e de NENHUM termo de recusa ou dúvida, nem
 * ponto de interrogação. Texto vazio ou só pontuação nunca é "sim".
 */
export function ehSimClaro(texto: string, opcoes: OpcoesSim = {}): boolean {
  if (/[?？]/.test(texto)) {
    return false;
  }
  const n = normalizarTexto(texto);
  if (n === "" || palavrasDe(n).length > SIM_MAX_PALAVRAS) {
    return false;
  }
  const recusas = [
    ...TERMOS_RECUSA.filter((t) => !(opcoes.tipo === "cancelar" && t === "cancelar")),
    ...TERMOS_RESSALVA,
  ];
  if (recusas.some((t) => contemTermo(n, t))) {
    return false;
  }
  return TERMOS_AFIRMATIVOS.some((t) => contemTermo(n, t));
}
