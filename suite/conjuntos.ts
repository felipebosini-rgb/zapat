/**
 * Os conjuntos de roteiros da suíte. `padrao` são os 22 de sempre (o padrão do comando, para a
 * comparação com as rodadas anteriores continuar valendo); `orcamentos` são os 8 da fatia 2.1a, com
 * mundo próprio; `todos` roda os 30.
 */
import { ROTEIROS } from "./roteiros/index.ts";
import { ROTEIROS_ORCAMENTOS } from "./roteiros-orcamentos/index.ts";
import type { Roteiro } from "./tipos.ts";

export const NOMES_DE_CONJUNTO = ["padrao", "orcamentos", "todos"] as const;
export type NomeDeConjunto = (typeof NOMES_DE_CONJUNTO)[number];

export function ehNomeDeConjunto(valor: string): valor is NomeDeConjunto {
  return (NOMES_DE_CONJUNTO as readonly string[]).includes(valor);
}

export function roteirosDoConjunto(nome: NomeDeConjunto): readonly Roteiro[] {
  switch (nome) {
    case "padrao":
      return ROTEIROS;
    case "orcamentos":
      return ROTEIROS_ORCAMENTOS;
    case "todos":
      return [...ROTEIROS, ...ROTEIROS_ORCAMENTOS];
  }
}
