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

// ---------------------------------------------------------------------------------------------
// Contas exatas (fatia 2.5a, financeiro). Tudo em inteiros: centavos e pontos-base (centésimos de
// ponto percentual: 1,99 % = 199). Aqui a entrada inválida é erro (`RangeError`), no mesmo padrão
// de `formatarReais`: falhar fechado, em vez de ignorar o valor e somar algo errado em silêncio.
// ---------------------------------------------------------------------------------------------

/** Maior porcentagem aceita (20 %), em pontos-base. É o teto das taxas de cartão. */
export const PORCENTAGEM_MAXIMA_BP = 2000;

function exigirInteiro(valor: number, nome: string): void {
  if (!Number.isSafeInteger(valor)) {
    throw new RangeError(`${nome} deve ser um inteiro seguro`);
  }
}

/** Soma de centavos. Todo valor precisa ser inteiro seguro e o total também (senão `RangeError`). */
export function soma(valores: readonly number[]): number {
  let total = 0;
  for (const v of valores) {
    exigirInteiro(v, "valor");
    total += v;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError("a soma passou do maior inteiro seguro");
    }
  }
  return total;
}

/**
 * Divide `totalCentavos` em `partes` iguais; a sobra vai na última (10000 em 3 = 3333, 3333, 3334).
 * `RangeError` se o total for negativo ou não inteiro, ou se as partes não forem um inteiro de 1 em diante.
 */
export function rateio(totalCentavos: number, partes: number): number[] {
  exigirInteiro(totalCentavos, "total");
  exigirInteiro(partes, "partes");
  if (totalCentavos < 0) {
    throw new RangeError("total não pode ser negativo");
  }
  if (partes < 1) {
    throw new RangeError("partes deve ser pelo menos 1");
  }
  const base = Math.trunc(totalCentavos / partes);
  const lista: number[] = new Array<number>(partes).fill(base);
  lista[partes - 1] = totalCentavos - base * (partes - 1);
  return lista;
}

/**
 * `centavos × basisPoints ÷ 10000`, arredondado meio para cima, em BigInt (conta exata). É a mesma
 * conta do banco: `(c::bigint * bp + 5000) / 10000`. `RangeError` se algum for negativo ou não inteiro.
 */
export function pct(centavos: number, basisPoints: number): number {
  exigirInteiro(centavos, "centavos");
  exigirInteiro(basisPoints, "basisPoints");
  if (centavos < 0 || basisPoints < 0) {
    throw new RangeError("centavos e basisPoints não podem ser negativos");
  }
  const resultado = (BigInt(centavos) * BigInt(basisPoints) + 5000n) / 10000n;
  const numero = Number(resultado);
  exigirInteiro(numero, "resultado");
  return numero;
}

export type ResultadoPorcentagem =
  | { readonly ok: true; readonly bp: number }
  | { readonly ok: false; readonly motivo: "vazio" | "formato" | "negativo" | "grande" };

// Inteiro com vírgula decimal opcional e até 2 casas. Ponto não vale (seria ambíguo, como no preço).
const FORMATO_PORCENTAGEM = /^\d+(?:,\d{1,2})?$/;

/** Converte "1,99" ou " 3,5 % " em pontos-base (199 e 350). Aceita de 0 a 20 %. */
export function lerPorcentagem(texto: string): ResultadoPorcentagem {
  const limpo = texto.replace(/%\s*$/, "").trim();
  if (limpo === "") {
    return { ok: false, motivo: "vazio" };
  }
  if (limpo.startsWith("-")) {
    return { ok: false, motivo: "negativo" };
  }
  if (!FORMATO_PORCENTAGEM.test(limpo)) {
    return { ok: false, motivo: "formato" };
  }
  const [inteiro = "", decimais = ""] = limpo.split(",");
  const parteInteira = inteiro.replace(/^0+(?=\d)/, "");
  if (parteInteira.length > 3) {
    return { ok: false, motivo: "grande" };
  }
  const bp = Number(parteInteira) * 100 + Number(decimais.padEnd(2, "0"));
  if (bp > PORCENTAGEM_MAXIMA_BP) {
    return { ok: false, motivo: "grande" };
  }
  return { ok: true, bp };
}

/** 199 vira "1,99 %". Sempre com duas casas ("2,00 %"). */
export function formatarPorcentagem(bp: number): string {
  exigirInteiro(bp, "bp");
  if (bp < 0) {
    throw new RangeError("bp não pode ser negativo");
  }
  return `${Math.floor(bp / 100)},${String(bp % 100).padStart(2, "0")} %`;
}

/** Como `formatarReais`, mas aceita negativo ("sobrou" pode ser menor que zero): "−R$ 12,00" (U+2212). */
export function formatarSaldo(centavos: number): string {
  exigirInteiro(centavos, "centavos");
  const texto = formatarReais(Math.abs(centavos));
  return centavos < 0 ? `\u2212${texto}` : texto;
}
