/** Formatação do relatório. O dinheiro nunca passa por ponto flutuante (R13): só `bigint`. */

const MICROCENTAVOS_POR_REAL = 100_000_000n;
const MICROCENTAVOS_POR_DECIMO_DE_MILESIMO = 10_000n;

/** Arredonda para o inteiro mais próximo (metade para cima); `den` positivo. */
export function divisaoArredondada(num: bigint, den: bigint): bigint {
  if (den <= 0n) {
    throw new Error("divisor inválido");
  }
  return (num + den / 2n) / den;
}

/**
 * Microcentavos (milionésimo de centavo) em reais com 4 casas, arredondando a metade para cima:
 * `1_230_000n` vira "R$ 0,0123". Milhar com ponto ("R$ 1.234,5678").
 */
export function formatarReais(microcentavos: bigint): string {
  if (microcentavos < 0n) {
    throw new Error("custo negativo");
  }
  const decimosDeMilesimo = divisaoArredondada(microcentavos, MICROCENTAVOS_POR_DECIMO_DE_MILESIMO);
  const inteiros = decimosDeMilesimo / 10_000n;
  const casas = String(decimosDeMilesimo % 10_000n).padStart(4, "0");
  const comMilhar = String(inteiros).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${comMilhar},${casas}`;
}

/** Custo médio em microcentavos (inteiro, arredondado). */
export function mediaDeMicrocentavos(valores: readonly bigint[]): bigint {
  if (valores.length === 0) {
    return 0n;
  }
  return divisaoArredondada(
    valores.reduce((a, b) => a + b, 0n),
    BigInt(valores.length),
  );
}

export function maximoDeMicrocentavos(valores: readonly bigint[]): bigint {
  let maior = 0n;
  for (const v of valores) {
    if (v > maior) {
      maior = v;
    }
  }
  return maior;
}

/** "87,5 %" (uma casa); "-" quando não há base. */
export function formatarPorcentagem(parte: number, total: number): string {
  if (total <= 0) {
    return "-";
  }
  const decimos = Math.round((parte * 1000) / total);
  return `${Math.floor(decimos / 10)},${decimos % 10} %`;
}

/** "4,2 s" a partir de milissegundos; "-" quando não há base. */
export function formatarSegundos(ms: number | null): string {
  if (ms === null) {
    return "-";
  }
  const decimos = Math.round(ms / 100);
  return `${Math.floor(decimos / 10)},${decimos % 10} s`;
}

export function formatarMedia(soma: number, total: number): string {
  if (total <= 0) {
    return "-";
  }
  const centesimos = Math.round((soma * 100) / total);
  return `${Math.floor(centesimos / 100)},${String(centesimos % 100).padStart(2, "0")}`;
}

export { MICROCENTAVOS_POR_REAL };
