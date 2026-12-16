import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import { ConfigInvalidaError } from "../config.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { bytesDaEmpresa, derivar, ErroCifra } from "./cifra.ts";

/**
 * Chave mestra: embrulha e desembrulha as DEKs (chaves por empresa) guardadas no cofre
 * `plataforma.chaves_empresa`. Hoje vem do ambiente (`CHAVE_MESTRA`); na fatia 1.6 passa a vir do
 * OCI Vault trocando só o provedor (a interface abaixo não muda).
 *
 *   chave mestra (32 bytes)
 *     ├─ HKDF-SHA256(info "zapat/v1/embrulho") → chave que embrulha as DEKs
 *     └─ HKDF-SHA256(info "zapat/v1/id") → 8 bytes → mestra_id = "env:<hex>"
 *
 * DEK embrulhada = nonce (12) ‖ AES-256-GCM(DEK) ‖ tag (16), com AAD
 * "zapat:dek:v1" 0x00 ‖ empresa_id (16 bytes) ‖ versão (uint32 big-endian).
 *
 * Nenhum erro, mensagem ou log leva a chave mestra, DEK ou bytes.
 */

export interface ContextoDek {
  readonly empresaId: EmpresaId;
  readonly versao: number;
}

export interface ProvedorChaveMestra {
  /** Identificador da chave mestra atual (vai para `chaves_empresa.mestra_id`). Não revela a chave. */
  readonly idAtual: string;
  embrulhar(dek: Buffer, ctx: ContextoDek): Promise<{ cifrada: Buffer; mestraId: string }>;
  /** `mestraId` que o provedor não conhece: `ErroCifra("chave_mestra_desconhecida")`. */
  desembrulhar(cifrada: Buffer, mestraId: string, ctx: ContextoDek): Promise<Buffer>;
}

const TAMANHO_NONCE = 12;
const TAMANHO_TAG = 16;
const TAMANHO_DEK = 32;
const INFO_EMBRULHO = "zapat/v1/embrulho";
const INFO_ID = "zapat/v1/id";
const AAD_DEK = Buffer.from("zapat:dek:v1\0", "utf8");

interface ChaveMestraLida {
  readonly id: string;
  readonly embrulho: KeyObject;
}

function aadDaDek(ctx: ContextoDek): Buffer {
  const versao = Buffer.alloc(4);
  versao.writeUInt32BE(ctx.versao, 0);
  return Buffer.concat([AAD_DEK, bytesDaEmpresa(ctx.empresaId), versao]);
}

function prepararChave(bytes: Buffer): ChaveMestraLida {
  const vazio = Buffer.alloc(0);
  return {
    id: `env:${derivar(bytes, vazio, INFO_ID, 8).toString("hex")}`,
    embrulho: createSecretKey(derivar(bytes, vazio, INFO_EMBRULHO)),
  };
}

/**
 * Lê uma variável com a chave em base64 padrão. Recusa o que não decodifica para exatamente
 * 32 bytes ou cuja recodificação não bate (lixo, base64url, espaços no meio). A mensagem cita só
 * o nome da variável, nunca o valor.
 */
function lerChaveBase64(nome: string, bruto: string): Buffer {
  const bytes = Buffer.from(bruto, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== bruto) {
    throw new ConfigInvalidaError(
      `${nome} inválida: deve ser base64 padrão de exatamente 32 bytes (gere com: openssl rand -base64 32)`,
    );
  }
  return bytes;
}

/**
 * Provedor da chave mestra a partir do ambiente. `CHAVE_MESTRA` é obrigatória.
 * `CHAVE_MESTRA_ANTERIOR` é opcional (rotação): só desembrulha e tem de ser diferente da atual.
 */
export function provedorDoAmbiente(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProvedorChaveMestra {
  const brutaAtual = env.CHAVE_MESTRA?.trim();
  if (!brutaAtual) {
    throw new ConfigInvalidaError(
      "CHAVE_MESTRA não definida (gere com: openssl rand -base64 32 e guarde fora do repositório)",
    );
  }
  const atual = prepararChave(lerChaveBase64("CHAVE_MESTRA", brutaAtual));

  const chaves = new Map<string, ChaveMestraLida>([[atual.id, atual]]);
  const brutaAnterior = env.CHAVE_MESTRA_ANTERIOR?.trim();
  if (brutaAnterior) {
    const anterior = prepararChave(lerChaveBase64("CHAVE_MESTRA_ANTERIOR", brutaAnterior));
    if (anterior.id === atual.id) {
      throw new ConfigInvalidaError("CHAVE_MESTRA_ANTERIOR deve ser diferente de CHAVE_MESTRA");
    }
    chaves.set(anterior.id, anterior);
  }

  return {
    idAtual: atual.id,

    async embrulhar(dek, ctx) {
      if (dek.length !== TAMANHO_DEK) {
        throw new ErroCifra("formato_invalido");
      }
      const nonce = randomBytes(TAMANHO_NONCE);
      const cifra = createCipheriv("aes-256-gcm", atual.embrulho, nonce, {
        authTagLength: TAMANHO_TAG,
      });
      cifra.setAAD(aadDaDek(ctx));
      const miolo = Buffer.concat([cifra.update(dek), cifra.final()]);
      return {
        cifrada: Buffer.concat([nonce, miolo, cifra.getAuthTag()]),
        mestraId: atual.id,
      };
    },

    async desembrulhar(cifrada, mestraId, ctx) {
      const chave = chaves.get(mestraId);
      if (!chave) {
        throw new ErroCifra("chave_mestra_desconhecida");
      }
      if (cifrada.length !== TAMANHO_NONCE + TAMANHO_DEK + TAMANHO_TAG) {
        throw new ErroCifra("formato_invalido");
      }
      const nonce = cifrada.subarray(0, TAMANHO_NONCE);
      const miolo = cifrada.subarray(TAMANHO_NONCE, cifrada.length - TAMANHO_TAG);
      const tag = cifrada.subarray(cifrada.length - TAMANHO_TAG);
      try {
        const decifra = createDecipheriv("aes-256-gcm", chave.embrulho, nonce, {
          authTagLength: TAMANHO_TAG,
        });
        decifra.setAAD(aadDaDek(ctx));
        decifra.setAuthTag(tag);
        return Buffer.concat([decifra.update(miolo), decifra.final()]);
      } catch {
        throw new ErroCifra("autenticacao_falhou");
      }
    },
  };
}

/**
 * Lê e valida a chave mestra do ambiente. É chamada por `src/main.ts` logo depois de
 * `lerConfigPainel`, antes de criar o servidor: sem `CHAVE_MESTRA` válida o processo não sobe
 * (falha fechada, em qualquer ambiente). Fica fora de `ConfigPainel` de propósito: a chave
 * mestra nunca viaja num objeto de configuração que possa ser registrado.
 */
export function lerProvedorChaveMestra(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ProvedorChaveMestra {
  return provedorDoAmbiente(env);
}
