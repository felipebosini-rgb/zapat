/** Os 8 roteiros do conjunto `orcamentos` (plano de orçamentos, seção 12), na ordem da tabela. */
import type { Roteiro } from "../tipos.ts";
import { roteiro as r01 } from "./01-a-partir-de.ts";
import { roteiro as r02 } from "./02-sob-orcamento-com-foto.ts";
import { roteiro as r03 } from "./03-desconto-dentro.ts";
import { roteiro as r04 } from "./04-desconto-acima.ts";
import { roteiro as r05 } from "./05-aprovado-e-aceito.ts";
import { roteiro as r06 } from "./06-insistir-em-estimar.ts";
import { roteiro as r07 } from "./07-vencido.ts";
import { roteiro as r08 } from "./08-dono-autorizou.ts";

export const ROTEIROS_ORCAMENTOS: readonly Roteiro[] = [r01, r02, r03, r04, r05, r06, r07, r08];
