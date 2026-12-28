import { randomUUID } from "node:crypto";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import type {
  BalancoDoMes,
  CategoriaLida,
  LancamentoLido,
  MotivoDesfazer,
  MotivoLancar,
  ResumoDoMes,
} from "../db/financeiro.ts";
import { ErroFinanceiro } from "../db/financeiro.ts";
import type {
  CategoriaDoDono,
  MotivoCategoria,
  MotivoContaAvulsa,
  MotivoContaFixa,
} from "../db/financeiro-cadastros.ts";
import { lerDia } from "../dominio/agenda.ts";
import { formatarReais, lerPorcentagem, lerPreco, pct } from "../dominio/dinheiro.ts";
import type { ConfigTaxas } from "../dominio/financeiro.ts";
import {
  CATEGORIAS_PADRAO,
  type CategoriaEscolhida,
  DESCRICAO_CONTA_MAX,
  DESCRICAO_LANCAMENTO_MAX,
  DIAS_PARA_TRAS,
  ehCategoriaPadrao,
  ehForma,
  FORMAS,
  type Forma,
  lerMes,
  NOME_CATEGORIA_MAX,
  NOME_CONTA_FIXA_MAX,
  ROTULO_FORMA,
  somarMeses,
  type Tipo,
  taxaDaForma,
  VALOR_MAXIMO_CENTAVOS,
} from "../dominio/financeiro.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { avisoOk, botoesDeOpcao, campoCsrf, campoSelecao, campoTexto } from "./formularios.ts";
import {
  negocioDaRequisicao,
  responderNaoEncontrada,
  sessaoDaRequisicao,
  temaDaRequisicao,
} from "./guardas.ts";
import { type HtmlSeguro, html, type ValorHtml } from "./html.ts";
import { paginaErro, renderizarPagina } from "./layout.ts";
import { navegacaoDoPainel } from "./navegacao.ts";
import { csrfParaFormulario } from "./protecao.ts";
import { comQuery, diaPorExtenso, formatarDia, parametro, somarDias } from "./rotas/agenda.ts";
import { mesPorExtenso } from "./secretaria-comum.ts";

/**
 * Peças comuns das telas do financeiro (fatia 2.5b-1). ESTE ARQUIVO FICA CONGELADO depois da
 * etapa 2: as telas (etapas 3a a 3e) só o USAM. Precisou de um ajudante novo? Ponha no arquivo da
 * sua rota e avise; se dois precisarem do mesmo, ele sobe para cá no fechamento (etapa 4).
 *
 * O que há aqui (nada lê banco; tudo é função pura ou monta HTML escapado por `html`):
 * - A) moldura da página (`entregarPaginaFinanceiro`), os caminhos (`CAMINHO`), o tratador de erro
 *      do plugin (`tratadorDeErroDoFinanceiro`) e a página "em construção" dos stubs;
 * - B) textos: `MENSAGEM_DO_MOTIVO` (um para cada motivo do serviço), `SUCESSOS` (`?ok=chave`),
 *      status e campo de cada recusa, e as "recusas calmas" do toque duplo;
 * - C) formatações: dinheiro, frase do mês, comparação, barras, mês e dia por extenso, contas para pagar;
 * - D) leitura do que o dono digitou: valor, data, forma, categoria (`p:<chave>` ou `c:<uuid>`);
 * - E) pedaços de formulário com a mesma cara em todas as telas (valor, forma, categoria, data,
 *      anotação, "Mais opções") e o passo de conferência da taxa do cartão;
 * - F) agrupamento da lista do mês (`agruparDoMes`) e o motivo do desfazer.
 *
 * Regras que valem para toda tela (o plano técnico, seções 3 e 5): a empresa vem só da sessão
 * (`solicitanteDaRequisicao`); mensagem de sucesso só por chave fixa; nenhum `.message` de erro na
 * tela; nada de JavaScript nem `style` inline; todo texto de usuário passa por `html`.
 */

// Reexportações de conveniência: quem escreve uma tela importa tudo daqui.
export { centavosParaCampo, formatarReais, formatarSaldo } from "../dominio/dinheiro.ts";
export { exigirFinanceiro, solicitanteDaRequisicao } from "./guarda-financeiro.ts";
export {
  comQuery,
  diaLocal,
  diaPorExtenso,
  formatarDia,
  formatarHora,
  idDaUrl,
  parametro,
  somarDias,
} from "./rotas/agenda.ts";
export { mesPorExtenso } from "./secretaria-comum.ts";
export { somarMeses };

// ---------------------------------------------------------------------------------------------
// A) Moldura, caminhos, erro do plugin
// ---------------------------------------------------------------------------------------------

/** Os endereços das telas. Use estes em links e redirecionamentos (um só lugar para mudar). */
export const CAMINHO = {
  inicio: "/painel/financeiro",
  entrou: "/painel/financeiro/entrou",
  saiu: "/painel/financeiro/saiu",
  mes: "/painel/financeiro/mes",
  resultado: "/painel/financeiro/resultado",
  receber: (agendamentoId: string) => `/painel/financeiro/receber/${agendamentoId}`,
  pagarFixa: (contaFixaId: string) => `/painel/financeiro/pagar/fixa/${contaFixaId}`,
  pagarConta: (contaId: string) => `/painel/financeiro/pagar/conta/${contaId}`,
  desfazer: (lancamentoId: string) => `/painel/financeiro/desfazer/${lancamentoId}`,
  // Ajustes (fatia 2.5b-2)
  ajustes: "/painel/financeiro/ajustes",
  ajustesFixaNova: "/painel/financeiro/ajustes/fixas/nova",
  ajustesFixa: (contaFixaId: string) => `/painel/financeiro/ajustes/fixas/${contaFixaId}`,
  ajustesFixaAtiva: (contaFixaId: string) =>
    `/painel/financeiro/ajustes/fixas/${contaFixaId}/ativa`,
  ajustesContaNova: "/painel/financeiro/ajustes/contas/nova",
  ajustesConta: (contaId: string) => `/painel/financeiro/ajustes/contas/${contaId}`,
  ajustesContaCancelar: (contaId: string) =>
    `/painel/financeiro/ajustes/contas/${contaId}/cancelar`,
  ajustesTipos: "/painel/financeiro/ajustes/tipos",
  ajustesTipoNovo: "/painel/financeiro/ajustes/tipos/novo",
  ajustesTipo: (categoriaId: string) => `/painel/financeiro/ajustes/tipos/${categoriaId}`,
  ajustesTipoAtiva: (categoriaId: string) =>
    `/painel/financeiro/ajustes/tipos/${categoriaId}/ativa`,
  ajustesTaxa: "/painel/financeiro/ajustes/taxa",
} as const;

export interface PaginaFinanceiro {
  /** Padrão: 200. Use 400 (campo inválido) ou 409 (recusa de negócio) ao repopular um formulário. */
  readonly status?: number;
  readonly titulo: string;
  /** "estreita" (padrão): 480 px, boa para formulários. "larga": a lista do mês e o resultado. */
  readonly largura?: "estreita" | "larga";
  /** Recebe o token `_csrf` da sessão: passe-o a `formulario({ csrf })` e a `telaDaTaxa`. */
  readonly conteudo: (csrf: string) => HtmlSeguro;
}

/**
 * Entrega uma página do financeiro na moldura do painel (menu da sessão, "Sair", sobretítulo
 * "Financeiro"). Só vale depois de `exigirFinanceiro` na rota.
 */
export function entregarPaginaFinanceiro(
  req: FastifyRequest,
  reply: FastifyReply,
  p: PaginaFinanceiro,
): FastifyReply {
  const sessao = sessaoDaRequisicao(req);
  const csrf = csrfParaFormulario(req, reply, req.server.painel.config);
  return reply
    .code(p.status ?? 200)
    .type("text/html; charset=utf-8")
    .send(
      renderizarPagina({
        tema: temaDaRequisicao(req),
        negocio: negocioDaRequisicao(req),
        titulo: p.titulo,
        sobretitulo: "Financeiro",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
        sair: { csrf },
        // O invólucro dá o espaço entre os cartões (sem ele ficavam encostados nas capturas).
        conteudo: html`<div class="pn-fin-pagina">${p.conteudo(csrf)}</div>`,
        ...(p.largura ? { largura: p.largura } : {}),
      }),
    );
}

const NAO_ACHADO = {
  atendimento: [
    "Atendimento não encontrado",
    "Esse atendimento não existe ou não está mais disponível.",
  ],
  conta: ["Conta não encontrada", "Essa conta não existe ou não está mais disponível."],
  movimento: ["Movimento não encontrado", "Esse movimento não existe ou não pode ser desfeito."],
  tipo: ["Tipo não encontrado", "Esse tipo não existe ou não está mais disponível."],
} as const;

/** 404 de "não achei" para id da URL (atendimento, conta ou movimento): mesma página em todas as telas. */
export function naoAchadoFinanceiro(reply: FastifyReply, o: keyof typeof NAO_ACHADO): FastifyReply {
  const [titulo, mensagem] = NAO_ACHADO[o];
  return reply
    .code(404)
    .type("text/html; charset=utf-8")
    .send(paginaErro(404, titulo, mensagem));
}

/** A página dos stubs da etapa 2: cada tela da etapa 3 troca isto pela tela de verdade. */
export function emConstrucao(
  req: FastifyRequest,
  reply: FastifyReply,
  titulo: string,
): FastifyReply {
  return entregarPaginaFinanceiro(req, reply, {
    titulo,
    conteudo: () =>
      html`<div class="ax-cartao"><p class="ax-intro">Esta tela está em construção.</p><p class="pn-links"><a href="${CAMINHO.inicio}">Voltar ao financeiro</a></p></div>`,
  });
}

/**
 * Tratador de erro do plugin do financeiro (segunda camada da R15): o serviço recusou o acesso
 * (`sem_acesso`) → o MESMO 404 do sistema; qualquer outro erro sobe para o tratador raiz (500
 * "Algo deu errado", sem o texto do erro). Instalado com `escopo.setErrorHandler(...)`.
 */
export async function tratadorDeErroDoFinanceiro(
  erro: FastifyError,
  _req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  if (erro instanceof ErroFinanceiro && erro.codigo === "sem_acesso") {
    return responderNaoEncontrada(reply);
  }
  throw erro;
}

// ---------------------------------------------------------------------------------------------
// B) Textos: motivos do serviço, sucessos, recusas calmas
// ---------------------------------------------------------------------------------------------

/**
 * Uma frase para cada motivo de recusa do serviço (`MotivoLancar`). O `Record` obriga a cobrir todo
 * motivo novo. Dois motivos têm frase melhor com um dado a mais: use `mensagemDoMotivo(motivo, ctx)`.
 */
export const MENSAGEM_DO_MOTIVO: Readonly<Record<MotivoLancar, string>> = {
  valor: "Digite um valor entre R$ 0,01 e R$ 1.000.000,00.",
  forma: "Escolha como foi: dinheiro, Pix, cartão de débito, cartão de crédito ou boleto.",
  categoria: "Escolha do que é este dinheiro.",
  data: "A data não pode ser no futuro nem de mais de um ano atrás.",
  descricao: `A anotação pode ter até ${DESCRICAO_LANCAMENTO_MAX} letras, só texto simples.`,
  nao_encontrado: "Não encontrei isso. Volte e tente de novo.",
  ja_recebido: "Este atendimento já foi recebido.",
  ja_pago: "Esta conta já foi paga.",
  agendamento_nao_confirmado: "Só dá para receber um atendimento confirmado.",
  agendamento_futuro: "Este atendimento ainda não aconteceu. Dá para receber a partir do dia dele.",
  agendamento_de_teste: "Este atendimento é de teste e não pode ser recebido.",
  conta_cancelada: "Esta conta foi cancelada e não pode ser paga.",
  conta_desativada: "Você parou de cobrar esta conta. Para pagar, ative de novo em Ajustes.",
  conta_nao_comecou: "Esta conta ainda não começou neste mês.",
  mes_adiantado: "Só dá para pagar esta conta até o mês que vem.",
  antes_do_atendimento: "O dia do recebimento não pode ser antes do dia do atendimento.",
  pedido: "Não deu para confirmar este envio. Volte e tente de novo.",
  ja_lancado: "Pronto. Você tocou duas vezes, mas foi guardado uma vez só.",
};

/** O mesmo para as recusas do "Desfazer" (`MotivoDesfazer`). */
export const MENSAGEM_DO_DESFAZER: Readonly<Record<MotivoDesfazer, string>> = {
  nao_encontrado: "Não encontrei este movimento.",
  ja_desfeito: "Isso já foi desfeito.",
  e_um_desfazer: "A taxa da maquininha é desfeita junto com a entrada.",
  desfaca_a_entrada: "A taxa da maquininha é desfeita junto com a entrada.",
  descricao: "O motivo é longo demais.",
};

export interface ContextoDaMensagem {
  /** "AAAA-MM-DD" (dia 1): o mês em que a conta fixa começa (de `ContaFixaLida.inicioMes`). */
  readonly inicioMes?: string;
  /** O ano de hoje, para "março" (mesmo ano) ou "março de 2027" (outro ano). */
  readonly anoAtual?: number;
  /** "AAAA-MM-DD": o dia do atendimento, para "(15/12)". */
  readonly diaDoAtendimento?: string;
}

/**
 * A mensagem de um motivo de recusa. Com o contexto, "conta_nao_comecou" diz o mês ("Esta conta só
 * começa em março.") e "antes_do_atendimento" diz o dia ("... (15/12)."). Sem ele, a frase geral.
 */
export function mensagemDoMotivo(motivo: MotivoLancar, contexto: ContextoDaMensagem = {}): string {
  if (motivo === "conta_nao_comecou" && contexto.inicioMes !== undefined) {
    return `Esta conta só começa em ${nomeDoMes(contexto.inicioMes, contexto.anoAtual ?? anoDe(contexto.inicioMes))}.`;
  }
  if (motivo === "antes_do_atendimento" && contexto.diaDoAtendimento !== undefined) {
    return `O dia do recebimento não pode ser antes do dia do atendimento (${formatarDia(contexto.diaDoAtendimento).slice(0, 5)}).`;
  }
  return MENSAGEM_DO_MOTIVO[motivo];
}

/** Erro de campo (400), "não achei" (404) ou recusa de negócio (409). Para repopular o formulário. */
export function statusDoMotivo(motivo: MotivoLancar): 400 | 404 | 409 {
  switch (motivo) {
    case "valor":
    case "forma":
    case "categoria":
    case "data":
    case "descricao":
    case "pedido":
      return 400;
    case "nao_encontrado":
      return 404;
    default:
      return 409;
  }
}

/** Em que campo do formulário a mensagem do motivo aparece (`null` = aviso no alto da página). */
export function campoDoMotivo(
  motivo: MotivoLancar,
): "valor" | "forma" | "categoria" | "data" | "anotacao" | null {
  switch (motivo) {
    case "valor":
    case "forma":
    case "categoria":
      return motivo;
    case "data":
    case "antes_do_atendimento":
      return "data";
    case "descricao":
      return "anotacao";
    default:
      return null;
  }
}

/** Mensagens de sucesso, escolhidas por chave fixa (a URL nunca carrega texto livre). */
export const SUCESSOS = {
  entrou: "Pronto. A entrada foi guardada.",
  entrou_com_taxa: "Pronto. A entrada foi guardada, e a taxa da maquininha também, como saída.",
  saiu: "Pronto. A saída foi guardada.",
  repetido: "Pronto. Você tocou duas vezes, mas foi guardado uma vez só.",
  recebido: "Pronto. O recebimento foi guardado.",
  recebido_com_taxa:
    "Pronto. O recebimento foi guardado, e a taxa da maquininha também, como saída.",
  ja_recebido: "Este atendimento já foi recebido.",
  pago: "Pronto. O pagamento foi guardado.",
  ja_pago: "Esta conta já foi paga.",
  desfeito: "Pronto. O movimento foi desfeito.",
  ja_desfeito: "Isso já foi desfeito.",
  // Ajustes (fatia 2.5b-2)
  fixa_criada: "Pronto. A conta fixa foi guardada.",
  fixa_mudada: "Pronto. A conta fixa foi mudada. Os meses já pagos não mudam.",
  fixa_parada: "Pronto. Essa conta não aparece mais em Para pagar.",
  fixa_ativa: "Pronto. Essa conta voltou a aparecer em Para pagar.",
  conta_criada: "Pronto. A conta para pagar foi guardada.",
  conta_mudada: "Pronto. A conta para pagar foi mudada.",
  conta_cancelada: "Pronto. Essa conta foi cancelada e não aparece mais em Para pagar.",
  conta_reaberta: "Pronto. Essa conta voltou para a lista de Para pagar.",
  tipo_criado: "Pronto. O tipo foi criado.",
  tipo_mudado: "Pronto. O nome do tipo foi mudado.",
  tipo_parado: "Pronto. Esse tipo não aparece mais nas escolhas.",
  tipo_ativo: "Pronto. Esse tipo voltou para as escolhas.",
  taxa_salva: "Pronto. As taxas foram guardadas.",
  taxa_igual: "Nada mudou: a taxa já era essa.",
} as const;
export type ChaveSucesso = keyof typeof SUCESSOS;

export function ehChaveSucesso(valor: unknown): valor is ChaveSucesso {
  return typeof valor === "string" && Object.hasOwn(SUCESSOS, valor);
}

/** O aviso verde do `?ok=chave` da URL (só chave conhecida), ou nada. */
export function avisoDeSucesso(req: FastifyRequest): HtmlSeguro | "" {
  const chave = parametro(req, "ok");
  return ehChaveSucesso(chave) ? avisoOk(SUCESSOS[chave]) : "";
}

/**
 * Toque duplo e vez perdida: o segundo POST não é erro, é "isso já foi feito". A rota responde 303
 * com `?ok=<chave>` (aviso informativo, nunca vermelho). `null` = não é recusa calma.
 */
export function recusaCalma(motivo: MotivoLancar | MotivoDesfazer): ChaveSucesso | null {
  switch (motivo) {
    case "ja_recebido":
      return "ja_recebido";
    case "ja_pago":
      return "ja_pago";
    case "ja_lancado":
      return "repetido";
    case "ja_desfeito":
      return "ja_desfeito";
    default:
      return null;
  }
}

/** PRG: 303 para `caminho` com os campos de query (vazios saem) e `ok=<chave>`. */
export function voltarComAviso(
  reply: FastifyReply,
  caminho: string,
  chave: ChaveSucesso,
  campos: Record<string, string | undefined> = {},
): FastifyReply {
  return reply.redirect(comQuery(caminho, { ...campos, ok: chave }), 303);
}

/** Frases da tela de Ajustes (fatia 2.5b-2): uma para cada motivo de recusa do serviço de cadastros. */
export const MENSAGEM_DA_CONTA_FIXA: Readonly<Record<MotivoContaFixa, string>> = {
  nome: `Escreva o nome da conta, por exemplo Aluguel (até ${NOME_CONTA_FIXA_MAX} letras).`,
  nome_repetido:
    "Já existe uma conta fixa com esse nome. Se você tocou duas vezes, ela já foi guardada.",
  categoria: "Escolha do que é esta conta.",
  dia: "Escolha o dia do vencimento, de 1 a 31.",
  valor: "Digite um valor entre R$ 0,01 e R$ 1.000.000,00, ou deixe em branco.",
  comeca: "Escolha se a conta começa neste mês ou no mês que vem.",
  nao_encontrado: "Não encontrei essa conta. Volte e tente de novo.",
};

export const MENSAGEM_DA_CONTA: Readonly<Record<MotivoContaAvulsa, string>> = {
  descricao: `Escreva o que é a conta, por exemplo Conserto do ar (até ${DESCRICAO_CONTA_MAX} letras).`,
  pedido: "Não deu para confirmar este envio. Volte e tente de novo.",
  categoria: "Escolha do que é esta conta.",
  valor: "Digite um valor entre R$ 0,01 e R$ 1.000.000,00.",
  vencimento: "Escolha uma data de vencimento válida.",
  nao_encontrado: "Não encontrei essa conta. Volte e tente de novo.",
  conta_paga: "Esta conta já foi paga. Para corrigir, desfaça o pagamento em Tudo deste mês.",
  conta_cancelada: "Esta conta foi cancelada. Desfaça o cancelamento para mudar.",
};

export const MENSAGEM_DO_TIPO: Readonly<Record<MotivoCategoria, string>> = {
  tipo: "Escolha se é um tipo de entrada ou um tipo de gasto.",
  nome: `Escreva o nome do tipo (até ${NOME_CATEGORIA_MAX} letras).`,
  nome_reservado: "Esse nome já é de um tipo pronto. Escolha outro.",
  nome_repetido: "Já existe um tipo com esse nome. Se você tocou duas vezes, ele já foi guardado.",
  nao_encontrado: "Não encontrei esse tipo. Volte e tente de novo.",
};

/** O campo do formulário de conta fixa onde a frase aparece (`null` = aviso no alto ou 404). */
export function campoDaContaFixa(
  motivo: MotivoContaFixa,
): "nome" | "categoria" | "dia" | "valor" | "comeca" | null {
  switch (motivo) {
    case "nome":
    case "nome_repetido":
      return "nome";
    case "categoria":
    case "dia":
    case "valor":
    case "comeca":
      return motivo;
    default:
      return null;
  }
}

export function statusDaContaFixa(motivo: MotivoContaFixa): 400 | 404 | 409 {
  return motivo === "nome_repetido" ? 409 : motivo === "nao_encontrado" ? 404 : 400;
}

export function campoDaConta(
  motivo: MotivoContaAvulsa,
): "descricao" | "categoria" | "valor" | "vencimento" | null {
  switch (motivo) {
    case "descricao":
    case "categoria":
    case "valor":
    case "vencimento":
      return motivo;
    default:
      return null;
  }
}

export function statusDaConta(motivo: MotivoContaAvulsa): 400 | 404 | 409 {
  switch (motivo) {
    case "nao_encontrado":
      return 404;
    case "conta_paga":
    case "conta_cancelada":
      return 409;
    default:
      return 400;
  }
}

export function statusDoTipo(motivo: MotivoCategoria): 400 | 404 | 409 {
  return motivo === "nome_repetido" ? 409 : motivo === "nao_encontrado" ? 404 : 400;
}

// ---------------------------------------------------------------------------------------------
// C) Formatações
// ---------------------------------------------------------------------------------------------

/** O ano de "AAAA-MM-DD" ou "AAAA-MM". */
export function anoDe(dia: string): number {
  return Number(dia.slice(0, 4));
}

/**
 * Nome do mês de "AAAA-MM" (ou "AAAA-MM-DD") por extenso: "dezembro" no ano atual,
 * "dezembro de 2025" em outro ano.
 */
export function nomeDoMes(mes: string, anoAtual: number): string {
  const completo = mesPorExtenso(`${mes.slice(0, 7)}-01`);
  return anoDe(mes) === anoAtual ? (completo.split(" de ")[0] ?? completo) : completo;
}

/** O valor em reais dentro de um `<span class="pn-hora">` (fonte de número). Sempre com "R$". */
export function dinheiro(centavos: number): HtmlSeguro {
  return html`<span class="pn-hora">${formatarReais(centavos)}</span>`;
}

/** "sobrou R$ 400,00" ou, se for negativo, "faltou R$ 300,00" em vermelho (nunca sinal de menos). */
export function textoDoSaldo(sobrouCentavos: number): HtmlSeguro {
  return sobrouCentavos < 0
    ? html`<strong class="pn-fin-faltou">faltou ${dinheiro(-sobrouCentavos)}</strong>`
    : html`sobrou ${dinheiro(sobrouCentavos)}`;
}

/**
 * A frase do mês: "Em dezembro entrou R$ X, saiu R$ Y e sobrou R$ Z." (ou "faltou", em vermelho).
 * Sem movimento: "Em dezembro ainda não entrou nem saiu dinheiro." `mes` é "AAAA-MM"; `anoAtual`
 * decide se o nome do mês leva o ano. "Saiu" já vem sem a retirada do dono (como no balanço).
 */
export function fraseDoMes(
  mes: string,
  entrouCentavos: number,
  saiuCentavos: number,
  sobrouCentavos: number,
  anoAtual: number,
): HtmlSeguro {
  const nome = nomeDoMes(mes, anoAtual);
  if (entrouCentavos === 0 && saiuCentavos === 0) {
    return html`<p class="pn-fin-frase">Em ${nome} ainda não entrou nem saiu dinheiro.</p>`;
  }
  return html`<p class="pn-fin-frase">Em ${nome} entrou ${dinheiro(entrouCentavos)}, saiu ${dinheiro(saiuCentavos)} e ${textoDoSaldo(sobrouCentavos)}.</p>`;
}

function linhaDeComparacao(rotulo: string, atual: number, anterior: number, nome: string): string {
  const diferenca = atual - anterior;
  if (diferenca === 0) {
    return `${rotulo} o mesmo que em ${nome}.`;
  }
  return `${rotulo} ${formatarReais(Math.abs(diferenca))} ${diferenca > 0 ? "a mais" : "a menos"} que em ${nome}.`;
}

/**
 * Comparação com o mês anterior, em frases ("Entrou R$ 600,00 a mais que em novembro.", "Sobrou o
 * mesmo que em novembro."). `nomeAnterior` é o nome por extenso ("novembro"). Sem nenhum movimento
 * no mês anterior: "Em novembro não há movimentos para comparar."
 */
export function comparacao(
  atual: ResumoDoMes,
  anterior: ResumoDoMes,
  nomeAnterior: string,
): readonly string[] {
  if (
    anterior.entrouCentavos === 0 &&
    anterior.saiuCentavos === 0 &&
    anterior.retiradaCentavos === 0
  ) {
    return [`Em ${nomeAnterior} não há movimentos para comparar.`];
  }
  return [
    linhaDeComparacao("Entrou", atual.entrouCentavos, anterior.entrouCentavos, nomeAnterior),
    linhaDeComparacao("Sobrou", atual.sobrouCentavos, anterior.sobrouCentavos, nomeAnterior),
  ];
}

/**
 * As classes da barrinha de uma categoria no resultado: `pn-fin-barra pn-fin-barra-N`, com N de 0 a
 * 20 (passos de 5 %). A maior vale 20; quem tem valor nunca fica abaixo de 1. É desenho, não dinheiro
 * (conta inteira), e vai sempre em classe fixa: o CSP não deixa `style` inline.
 */
export function classeDaBarra(centavos: number, maiorCentavos: number): string {
  if (centavos <= 0 || maiorCentavos <= 0) {
    return "pn-fin-barra pn-fin-barra-0";
  }
  const passo = Number((BigInt(centavos) * 20n) / BigInt(maiorCentavos));
  return `pn-fin-barra pn-fin-barra-${Math.min(20, Math.max(1, passo))}`;
}

/** "Recebido R$ 80,00 no Pix" (o atendimento já recebido, no início). */
export function textoRecebido(centavos: number, forma: Forma): string {
  return `Recebido ${formatarReais(centavos)} no ${ROTULO_FORMA[forma]}`;
}

/** "Ficou 1 atendimento de ontem sem Recebido." / "Ficaram 3 atendimentos de ontem sem Recebido." */
export function textoDeAtendimentosSemRecebido(n: number): string {
  return n === 1
    ? "Ficou 1 atendimento de ontem sem Recebido."
    : `Ficaram ${n} atendimentos de ontem sem Recebido.`;
}

/** A origem do movimento, em palavras (para a lista do mês). */
export function rotuloDaOrigem(origem: string): string {
  switch (origem) {
    case "manual":
      return "Lançado por você";
    case "atendimento":
      return "Recebido do atendimento";
    case "conta_fixa":
      return "Conta fixa";
    case "conta_avulsa":
      return "Conta para pagar";
    case "taxa_cartao":
      return "Taxa da maquininha";
    default:
      return "";
  }
}

/** Dia do vencimento num mês "AAAA-MM": dia 31 em mês curto vale o último dia do mês. */
export function dataDoVencimento(mes: string, dia: number): string {
  const ano = Number(mes.slice(0, 4));
  const numero = Number(mes.slice(5, 7));
  const ultimo = new Date(Date.UTC(ano, numero, 0)).getUTCDate();
  return `${mes.slice(0, 7)}-${String(Math.min(dia, ultimo)).padStart(2, "0")}`;
}

/**
 * "venceu dia 10" / "venceu em 10/11" (já passou) ou "vence dia 28" / "vence em 05/01" / "vence hoje".
 * "dia N" quando é no mesmo mês de hoje; "em dd/mm" nos outros meses.
 */
export function textoDoVencimento(data: string, hoje: string): string {
  if (data === hoje) {
    return "vence hoje";
  }
  const quando =
    data.slice(0, 7) === hoje.slice(0, 7)
      ? `dia ${Number(data.slice(8, 10))}`
      : `em ${data.slice(8, 10)}/${data.slice(5, 7)}`;
  return data < hoje ? `venceu ${quando}` : `vence ${quando}`;
}

export interface ItemParaPagar {
  readonly tipo: "fixa" | "conta";
  readonly id: string;
  /** Nome da conta fixa ou descrição da conta para pagar. */
  readonly nome: string;
  /** "AAAA-MM-DD": o vencimento (ou o dia do mês da conta fixa). */
  readonly data: string;
  /** "venceu dia 10", "vence em 05/01"... */
  readonly vencimento: string;
  readonly venceu: boolean;
  /** `null` = "valor a confirmar" (conta fixa sem valor aproximado). */
  readonly valorCentavos: number | null;
  /** Link do "Paguei" desta conta (a fixa leva `?mes=` e `volta=inicio`). */
  readonly href: string;
}

/**
 * "Para pagar este mês": as contas fixas ainda não pagas do mês do balanço junto com as contas
 * para pagar abertas, por data e depois por nome. `hoje` é o do fuso da empresa (`hojeDoFinanceiro`).
 */
export function itensParaPagar(
  b: Pick<BalancoDoMes, "mes" | "fixas" | "contasParaPagar">,
  hoje: string,
): ItemParaPagar[] {
  const fixas: ItemParaPagar[] = b.fixas.porPagar.map((f) => {
    const data = dataDoVencimento(b.mes, f.vencimentoDia);
    return {
      tipo: "fixa",
      id: f.contaFixaId,
      nome: f.nome,
      data,
      vencimento: textoDoVencimento(data, hoje),
      venceu: data < hoje,
      valorCentavos: f.valorAproximadoCentavos,
      href: comQuery(CAMINHO.pagarFixa(f.contaFixaId), { mes: b.mes, volta: "inicio" }),
    };
  });
  const contas: ItemParaPagar[] = b.contasParaPagar.map((c) => ({
    tipo: "conta",
    id: c.id,
    nome: c.descricao,
    data: c.vencimento,
    vencimento: textoDoVencimento(c.vencimento, hoje),
    venceu: c.vencimento < hoje,
    valorCentavos: c.valorCentavos,
    href: CAMINHO.pagarConta(c.id),
  }));
  return [...contas, ...fixas].sort((a, b2) =>
    a.data < b2.data ? -1 : a.data > b2.data ? 1 : a.nome.localeCompare(b2.nome, "pt-BR"),
  );
}

// ---------------------------------------------------------------------------------------------
// C2) Dia e mês da tela
// ---------------------------------------------------------------------------------------------

/** Quantos dias para trás o início deixa "ver outro dia". */
export const DIAS_DO_INICIO = 7;

/** O dia pedido em `?dia=`: de hoje menos 7 até hoje; qualquer outra coisa vira `null` (a rota volta ao início). */
export function lerDiaDoInicio(texto: string, hoje: string): string | null {
  const dia = lerDia(texto);
  return dia !== null && dia <= hoje && dia >= somarDias(hoje, -DIAS_DO_INICIO) ? dia : null;
}

/** As opções do "Ver outro dia" (para `campoSelecao`): Hoje, Ontem e os 6 dias antes, com o dia da semana. */
export function opcoesDeOutroDia(hoje: string): { valor: string; texto: string }[] {
  return Array.from({ length: DIAS_DO_INICIO + 1 }, (_, i) => {
    const dia = somarDias(hoje, -i);
    const texto = i === 0 ? "Hoje" : i === 1 ? "Ontem" : diaPorExtenso(dia).replace(/\/\d{4}/, "");
    return { valor: dia, texto };
  });
}

/** O mês pedido em `?mes=` ("AAAA-MM", de no máximo o mês atual); inválido ou futuro vira `null`. */
export function lerMesDaTela(texto: string, mesAtual: string): string | null {
  return lerMes(texto) !== null && texto <= mesAtual ? texto : null;
}

export interface OpcoesSetasDeMes {
  /** O mês que está na tela ("AAAA-MM"). */
  readonly mes: string;
  /** O mês de hoje no fuso da empresa ("AAAA-MM"): o "seguinte" só aparece até ele. */
  readonly mesAtual: string;
  readonly anoAtual: number;
  /** O caminho da tela ("/painel/financeiro/mes"); o link leva `?mes=`. */
  readonly caminho: string;
}

/** "AAAA-MM" mais `n` meses. */
function mesMais(mes: string, n: number): string {
  return somarMeses(`${mes}-01`, n).slice(0, 7);
}

/** "← novembro" sempre; "janeiro →" só se o mês seguinte não passar do mês atual. */
export function setasDeMes(o: OpcoesSetasDeMes): HtmlSeguro {
  const anterior = mesMais(o.mes, -1);
  const seguinte = mesMais(o.mes, 1);
  return html`<nav class="pn-fin-meses" aria-label="Meses">
<a href="${comQuery(o.caminho, { mes: anterior })}">← ${nomeDoMes(anterior, o.anoAtual)}</a>
${seguinte <= o.mesAtual ? html`<a href="${comQuery(o.caminho, { mes: seguinte })}">${nomeDoMes(seguinte, o.anoAtual)} →</a>` : ""}
</nav>`;
}

/** Os limites do campo de data: de hoje menos 366 dias até hoje (atributos HTML; a garantia fica no servidor). */
export function limitesDaData(hoje: string): { min: string; max: string } {
  return { min: somarDias(hoje, -DIAS_PARA_TRAS), max: hoje };
}

// ---------------------------------------------------------------------------------------------
// D) Leitura do que o dono digitou
// ---------------------------------------------------------------------------------------------

/** Um campo de texto do corpo do formulário (`""` se faltar ou não for texto). Nunca lança. */
export function campoDoCorpo(req: FastifyRequest, nome: string): string {
  const corpo = req.body as Record<string, unknown> | null | undefined;
  if (
    corpo === null ||
    corpo === undefined ||
    typeof corpo !== "object" ||
    !Object.hasOwn(corpo, nome)
  ) {
    return "";
  }
  const v = corpo[nome];
  return typeof v === "string" ? v : "";
}

/** O id de um parâmetro de rota (`:agendamentoId`...) se for UUID; senão `null` (404 sem ir ao banco). */
export function idDaRota(req: FastifyRequest, nome: string): string | null {
  return lerUuid((req.params as Record<string, unknown> | null | undefined)?.[nome]);
}

export type ValorDigitado =
  { readonly ok: true; readonly centavos: number } | { readonly ok: false; readonly erro: string };

/** "80", "80,50", "1.500" e "R$ 12,30" viram centavos exatos; o resto vira a mensagem aprovada. */
export function lerValorDigitado(texto: string): ValorDigitado {
  const r = lerPreco(texto);
  if (!r.ok) {
    const erros = {
      vazio: "Digite o valor, por exemplo 80,00.",
      formato: "Escreva o valor com vírgula para os centavos, por exemplo 80,50.",
      negativo: "O valor não pode ser negativo.",
      grande: `O valor é alto demais. O máximo é ${formatarReais(VALOR_MAXIMO_CENTAVOS)}.`,
    } as const;
    return { ok: false, erro: erros[r.motivo] };
  }
  if (r.centavos === 0) {
    return { ok: false, erro: "Digite um valor maior que zero." };
  }
  return { ok: true, centavos: r.centavos };
}

export type DataDigitada =
  { readonly ok: true; readonly data?: string } | { readonly ok: false; readonly erro: string };

/** O campo "Data": vazio = sem data (vale hoje); "AAAA-MM-DD" de calendário = a data; o resto = erro. */
export function lerDataDoCampo(texto: string): DataDigitada {
  const t = texto.trim();
  if (t === "") {
    return { ok: true };
  }
  const dia = lerDia(t);
  return dia === null ? { ok: false, erro: "Escolha uma data válida." } : { ok: true, data: dia };
}

/** A forma marcada, ou `null` (a página volta com "Escolha como foi"). */
export function lerFormaDoCampo(texto: string): Forma | null {
  return ehForma(texto) ? texto : null;
}

/**
 * A categoria do campo `categoria`: `p:<chave>` (pronta) ou `c:<uuid>` (criada pelo dono). O tipo
 * (entrou/saiu) e a categoria do dono ativa são conferidos pelo serviço, que recusa com `categoria`.
 */
export function lerCategoriaDoCampo(valor: unknown): CategoriaEscolhida | null {
  if (typeof valor !== "string") {
    return null;
  }
  if (valor.startsWith("p:")) {
    const chave = valor.slice(2);
    return ehCategoriaPadrao(chave) ? { padrao: chave } : null;
  }
  if (valor.startsWith("c:")) {
    const id = lerUuid(valor.slice(2));
    return id === null ? null : { id };
  }
  return null;
}

/** O caminho de volta: o valor do campo `categoria` de uma categoria já escolhida. */
export function valorDoCampoDeCategoria(c: CategoriaEscolhida): string {
  return "padrao" in c ? `p:${c.padrao}` : `c:${c.id}`;
}

/** Um UUID novo para o campo oculto `pedido` (chave contra toque duplo em Entrou e Saiu). */
export function novoPedido(): string {
  return randomUUID();
}

// ---------------------------------------------------------------------------------------------
// E) Pedaços de formulário e a conferência da taxa
// ---------------------------------------------------------------------------------------------

/** As cinco formas, com o rótulo de tela, para botões de opção. */
export function opcoesDeForma(): { valor: Forma; texto: string }[] {
  return FORMAS.map((f) => ({ valor: f, texto: ROTULO_FORMA[f] }));
}

/**
 * As opções do campo "Do que é?": as prontas do tipo (na ordem de `CATEGORIAS_PADRAO`, sem "Taxa do
 * cartão"), depois as do dono ativas e do tipo e, em "Saiu", por último "Taxa do cartão".
 * `doDono` vem de `listarCategorias(quem)`.
 */
export function opcoesDeCategoria(
  tipo: Tipo,
  doDono: readonly CategoriaDoDono[],
  /** Ao editar: o id do tipo do dono que a conta já usa; se estiver parado, continua nas opções. */
  atualId?: string,
): { valor: string; texto: string }[] {
  const prontas = Object.entries(CATEGORIAS_PADRAO)
    .filter(([chave, c]) => c.tipo === tipo && chave !== "taxa_cartao")
    .map(([chave, c]) => ({ valor: `p:${chave}`, texto: c.rotulo }));
  const proprias = doDono
    .filter((c) => c.tipo === tipo && (c.ativa || c.id === atualId))
    .map((c) => ({ valor: `c:${c.id}`, texto: c.ativa ? c.nome : `${c.nome} (parado)` }));
  const taxa =
    tipo === "saiu"
      ? [{ valor: "p:taxa_cartao", texto: CATEGORIAS_PADRAO.taxa_cartao.rotulo }]
      : [];
  return [...prontas, ...proprias, ...taxa];
}

const AJUDA_DA_TAXA = "A taxa das vendas no cartão já sai sozinha. Use só para acertar diferença.";

/** Campo "Valor": texto com teclado numérico, até 20 letras. O valor volta como foi digitado. */
export function campoValor(o: { valor?: string; erro?: string; ajuda?: string } = {}): HtmlSeguro {
  return campoTexto({
    nome: "valor",
    rotulo: "Valor",
    numerico: true,
    modo: "decimal",
    maximo: 20,
    ajuda: o.ajuda ?? "Exemplo: 80,00",
    ...(o.valor === undefined ? {} : { valor: o.valor }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** Botões "Como": as cinco formas, nenhuma marcada de saída. */
export function campoForma(o: { selecionado?: string; erro?: string } = {}): HtmlSeguro {
  return botoesDeOpcao({
    nome: "forma",
    rotulo: "Como",
    opcoes: opcoesDeForma(),
    ...(o.selecionado === undefined ? {} : { selecionado: o.selecionado }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** Botões "Do que é?". Em "Saiu", "Taxa do cartão" vem por último, com a ajuda do ajuste 2. */
export function campoCategoria(o: {
  tipo: Tipo;
  doDono: readonly CategoriaDoDono[];
  selecionado?: string;
  erro?: string;
  /** Só ao editar uma conta: o tipo parado que ela já usa continua nas escolhas. */
  atualId?: string;
}): HtmlSeguro {
  return botoesDeOpcao({
    nome: "categoria",
    rotulo: "Do que é?",
    opcoes: opcoesDeCategoria(o.tipo, o.doDono, o.atualId),
    ...(o.tipo === "saiu" ? { ajuda: AJUDA_DA_TAXA } : {}),
    ...(o.selecionado === undefined ? {} : { selecionado: o.selecionado }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/**
 * Campo "Data" (opcional) com `min` e `max` (`limitesDaData(hoje)`; no Recebido, `min` = dia do
 * atendimento). `campoTexto` não tem `min`/`max`, então o `<input>` é montado aqui, com as mesmas
 * classes e acessibilidade.
 */
export function campoData(o: {
  min: string;
  max: string;
  valor?: string;
  erro?: string;
  ajuda?: string;
}): HtmlSeguro {
  const descricao = [o.erro ? "erro-data" : "", "ajuda-data"].filter(Boolean).join(" ");
  return html`<label class="ax-campo"><span>Data</span>
<input type="date" name="data" value="${o.valor ?? ""}" min="${o.min}" max="${o.max}"${o.erro ? html` aria-invalid="true"` : ""} aria-describedby="${descricao}">
<span class="pn-ajuda" id="ajuda-data">${o.ajuda ?? "Deixe em branco para hoje."}</span>
${o.erro ? html`<span class="pn-erro-campo" id="erro-data">${o.erro}</span>` : ""}
</label>`;
}

/** Campo "Anotação" (opcional, até 200 letras). */
export function campoAnotacao(o: { valor?: string; erro?: string } = {}): HtmlSeguro {
  return campoTexto({
    nome: "anotacao",
    rotulo: "Anotação",
    maximo: DESCRICAO_LANCAMENTO_MAX,
    obrigatorio: false,
    ...(o.valor === undefined ? {} : { valor: o.valor }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** `<input type="hidden">` com o valor escapado (pedido, dia, mes, volta, e os campos repetidos). */
export function campoOculto(nome: string, valor: string): HtmlSeguro {
  return html`<input type="hidden" name="${nome}" value="${valor}">`;
}

/** "Mais opções": um `<details>` fechado (aberto quando há erro dentro). Sem JavaScript. */
export function maisOpcoes(o: {
  aberto: boolean;
  conteudo: ValorHtml;
  /** Padrão: "Mais opções". */
  titulo?: string;
}): HtmlSeguro {
  return html`<details class="pn-fin-mais"${o.aberto ? html` open` : ""}><summary>${o.titulo ?? "Mais opções"}</summary><div class="pn-fin-mais-corpo">${o.conteudo}</div></details>`;
}

/** Cartão de débito ou de crédito: só nessas formas a taxa da maquininha entra na conta. */
export function ehFormaDeCartao(forma: Forma): boolean {
  return forma === "cartao_debito" || forma === "cartao_credito";
}

export type PassoDaTaxa =
  | { readonly passo: "gravar" }
  | { readonly passo: "corrigir" }
  | { readonly passo: "conferir"; readonly taxaCentavos: number };

/**
 * O que fazer com um POST de entrada (Entrou e Recebido), antes de gravar:
 * - `acao = "corrigir"`: volta ao formulário preenchido, sem gravar;
 * - `acao = "confirmar"`, forma que não é cartão, taxa em branco/zero/que arredonda a zero: grava;
 * - cartão com taxa a descontar e sem confirmação: mostra a conferência (`telaDaTaxa`).
 * `taxas` vem de `lerTaxas(quem)`; só consulte o banco se `ehFormaDeCartao(forma)`. A taxa gravada
 * é a vigente no Confirmar (se mudou entre as duas telas, o banco grava a nova).
 */
export function passoDaTaxa(
  acao: string,
  forma: Forma,
  valorCentavos: number,
  taxas: ConfigTaxas | null,
): PassoDaTaxa {
  if (acao === "corrigir") {
    return { passo: "corrigir" };
  }
  if (acao === "confirmar" || !ehFormaDeCartao(forma)) {
    return { passo: "gravar" };
  }
  const bp = taxaDaForma(taxas, forma);
  const taxaCentavos = bp === null || bp <= 0 ? 0 : pct(valorCentavos, bp);
  return taxaCentavos > 0 ? { passo: "conferir", taxaCentavos } : { passo: "gravar" };
}

export interface OpcoesTelaDaTaxa {
  /** O mesmo endereço do formulário (o POST da rota). */
  readonly acao: string;
  readonly csrf: string;
  readonly valorCentavos: number;
  readonly forma: Forma;
  readonly taxaCentavos: number;
  /**
   * Todos os campos do formulário como foram digitados (valor, forma, categoria, data, anotacao,
   * pedido, dia...), SEM `_csrf` e SEM `acao`. Voltam como campos ocultos, para o "Corrigir"
   * repovoar o formulário e o "Confirmar" gravar o mesmo pedido.
   */
  readonly campos: Readonly<Record<string, string>>;
}

/**
 * A página de conferência da taxa, num único `<form>` com os dois botões (`name="acao"`):
 * "Confirmar" (`confirmar`) e "Corrigir" (`corrigir`). Só HTML, sem JavaScript. O texto:
 * "Você recebeu R$ 80,00 no cartão de crédito. A maquininha fica com R$ 3,99. Para você, entra R$ 76,01."
 */
export function telaDaTaxa(o: OpcoesTelaDaTaxa): HtmlSeguro {
  const entra = o.valorCentavos - o.taxaCentavos;
  return html`<div class="ax-cartao pn-fin-conferir"><form method="post" action="${o.acao}">${campoCsrf(o.csrf)}${Object.entries(o.campos).map(([nome, valor]) => campoOculto(nome, valor))}
<p class="ax-intro">Você recebeu ${dinheiro(o.valorCentavos)} no ${ROTULO_FORMA[o.forma].toLowerCase()}. A maquininha fica com ${dinheiro(o.taxaCentavos)}. Para você, entra ${dinheiro(entra)}.</p>
<div class="pn-acoes"><button type="submit" class="ax-botao" name="acao" value="confirmar">Confirmar</button> <button type="submit" class="ax-botao linha" name="acao" value="corrigir">Corrigir</button></div>
</form></div>`;
}

// ---------------------------------------------------------------------------------------------
// F) Lista do mês e desfazer
// ---------------------------------------------------------------------------------------------

export interface ItemDoMes {
  /** O movimento (entrada ou saída) que aparece na lista. */
  readonly movimento: LancamentoLido;
  /** A taxa da maquininha ligada a esta entrada ("A maquininha ficou com R$ 3,99"), sem botão. */
  readonly taxa: { readonly lancamento: LancamentoLido; readonly desfeita: boolean } | null;
  readonly desfeito: boolean;
  /** "AAAA-MM-DD": o dia (no fuso da empresa) em que se desfez. `null` se não foi desfeito. */
  readonly desfeitoEm: string | null;
  /** O motivo escrito ao desfazer (decifrado), se houve. */
  readonly motivo: string | null;
  /** Mostra o link "Desfazer": só movimento normal e que não é taxa. */
  readonly podeDesfazer: boolean;
}

/**
 * Agrupa o que `lancamentosDoMes` devolve (data desc, id desc) para a tela, sem outra consulta:
 * - a linha de estorno (`estado === "desfazer"`) não vira item; dela saem o dia do desfazer e o motivo;
 * - a taxa da maquininha fica sob a entrada de que é `taxaDe` (se a entrada não está na lista, a
 *   taxa aparece sozinha, sem botão);
 * - a ordem é a do serviço, entre os itens que sobram.
 * `fuso` é o da empresa (`hojeDoFinanceiro`): o dia do desfazer é o local, não o de UTC.
 */
export function agruparDoMes(linhas: readonly LancamentoLido[], fuso: string): ItemDoMes[] {
  const porId = new Map(linhas.map((l) => [l.id, l]));
  const estornoDe = new Map<string, LancamentoLido>();
  const taxaDe = new Map<string, LancamentoLido>();
  for (const l of linhas) {
    if (l.estado === "desfazer" && l.estornoDe !== null) {
      estornoDe.set(l.estornoDe, l);
    } else if (l.origem === "taxa_cartao" && l.taxaDe !== null && l.estado !== "desfazer") {
      taxaDe.set(l.taxaDe, l);
    }
  }
  const itens: ItemDoMes[] = [];
  for (const l of linhas) {
    if (l.estado === "desfazer") {
      continue;
    }
    if (l.origem === "taxa_cartao" && l.taxaDe !== null && porId.has(l.taxaDe)) {
      continue;
    }
    const estorno = estornoDe.get(l.id);
    const taxa = taxaDe.get(l.id);
    const desfeito = l.estado === "desfeito";
    itens.push({
      movimento: l,
      taxa: taxa === undefined ? null : { lancamento: taxa, desfeita: taxa.estado === "desfeito" },
      desfeito,
      desfeitoEm: estorno === undefined ? null : diaLocalDe(estorno.criadoEm, fuso),
      motivo: estorno?.descricao ?? null,
      podeDesfazer: !desfeito && l.origem !== "taxa_cartao",
    });
  }
  return itens;
}

function diaLocalDe(instante: Date, fuso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instante);
}

/** Os motivos prontos do "Desfazer" (chave na URL/formulário, rótulo na tela e no que se grava). */
export const MOTIVOS_DO_DESFAZER = {
  lancei_errado: "Lancei errado",
  valor_errado: "Valor errado",
  cliente_nao_pagou: "Cliente não pagou",
} as const;

/** Os botões de motivo do desfazer: "Cliente não pagou" só para entrada. */
export function opcoesDeMotivoDoDesfazer(tipo: Tipo): { valor: string; texto: string }[] {
  return Object.entries(MOTIVOS_DO_DESFAZER)
    .filter(([chave]) => chave !== "cliente_nao_pagou" || tipo === "entrou")
    .map(([valor, texto]) => ({ valor, texto }));
}

/**
 * O rótulo que se grava como motivo do desfazer (o serviço o cifra), ou `null` para chave
 * desconhecida (a rota desfaz sem motivo) ou "Cliente não pagou" numa saída.
 */
export function rotuloDoMotivoDoDesfazer(chave: unknown, tipo: Tipo): string | null {
  if (typeof chave !== "string" || !Object.hasOwn(MOTIVOS_DO_DESFAZER, chave)) {
    return null;
  }
  const rotulo = MOTIVOS_DO_DESFAZER[chave as keyof typeof MOTIVOS_DO_DESFAZER];
  return chave === "cliente_nao_pagou" && tipo !== "entrou" ? null : rotulo;
}

// ---------------------------------------------------------------------------------------------
// G) Ajustes (fatia 2.5b-2): campos e leitura
// ---------------------------------------------------------------------------------------------

/** O valor do campo `categoria` de uma categoria lida (`p:<chave>` pronta ou `c:<uuid>` do dono). */
export function valorDaCategoriaLida(c: CategoriaLida): string {
  return ehCategoriaPadrao(c.chave) ? `p:${c.chave}` : `c:${c.chave}`;
}

/** "Dia do vencimento": 1 a 31, com a regra do mês curto na ajuda. */
export function campoDiaDoVencimento(o: { valor?: string; erro?: string } = {}): HtmlSeguro {
  const dias = Array.from({ length: 31 }, (_, i) => ({
    valor: String(i + 1),
    texto: String(i + 1),
  }));
  return campoSelecao({
    nome: "dia",
    rotulo: "Dia do vencimento",
    opcoes: [{ valor: "", texto: "Escolha o dia" }, ...dias],
    ajuda: "Em mês mais curto, vale o último dia.",
    ...(o.valor === undefined ? {} : { selecionado: o.valor }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** Campo de valor que pode ficar em branco (valor aproximado da conta fixa). */
export function campoValorOpcional(
  o: { valor?: string; erro?: string; rotulo?: string; ajuda?: string } = {},
): HtmlSeguro {
  return campoTexto({
    nome: "valor",
    rotulo: o.rotulo ?? "Valor aproximado (se quiser)",
    numerico: true,
    modo: "decimal",
    maximo: 20,
    obrigatorio: false,
    ajuda: o.ajuda ?? "Exemplo: 1.500,00. Você confirma o valor de verdade na hora de pagar.",
    ...(o.valor === undefined ? {} : { valor: o.valor }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** "Quando começa": só no cadastro da conta fixa (depois ela nunca muda). */
export function campoComeca(o: { selecionado?: string; erro?: string } = {}): HtmlSeguro {
  return botoesDeOpcao({
    nome: "comeca",
    rotulo: "Quando começa a valer?",
    opcoes: [
      { valor: "este_mes", texto: "Este mês" },
      { valor: "mes_que_vem", texto: "Mês que vem" },
    ],
    ajuda: "A conta só aparece em Para pagar a partir do mês escolhido.",
    selecionado: o.selecionado ?? "este_mes",
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

/** Data de vencimento da conta para pagar (sem limite de datas: pode ser no futuro ou já vencida). */
export function campoVencimento(o: { valor?: string; erro?: string } = {}): HtmlSeguro {
  const descricao = o.erro ? "erro-vencimento" : "";
  return html`<label class="ax-campo"><span>Vence em</span>
<input type="date" name="vencimento" value="${o.valor ?? ""}" required${o.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}>
${o.erro ? html`<span class="pn-erro-campo" id="erro-vencimento">${o.erro}</span>` : ""}
</label>`;
}

/** Campo de porcentagem da taxa (texto com teclado numérico; em branco = nada é descontado). */
export function campoPorcentagem(o: {
  nome: string;
  rotulo: string;
  valor?: string;
  erro?: string;
}): HtmlSeguro {
  return campoTexto({
    nome: o.nome,
    rotulo: o.rotulo,
    numerico: true,
    modo: "decimal",
    maximo: 8,
    obrigatorio: false,
    ajuda: "Exemplo: 1,99. Em branco, nada é descontado.",
    ...(o.valor === undefined ? {} : { valor: o.valor }),
    ...(o.erro === undefined ? {} : { erro: o.erro }),
  });
}

export type PorcentagemDigitada =
  { readonly ok: true; readonly bp: number | null } | { readonly ok: false; readonly erro: string };

/** "1,99" vira 199; em branco vira `null` (nada descontado); o resto vira a frase de erro. */
export function lerPorcentagemDoCampo(texto: string): PorcentagemDigitada {
  if (texto.trim() === "") {
    return { ok: true, bp: null };
  }
  const r = lerPorcentagem(texto);
  if (r.ok) {
    return { ok: true, bp: r.bp };
  }
  const erros = {
    vazio: "Digite a taxa, por exemplo 1,99.",
    formato: "Escreva a taxa com vírgula, por exemplo 1,99.",
    negativo: "A taxa não pode ser negativa.",
    grande: "A taxa é alta demais. O máximo é 20 %.",
  } as const;
  return { ok: false, erro: erros[r.motivo] };
}
