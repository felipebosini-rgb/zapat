import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pg from "pg";

const executar = promisify(execFile);

/**
 * Antes de qualquer teste: zera o banco zapat_teste e roda as migrações do zero como zapat_owner,
 * depois cria a tabela de teste teste.notas com RLS via app.aplicar_rls_empresa.
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL_OWNER_TESTE;
  if (!url) {
    throw new Error("DATABASE_URL_OWNER_TESTE não definida (copie .env.example para .env)");
  }
  const banco = decodeURIComponent(new URL(url).pathname.slice(1));
  // Trava de segurança: este setup apaga tudo no banco.
  if (!banco.endsWith("_teste")) {
    throw new Error(`recusando zerar o banco "${banco}": o nome deve terminar em _teste`);
  }

  const dono = new pg.Client({ connectionString: url });
  await dono.connect();
  try {
    await dono.query(
      `DROP SCHEMA IF EXISTS app, teste, plataforma, public CASCADE;
       CREATE SCHEMA public;`,
    );
  } finally {
    await dono.end();
  }

  await executar(
    "pnpm",
    [
      "exec",
      "dbmate",
      "--env",
      "DATABASE_URL_OWNER_TESTE",
      "--migrations-dir",
      "db/migracoes",
      "--no-dump-schema",
      "migrate",
    ],
    { env: process.env },
  );

  const dono2 = new pg.Client({ connectionString: url });
  await dono2.connect();
  try {
    await dono2.query(
      `CREATE SCHEMA teste;
       GRANT USAGE ON SCHEMA teste TO zapat_app;
       CREATE TABLE teste.notas (empresa_id uuid NOT NULL, texto text NOT NULL);
       SELECT app.aplicar_rls_empresa('teste.notas');
       GRANT SELECT, INSERT, UPDATE, DELETE ON teste.notas TO zapat_app;`,
    );
  } finally {
    await dono2.end();
  }
}
