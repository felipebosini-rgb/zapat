declare const marca: unique symbol;

/** Identificador de empresa (UUID), já validado. Só se obtém via parseEmpresaId. */
export type EmpresaId = string & { readonly [marca]: "EmpresaId" };

// UUID com versão 1 a 8 e variante RFC 9562. Não aceita nil nem max.
const FORMATO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class EmpresaIdInvalidoError extends Error {
  constructor() {
    super("EmpresaId inválido: esperado um UUID");
    this.name = "EmpresaIdInvalidoError";
  }
}

export function ehEmpresaId(valor: unknown): valor is EmpresaId {
  return typeof valor === "string" && FORMATO_UUID.test(valor) && valor === valor.toLowerCase();
}

/** Valida e normaliza (minúsculas). Lança EmpresaIdInvalidoError se não for UUID. */
export function parseEmpresaId(valor: unknown): EmpresaId {
  if (typeof valor !== "string" || !FORMATO_UUID.test(valor)) {
    throw new EmpresaIdInvalidoError();
  }
  return valor.toLowerCase() as EmpresaId;
}
