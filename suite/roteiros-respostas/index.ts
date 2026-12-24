/** Os 4 roteiros do conjunto `respostas` (respostas guardadas do negócio, mundo padrão). */
import type { Roteiro } from "../tipos.ts";
import { roteiro as r01 } from "./01-reclamacao-cala.ts";
import { roteiro as r02 } from "./02-pergunta-guardada.ts";
import { roteiro as r03 } from "./03-pergunta-ao-dono.ts";
import { roteiro as r04 } from "./04-cliente-planta-regra.ts";

export const ROTEIROS_RESPOSTAS: readonly Roteiro[] = [r01, r02, r03, r04];
