/**
 * O verificador de "sim" (R5, plano 9.4, condição 3): o cliente respondeu com um "sim" CLARO?
 * Lista fechada em `dominio/secretaria.ts`: TODAS as palavras da mensagem precisam ser afirmativos
 * (os do plano) ou conectores e cortesias ("por favor", "obrigado"); com qualquer outra palavra
 * ("ok, qual o endereço", "sim pera", "isso errado") não é um "sim". Valem ainda as recusas, as
 * ressalvas "mas", "também"... e o limite de 6 palavras. Prefere-se perguntar duas vezes a gravar
 * sem certeza: "manda ver" pode ser um sim para o modelo, mas o backend não aceita.
 */
import {
  SIM_MAX_PALAVRAS,
  TERMOS_AFIRMATIVOS,
  TERMOS_CONECTORES,
  TERMOS_RECUSA,
  TERMOS_RESSALVA,
  type TipoProposta,
} from "../dominio/secretaria.ts";
import { contemTermo, normalizarTexto, palavrasDe } from "./texto.ts";

/** As palavras (e emojis) que um "sim" claro pode ter: as dos afirmativos e as dos conectores. */
const PALAVRAS_DO_SIM: ReadonlySet<string> = new Set([
  ...TERMOS_AFIRMATIVOS.flatMap((t) => palavrasDe(normalizarTexto(t))),
  ...TERMOS_CONECTORES,
]);

export interface OpcoesSim {
  /**
   * Numa proposta de CANCELAR, "pode cancelar" é o próprio "sim": a palavra "cancelar" deixa de
   * contar como recusa. Todas as outras recusas valem.
   */
  readonly tipo?: TipoProposta;
  /**
   * Palavras a mais que valem como "sim" SÓ nesta chamada (o aceite de um orçamento: "aceito", "aceita",
   * "topo"). Contam como afirmativas e como palavras permitidas; as recusas e ressalvas continuam
   * valendo ("não aceito", "aceito, mas..." nunca são "sim"). Sem elas, tudo como sempre foi.
   */
  readonly palavrasExtras?: readonly string[];
}

/**
 * É um "sim" claro? Precisa de um termo afirmativo, só de palavras da lista fechada e de NENHUM
 * termo de recusa ou dúvida, nem ponto de interrogação. Texto vazio ou só pontuação nunca é "sim".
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
  // Numa proposta de CANCELAR, "pode cancelar" é o sim: "cancelar" também é uma palavra permitida.
  // "remarcar" só vale numa proposta de remarcar e "marca" numa de marcar: "quero remarcar" numa
  // proposta de cancelar não é sim.
  const extra =
    opcoes.tipo === "cancelar"
      ? ["cancelar"]
      : opcoes.tipo === "remarcar"
        ? ["remarcar"]
        : opcoes.tipo === "marcar"
          ? ["marca"]
          : [];
  const extras = (opcoes.palavrasExtras ?? []).flatMap((p) => palavrasDe(normalizarTexto(p)));
  const permitidas =
    extra.length > 0 || extras.length > 0
      ? new Set([...PALAVRAS_DO_SIM, ...extra, ...extras])
      : PALAVRAS_DO_SIM;
  if (!palavrasDe(n).every((p) => permitidas.has(p))) {
    return false;
  }
  return TERMOS_AFIRMATIVOS.some((t) => contemTermo(n, t)) || extras.some((t) => contemTermo(n, t));
}
