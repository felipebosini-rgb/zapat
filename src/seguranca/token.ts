import { createHash, randomBytes } from "node:crypto";

/** Tamanho do token em bytes aleatórios (256 bits). */
const BYTES = 32;
// 32 bytes em base64url sem preenchimento = 43 caracteres.
const FORMATO = /^[A-Za-z0-9_-]{43}$/;

/** Token aleatório de 32 bytes em base64url (43 caracteres). Vai no cookie ou no link; nunca no banco. */
export function gerarToken(): string {
  return randomBytes(BYTES).toString("base64url");
}

/** O texto tem a forma de um token? Serve para nem consultar o banco com lixo. */
export function pareceToken(valor: unknown): valor is string {
  return typeof valor === "string" && FORMATO.test(valor);
}

/** SHA-256 (32 bytes). */
export function sha256(entrada: string | Uint8Array): Buffer {
  return createHash("sha256").update(entrada).digest();
}

/**
 * O que o banco guarda de um token: o SHA-256 do texto do token (bytea, 32 bytes).
 * Como o token já é aleatório e longo, um hash rápido basta (não é senha).
 */
export function hashToken(token: string): Buffer {
  return sha256(token);
}
