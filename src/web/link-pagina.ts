import type { HorarioDaGrade, ProfissionalPublico, ServicoPublico } from "../db/link-publico.ts";
import { DIAS_LINK_PUBLICO } from "../dominio/agenda.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import { type HtmlSeguro, html } from "./html.ts";

/**
 * Peças de HTML da vitrine do link público, usadas pela grade (`rotas/link-publico.ts`) e pela
 * tela de remarcar (`rotas/link-marcacao.ts`): blocos numerados, lista de serviços e de
 * profissionais, semana de dias e grade de horários. Só importa `html.ts` e `dominio/*` (mais os
 * TIPOS da vitrine): não alcança a marcação (teste F5) nem a cifra (teste K19).
 *
 * Cada função de lista recebe `urlDoPasso`, quem sabe montar o endereço de um passo (a grade e a
 * remarcação têm endereços diferentes). Só entram valores já validados contra as listas da empresa.
 */

export const SEMANAS_LINK = Math.ceil(DIAS_LINK_PUBLICO / 7);

const NOMES_DIAS = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
] as const;

/** Parâmetro da URL como texto; ausente ou repetido vira "". */
export function textoDaQuery(consulta: unknown, nome: string): string {
  const v = (consulta as Record<string, unknown> | null | undefined)?.[nome];
  return typeof v === "string" ? v : "";
}

/** "2027-01-05" vira "05/01/2027". */
export function formatarDia(dia: string): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}

/** "2027-01-05" vira "05/01". */
export function diaCurto(dia: string): string {
  return formatarDia(dia).slice(0, 5);
}

/** Nome do dia da semana de um dia "AAAA-MM-DD" (conta de calendário, sem fuso). */
export function nomeDoDia(dia: string): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return NOMES_DIAS[new Date(Date.UTC(ano, mes - 1, d)).getUTCDay()] ?? "";
}

/** "terça-feira, 05/01/2027". */
export function diaPorExtenso(dia: string): string {
  return `${nomeDoDia(dia)}, ${formatarDia(dia)}`;
}

export function duracaoPorExtenso(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) {
    return `${m} min`;
  }
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export interface Escolha {
  readonly servico?: string;
  readonly profissional?: string;
  readonly semana?: number;
  readonly dia?: string;
}

/** Monta o endereço de um passo a partir da escolha já validada. */
export type UrlDoPasso = (e: Escolha) => string;

/** Parte da consulta de um passo (`servico`, `profissional`, `dia` ou `semana`), sem o "?". */
export function consultaDoPasso(e: Escolha): string {
  const q = new URLSearchParams();
  if (e.servico !== undefined) {
    q.set("servico", e.servico);
  }
  if (e.profissional !== undefined) {
    q.set("profissional", e.profissional);
  }
  if (e.dia !== undefined) {
    q.set("dia", e.dia);
  } else if (e.semana !== undefined && e.semana > 0) {
    q.set("semana", String(e.semana));
  }
  return q.toString();
}

/** Bloco numerado da página (círculo com o número e o conteúdo ao lado). */
export function bloco(numero: number, titulo: HtmlSeguro | string, conteudo: HtmlSeguro) {
  return html`<section class="ax-bloco">
<div class="ax-bloco-num">${numero}</div>
<div>
<h2 class="ax-bloco-titulo">${titulo}</h2>
${conteudo}
</div>
</section>`;
}

export function blocoEscolhido(
  numero: number,
  nome: string,
  resumo: HtmlSeguro,
  trocar: string,
): HtmlSeguro {
  return html`<section class="ax-bloco">
<div class="ax-bloco-num">${numero}</div>
<div>
<h2 class="ax-bloco-titulo">${nome}</h2>
<p class="pn-pub-escolhido">${resumo}</p>
<p class="pn-links"><a href="${trocar}">Trocar</a></p>
</div>
</section>`;
}

/**
 * Lista de serviços. `indisponiveis` (serviços que cobram ao reservar com a conta parada) sai sem
 * link e com a frase, sem preço: quem olha o link não escolhe o que não pode ser marcado (DF4).
 */
export function listaServicos(
  urlDoPasso: UrlDoPasso,
  servicos: readonly ServicoPublico[],
  indisponiveis: ReadonlySet<string> = new Set(),
): HtmlSeguro {
  if (servicos.length === 0) {
    return html`<p class="ax-nota">Este estabelecimento ainda não tem horários para mostrar aqui.</p>`;
  }
  return html`<ul class="pn-pub-opcoes">
${servicos.map((s) =>
  indisponiveis.has(s.id)
    ? html`<li><div class="pn-pub-opcao"><span class="pn-pub-nome">${s.nome}</span><span class="pn-pub-meta">Indisponível pela internet no momento</span></div></li>`
    : html`<li><a class="pn-pub-opcao" href="${urlDoPasso({ servico: s.id })}"><span class="pn-pub-nome">${s.nome}</span><span class="pn-pub-meta"><span class="pn-hora">${duracaoPorExtenso(s.duracaoMin)}</span>${s.precoCentavos === null ? "" : html`<span class="pn-hora">${formatarReais(s.precoCentavos)}</span>`}</span></a></li>`,
)}
</ul>`;
}

export function listaProfissionais(
  urlDoPasso: UrlDoPasso,
  servico: string,
  profissionais: readonly ProfissionalPublico[],
): HtmlSeguro {
  return html`<ul class="pn-pub-opcoes">
${profissionais.map(
  (p) =>
    html`<li><a class="pn-pub-opcao" href="${urlDoPasso({ servico, profissional: p.id })}"><span class="pn-pub-nome">${p.nome}</span></a></li>`,
)}
</ul>`;
}

export function semanaDeDias(
  urlDoPasso: UrlDoPasso,
  escolha: Required<Pick<Escolha, "servico" | "profissional">>,
  dias: readonly string[],
  semana: number,
  diaEscolhido: string | null,
): HtmlSeguro {
  const doInicio = semana * 7;
  const dessaSemana = dias.slice(doInicio, doInicio + 7);
  const primeiro = dessaSemana[0] ?? "";
  const ultimo = dessaSemana[dessaSemana.length - 1] ?? "";
  const anterior =
    semana > 0
      ? html`<a class="pn-pub-semana-link" href="${urlDoPasso({ ...escolha, semana: semana - 1 })}">Semana anterior</a>`
      : html`<span class="pn-pub-semana-link pn-pub-sem">Semana anterior</span>`;
  const proxima =
    semana < SEMANAS_LINK - 1 && doInicio + 7 < dias.length
      ? html`<a class="pn-pub-semana-link" href="${urlDoPasso({ ...escolha, semana: semana + 1 })}">Próxima semana</a>`
      : html`<span class="pn-pub-semana-link pn-pub-sem">Próxima semana</span>`;
  return html`<nav class="pn-pub-semana" aria-label="Semanas">${anterior}<span class="pn-hora">${diaCurto(primeiro)} a ${diaCurto(ultimo)}</span>${proxima}</nav>
<ul class="pn-pub-dias">
${dessaSemana.map((d) => {
  const hoje = d === dias[0];
  const atual = d === diaEscolhido;
  return html`<li><a class="pn-pub-dia" href="${urlDoPasso({ ...escolha, dia: d })}"${atual ? html` aria-current="date"` : ""}><span>${nomeDoDia(d)}${hoje ? " (hoje)" : ""}</span><span class="pn-hora">${diaCurto(d)}</span></a></li>`;
})}
</ul>`;
}

/**
 * Grade de horários do dia. Sem `hrefDoLivre`, todo horário é texto (a vitrine só consulta). Com ele,
 * cada horário LIVRE vira um link; o "indisponível" continua texto, com o mesmo HTML de sempre.
 */
export function gradeDeHorarios(
  grade: readonly HorarioDaGrade[],
  hrefDoLivre?: (h: HorarioDaGrade) => string,
): HtmlSeguro {
  if (grade.length === 0) {
    return html`<p class="ax-nota">Não há horários neste dia.</p>`;
  }
  return html`<p class="ax-nota">Livre: o horário está aberto. Indisponível: o horário não pode ser marcado.</p>
<ul class="pn-pub-horas">
${grade.map((h) =>
  h.livre && hrefDoLivre !== undefined
    ? html`<li><a class="pn-pub-h livre" href="${hrefDoLivre(h)}"><span class="pn-hora">${h.rotulo}</span><span class="pn-pub-estado">livre</span></a></li>`
    : html`<li class="${h.livre ? "pn-pub-h livre" : "pn-pub-h indisponivel"}"><span class="pn-hora">${h.rotulo}</span><span class="pn-pub-estado">${h.livre ? "livre" : "indisponível"}</span></li>`,
)}
</ul>`;
}
