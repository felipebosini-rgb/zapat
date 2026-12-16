/**
 * Dinheiro em centavos inteiros (R13): nunca ponto flutuante. A conversão do texto digitado
 * ("90", "90,5", "1.234,56") é feita só com texto e inteiros.
 */

/** Maior preço aceito: R$ 1.000.000,00 (igual ao CHECK de public.servicos.preco_centavos). */
export const PRECO_MAXIMO_CENTAVOS = 100_000_000;

export type ResultadoPreco =
  | { readonly ok: true; readonly centavos: number }
  | { readonly ok: false; readonly motivo: "vazio" | "formato" | "negativo" | "grande" };

// Reais com ou sem separador de milhar (só ponto, de três em três), vírgula e até 2 casas.
// "90.50" (ponto como decimal) não passa: seria ambíguo com milhar, então pedimos a vírgula.
const FORMATO_PRECO = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/;

/** Converte "R$ 1.234,56", "90,5", "90" em centavos exatos. */
export function lerPreco(texto: string): ResultadoPreco {
  const limpo = texto.replace(/^\s*R\$\s*/i, "").trim();
  if (limpo === "") {
    return { ok: false, motivo: "vazio" };
  }
  if (limpo.startsWith("-")) {
    return { ok: false, motivo: "negativo" };
  }
  if (!FORMATO_PRECO.test(limpo)) {
    return { ok: false, motivo: "formato" };
  }
  const [inteiro = "", decimais = ""] = limpo.split(",");
  const reais = inteiro.replaceAll(".", "").replace(/^0+(?=\d)/, "");
  if (reais.length > 9) {
    return { ok: false, motivo: "grande" };
  }
  const centavos = Number(reais) * 100 + Number(decimais.padEnd(2, "0"));
  if (centavos > PRECO_MAXIMO_CENTAVOS) {
    return { ok: false, motivo: "grande" };
  }
  return { ok: true, centavos };
}

function partes(centavos: number): { reais: number; cent: string } {
  if (!Number.isSafeInteger(centavos) || centavos < 0) {
    throw new RangeError("centavos deve ser um inteiro maior ou igual a zero");
  }
  return { reais: Math.floor(centavos / 100), cent: String(centavos % 100).padStart(2, "0") };
}

function comMilhares(reais: number): string {
  return String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** "R$ 1.234,56" para a tela. */
export function formatarReais(centavos: number): string {
  const { reais, cent } = partes(centavos);
  return `R$ ${comMilhares(reais)},${cent}`;
}

/** "1234,56" para repopular o campo do formulário (sem R$ e sem ponto de milhar). */
export function centavosParaCampo(centavos: number): string {
  const { reais, cent } = partes(centavos);
  return `${reais},${cent}`;
}
