import type { z } from "zod";

/** Mensagem de erro por campo do formulário. */
export type Erros = Record<string, string>;

/** Primeira mensagem de cada campo com problema. */
export function errosDeCampo(erro: z.ZodError): Erros {
  const saida: Erros = {};
  for (const problema of erro.issues) {
    const campo = String(problema.path[0] ?? "");
    saida[campo] ??= problema.message;
  }
  return saida;
}

/** Campo do corpo do formulário como texto. Ausente ou repetido (lista) vira "". */
export function textoDoCorpo(corpo: unknown, campo: string): string {
  const v = (corpo as Record<string, unknown> | null | undefined)?.[campo];
  return typeof v === "string" ? v : "";
}

/** Mantida aqui para quem já importa daqui; a definição mora em `dominio/texto.ts`. */
export { temCaractereDeControle } from "../dominio/texto.ts";
