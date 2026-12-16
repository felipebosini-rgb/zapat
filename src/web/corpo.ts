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

/**
 * Tem caractere de controle (invisível, que não é texto)? `permitirQuebra` deixa passar a quebra
 * de linha (campos de várias linhas).
 */
export function temCaractereDeControle(texto: string, permitirQuebra = false): boolean {
  for (const c of texto) {
    const codigo = c.codePointAt(0) ?? 0;
    const controle = codigo < 0x20 || (codigo >= 0x7f && codigo <= 0x9f);
    if (controle && !(permitirQuebra && (codigo === 0x0a || codigo === 0x0d))) {
      return true;
    }
  }
  return false;
}
