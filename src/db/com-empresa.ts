import type pg from "pg";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import { canalDeAuditoriaAtual } from "./canal-auditoria.ts";
import { obterPool } from "./pool.ts";

/** Resultado de uma consulta (subconjunto do QueryResult do pg). */
export type Resultado<L extends pg.QueryResultRow = pg.QueryResultRow> = pg.QueryResult<L>;

/**
 * Transação com o contexto da empresa já definido. Só expõe `query`:
 * não dá acesso a release/end/connect da conexão.
 */
export interface Transacao {
  query<L extends pg.QueryResultRow = pg.QueryResultRow>(
    texto: string,
    valores?: readonly unknown[],
  ): Promise<Resultado<L>>;
}

/** Opções de uma transação de empresa. */
export interface OpcoesComEmpresa {
  /**
   * Conta que está fazendo a mudança. Vai para a auditoria (`auditoria.ator_id`) via
   * `set_config('app.ator_id', ..., true)`, local à transação (limpo no COMMIT/ROLLBACK e pelo
   * RESET ALL). Sem ele, o ator da auditoria é NULL.
   */
  readonly atorId?: ContaId;
}

export type ComEmpresa = <T>(
  empresaId: EmpresaId,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
) => Promise<T>;

/**
 * Fábrica de comEmpresa sobre um pool. Usada com o pool padrão em src/db/index.ts
 * e, nos testes, com pools pequenos.
 *
 * Contrato: BEGIN, set_config('app.empresa_id', id, true) (local à transação) e, se houver
 * `atorId`, set_config('app.ator_id', ator, true) (também local) e, se houver canal de auditoria
 * no contexto (`comCanalDeAuditoria`, fatia 2.1b), set_config('app.canal', canal, true) (também
 * local; sem canal no contexto não há consulta a mais), fn, COMMIT, RESET ALL.
 * Em erro: ROLLBACK e a conexão é destruída (release(true)), nunca devolvida ao pool.
 * Nunca usa SET de sessão.
 */
export function criarComEmpresa(pool: pg.Pool): ComEmpresa {
  return async function comEmpresa<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    opcoes: OpcoesComEmpresa = {},
  ): Promise<T> {
    // Revalida em tempo de execução: o tipo marcado não protege contra cast.
    const id = parseEmpresaId(empresaId);
    const ator = opcoes.atorId === undefined ? null : parseContaId(opcoes.atorId);
    // Lido aqui, antes de qualquer `await`: é o contexto de quem chamou.
    const canal = canalDeAuditoriaAtual();

    const client = await pool.connect();
    let ativa = true;
    let falhou = false;
    const tx: Transacao = {
      query(texto, valores) {
        if (!ativa) {
          return Promise.reject(new Error("transação já encerrada"));
        }
        return client.query(texto, valores as unknown[] | undefined);
      },
    };

    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.empresa_id', $1, true)", [id]);
      if (ator !== null) {
        await client.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
      }
      if (canal !== undefined) {
        await client.query("SELECT set_config('app.canal', $1, true)", [canal]);
      }
      const resultado = await fn(tx);
      ativa = false;
      await client.query("COMMIT");
      // Defesa em profundidade: se fn alterou estado de sessão (set_config(..., false),
      // SET), a conexão não volta suja ao pool. DISCARD ALL seria mais amplo, mas
      // custa um round-trip extra por uso e derruba prepared statements; RESET ALL
      // desfaz todo SET/set_config de sessão (inclusive GUCs de extensão como
      // app.empresa_id), e é barato. Falha aqui só destrói a conexão: o COMMIT já
      // aconteceu, então devolvemos o resultado para o chamador não repetir a escrita.
      try {
        await client.query("RESET ALL");
      } catch {
        falhou = true;
      }
      return resultado;
    } catch (erro) {
      falhou = true;
      ativa = false;
      try {
        await client.query("ROLLBACK");
      } catch {
        // conexão possivelmente quebrada; será destruída abaixo
      }
      throw erro;
    } finally {
      ativa = false;
      client.release(falhou);
    }
  };
}

/** comEmpresa sobre o pool padrão (zapat_app, via DATABASE_URL_APP). */
export const comEmpresa: ComEmpresa = (empresaId, fn, opcoes) =>
  criarComEmpresa(obterPool())(empresaId, fn, opcoes);
