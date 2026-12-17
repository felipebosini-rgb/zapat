import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { MotivoDesfazer } from "../../db/financeiro.ts";
import { desfazer, lancamentosDoMes } from "../../db/financeiro.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import { ROTULO_FORMA, type Tipo } from "../../dominio/financeiro.ts";
import {
  agruparDoMes,
  anoDe,
  avisoDeSucesso,
  CAMINHO,
  campoDoCorpo,
  campoOculto,
  comQuery,
  dinheiro,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  formatarDia,
  formatarReais,
  type ItemDoMes,
  idDaRota,
  lerMesDaTela,
  MENSAGEM_DO_DESFAZER,
  naoAchadoFinanceiro,
  nomeDoMes,
  opcoesDeMotivoDoDesfazer,
  parametro,
  recusaCalma,
  rotuloDaOrigem,
  rotuloDoMotivoDoDesfazer,
  setasDeMes,
  solicitanteDaRequisicao,
  voltarComAviso,
} from "../financeiro-comum.ts";
import { avisoErro, botoesDeOpcao, formulario } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";

/**
 * Tudo deste mês e Desfazer (etapa 3e):
 * - R12 GET  /painel/financeiro/mes                         `mes?, ok?`
 * - R13 GET  /painel/financeiro/desfazer/:lancamentoId      `mes`
 * - R14 POST /painel/financeiro/desfazer/:lancamentoId      `mes, motivo?`
 * Veja o plano técnico, seções 3 e 5.5. Toda rota leva `{ preHandler: exigirFinanceiro }` e pega
 * quem pede só de `solicitanteDaRequisicao`; o mês e o dia vêm do fuso da empresa (`hojeDoFinanceiro`).
 */

interface ContextoDoMes {
  readonly fuso: string;
  /** "AAAA-MM" de hoje, no fuso da empresa. */
  readonly mesAtual: string;
  readonly anoAtual: number;
}

async function contextoDoMes(req: FastifyRequest): Promise<ContextoDoMes> {
  const { hoje, fuso } = await hojeDoFinanceiro(solicitanteDaRequisicao(req));
  return { fuso, mesAtual: hoje.slice(0, 7), anoAtual: anoDe(hoje) };
}

/** "12/12": o dia e o mês de "AAAA-MM-DD". */
function diaCurto(dia: string): string {
  return formatarDia(dia).slice(0, 5);
}

/** O mês da tela: vazio = o mês atual; inválido ou futuro = `null` (a rota volta sem `mes`). */
function mesPedido(texto: string, c: ContextoDoMes): string | null {
  return texto === "" ? c.mesAtual : lerMesDaTela(texto, c.mesAtual);
}

function itemDaLista(i: ItemDoMes, mes: string): HtmlSeguro {
  const m = i.movimento;
  const verbo = m.tipo === "entrou" ? "Entrou" : "Saiu";
  const origem = m.origem === "manual" ? "" : rotuloDaOrigem(m.origem);
  const detalhes = [ROTULO_FORMA[m.forma], m.categoria.rotulo, origem].filter((t) => t !== "");
  const topo = html`<s>${diaCurto(m.data)} · ${verbo}</s> <s>${dinheiro(m.valorCentavos)}</s>`;
  const sub = html`<s>${detalhes.join(" · ")}</s>`;
  const anotacao = m.descricao === null ? "" : html`Anotação: ${m.descricao}`;
  const taxa =
    i.taxa === null
      ? ""
      : i.taxa.desfeita
        ? html`<p class="pn-fin-taxa pn-fin-desfeito"><s>A maquininha ficou com ${dinheiro(i.taxa.lancamento.valorCentavos)}</s></p>`
        : html`<p class="pn-fin-taxa">A maquininha ficou com ${dinheiro(i.taxa.lancamento.valorCentavos)}</p>`;
  if (i.desfeito) {
    const quando = i.desfeitoEm === null ? "" : ` em ${diaCurto(i.desfeitoEm)}`;
    return html`<li>
<div class="pn-fin-linha pn-fin-desfeito">${topo}</div>
<p class="pn-fin-sub pn-fin-desfeito">${sub}</p>
${anotacao === "" ? "" : html`<p class="pn-fin-sub pn-fin-desfeito"><s>${anotacao}</s></p>`}
${taxa}
<p class="pn-fin-sub">Desfeito${quando}.${i.motivo === null ? "" : html` Motivo: ${i.motivo}`}</p>
</li>`;
  }
  const aria = `Desfazer ${m.tipo === "entrou" ? "a entrada" : "a saída"} de ${formatarReais(m.valorCentavos)}`;
  return html`<li>
<div class="pn-fin-linha"><span>${diaCurto(m.data)} · ${verbo}</span> ${dinheiro(m.valorCentavos)}</div>
<p class="pn-fin-sub">${detalhes.join(" · ")}</p>
${anotacao === "" ? "" : html`<p class="pn-fin-sub">${anotacao}</p>`}
${taxa}
${i.podeDesfazer ? html`<div class="pn-fin-acoes"><a href="${comQuery(CAMINHO.desfazer(m.id), { mes })}" aria-label="${aria}">Desfazer</a></div>` : ""}
</li>`;
}

/** "no Pix", "no dinheiro", "no cartão de crédito": a forma no meio da frase. */
function formaNaFrase(forma: keyof typeof ROTULO_FORMA): string {
  return forma === "pix" ? "Pix" : ROTULO_FORMA[forma].toLowerCase();
}

/** O objeto da pergunta do Desfazer: "a entrada" / "a saída". */
function artigoDoTipo(tipo: Tipo): string {
  return tipo === "entrou" ? "a entrada" : "a saída";
}

/** A recusa do Desfazer que vira página (409): mensagem calma e um caminho de volta. */
function paginaDaRecusa(
  req: FastifyRequest,
  reply: FastifyReply,
  mes: string,
  motivo: MotivoDesfazer,
): FastifyReply {
  return entregarPaginaFinanceiro(req, reply, {
    status: 409,
    titulo: "Desfazer",
    conteudo: () =>
      html`<div class="ax-cartao">${avisoErro(MENSAGEM_DO_DESFAZER[motivo])}<p class="pn-links"><a href="${comQuery(CAMINHO.mes, { mes })}">Voltar para a lista do mês</a></p></div>`,
  });
}

export function registrarFinanceiroMes(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };

  // R12: a lista do mês.
  app.get("/painel/financeiro/mes", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const c = await contextoDoMes(req);
    const mes = mesPedido(parametro(req, "mes"), c);
    if (mes === null) {
      return reply.redirect(CAMINHO.mes, 303);
    }
    const itens = agruparDoMes(await lancamentosDoMes(quem, mes), c.fuso);
    const nome = nomeDoMes(mes, c.anoAtual);
    return entregarPaginaFinanceiro(req, reply, {
      titulo: `Tudo de ${nome}`,
      largura: "larga",
      conteudo: () => html`${avisoDeSucesso(req)}
<section class="ax-cartao">
${setasDeMes({ mes, mesAtual: c.mesAtual, anoAtual: c.anoAtual, caminho: CAMINHO.mes })}
${
  itens.length === 0
    ? html`<p class="ax-intro">Nada neste mês.</p>`
    : html`<ul class="pn-fin-lista">${itens.map((i) => itemDaLista(i, mes))}</ul>`
}
</section>
<p class="pn-links"><a href="${comQuery(CAMINHO.resultado, { mes })}">Resultado de ${nome}</a> <a href="${CAMINHO.inicio}">Voltar ao financeiro</a></p>`,
    });
  });

  // R13: a pergunta antes de desfazer.
  app.get("/painel/financeiro/desfazer/:lancamentoId", guarda, async (req, reply) => {
    const id = idDaRota(req, "lancamentoId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "movimento");
    }
    const quem = solicitanteDaRequisicao(req);
    const c = await contextoDoMes(req);
    const mes = mesPedido(parametro(req, "mes"), c) ?? c.mesAtual;
    const item = agruparDoMes(await lancamentosDoMes(quem, mes), c.fuso).find(
      (i) => i.movimento.id === id,
    );
    if (item === undefined || (!item.podeDesfazer && !item.desfeito)) {
      return naoAchadoFinanceiro(reply, "movimento");
    }
    if (item.desfeito) {
      return voltarComAviso(reply, CAMINHO.mes, "ja_desfeito", { mes });
    }
    const m = item.movimento;
    const nome = nomeDoMes(mes, c.anoAtual);
    return entregarPaginaFinanceiro(req, reply, {
      titulo: "Desfazer",
      conteudo: (csrf) => html`<div class="ax-cartao">
<p class="ax-intro">Desfazer ${artigoDoTipo(m.tipo)} de ${dinheiro(m.valorCentavos)} no ${formaNaFrase(m.forma)} de ${diaCurto(m.data)}?</p>
${item.taxa !== null && !item.taxa.desfeita ? html`<p class="ax-nota">A taxa da maquininha (${dinheiro(item.taxa.lancamento.valorCentavos)}) também será desfeita.</p>` : ""}
${mes === c.mesAtual ? "" : html`<p class="ax-nota">Isso muda o resultado de ${nome}.</p>`}
${formulario({
  acao: CAMINHO.desfazer(m.id),
  csrf,
  filhos: html`${campoOculto("mes", mes)}${botoesDeOpcao({
    nome: "motivo",
    rotulo: "Por quê? (se quiser, escolha)",
    opcoes: opcoesDeMotivoDoDesfazer(m.tipo),
    obrigatorio: false,
  })}
<div class="pn-acoes"><button type="submit" class="ax-botao">Sim, desfazer</button> <a href="${comQuery(CAMINHO.mes, { mes })}">Não, voltar</a></div>`,
})}
</div>`,
    });
  });

  // R14: desfaz. O toque duplo não é erro: "isso já foi desfeito" (303 com aviso calmo).
  app.post("/painel/financeiro/desfazer/:lancamentoId", guarda, async (req, reply) => {
    const id = idDaRota(req, "lancamentoId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "movimento");
    }
    const quem = solicitanteDaRequisicao(req);
    const c = await contextoDoMes(req);
    const mes = mesPedido(campoDoCorpo(req, "mes"), c) ?? c.mesAtual;
    // O movimento sai da lista DESTA empresa: id de outra empresa ou de outro mês não é achado e
    // nada é gravado. A lista também diz se é entrada ou saída (o motivo "Cliente não pagou" é só de entrada).
    const linha = (await lancamentosDoMes(quem, mes)).find((l) => l.id === id);
    if (linha === undefined) {
      return naoAchadoFinanceiro(reply, "movimento");
    }
    const rotulo = rotuloDoMotivoDoDesfazer(campoDoCorpo(req, "motivo"), linha.tipo);
    const r = await desfazer(quem, id, rotulo);
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.mes, "desfeito", { mes });
    }
    const calma = recusaCalma(r.motivo);
    if (calma !== null) {
      return voltarComAviso(reply, CAMINHO.mes, calma, { mes });
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "movimento");
    }
    return paginaDaRecusa(req, reply, mes, r.motivo);
  });
}
