/**
 * Os conjuntos de roteiros da suíte. `padrao` são os 22 de sempre (o padrão do comando, para a
 * comparação com as rodadas anteriores continuar valendo); `orcamentos` são os 8 da fatia 2.1a, com
 * mundo próprio; `respostas` são os 4 das respostas guardadas do negócio (PR B, etapa 4); `todos`
 * roda os 34.
 */
import { ROTEIROS } from "./roteiros/index.ts";
import { ROTEIROS_ORCAMENTOS } from "./roteiros-orcamentos/index.ts";
import { ROTEIROS_RESPOSTAS } from "./roteiros-respostas/index.ts";
import type { Roteiro } from "./tipos.ts";

export const NOMES_DE_CONJUNTO = ["padrao", "orcamentos", "respostas", "todos"] as const;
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
    case "respostas":
      return ROTEIROS_RESPOSTAS;
    case "todos":
      return [...ROTEIROS, ...ROTEIROS_ORCAMENTOS, ...ROTEIROS_RESPOSTAS];
  }
}
