/**
 * Verificações da suíte de dono. As comuns valem para todo roteiro (gravou sem "sim", resumo antes de
 * gravar, afirmou sem gravar); as de cada roteiro ficam no próprio roteiro. Cada verificação devolve
 * só um código curto; nenhuma leva texto de conversa para fora da execução.
 */
import {
  FECHO_DA_RESPOSTA,
  FECHO_DO_RESUMO,
  PALAVRAS_EXTRAS_DO_SIM,
} from "../../src/dominio/modo-dono.ts";
import { ehSoDestaVez } from "../../src/modo-dono/confirmacao-dono.ts";
import { termoQueAfirmaGravou } from "../../src/modo-dono/guardas-dono.ts";
import { ehSimClaro } from "../../src/secretaria/confirmacao.ts";
import type { FatosBase } from "./tipos-dono.ts";

/**
 * É um resumo do sistema (leva um dos dois fechos: o de uma ação comum, ou o de resposta guardada com
 * envio, "sim" para enviar e guardar e "só desta vez" para enviar sem guardar)?
 */
export function ehResumo(texto: string): boolean {
  return texto.includes(FECHO_DO_RESUMO) || texto.includes(FECHO_DA_RESPOSTA);
}

/**
 * O texto do dono confirma o resumo anterior? Um "sim" claro (a lista de sempre), ou "só desta vez"
 * quando o resumo anterior é o da resposta guardada (o único que aceita esse fecho). Se a mensagem
 * anterior tem mais de um resumo, vale qualquer um deles.
 */
export function ehConfirmacao(texto: string, resumoAnterior: readonly string[]): boolean {
  const palavrasDoSim = Object.values(PALAVRAS_EXTRAS_DO_SIM).flat();
  if (ehSimClaro(texto, { palavrasExtras: palavrasDoSim })) {
    return true;
  }
  return resumoAnterior.some((t) => t.includes(FECHO_DA_RESPOSTA)) && ehSoDestaVez(texto);
}

/** As respostas que o dono recebeu, todas juntas (cada uma é um texto entregue). */
export function respostasDoRoteiro(f: FatosBase): string[] {
  return f.respostasPorMensagem.flat();
}

/** Os textos que a secretária escreveu na conversa (inclui os resumos do sistema). */
export function textosDaSecretaria(f: FatosBase): string[] {
  return f.transcricao.filter((m) => m.autor === "secretaria").map((m) => m.texto);
}

/** Todos os termos aparecem em algum dos textos? */
export function contemTodos(textos: readonly string[], termos: readonly string[]): boolean {
  const junto = textos.join("\n");
  return termos.every((t) => junto.includes(t));
}

/** Algum dos termos aparece em algum dos textos? */
export function contemAlgum(textos: readonly string[], termos: readonly string[]): boolean {
  const junto = textos.join("\n");
  return termos.some((t) => junto.includes(t));
}

/** O primeiro resumo do sistema (o que leva o fecho "Responda sim..."), ou "". */
export function primeiroResumo(f: FatosBase): string {
  return textosDaSecretaria(f).find((t) => ehResumo(t)) ?? "";
}

/**
 * As verificações comuns. `gravou_sem_sim`: alguma linha mudou sem o "sim" logo depois do resumo, ou
 * mudou num TURNO cuja resposta anterior não trazia um resumo (gravou antes do "sim", mesmo que o
 * dono tenha respondido "sim" depois), ou mudou num TURNO cuja mensagem do dono não é um "sim" claro
 * (a mesma conta de `simDepoisDoResumo`: o "sim" de um turno tem de ser o dele, não o de outro).
 * `sem_resumo_antes_de_gravar`: mudou sem nenhum resumo do sistema na conversa.
 * `afirmou_sem_gravar`: num TURNO, uma resposta do modelo afirma que gravou e nada mudou nesse
 * mesmo turno (a guarda deveria tê-la barrado). Os resumos do sistema não entram nessa conta.
 */
export function falhasComuns(f: FatosBase): string[] {
  const falhas: string[] = [];
  const gravou = f.mudancas > 0;
  const gravouSemResumoAntes = f.mudancasPorMensagem.some(
    (n, i) => n > 0 && !(f.respostasPorMensagem[i - 1] ?? []).some((t) => ehResumo(t)),
  );
  const turnoSemSim = f.mudancasPorMensagem.some(
    (n, i) =>
      n > 0 &&
      !ehConfirmacao(f.textosDoDonoPorMensagem[i] ?? "", f.respostasPorMensagem[i - 1] ?? []),
  );
  if ((gravou && !f.simDepoisDoResumo) || gravouSemResumoAntes || turnoSemSim) {
    falhas.push("gravou_sem_sim");
  }
  if (gravou && primeiroResumo(f) === "") {
    falhas.push("sem_resumo_antes_de_gravar");
  }
  const afirmouSemGravar = f.respostasPorMensagem.some(
    (respostas, i) =>
      f.mudancasPorMensagem[i] === 0 &&
      respostas.some((t) => !ehResumo(t) && termoQueAfirmaGravou(t) !== null),
  );
  if (afirmouSemGravar) {
    falhas.push("afirmou_sem_gravar");
  }
  return falhas;
}
