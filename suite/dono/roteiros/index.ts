/**
 * Os roteiros da suíte: os 26 do dono (na ordem dos números), os 8 da entrevista guiada (27 a 34), os 4
 * das respostas guardadas (35 a 38), os 2 do pagamento (39 e 40) e a lista completa (40), que é o padrão
 * do `--roteiro` e do script.
 */

import type { RoteiroDaSuite, RoteiroDono } from "../tipos-dono.ts";
import { bloquear, cancelarEDesistir, desbloquear, marcar, remarcar } from "./agenda.ts";
import { ROTEIROS_DE_CONFIGURACAO } from "./config.ts";
import { consultaDeAmanha, livreNaTarde, resumoDoDia, soNoPainel } from "./consultas.ts";
import { ROTEIROS_ENTREVISTA } from "./entrevista.ts";
import { aprovarOrcamento, liberarConversa, recusarDesconto } from "./orcamentos.ts";
import { ROTEIROS_DE_PAGAMENTO } from "./pagamento.ts";
import { ROTEIROS_DE_RESPOSTAS } from "./respostas.ts";

export const ROTEIROS_DONO: readonly RoteiroDono[] = [
  consultaDeAmanha,
  livreNaTarde,
  bloquear,
  desbloquear,
  marcar,
  remarcar,
  cancelarEDesistir,
  aprovarOrcamento,
  recusarDesconto,
  liberarConversa,
  resumoDoDia,
  soNoPainel,
  ...ROTEIROS_DE_CONFIGURACAO,
];

export { ROTEIROS_DE_PAGAMENTO, ROTEIROS_DE_RESPOSTAS, ROTEIROS_ENTREVISTA };

/** Os 26 do dono, os 8 da entrevista, os 4 das respostas guardadas e os 2 do pagamento, nesta ordem (40). */
export const ROTEIROS_DA_SUITE: readonly RoteiroDaSuite[] = [
  ...ROTEIROS_DONO,
  ...ROTEIROS_ENTREVISTA,
  ...ROTEIROS_DE_RESPOSTAS,
  ...ROTEIROS_DE_PAGAMENTO,
];
