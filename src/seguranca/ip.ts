import { isIP } from "node:net";

/**
 * IP do cliente pronto para ir ao banco (coluna `inet`), ou `null` se não for um IP válido.
 *
 * `req.ip` pode vir de `X-Forwarded-For` (TRUST_PROXY) e, com proxy mal configurado ou cabeçalho
 * forjado, não ser um IP: o valor cru num parâmetro `inet` daria erro 500. Aqui, o que não for
 * IPv4 ou IPv6 sem zona (`fe80::1%eth0` o PostgreSQL recusa) é tratado como AUSENTE, e ausente
 * falha fechado nos limites (login bloqueado, redefinição não processada).
 */
export function normalizarIp(valor: unknown): string | null {
  if (typeof valor !== "string") {
    return null;
  }
  const v = valor.trim();
  if (v === "" || v.length > 45 || v.includes("%")) {
    return null;
  }
  return isIP(v) === 0 ? null : v;
}
