import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";

/**
 * Armazenamento das fotos de orçamento (fatia 2.1a). A foto chega, é CIFRADA pela aplicação (campo
 * `fotos_orcamento.arquivo`, `cifrarBytes`) e só então vai para cá: este módulo nunca vê bytes em
 * claro, só bytes cifrados, e nunca sabe de chave. Em desenvolvimento é uma pasta em disco; em
 * produção entra o Object Storage (fatia 1.6) atrás da MESMA porta.
 *
 * Nenhum erro, mensagem ou log deste módulo leva caminho, nome de arquivo nem bytes.
 */

/** O nome do arquivo é sempre um UUID v4 aleatório (igual ao `CHECK fotos_orcamento_arquivo_valido`). */
const FORMATO_ARQUIVO = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type CodigoErroArmazenamento = "nome_invalido" | "ja_existe" | "erro_interno";

export class ErroArmazenamento extends Error {
  readonly codigo: CodigoErroArmazenamento;
  constructor(codigo: CodigoErroArmazenamento, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroArmazenamento";
    this.codigo = codigo;
  }
}

/** A porta: três operações sobre bytes JÁ cifrados. */
export interface ArmazenamentoFotos {
  /** Grava sem nunca sobrescrever: arquivo que já existe é `ErroArmazenamento("ja_existe")`. */
  gravar(empresaId: EmpresaId, arquivo: string, bytesCifrados: Uint8Array): Promise<void>;
  /** Os bytes cifrados, ou `null` se o arquivo não existe. */
  ler(empresaId: EmpresaId, arquivo: string): Promise<Buffer | null>;
  /** Apaga (melhor esforço); arquivo que não existe não é erro. */
  apagar(empresaId: EmpresaId, arquivo: string): Promise<void>;
}

/** Nome novo e aleatório de arquivo (UUID v4 do Node, sem nada pessoal). */
export function novoNomeDeArquivo(): string {
  return randomUUID();
}

/** O nome é um UUID v4 em minúsculas? */
export function nomeDeArquivoValido(arquivo: unknown): arquivo is string {
  return typeof arquivo === "string" && FORMATO_ARQUIVO.test(arquivo);
}

function codigoDoSistema(erro: unknown): string | undefined {
  if (typeof erro !== "object" || erro === null) {
    return undefined;
  }
  const { code } = erro as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}

/**
 * Armazenamento em disco: `<pasta>/<empresa_id>/<arquivo>`. Empresa e arquivo são validados como
 * UUID e o caminho final é conferido dentro da pasta (nada de `..`, de barra nem de caminho
 * absoluto). Grava com `flag: "wx"` (nunca sobrescreve) e permissão `0o600`; a pasta da empresa
 * nasce `0o700`.
 */
export function criarArmazenamentoDeDisco(pasta: string): ArmazenamentoFotos {
  const raiz = resolve(pasta);

  function caminhos(empresaId: EmpresaId, arquivo: string): { dir: string; arquivo: string } {
    let empresa: EmpresaId;
    try {
      empresa = parseEmpresaId(empresaId);
    } catch {
      throw new ErroArmazenamento("nome_invalido");
    }
    if (!nomeDeArquivoValido(arquivo)) {
      throw new ErroArmazenamento("nome_invalido");
    }
    const dir = resolve(raiz, empresa);
    const completo = resolve(dir, arquivo);
    if (!dir.startsWith(raiz + sep) || !completo.startsWith(dir + sep)) {
      throw new ErroArmazenamento("nome_invalido");
    }
    return { dir, arquivo: completo };
  }

  return {
    async gravar(empresaId, arquivo, bytesCifrados) {
      const alvo = caminhos(empresaId, arquivo);
      try {
        await mkdir(alvo.dir, { recursive: true, mode: 0o700 });
        await writeFile(alvo.arquivo, bytesCifrados, { flag: "wx", mode: 0o600 });
      } catch (erro) {
        throw new ErroArmazenamento(
          codigoDoSistema(erro) === "EEXIST" ? "ja_existe" : "erro_interno",
          {
            cause: erro,
          },
        );
      }
    },

    async ler(empresaId, arquivo) {
      const alvo = caminhos(empresaId, arquivo);
      try {
        return await readFile(alvo.arquivo);
      } catch (erro) {
        if (codigoDoSistema(erro) === "ENOENT") {
          return null;
        }
        throw new ErroArmazenamento("erro_interno", { cause: erro });
      }
    },

    async apagar(empresaId, arquivo) {
      const alvo = caminhos(empresaId, arquivo);
      try {
        await unlink(alvo.arquivo);
      } catch (erro) {
        if (codigoDoSistema(erro) !== "ENOENT") {
          throw new ErroArmazenamento("erro_interno", { cause: erro });
        }
      }
    },
  };
}
