import type { FastifyInstance } from "fastify";
import type { BalancoDoMes, FixaPaga, FixaPorPagar } from "../../db/financeiro.ts";
import { balancoDoMes } from "../../db/financeiro.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import { ROTULO_FORMA } from "../../dominio/financeiro.ts";
import {
  anoDe,
  avisoDeSucesso,
  CAMINHO,
  classeDaBarra,
  comparacao,
  comQuery,
  dataDoVencimento,
  dinheiro,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  formatarDia,
  fraseDoMes,
  lerMesDaTela,
  nomeDoMes,
  parametro,
  setasDeMes,
  solicitanteDaRequisicao,
  somarMeses,
  textoDoSaldo,
  textoDoVencimento,
} from "../financeiro-comum.ts";
import { type HtmlSeguro, html } from "../html.ts";

/**
 * Resultado do mês (etapa 3e):
 * - R15 GET /painel/financeiro/resultado   `mes?, ok?`
 * Veja o plano técnico, seções 3 e 5.6. Só leitura: `balancoDoMes` já devolve tudo pronto (por caixa,
 * "saiu" sem a retirada do dono). A barrinha é classe fixa (`classeDaBarra`), nunca `style`.
 */

/** O texto fixo da caixa "Como a conta é feita". */
const COMO_A_CONTA_E_FEITA =
  "Sobrou = tudo que entrou − tudo que saiu, contando o dia em que o dinheiro entrou ou saiu de verdade. Contas ainda não pagas não entram. A retirada do dono aparece à parte.";

/** "AAAA-MM" mais `n` meses. */
function mesMais(mes: string, n: number): string {
  return somarMeses(`${mes}-01`, n).slice(0, 7);
}

/** As formas de "Quanto entrou, por forma": os dois cartões viram um só, e o que é zero some. */
function entrouPorForma(b: BalancoDoMes): { texto: string; centavos: number }[] {
  const f = b.entrouPorForma;
  return [
    { texto: ROTULO_FORMA.dinheiro, centavos: f.dinheiro },
    { texto: ROTULO_FORMA.pix, centavos: f.pix },
    { texto: "Cartão", centavos: f.cartao_debito + f.cartao_credito },
    { texto: ROTULO_FORMA.boleto, centavos: f.boleto },
  ].filter((x) => x.centavos !== 0);
}

function blocoDasFormas(b: BalancoDoMes): HtmlSeguro {
  const formas = entrouPorForma(b);
  return html`<section class="ax-cartao">
<h2 class="ax-titulo-secao">Quanto entrou, por forma</h2>
${
  formas.length === 0
    ? html`<p class="ax-nota">Nada entrou neste mês.</p>`
    : html`<ul class="pn-fin-lista">${formas.map((x) => html`<li><div class="pn-fin-linha"><span>${x.texto}</span> ${dinheiro(x.centavos)}</div></li>`)}</ul>`
}
</section>`;
}

function blocoDasSaidas(b: BalancoDoMes): HtmlSeguro {
  const maior = b.saiuPorCategoria.reduce((m, c) => Math.max(m, c.centavos), 0);
  return html`<section class="ax-cartao">
<h2 class="ax-titulo-secao">Para onde foi o dinheiro</h2>
${
  b.saiuPorCategoria.length === 0
    ? html`<p class="ax-nota">Nada saiu neste mês.</p>`
    : html`<ul class="pn-fin-lista">${b.saiuPorCategoria.map((c) => html`<li class="pn-fin-categoria"><div class="pn-fin-linha"><span>${c.rotulo}</span> ${dinheiro(c.centavos)}</div><span class="${classeDaBarra(c.centavos, maior)}" aria-hidden="true"></span></li>`)}</ul>`
}
</section>`;
}

function blocoDoSaldo(b: BalancoDoMes): HtmlSeguro {
  const retirouDemais = b.retiradaCentavos > 0 && b.retiradaCentavos > b.sobrouCentavos;
  return html`<section class="ax-cartao">
<h2 class="ax-titulo-secao">Sobrou para o negócio</h2>
<p class="ax-intro">Neste mês ${textoDoSaldo(b.sobrouCentavos)}.</p>
${
  b.retiradaCentavos > 0
    ? html`<h2 class="ax-titulo-secao">Você retirou</h2>
<p class="ax-intro">Você retirou ${dinheiro(b.retiradaCentavos)} para você, fora das contas acima.</p>
${retirouDemais ? html`<p class="ax-nota">Você retirou mais do que sobrou.</p>` : ""}`
    : ""
}
</section>`;
}

function itemPaga(f: FixaPaga): HtmlSeguro {
  return html`<li><div class="pn-fin-linha"><span>${f.nome}</span> ${dinheiro(f.pagoCentavos)}</div><p class="pn-fin-sub">paga em ${formatarDia(f.pagoEm).slice(0, 5)}</p></li>`;
}

function itemPorPagar(
  f: FixaPorPagar,
  b: BalancoDoMes,
  hoje: string,
  podePagar: boolean,
): HtmlSeguro {
  const vence = textoDoVencimento(dataDoVencimento(b.mes, f.vencimentoDia), hoje);
  const valor =
    f.valorAproximadoCentavos === null
      ? html`valor a confirmar`
      : html`cerca de ${dinheiro(f.valorAproximadoCentavos)}`;
  const link = comQuery(CAMINHO.pagarFixa(f.contaFixaId), { mes: b.mes, volta: "resultado" });
  return html`<li><div class="pn-fin-linha"><span>${f.nome}</span> <span class="pn-fin-sub">${valor}</span></div><p class="pn-fin-sub">${vence}</p>${podePagar ? html`<div class="pn-fin-acoes"><a href="${link}" aria-label="Paguei ${f.nome}">Paguei</a></div>` : ""}</li>`;
}

function blocoDasFixas(b: BalancoDoMes, hoje: string, mesAtual: string): HtmlSeguro {
  if (b.fixas.pagas.length === 0 && b.fixas.porPagar.length === 0) {
    return html``;
  }
  // Dá para marcar "Paguei" até o mês que vem (o mesmo limite do serviço).
  const podePagar = b.mes <= mesMais(mesAtual, 1);
  return html`<section class="ax-cartao">
<h2 class="ax-titulo-secao">Contas fixas</h2>
${b.fixas.pagas.length === 0 ? "" : html`<p class="ax-nota">Já pagas</p><ul class="pn-fin-lista">${b.fixas.pagas.map(itemPaga)}</ul>`}
${b.fixas.porPagar.length === 0 ? "" : html`<p class="ax-nota">Ainda por pagar</p><ul class="pn-fin-lista">${b.fixas.porPagar.map((f) => itemPorPagar(f, b, hoje, podePagar))}</ul>`}
</section>`;
}

export function registrarFinanceiroResultado(app: FastifyInstance): void {
  app.get("/painel/financeiro/resultado", { preHandler: exigirFinanceiro }, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const { hoje } = await hojeDoFinanceiro(quem);
    const mesAtual = hoje.slice(0, 7);
    const anoAtual = anoDe(hoje);
    const pedido = parametro(req, "mes");
    const mes = pedido === "" ? mesAtual : lerMesDaTela(pedido, mesAtual);
    if (mes === null) {
      return reply.redirect(CAMINHO.resultado, 303);
    }
    const b = await balancoDoMes(quem, mes);
    const nome = nomeDoMes(b.mes, anoAtual);
    const nomeAnterior = nomeDoMes(mesMais(b.mes, -1), anoAtual);
    return entregarPaginaFinanceiro(req, reply, {
      titulo: `Resultado de ${nome}`,
      largura: "larga",
      conteudo: () => html`${avisoDeSucesso(req)}
<section class="ax-cartao">
${setasDeMes({ mes: b.mes, mesAtual, anoAtual, caminho: CAMINHO.resultado })}
${fraseDoMes(b.mes, b.entrouCentavos, b.saiuCentavos, b.sobrouCentavos, anoAtual)}
</section>
${blocoDasFormas(b)}
${blocoDasSaidas(b)}
${blocoDoSaldo(b)}
${blocoDasFixas(b, hoje, mesAtual)}
<section class="ax-cartao">
<h2 class="ax-titulo-secao">Comparando com ${nomeAnterior}</h2>
${comparacao(b, b.mesAnterior, nomeAnterior).map((frase) => html`<p class="ax-intro">${frase}</p>`)}
</section>
<aside class="pn-fin-caixa"><p><strong>Como a conta é feita</strong></p><p>${COMO_A_CONTA_E_FEITA}</p></aside>
<p class="pn-links"><a href="${comQuery(CAMINHO.mes, { mes: b.mes })}">Ver tudo de ${nome}</a> <a href="${CAMINHO.inicio}">Voltar ao financeiro</a></p>`,
    });
  });
}
