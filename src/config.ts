export interface Config {
  /** Conexão do papel zapat_app (nunca o dono). */
  readonly databaseUrlApp: string;
  readonly dbPoolMax: number;
}

export class ConfigInvalidaError extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ConfigInvalidaError";
  }
}

type Ambiente = Readonly<Record<string, string | undefined>>;

/** Lê e valida a configuração. Falha se faltar DATABASE_URL_APP. Nunca imprime o valor da URL. */
export function lerConfig(env: Ambiente = process.env): Config {
  const url = env.DATABASE_URL_APP?.trim();
  if (!url) {
    throw new ConfigInvalidaError("DATABASE_URL_APP não definida");
  }
  let analisada: URL;
  try {
    analisada = new URL(url);
  } catch {
    throw new ConfigInvalidaError("DATABASE_URL_APP não é uma URL válida");
  }
  if (analisada.protocol !== "postgres:" && analisada.protocol !== "postgresql:") {
    throw new ConfigInvalidaError("DATABASE_URL_APP deve começar com postgres:// ou postgresql://");
  }

  const bruto = env.DB_POOL_MAX?.trim();
  let dbPoolMax = 10;
  if (bruto) {
    const n = Number(bruto);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      throw new ConfigInvalidaError("DB_POOL_MAX deve ser um inteiro entre 1 e 200");
    }
    dbPoolMax = n;
  }

  return { databaseUrlApp: url, dbPoolMax };
}
