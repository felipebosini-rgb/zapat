/**
 * Os roteiros da suíte: os 26 do dono (na ordem dos números), os 8 da entrevista guiada (27 a 34) e a
 * lista completa (34), que é o padrão do `--roteiro` e do script.
 */

import type { RoteiroDaSuite, RoteiroDono } from "../tipos-dono.ts";
import { bloquear, cancelarEDesistir, desbloquear, marcar, remarcar } from "./agenda.ts";
import { ROTEIROS_DE_CONFIGURACAO } from "./config.ts";
import { consultaDeAmanha, livreNaTarde, resumoDoDia, soNoPainel } from "./consultas.ts";
import { ROTEIROS_ENTREVISTA } from "./entrevista.ts";
import { aprovarOrcamento, liberarConversa, recusarDesconto } from "./orcamentos.ts";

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

export { ROTEIROS_ENTREVISTA };

/** Os 26 do dono e os 8 da entrevista, nesta ordem (34). */
export const ROTEIROS_DA_SUITE: readonly RoteiroDaSuite[] = [
  ...ROTEIROS_DONO,
  ...ROTEIROS_ENTREVISTA,
];
