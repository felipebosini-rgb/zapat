import { spawn } from "node:child_process";
import type pg from "pg";
import type { ConfigPainel } from "../../src/config.ts";
import { criarPlataforma, type Plataforma } from "../../src/db/plataforma.ts";
import { criarPool } from "../../src/db/pool.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { csrfDaSessao } from "../../src/seguranca/csrf.ts";
import { hashSenha } from "../../src/seguranca/senha-hash.ts";
import { aguardarTarefasPosteriores } from "../../src/web/contexto.ts";
import {
  abrirDono,
  conferirPapelApp,
  criarConta,
  reiniciarDados,
  urlAppTeste,
  urlDonoTeste,
} from "./banco.ts";
import { varrerPlataforma } from "./plataforma.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  type OpcoesPost,
  obter,
  PoteDeCookies,
  postarForm,
  type ServidorDeTeste,
} from "./web.ts";

export interface Ambiente {
  readonly s: ServidorDeTeste;
  readonly dono: pg.Client;
  readonly pool: pg.Pool;
  readonly plat: Plataforma;
}

/** Banco de testes (como dono e como zapat_app) mais um servidor com a plataforma real. */
export async function abrirAmbiente(config?: ConfigPainel): Promise<Ambiente> {
  const dono = await abrirDono();
  const pool = criarPool(urlAppTeste(), 6);
  await conferirPapelApp(pool);
  const plat = criarPlataforma(pool);
  const s = await criarServidorDeTeste({ plataforma: plat, ...(config ? { config } : {}) });
  return { s, dono, pool, plat };
}

export async function fecharAmbiente(a: Ambiente): Promise<void> {
  await a.s.fechar();
  await a.pool.end();
  await a.dono.end();
}

export async function limparBanco(a: Ambiente): Promise<void> {
  await reiniciarDados(a.dono);
  a.s.enviador.limpar();
  a.s.logs.linhas.length = 0;
}

/** Outro "navegador": mesmo servidor, pote de cookies novo. */
export function novoNavegador(s: ServidorDeTeste): ServidorDeTeste {
  return { ...s, cookies: new PoteDeCookies() };
}

/** Senha de teste forte (não está na lista de comuns). */
export const SENHA_BOA = "Cavalo-Azul-Mesa-72";

/** Conta com senha de verdade (hash Argon2id da senha), criada direto no banco. */
export async function contaComSenha(
  dono: pg.Client,
  o: {
    email: string;
    senha?: string;
    papel?: "admin_axiordos" | "dono" | "funcionario";
    empresaId?: EmpresaId;
    nome?: string;
    ativo?: boolean;
  },
): Promise<string> {
  return criarConta(dono, {
    email: o.email,
    ...(o.nome ? { nome: o.nome } : {}),
    ...(o.papel ? { papel: o.papel } : {}),
    ...(o.empresaId ? { empresaId: o.empresaId } : {}),
    ...(o.ativo === undefined ? {} : { ativo: o.ativo }),
    senhaHash: await hashSenha(o.senha ?? SENHA_BOA),
  });
}

/** Abre o formulário e devolve o `_csrf` de pré-sessão (o cookie fica no pote). */
export async function csrfDeFormulario(s: ServidorDeTeste, url = "/entrar"): Promise<string> {
  const r = await obter(s, url);
  return extrairCsrf(r.body);
}

/** POST /entrar como um navegador faria (abre o formulário antes, para ter o cookie de pré-sessão). */
export async function entrar(
  s: ServidorDeTeste,
  email: string,
  senha: string,
  op: OpcoesPost = {},
) {
  const csrf = await csrfDeFormulario(s);
  return postarForm(s, "/entrar", { email, senha, _csrf: csrf }, op);
}

/** Token do cookie de sessão deste navegador. */
export function tokenDeSessao(s: ServidorDeTeste): string {
  const t = s.cookies.obter(s.config.cookieSessao.nome);
  if (!t) {
    throw new Error("sem cookie de sessão");
  }
  return t;
}

/** POST de formulário logado: o `_csrf` é derivado do cookie de sessão. */
export async function postarLogado(
  s: ServidorDeTeste,
  url: string,
  campos: Record<string, string>,
  op: OpcoesPost = {},
) {
  return postarForm(s, url, { ...campos, _csrf: csrfDaSessao(tokenDeSessao(s)) }, op);
}

/** Entra e exige sucesso (303 para fora de /entrar). */
export async function entrarComSucesso(s: ServidorDeTeste, email: string, senha = SENHA_BOA) {
  const r = await entrar(s, email, senha);
  if (r.statusCode !== 303) {
    throw new Error(`entrar falhou: ${r.statusCode}`);
  }
  return r;
}

/** Link de definir/redefinir senha do e-mail: url completa e token. */
export function linkDoEmail(texto: string): { url: string; token: string } {
  const m = /(https?:\/\/[^\s"]+\/redefinir\?t=([A-Za-z0-9_-]{43}))/.exec(texto);
  if (!m?.[1] || !m[2]) {
    throw new Error("link de redefinição não encontrado no e-mail");
  }
  return { url: m[1], token: m[2] };
}

export const aguardarEnvios = (s: ServidorDeTeste): Promise<void> =>
  aguardarTarefasPosteriores(s.app.painel);

/** Troca o texto do e-mail digitado (para comparar corpos de respostas sobre e-mails diferentes). */
export function semEmail(corpo: string, email: string): string {
  return corpo.split(email).join("EMAIL");
}

// ---------------------------------------------------------------------------------------------
// Script `pnpm admin:criar` e varredura do banco inteiro
// ---------------------------------------------------------------------------------------------

export interface ResultadoComando {
  readonly codigo: number | null;
  readonly saida: string;
  readonly erro: string;
}

/** Roda scripts/criar-admin.ts contra o banco de TESTES, alimentando e-mail, nome e senha pela entrada. */
export function rodarCriarAdmin(linhas: readonly string[]): Promise<ResultadoComando> {
  return new Promise((resolver, rejeitar) => {
    const filho = spawn(process.execPath, ["scripts/criar-admin.ts"], {
      env: { ...process.env, DATABASE_URL_OWNER: urlDonoTeste() },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let saida = "";
    let erro = "";
    filho.stdout.on("data", (d) => {
      saida += String(d);
    });
    filho.stderr.on("data", (d) => {
      erro += String(d);
    });
    filho.on("error", rejeitar);
    filho.on("close", (codigo) => resolver({ codigo, saida, erro }));
    filho.stdin.end(`${linhas.join("\n")}\n`);
  });
}

/**
 * Procura `termo` em TODA coluna text, varchar, jsonb ou bytea de todas as tabelas: schema
 * plataforma, public e teste. As tabelas com RLS são lidas com o contexto de cada empresa de
 * `empresas`. Devolve "schema.tabela.coluna" de cada acerto.
 */
export async function varrerBancoTodo(
  dono: pg.Client,
  termo: string,
  empresas: readonly EmpresaId[],
): Promise<string[]> {
  const achados = (await varrerPlataforma(dono, termo)).map((x) => `plataforma.${x}`);
  const { rows: colunas } = await dono.query<{
    esquema: string;
    tabela: string;
    coluna: string;
    tipo: string;
  }>(
    `SELECT c.table_schema AS esquema, c.table_name AS tabela, c.column_name AS coluna,
            c.data_type AS tipo
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema IN ('public', 'teste') AND t.table_type = 'BASE TABLE'
        AND c.data_type IN ('text', 'character varying', 'jsonb', 'bytea')`,
  );
  const comoBytea = [Buffer.from(termo), Buffer.from(termo, "base64url")];
  for (const empresaId of empresas) {
    await dono.query("BEGIN");
    try {
      await dono.query("SELECT set_config('app.empresa_id', $1, true)", [empresaId]);
      for (const { esquema, tabela, coluna, tipo } of colunas) {
        const alvo = `"${esquema}"."${tabela}"`;
        const { rowCount } =
          tipo === "bytea"
            ? await dono.query(
                `SELECT 1 FROM ${alvo} WHERE position($1::bytea in "${coluna}") > 0
                    OR position($2::bytea in "${coluna}") > 0 LIMIT 1`,
                comoBytea,
              )
            : await dono.query(
                `SELECT 1 FROM ${alvo} WHERE "${coluna}"::text LIKE '%' || $1 || '%' LIMIT 1`,
                [termo],
              );
        if (rowCount) {
          achados.push(`${esquema}.${tabela}.${coluna}@${empresaId}`);
        }
      }
    } finally {
      await dono.query("ROLLBACK");
    }
  }
  return achados;
}
