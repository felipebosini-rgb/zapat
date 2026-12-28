import type { Plataforma } from "../db/plataforma.ts";
import { senhaParaConferir } from "../dominio/senha.ts";
import { normalizarIp } from "../seguranca/ip.ts";
import { verificarSenha } from "../seguranca/senha-hash.ts";
import { sha256 } from "../seguranca/token.ts";
import type { SessaoAtual } from "./sessao.ts";

/**
 * Senha de novo (B2a, PR B, etapa 1): o dono digita a própria senha antes de confirmar a conta do
 * Mercado Pago. Usa o mesmo limite atômico e a mesma conferência do login, com uma chave própria.
 * Não grava nada em log: a senha, o e-mail e o nome da conta ficam fora daqui.
 */

/** `encerrada`: a sessão deixou de valer durante a conferência; nada deve ser confirmado. */
export type ResultadoSenhaDeNovo = "certa" | "errada" | "bloqueada" | "encerrada";

export async function conferirSenhaDeNovo(
  plataforma: Pick<
    Plataforma,
    "reservarTentativaLogin" | "credencialParaLogin" | "registrarSenhaDeNovo" | "sessaoPorToken"
  >,
  p: { readonly sessao: SessaoAtual; readonly ip: string | undefined; readonly senha: string },
): Promise<ResultadoSenhaDeNovo> {
  // Chave da CONTA, e não a do login (que é o hash do e-mail): quem achasse a sessão aberta no balcão
  // bloquearia o login do dono errando a senha 10 vezes.
  const chave = sha256(`senha-de-novo:${p.sessao.contaId}`);
  const tentativa = await plataforma.reservarTentativaLogin(chave, normalizarIp(p.ip));
  if (tentativa === null) {
    return "bloqueada";
  }
  const credencial = await plataforma.credencialParaLogin(p.sessao.email);
  const hashAlvo =
    credencial?.ativo && credencial.contaId === p.sessao.contaId ? credencial.senhaHash : null;
  const preparada = senhaParaConferir(p.senha);
  const confere = preparada !== null && (await verificarSenha(hashAlvo, preparada));
  // Com sessão inválida o registro não grava e não dá erro; por isso a sessão é relida antes de
  // devolver "certa" (a sessão pode ter sido encerrada durante a conferência).
  await plataforma.registrarSenhaDeNovo(p.sessao.tokenHash, tentativa, confere);
  if (!confere) {
    return "errada";
  }
  const sessaoAgora = await plataforma.sessaoPorToken(p.sessao.tokenHash);
  return sessaoAgora === null ? "encerrada" : "certa";
}
