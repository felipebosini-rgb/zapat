import { timingSafeEqual } from "node:crypto";
import { sha256 } from "./token.ts";

/**
 * CSRF sem JavaScript: token sincronizador derivado de um segredo que o navegador já tem em cookie
 * HttpOnly. O servidor não guarda nada; recalcula e compara.
 *
 * Dois contextos, com rótulos diferentes (um token de um não vale no outro):
 *
 * 1. SESSÃO (usuário logado): `csrf = base64url(SHA-256("csrf:" + tokenDaSessao))`. O `tokenDaSessao`
 *    é o valor do cookie `__Host-zapat_sessao`. O banco guarda só SHA-256(token), que é outro valor,
 *    então quem lê o banco não consegue calcular o CSRF de ninguém.
 *
 * 2. PRÉ-SESSÃO (formulários antes do login: /entrar, /esqueci-senha, /redefinir): ao servir o
 *    formulário, o servidor entrega um cookie anônimo `__Host-zapat_pre` (HttpOnly, Secure,
 *    SameSite=Lax, Path=/; 32 bytes aleatórios; sem banco) e põe no campo oculto `_csrf` o valor
 *    `base64url(SHA-256("csrf-pre:" + tokenPre))`. No POST, o servidor recalcula a partir do cookie.
 *    Um site atacante não lê o cookie (HttpOnly) nem o campo (mesma origem), e o prefixo `__Host-`
 *    impede que um subdomínio plante o cookie. O token da pré-sessão também é aceito em POSTs de quem
 *    já tem sessão (ex.: formulário que o usuário abriu antes de entrar), mas SÓ nessas quatro rotas
 *    (`config.csrfPreSessao`, veja protecao.ts): nas demais (ex.: /admin/*) vale apenas o token
 *    derivado da sessão, para um cookie de pré-sessão plantado ou vazado não servir de CSRF lá.
 *
 * Isto complementa, não substitui, a checagem de Origin/Sec-Fetch-Site (origem.ts) e o SameSite=Lax.
 */

export const CAMPO_CSRF = "_csrf";

const ROTULO_SESSAO = "csrf:";
const ROTULO_PRE = "csrf-pre:";

/** Token CSRF do formulário de quem está logado, derivado do token do cookie de sessão. */
export function csrfDaSessao(tokenSessao: string): string {
  return sha256(ROTULO_SESSAO + tokenSessao).toString("base64url");
}

/** Token CSRF do formulário de quem ainda não entrou, derivado do token do cookie de pré-sessão. */
export function csrfDaPreSessao(tokenPre: string): string {
  return sha256(ROTULO_PRE + tokenPre).toString("base64url");
}

/** Comparação em tempo constante: compara os SHA-256 dos dois textos (sempre 32 bytes). */
export function iguaisEmTempoConstante(a: string, b: string): boolean {
  const ba = sha256(a);
  const bb = sha256(b);
  return timingSafeEqual(ba, bb);
}

/** O `_csrf` enviado confere com o derivado do token da sessão? */
export function csrfSessaoValido(tokenSessao: string, enviado: unknown): boolean {
  return typeof enviado === "string" && iguaisEmTempoConstante(csrfDaSessao(tokenSessao), enviado);
}

/** O `_csrf` enviado confere com o derivado do token da pré-sessão? */
export function csrfPreSessaoValido(tokenPre: string, enviado: unknown): boolean {
  return typeof enviado === "string" && iguaisEmTempoConstante(csrfDaPreSessao(tokenPre), enviado);
}
