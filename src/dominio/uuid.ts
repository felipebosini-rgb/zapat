// UUID com versão 1 a 8 e variante RFC 9562 (igual ao de EmpresaId e ContaId).
const FORMATO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Texto em forma de UUID? Devolve em minúsculas, ou null. Para ids vindos da URL. */
export function lerUuid(valor: unknown): string | null {
  return typeof valor === "string" && FORMATO_UUID.test(valor) ? valor.toLowerCase() : null;
}
