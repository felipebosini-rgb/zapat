import { ehSenhaComum } from "../seguranca/senhas-comuns.ts";

/** Política de senha da fatia 1.2a: 8 a 128 caracteres, NFKC, sem senhas comuns. */
export const SENHA_MINIMO = 8;
export const SENHA_MAXIMO = 128;

export type MotivoSenhaRecusada = "curta" | "longa" | "comum";

export type ResultadoSenha =
  | { readonly ok: true; readonly senha: string }
  | { readonly ok: false; readonly motivo: MotivoSenhaRecusada; readonly mensagem: string };

const MENSAGENS: Readonly<Record<MotivoSenhaRecusada, string>> = {
  curta: `A senha precisa ter pelo menos ${SENHA_MINIMO} caracteres.`,
  longa: `A senha pode ter no máximo ${SENHA_MAXIMO} caracteres.`,
  comum: "Esta senha é muito comum. Escolha outra, mais difícil de adivinhar.",
};

/** NFKC: "ｓｅｎｈａ" e "senha" viram a mesma coisa; evita senhas diferentes por teclado ou colagem. */
export function normalizarSenha(senha: string): string {
  return senha.normalize("NFKC");
}

/** Tamanho em caracteres (pontos de código), não em unidades UTF-16. */
function tamanho(texto: string): number {
  return Array.from(texto).length;
}

/**
 * Valida uma senha NOVA (cadastro e redefinição). Devolve a senha normalizada, que é a que deve ir
 * para o hash. Não apara espaços: espaços fazem parte da senha.
 */
export function validarSenha(senha: unknown): ResultadoSenha {
  if (typeof senha !== "string") {
    return { ok: false, motivo: "curta", mensagem: MENSAGENS.curta };
  }
  const normalizada = normalizarSenha(senha);
  const n = tamanho(normalizada);
  if (n < SENHA_MINIMO) {
    return { ok: false, motivo: "curta", mensagem: MENSAGENS.curta };
  }
  if (n > SENHA_MAXIMO) {
    return { ok: false, motivo: "longa", mensagem: MENSAGENS.longa };
  }
  if (ehSenhaComum(normalizada)) {
    return { ok: false, motivo: "comum", mensagem: MENSAGENS.comum };
  }
  return { ok: true, senha: normalizada };
}

/**
 * Prepara a senha digitada no LOGIN: normaliza e limita o tamanho (evita gastar Argon2 com texto
 * enorme). Não aplica a lista de comuns: senhas antigas continuam entrando. Null = nem tentar.
 */
export function senhaParaConferir(senha: unknown): string | null {
  if (typeof senha !== "string") {
    return null;
  }
  const normalizada = normalizarSenha(senha);
  if (normalizada.length === 0 || tamanho(normalizada) > SENHA_MAXIMO) {
    return null;
  }
  return normalizada;
}
