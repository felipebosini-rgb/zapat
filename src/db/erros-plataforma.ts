import type pg from "pg";

/**
 * Tipos de base do acesso ao banco que não dependem do schema `plataforma`: o executor e as classes
 * de erro que `chaves.ts` e `clientes.ts` precisam. Ficam aqui, e não em `plataforma.ts`, para o
 * grafo de imports do link público (F4) nunca alcançar as funções da plataforma. `plataforma.ts`
 * reexporta tudo, então as classes são as mesmas (`instanceof` continua valendo).
 */

/** Subconjunto de pg.Pool/pg.Client usado aqui. */
export interface Executor {
  query<L extends pg.QueryResultRow = pg.QueryResultRow>(
    texto: string,
    valores?: unknown[],
  ): Promise<pg.QueryResult<L>>;
}

/** Base dos erros mapeados a partir do banco. */
export class ErroPlataforma extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = new.target.name;
  }
}

/** A empresa informada não existe (SQLSTATE P0002). */
export class ErroEmpresaInexistente extends ErroPlataforma {}
