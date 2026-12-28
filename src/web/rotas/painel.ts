import type { FastifyInstance, FastifyRequest } from "fastify";
import { contarServicosCobrandoOnline, lerEmpresa } from "../../db/configuracao.ts";
import { contarEsperandoRecebido } from "../../db/financeiro-dia.ts";
import { comEmpresa } from "../../db/index.ts";
import { contarMarcacoesDoLinkHoje } from "../../db/link-resumo.ts";
import { contarEsperando } from "../../db/orcamentos-painel.ts";
import { contarPerguntas } from "../../db/respostas.ts";
import { lerSituacao } from "../../db/secretaria-ligar.ts";
import { contarAvisos } from "../../db/secretaria-painel.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  minimoCompleto,
  TEXTO_AVISO_DESLIGADA,
  TEXTO_AVISO_DESLIGADA_EXPLICA,
  TEXTO_AVISO_PARADA,
  textoDasFaltas,
} from "../../dominio/ligar-secretaria.ts";
import { botao, formulario } from "../formularios.ts";
import { solicitanteDaRequisicao } from "../guarda-financeiro.ts";
import {
  exigirSessao,
  negocioDaRequisicao,
  sessaoDaRequisicao,
  temaDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";
import { textoDaRenovacaoRecusada } from "../renovacao.ts";
import { textoDaCota, textoDeConversasQuePrecisam, textoDePerguntas } from "../secretaria-comum.ts";
import { empresaEfetiva, type SessaoAtual } from "../sessao.ts";
import { textoDaContagem } from "./link-painel.ts";

/** Nome da empresa, lido dentro do contexto dela (RLS). `null` se a linha não aparece. */
async function nomeDaEmpresa(empresaId: EmpresaId): Promise<string | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ nome: string }>(
      "SELECT nome FROM public.empresas WHERE id = $1",
      [empresaId],
    );
    return rows[0]?.nome ?? null;
  });
}

/** Atalhos para as telas de configuração (dono, ou administrador atuando na empresa). */
function linksDeConfiguracao(): HtmlSeguro {
  return html`<p class="pn-links"><a href="/painel/agenda">Agenda</a><a href="/painel/empresa">Dados da empresa</a><a href="/painel/servicos">Serviços</a><a href="/painel/horarios">Horários de funcionamento</a><a href="/painel/secretaria">Secretária</a><a href="/painel/orcamentos">Orçamentos</a></p>`;
}

/** "1 orçamento esperando você" / "3 orçamentos esperando você". */
function textoDeOrcamentosEsperando(n: number): string {
  return n === 1 ? "1 orçamento esperando você" : `${n} orçamentos esperando você`;
}

/**
 * "N orçamentos esperando você", só quando N é maior que 0 (com 0 o início fica como sempre foi).
 * É informação de apoio: se falhar, o início continua (o log leva só o tipo do erro).
 */
async function avisoDosOrcamentos(
  req: FastifyRequest,
  empresaId: EmpresaId,
): Promise<HtmlSeguro | ""> {
  try {
    const n = await contarEsperando(empresaId);
    if (n === 0) {
      return "";
    }
    return html`<p class="ax-nota"><strong>${textoDeOrcamentosEsperando(n)}</strong> <a href="/painel/orcamentos">Ver orçamentos</a></p>`;
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "aviso dos orçamentos indisponível",
    );
    return "";
  }
}

/**
 * "Hoje: X agendamentos feitos pelo link", com atalho para a agenda. Aparece se a opção "permitir
 * marcar" está ligada ou se já houve marcação hoje. É informação de apoio: se falhar, o início do
 * painel continua (o log leva só o tipo do erro).
 */
async function avisoDoLink(
  req: FastifyRequest,
  sessao: SessaoAtual,
  empresaId: EmpresaId,
): Promise<HtmlSeguro | ""> {
  try {
    const [permite, hoje] = await Promise.all([
      req.server.painel.plataforma.permiteMarcarLink(sessao.tokenHash),
      contarMarcacoesDoLinkHoje(empresaId),
    ]);
    if (permite !== true && hoje === 0) {
      return "";
    }
    return html`<p class="ax-nota"><strong>${textoDaContagem(hoje)}</strong> <a href="/painel/agenda">Ver a agenda</a></p>`;
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn({ tipo: typeof nome === "string" ? nome : "Error" }, "aviso do link indisponível");
    return "";
  }
}

/**
 * Avisos da secretária no início: "N conversas precisam de você" (some com 0) e o aviso de cota do
 * mês, se houver, com atalho para a lista. É informação de apoio: se falhar, o início continua (o
 * log leva só o tipo do erro).
 */
async function avisoDaSecretaria(
  req: FastifyRequest,
  empresaId: EmpresaId,
): Promise<HtmlSeguro | ""> {
  try {
    const [{ precisaDoDono, cota }, perguntas] = await Promise.all([
      contarAvisos(empresaId),
      contarPerguntas(empresaId),
    ]);
    if (precisaDoDono === 0 && cota === null && perguntas === 0) {
      return "";
    }
    // As perguntas de clientes têm frase e link próprios: não entram em "N conversas precisam de você".
    return html`${precisaDoDono > 0 ? html`<p class="ax-nota"><strong>${textoDeConversasQuePrecisam(precisaDoDono)}</strong> <a href="/painel/secretaria/avisos">Ver avisos</a></p>` : ""}${cota === null ? "" : html`<p class="ax-nota">${textoDaCota(cota)} <a href="/painel/secretaria/avisos">Ver avisos</a></p>`}${perguntas > 0 ? html`<p class="ax-nota"><strong>${textoDePerguntas(perguntas)}</strong> <a href="/painel/secretaria/respostas">Responder</a></p>` : ""}`;
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "aviso da secretária indisponível",
    );
    return "";
  }
}

/**
 * Aviso da ligação no início: desligada, ou ligada sem o mínimo (R20). Ligada e completa: nada. É
 * informação de apoio: se falhar, o início continua (o log leva só o tipo do erro).
 */
async function avisoDaLigacao(req: FastifyRequest, empresaId: EmpresaId): Promise<HtmlSeguro | ""> {
  try {
    const situacao = await lerSituacao(empresaId);
    if (situacao.atende) {
      return "";
    }
    const texto = situacao.ligada
      ? html`<strong>${TEXTO_AVISO_PARADA}</strong> ${textoDasFaltas(situacao.minimo)}.`
      : html`<strong>${TEXTO_AVISO_DESLIGADA}</strong> ${TEXTO_AVISO_DESLIGADA_EXPLICA}`;
    // Sem o mínimo completo, o link leva à página que ensina a montar a secretária (Começar). O espaço
    // antes dele separa os dois links (sem ele, o HTML sai colado: "Ver a secretáriaComeçar").
    const comecar = minimoCompleto(situacao.minimo)
      ? ""
      : html` <a href="/painel/secretaria/comecar">Começar</a>`;
    return html`<p class="ax-nota">${texto} <a href="/painel/secretaria">Ver a secretária</a>${comecar}</p>`;
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "aviso da ligação da secretária indisponível",
    );
    return "";
  }
}

/** "1 atendimento de hoje já aconteceu e espera Recebido." / "N atendimentos de hoje já aconteceram e esperam Recebido." */
function textoDeAtendimentosEsperandoRecebido(n: number): string {
  return n === 1
    ? "1 atendimento de hoje já aconteceu e espera Recebido."
    : `${n} atendimentos de hoje já aconteceram e esperam Recebido.`;
}

/**
 * Aviso do financeiro (fatia 2.5b-2): quantos atendimentos de hoje já começaram e ainda esperam
 * "Recebido", com atalho para o financeiro. Some com 0. Só dono e administrador atuando (quem
 * chama já deixou o funcionário de fora). É informação de apoio: se falhar, o início continua (o
 * log leva só o tipo do erro, nunca dado nenhum).
 */
async function avisoDoFinanceiro(req: FastifyRequest): Promise<HtmlSeguro | ""> {
  try {
    const n = await contarEsperandoRecebido(solicitanteDaRequisicao(req));
    if (n === 0) {
      return "";
    }
    return html`<p class="ax-nota"><strong>${textoDeAtendimentosEsperandoRecebido(n)}</strong> <a href="/painel/financeiro">Abrir o financeiro</a></p>`;
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "aviso do financeiro indisponível",
    );
    return "";
  }
}

/** Fuso de quem não tem linha de empresa lida (o mesmo padrão da tela Pagamento). */
const FUSO_PADRAO = "America/Sao_Paulo";

/** "1 serviço que cobra ao reservar..." / "N serviços que cobram ao reservar..." (sem marcar). */
function textoDosServicosSemMarcar(n: number): string {
  return n === 1
    ? "1 serviço que cobra ao reservar não está sendo marcado pelo link nem pela secretária."
    : `${n} serviços que cobram ao reservar não estão sendo marcados pelo link nem pela secretária.`;
}

/**
 * Aviso da cobrança ao reservar (B2a, PR D). Conta do Mercado Pago que não está ligada, com serviço
 * que cobra, ou renovação recusada com a conta ligada. Só dono e administrador atuando (quem chama
 * já deixou o funcionário de fora). Informação de apoio: se falhar, o início continua (o log leva só
 * o tipo do erro, nunca a mensagem).
 */
async function avisoDoPagamento(
  req: FastifyRequest,
  sessao: SessaoAtual,
  empresaId: EmpresaId,
): Promise<HtmlSeguro | ""> {
  try {
    const pagamento = req.server.painel.pagamento;
    const situacao = pagamento === null ? null : await pagamento.situacao(empresaId);
    const dono = sessao.papel === "dono";
    // O dono ganha o atalho quando o pagamento existe neste ambiente; sem ele, não há página.
    const linkDono =
      dono && pagamento !== null ? html` <a href="/painel/pagamento">Abrir Pagamento</a>` : "";
    if (situacao?.estado !== "ligada") {
      const n = await contarServicosCobrandoOnline(empresaId);
      if (n === 0) {
        return "";
      }
      // Sem a tela Pagamento neste ambiente, o dono não tem onde ligar a conta: o administrador só lê a frase dos serviços.
      const complemento = dono
        ? linkDono
        : pagamento === null
          ? ""
          : html` O dono precisa ligar a conta.`;
      return html`<p class="ax-nota"><strong>A conta do Mercado Pago está parada.</strong> ${textoDosServicosSemMarcar(n)}${complemento}</p>`;
    }
    if (situacao.problema === "renovacao_recusada") {
      const empresa = await lerEmpresa(empresaId);
      const texto = textoDaRenovacaoRecusada({
        expiraEm: situacao.expiraEm,
        fuso: empresa?.fusoHorario ?? FUSO_PADRAO,
        agora: new Date(),
        quem: dono ? "dono" : "administrador",
      });
      return html`<p class="ax-nota">${texto}${linkDono}</p>`;
    }
    return "";
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "aviso do pagamento indisponível",
    );
    return "";
  }
}

/**
 * Início do painel. A empresa vem SEMPRE da sessão (`empresaEfetiva`): nenhum parâmetro da URL ou
 * do formulário escolhe a empresa. Dono: início simples com o nome da empresa. Funcionário: agenda
 * (em breve). Administrador: só aqui se estiver atuando numa empresa; senão vai para /admin.
 */
export function registrarPainel(app: FastifyInstance): void {
  const { config } = app.painel;

  app.get("/painel", { preHandler: exigirSessao }, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    const empresaId = empresaEfetiva(sessao);

    if (sessao.papel === "admin_axiordos" && empresaId === null) {
      return reply.redirect("/admin", 303);
    }

    const nomeEmpresa = empresaId === null ? null : await nomeDaEmpresa(empresaId);
    const empresa = nomeEmpresa ?? "sua empresa";
    const avisoLink =
      sessao.papel === "funcionario" || empresaId === null
        ? ""
        : await avisoDoLink(req, sessao, empresaId);
    // Primeiro dos avisos: a cobrança parada é o que mais pede ação do dono.
    const avisoPagamento =
      sessao.papel === "funcionario" || empresaId === null
        ? ""
        : await avisoDoPagamento(req, sessao, empresaId);
    const avisoFinanceiro =
      sessao.papel === "funcionario" || empresaId === null ? "" : await avisoDoFinanceiro(req);
    const avisoSecretaria =
      sessao.papel === "funcionario" || empresaId === null
        ? ""
        : await avisoDaSecretaria(req, empresaId);
    const avisoLigacao =
      sessao.papel === "funcionario" || empresaId === null
        ? ""
        : await avisoDaLigacao(req, empresaId);

    const avisoOrcamentos =
      sessao.papel === "funcionario" || empresaId === null
        ? ""
        : await avisoDosOrcamentos(req, empresaId);

    let titulo: string;
    let conteudo: HtmlSeguro;
    if (sessao.papel === "funcionario") {
      titulo = "Sua agenda (em breve)";
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Olá, ${sessao.nome}.</p><p class="ax-nota">Aqui você vai ver os seus horários. Esta parte ainda está sendo preparada.</p></div>`;
    } else if (sessao.papel === "admin_axiordos") {
      titulo = empresa;
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Você está vendo o painel de ${empresa} como administrador da Axiordos.</p>
${formulario({ acao: "/admin/parar-atuar", csrf, filhos: botao("Parar de atuar nesta empresa", "linha") })}
${avisoPagamento}
${avisoFinanceiro}
${avisoLigacao}
${avisoSecretaria}
${avisoOrcamentos}
${avisoLink}
${linksDeConfiguracao()}
<p class="pn-links"><a href="/admin">Voltar para a administração</a></p></div>`;
    } else {
      titulo = empresa;
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Olá, ${sessao.nome}. Este é o painel de ${empresa}.</p><p class="ax-nota">Aqui você configura o seu negócio.</p>
${avisoPagamento}
${avisoFinanceiro}
${avisoLigacao}
${avisoSecretaria}
${avisoOrcamentos}
${avisoLink}
${linksDeConfiguracao()}</div>`;
    }

    return reply.type("text/html; charset=utf-8").send(
      renderizarPagina({
        tema: temaDaRequisicao(req),
        negocio: negocioDaRequisicao(req),
        titulo,
        sobretitulo: sessao.papel === "admin_axiordos" ? "Empresa em atuação" : "Painel",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
        sair: { csrf },
        conteudo,
      }),
    );
  });
}
