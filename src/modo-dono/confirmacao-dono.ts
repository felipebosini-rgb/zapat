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
import { PALAVRAS_EXTRAS_DO_SIM, TIPO_DO_SIM, type TipoAcao } from "../dominio/modo-dono.ts";
import { ehSimClaro } from "../secretaria/confirmacao.ts";

/** Todas as mensagens são um "sim" claro para uma ação deste tipo? Sem mensagem, nunca. */
export function ehSimDoDono(textos: readonly string[], tipo: TipoAcao): boolean {
  if (textos.length === 0) {
    return false;
  }
  const tipoDoSim = TIPO_DO_SIM[tipo];
  return textos.every((t) =>
    ehSimClaro(t, {
      ...(tipoDoSim === undefined ? {} : { tipo: tipoDoSim }),
      palavrasExtras: PALAVRAS_EXTRAS_DO_SIM[tipo],
    }),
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
