import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import type { Plataforma, SessaoAberta } from "../../src/db/plataforma.ts";
import { HASH_EXEMPLO } from "./banco.ts";

export const sha256 = (valor: string): Buffer => createHash("sha256").update(valor).digest();

/** Token aleatório (como o do cookie ou do link) e seu SHA-256. Só o hash vai ao banco. */
export function novoToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: sha256(token) };
}

export interface SessaoDeTeste {
  token: string;
  hash: Buffer;
  sessao: SessaoAberta;
}

/**
 * Abre uma sessão para a conta pelo caminho da aplicação (abrir_sessao como zapat_app).
 * `hashVerificado` é o hash que "foi conferido": por padrão o HASH_EXEMPLO das contas de teste.
 */
export async function abrirSessaoDe(
  plat: Plataforma,
  contaId: string,
  ip = "127.0.0.1",
  hashVerificado = HASH_EXEMPLO,
): Promise<SessaoDeTeste> {
  const { token, hash } = novoToken();
  const sessao = await plat.abrirSessao({
    contaId,
    tokenHash: hash,
    ip,
    userAgent: "teste",
    hashVerificado,
  });
  if (!sessao) {
    throw new Error("abrirSessaoDe: a sessão não abriu");
  }
  return { token, hash, sessao };
}

/**
 * Procura `termo` em toda coluna text, jsonb ou bytea do schema plataforma (como dono: essas
 * tabelas não têm RLS). Devolve "tabela.coluna" de cada acerto.
 */
export async function varrerPlataforma(dono: pg.Client, termo: string): Promise<string[]> {
  const { rows } = await dono.query<{ tabela: string; coluna: string; tipo: string }>(
    `SELECT table_name AS tabela, column_name AS coluna, data_type AS tipo
       FROM information_schema.columns
      WHERE table_schema = 'plataforma' AND data_type IN ('text', 'jsonb', 'bytea')`,
  );
  const achados: string[] = [];
  for (const { tabela, coluna, tipo } of rows) {
    const consulta: { sql: string; valores: unknown[] } =
      tipo === "bytea"
        ? {
            // Texto do termo e os bytes que ele decodifica (token base64url) como bytea.
            sql: `SELECT 1 FROM plataforma."${tabela}"
                   WHERE position($1::bytea in "${coluna}") > 0
                      OR position($2::bytea in "${coluna}") > 0 LIMIT 1`,
            valores: [Buffer.from(termo), Buffer.from(termo, "base64url")],
          }
        : {
            sql: `SELECT 1 FROM plataforma."${tabela}" WHERE "${coluna}"::text LIKE '%' || $1 || '%' LIMIT 1`,
            valores: [termo],
          };
    const { rowCount } = await dono.query(consulta.sql, consulta.valores);
    if (rowCount) {
      achados.push(`${tabela}.${coluna}`);
    }
  }
  return achados;
}
