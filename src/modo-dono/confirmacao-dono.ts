/**
 * O "sim" do dono (R17, plano 7), as conferências que ficam FORA do modelo:
 *
 *  - `ehSimDoDono`: todas as mensagens deste turno são um "sim" claro (`ehSimClaro`, a mesma lista
 *    fechada da R5), com as palavras extras do tipo da ação ("bloqueia" num bloqueio, "aprova" numa
 *    aprovação, "cancela" num cancelamento...). Pergunta, recusa e ressalva ("sim, mas às 15h") não
 *    são "sim";
 *  - `sucedeOResumo`: as mensagens deste turno são as PRIMEIRAS do dono depois do resumo, sem
 *    nenhuma outra do dono no meio (e nenhuma delas é de antes do resumo).
 *
 * A terceira condição (a ação não venceu) é do relógio do banco, conferida pelo laço.
 */
import type { EstruturaDaMensagemDono } from "../db/modo-dono-conversas.ts";
import {
  FRASES_DO_SIM_DA_MUDANCA,
  PALAVRAS_EXTRAS_DO_SIM,
  TIPO_DO_SIM,
  type TipoAcao,
} from "../dominio/modo-dono.ts";
import { type ItemMudanca, TIPOS_MUDANCA } from "../dominio/mudancas.ts";
import { ehSimClaro } from "../secretaria/confirmacao.ts";
import { normalizarTexto } from "../secretaria/texto.ts";

/**
 * Uma mensagem é uma das frases do "sim" das mudanças (D38): sem "?", e igual a uma frase de
 * `FRASES_DO_SIM_DA_MUDANCA` ou a "sim " mais a frase. Por igualdade exata, nunca por trecho.
 */
export function ehFraseDoSimDaMudanca(texto: string): boolean {
  if (/[?？]/.test(texto)) {
    return false;
  }
  const n = normalizarTexto(texto);
  return FRASES_DO_SIM_DA_MUDANCA.some((frase) => n === frase || n === `sim ${frase}`);
}

/**
 * As frases de "sim" de cada direção de `ligar_secretaria` (já normalizadas, sem "sim " antes). "liga"
 * e "ligar" soltos não entram: são o próprio pedido, e um toque duplo confirmaria sem ler o resumo.
 */
const FRASES_DE_LIGAR: Readonly<Record<"ligar" | "desligar", readonly string[]>> = {
  ligar: ["pode ligar"],
  desligar: ["pode desligar"],
};

/**
 * A direção de um resumo de `ligar_secretaria`, pelos itens (`depois.ligada`). `null` sem itens ou
 * com itens de direções misturadas.
 */
function direcaoDaLigacao(
  itens: readonly ItemMudanca[] | null | undefined,
): "ligar" | "desligar" | null {
  if (itens === null || itens === undefined || itens.length === 0) {
    return null;
  }
  if (itens.every((i) => i.alvo === "secretaria" && i.depois.ligada === true)) {
    return "ligar";
  }
  if (itens.every((i) => i.alvo === "secretaria" && i.depois.ligada === false)) {
    return "desligar";
  }
  return null;
}

/** A frase é uma das de `FRASES_DE_LIGAR` da direção, por igualdade exata, sem "?". */
function ehFraseDeLigar(texto: string, direcao: "ligar" | "desligar"): boolean {
  if (/[?？]/.test(texto)) {
    return false;
  }
  const n = normalizarTexto(texto);
  return FRASES_DE_LIGAR[direcao].some((frase) => n === frase || n === `sim ${frase}`);
}

/**
 * Todas as mensagens são um "sim" claro para uma ação deste tipo? Sem mensagem, nunca. Nas
 * mudanças de configuração, cada mensagem também pode ser uma frase de `ehFraseDoSimDaMudanca`
 * (D38); nos outros tipos, só o "sim" claro de sempre. Em `ligar_secretaria`, com os `itens` da
 * ação, valem também as frases da direção do resumo ("pode ligar" num resumo de ligar; "pode
 * desligar" num de desligar). "pode ligar" num resumo de desligar não é sim, e o contrário também não.
 */
export function ehSimDoDono(
  textos: readonly string[],
  tipo: TipoAcao,
  itens?: readonly ItemMudanca[] | null,
): boolean {
  if (textos.length === 0) {
    return false;
  }
  const tipoDoSim = TIPO_DO_SIM[tipo];
  const ehMudanca = (TIPOS_MUDANCA as readonly string[]).includes(tipo);
  const direcao = tipo === "ligar_secretaria" ? direcaoDaLigacao(itens) : null;
  return textos.every(
    (t) =>
      ehSimClaro(t, {
        ...(tipoDoSim === undefined ? {} : { tipo: tipoDoSim }),
        palavrasExtras: PALAVRAS_EXTRAS_DO_SIM[tipo],
      }) ||
      (ehMudanca && ehFraseDoSimDaMudanca(t)) ||
      (direcao !== null && ehFraseDeLigar(t, direcao)),
  );
}

/**
 * As mensagens pendentes são, exatamente, todas as mensagens do dono depois do resumo (`seqResumo`):
 * nenhuma é de antes dele e nenhuma outra do dono (já tratada) ficou no meio.
 */
export function sucedeOResumo(
  estrutura: readonly EstruturaDaMensagemDono[],
  seqResumo: number,
  seqsPendentes: readonly number[],
): boolean {
  if (seqsPendentes.length === 0 || !seqsPendentes.every((s) => s > seqResumo)) {
    return false;
  }
  const doDonoDepois = estrutura
    .filter((m) => m.autor === "dono" && m.seq > seqResumo)
    .map((m) => m.seq);
  return (
    doDonoDepois.length === seqsPendentes.length &&
    doDonoDepois.every((s) => seqsPendentes.includes(s))
  );
}
