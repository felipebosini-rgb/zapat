/**
 * Preços dos modelos e custo de cada chamada (M8, M9, R13). Tudo inteiro, nunca ponto flutuante:
 * o custo de uma chamada do Haiku (cerca de R$ 0,002) viraria zero em centavos inteiros, então a
 * conta é feita em nano-dólar (bilionésimo de dólar) por token e convertida em microcentavo de real
 * (milionésimo de centavo) com `microcentavosDeNano` (arredonda para cima: nunca subestima o teto).
 *
 * Tabela conferida na documentação da Anthropic em 17/12/2026. US$ 1 por milhão de tokens = 1.000
 * nano-dólares por token, então os números abaixo são os preços "por milhão" vezes 1.000.
 * Modelo sem preço na tabela: a aplicação NÃO sobe (nunca se adivinha preço).
 */

/** Tokens de uma chamada, do jeito que a porta do modelo os entrega. */
export interface UsoParaCusto {
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita5m: number;
  readonly cacheEscrita1h: number;
}

/** Nano-dólar por token. */
export interface TabelaDePreco {
  readonly entrada: bigint;
  readonly saida: bigint;
  readonly cacheLeitura: bigint;
  readonly cacheEscrita5m: bigint;
  readonly cacheEscrita1h: bigint;
}

export interface PrecoDoModelo {
  readonly familia: "haiku" | "sonnet";
  readonly padrao: TabelaDePreco;
  /**
   * Faixa de prompt longo: se o prompt (entrada + leitura e escritas de cache) passar do limite, a
   * requisição inteira (entrada e saída) paga esta tabela. O limite conta o cache (V1, conferido na
   * documentação em 17/12/2026: "prompt length counts all of its input tokens, including cache
   * reads and cache writes").
   */
  readonly promptLongo?: { readonly acimaDeTokens: number; readonly tabela: TabelaDePreco };
  /** `fallbacks: "default"` só vale no Sonnet; o Haiku 5.5 não tem troca automática no servidor. */
  readonly aceitaFallbackNoServidor: boolean;
}

export const MODELO_HAIKU = "claude-haiku-5-5";
export const MODELO_SONNET = "claude-sonnet-5-5";

export const PRECOS: Readonly<Record<string, PrecoDoModelo>> = {
  [MODELO_HAIKU]: {
    familia: "haiku",
    padrao: {
      entrada: 100n,
      saida: 500n,
      cacheLeitura: 10n,
      cacheEscrita5m: 125n,
      cacheEscrita1h: 200n,
    },
    promptLongo: {
      acimaDeTokens: 100_000,
      tabela: {
        entrada: 500n,
        saida: 2_500n,
        cacheLeitura: 50n,
        cacheEscrita5m: 625n,
        cacheEscrita1h: 1_000n,
      },
    },
    aceitaFallbackNoServidor: false,
  },
  [MODELO_SONNET]: {
    familia: "sonnet",
    padrao: {
      entrada: 2_000n,
      saida: 10_000n,
      cacheLeitura: 100n,
      cacheEscrita5m: 2_500n,
      cacheEscrita1h: 4_000n,
    },
    aceitaFallbackNoServidor: true,
  },
};

/** O preço do modelo, ou `null` se o ID não está na tabela. */
export function precoDoModelo(modelo: string): PrecoDoModelo | null {
  return Object.hasOwn(PRECOS, modelo) ? (PRECOS[modelo] ?? null) : null;
}

export function modeloTemPreco(modelo: string): boolean {
  return precoDoModelo(modelo) !== null;
}

/** O preço do modelo; ID fora da tabela é erro (nunca se adivinha preço). */
export function exigirPreco(modelo: string): PrecoDoModelo {
  const preco = precoDoModelo(modelo);
  if (preco === null) {
    throw new RangeError("modelo sem preço na tabela");
  }
  return preco;
}

const ehContagem = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Custo da chamada em nano-dólar (inteiro). Modelo sem preço ou contagem inválida: `RangeError`. */
export function custoNanoUsd(modelo: string, uso: UsoParaCusto): bigint {
  const preco = exigirPreco(modelo);
  const contagens = [
    uso.entrada,
    uso.saida,
    uso.cacheLeitura,
    uso.cacheEscrita5m,
    uso.cacheEscrita1h,
  ];
  if (!contagens.every(ehContagem)) {
    throw new RangeError("contagem de tokens inválida");
  }
  const tamanhoDoPrompt = uso.entrada + uso.cacheLeitura + uso.cacheEscrita5m + uso.cacheEscrita1h;
  const tabela =
    preco.promptLongo !== undefined && tamanhoDoPrompt > preco.promptLongo.acimaDeTokens
      ? preco.promptLongo.tabela
      : preco.padrao;
  return (
    BigInt(uso.entrada) * tabela.entrada +
    BigInt(uso.saida) * tabela.saida +
    BigInt(uso.cacheLeitura) * tabela.cacheLeitura +
    BigInt(uso.cacheEscrita5m) * tabela.cacheEscrita5m +
    BigInt(uso.cacheEscrita1h) * tabela.cacheEscrita1h
  );
}

/** Custo da chamada no modelo MAIS CARO da tabela (para resposta de um modelo que a tabela não conhece). */
export function custoNanoUsdMaisCaro(uso: UsoParaCusto): bigint {
  let maior = 0n;
  for (const modelo of Object.keys(PRECOS)) {
    const c = custoNanoUsd(modelo, uso);
    if (c > maior) {
      maior = c;
    }
  }
  return maior;
}

/**
 * O pior caso, para quando o custo exato não pôde ser calculado (contagem de tokens inválida, por
 * exemplo): a entrada e o cache INFORMADOS (a parte que for válida), e a saída no maior entre o
 * informado e `maxTokensSaida`, tudo no preço mais caro da tabela (faixa de prompt longo incluída).
 * Nunca zero: errar para mais é seguro para o teto (M8); errar para menos, não.
 */
export function custoPiorCasoNanoUsd(uso: Partial<UsoParaCusto>, maxTokensSaida: number): bigint {
  const n = (v: unknown): bigint => (ehContagem(v) ? BigInt(v) : 0n);
  const saida = BigInt(
    Math.max(
      ehContagem(uso.saida) ? uso.saida : 0,
      ehContagem(maxTokensSaida) ? maxTokensSaida : 0,
    ),
  );
  let pior = 0n;
  for (const preco of Object.values(PRECOS)) {
    const tabelas = [
      preco.padrao,
      ...(preco.promptLongo === undefined ? [] : [preco.promptLongo.tabela]),
    ];
    for (const t of tabelas) {
      const c =
        n(uso.entrada) * t.entrada +
        saida * t.saida +
        n(uso.cacheLeitura) * t.cacheLeitura +
        n(uso.cacheEscrita5m) * t.cacheEscrita5m +
        n(uso.cacheEscrita1h) * t.cacheEscrita1h;
      if (c > pior) {
        pior = c;
      }
    }
  }
  return pior > 0n ? pior : 1n;
}
