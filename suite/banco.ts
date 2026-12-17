/**
 * O banco da suíte: sempre o de testes. A trava confere o NOME (termina em `_teste`) antes de
 * qualquer escrita, porque o preparo apaga todos os schemas e migra de novo (como o `global-setup`).
 */
import setupDosTestes from "../test/global-setup.ts";

export class ErroDoBancoDaSuite extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "ErroDoBancoDaSuite";
  }
}

type Variaveis = Readonly<Record<string, string | undefined>>;

/** O nome do banco de uma URL de conexão ("postgres://u:s@h:5432/zapat_teste" vira "zapat_teste"). */
export function nomeDoBanco(url: string): string {
  let caminho: string;
  try {
    caminho = new URL(url).pathname;
  } catch {
    throw new ErroDoBancoDaSuite("URL do banco inválida");
  }
  return decodeURIComponent(caminho.replace(/^\//, ""));
}

/**
 * Confere as URLs do banco de testes e devolve o nome. Recusa: variável ausente, nome que não
 * termina em `_teste`, dono e aplicação em bancos diferentes, ou URL igual à do banco de verdade.
 * Nenhuma mensagem leva a URL (ela tem a senha).
 */
export function conferirBancoDeTestes(env: Variaveis): string {
  const dono = env.DATABASE_URL_OWNER_TESTE?.trim();
  const app = env.DATABASE_URL_APP_TESTE?.trim();
  if (!dono || !app) {
    throw new ErroDoBancoDaSuite(
      "DATABASE_URL_OWNER_TESTE e DATABASE_URL_APP_TESTE precisam estar definidas (copie .env.example para .env)",
    );
  }
  const nomeDono = nomeDoBanco(dono);
  const nomeApp = nomeDoBanco(app);
  for (const nome of [nomeDono, nomeApp]) {
    if (!nome.endsWith("_teste")) {
      throw new ErroDoBancoDaSuite(
        `recusando usar o banco "${nome}": o nome deve terminar em _teste`,
      );
    }
  }
  if (nomeDono !== nomeApp) {
    throw new ErroDoBancoDaSuite(
      "os URLs de teste (dono e aplicação) apontam para bancos diferentes",
    );
  }
  for (const real of [env.DATABASE_URL_OWNER, env.DATABASE_URL_APP]) {
    if (real && (real.trim() === dono || real.trim() === app)) {
      throw new ErroDoBancoDaSuite("a URL de teste é igual à do banco de verdade");
    }
  }
  return nomeDono;
}

/** Trava, zera o banco de testes e migra do zero (o mesmo preparo do `global-setup` dos testes). */
export async function prepararBancoDaSuite(env: Variaveis = process.env): Promise<string> {
  const nome = conferirBancoDeTestes(env);
  await setupDosTestes();
  return nome;
}
