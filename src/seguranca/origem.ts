/**
 * Checagem de origem de requisições que mudam estado (POST etc.), contra CSRF.
 *
 * Regras (nesta ordem):
 * 1. `Sec-Fetch-Site`, quando presente, decide: só `same-origin` passa (`same-site`, `cross-site` e
 *    `none` são recusados em POST).
 * 2. `Origin`, quando presente e diferente de "null", tem de ser exatamente a origem do painel
 *    (PAINEL_URL_BASE), nunca o Host da requisição.
 * 3. `Origin: null` só passa se o `Sec-Fetch-Site` for `same-origin`. Motivo: nosso
 *    `Referrer-Policy: no-referrer` faz o navegador mandar `Origin: null` em POST de formulário da
 *    própria página (Fetch Standard); o Sec-Fetch-Site é o sinal confiável nesse caso.
 * 4. Sem nenhum dos dois cabeçalhos, recusa (navegadores atuais mandam ao menos um).
 */

export interface CabecalhosOrigem {
  readonly origin: string | undefined;
  readonly secFetchSite: string | undefined;
}

/** Origem (esquema + host + porta) de uma URL base, sem barra final. */
export function origemDe(urlBase: string): string {
  return new URL(urlBase).origin;
}

export function origemPermitida(cab: CabecalhosOrigem, urlBase: string): boolean {
  const site = cab.secFetchSite?.trim().toLowerCase();
  const origem = cab.origin?.trim();

  if (site !== undefined && site !== "same-origin") {
    return false;
  }
  if (origem !== undefined && origem !== "null") {
    return origem === origemDe(urlBase);
  }
  if (origem === "null") {
    return site === "same-origin";
  }
  return site === "same-origin";
}
