import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  DIAS_LINK_PUBLICO,
  diasDoLink,
  gradeDoDia,
  type HorarioDaGrade,
  nomeDaEmpresa,
  type ProfissionalPublico,
  profissionaisDoServico,
  type ServicoPublico,
  servicosDoLink,
} from "../../db/link-publico.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { pareceCodigoLink } from "../../seguranca/token.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPaginaPublica } from "../layout.ts";
import type { LimiteIp } from "../limite-ip.ts";

/**
 * Link público de horários: `GET /agendar/:codigo`. Mostra, sem login, os horários "livre" e
 * "indisponível" de um serviço e de um profissional da empresa dona do código. NÃO marca nada.
 *
 * Regras (plano da 1.3b, R12 e decisões do Felipe):
 * - Só GET. Esta rota não lê nem grava cookie, não consulta quem está logado e não mexe em nada.
 * - A empresa vem só do código (`plataforma.empresaDoLink`), nunca de parâmetro. Serviço,
 *   profissional e dia da URL só valem se estiverem nas listas da própria empresa; o resto é
 *   ignorado, sem erro e sem pista do motivo.
 * - A página mostra o nome do negócio, serviços (preço só se a empresa ligou), profissionais e a
 *   grade. Nunca endereço, descrição de serviço, nome de cliente nem o motivo de um horário estar
 *   indisponível: a grade só diz "livre" ou "indisponível" (R12).
 * - Código inexistente, desligado, de empresa inativa, antigo ou fora do formato: o mesmo 404 do
 *   resto do sistema (`callNotFound`). O limite por IP conta ANTES de procurar o código.
 * - O erro inesperado vira uma página genérica e o log leva só o tipo do erro, nunca a mensagem.
 * - Passo a passo por links (GET): serviço, profissional, uma semana por vez (60 dias, 9 semanas)
 *   e o dia. Sem JavaScript.
 */

export const SEMANAS_LINK = Math.ceil(DIAS_LINK_PUBLICO / 7);

const AVISO_FIXO = "Para marcar, fale com o estabelecimento.";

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
function texto(req: FastifyRequest, nome: string): string {
  const v = (req.query as Record<string, unknown> | null | undefined)?.[nome];
  return typeof v === "string" ? v : "";
}

/** "2027-01-05" vira "05/01/2027". */
function formatarDia(dia: string): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}

/** "2027-01-05" vira "05/01". */
function diaCurto(dia: string): string {
  return formatarDia(dia).slice(0, 5);
}

/** Nome do dia da semana de um dia "AAAA-MM-DD" (conta de calendário, sem fuso). */
function nomeDoDia(dia: string): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return NOMES_DIAS[new Date(Date.UTC(ano, mes - 1, d)).getUTCDay()] ?? "";
}

function duracaoPorExtenso(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) {
    return `${m} min`;
  }
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

interface Escolha {
  readonly servico?: string;
  readonly profissional?: string;
  readonly semana?: number;
  readonly dia?: string;
}

/** URL de um passo. Só entram valores já validados contra as listas da empresa. */
function urlDoPasso(codigo: string, e: Escolha): string {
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
  const consulta = q.toString();
  return consulta === "" ? `/agendar/${codigo}` : `/agendar/${codigo}?${consulta}`;
}

/** O 404 do resto do sistema (o mesmo manipulador, mesmos cabeçalhos): não diz por que o código não vale. */
function paginaNaoEncontrada(reply: FastifyReply): FastifyReply {
  reply.callNotFound();
  return reply;
}

function blocoEscolhido(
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

function listaServicos(codigo: string, servicos: readonly ServicoPublico[]): HtmlSeguro {
  if (servicos.length === 0) {
    return html`<p class="ax-nota">Este estabelecimento ainda não tem horários para mostrar aqui.</p>`;
  }
  return html`<ul class="pn-pub-opcoes">
${servicos.map(
  (s) =>
    html`<li><a class="pn-pub-opcao" href="${urlDoPasso(codigo, { servico: s.id })}"><span class="pn-pub-nome">${s.nome}</span><span class="pn-pub-meta"><span class="pn-hora">${duracaoPorExtenso(s.duracaoMin)}</span>${s.precoCentavos === null ? "" : html`<span class="pn-hora">${formatarReais(s.precoCentavos)}</span>`}</span></a></li>`,
)}
</ul>`;
}

function listaProfissionais(
  codigo: string,
  servico: string,
  profissionais: readonly ProfissionalPublico[],
): HtmlSeguro {
  return html`<ul class="pn-pub-opcoes">
${profissionais.map(
  (p) =>
    html`<li><a class="pn-pub-opcao" href="${urlDoPasso(codigo, { servico, profissional: p.id })}"><span class="pn-pub-nome">${p.nome}</span></a></li>`,
)}
</ul>`;
}

function semanaDeDias(
  codigo: string,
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
      ? html`<a class="pn-pub-semana-link" href="${urlDoPasso(codigo, { ...escolha, semana: semana - 1 })}">Semana anterior</a>`
      : html`<span class="pn-pub-semana-link pn-pub-sem">Semana anterior</span>`;
  const proxima =
    semana < SEMANAS_LINK - 1 && doInicio + 7 < dias.length
      ? html`<a class="pn-pub-semana-link" href="${urlDoPasso(codigo, { ...escolha, semana: semana + 1 })}">Próxima semana</a>`
      : html`<span class="pn-pub-semana-link pn-pub-sem">Próxima semana</span>`;
  return html`<nav class="pn-pub-semana" aria-label="Semanas">${anterior}<span class="pn-hora">${diaCurto(primeiro)} a ${diaCurto(ultimo)}</span>${proxima}</nav>
<ul class="pn-pub-dias">
${dessaSemana.map((d) => {
  const hoje = d === dias[0];
  const atual = d === diaEscolhido;
  return html`<li><a class="pn-pub-dia" href="${urlDoPasso(codigo, { ...escolha, dia: d })}"${atual ? html` aria-current="date"` : ""}><span>${nomeDoDia(d)}${hoje ? " (hoje)" : ""}</span><span class="pn-hora">${diaCurto(d)}</span></a></li>`;
})}
</ul>`;
}

function gradeDeHorarios(grade: readonly HorarioDaGrade[]): HtmlSeguro {
  if (grade.length === 0) {
    return html`<p class="ax-nota">Não há horários neste dia.</p>`;
  }
  return html`<p class="ax-nota">Livre: o horário está aberto. Indisponível: o horário não pode ser marcado.</p>
<ul class="pn-pub-horas">
${grade.map(
  (h) =>
    html`<li class="${h.livre ? "pn-pub-h livre" : "pn-pub-h indisponivel"}"><span class="pn-hora">${h.rotulo}</span><span class="pn-pub-estado">${h.livre ? "livre" : "indisponível"}</span></li>`,
)}
</ul>`;
}

interface DadosDaPagina {
  readonly empresaId: EmpresaId;
  readonly mostrarPrecos: boolean;
}

async function montarPagina(
  req: FastifyRequest,
  codigo: string,
  d: DadosDaPagina,
): Promise<string | null> {
  const [nome, servicos, dias] = await Promise.all([
    nomeDaEmpresa(d.empresaId),
    servicosDoLink(d.empresaId, d.mostrarPrecos),
    diasDoLink(d.empresaId),
  ]);
  if (nome === null) {
    return null;
  }

  // Serviço: só vale se está na lista desta empresa.
  const servicoPedido = lerUuid(texto(req, "servico"));
  const servico = servicos.find((s) => s.id === servicoPedido) ?? null;

  // Profissional: só vale se faz o serviço escolhido. Quem é o único do serviço vale sozinho.
  const profissionais =
    servico === null ? [] : await profissionaisDoServico(d.empresaId, servico.id);
  const profissionalPedido = lerUuid(texto(req, "profissional"));
  const profissional =
    servico === null
      ? null
      : (profissionais.find((p) => p.id === profissionalPedido) ??
        (profissionais.length === 1 ? (profissionais[0] ?? null) : null));
  const unico = profissionais.length === 1;

  // Dia: só vale se está entre os 60 dias do link. A semana vem do dia; sem dia, do parâmetro.
  const diaPedido = texto(req, "dia");
  const indiceDoDia = dias.indexOf(diaPedido);
  const dia = profissional !== null && indiceDoDia >= 0 ? diaPedido : null;
  const semanaPedida = /^[0-8]$/.test(texto(req, "semana")) ? Number(texto(req, "semana")) : 0;
  const semana =
    dia !== null ? Math.floor(indiceDoDia / 7) : Math.min(semanaPedida, SEMANAS_LINK - 1);

  const grade =
    servico !== null && profissional !== null && dia !== null
      ? await gradeDoDia(d.empresaId, {
          servicoId: servico.id,
          profissionalId: profissional.id,
          dia,
        })
      : null;

  const base = urlDoPasso(codigo, {});
  const blocos: HtmlSeguro[] = [];

  if (servico === null) {
    blocos.push(html`<section class="ax-bloco">
<div class="ax-bloco-num">1</div>
<div>
<h2 class="ax-bloco-titulo">Escolha o serviço</h2>
${listaServicos(codigo, servicos)}
</div>
</section>`);
  } else {
    const preco =
      servico.precoCentavos === null ? "" : ` · ${formatarReais(servico.precoCentavos)}`;
    blocos.push(
      blocoEscolhido(
        1,
        "Serviço",
        html`${servico.nome} <span class="pn-hora">${duracaoPorExtenso(servico.duracaoMin)}${preco}</span>`,
        base,
      ),
    );
    if (profissional === null) {
      blocos.push(html`<section class="ax-bloco">
<div class="ax-bloco-num">2</div>
<div>
<h2 class="ax-bloco-titulo">Escolha o profissional</h2>
${listaProfissionais(codigo, servico.id, profissionais)}
</div>
</section>`);
    } else if (unico) {
      blocos.push(html`<section class="ax-bloco">
<div class="ax-bloco-num">2</div>
<div>
<h2 class="ax-bloco-titulo">Profissional</h2>
<p class="pn-pub-escolhido">${profissional.nome}</p>
</div>
</section>`);
    } else {
      blocos.push(
        blocoEscolhido(
          2,
          "Profissional",
          html`${profissional.nome}`,
          urlDoPasso(codigo, { servico: servico.id }),
        ),
      );
    }
  }

  if (servico !== null && profissional !== null) {
    blocos.push(html`<section class="ax-bloco">
<div class="ax-bloco-num">3</div>
<div>
<h2 class="ax-bloco-titulo">Escolha o dia</h2>
${semanaDeDias(codigo, { servico: servico.id, profissional: profissional.id }, dias, semana, dia)}
</div>
</section>`);
  }

  if (dia !== null && grade !== null) {
    blocos.push(html`<section class="ax-bloco">
<div class="ax-bloco-num">4</div>
<div>
<h2 class="ax-bloco-titulo">Horários de ${nomeDoDia(dia)}, <span class="pn-hora">${formatarDia(dia)}</span></h2>
${gradeDeHorarios(grade)}
</div>
</section>`);
  }

  return renderizarPaginaPublica({
    negocio: nome,
    sobre: "Horários disponíveis",
    conteudo: html`<p class="pn-pub-aviso" role="note">${AVISO_FIXO}</p>
${blocos}`,
  });
}

export function registrarLinkPublico(app: FastifyInstance, limite: LimiteIp): void {
  app.get<{ Params: { codigo: string } }>("/agendar/:codigo", async (req, reply) => {
    // 1. O limite conta antes de procurar o código (formato errado também gasta o limite).
    const decisao = limite.consumir(req.ip);
    if (!decisao.permitido) {
      return reply
        .code(429)
        .header("retry-after", String(decisao.esperarSegundos))
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(paginaErro(429, "Muitos pedidos", "Aguarde alguns minutos e tente de novo."));
    }

    try {
      // 2. Formato errado: nem vai ao banco. Sem empresa: o mesmo 404 do resto do sistema.
      const codigo = req.params.codigo;
      if (!pareceCodigoLink(codigo)) {
        return paginaNaoEncontrada(reply);
      }
      const link = await req.server.painel.plataforma.empresaDoLink(codigo);
      if (link === null) {
        return paginaNaoEncontrada(reply);
      }
      const pagina = await montarPagina(req, codigo, {
        empresaId: link.empresaId,
        mostrarPrecos: link.mostrarPrecos,
      });
      if (pagina === null) {
        return paginaNaoEncontrada(reply);
      }
      return reply
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(pagina);
    } catch (erro) {
      // Só o tipo e o código do erro vão ao log: a mensagem do banco pode trazer dado da agenda.
      const e = erro as { name?: unknown; code?: unknown };
      req.log.error(
        {
          tipo: typeof e.name === "string" ? e.name : "Error",
          codigo: typeof e.code === "string" ? e.code : null,
        },
        "erro no link público",
      );
      return reply
        .code(500)
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(paginaErro(500, "Algo deu errado", "Tente de novo em instantes."));
    }
  });
}
