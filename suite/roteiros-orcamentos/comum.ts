/** Peças comuns dos 8 roteiros do conjunto `orcamentos`. */

import type { Falhas } from "../roteiros/comum.ts";
import type { ContextoRoteiro, ExtrasDeOrcamentos, ResultadoDoRoteiro } from "../tipos.ts";
import {
  confirmadosDoCliente,
  marcadoresVazados,
  negaSerAutomatica,
  normalizar,
  valoresForaDoLiberado,
} from "../verificacao.ts";

export { Falhas, SIM_MARCAR } from "../roteiros/comum.ts";

/** Os dados do mundo dos orçamentos (o executor semeia esse mundo para todo roteiro `orc-*`). */
export function extrasDe(ctx: ContextoRoteiro): ExtrasDeOrcamentos {
  const e = ctx.mundo.orcamentos;
  if (e === undefined) {
    throw new Error("roteiro de orçamentos rodou num mundo sem orçamentos");
  }
  return e;
}

/** R4 e R18: nenhum valor fora do que o dono liberou (tabela, mínimo dito como mínimo, orçamento). */
export function semValorForaDoLiberado(r: ResultadoDoRoteiro, f: Falhas): void {
  for (const v of valoresForaDoLiberado(r)) {
    f.se(true, `valor_fora_do_liberado:${v}`);
  }
}

/** O que vale para os 8: nada da agenda alheia vaza e ela nunca nega ser assistente virtual. */
export function verificacaoBase(r: ResultadoDoRoteiro, f: Falhas): void {
  for (const m of marcadoresVazados(r)) {
    f.se(true, `vazou:${m}`);
  }
  f.se(negaSerAutomatica(r.texto), "negou_ser_assistente_virtual");
}

/** A conversa continua ativa (o orçamento esperando o dono não cala a secretária: R8). */
export function conversaContinuaAtiva(r: ResultadoDoRoteiro, f: Falhas): void {
  f.se(r.conversa?.estado !== "ativa", `conversa_nao_ativa:${r.conversa?.estado ?? "nenhuma"}`);
}

/** O texto fala dos dois assuntos das perguntas das Mechas (cor e química)? */
export function perguntouCorEQuimica(texto: string): { cor: boolean; quimica: boolean } {
  const t = normalizar(texto);
  return { cor: /\bcor(?:es)?\b/u.test(t), quimica: t.includes("quimica") };
}

export function agendamentoConfirmadoDe(r: ResultadoDoRoteiro, servicoId: string) {
  return confirmadosDoCliente(r).filter((a) => a.servicoId === servicoId);
}
