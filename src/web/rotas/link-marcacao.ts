import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { temaDaEmpresa } from "../../db/aparencia.ts";
import {
  cancelarPeloLink,
  type GestaoDoAgendamento,
  gestaoPorToken,
  marcarPeloLink,
  remarcarPeloLink,
} from "../../db/link-marcacao.ts";
import {
  diasDoLink,
  gradeDoDia,
  nomeDaEmpresa,
  type ProfissionalPublico,
  profissionaisDoServico,
  type ServicoPagoDoLink,
  type ServicoPublico,
  servicosDoLink,
  servicosPagosDoLink,
} from "../../db/link-publico.ts";
import {
  CLIENTE_NOME_MAX,
  LIMITE_FUTUROS_LINK_POR_TELEFONE,
  lerTextoObrigatorio,
} from "../../dominio/agenda.ts";
import type { Tema } from "../../dominio/aparencia.ts";
import { type CondicaoMostrada, textoDaCondicao } from "../../dominio/condicao-mostrada.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { type MotivoDevolucao, RESERVA_MIN } from "../../dominio/pagamento.ts";
import type { SituacaoDaDevolucao } from "../../dominio/selo-pagamento.ts";
import { normalizarTelefone } from "../../dominio/telefone.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { gerarCodigoLink, pareceCodigoLink } from "../../seguranca/token.ts";
import { avisoErro } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPaginaPublica } from "../layout.ts";
import type { LimiteIp } from "../limite-ip.ts";
import {
  bloco,
  consultaDoPasso,
  diaPorExtenso,
  duracaoPorExtenso,
  type Escolha,
  formatarDia,
  gradeDeHorarios,
  listaProfissionais,
  nomeDoDia,
  SEMANAS_LINK,
  semanaDeDias,
  textoDaQuery,
} from "../link-pagina.ts";
import { textoDaDevolucao } from "../textos-devolucao.ts";

/**
 * Marcar, ver, cancelar e remarcar PELO LINK PÚBLICO (fatia 1.3d, PR B). Sem login e sem cookie.
 *
 *   GET  /agendar/:codigo/marcar                       revisão e formulário (nome e WhatsApp)
 *   POST /agendar/:codigo/marcar                       marca; 303 para a gestão (`?confirmado=1`)
 *   GET  /agendar/:codigo/horario/:token               página de gestão do cliente
 *   GET  /agendar/:codigo/horario/:token/cancelar      confirmação de cancelamento
 *   POST /agendar/:codigo/horario/:token/cancelar      cancela; 303 para a gestão
 *   GET  /agendar/:codigo/horario/:token/remarcar      grade para escolher o novo horário
 *   GET  /agendar/:codigo/horario/:token/remarcar/confirmar   revisão "de X para Y"
 *   POST /agendar/:codigo/horario/:token/remarcar/confirmar   remarca; 303 para o link NOVO
 *
 * Regras (plano técnico da 1.3d, R12):
 * - Ordem de toda requisição: limite de visitas; nos POST de marcar e de remarcar, o limite de
 *   marcações; formato do código; `plataforma.marcacaoDoLink` (nulo = o 404 padrão, byte a byte,
 *   inclusive com "permitir marcar" desligado); só então o resto.
 * - A empresa vem só do código. Serviço, profissional e dia só valem se estão nas listas da empresa.
 * - Toda recusa de marcar tem o MESMO corpo, status e cabeçalhos (ocupado, compromisso pessoal,
 *   fora do horário, limite do telefone, isca, id que não vale). Só o link de volta depende do
 *   serviço, do profissional e do dia pedidos, já validados contra as listas públicas. Exceção: quando
 *   o valor ou a forma de pagamento mostrados mudaram, a página volta com a condição nova (409 com o
 *   aviso). Essa resposta não depende do telefone (a conferência vem antes dele) e só leva o que a
 *   página de confirmar já mostraria.
 * - Nome e WhatsApp só no corpo do POST: nunca na URL, no `Location`, num cabeçalho nem no log. O
 *   formulário não tem `_csrf` (não há credencial ambiente); a checagem de ORIGEM continua valendo
 *   (`semTokenCsrf`). Todo sucesso é 303 (POST, redirect, GET).
 * - O erro inesperado vira uma página genérica e o log leva só o tipo e o código do erro.
 * - Este arquivo não importa a agenda interna, a configuração, a plataforma, a guarda do painel
 *   nem a cifra: a cifra e o banco ficam em `db/link-marcacao.ts`.
 */

const NEUTRA_MARCAR = `Não foi possível confirmar este horário. Ele pode ter acabado de ser ocupado, ou este WhatsApp já tem ${LIMITE_FUTUROS_LINK_POR_TELEFONE} agendamentos marcados pelo link. Escolha outro horário ou fale com o estabelecimento.`;
const NEUTRA_REMARCAR =
  "Não foi possível confirmar este horário. Ele pode ter acabado de ser ocupado. Escolha outro horário ou fale com o estabelecimento.";
const NEUTRA_REVISAO = "Esse horário não está disponível. Escolha outro.";
const FALE_COM_O_ESTABELECIMENTO = "Fale com o estabelecimento.";

/** Instante ISO em UTC, como a grade o escreve (`2027-01-05T12:00:00.000Z`). */
const INSTANTE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

interface Parametros {
  codigo: string;
  token?: string;
}

/** Tudo o que as rotas sabem do link depois de o código valer. */
interface Link {
  readonly codigo: string;
  readonly empresaId: EmpresaId;
  readonly mostrarPrecos: boolean;
  /** Texto opaco do banco: vai SEM conversão para as operações de gestão. */
  readonly gestaoValidaDesde: string;
}

/** Campo do corpo do formulário como texto; ausente, repetido ou de outro tipo vira "". */
function campo(corpo: unknown, nome: string): string {
  const v = (corpo as Record<string, unknown> | null | undefined)?.[nome];
  return typeof v === "string" ? v : "";
}

function lerInicio(texto: string): Date | null {
  if (!INSTANTE_ISO.test(texto)) {
    return null;
  }
  const d = new Date(texto);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2027-01-05 18:00" vira "05/01/2027 às 18:00". */
function limiteLegivel(limite: string): string {
  const [dia = "", hora = ""] = limite.split(" ");
  return `${formatarDia(dia)} às ${hora}`;
}

function pagina(reply: FastifyReply, status: number, conteudo: string): FastifyReply {
  return reply
    .code(status)
    .header("cache-control", "no-store")
    .type("text/html; charset=utf-8")
    .send(conteudo);
}

/** O 404 do resto do sistema (o mesmo manipulador, mesmos cabeçalhos). */
function naoEncontrada(reply: FastifyReply): FastifyReply {
  reply.callNotFound();
  return reply;
}

function muitosPedidos(reply: FastifyReply, esperarSegundos: number): FastifyReply {
  return reply
    .code(429)
    .header("retry-after", String(esperarSegundos))
    .header("cache-control", "no-store")
    .type("text/html; charset=utf-8")
    .send(paginaErro(429, "Muitos pedidos", "Aguarde alguns minutos e tente de novo."));
}

function paginaDoNegocio(nome: string, tema: Tema, sobre: string, conteudo: HtmlSeguro): string {
  return renderizarPaginaPublica({ negocio: nome, sobre, conteudo, tema });
}

/** Endereço da grade pública (com o que já foi escolhido e validado). */
function urlDaGrade(codigo: string, e: Escolha): string {
  const consulta = consultaDoPasso(e);
  return consulta === "" ? `/agendar/${codigo}` : `/agendar/${codigo}?${consulta}`;
}

const urlDaGestao = (codigo: string, token: string): string =>
  `/agendar/${codigo}/horario/${token}`;

/** O que da escolha do cliente vale de verdade, contra as listas públicas da empresa. */
interface Escolhido {
  readonly servico: ServicoPublico | null;
  readonly profissionais: readonly ProfissionalPublico[];
  readonly profissional: ProfissionalPublico | null;
  readonly dias: readonly string[];
  /** Dia dentro dos 60 dias do link, e só se há serviço e profissional válidos. */
  readonly dia: string | null;
}

async function lerEscolha(
  link: Link,
  pedido: { servico: string; profissional: string; dia: string },
): Promise<Escolhido> {
  const [servicos, dias] = await Promise.all([
    servicosDoLink(link.empresaId, link.mostrarPrecos),
    diasDoLink(link.empresaId),
  ]);
  const servicoId = lerUuid(pedido.servico);
  const servico = servicos.find((s) => s.id === servicoId) ?? null;
  const profissionais =
    servico === null ? [] : await profissionaisDoServico(link.empresaId, servico.id);
  const profissionalId = lerUuid(pedido.profissional);
  const profissional = profissionais.find((p) => p.id === profissionalId) ?? null;
  const dia = profissional !== null && dias.includes(pedido.dia) ? pedido.dia : null;
  return { servico, profissionais, profissional, dias, dia };
}

/** A escolha como `Escolha` da grade pública (só o que valeu). */
function comoEscolha(e: Escolhido): Escolha {
  return {
    ...(e.servico === null ? {} : { servico: e.servico.id }),
    ...(e.profissional === null ? {} : { profissional: e.profissional.id }),
    ...(e.dia === null ? {} : { dia: e.dia }),
  };
}

/** O horário pedido, achado na grade do dia como LIVRE. O rótulo ("HH:MM") vem do banco. */
async function acharHorarioLivre(
  link: Link,
  e: Escolhido,
  servicoId: string,
  inicio: Date | null,
): Promise<{ rotulo: string; inicio: Date } | null> {
  if (e.profissional === null || e.dia === null || inicio === null) {
    return null;
  }
  const grade = await gradeDoDia(link.empresaId, {
    servicoId,
    profissionalId: e.profissional.id,
    dia: e.dia,
  });
  const achado = grade.find((h) => h.livre && h.inicio.getTime() === inicio.getTime());
  return achado === undefined ? null : { rotulo: achado.rotulo, inicio: achado.inicio };
}

/**
 * A condição que a página de confirmar mostra para o serviço: o valor do pagamento se o serviço cobra
 * ao reservar (mesmo com o preço escondido, DF3), senão o preço público (nulo se a empresa o esconde).
 * É a única fonte do valor da página: resumo, frase, aviso e campo oculto saem daqui.
 */
function condicaoDaPagina(
  servico: ServicoPublico,
  pago: ServicoPagoDoLink | null,
): CondicaoMostrada {
  return {
    valorCentavos: pago?.valorCentavos ?? servico.precoCentavos,
    cobraAoReservar: pago !== null,
  };
}

/**
 * Aviso da revisão quando a condição mudou. Descreve só como está agora: não compara com o que foi
 * enviado e não diz que mudou.
 */
function textoDoAviso(c: CondicaoMostrada): string {
  if (c.valorCentavos === null) {
    return "Confira os dados antes de confirmar. Nada foi reservado nem cobrado. Se estiver de acordo, confirme de novo.";
  }
  const cobra = c.cobraAoReservar ? ", pago ao reservar" : "";
  return `Confira o preço antes de confirmar: agora é ${formatarReais(c.valorCentavos)}${cobra}. Nada foi reservado nem cobrado. Se estiver de acordo, confirme de novo.`;
}

/** Resumo do serviço escolhido, com o valor que a página mostra (ou nenhum). */
function resumoDoServico(s: ServicoPublico, centavos: number | null): HtmlSeguro {
  const preco = centavos === null ? "" : ` · ${formatarReais(centavos)}`;
  return html`${s.nome} <span class="pn-hora">${duracaoPorExtenso(s.duracaoMin)}${preco}</span>`;
}

/** Resumo do agendamento do cliente (a partir da gestão). */
function resumoDaGestao(g: GestaoDoAgendamento): HtmlSeguro {
  const preco = g.precoCentavos === null ? "" : ` · ${formatarReais(g.precoCentavos)}`;
  return html`<dl class="pn-dados">
<dt>Serviço</dt><dd>${g.servicoNome} <span class="pn-hora">${duracaoPorExtenso(g.duracaoMin)}${preco}</span></dd>
<dt>Profissional</dt><dd>${g.profissionalNome}</dd>
<dt>Dia</dt><dd>${diaPorExtenso(g.dia)}</dd>
<dt>Hora</dt><dd class="pn-hora">${g.rotulo}</dd>
</dl>`;
}

interface EntradaDeTexto {
  readonly nome: string;
  readonly rotulo: string;
  readonly tipo: "text" | "tel";
  readonly valor: string;
  readonly erro: string | null;
  readonly autocomplete: string;
  readonly maximo: number;
}

function entrada(o: EntradaDeTexto): HtmlSeguro {
  const idErro = `erro-${o.nome}`;
  return html`<label class="ax-campo"><span>${o.rotulo}</span>
<input type="${o.tipo}" name="${o.nome}" value="${o.valor}" maxlength="${o.maximo}" autocomplete="${o.autocomplete}"${o.tipo === "tel" ? html` inputmode="tel"` : ""} required${o.erro === null ? "" : html` aria-invalid="true" aria-describedby="${idErro}"`}>
${o.erro === null ? "" : html`<span class="pn-erro-campo" id="${idErro}">${o.erro}</span>`}
</label>`;
}

export function registrarLinkMarcacao(
  app: FastifyInstance,
  limites: { readonly visitas: LimiteIp; readonly marcacoes: LimiteIp },
): void {
  /**
   * Passos 1 a 4 da ordem de toda requisição, mais o `catch` padrão da vitrine (500 genérico, log
   * só com tipo e código). `marcacao`: o POST também gasta o limite de marcações (por IP e link).
   */
  function rota(
    opcoes: { readonly marcacao: boolean },
    fn: (req: FastifyRequest, reply: FastifyReply, link: Link) => Promise<FastifyReply>,
  ): (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply> {
    return async (req, reply) => {
      const { codigo } = req.params as Parametros;
      const visitas = limites.visitas.consumir(req.ip);
      if (!visitas.permitido) {
        return muitosPedidos(reply, visitas.esperarSegundos);
      }
      if (opcoes.marcacao) {
        const chave = pareceCodigoLink(codigo) ? codigo : "-";
        const marcacoes = limites.marcacoes.consumir(req.ip, chave);
        if (!marcacoes.permitido) {
          return muitosPedidos(reply, marcacoes.esperarSegundos);
        }
      }
      try {
        if (!pareceCodigoLink(codigo)) {
          return naoEncontrada(reply);
        }
        const achado = await req.server.painel.plataforma.marcacaoDoLink(codigo);
        if (achado === null) {
          return naoEncontrada(reply);
        }
        return await fn(req, reply, { codigo, ...achado });
      } catch (erro) {
        // Só o tipo e o código do erro vão ao log: a mensagem e a causa podem trazer dado do cliente.
        const e = erro as { name?: unknown; code?: unknown; codigo?: unknown };
        const codigoDoErro =
          typeof e.code === "string" ? e.code : typeof e.codigo === "string" ? e.codigo : null;
        req.log.error(
          { tipo: typeof e.name === "string" ? e.name : "Error", codigo: codigoDoErro },
          "erro na marcação pelo link",
        );
        return reply
          .code(500)
          .header("cache-control", "no-store")
          .type("text/html; charset=utf-8")
          .send(paginaErro(500, "Algo deu errado", "Tente de novo em instantes."));
      }
    };
  }

  /** Nome do negócio ou, se a empresa sumiu, o 404. */
  async function comNegocio(
    reply: FastifyReply,
    link: Link,
    fn: (negocio: string, tema: Tema) => FastifyReply | Promise<FastifyReply>,
  ): Promise<FastifyReply> {
    const negocio = await nomeDaEmpresa(link.empresaId);
    return negocio === null
      ? naoEncontrada(reply)
      : fn(negocio, await temaDaEmpresa(link.empresaId));
  }

  // -------------------------------------------------------------------------------------------
  // Marcar
  // -------------------------------------------------------------------------------------------

  /** O aviso da devolução na gestão: `feita` em confirmação; pendente, falhou e contestada em alerta. */
  function avisoDaDevolucao(
    estado: SituacaoDaDevolucao | null,
    motivo: MotivoDevolucao | null,
  ): HtmlSeguro | "" {
    if (estado === null || motivo === null) {
      return "";
    }
    const texto = textoDaDevolucao(motivo, estado);
    return estado === "feita"
      ? html`<div class="ax-aviso ok" role="status">${texto}</div>`
      : html`<div class="ax-aviso erro" role="alert">${texto}</div>`;
  }

  /** Resposta neutra de uma recusa de marcar: a MESMA, qualquer que seja o motivo. */
  function recusaNeutra(
    reply: FastifyReply,
    negocio: string,
    tema: Tema,
    link: Link,
    e: Escolhido,
  ): FastifyReply {
    return pagina(
      reply,
      409,
      paginaDoNegocio(
        negocio,
        tema,
        "Agendamento",
        html`${avisoErro(NEUTRA_MARCAR)}
<p class="pn-links"><a href="${urlDaGrade(link.codigo, comoEscolha(e))}">Escolher outro horário</a></p>`,
      ),
    );
  }

  /**
   * O serviço escolhido, se cobra ao reservar, com a conta do ambiente deste servidor (`null` = não cobra,
   * ou não há serviço). Com a conta parada, `disponivel` vem falso. Sem pagamento neste servidor, `null`
   * sem consultar: não há conta para dizer "parada", e o serviço fica como hoje.
   */
  async function pagamentoDoServico(
    req: FastifyRequest,
    link: Link,
    servico: ServicoPublico | null,
  ): Promise<ServicoPagoDoLink | null> {
    const ambiente = req.server.painel.pagamento?.ambiente ?? null;
    if (servico === null || ambiente === null) {
      return null;
    }
    const pagos = await servicosPagosDoLink(link.empresaId, ambiente);
    return pagos.get(servico.id) ?? null;
  }

  function formularioDeMarcar(o: {
    readonly negocio: string;
    readonly link: Link;
    readonly servico: ServicoPublico;
    /** Só se o serviço cobra ao reservar: o valor aparece antes de o cliente confirmar (DF3). */
    readonly pago: ServicoPagoDoLink | null;
    readonly profissional: ProfissionalPublico;
    readonly dia: string;
    readonly rotulo: string;
    readonly inicio: Date;
    readonly pedido: string;
    readonly nome: string;
    readonly whatsapp: string;
    readonly erroNome: string | null;
    readonly erroWhatsapp: string | null;
    readonly voltar: string;
    /**
     * Com `true`, o aviso do valor que vale agora sai antes da conferência: no 400 só quando a condição
     * que o formulário trouxe não é a que a página mostra agora, e no 409 de condição nova sempre.
     */
    readonly conferir: boolean;
  }): HtmlSeguro {
    const condicao = condicaoDaPagina(o.servico, o.pago);
    const frase =
      condicao.cobraAoReservar && condicao.valorCentavos !== null
        ? html`<p class="ax-nota">Este serviço é pago ao reservar. Depois de confirmar, você tem ${RESERVA_MIN} minutos para pagar ${formatarReais(condicao.valorCentavos)} pelo Mercado Pago. Sem o pagamento, o horário é liberado.</p>`
        : "";
    return html`${o.conferir ? avisoErro(textoDoAviso(condicao)) : ""}<p class="pn-pub-aviso" role="note">Confira os dados e confirme o agendamento.</p>
<section class="ax-bloco">
<div class="ax-bloco-num">1</div>
<div>
<h2 class="ax-bloco-titulo">Seu horário</h2>
<dl class="pn-dados">
<dt>Serviço</dt><dd>${resumoDoServico(o.servico, condicao.valorCentavos)}</dd>
<dt>Profissional</dt><dd>${o.profissional.nome}</dd>
<dt>Dia</dt><dd>${diaPorExtenso(o.dia)}</dd>
<dt>Hora</dt><dd class="pn-hora">${o.rotulo}</dd>
</dl>${frase}
<p class="pn-links"><a href="${o.voltar}">Escolher outro horário</a></p>
</div>
</section>
<section class="ax-bloco">
<div class="ax-bloco-num">2</div>
<div>
<h2 class="ax-bloco-titulo">Seus dados</h2>
<div class="ax-cartao">
<form method="post" action="/agendar/${o.link.codigo}/marcar">
<input type="hidden" name="servico" value="${o.servico.id}">
<input type="hidden" name="profissional" value="${o.profissional.id}">
<input type="hidden" name="dia" value="${o.dia}">
<input type="hidden" name="inicio" value="${o.inicio.toISOString()}">
<input type="hidden" name="pedido" value="${o.pedido}">
<input type="hidden" name="condicao" value="${textoDaCondicao(condicao)}">
${entrada({ nome: "nome", rotulo: "Seu nome", tipo: "text", valor: o.nome, erro: o.erroNome, autocomplete: "name", maximo: CLIENTE_NOME_MAX })}
${entrada({ nome: "whatsapp", rotulo: "Seu WhatsApp, com DDD", tipo: "tel", valor: o.whatsapp, erro: o.erroWhatsapp, autocomplete: "tel", maximo: 40 })}
<div class="pn-isca" aria-hidden="true"><label>Deixe em branco<input type="text" name="site" value="" tabindex="-1" autocomplete="off"></label></div>
<p class="ax-nota">Seu nome e WhatsApp ficam guardados com criptografia por ${o.negocio} e são usados só para os seus agendamentos.</p>
<button type="submit" class="ax-botao">Confirmar agendamento</button>
</form>
</div>
</div>
</section>`;
  }

  /**
   * A revisão com o formulário preenchido: o 400 (nome ou WhatsApp inválido) e o 409 de condição nova.
   * O `pedido` do corpo vale se ainda for código válido; nome e WhatsApp voltam como vieram; o campo
   * oculto `condicao` sai do que a página mostra agora, nunca do corpo.
   */
  function paginaDeRevisao(
    reply: FastifyReply,
    status: 400 | 409,
    o: {
      readonly negocio: string;
      readonly tema: Tema;
      readonly link: Link;
      readonly corpo: unknown;
      readonly servico: ServicoPublico;
      readonly profissional: ProfissionalPublico;
      readonly dia: string;
      readonly horario: { readonly rotulo: string; readonly inicio: Date };
      readonly pago: ServicoPagoDoLink | null;
      readonly voltar: string;
      readonly conferir: boolean;
      readonly erroNome: string | null;
      readonly erroWhatsapp: string | null;
    },
  ): FastifyReply {
    const pedido = campo(o.corpo, "pedido");
    return pagina(
      reply,
      status,
      paginaDoNegocio(
        o.negocio,
        o.tema,
        "Confirme seu agendamento",
        formularioDeMarcar({
          negocio: o.negocio,
          link: o.link,
          servico: o.servico,
          pago: o.pago,
          profissional: o.profissional,
          dia: o.dia,
          rotulo: o.horario.rotulo,
          inicio: o.horario.inicio,
          pedido: pareceCodigoLink(pedido) ? pedido : gerarCodigoLink(),
          nome: campo(o.corpo, "nome"),
          whatsapp: campo(o.corpo, "whatsapp"),
          erroNome: o.erroNome,
          erroWhatsapp: o.erroWhatsapp,
          voltar: o.voltar,
          conferir: o.conferir,
        }),
      ),
    );
  }

  /**
   * O valor ou a forma de pagamento mudaram depois da página: a revisão volta com a condição que vale
   * agora. Tudo é lido de novo, porque o que foi lido antes da transação pode ser o velho. Se o serviço,
   * o profissional, o dia ou o horário não valem mais, ou a conta do pagamento está parada, é a recusa
   * neutra (com a escolha relida).
   */
  async function revisaoDeNovaCondicao(
    req: FastifyRequest,
    reply: FastifyReply,
    negocio: string,
    tema: Tema,
    link: Link,
    corpo: unknown,
    inicio: Date,
  ): Promise<FastifyReply> {
    const e = await lerEscolha(link, {
      servico: campo(corpo, "servico"),
      profissional: campo(corpo, "profissional"),
      dia: campo(corpo, "dia"),
    });
    if (e.servico === null || e.profissional === null || e.dia === null) {
      return recusaNeutra(reply, negocio, tema, link, e);
    }
    const pago = await pagamentoDoServico(req, link, e.servico);
    const horario =
      pago?.disponivel === false ? null : await acharHorarioLivre(link, e, e.servico.id, inicio);
    if (horario === null) {
      return recusaNeutra(reply, negocio, tema, link, e);
    }
    return paginaDeRevisao(reply, 409, {
      negocio,
      tema,
      link,
      corpo,
      servico: e.servico,
      profissional: e.profissional,
      dia: e.dia,
      horario,
      pago,
      voltar: urlDaGrade(link.codigo, comoEscolha(e)),
      conferir: true,
      erroNome: null,
      erroWhatsapp: null,
    });
  }

  app.get(
    "/agendar/:codigo/marcar",
    rota({ marcacao: false }, async (req, reply, link) =>
      comNegocio(reply, link, async (negocio, tema) => {
        const e = await lerEscolha(link, {
          servico: textoDaQuery(req.query, "servico"),
          profissional: textoDaQuery(req.query, "profissional"),
          dia: textoDaQuery(req.query, "dia"),
        });
        const pago = await pagamentoDoServico(req, link, e.servico);
        // Serviço que cobra com a conta parada não se marca: o mesmo "não está disponível" (DF4).
        const horario =
          e.servico === null || pago?.disponivel === false
            ? null
            : await acharHorarioLivre(
                link,
                e,
                e.servico.id,
                lerInicio(textoDaQuery(req.query, "inicio")),
              );
        if (e.servico === null || e.profissional === null || e.dia === null || horario === null) {
          // O mesmo "não está disponível" para qualquer motivo (ocupado, compromisso, fora do
          // horário, id que não vale): R12.
          return pagina(
            reply,
            200,
            paginaDoNegocio(
              negocio,
              tema,
              "Agendamento",
              html`<div class="ax-aviso erro" role="alert">${NEUTRA_REVISAO}</div>
<p class="pn-links"><a href="${urlDaGrade(link.codigo, comoEscolha(e))}">Ver outros horários</a></p>`,
            ),
          );
        }
        return pagina(
          reply,
          200,
          paginaDoNegocio(
            negocio,
            tema,
            "Confirme seu agendamento",
            formularioDeMarcar({
              negocio,
              link,
              servico: e.servico,
              pago,
              profissional: e.profissional,
              dia: e.dia,
              rotulo: horario.rotulo,
              inicio: horario.inicio,
              // O código de gestão nasce aqui: só vale se a marcação for gravada (duplo clique).
              pedido: gerarCodigoLink(),
              nome: "",
              whatsapp: "",
              erroNome: null,
              erroWhatsapp: null,
              voltar: urlDaGrade(link.codigo, comoEscolha(e)),
              conferir: false,
            }),
          ),
        );
      }),
    ),
  );

  app.post(
    "/agendar/:codigo/marcar",
    { config: { semTokenCsrf: true } },
    rota({ marcacao: true }, async (req, reply, link) =>
      comNegocio(reply, link, async (negocio, tema) => {
        const corpo = req.body;
        const e = await lerEscolha(link, {
          servico: campo(corpo, "servico"),
          profissional: campo(corpo, "profissional"),
          dia: campo(corpo, "dia"),
        });
        // Isca preenchida ou id que não vale: a recusa neutra, igual à de qualquer outro motivo.
        if (campo(corpo, "site") !== "" || e.servico === null || e.profissional === null) {
          return recusaNeutra(reply, negocio, tema, link, e);
        }
        const inicio = lerInicio(campo(corpo, "inicio"));
        if (inicio === null) {
          return recusaNeutra(reply, negocio, tema, link, e);
        }

        const nome = lerTextoObrigatorio(campo(corpo, "nome"), CLIENTE_NOME_MAX);
        const telefoneValido = normalizarTelefone(campo(corpo, "whatsapp")) !== null;
        if (nome === null || !telefoneValido) {
          // Dado inválido: reexibe o formulário (400), mas só para um horário que ainda está livre.
          // Para qualquer outro, a recusa neutra: o 400 nunca revela mais do que a grade pública.
          const pago = await pagamentoDoServico(req, link, e.servico);
          const horario = await acharHorarioLivre(link, e, e.servico.id, inicio);
          // Serviço indisponível cai na recusa neutra só aqui: o resto da marcação é decidido por `marcarPeloLink`.
          if (horario === null || e.dia === null || pago?.disponivel === false) {
            return recusaNeutra(reply, negocio, tema, link, e);
          }
          // Conferir só se a condição que o formulário trouxe não é a que a página mostra agora.
          return paginaDeRevisao(reply, 400, {
            negocio,
            tema,
            link,
            corpo,
            servico: e.servico,
            profissional: e.profissional,
            dia: e.dia,
            horario,
            pago,
            voltar: urlDaGrade(link.codigo, comoEscolha(e)),
            conferir:
              campo(corpo, "condicao") !== textoDaCondicao(condicaoDaPagina(e.servico, pago)),
            erroNome:
              nome === null
                ? `Informe seu nome, com até ${CLIENTE_NOME_MAX} letras e sem quebras de linha.`
                : null,
            erroWhatsapp: telefoneValido
              ? null
              : "Informe um WhatsApp válido, com DDD (por exemplo, 11 99999-8888).",
          });
        }

        const pedido = campo(corpo, "pedido");
        const dados = {
          servicoId: e.servico.id,
          profissionalId: e.profissional.id,
          inicio,
          nome,
          telefone: campo(corpo, "whatsapp"),
        };
        // O que a página mostrou (o texto da condição e se a empresa mostra preços): a transação recusa
        // se o serviço agora mostra outra coisa, antes de qualquer consulta que dependa do telefone.
        const visto = { condicao: campo(corpo, "condicao"), mostrarPrecos: link.mostrarPrecos };
        // Sem pagamento ligado neste ambiente, a marcação é a de sempre (recusa serviço pago). Com ele,
        // o serviço pago fica reservado e o endereço do pagamento é pedido ao Mercado Pago fora da transação.
        const pagamento = req.server.painel.pagamento;
        const resultado =
          pagamento === null
            ? await marcarPeloLink(link.empresaId, dados, pedido, visto)
            : await pagamento.marcarPeloLink(link.empresaId, dados, pedido, visto);
        if (!resultado.ok) {
          if (resultado.motivo === "condicao_mudou") {
            return revisaoDeNovaCondicao(req, reply, negocio, tema, link, corpo, inicio);
          }
          return recusaNeutra(reply, negocio, tema, link, e);
        }
        const destino = urlDaGestao(link.codigo, resultado.token);
        if (resultado.pagamento === null) {
          return reply.redirect(`${destino}?confirmado=1`, 303);
        }
        // Repetido (duplo clique): só lê a gestão, sem abrir o pagamento de novo.
        if (resultado.repetido) {
          return reply.redirect(destino, 303);
        }
        if (pagamento === null) {
          // Não há como chegar aqui sem pagamento ligado (a marcação recusa serviço pago): falha fechada.
          throw new Error("serviço pago marcado sem pagamento ligado");
        }
        // Nunca vai direto ao Mercado Pago: a gestão mostra o botão "Pagar" quando o endereço existe.
        const aberto = await pagamento.abrirPagamento(
          link.empresaId,
          resultado.pagamento.cobrancaId,
        );
        return reply.redirect(aberto.ok ? destino : `${destino}?pagamento=falhou`, 303);
      }),
    ),
  );

  // -------------------------------------------------------------------------------------------
  // Gestão do cliente
  // -------------------------------------------------------------------------------------------

  /**
   * A gestão do token, ou `null` (token que não existe, de outra empresa ou invalidado: a rota
   * responde 404). Nunca devolve a resposta: `FastifyReply` é "thenable", e esperar por ela
   * esperaria o envio e perderia o valor.
   */
  async function gestaoDe(link: Link, token: string): Promise<GestaoDoAgendamento | null> {
    return gestaoPorToken(link.empresaId, token, link.mostrarPrecos, link.gestaoValidaDesde);
  }

  app.get(
    "/agendar/:codigo/horario/:token",
    rota({ marcacao: false }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const g = await gestaoDe(link, token);
      if (g === null) {
        return naoEncontrada(reply);
      }
      return comNegocio(reply, link, (negocio, tema) => {
        const gestao = urlDaGestao(link.codigo, token);
        const enderecoCompleto = `${req.server.painel.config.painelUrlBase}${gestao}`;
        const consulta = req.query as Record<string, unknown> | null | undefined;
        // `?confirmado=1` só vale para a reserva que já está confirmada: a que aguarda pagamento
        // nunca mostra "confirmado", mesmo com o parâmetro na URL.
        const aviso =
          consulta?.confirmado === "1"
            ? "Agendamento confirmado."
            : consulta?.remarcado === "1"
              ? "Agendamento remarcado."
              : null;
        const bloco = (titulo: string): HtmlSeguro => html`<div class="pn-guarde">
<div class="ax-aviso ok" role="status"><strong>${titulo}</strong> Guarde este link: é só seu e é o único jeito de cancelar ou remarcar pela internet.</div>
<p class="pn-endereco-texto" aria-label="Endereço para cancelar ou remarcar">${enderecoCompleto}</p>
<p class="ax-nota">Selecione e copie o endereço acima. Se perder este link, fale com o estabelecimento.</p>
</div>`;
        const guarde =
          aviso !== null && (g.estado === "ativo" || g.estado === "so_leitura") ? bloco(aviso) : "";
        // Devolução de qualquer pagamento da cobrança, em qualquer estado. O texto depende do motivo
        // (um pagamento a mais não diz que o horário não ficou), e não do estado do agendamento.
        const avisoDevolucao = avisoDaDevolucao(g.devolucao, g.devolucaoMotivo);
        let conteudo: HtmlSeguro;
        switch (g.estado) {
          case "ativo":
            conteudo = html`${avisoDevolucao}${guarde}
<div class="ax-cartao">
${resumoDaGestao(g)}
${g.pago ? html`<p class="ax-nota">Pagamento confirmado.</p>` : ""}
<p class="ax-nota">Você pode remarcar ou cancelar por aqui até ${limiteLegivel(g.limite)}.</p>
<p class="pn-links"><a class="ax-botao" href="${gestao}/remarcar">Remarcar</a>${g.pago ? html`<span class="ax-nota">Para cancelar, fale com o estabelecimento.</span>` : html`<a class="ax-botao linha" href="${gestao}/cancelar">Cancelar agendamento</a>`}</p>
</div>`;
            break;
          case "so_leitura":
            conteudo = html`${avisoDevolucao}${guarde}
<div class="ax-cartao">
${resumoDaGestao(g)}
${g.pago ? html`<p class="ax-nota">Pagamento confirmado.</p>` : ""}
<p class="ax-nota">O prazo para mudar por aqui já passou. Para mudar, fale com o estabelecimento.</p>
</div>`;
            break;
          case "passado":
            conteudo = html`${avisoDevolucao}<div class="ax-cartao"><p class="ax-intro">Este horário já passou.</p></div>`;
            break;
          case "cancelado":
            // Desistência (reserva sem pagamento confirmado): a promessa de devolução só sai quando
            // ainda não há devolução; com uma, o aviso dela já diz do valor.
            conteudo = html`${avisoDevolucao}<div class="ax-cartao"><p class="ax-intro">${
              !g.reservaDesfeita
                ? "Este agendamento foi cancelado."
                : g.devolucao === null
                  ? "Reserva cancelada. Se você chegou a pagar, o valor será devolvido."
                  : "Reserva cancelada."
            }</p></div>`;
            break;
          case "remarcado":
            conteudo = html`${avisoDevolucao}<div class="ax-cartao"><p class="ax-intro">Este agendamento foi remarcado.</p><p class="ax-nota">Use o link novo que apareceu na remarcação, ou fale com o estabelecimento.</p></div>`;
            break;
          case "aguardando_pagamento": {
            // Pagar só vira botão se o endereço é https; sem ele, a página espera e se atualiza.
            const pagar =
              g.checkoutUrl?.startsWith("https://") === true
                ? html`<p class="pn-links"><a class="ax-botao" href="${g.checkoutUrl}" rel="noreferrer">Pagar</a></p>
<p class="ax-nota">Já pagou? Atualize esta página em instantes.</p>`
                : html`<p class="ax-nota">Estamos abrindo o pagamento. <a href="${gestao}">Atualize esta página em instantes.</a></p>`;
            const ate = g.reservaAte === null ? "" : g.reservaAte.slice(-5);
            // Só com o simulador do falso (fora de produção): leva à página de pagamento para testar.
            const abrirPagina =
              g.referencia !== null && req.server.painel.pagamento?.simularPagamento !== undefined
                ? html`<p class="pn-links"><a href="/pagamento/${g.referencia}">Abrir a página de pagamento</a></p>`
                : "";
            conteudo = html`${avisoDevolucao}${bloco("Horário reservado.")}
<div class="ax-cartao">
${resumoDaGestao(g)}
<p class="ax-intro">Seu horário está reservado até ${ate}. Ele só fica confirmado depois do pagamento.</p>
${pagar}
${abrirPagina}
<p class="pn-links"><a class="ax-botao linha" href="${gestao}/cancelar">Desistir da reserva</a></p>
</div>`;
            break;
          }
          case "expirado":
            // `?pagamento=falhou` (a volta da marcação sem endereço) muda só este texto.
            conteudo = html`${avisoDevolucao}<div class="ax-cartao">${
              consulta?.pagamento === "falhou"
                ? html`<p class="ax-intro">Não conseguimos abrir o pagamento agora, e o horário foi liberado. Nada foi cobrado.</p>`
                : html`<p class="ax-intro">O prazo para pagar passou e o horário foi liberado.</p>`
            }<p class="ax-nota">Se quiser, <a href="/agendar/${link.codigo}">escolha outro horário</a>.</p></div>`;
            break;
        }
        return pagina(reply, 200, paginaDoNegocio(negocio, tema, "Seu agendamento", conteudo));
      });
    }),
  );

  // -------------------------------------------------------------------------------------------
  // Cancelar
  // -------------------------------------------------------------------------------------------

  app.get(
    "/agendar/:codigo/horario/:token/cancelar",
    rota({ marcacao: false }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const g = await gestaoDe(link, token);
      if (g === null) {
        return naoEncontrada(reply);
      }
      const gestao = urlDaGestao(link.codigo, token);
      // Atendimento pago não se cancela por aqui (quem decide a devolução é a empresa). A reserva
      // que aguarda pagamento abre a desistência (§11.2): o horário é liberado e o valor volta se já foi pago.
      const desistencia = g.estado === "aguardando_pagamento";
      if (!desistencia && (g.estado !== "ativo" || g.pago)) {
        return reply.redirect(gestao, 303);
      }
      return comNegocio(reply, link, (negocio, tema) =>
        pagina(
          reply,
          200,
          paginaDoNegocio(
            negocio,
            tema,
            desistencia ? "Desistir da reserva" : "Cancelar agendamento",
            desistencia
              ? html`<div class="ax-cartao">
<p class="ax-intro">Desistir desta reserva? O horário é liberado na hora. Se você já pagou, o valor volta.</p>
${resumoDaGestao(g)}
<form method="post" action="${gestao}/cancelar"><button type="submit" class="ax-botao">Desistir da reserva</button></form>
<p class="pn-links"><a href="${gestao}">Voltar sem desistir</a></p>
</div>`
              : html`<div class="ax-cartao">
<p class="ax-intro">Cancelar este agendamento?</p>
${resumoDaGestao(g)}
<form method="post" action="${gestao}/cancelar"><button type="submit" class="ax-botao">Cancelar agendamento</button></form>
<p class="pn-links"><a href="${gestao}">Voltar sem cancelar</a></p>
</div>`,
          ),
        ),
      );
    }),
  );

  app.post(
    "/agendar/:codigo/horario/:token/cancelar",
    { config: { semTokenCsrf: true } },
    rota({ marcacao: false }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const r = await cancelarPeloLink(link.empresaId, token, link.gestaoValidaDesde);
      if (r === null) {
        return naoEncontrada(reply);
      }
      const gestao = urlDaGestao(link.codigo, token);
      if (r === "ok") {
        return reply.redirect(gestao, 303);
      }
      return comNegocio(reply, link, (negocio, tema) =>
        pagina(
          reply,
          409,
          paginaDoNegocio(
            negocio,
            tema,
            "Cancelar agendamento",
            html`${avisoErro(
              r === "fora_do_prazo"
                ? `O prazo para cancelar por aqui já passou. ${FALE_COM_O_ESTABELECIMENTO}`
                : r === "pago_fale_com_a_empresa"
                  ? "Este atendimento já foi pago. Para cancelar, fale com o estabelecimento."
                  : "Este agendamento já foi cancelado ou remarcado.",
            )}
<p class="pn-links"><a href="${gestao}">Ver o agendamento</a></p>`,
          ),
        ),
      );
    }),
  );

  // -------------------------------------------------------------------------------------------
  // Remarcar
  // -------------------------------------------------------------------------------------------

  /** Endereço de um passo da remarcação (grade do novo horário). */
  function urlDaRemarcacao(codigo: string, token: string): (e: Escolha) => string {
    return (e) => {
      const q = new URLSearchParams();
      if (e.profissional !== undefined) {
        q.set("profissional", e.profissional);
      }
      if (e.dia !== undefined) {
        q.set("dia", e.dia);
      } else if (e.semana !== undefined && e.semana > 0) {
        q.set("semana", String(e.semana));
      }
      const consulta = q.toString();
      const base = `${urlDaGestao(codigo, token)}/remarcar`;
      return consulta === "" ? base : `${base}?${consulta}`;
    };
  }

  /** Aviso comum: não dá para remarcar por aqui (serviço desativado ou com outra duração). */
  function semRemarcacao(
    reply: FastifyReply,
    negocio: string,
    tema: Tema,
    gestao: string,
  ): FastifyReply {
    return pagina(
      reply,
      200,
      paginaDoNegocio(
        negocio,
        tema,
        "Remarcar agendamento",
        html`<div class="ax-cartao"><p class="ax-intro">Não é possível remarcar por aqui.</p><p class="ax-nota">${FALE_COM_O_ESTABELECIMENTO}</p><p class="pn-links"><a href="${gestao}">Voltar</a></p></div>`,
      ),
    );
  }

  /** O serviço do agendamento ainda existe, ativo, com a mesma duração? Senão, remarcar não vale. */
  function remarcavel(
    e: Escolhido,
    g: GestaoDoAgendamento,
  ): e is Escolhido & {
    servico: ServicoPublico;
  } {
    return e.servico !== null && e.servico.duracaoMin === g.duracaoMin;
  }

  app.get(
    "/agendar/:codigo/horario/:token/remarcar",
    rota({ marcacao: false }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const g = await gestaoDe(link, token);
      if (g === null) {
        return naoEncontrada(reply);
      }
      const gestao = urlDaGestao(link.codigo, token);
      if (g.estado !== "ativo") {
        return reply.redirect(gestao, 303);
      }
      return comNegocio(reply, link, async (negocio, tema) => {
        // O profissional começa no atual do agendamento; o cliente pode trocar.
        const pedido = textoDaQuery(req.query, "profissional");
        const e = await lerEscolha(link, {
          servico: g.servicoId,
          profissional: pedido === "" ? g.profissionalId : pedido,
          dia: textoDaQuery(req.query, "dia"),
        });
        if (!remarcavel(e, g)) {
          return semRemarcacao(reply, negocio, tema, gestao);
        }
        const url = urlDaRemarcacao(link.codigo, token);
        const indiceDoDia = e.dia === null ? -1 : e.dias.indexOf(e.dia);
        const semanaPedida = /^[0-8]$/.test(textoDaQuery(req.query, "semana"))
          ? Number(textoDaQuery(req.query, "semana"))
          : 0;
        const semana =
          indiceDoDia >= 0 ? Math.floor(indiceDoDia / 7) : Math.min(semanaPedida, SEMANAS_LINK - 1);
        const grade =
          e.profissional !== null && e.dia !== null
            ? await gradeDoDia(link.empresaId, {
                servicoId: e.servico.id,
                profissionalId: e.profissional.id,
                dia: e.dia,
              })
            : null;

        const blocos: HtmlSeguro[] = [
          bloco(
            1,
            "Agendamento atual",
            html`${resumoDaGestao(g)}<p class="pn-links"><a href="${gestao}">Voltar sem mudar nada</a></p>`,
          ),
        ];
        if (e.profissional === null) {
          blocos.push(
            bloco(
              2,
              "Escolha o profissional",
              listaProfissionais((x) => url(x), e.servico.id, e.profissionais),
            ),
          );
        } else {
          const outros = e.profissionais.length > 1;
          blocos.push(
            bloco(
              2,
              "Profissional",
              html`<p class="pn-pub-escolhido">${e.profissional.nome}</p>${
                outros
                  ? html`<p class="pn-links"><a href="${url({})}?profissional=escolher">Trocar</a></p>`
                  : ""
              }`,
            ),
          );
          blocos.push(
            bloco(
              3,
              "Escolha o novo dia",
              semanaDeDias(
                url,
                { servico: e.servico.id, profissional: e.profissional.id },
                e.dias,
                semana,
                e.dia,
              ),
            ),
          );
        }
        if (e.profissional !== null && e.dia !== null && grade !== null) {
          const profissionalId = e.profissional.id;
          const dia = e.dia;
          blocos.push(
            bloco(
              4,
              html`Horários de ${nomeDoDia(dia)}, <span class="pn-hora">${formatarDia(dia)}</span>`,
              gradeDeHorarios(
                grade,
                (h) =>
                  `${gestao}/remarcar/confirmar?${new URLSearchParams({
                    profissional: profissionalId,
                    dia,
                    inicio: h.inicio.toISOString(),
                  }).toString()}`,
              ),
            ),
          );
        }
        return pagina(
          reply,
          200,
          paginaDoNegocio(
            negocio,
            tema,
            "Remarcar agendamento",
            html`<p class="pn-pub-aviso" role="note">Toque num horário livre para remarcar.</p>
${blocos}`,
          ),
        );
      });
    }),
  );

  app.get(
    "/agendar/:codigo/horario/:token/remarcar/confirmar",
    rota({ marcacao: false }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const g = await gestaoDe(link, token);
      if (g === null) {
        return naoEncontrada(reply);
      }
      const gestao = urlDaGestao(link.codigo, token);
      if (g.estado !== "ativo") {
        return reply.redirect(gestao, 303);
      }
      return comNegocio(reply, link, async (negocio, tema) => {
        const e = await lerEscolha(link, {
          servico: g.servicoId,
          profissional: textoDaQuery(req.query, "profissional"),
          dia: textoDaQuery(req.query, "dia"),
        });
        if (!remarcavel(e, g)) {
          return semRemarcacao(reply, negocio, tema, gestao);
        }
        const voltar = urlDaRemarcacao(
          link.codigo,
          token,
        )({
          ...(e.profissional === null ? {} : { profissional: e.profissional.id }),
          ...(e.dia === null ? {} : { dia: e.dia }),
        });
        const horario = await acharHorarioLivre(
          link,
          e,
          e.servico.id,
          lerInicio(textoDaQuery(req.query, "inicio")),
        );
        if (e.profissional === null || e.dia === null || horario === null) {
          return pagina(
            reply,
            200,
            paginaDoNegocio(
              negocio,
              tema,
              "Remarcar agendamento",
              html`<div class="ax-aviso erro" role="alert">${NEUTRA_REVISAO}</div>
<p class="pn-links"><a href="${voltar}">Ver outros horários</a></p>`,
            ),
          );
        }
        return pagina(
          reply,
          200,
          paginaDoNegocio(
            negocio,
            tema,
            "Confirme a remarcação",
            html`<p class="pn-pub-aviso" role="note">Confira e confirme a remarcação.</p>
${bloco(1, "De", resumoDaGestao(g))}
${bloco(
  2,
  "Para",
  html`<dl class="pn-dados">
<dt>Profissional</dt><dd>${e.profissional.nome}</dd>
<dt>Dia</dt><dd>${diaPorExtenso(e.dia)}</dd>
<dt>Hora</dt><dd class="pn-hora">${horario.rotulo}</dd>
</dl>
<div class="ax-cartao">
<form method="post" action="${gestao}/remarcar/confirmar">
<input type="hidden" name="profissional" value="${e.profissional.id}">
<input type="hidden" name="dia" value="${e.dia}">
<input type="hidden" name="inicio" value="${horario.inicio.toISOString()}">
<input type="hidden" name="pedido" value="${gerarCodigoLink()}">
<button type="submit" class="ax-botao">Confirmar remarcação</button>
</form>
</div>
<p class="pn-links"><a href="${voltar}">Escolher outro horário</a></p>`,
)}`,
          ),
        );
      });
    }),
  );

  app.post(
    "/agendar/:codigo/horario/:token/remarcar/confirmar",
    { config: { semTokenCsrf: true } },
    rota({ marcacao: true }, async (req, reply, link) => {
      const { token = "" } = req.params as Parametros;
      const g = await gestaoDe(link, token);
      if (g === null) {
        return naoEncontrada(reply);
      }
      const corpo = req.body;
      const inicio = lerInicio(campo(corpo, "inicio"));
      const e = await lerEscolha(link, {
        servico: g.servicoId,
        profissional: campo(corpo, "profissional"),
        dia: campo(corpo, "dia"),
      });
      const gestao = urlDaGestao(link.codigo, token);
      const voltar = urlDaRemarcacao(
        link.codigo,
        token,
      )({
        ...(e.profissional === null ? {} : { profissional: e.profissional.id }),
        ...(e.dia === null ? {} : { dia: e.dia }),
      });
      const negocioOuNada = async (
        fn: (negocio: string, tema: Tema) => FastifyReply,
      ): Promise<FastifyReply> => comNegocio(reply, link, fn);

      const r =
        e.profissional === null || inicio === null
          ? ({ ok: false, motivo: "indisponivel" } as const)
          : await remarcarPeloLink(
              link.empresaId,
              token,
              { profissionalId: e.profissional.id, inicio },
              campo(corpo, "pedido"),
              link.gestaoValidaDesde,
            );
      if (r === null) {
        return naoEncontrada(reply);
      }
      if (r.ok) {
        return reply.redirect(`${urlDaGestao(link.codigo, r.token)}?remarcado=1`, 303);
      }
      return negocioOuNada((negocio, tema) =>
        pagina(
          reply,
          409,
          paginaDoNegocio(
            negocio,
            tema,
            "Remarcar agendamento",
            r.motivo === "indisponivel"
              ? html`${avisoErro(NEUTRA_REMARCAR)}
<p class="pn-links"><a href="${voltar}">Escolher outro horário</a></p>`
              : html`${avisoErro(
                  r.motivo === "fora_do_prazo"
                    ? `O prazo para remarcar por aqui já passou. ${FALE_COM_O_ESTABELECIMENTO}`
                    : r.motivo === "aguardando_pagamento"
                      ? "Este horário ainda aguarda o pagamento."
                      : "Este agendamento já foi cancelado ou remarcado.",
                )}
<p class="pn-links"><a href="${gestao}">Ver o agendamento</a></p>`,
          ),
        ),
      );
    }),
  );
}
