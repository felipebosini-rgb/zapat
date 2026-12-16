/**
 * Rotação da chave mestra: reembrulha todas as DEKs de `plataforma.chaves_empresa` com a chave
 * mestra nova. Os dados cifrados (agendamentos, clientes) NÃO mudam: só o embrulho das DEKs.
 *
 * Uso: `pnpm chave:rotacionar`. Conecta como `zapat_owner` (DATABASE_URL_OWNER), porque a
 * aplicação não tem nenhum privilégio no cofre. Lê `CHAVE_MESTRA` (a NOVA) e
 * `CHAVE_MESTRA_ANTERIOR` (a que está em uso e embrulhou as DEKs até agora) do ambiente.
 * Nunca imprime chave, DEK nem bytes: só contagens.
 *
 * Procedimento:
 *   1. gere a nova chave (`openssl rand -base64 32`);
 *   2. configure a aplicação com CHAVE_MESTRA = nova e CHAVE_MESTRA_ANTERIOR = antiga e reinicie
 *      (a aplicação passa a ler as duas e a embrulhar só com a nova);
 *   3. rode `pnpm chave:rotacionar` com as mesmas duas variáveis;
 *   4. quando restarem 0, retire CHAVE_MESTRA_ANTERIOR (e guarde a antiga até confirmar o backup).
 *
 * Em lotes, cada um numa transação (`FOR UPDATE`, depois `UPDATE ... WHERE mestra_id = <antigo>`).
 * Retomável e idempotente: linhas que já estão com a chave nova não são tocadas, então rodar de
 * novo (ou depois de uma queda no meio) só termina o que faltou. Pode rodar com a aplicação
 * no ar: ela lê as duas chaves enquanto durar a rotação.
 */
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { type ProvedorChaveMestra, provedorDoAmbiente } from "../src/seguranca/chave-mestra.ts";
import { ErroCifra } from "../src/seguranca/cifra.ts";

const LOTE_PADRAO = 100;

export interface EntradaRotacao {
  /** Conexão do papel `zapat_owner`. O script abre a transação de cada lote nela. */
  readonly dono: pg.Client;
  /** Chave mestra atual (nova) e, se for o caso, a anterior (só desembrulha). */
  readonly provedor: ProvedorChaveMestra;
  /** Linhas por transação. Padrão: 100. */
  readonly lote?: number;
}

export interface ResultadoRotacao {
  /** Quantas DEKs esta execução reembrulhou. */
  readonly rotadas: number;
  /**
   * Quantas DEKs continuam com outra chave mestra que não a atual. Zero = rotação completa.
   * Maior que zero: linhas embrulhadas por uma chave que este provedor não conhece (falta
   * `CHAVE_MESTRA_ANTERIOR` ou a chave certa), ou escritas por quem ainda usa a chave antiga.
   */
  readonly restantes: number;
}

interface LinhaCofre {
  empresa_id: EmpresaId;
  versao: number;
  chave_cifrada: Buffer;
  mestra_id: string;
}

/** Rotaciona o cofre inteiro, lote a lote. Veja o cabeçalho do arquivo. */
export async function rotacionar(entrada: EntradaRotacao): Promise<ResultadoRotacao> {
  const { dono, provedor } = entrada;
  const lote = entrada.lote ?? LOTE_PADRAO;
  if (!Number.isInteger(lote) || lote < 1 || lote > 10_000) {
    throw new RangeError("lote deve ser um inteiro entre 1 e 10000");
  }

  let rotadas = 0;
  // Paginação por chave (empresa, versão): uma linha que este provedor não consegue desembrulhar
  // é pulada e contada em `restantes`, sem travar o laço.
  let ultima: { empresaId: string; versao: number } | null = null;

  for (;;) {
    let achadas = 0;
    await dono.query("BEGIN");
    try {
      const resposta: pg.QueryResult<LinhaCofre> = await dono.query<LinhaCofre>(
        `SELECT empresa_id, versao, chave_cifrada, mestra_id
           FROM plataforma.chaves_empresa
          WHERE mestra_id <> $1
            AND ($2::uuid IS NULL OR (empresa_id, versao) > ($2::uuid, $3::integer))
          ORDER BY empresa_id, versao
          LIMIT $4
          FOR UPDATE`,
        [provedor.idAtual, ultima?.empresaId ?? null, ultima?.versao ?? 0, lote],
      );
      const rows: LinhaCofre[] = resposta.rows;
      achadas = rows.length;
      for (const linha of rows) {
        ultima = { empresaId: linha.empresa_id, versao: linha.versao };
        const ctx = { empresaId: linha.empresa_id, versao: linha.versao };
        let novo: Awaited<ReturnType<ProvedorChaveMestra["embrulhar"]>>;
        try {
          const dek = await provedor.desembrulhar(linha.chave_cifrada, linha.mestra_id, ctx);
          try {
            novo = await provedor.embrulhar(dek, ctx);
          } finally {
            dek.fill(0);
          }
        } catch (erro) {
          if (erro instanceof ErroCifra && erro.codigo === "chave_mestra_desconhecida") {
            continue; // fica em `restantes`
          }
          throw erro;
        }
        const r = await dono.query(
          `UPDATE plataforma.chaves_empresa
              SET chave_cifrada = $1, mestra_id = $2, recifrada_em = now()
            WHERE empresa_id = $3 AND versao = $4 AND mestra_id = $5`,
          [novo.cifrada, novo.mestraId, linha.empresa_id, linha.versao, linha.mestra_id],
        );
        rotadas += r.rowCount ?? 0;
      }
      await dono.query("COMMIT");
    } catch (erro) {
      await dono.query("ROLLBACK").catch(() => undefined);
      throw erro;
    }
    if (achadas < lote) {
      break;
    }
  }

  const { rows } = await dono.query<{ n: string }>(
    "SELECT count(*) AS n FROM plataforma.chaves_empresa WHERE mestra_id <> $1",
    [provedor.idAtual],
  );
  return { rotadas, restantes: Number(rows[0]?.n ?? 0) };
}

async function principal(): Promise<number> {
  const url = process.env.DATABASE_URL_OWNER?.trim();
  if (!url) {
    process.stderr.write("DATABASE_URL_OWNER não definida (veja o .env.example).\n");
    return 1;
  }
  let provedor: ProvedorChaveMestra;
  try {
    provedor = provedorDoAmbiente(process.env);
  } catch (erro) {
    // A mensagem cita só o nome da variável, nunca o valor.
    process.stderr.write(`${erro instanceof Error ? erro.message : "chave mestra inválida"}\n`);
    return 1;
  }
  if (!process.env.CHAVE_MESTRA_ANTERIOR?.trim()) {
    process.stderr.write(
      "Aviso: CHAVE_MESTRA_ANTERIOR não definida; só serão rotacionadas as DEKs que já usam a chave atual (nenhuma, se a chave mudou).\n",
    );
  }

  const dono = new pg.Client({ connectionString: url });
  await dono.connect();
  try {
    const { rotadas, restantes } = await rotacionar({ dono, provedor });
    process.stdout.write(
      `DEKs reembrulhadas: ${rotadas}. Restantes com outra chave: ${restantes}.\n`,
    );
    if (restantes > 0) {
      process.stderr.write(
        "Ainda há DEKs embrulhadas por uma chave que não é a atual: confira CHAVE_MESTRA_ANTERIOR e rode de novo.\n",
      );
      return 1;
    }
    return 0;
  } finally {
    await dono.end();
  }
}

// Só roda como comando (`pnpm chave:rotacionar`); importar o arquivo (testes) não faz nada.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await principal();
}
