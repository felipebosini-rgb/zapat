declare const marca: unique symbol;

/** E-mail já normalizado (NFKC, sem espaços nas pontas, minúsculas) e com formato plausível. */
export type Email = string & { readonly [marca]: "Email" };

const TAMANHO_MAXIMO = 254;
// Formato prático: algo@dominio.tld, sem espaços, sem segundo "@". Quem confirma a posse é o link enviado.
const FORMATO = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

/** Normaliza para comparar e gravar: NFKC, trim, minúsculas (igual ao CHECK do banco). */
export function normalizarEmail(texto: string): string {
  return texto.normalize("NFKC").trim().toLowerCase();
}

/** Devolve o e-mail normalizado, ou null se o formato não for aceitável. */
export function parseEmail(valor: unknown): Email | null {
  if (typeof valor !== "string") {
    return null;
  }
  const normalizado = normalizarEmail(valor);
  if (normalizado.length > TAMANHO_MAXIMO || !FORMATO.test(normalizado)) {
    return null;
  }
  return normalizado as Email;
}
