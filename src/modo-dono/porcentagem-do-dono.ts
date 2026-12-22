/**
 * A porcentagem de desconto que o modelo copia (R18, fatia 2.1c-1). Puro: sem banco, sem modelo.
 * Como no valor do dono (`valor-do-dono.ts`), o modelo só COPIA o número que o dono escreveu; aqui
 * o backend confere que ele está mesmo nas mensagens do dono deste turno.
 *
 * Só conta como porcentagem escrita o inteiro de 1 a 3 dígitos, de 0 a 100, seguido de "%",
 * "por cento" ou "porcento", sem letra, "/", ":", "@", "#" ou hífen de dígito colados antes.
 * "15,5%" é o número "15,5": não é inteiro, não vira 15 nem 5. "sem desconto" e "nenhum desconto"
 * valem 0.
 */

export type MotivoPorcentagemDoDono =
  /** O dono não escreveu essa porcentagem (ou o modelo não mandou nada): peça para ele escrever. */
  | "porcentagem_nao_escrita"
  /** Não é um inteiro de 1 a 3 dígitos ("15,5", "quinze", "-15", "1000"). */
  | "porcentagem_ilegivel"
  /** Passa de 100%. */
  | "porcentagem_alta";

export type ResultadoPorcentagemDoDono =
  | { readonly ok: true; readonly percentual: number }
  | { readonly ok: false; readonly motivo: MotivoPorcentagemDoDono };

/** Uma sequência de dígitos que pode levar pontos e vírgulas no meio ("15,5"), como no leitor de valor. */
const NUMERO = /\d+(?:[.,]\d+)*/gu;

/** Um inteiro de 1 a 3 dígitos, que é o único formato de porcentagem escrita. */
const INTEIRO_DE_ATE_TRES_DIGITOS = /^\d{1,3}$/u;

/** "%", "por cento" ou "porcento" logo depois do número; o texto tem de terminar ali (`(?!\p{L})`). */
const MARCA_DE_PORCENTAGEM = /^\s*(?:%|por\s+cento(?!\p{L})|porcento(?!\p{L}))/iu;

/** "%", "por cento" ou "porcento" no fim do que o modelo copiou (saem antes de conferir). */
const MARCA_NO_FIM_DO_MODELO = /\s*(?:%|por\s+cento|porcento)$/iu;

/** "sem desconto" e "nenhum desconto", como palavras inteiras, sem diferenciar maiúsculas. */
const SEM_DESCONTO = /(?<!\p{L})(?:sem|nenhum) desconto(?!\p{L})/iu;

/**
 * Letra, barra, dois-pontos, arroba, cerquilha, ponto ou vírgula colada antes: não é porcentagem
 * (",5%" e ".5%" são decimais sem o zero na frente, não o 5).
 */
const PREFIXO_QUE_IMPEDE = /[\p{L}/:@#.,]/u;

/** O número na posição `inicio` tem hífen com dígito logo antes ("10-15%"): faixa, não porcentagem. */
function faixaAntes(texto: string, inicio: number): boolean {
  const anterior = texto[inicio - 1] ?? "";
  const anteAnterior = texto[inicio - 2] ?? "";
  return /[-\u2013]/u.test(anterior) && /\d/u.test(anteAnterior);
}

/** As porcentagens (inteiros de 0 a 100) que o dono escreveu nas mensagens do turno. */
export function porcentagensEscritasPeloDono(mensagens: readonly string[]): Set<number> {
  const porcentagens = new Set<number>();
  for (const mensagem of mensagens) {
    if (SEM_DESCONTO.test(mensagem)) {
      porcentagens.add(0);
    }
    for (const achado of mensagem.matchAll(NUMERO)) {
      const inicio = achado.index ?? 0;
      const fim = inicio + achado[0].length;
      if (!INTEIRO_DE_ATE_TRES_DIGITOS.test(achado[0])) {
        continue;
      }
      const anterior = mensagem[inicio - 1] ?? "";
      if (PREFIXO_QUE_IMPEDE.test(anterior) || faixaAntes(mensagem, inicio)) {
        continue;
      }
      if (!MARCA_DE_PORCENTAGEM.test(mensagem.slice(fim))) {
        continue;
      }
      const valor = Number(achado[0]);
      if (valor <= 100) {
        porcentagens.add(valor);
      }
    }
  }
  return porcentagens;
}

/**
 * Confere a `escrita` que o modelo mandou contra as mensagens do dono deste turno. Devolve a
 * porcentagem ou a recusa fechada, nessa ordem: vazia, ilegível, alta, e por fim "não está escrita".
 */
export function conferirPorcentagemDoDono(
  escrita: string,
  mensagens: readonly string[],
): ResultadoPorcentagemDoDono {
  const limpa = escrita.trim().replace(MARCA_NO_FIM_DO_MODELO, "").trim();
  if (limpa === "") {
    return { ok: false, motivo: "porcentagem_nao_escrita" };
  }
  if (!INTEIRO_DE_ATE_TRES_DIGITOS.test(limpa)) {
    return { ok: false, motivo: "porcentagem_ilegivel" };
  }
  const percentual = Number(limpa);
  if (percentual > 100) {
    return { ok: false, motivo: "porcentagem_alta" };
  }
  if (!porcentagensEscritasPeloDono(mensagens).has(percentual)) {
    return { ok: false, motivo: "porcentagem_nao_escrita" };
  }
  return { ok: true, percentual };
}
