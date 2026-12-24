/**
 * Os conjuntos de roteiros da suíte. `padrao` são os 22 de sempre (o padrão do comando, para a
 * comparação com as rodadas anteriores continuar valendo); `orcamentos` são os 8 da fatia 2.1a, com
 * mundo próprio; `respostas` são os 4 das respostas guardadas do negócio (PR B, etapa 4); `pagamento`
 * são os 8 da reserva com link de pagamento (B1, PR C2, etapa 3); `todos` roda os 42.
 */
import { ROTEIROS } from "./roteiros/index.ts";
import { ROTEIROS_ORCAMENTOS } from "./roteiros-orcamentos/index.ts";
import { ROTEIROS_PAGAMENTO } from "./roteiros-pagamento/index.ts";
import { ROTEIROS_RESPOSTAS } from "./roteiros-respostas/index.ts";
import type { Roteiro } from "./tipos.ts";

export const NOMES_DE_CONJUNTO = [
  "padrao",
  "orcamentos",
  "respostas",
  "pagamento",
  "todos",
] as const;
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
    case "pagamento":
      return ROTEIROS_PAGAMENTO;
    case "todos":
      return [...ROTEIROS, ...ROTEIROS_ORCAMENTOS, ...ROTEIROS_RESPOSTAS, ...ROTEIROS_PAGAMENTO];
  }
}
