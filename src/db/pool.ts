import pg from "pg";
import { lerConfig } from "../config.ts";

let pool: pg.Pool | undefined;

/** Pool do papel zapat_app, criado sob demanda. Interno a src/db: ninguém fora usa o pool direto. */
export function obterPool(): pg.Pool {
  if (!pool) {
    const config = lerConfig();
    pool = criarPool(config.databaseUrlApp, config.dbPoolMax);
  }
  return pool;
}

export function criarPool(connectionString: string, max: number): pg.Pool {
  const novo = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // Erro numa conexão ociosa não pode derrubar o processo.
  novo.on("error", (erro) => {
    process.stderr.write(`erro em conexão ociosa do pool: ${erro.message}\n`);
  });
  return novo;
}
