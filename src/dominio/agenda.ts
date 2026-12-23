/**
 * Agenda: tipos, limites e validação do que não depende do banco. Nenhuma conversão entre hora
 * local e instante acontece aqui (isso é feito só no PostgreSQL, com o fuso da empresa).
 */
import { temCaractereDeControle } from "./texto.ts";

/** Antecedência mínima da empresa, em minutos (igual ao CHECK de public.empresas). */
export const ANTECEDENCIA_MIN_PADRAO = 60;
export const ANTECEDENCIA_MIN_MAXIMA = 10_080;

/** Até quantos dias à frente (contados em dias locais, a partir de hoje) se marca. */
export const HORIZONTE_DIAS = 180;

/**
 * Quantos dias o link público mostra, contando hoje: de hoje até hoje + 59 (aprovado pelo
 * Felipe: 60 dias, não 14). O link só mostra horários; não marca.
 */
export const DIAS_LINK_PUBLICO = 60;

/**
 * Quantos agendamentos futuros (propostos e confirmados, de origem "link") um mesmo telefone pode
 * ter, por empresa, marcados pelo link público (fatia 1.3d, D2). Cancelar libera uma vaga; remarcar
 * não muda a conta (o antigo vira "remarcado"); agendamento do painel não conta.
 */
export const LIMITE_FUTUROS_LINK_POR_TELEFONE = 2;

/** Limites dos textos (iguais aos CHECKs das tabelas). */
export const NOME_PROFISSIONAL_MAX = 120;
export const CLIENTE_NOME_MAX = 200;
export const OBSERVACAO_MAX = 1000;
export const MOTIVO_CANCELAMENTO_MAX = 500;
export const TITULO_BLOQUEIO_MAX = 120;
export const DESCRICAO_BLOQUEIO_MAX = 1000;

/** Limites do período (iguais aos CHECKs). Agendamento: 5 min a 12 h; bloqueio: 5 min a 62 dias. */
export const AGENDAMENTO_MIN_MINUTOS = 5;
export const AGENDAMENTO_MAX_MINUTOS = 720;
export const BLOQUEIO_MIN_MINUTOS = 5;
export const BLOQUEIO_MAX_MINUTOS = 62 * 24 * 60;

export const PASSO_PADRAO_MINUTOS = 15;

/** Por que uma marcação (ou remarcação) foi recusada. Nunca carrega detalhe do banco. */
export type MotivoRecusa =
  | "dados_invalidos"
  | "servico_inexistente"
  | "servico_inativo"
  | "profissional_inexistente"
  | "profissional_inativo"
  | "profissional_nao_faz_servico"
  | "no_passado"
  | "antecedencia"
  | "alem_do_horizonte"
  | "fora_do_funcionamento"
  | "sobre_bloqueio"
  | "ocupado";

/** Motivos que o banco devolve em app.motivo_fora_da_agenda. */
export type MotivoDaAgenda =
  "profissional_inativo" | "fora_do_funcionamento" | "sobre_bloqueio" | "ocupado";

export type StatusAgendamento = "proposto" | "confirmado" | "cancelado" | "remarcado" | "expirado";

export function ehMotivoDaAgenda(valor: unknown): valor is MotivoDaAgenda {
  return (
    valor === "profissional_inativo" ||
    valor === "fora_do_funcionamento" ||
    valor === "sobre_bloqueio" ||
    valor === "ocupado"
  );
}

/** Dia local "AAAA-MM-DD" (o PostgreSQL confere se o dia existe, ex.: recusa 2027-02-30). */
const FORMATO_DIA = /^\d{4}-\d{2}-\d{2}$/;

export function lerDia(texto: unknown): string | null {
  if (typeof texto !== "string" || !FORMATO_DIA.test(texto)) {
    return null;
  }
  const [ano, mes, dia] = texto.split("-").map(Number) as [number, number, number];
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  const confere =
    d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
  return confere && ano >= 1900 && ano <= 2200 ? texto : null;
}

const FORMATO_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Hora "HH:MM" válida? */
export function ehHoraLocal(hora: unknown): hora is string {
  return typeof hora === "string" && FORMATO_HORA.test(hora);
}

/**
 * Texto obrigatório: sem espaços nas pontas, não vazio, até `max` caracteres, sem caractere de
 * controle (`multilinha` deixa passar a quebra de linha). null = inválido.
 */
export function lerTextoObrigatorio(
  valor: unknown,
  max: number,
  multilinha = false,
): string | null {
  if (typeof valor !== "string") {
    return null;
  }
  const t = valor.trim();
  return t !== "" && t.length <= max && !temCaractereDeControle(t, multilinha) ? t : null;
}

/** Texto opcional: vazio vira null; `undefined` quando inválido (longo demais ou não é texto). */
export function lerTextoOpcional(
  valor: unknown,
  max: number,
  multilinha = false,
): string | null | undefined {
  if (valor === null || valor === undefined) {
    return null;
  }
  if (typeof valor !== "string") {
    return undefined;
  }
  const t = valor.trim();
  if (t === "") {
    return null;
  }
  return t.length <= max && !temCaractereDeControle(t, multilinha) ? t : undefined;
}

/** Instante válido, em minuto inteiro (segundos e milissegundos zerados)? */
export function ehMinutoInteiro(d: unknown): d is Date {
  return d instanceof Date && Number.isFinite(d.getTime()) && d.getTime() % 60_000 === 0;
}

export function antecedenciaValida(minutos: unknown): minutos is number {
  return (
    typeof minutos === "number" &&
    Number.isInteger(minutos) &&
    minutos >= 0 &&
    minutos <= ANTECEDENCIA_MIN_MAXIMA
  );
}

/** Soma minutos a um instante (aritmética de instantes: nada de hora local). */
export function somarMinutos(inicio: Date, minutos: number): Date {
  return new Date(inicio.getTime() + minutos * 60_000);
}
