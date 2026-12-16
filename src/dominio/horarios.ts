/** Horário de funcionamento: dias da semana, intervalos e validação (início antes do fim, sem sobreposição). */

/** 0 = domingo ... 6 = sábado (igual a public.horarios_funcionamento.dia_semana). */
export type DiaSemana = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const NOMES_DIAS: Readonly<Record<DiaSemana, string>> = {
  0: "Domingo",
  1: "Segunda-feira",
  2: "Terça-feira",
  3: "Quarta-feira",
  4: "Quinta-feira",
  5: "Sexta-feira",
  6: "Sábado",
};

/** Ordem na tela: a semana começa na segunda. */
export const DIAS_NA_TELA: readonly DiaSemana[] = [1, 2, 3, 4, 5, 6, 0];

/** No máximo dois intervalos por dia (ex.: manhã e tarde). */
export const INTERVALOS_POR_DIA = 2;

export interface Intervalo {
  /** "HH:MM" (24 h). */
  readonly inicio: string;
  readonly fim: string;
}

/** "9:00", "09:00", "09:00:00" viram "09:00". null se não for uma hora válida (00:00 a 23:59). */
export function lerHora(texto: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::00)?$/.exec(texto.trim());
  if (!m) {
    return null;
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) {
    return null;
  }
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export type ErroIntervalo = "incompleto" | "hora_invalida" | "fim_antes_do_inicio";

/** Valida um intervalo digitado (os dois campos vazios = sem intervalo, tratado por quem chama). */
export function validarIntervalo(
  inicio: string,
  fim: string,
): { ok: true; intervalo: Intervalo } | { ok: false; erro: ErroIntervalo } {
  if (inicio.trim() === "" || fim.trim() === "") {
    return { ok: false, erro: "incompleto" };
  }
  const i = lerHora(inicio);
  const f = lerHora(fim);
  if (i === null || f === null) {
    return { ok: false, erro: "hora_invalida" };
  }
  if (i >= f) {
    return { ok: false, erro: "fim_antes_do_inicio" };
  }
  return { ok: true, intervalo: { inicio: i, fim: f } };
}

/** Há sobreposição entre algum par? Intervalos que só se encostam (12:00 e 12:00) não se sobrepõem. */
export function haSobreposicao(intervalos: readonly Intervalo[]): boolean {
  const ordenados = [...intervalos].sort((a, b) =>
    a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0,
  );
  for (let i = 1; i < ordenados.length; i++) {
    const anterior = ordenados[i - 1];
    const atual = ordenados[i];
    if (anterior && atual && atual.inicio < anterior.fim) {
      return true;
    }
  }
  return false;
}
