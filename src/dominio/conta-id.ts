declare const marca: unique symbol;

/** Identificador de conta (UUID), já validado. Só se obtém via parseContaId. */
export type ContaId = string & { readonly [marca]: "ContaId" };

// UUID com versão 1 a 8 e variante RFC 9562. Não aceita nil nem max.
const FORMATO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ContaIdInvalidoError extends Error {
  constructor() {
    super("ContaId inválido: esperado um UUID");
    this.name = "ContaIdInvalidoError";
  }
}

export function ehContaId(valor: unknown): valor is ContaId {
  return typeof valor === "string" && FORMATO_UUID.test(valor) && valor === valor.toLowerCase();
}

/** Valida e normaliza (minúsculas). Lança ContaIdInvalidoError se não for UUID. */
export function parseContaId(valor: unknown): ContaId {
  if (typeof valor !== "string" || !FORMATO_UUID.test(valor)) {
    throw new ContaIdInvalidoError();
  }
  return valor.toLowerCase() as ContaId;
}
