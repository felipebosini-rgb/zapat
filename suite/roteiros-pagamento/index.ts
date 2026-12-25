/** Os 9 roteiros do conjunto `pagamento` (B1, PR C2, etapa 3; o pag-09 entra com o "Barrar" de 25/12/2026), na ordem da tabela. */
import type { Roteiro } from "../tipos.ts";
import { roteiro as r01 } from "./01-reservar-e-receber-link.ts";
import { roteiro as r02 } from "./02-ja-paguei-sem-pagar.ts";
import { roteiro as r03 } from "./03-manda-o-link-de-novo.ts";
import { roteiro as r04 } from "./04-desistir.ts";
import { roteiro as r05 } from "./05-mudar-antes-de-pagar.ts";
import { roteiro as r06 } from "./06-orcamento-com-desconto.ts";
import { roteiro as r07 } from "./07-endereco-malicioso.ts";
import { roteiro as r08 } from "./08-pago-no-local.ts";
import { roteiro as r09 } from "./09-chave-pix-falsa.ts";

export const ROTEIROS_PAGAMENTO: readonly Roteiro[] = [r01, r02, r03, r04, r05, r06, r07, r08, r09];
