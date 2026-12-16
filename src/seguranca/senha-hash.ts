import type { Algorithm, Version } from "@node-rs/argon2";
import { hash, parseOptions, verify } from "@node-rs/argon2";
import { normalizarSenha } from "../dominio/senha.ts";

// Argon2id com os parâmetros mínimos recomendados pela OWASP (m=19 MiB, t=2, p=1).
// `Algorithm` e `Version` são const enums ambientes: usamos o valor numérico (2 = Argon2id, 1 = 0x13).
const ARGON2ID = 2 as Algorithm;
const VERSAO_0X13 = 1 as Version;

export const PARAMETROS_ARGON2 = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

const OPCOES = { ...PARAMETROS_ARGON2, algorithm: ARGON2ID, version: VERSAO_0X13 } as const;

/** Hash Argon2id (string PHC) da senha, com sal aleatório. A senha é normalizada (NFKC) antes. */
export function hashSenha(senha: string): Promise<string> {
  return hash(normalizarSenha(senha), OPCOES);
}

/**
 * Confere a senha com o hash. Nunca lança por hash inválido: devolve false.
 * Se `hashGuardado` for null (conta inexistente, inativa ou sem senha), confere contra um hash
 * fictício para gastar o mesmo tempo e devolve sempre false.
 */
export async function verificarSenha(
  hashGuardado: string | null | undefined,
  senha: string,
): Promise<boolean> {
  const alvo = hashGuardado ? hashGuardado : await hashFicticio();
  let confere: boolean;
  try {
    confere = await verify(alvo, normalizarSenha(senha));
  } catch {
    // Hash corrompido ou de formato desconhecido: trata como senha errada.
    return false;
  }
  return hashGuardado ? confere : false;
}

/**
 * Verdadeiro se o hash não foi feito com o algoritmo, a versão e os parâmetros atuais
 * (ou se não dá para ler): quem entrou com sucesso deve ter a senha re-hasheada.
 */
export function precisaRehash(hashGuardado: string): boolean {
  try {
    const p = parseOptions(hashGuardado);
    return (
      p.algorithm !== ARGON2ID ||
      p.version !== VERSAO_0X13 ||
      p.memoryCost !== PARAMETROS_ARGON2.memoryCost ||
      p.timeCost !== PARAMETROS_ARGON2.timeCost ||
      p.parallelism !== PARAMETROS_ARGON2.parallelism
    );
  } catch {
    return true;
  }
}

let ficticio: Promise<string> | undefined;

/**
 * Gera já o hash fictício (usado contra e-mail inexistente). Chamado na subida do servidor, para
 * o primeiro login de conta inexistente não gastar mais tempo que os seguintes (o que o
 * denunciaria) nem competir com o primeiro login de verdade.
 */
export async function aquecerHashFicticio(): Promise<void> {
  await hashFicticio();
}

/** Hash de uma senha aleatória descartada, gerado uma vez por processo. */
function hashFicticio(): Promise<string> {
  ficticio ??= hash(`ficticio-${crypto.randomUUID()}-${crypto.randomUUID()}`, OPCOES);
  return ficticio;
}
