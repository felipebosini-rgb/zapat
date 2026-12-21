/**
 * A guarda de saída do dono (plano 9.4). As guardas do cliente (R4 e R7) não se aplicam: o dono pode
 * ver preços e sabe que fala com a secretária. Existe UMA guarda nova, pequena: "afirma que gravou".
 *
 * Quem diz "pronto" é sempre o texto fixo do sistema, depois do "sim" do dono. Se o modelo escrever
 * que bloqueou, marcou, cancelou, aprovou ou liberou (primeira pessoa do passado, ou "já está
 * bloqueado" ligado a uma ação), a resposta é barrada: o laço devolve um aviso ao modelo, pede uma
 * reescrita e, na segunda vez, entrega um texto fixo. O resto do texto passa, cortado no tamanho
 * máximo de resposta. A lista de termos está em `dominio/modo-dono.ts`.
 */
import {
  PREFIXOS_DE_NEGACAO,
  TERMOS_AFIRMA_GRAVOU,
  TERMOS_VERBO_PRIMEIRA_PESSOA,
} from "../dominio/modo-dono.ts";
import { cortarResposta } from "../secretaria/guardas-saida.ts";
import { normalizarComSeparadores, normalizarTexto } from "../secretaria/texto.ts";

export type ResultadoGuardaDono =
  | { readonly ok: true; readonly texto: string; readonly cortado: boolean }
  /** `termo` é da lista fechada (nunca um pedaço do texto da conversa): pode ir ao log e à suíte. */
  | { readonly ok: false; readonly termo: string };

/** Quantas vezes `alvo` (com espaço em volta) aparece em `padrao`, sem sobrepor. */
function contarOcorrencias(padrao: string, alvo: string): number {
  let n = 0;
  for (let i = padrao.indexOf(alvo); i !== -1; i = padrao.indexOf(alvo, i + 1)) n++;
  return n;
}

/**
 * Um termo afirma quando ALGUMA ocorrência dele afirma. Só os verbos de primeira pessoa do passado
 * (`TERMOS_VERBO_PRIMEIRA_PESSOA`) podem ser negados, e só quando o "não" (ou "ainda não") vem colado
 * no verbo: a negação é procurada no texto com separadores (`separado`), onde a pontuação vira " | ".
 * Assim "Não, marquei." e "Não! Cancelei." não contam como negação, porque o sinal separa as frases.
 * Os demais termos, como "já está marcado", afirmam sempre: "Não, já está marcado." responde à
 * pergunta e diz que gravou. A conta vê cada ocorrência, não só a primeira.
 *
 * Termo de verbo quebrado por pontuação ("Enviei. O valor") aparece no texto normal, mas não no
 * separado: não dá para ver a negação, então conta como afirmação (conservador). Por isso a conta
 * compara as ocorrências dos dois textos.
 */
function afirmaSemNegacao(normalizado: string, separado: string, termo: string): boolean {
  const alvo = ` ${termo} `;
  if (!TERMOS_VERBO_PRIMEIRA_PESSOA.includes(termo)) {
    return ` ${normalizado} `.includes(alvo);
  }
  const padrao = ` ${separado} `;
  if (contarOcorrencias(` ${normalizado} `, alvo) > contarOcorrencias(padrao, alvo)) {
    return true;
  }
  for (let i = padrao.indexOf(alvo); i !== -1; i = padrao.indexOf(alvo, i + 1)) {
    // `antes` termina com o espaço que separa a palavra anterior do termo.
    const antes = padrao.slice(0, i + 1);
    if (!PREFIXOS_DE_NEGACAO.some((p) => antes.endsWith(` ${p} `))) {
      return true;
    }
  }
  return false;
}

/** O primeiro termo da lista que o texto afirma (sem negação), ou `null`. */
export function termoQueAfirmaGravou(texto: string): string | null {
  const n = normalizarTexto(texto);
  const s = normalizarComSeparadores(texto);
  return TERMOS_AFIRMA_GRAVOU.find((t) => afirmaSemNegacao(n, s, t)) ?? null;
}

/** Barra "afirma que gravou"; o resto passa, cortado no tamanho máximo. */
export function aplicarGuardaDono(texto: string): ResultadoGuardaDono {
  const termo = termoQueAfirmaGravou(texto);
  if (termo !== null) {
    return { ok: false, termo };
  }
  const cortado = cortarResposta(texto);
  return { ok: true, texto: cortado, cortado: cortado !== texto };
}
