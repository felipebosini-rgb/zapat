import pg from "pg";
import { type EmpresaId, parseEmpresaId } from "../../src/dominio/empresa-id.ts";

function exigir(nome: string): string {
  const valor = process.env[nome];
  if (!valor) {
    throw new Error(`${nome} não definida (copie .env.example para .env)`);
  }
  return valor;
}

export const urlDonoTeste = (): string => exigir("DATABASE_URL_OWNER_TESTE");
export const urlAppTeste = (): string => exigir("DATABASE_URL_APP_TESTE");

/** Conexão avulsa como zapat_owner (só para preparar e conferir dados). */
export async function abrirDono(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: urlDonoTeste() });
  await client.connect();
  return client;
}

/** Conexão avulsa como zapat_app, sem passar por comEmpresa (para provar o que a app NÃO pode). */
export async function abrirApp(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: urlAppTeste() });
  await client.connect();
  return client;
}

/**
 * Pré-condição de todo arquivo de integração: estamos conectados como zapat_app
 * e esse papel não é superusuário nem ignora RLS.
 */
export async function conferirPapelApp(client: pg.Client | pg.Pool): Promise<void> {
  const { rows } = await client.query<{
    usuario: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT current_user AS usuario, r.rolsuper, r.rolbypassrls
       FROM pg_roles r WHERE r.rolname = current_user`,
  );
  const linha = rows[0];
  if (linha?.usuario !== "zapat_app" || linha.rolsuper !== false || linha.rolbypassrls !== false) {
    throw new Error(`papel de teste inesperado: ${JSON.stringify(linha)}`);
  }
}

/** Executa fn numa transação do dono com o contexto da empresa definido (o dono também está sujeito a FORCE RLS). */
export async function comoDono<T>(
  dono: pg.Client,
  empresaId: EmpresaId,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  await dono.query("BEGIN");
  try {
    await dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresaId]);
    const r = await fn(dono);
    await dono.query("COMMIT");
    return r;
  } catch (erro) {
    await dono.query("ROLLBACK");
    throw erro;
  }
}

export async function reiniciarDados(dono: pg.Client): Promise<void> {
  // TRUNCATE não passa por RLS; só o dono tem esse privilégio. CASCADE leva as tabelas do
  // schema plataforma, que referenciam public.empresas.
  await dono.query(
    `TRUNCATE teste.notas, public.empresas, plataforma.contas, plataforma.empresas,
              plataforma.sessoes, plataforma.tokens_redefinicao, plataforma.tentativas_login,
              plataforma.eventos_acesso CASCADE`,
  );
}

/** Cria a empresa (id gerado pelo banco com uuidv7()) e devolve o id. */
export async function criarEmpresa(dono: pg.Client, nome: string): Promise<EmpresaId> {
  const { rows } = await dono.query<{ id: string }>("SELECT uuidv7() AS id");
  const id = parseEmpresaId(rows[0]?.id);
  await comoDono(dono, id, (c) =>
    c.query("INSERT INTO public.empresas (id, nome) VALUES ($1, $2)", [id, nome]),
  );
  return id;
}

/** Hash Argon2id literal de exemplo (formato PHC válido; não corresponde a nenhuma senha real). */
export const HASH_EXEMPLO =
  "$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$ZXhlbXBsby1kZS1oYXNoLW5hby1yZWFsLTAxMjM0NTY3";

export interface OpcoesConta {
  email: string;
  nome?: string;
  papel?: "admin_axiordos" | "dono" | "funcionario";
  /** Obrigatória para dono e funcionário; deve ser omitida para admin_axiordos. */
  empresaId?: EmpresaId;
  /** Padrão: HASH_EXEMPLO. `null` = convite pendente (sem senha). */
  senhaHash?: string | null;
  ativo?: boolean;
}

/**
 * Cria uma conta direto em plataforma.contas, como zapat_owner (as tabelas de plataforma não têm
 * RLS). Não passa pelas funções da aplicação. Devolve o id da conta.
 */
export async function criarConta(dono: pg.Client, o: OpcoesConta): Promise<string> {
  const papel = o.papel ?? (o.empresaId ? "dono" : "admin_axiordos");
  const { rows } = await dono.query<{ id: string }>(
    `INSERT INTO plataforma.contas (email, nome, papel, empresa_id, senha_hash, ativo)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      o.email,
      o.nome ?? "Pessoa de Teste",
      papel,
      o.empresaId ?? null,
      o.senhaHash === undefined ? HASH_EXEMPLO : o.senhaHash,
      o.ativo ?? true,
    ],
  );
  const id = rows[0]?.id;
  if (!id) {
    throw new Error("criarConta: sem id");
  }
  return id;
}

export async function semearNotas(
  dono: pg.Client,
  empresaId: EmpresaId,
  textos: readonly string[],
): Promise<void> {
  await comoDono(dono, empresaId, async (c) => {
    for (const texto of textos) {
      await c.query("INSERT INTO teste.notas (empresa_id, texto) VALUES ($1, $2)", [
        empresaId,
        texto,
      ]);
    }
  });
}

export async function notasDaEmpresa(dono: pg.Client, empresaId: EmpresaId): Promise<string[]> {
  return comoDono(dono, empresaId, async (c) => {
    const { rows } = await c.query<{ texto: string }>(
      "SELECT texto FROM teste.notas ORDER BY texto",
    );
    return rows.map((r) => r.texto);
  });
}

export interface Cenario {
  dono: pg.Client;
  a: EmpresaId;
  b: EmpresaId;
}

export const NOTAS_A = ["a1", "a2", "a3"] as const;
export const NOTAS_B = ["b1", "b2", "b3", "b4"] as const;

/** Duas empresas, cada uma com suas notas. Apaga tudo antes. */
export async function prepararCenario(dono: pg.Client): Promise<Cenario> {
  await reiniciarDados(dono);
  const a = await criarEmpresa(dono, "Empresa A");
  const b = await criarEmpresa(dono, "Empresa B");
  await semearNotas(dono, a, NOTAS_A);
  await semearNotas(dono, b, NOTAS_B);
  return { dono, a, b };
}
