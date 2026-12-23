/**
 * O mundo da entrevista guiada (2.1c-2 PR C, etapa 4): uma empresa nova, sem serviço, horário,
 * profissional nem nome de atendente, com o dono, a cifra e a entrevista já iniciada com o ramo do
 * roteiro. Reusa a semeadura de `cenaVazia` (testes). Nada aqui fala com o modelo.
 */
import { criarEntrevistaConfig } from "../../src/db/entrevista.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { Ramo } from "../../src/dominio/ramos.ts";
import type { Ambiente } from "../../test/ajudantes/agenda.ts";
import { cenaVazia } from "../../test/ajudantes/modo-dono.ts";

export interface MundoEntrevista {
  readonly empresa: EmpresaId;
  /** A conta do dono (ator do laço). */
  readonly conta: ContaId;
  /** Nada a apagar (o mundo vazio não tem pasta de fotos). */
  apagar(): Promise<void>;
}

/** Semeia a empresa vazia com o dono e a entrevista iniciada com o ramo. */
export async function semearMundoEntrevista(a: Ambiente, ramo: Ramo): Promise<MundoEntrevista> {
  const c = await cenaVazia(a);
  await criarEntrevistaConfig({ comEmpresa: a.comEmpresa }).iniciar(c.empresa, c.conta, ramo);
  return {
    empresa: c.empresa,
    conta: c.conta,
    apagar: async () => {},
  };
}
