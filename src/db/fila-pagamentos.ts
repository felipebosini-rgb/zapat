import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import type { Executor } from "./erros-plataforma.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * A leitura da fila de pagamentos (fatia B1, PR B, etapa 1): as tarefas vencidas, e a empresa de uma
 * cobrança pela referência que o MP devolve. Não abre transação de empresa: as funções de `plataforma`
 * devolvem só ids, e o trabalho de cada tarefa roda depois, dentro de `comEmpresa`, com RLS.
 */

export const TAREFAS_PAGAMENTO = [
  "liberar",
  "conferir",
  "devolver",
  "renovar",
  "apagar_chave",
  "descartar_autorizacao",
] as const;

/** O que a fila pode pedir (fechado; o banco confere a mesma lista). */
export type TarefaPagamento = (typeof TAREFAS_PAGAMENTO)[number];

export interface TarefaAFazer {
  readonly tarefa: TarefaPagamento;
  readonly id: string;
  readonly empresaId: EmpresaId;
}

export interface CobrancaDaReferencia {
  readonly empresaId: EmpresaId;
  readonly cobrancaId: string;
}

export interface FilaPagamentos {
  /** A empresa e a cobrança de uma referência. `null` se não existe (ou se o formato nem bate). */
  empresaDaCobranca(referencia: string): Promise<CobrancaDaReferencia | null>;
  /** Tarefas vencidas das pedidas, as mais antigas primeiro. Só ids. */
  aFazer(tarefas: readonly TarefaPagamento[], limite: number): Promise<TarefaAFazer[]>;
}

export interface OpcoesFilaPagamentos {
  readonly executor: Executor;
}

/** A referência da cobrança: 128 bits em base64url (22 caracteres). Fora disso, nem vai ao banco. */
const FORMATO_REFERENCIA = /^[A-Za-z0-9_-]{22}$/;

function ehTarefa(valor: string): valor is TarefaPagamento {
  return (TAREFAS_PAGAMENTO as readonly string[]).includes(valor);
}

export function criarFilaPagamentos({ executor }: OpcoesFilaPagamentos): FilaPagamentos {
  return {
    async empresaDaCobranca(referencia) {
      if (!FORMATO_REFERENCIA.test(referencia)) {
        return null;
      }
      const { rows } = await executor.query<{ empresa_id: string; cobranca_id: string }>(
        "SELECT empresa_id, cobranca_id FROM plataforma.empresa_da_cobranca($1::text)",
        [referencia],
      );
      const l = rows[0];
      if (l === undefined) {
        return null;
      }
      return { empresaId: parseEmpresaId(l.empresa_id), cobrancaId: l.cobranca_id };
    },

    async aFazer(tarefas, limite) {
      const { rows } = await executor.query<{ tarefa: string; id: string; empresa_id: string }>(
        "SELECT tarefa, id, empresa_id FROM plataforma.pagamentos_a_fazer($1::text[], $2::integer)",
        [[...tarefas], limite],
      );
      return rows.map((l) => {
        if (!ehTarefa(l.tarefa)) {
          throw new ErroPagamentos("dado_incoerente");
        }
        return { tarefa: l.tarefa, id: l.id, empresaId: parseEmpresaId(l.empresa_id) };
      });
    },
  };
}
