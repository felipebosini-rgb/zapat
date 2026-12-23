/** Os 26 roteiros do dono, na ordem dos números (o relatório e `--roteiro` seguem esta lista). */

import type { RoteiroDono } from "../tipos-dono.ts";
import { bloquear, cancelarEDesistir, desbloquear, marcar, remarcar } from "./agenda.ts";
import { ROTEIROS_DE_CONFIGURACAO } from "./config.ts";
import { consultaDeAmanha, livreNaTarde, resumoDoDia, soNoPainel } from "./consultas.ts";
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
