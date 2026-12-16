import type pg from "pg";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import { lerUuid } from "../dominio/uuid.ts";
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

/**
 * Escopo de um profissional dentro da empresa: a transação enxerga só as linhas dele nas tabelas da
 * agenda (RLS estreitada por `app.profissional_id`, veja docs/banco.md) e a configuração recusa
 * escrita (cinto). O escopo vem SEMPRE da guarda das rotas do profissional (`escopoDaRequisicao`),
 * nunca do corpo nem da URL.
 */
export interface EscopoProfissional {
  readonly empresaId: EmpresaId;
  readonly profissionalId: string;
}

/** O que `comEmpresa` aceita: a empresa inteira (dono) ou a empresa com o escopo de um profissional. */
export type AlvoEmpresa = EmpresaId | EscopoProfissional;

/** Empresa do alvo (para os parâmetros das consultas). */
export function empresaDoAlvo(alvo: AlvoEmpresa): EmpresaId {
  return typeof alvo === "string" ? alvo : alvo.empresaId;
}

/** Profissional do escopo, ou null quando o alvo é a empresa inteira. */
export function profissionalDoAlvo(alvo: AlvoEmpresa): string | null {
  return typeof alvo === "string" ? null : alvo.profissionalId;
}

export type ComEmpresa = <T>(
  alvo: AlvoEmpresa,
  fn: (tx: Transacao) => Promise<T>,
  opcoes?: OpcoesComEmpresa,
) => Promise<T>;

/**
 * Fábrica de comEmpresa sobre um pool. Usada com o pool padrão em src/db/index.ts
 * e, nos testes, com pools pequenos.
 *
 * Contrato: BEGIN, set_config('app.empresa_id', id, true) (local à transação), se o alvo for um
 * escopo de profissional set_config('app.profissional_id', id, true) e, se houver `atorId`,
 * set_config('app.ator_id', ator, true) (também local), fn, COMMIT, RESET ALL.
 * Em erro: ROLLBACK e a conexão é destruída (release(true)), nunca devolvida ao pool.
 * Nunca usa SET de sessão.
 */
export function criarComEmpresa(pool: pg.Pool): ComEmpresa {
  return async function comEmpresa<T>(
    alvo: AlvoEmpresa,
    fn: (tx: Transacao) => Promise<T>,
    opcoes: OpcoesComEmpresa = {},
  ): Promise<T> {
    // Revalida em tempo de execução: o tipo marcado não protege contra cast.
    const id = parseEmpresaId(empresaDoAlvo(alvo));
    const profissional = lerProfissionalDoAlvo(alvo);
    const ator = opcoes.atorId === undefined ? null : parseContaId(opcoes.atorId);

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
      if (profissional !== null) {
        await client.query("SELECT set_config('app.profissional_id', $1, true)", [profissional]);
      }
      if (ator !== null) {
        await client.query("SELECT set_config('app.ator_id', $1, true)", [ator]);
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

/** Valida o profissional do escopo (UUID); escopo inválido lança, nunca vira "sem escopo". */
function lerProfissionalDoAlvo(alvo: AlvoEmpresa): string | null {
  const bruto = profissionalDoAlvo(alvo);
  if (bruto === null) {
    return null;
  }
  const uuid = lerUuid(bruto);
  if (uuid === null) {
    throw new TypeError("escopo de profissional inválido: esperado um UUID");
  }
  return uuid;
}

/** comEmpresa sobre o pool padrão (zapat_app, via DATABASE_URL_APP). */
export const comEmpresa: ComEmpresa = (alvo, fn, opcoes) =>
  criarComEmpresa(obterPool())(alvo, fn, opcoes);
