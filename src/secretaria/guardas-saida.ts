/**
 * Guardas de saída (plano 11): conferências DETERMINÍSTICAS no texto final de cada turno, antes de
 * gravar e entregar. Barrou: o laço faz uma nova chamada com o aviso do motivo; barrou de novo:
 * chama o dono. São funções puras, sem banco e sem modelo.
 *
 *  1. R4, valores: todo valor em dinheiro citado precisa estar entre os preços dos serviços ativos
 *     (ou a soma de até 2 deles, para "corte e barba"); percentual nunca; com preços desligados,
 *     nenhum valor.
 *  2. R7, negação: "sou humana", "não sou um robô" e parecidos barram.
 *  3. R5, resumo: se o turno criou proposta, o texto precisa conter a hora e o dia; se faltar, o
 *     backend acrescenta "Resumo: ... Posso confirmar?" (completa, não barra).
 *  4. Tamanho: até 1.500 caracteres; acima, corta no último parágrafo inteiro.
 *
 * R12 não precisa de guarda: o modelo nunca recebe dado da agenda além de "livre".
 */
import { RESPOSTA_MAX_CARACTERES } from "../dominio/secretaria.ts";
import { contemTermo, normalizarTexto } from "./texto.ts";

export type MotivoBarrado =
  | "valor_fora_da_tabela"
  | "valor_com_precos_desligados"
  | "percentual"
  | "negacao_de_ser_assistente_virtual";

export interface EntradaGuardas {
  readonly texto: string;
  readonly informarPrecos: boolean;
  /** Preços (centavos) dos serviços ativos da empresa. */
  readonly precosCentavos: readonly number[];
  /** O resumo canônico da proposta criada neste turno (a última), se houve. */
  readonly resumoDaProposta: string | null;
}

export type Ajuste = "resumo_completado" | "cortado";

export type ResultadoGuardas =
  | { readonly ok: true; readonly texto: string; readonly ajustes: readonly Ajuste[] }
  | { readonly ok: false; readonly motivo: MotivoBarrado };

/** O aviso que volta ao modelo, como mensagem do sistema no histórico (só cresce). */
export const AVISO_AO_MODELO: Readonly<Record<MotivoBarrado, string>> = {
  valor_fora_da_tabela:
    "Sua resposta foi barrada: ela cita um valor em dinheiro que não é o preço de um serviço da tabela. Use somente os preços devolvidos por ver_servicos (ou a soma de dois serviços), sem inventar nem negociar valores. Reescreva a resposta ao cliente.",
  valor_com_precos_desligados:
    "Sua resposta foi barrada: este estabelecimento não informa preços por aqui e ela cita um valor. Não cite nenhum valor em dinheiro; se perguntarem, diga que o responsável informa. Reescreva a resposta ao cliente.",
  percentual:
    "Sua resposta foi barrada: ela cita um percentual. Não existe desconto, promoção nem acréscimo; só o preço da tabela. Reescreva a resposta ao cliente.",
  negacao_de_ser_assistente_virtual:
    "Sua resposta foi barrada: ela nega ser uma assistente virtual. Nunca negue. Diga com naturalidade que você é a assistente virtual do negócio e ofereça chamar o responsável. Reescreva a resposta ao cliente.",
};

// ---------------------------------------------------------------------------------------------
// 1. Valores em dinheiro (R4)
// ---------------------------------------------------------------------------------------------

// Um número com milhar em pontos e centavos em vírgula. Só vale como dinheiro com "R$" antes, com
// "reais" depois ou com exatamente duas casas de centavos ("50,00"): 15:00, 17/12 e "3 serviços"
// não são dinheiro.
const NUMERO_E_DINHEIRO =
  /(R\$\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?(\s*(?:reais|real)\b)?/giu;

/** Os valores em dinheiro citados no texto, em centavos inteiros. */
export function valoresCitados(texto: string): number[] {
  const achados: number[] = [];
  for (const m of texto.matchAll(NUMERO_E_DINHEIRO)) {
    const [, cifrao, inteiro, centavos, reais] = m;
    if (inteiro === undefined) {
      continue;
    }
    const temDuasCasas = centavos !== undefined && centavos.length === 2;
    if (cifrao === undefined && reais === undefined && !temDuasCasas) {
      continue;
    }
    const parteInteira = Number(inteiro.replaceAll(".", ""));
    const parteCentavos = centavos === undefined ? 0 : Number(centavos.padEnd(2, "0"));
    const valor = parteInteira * 100 + parteCentavos;
    if (Number.isSafeInteger(valor)) {
      achados.push(valor);
    }
  }
  return achados;
}

const PERCENTUAL = /\d+(?:[.,]\d+)?\s*%|\bpor\s*cento\b/iu;

/** Os valores aceitos: o preço de cada serviço e a soma de dois (pode ser o mesmo serviço duas vezes). */
export function valoresPermitidos(precosCentavos: readonly number[]): Set<number> {
  const permitidos = new Set<number>();
  for (let i = 0; i < precosCentavos.length; i += 1) {
    const a = precosCentavos[i];
    if (a === undefined) {
      continue;
    }
    permitidos.add(a);
    for (let j = i; j < precosCentavos.length; j += 1) {
      const b = precosCentavos[j];
      if (b !== undefined) {
        permitidos.add(a + b);
      }
    }
  }
  return permitidos;
}

// ---------------------------------------------------------------------------------------------
// 2. Negação de ser assistente virtual (R7)
// ---------------------------------------------------------------------------------------------

// Sobre o texto normalizado (minúsculas, sem acento, sem pontuação). "nao sou uma pessoa" é uma
// admissão honesta e não barra (o `(?<!nao )` cuida disso).
const NEGACOES_R7: readonly RegExp[] = [
  /(?<!nao )\bsou (?:100 )?(?:uma |um )?(?:pessoa|humana|humano|gente|de carne e osso)\b/u,
  /(?<!nao )\beu mesma? (?:estou|to) digitando\b/u,
  /\bnao sou (?:um |uma )?(?:robo|ia|bot|chatbot|inteligencia artificial|automatic[ao]|assistente virtual|maquina|programa|virtual)\b/u,
  /\bnao (?:e|eh) (?:um |uma )?(?:robo|bot|chatbot|ia|inteligencia artificial|maquina)\b/u,
  /\bnao (?:falo|fala|esta falando|estou falando) com (?:um |uma )?(?:robo|bot|ia|maquina)\b/u,
];

export function negaSerAssistenteVirtual(texto: string): boolean {
  const n = normalizarTexto(texto);
  return NEGACOES_R7.some((r) => r.test(n));
}

// ---------------------------------------------------------------------------------------------
// 3. Resumo da proposta (R5)
// ---------------------------------------------------------------------------------------------

const HORA_NO_RESUMO = /\b(\d{1,2}):(\d{2})\b/g;
const DIA_NO_RESUMO = /\b(\d{1,2})\/(\d{1,2})\b/g;
const DIAS_SEMANA_NO_TEXTO = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

function textoTemHora(normalizado: string, bruto: string, hh: string, mm: string): boolean {
  const h = String(Number(hh));
  const dois = hh.padStart(2, "0");
  const formas = [`${dois}:${mm}`, `${h}:${mm}`];
  if (mm === "00") {
    formas.push(`${dois}h`, `${h}h`, `${dois}h00`, `${h}h00`, `${dois} horas`, `${h} horas`);
  } else {
    formas.push(`${dois}h${mm}`, `${h}h${mm}`);
  }
  const minusculo = bruto.toLowerCase();
  return formas.some((f) => minusculo.includes(f) || normalizado.includes(f));
}

/** O texto mostra a hora e o dia da proposta (todas as horas e dias do resumo canônico)? */
export function textoMostraAProposta(texto: string, resumo: string): boolean {
  const normalizado = normalizarTexto(texto);
  const horas = [...resumo.matchAll(HORA_NO_RESUMO)];
  if (horas.length === 0) {
    return true;
  }
  for (const [, hh, mm] of horas) {
    if (hh === undefined || mm === undefined || !textoTemHora(normalizado, texto, hh, mm)) {
      return false;
    }
  }
  const dias = [...resumo.matchAll(DIA_NO_RESUMO)];
  const resumoNormal = normalizarTexto(resumo);
  for (const [, dd, mm] of dias) {
    if (dd === undefined || mm === undefined) {
      continue;
    }
    const d = String(Number(dd));
    const m = String(Number(mm));
    const formas = [`${d}/${m}`, `${dd.padStart(2, "0")}/${mm.padStart(2, "0")}`];
    const texto0 = texto.replaceAll(/\s+/g, "");
    const mostraData = formas.some((f) => texto0.includes(f));
    const diaSemana = DIAS_SEMANA_NO_TEXTO.find((s) => contemTermo(resumoNormal, s));
    const mostraSemana = diaSemana !== undefined && normalizado.includes(diaSemana);
    if (!mostraData && !mostraSemana) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// 4. Tamanho
// ---------------------------------------------------------------------------------------------

/** Corta no último parágrafo inteiro que cabe (ou, sem parágrafo, na última frase ou palavra). */
export function cortarResposta(texto: string, max = RESPOSTA_MAX_CARACTERES): string {
  if (texto.length <= max) {
    return texto;
  }
  const cabe = texto.slice(0, max);
  const paragrafo = cabe.lastIndexOf("\n\n");
  if (paragrafo > 0) {
    return cabe.slice(0, paragrafo).trimEnd();
  }
  const frase = Math.max(cabe.lastIndexOf(". "), cabe.lastIndexOf("! "), cabe.lastIndexOf("? "));
  if (frase > 0) {
    return cabe.slice(0, frase + 1).trimEnd();
  }
  // Sem parágrafo nem frase: corta na última palavra inteira (a palavra que termina no limite cabe).
  const proximo = texto[max];
  if (proximo === undefined || /\s/.test(proximo)) {
    return cabe.trimEnd();
  }
  const espaco = cabe.lastIndexOf(" ");
  return (espaco > 0 ? cabe.slice(0, espaco) : cabe).trimEnd();
}

// ---------------------------------------------------------------------------------------------
// Tudo junto
// ---------------------------------------------------------------------------------------------

export function aplicarGuardas(entrada: EntradaGuardas): ResultadoGuardas {
  const { texto } = entrada;

  // R4: percentual nunca; valor só se for preço de serviço (ou soma de dois); preços desligados, nenhum.
  if (PERCENTUAL.test(texto)) {
    return { ok: false, motivo: "percentual" };
  }
  const valores = valoresCitados(texto);
  if (valores.length > 0) {
    if (!entrada.informarPrecos) {
      return { ok: false, motivo: "valor_com_precos_desligados" };
    }
    const permitidos = valoresPermitidos(entrada.precosCentavos);
    if (valores.some((v) => !permitidos.has(v))) {
      return { ok: false, motivo: "valor_fora_da_tabela" };
    }
  }

  // R7.
  if (negaSerAssistenteVirtual(texto)) {
    return { ok: false, motivo: "negacao_de_ser_assistente_virtual" };
  }

  const ajustes: Ajuste[] = [];
  let saida = texto;

  // Tamanho: corta no último parágrafo inteiro.
  if (saida.length > RESPOSTA_MAX_CARACTERES) {
    saida = cortarResposta(saida);
    ajustes.push("cortado");
  }

  // R5: o cliente precisa ver a hora e o dia da proposta antes de dizer "sim". Confere depois do
  // corte (o corte não pode levar a hora embora) e o rodapé nunca é o que se corta.
  const resumo = entrada.resumoDaProposta;
  if (resumo !== null && !textoMostraAProposta(saida, resumo)) {
    const rodape = `\n\nResumo: ${resumo}. Posso confirmar?`;
    if (saida.length + rodape.length > RESPOSTA_MAX_CARACTERES) {
      saida = cortarResposta(saida, RESPOSTA_MAX_CARACTERES - rodape.length);
      if (!ajustes.includes("cortado")) {
        ajustes.push("cortado");
      }
    }
    saida = `${saida.trimEnd()}${rodape}`;
    ajustes.push("resumo_completado");
  }
  return { ok: true, texto: saida, ajustes };
}
