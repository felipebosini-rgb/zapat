import type { FastifyInstance } from "fastify";
import {
  type AtendimentoDoDia,
  atendimentosDoDia,
  type BalancoDoMes,
  balancoDoMes,
} from "../../db/financeiro.ts";
import { type ContaFixaLida, listarContasFixas } from "../../db/financeiro-cadastros.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import {
  anoDe,
  avisoDeSucesso,
  CAMINHO,
  comQuery,
  dinheiro,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  formatarHora,
  fraseDoMes,
  type ItemParaPagar,
  itensParaPagar,
  lerDiaDoInicio,
  opcoesDeOutroDia,
  parametro,
  solicitanteDaRequisicao,
  somarDias,
  textoDeAtendimentosSemRecebido,
  textoRecebido,
  tratadorDeErroDoFinanceiro,
} from "../financeiro-comum.ts";
import { botao, campoSelecao } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { registrarFinanceiroAjustes } from "./financeiro-ajustes.ts";
import { registrarFinanceiroAjustesTipos } from "./financeiro-ajustes-tipos.ts";
import { registrarFinanceiroLancar } from "./financeiro-lancar.ts";
import { registrarFinanceiroMes } from "./financeiro-mes.ts";
import { registrarFinanceiroPagar } from "./financeiro-pagar.ts";
import { registrarFinanceiroReceber } from "./financeiro-receber.ts";
import { registrarFinanceiroResultado } from "./financeiro-resultado.ts";

/**
 * Financeiro simples do dono (fatia 2.5b-1): as rotas de `/painel/financeiro*` (as de Ajustes são da 2.5b-2).
 *
 * Tudo vive num plugin ENCAPSULADO, cujo tratador de erro faz duas coisas: `ErroFinanceiro` com
 * `sem_acesso` (a segunda camada da R15, se um dia alguém esquecer o guarda) vira o MESMO 404 do
 * sistema; qualquer outro erro sobe ao tratador raiz (500 "Algo deu errado", sem o texto do erro).
 *
 * Regras de TODA rota deste plugin (o teste `financeiro-guarda.test.ts` confere as duas primeiras):
 * - `{ preHandler: exigirFinanceiro }` explícito na própria rota (a segunda camada esconderia um
 *   guarda esquecido, por isso a varredura G1 olha o `preHandler` de cada rota);
 * - a empresa vem só de `solicitanteDaRequisicao(req)`, nunca da URL nem do formulário;
 * - nada de banco antes do guarda; depois de gravar, 303 (PRG) com `?ok=<chave fixa>`.
 *
 * Quem implementa cada tela troca o stub do seu arquivo (uma função `registrarFinanceiroX`), sem
 * mexer nos outros nem em `financeiro-comum.ts`:
 *   financeiro.ts            R1 (início)                         [etapa 3a]
 *   financeiro-receber.ts    R6, R7 (Recebido)                   [etapa 3b]
 *   financeiro-lancar.ts     R2 a R5 (Entrou e Saiu)             [etapa 3c]
 *   financeiro-pagar.ts      R8 a R11 (Paguei)                   [etapa 3d]
 *   financeiro-mes.ts        R12 a R14 (lista do mês, desfazer)  [etapa 3e]
 *   financeiro-resultado.ts  R15 (resultado do mês)              [etapa 3e]
 */
export function registrarFinanceiro(app: FastifyInstance): void {
  app.register(async (escopo) => {
    escopo.setErrorHandler(tratadorDeErroDoFinanceiro);
    registrarFinanceiroInicio(escopo);
    registrarFinanceiroReceber(escopo);
    registrarFinanceiroLancar(escopo);
    registrarFinanceiroPagar(escopo);
    registrarFinanceiroMes(escopo);
    registrarFinanceiroResultado(escopo);
    registrarFinanceiroAjustes(escopo);
    registrarFinanceiroAjustesTipos(escopo);
  });
}

/** "Atendimentos de hoje", "de ontem" ou "de 15/12 (segunda-feira)": o título da lista do dia visto. */
function tituloDoDia(dia: string, hoje: string): string {
  if (dia === hoje) {
    return "Atendimentos de hoje";
  }
  const texto = opcoesDeOutroDia(hoje).find((o) => o.valor === dia)?.texto ?? dia;
  return dia === somarDias(hoje, -1) ? "Atendimentos de ontem" : `Atendimentos de ${texto}`;
}

/** Um atendimento da lista: hora, cliente, valor, serviço e profissional, e o que dá para fazer com ele. */
function itemDoAtendimento(a: AtendimentoDoDia, dia: string, fuso: string): HtmlSeguro {
  const situacao =
    a.recebido !== null
      ? html`<span class="ax-selo ok">${textoRecebido(a.recebido.centavos, a.recebido.forma)}</span>`
      : a.teste
        ? html`<span class="ax-selo vazado">teste</span>`
        : html`<a class="ax-botao linha" href="${comQuery(CAMINHO.receber(a.agendamentoId), { dia })}">Recebido</a>`;
  return html`<li>
<div class="pn-fin-linha"><span><span class="pn-hora">${formatarHora(a.inicio, fuso)}</span> ${a.clienteNome}</span>${dinheiro(a.precoCentavos)}</div>
<p class="pn-fin-sub">${a.servicoNome}, com ${a.profissionalNome}</p>
<div class="pn-fin-acoes">${situacao}</div>
</li>`;
}

/** Uma conta para pagar (fixa ou avulsa): nome, quando vence, valor e o link "Paguei". */
function itemParaPagar(c: ItemParaPagar): HtmlSeguro {
  return html`<li>
<div class="pn-fin-linha"><span>${c.nome}</span>${c.valorCentavos === null ? html`<span class="pn-fin-sub">valor a confirmar</span>` : dinheiro(c.valorCentavos)}</div>
<div class="pn-fin-acoes">${c.venceu ? html`<span class="ax-selo alerta">${c.vencimento}</span>` : html`<span class="pn-fin-sub">${c.vencimento}</span>`}<a class="ax-botao linha" href="${c.href}">Paguei</a></div>
</li>`;
}

/**
 * Nota das contas fixas no início, quando nenhuma vale neste mês (nem paga nem por pagar):
 * "cadastre" se não há nenhuma conta fixa ativa (nunca cadastrou ou parou todas); "comeca" se há
 * ativas, mas todas começam num mês depois deste. Com alguma conta neste mês, nenhuma nota.
 */
export function notaDasContasFixas(
  balanco: Pick<BalancoDoMes, "fixas">,
  fixas: readonly Pick<ContaFixaLida, "ativa" | "inicioMes">[],
  hoje: string,
): "cadastre" | "comeca" | null {
  if (balanco.fixas.pagas.length > 0 || balanco.fixas.porPagar.length > 0) {
    return null;
  }
  const ativas = fixas.filter((c) => c.ativa);
  if (ativas.length === 0) {
    return "cadastre";
  }
  const mes = hoje.slice(0, 7);
  return ativas.every((c) => c.inicioMes.slice(0, 7) > mes) ? "comeca" : null;
}

/**
 * R1: GET /painel/financeiro, o início (etapa 3a). Parâmetros: `dia?` (AAAA-MM-DD, de hoje-7 a
 * hoje; fora disso ou inválido, 303 para /painel/financeiro) e `ok?` (chave de `SUCESSOS`).
 * Frase do mês, botões Entrou e Saiu, atendimentos do dia com "Recebido", "ver outro dia",
 * "para pagar este mês" e os links do mês e do resultado.
 *
 * O "hoje" e o mês vêm do banco, no fuso da empresa (`hojeDoFinanceiro`); o balanço pede o mês
 * explícito para a frase e o "hoje" nunca discordarem na virada do mês.
 */
export function registrarFinanceiroInicio(app: FastifyInstance): void {
  app.get(CAMINHO.inicio, { preHandler: exigirFinanceiro }, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const { hoje, fuso } = await hojeDoFinanceiro(quem);

    const pedido = parametro(req, "dia");
    let dia = hoje;
    if (pedido !== "") {
      const lido = lerDiaDoInicio(pedido, hoje);
      if (lido === null) {
        return reply.redirect(CAMINHO.inicio, 303);
      }
      dia = lido;
    }
    const ontem = somarDias(hoje, -1);
    const [balanco, doDia, deOntem, fixas] = await Promise.all([
      balancoDoMes(quem, hoje.slice(0, 7)),
      atendimentosDoDia(quem, dia),
      dia === hoje ? atendimentosDoDia(quem, ontem) : Promise.resolve<AtendimentoDoDia[]>([]),
      listarContasFixas(quem),
    ]);

    const semRecebido = deOntem.filter((a) => !a.teste && a.recebido === null).length;
    const paraPagar = itensParaPagar(balanco, hoje);
    const notaFixas = notaDasContasFixas(balanco, fixas, hoje);

    return entregarPaginaFinanceiro(req, reply, {
      titulo: "Financeiro",
      conteudo: () => html`${avisoDeSucesso(req)}
<section class="ax-cartao pn-bloco">
${fraseDoMes(balanco.mes, balanco.entrouCentavos, balanco.saiuCentavos, balanco.sobrouCentavos, anoDe(hoje))}
<p class="pn-fin-botoes"><a class="ax-botao" href="${CAMINHO.entrou}">Entrou dinheiro</a><a class="ax-botao" href="${CAMINHO.saiu}">Saiu dinheiro</a></p>
<p class="pn-links"><a href="${CAMINHO.mes}">Ver tudo deste mês</a><a href="${CAMINHO.resultado}">Resultado do mês</a><a href="${CAMINHO.ajustes}">Ajustes do financeiro</a></p>
</section>
${semRecebido > 0 ? html`<div class="ax-aviso" role="status">${textoDeAtendimentosSemRecebido(semRecebido)} <a href="${comQuery(CAMINHO.inicio, { dia: ontem })}">Ver ontem</a></div>` : ""}
<section class="ax-cartao pn-bloco">
<h2>${tituloDoDia(dia, hoje)}</h2>
${doDia.length === 0 ? html`<p class="ax-nota">Nenhum atendimento neste dia.</p>` : html`<ul class="pn-fin-lista">${doDia.map((a) => itemDoAtendimento(a, dia, fuso))}</ul>`}
<form method="get" action="${CAMINHO.inicio}">
${campoSelecao({ nome: "dia", rotulo: "Ver outro dia", opcoes: opcoesDeOutroDia(hoje), selecionado: dia })}
${botao("Ver", "linha")}
</form>
</section>
<section class="ax-cartao pn-bloco">
<h2>Para pagar este mês</h2>
${paraPagar.length === 0 ? html`<p class="ax-nota">Nada para pagar este mês.</p>` : html`<ul class="pn-fin-lista">${paraPagar.map(itemParaPagar)}</ul>`}
${notaFixas === "cadastre" ? html`<p class="ax-nota">Cadastre o aluguel, a luz e as outras contas do mês em <a href="${CAMINHO.ajustes}">Ajustes</a>.</p>` : ""}
${notaFixas === "comeca" ? html`<p class="ax-nota">${fixas.filter((c) => c.ativa).length === 1 ? "Sua conta fixa começa no mês que vem." : "Suas contas fixas começam no mês que vem."}</p>` : ""}
<p class="pn-links"><a href="${CAMINHO.ajustesContaNova}">Cadastrar uma conta</a></p>
</section>`,
    });
  });
}
