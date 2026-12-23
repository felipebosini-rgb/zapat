import pg from "pg";
import { lerConfig } from "../config.ts";
import type { Executor } from "./erros-plataforma.ts";

let pool: pg.Pool | undefined;

/** Pool do papel zapat_app, criado sob demanda. Interno a src/db: ninguém fora usa o pool direto. */
export function obterPool(): pg.Pool {
  if (!pool) {
    const config = lerConfig();
    pool = criarPool(config.databaseUrlApp, config.dbPoolMax);
  }
  return pool;
}

/** Pool da aplicação, criado sob demanda, para funções de `plataforma` (fora de src/db só por aqui). */
export const executorPadrao: Executor = {
  query: (texto, valores) => obterPool().query(texto, valores),
};

export function criarPool(connectionString: string, max: number): pg.Pool {
  const novo = new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // JIT desligado em toda conexão do app: as funções de tabela têm custo estimado alto (1000 linhas
    // por chamada) e o JIT, nesse caso, custava ~600 ms por consulta que levaria ~6 ms.
    options: "-c jit=off",
  });
  // Erro numa conexão ociosa não pode derrubar o processo.
  novo.on("error", (erro) => {
    process.stderr.write(`erro em conexão ociosa do pool: ${erro.message}\n`);
  });
  return novo;
}
