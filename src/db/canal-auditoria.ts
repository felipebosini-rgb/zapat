import { AsyncLocalStorage } from "node:async_hooks";

/**
 * O canal da auditoria (fatia 2.1b): por onde a mudança chegou. Hoje só existe `modo_dono`; `NULL`
 * na tabela (sem canal no contexto) é o de sempre: painel, link público e secretária.
 *
 * Por que um contexto e não um parâmetro: as funções do painel (`marcar`, `criarBloqueio`,
 * `aprovarOrcamento`, `liberarConversa`...) abrem as próprias transações; passar o canal por
 * parâmetro mudaria a assinatura de várias delas. Com `AsyncLocalStorage`, quem executa a ação do
 * dono embrulha a chamada em `comCanalDeAuditoria("modo_dono", ...)` e `comEmpresa` (que já abre
 * toda transação) grava `app.canal` na transação, lida por `app.auditar()`.
 *
 * O contexto vale só para a cadeia assíncrona de `fn` (cada chamada tem o seu): duas ações
 * simultâneas, uma pelo Modo Dono e outra pelo painel, não trocam os canais. Só o valor fechado
 * `modo_dono` existe; qualquer outro é erro de programação (`RangeError`).
 */

export const CANAIS_DE_AUDITORIA = ["modo_dono"] as const;
export type CanalDeAuditoria = (typeof CANAIS_DE_AUDITORIA)[number];

const armazenamento = new AsyncLocalStorage<CanalDeAuditoria>();

/** O valor é um dos canais fechados? */
export function ehCanalDeAuditoria(valor: unknown): valor is CanalDeAuditoria {
  return typeof valor === "string" && (CANAIS_DE_AUDITORIA as readonly string[]).includes(valor);
}

/** Roda `fn` com o canal da auditoria definido: toda transação aberta por `comEmpresa` dentro dela o leva. */
export function comCanalDeAuditoria<T>(canal: CanalDeAuditoria, fn: () => Promise<T>): Promise<T> {
  if (!ehCanalDeAuditoria(canal)) {
    throw new RangeError("canal de auditoria desconhecido");
  }
  return armazenamento.run(canal, fn);
}

/** O canal do contexto atual, ou `undefined` (o de sempre). */
export function canalDeAuditoriaAtual(): CanalDeAuditoria | undefined {
  return armazenamento.getStore();
}
