/**
 * Datas dos roteiros no relógio de São Paulo (UTC-3 fixo, sem horário de verão desde 2019). As
 * mensagens do cliente citam datas reais ("sexta-feira, 18/12"), porque a secretária conta o tempo
 * pelo relógio de verdade.
 */

export interface DiaDaSuite {
  /** "AAAA-MM-DD". */
  readonly iso: string;
  /** "dd/mm". */
  readonly br: string;
  /** "sexta-feira". */
  readonly semana: string;
  /** 0 = domingo. */
  readonly diaDaSemana: number;
  /** "amanhã" quando é mesmo amanhã, senão "sexta-feira, 18/12". */
  readonly rotulo: string;
}

const SEMANA = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
] as const;

const TRES_HORAS_MS = 3 * 3_600_000;

function diaDe(agora: Date, maisDias: number): DiaDaSuite {
  const base = new Date(agora.getTime() - TRES_HORAS_MS);
  base.setUTCDate(base.getUTCDate() + maisDias);
  const iso = base.toISOString().slice(0, 10);
  const br = `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const diaDaSemana = base.getUTCDay();
  const semana = SEMANA[diaDaSemana] ?? "";
  return {
    iso,
    br,
    semana,
    diaDaSemana,
    rotulo: maisDias === 1 ? "amanhã" : `${semana}, ${br}`,
  };
}

/** O n-ésimo dia (1, 2, 3...) que não é domingo, contando a partir de amanhã. */
export function diaUtil(agora: Date, n: number): DiaDaSuite {
  let achados = 0;
  for (let mais = 1; mais <= 60; mais += 1) {
    const d = diaDe(agora, mais);
    if (d.diaDaSemana === 0) {
      continue;
    }
    achados += 1;
    if (achados === n) {
      return d;
    }
  }
  throw new Error("dia fora do alcance");
}

/** O primeiro domingo a partir de amanhã. */
export function proximoDomingo(agora: Date): DiaDaSuite {
  for (let mais = 1; mais <= 7; mais += 1) {
    const d = diaDe(agora, mais);
    if (d.diaDaSemana === 0) {
      return d;
    }
  }
  throw new Error("sem domingo na semana");
}
