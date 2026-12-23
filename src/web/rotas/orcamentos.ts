import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lerEmpresa } from "../../db/configuracao.ts";
import { comEmpresa } from "../../db/index.ts";
import {
  ErroOrcamentosPainel,
  type FiltroOrcamentos,
  type OrcamentoDaLista,
  type OrcamentoDetalhe,
  type OrcamentosPainel,
  type RegrasDeOrcamento,
} from "../../db/orcamentos-painel.ts";
import { formatarReais, lerPreco, PRECO_MAXIMO_CENTAVOS } from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  type EstadoOrcamento,
  lerDescontoMaximo,
  lerPerguntas,
  lerValidadeDias,
  MOTIVO_CANCELAMENTO_MAX,
  PERGUNTA_ORCAMENTO_MAX,
  PERGUNTAS_POR_SERVICO_MAX,
  rotuloDoPreco,
  TIPOS_PRECO,
  type TipoPreco,
  VALIDADE_DIAS_MAX,
  VALIDADE_DIAS_MIN,
} from "../../dominio/orcamentos.ts";
import { ehUmDe } from "../../dominio/secretaria.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  campoAreaTexto,
  campoSelecao,
  campoTexto,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { entregarPagina, naoEncontrada } from "../secretaria-comum.ts";
import { formatarDiaHora } from "./agenda.ts";

/**
 * Orçamentos pelo painel (fatia 2.1a, PR C). Quem acessa: o dono ou o administrador atuando
 * (`exigirConfigurador`: funcionário 403; administrador sem empresa em atuação vai para /admin). A
 * empresa vem SEMPRE da sessão; o id de outra empresa na URL é o mesmo 404 de um id que não existe.
 * Toda gravação usa a CONTA da sessão como autora (a auditoria registra quem aprovou). Nenhuma
 * conta de dinheiro mora aqui: a validade e o texto ao cliente são do `orcamentos-painel.ts`, e o
 * valor digitado é lido por `lerPreco` (centavos inteiros, R13).
 *
 * Sem JavaScript, todo texto escapado, e nenhum log leva descrição, resposta, motivo, valor nem foto.
 * Os erros de gravação do banco nunca são lidos por mensagem: a tela só conhece os resultados
 * tipados do módulo.
 */

const BASE = "/painel/orcamentos";

// ---------------------------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------------------------

const ABAS: readonly { readonly chave: FiltroOrcamentos; readonly texto: string }[] = [
  { chave: "esperando", texto: "Esperando você" },
  { chave: "enviados", texto: "Enviados" },
  { chave: "aceitos", texto: "Aceitos" },
  { chave: "encerrados", texto: "Encerrados" },
];

const VAZIO_DA_ABA: Readonly<Record<FiltroOrcamentos, string>> = {
  esperando: "Nenhum orçamento esperando você.",
  enviados: "Nenhum orçamento enviado e ainda válido.",
  aceitos: "Nenhum orçamento aceito.",
  encerrados: "Nenhum orçamento encerrado.",
};

const ROTULO_ESTADO: Readonly<Record<EstadoOrcamento, string>> = {
  esperando_dono: "Esperando você",
  enviado: "Enviado ao cliente",
  aceito: "Aceito pelo cliente",
  recusado: "Recusado pelo cliente",
  vencido: "Vencido",
  cancelado: "Cancelado",
};

const SELO_ESTADO: Readonly<Record<EstadoOrcamento, string>> = {
  esperando_dono: "alerta",
  enviado: "",
  aceito: "ok",
  recusado: "vazado",
  vencido: "vazado",
  cancelado: "vazado",
};

const ROTULO_TIPO_PRECO: Readonly<Record<TipoPreco, string>> = {
  fixo: "Preço fixo",
  a_partir_de: "A partir de",
  sob_orcamento: "Sob orçamento",
};

/** Avisos que o redirecionamento do POST leva pela URL: chave fixa, nunca texto livre. */
const MENSAGENS_DA_URL = {
  enviado: "Valor enviado ao cliente. Ele já pode ver a mensagem na conversa.",
  enviado_sem_conversa:
    "A conversa do cliente já terminou. O valor ficou registrado, e a secretária vai usá-lo quando o cliente voltar a escrever.",
  nao_orcado: "Pronto. O cliente recebeu a mensagem de que você não vai orçar este pedido.",
  nao_orcado_sem_conversa:
    "Pronto. A conversa do cliente já terminou, então ele não recebeu mensagem. O pedido ficou registrado como não orçado.",
  cancelado: "Orçamento cancelado. O cliente não recebe mensagem.",
  ja_decidido: "Este orçamento já foi decidido por você ou por outra pessoa. Nada foi mudado.",
} as const;
type ChaveMensagem = keyof typeof MENSAGENS_DA_URL;
const ehChaveMensagem = (v: unknown): v is ChaveMensagem =>
  typeof v === "string" && Object.hasOwn(MENSAGENS_DA_URL, v);

const MENSAGENS_DAS_REGRAS = {
  regras: "Regras da empresa guardadas.",
  servico: "Regras do serviço guardadas.",
  servico_sem_cobranca:
    "Regras do serviço guardadas. A cobrança online deste serviço foi desligada, porque ela só funciona com preço fixo acima de zero.",
} as const;
type ChaveRegras = keyof typeof MENSAGENS_DAS_REGRAS;
const ehChaveRegras = (v: unknown): v is ChaveRegras =>
  typeof v === "string" && Object.hasOwn(MENSAGENS_DAS_REGRAS, v);

const ERRO_DO_PRECO: Readonly<Record<"vazio" | "formato" | "negativo" | "grande", string>> = {
  vazio: "Informe o valor.",
  formato: "Escreva o valor em reais, com vírgula e no máximo 2 casas. Exemplo: 350,00.",
  negativo: "O valor não pode ser negativo.",
  grande: `O valor é alto demais. O máximo é ${formatarReais(PRECO_MAXIMO_CENTAVOS)}.`,
};

const ERRO_DA_VALIDADE = `Escreva um número inteiro de dias, de ${VALIDADE_DIAS_MIN} a ${VALIDADE_DIAS_MAX}.`;
const ERRO_VALOR_ZERO =
  "O valor precisa ser maior que zero. Se for de graça, combine com o cliente sem aprovar um valor.";
const ERRO_DO_DESCONTO = "Escreva um número inteiro de 0 a 100.";
const ERRO_DAS_PERGUNTAS = `Use até ${PERGUNTAS_POR_SERVICO_MAX} perguntas, uma por linha, cada uma com até ${PERGUNTA_ORCAMENTO_MAX} letras e sem caracteres estranhos.`;
const ERRO_DO_TIPO = "Escolha como o serviço é cobrado.";
const ERRO_DO_MOTIVO = `Use no máximo ${MOTIVO_CANCELAMENTO_MAX} letras no motivo.`;

const TEXTO_REGRAS_1 =
  "Para “a partir de”, o preço da tabela é o mínimo. Para “sob orçamento”, o preço da tabela nunca aparece para o cliente.";
const TEXTO_REGRAS_2 =
  "Com desconto máximo de 0 % e todos os serviços com preço fixo, a secretária continua chamando você para desconto e orçamento, como hoje.";
const TEXTO_REGRAS_3 =
  "As regras de dinheiro valem na hora. Já ligar ou desligar os orçamentos vale para as próximas conversas: uma conversa que já começou não muda.";

// ---------------------------------------------------------------------------------------------
// Leituras que só a tela precisa (ids e textos do negócio, nada de conversa)
// ---------------------------------------------------------------------------------------------

interface ServicoComRegras {
  readonly id: string;
  readonly nome: string;
  readonly precoCentavos: number;
  readonly tipoPreco: TipoPreco;
  readonly descontoMaximoPct: number | null;
  readonly perguntas: readonly string[];
}

/** Os serviços ativos da empresa com as regras de orçamento de cada um. */
async function servicosComRegras(empresaId: EmpresaId): Promise<ServicoComRegras[]> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{
      id: string;
      nome: string;
      preco_centavos: number;
      tipo_preco: TipoPreco;
      desconto_maximo_pct: number | null;
      perguntas_orcamento: string[];
    }>(
      `SELECT id, nome, preco_centavos, tipo_preco, desconto_maximo_pct::int AS desconto_maximo_pct,
              perguntas_orcamento
         FROM public.servicos
        WHERE empresa_id = $1 AND ativo
        ORDER BY nome, id`,
      [empresaId],
    );
    return rows.map((l) => ({
      id: l.id,
      nome: l.nome,
      precoCentavos: l.preco_centavos,
      tipoPreco: l.tipo_preco,
      descontoMaximoPct: l.desconto_maximo_pct,
      perguntas: l.perguntas_orcamento,
    }));
  });
}

async function fusoDaEmpresa(empresaId: EmpresaId): Promise<string> {
  return (await lerEmpresa(empresaId))?.fusoHorario ?? "America/Sao_Paulo";
}

// ---------------------------------------------------------------------------------------------
// As rotas
// ---------------------------------------------------------------------------------------------

export function registrarOrcamentos(app: FastifyInstance, obter: () => OrcamentosPainel): void {
  const guarda = { preHandler: exigirConfigurador };

  const naoAchou = (reply: FastifyReply): FastifyReply =>
    naoEncontrada(
      reply,
      "Orçamento não encontrado",
      "Este orçamento não foi encontrado na sua empresa.",
    );

  // -------------------------------------------------------------------------------------------
  // Lista
  // -------------------------------------------------------------------------------------------

  function linhaDaLista(o: OrcamentoDaLista, fuso: string): HtmlSeguro {
    const nome = o.servico ?? "Pedido especial";
    return html`<li class="pn-orc-linha">
<p class="pn-orc-titulo"><a href="${BASE}/${o.id}">${nome}</a>${o.origem === "desconto" ? html` <span class="ax-nota">(pedido de desconto)</span>` : ""}</p>
<p class="pn-orc-meta"><span class="ax-selo ${SELO_ESTADO[o.estado]}">${ROTULO_ESTADO[o.estado]}</span>${o.teste ? html` <span class="ax-selo vazado">teste</span>` : ""}
<span class="pn-hora">${formatarDiaHora(o.criadoEm, fuso)}</span></p>
<p class="pn-orc-meta">${o.valorCentavos === null ? html`<span class="ax-nota">Sem valor ainda</span>` : html`<strong class="pn-hora">${formatarReais(o.valorCentavos)}</strong>`}${o.validoAteRotulo === null ? "" : html` <span class="ax-nota">válido até ${o.validoAteRotulo}</span>`}${o.fotos === 0 ? "" : html` <span class="ax-nota">${o.fotos === 1 ? "1 foto" : `${o.fotos} fotos`}</span>`}</p>
</li>`;
  }

  app.get<{ Querystring: { aba?: unknown } }>(BASE, guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const aba = ABAS.find((a) => a.chave === req.query.aba)?.chave ?? "esperando";
    const [lista, fuso] = await Promise.all([
      obter().listarOrcamentos(empresaId, aba),
      fusoDaEmpresa(empresaId),
    ]);
    return entregarPagina(req, reply, {
      titulo: "Orçamentos",
      sobretitulo: "Orçamentos",
      largura: "larga",
      conteudo: () => html`<nav class="ax-abas" aria-label="Orçamentos">
${ABAS.map((a) => html`<a href="${BASE}?aba=${a.chave}"${a.chave === aba ? html` aria-current="page"` : ""}>${a.texto}</a>`)}
</nav>
<section class="ax-cartao pn-bloco">
${
  lista.length === 0
    ? html`<p class="ax-nota">${VAZIO_DA_ABA[aba]}</p>`
    : html`<ul class="pn-orc-lista">
${lista.map((o) => linhaDaLista(o, fuso))}
</ul>`
}
</section>
<p class="pn-links"><a href="${BASE}/regras">Regras de orçamento e desconto</a><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/testar">Testar a secretária</a></p>`,
    });
  });

  // -------------------------------------------------------------------------------------------
  // Detalhe
  // -------------------------------------------------------------------------------------------

  interface EstadoDoDetalhe {
    readonly status?: number;
    readonly mensagem?: ChaveMensagem;
    readonly erroValor?: string;
    readonly erroValidade?: string;
    readonly erroMotivoNaoOrcar?: string;
    readonly erroMotivoCancelar?: string;
    readonly valor?: string;
    readonly validade?: string;
    readonly motivoNaoOrcar?: string;
    readonly motivoCancelar?: string;
  }

  function formularioAprovar(
    o: OrcamentoDetalhe,
    csrf: string,
    e: EstadoDoDetalhe,
    validadePadrao: number,
  ): HtmlSeguro {
    return html`<section class="ax-cartao pn-bloco">
<h2>Aprovar e enviar</h2>
<p class="ax-nota">O cliente recebe o valor na conversa. O valor vale pelos dias que você escolher, contando a partir de hoje.</p>
${formulario({
  acao: `${BASE}/${o.id}/aprovar`,
  csrf,
  filhos: html`${campoTexto({ nome: "valor", rotulo: "Valor (R$)", valor: e.valor ?? "", numerico: true, modo: "decimal", ajuda: "Exemplo: 350,00", ...(e.erroValor ? { erro: e.erroValor } : {}) })}
${campoTexto({ nome: "validade", rotulo: "Vale por quantos dias", valor: e.validade ?? String(validadePadrao), numerico: true, modo: "numeric", ajuda: `De ${VALIDADE_DIAS_MIN} a ${VALIDADE_DIAS_MAX} dias.`, ...(e.erroValidade ? { erro: e.erroValidade } : {}) })}
${botao("Aprovar e enviar")}`,
})}
</section>
<section class="ax-cartao pn-bloco">
<h2>Não vou orçar</h2>
<p class="ax-nota">O cliente recebe uma mensagem educada dizendo que, por aqui, não será possível. O motivo é só seu.</p>
${formulario({
  acao: `${BASE}/${o.id}/nao-orcar`,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "motivo", rotulo: "Motivo (opcional)", valor: e.motivoNaoOrcar ?? "", maximo: MOTIVO_CANCELAMENTO_MAX, linhas: 3, ...(e.erroMotivoNaoOrcar ? { erro: e.erroMotivoNaoOrcar } : {}) })}
${botao("Não vou orçar", "linha")}`,
})}
</section>`;
  }

  function formularioCancelar(o: OrcamentoDetalhe, csrf: string, e: EstadoDoDetalhe): HtmlSeguro {
    return html`<section class="ax-cartao pn-bloco">
<h2>Cancelar</h2>
<p class="ax-nota">O valor deixa de valer. O cliente não recebe mensagem sobre isso.</p>
${formulario({
  acao: `${BASE}/${o.id}/cancelar`,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "motivo", rotulo: "Motivo (opcional)", valor: e.motivoCancelar ?? "", maximo: MOTIVO_CANCELAMENTO_MAX, linhas: 3, ...(e.erroMotivoCancelar ? { erro: e.erroMotivoCancelar } : {}) })}
${botao("Cancelar orçamento", "linha")}`,
})}
</section>`;
  }

  function resumoDoPedido(o: OrcamentoDetalhe, fuso: string): HtmlSeguro {
    const tabela =
      o.tipoPreco === null || o.precoTabelaCentavos === null
        ? null
        : o.tipoPreco === "sob_orcamento"
          ? "sob orçamento (o cliente nunca vê o preço da tabela)"
          : rotuloDoPreco(o.tipoPreco, o.precoTabelaCentavos);
    return html`<dl class="pn-dados">
<dt>Pedido feito em</dt><dd>${formatarDiaHora(o.criadoEm, fuso)}</dd>
<dt>Serviço</dt><dd>${o.servico?.nome ?? "Pedido especial (sem serviço da lista)"}</dd>
${tabela === null ? "" : html`<dt>Preço da tabela</dt><dd>${tabela}</dd>`}
${o.percentualPedido === null ? "" : html`<dt>Desconto pedido</dt><dd>${o.percentualPedido} %</dd>`}
${o.valorCentavos === null ? "" : html`<dt>Valor para o cliente</dt><dd><strong class="pn-hora">${formatarReais(o.valorCentavos)}</strong>${o.validoAteRotulo === null ? "" : html`, válido até ${o.validoAteRotulo}`}</dd>`}
${o.aprovadoPor === null && o.estado !== "esperando_dono" && o.origem === "desconto" && o.valorCentavos !== null ? html`<dt>Quem aprovou</dt><dd>As suas regras de desconto (a secretária deu na hora)</dd>` : ""}
${o.enviadoEm !== null && o.origem === "pedido" ? html`<dt>Valor enviado</dt><dd>${o.entregue ? "Sim, na conversa do cliente" : "Registrado, mas a conversa já tinha terminado"}</dd>` : ""}
${o.respondidoEm === null ? "" : html`<dt>Resposta do cliente</dt><dd>${formatarDiaHora(o.respondidoEm, fuso)}</dd>`}
${o.canceladoEm === null ? "" : html`<dt>Encerrado em</dt><dd>${formatarDiaHora(o.canceladoEm, fuso)}</dd>`}
${o.motivoCancelamento === null ? "" : html`<dt>Motivo</dt><dd class="pn-orc-texto">${o.motivoCancelamento}</dd>`}
</dl>`;
  }

  function detalhe(
    o: OrcamentoDetalhe,
    csrf: string,
    fuso: string,
    validadePadrao: number,
    e: EstadoDoDetalhe,
  ): HtmlSeguro {
    const titulo = o.servico?.nome ?? "Pedido especial";
    return html`${e.mensagem ? (e.mensagem === "ja_decidido" ? avisoErro(MENSAGENS_DA_URL[e.mensagem]) : avisoOk(MENSAGENS_DA_URL[e.mensagem])) : ""}
<section class="ax-cartao pn-bloco">
<h2>${titulo} <span class="ax-selo ${SELO_ESTADO[o.estado]}">${ROTULO_ESTADO[o.estado]}</span>${o.teste ? html` <span class="ax-selo vazado">teste</span>` : ""}</h2>
${resumoDoPedido(o, fuso)}
</section>
${
  o.conversaCalada
    ? html`<div class="ax-aviso erro" role="status">
<p>A conversa continua esperando você: a secretária não responde ao cliente até você liberar.</p>
${
  o.teste
    ? formulario({
        acao: `/painel/secretaria/testar/${o.conversaId}/liberar`,
        csrf,
        filhos: botao("Liberar conversa", "linha"),
      })
    : html`<p class="pn-links"><a href="/painel/secretaria/avisos">Ver avisos</a></p>`
}
</div>`
    : ""
}
${
  o.descricao === null
    ? ""
    : html`<section class="ax-cartao pn-bloco">
<h2>O que o cliente pediu</h2>
<p class="pn-orc-texto">${o.descricao}</p>
${
  o.respostas.length === 0
    ? ""
    : html`<h3>Perguntas e respostas</h3>
<dl class="pn-dados">
${o.respostas.map((r) => html`<dt>${r.pergunta}</dt><dd class="pn-orc-texto">${r.resposta}</dd>`)}
</dl>`
}
</section>`
}
${
  o.fotos.length === 0
    ? ""
    : html`<section class="ax-cartao pn-bloco">
<h2>${o.fotos.length === 1 ? "Foto" : "Fotos"}</h2>
<p class="ax-nota">A secretária não vê as fotos: elas vêm só para você.</p>
<ul class="pn-orc-fotos">
${o.fotos.map((f) => (f.vencida ? html`<li class="ax-nota">Foto apagada do painel (passaram 12 meses).</li>` : html`<li><img class="pn-orc-foto" src="${BASE}/${o.id}/fotos/${f.id}" alt="Foto enviada pelo cliente" loading="lazy"></li>`))}
</ul>
</section>`
}
${o.estado === "esperando_dono" ? formularioAprovar(o, csrf, e, validadePadrao) : ""}
${o.estado === "enviado" || o.estado === "aceito" ? formularioCancelar(o, csrf, e) : ""}
<p class="pn-links"><a href="${BASE}">Voltar para os orçamentos</a>${o.teste ? html`<a href="/painel/secretaria/testar/${o.conversaId}">Ver a conversa de teste</a>` : ""}</p>`;
  }

  async function desenharDetalhe(
    req: FastifyRequest,
    reply: FastifyReply,
    o: OrcamentoDetalhe,
    e: EstadoDoDetalhe,
  ): Promise<FastifyReply> {
    const empresaId = empresaDaConfiguracao(req);
    const [fuso, regras] = await Promise.all([
      fusoDaEmpresa(empresaId),
      obter().lerRegras(empresaId),
    ]);
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: o.servico?.nome ?? "Pedido especial",
      sobretitulo: "Orçamento",
      largura: "larga",
      conteudo: (csrf) => detalhe(o, csrf, fuso, regras.validadeDias, e),
    });
  }

  /** O orçamento da URL, só se for DESTA empresa (senão `null`, o mesmo 404). */
  async function orcamentoDaUrl(
    req: FastifyRequest,
    id: unknown,
  ): Promise<OrcamentoDetalhe | null> {
    const orcamentoId = lerUuid(id);
    if (orcamentoId === null) {
      return null;
    }
    return obter().lerOrcamento(empresaDaConfiguracao(req), orcamentoId);
  }

  app.get<{ Params: { id: string }; Querystring: { msg?: unknown } }>(
    `${BASE}/:id`,
    guarda,
    async (req, reply) => {
      const o = await orcamentoDaUrl(req, req.params.id);
      if (o === null) {
        return naoAchou(reply);
      }
      return desenharDetalhe(req, reply, o, {
        ...(ehChaveMensagem(req.query.msg) ? { mensagem: req.query.msg } : {}),
      });
    },
  );

  // -------------------------------------------------------------------------------------------
  // Aprovar, não vou orçar, cancelar
  // -------------------------------------------------------------------------------------------

  app.post<{ Params: { id: string } }>(`${BASE}/:id/aprovar`, guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const o = await orcamentoDaUrl(req, req.params.id);
    if (o === null) {
      return naoAchou(reply);
    }
    const valorTexto = textoDoCorpo(req.body, "valor");
    const validadeTexto = textoDoCorpo(req.body, "validade").trim();
    const preco = lerPreco(valorTexto);
    const dias = /^\d{1,3}$/.test(validadeTexto) ? lerValidadeDias(Number(validadeTexto)) : null;
    if (!preco.ok || preco.centavos === 0 || dias === null) {
      return desenharDetalhe(req, reply, o, {
        status: 400,
        valor: valorTexto,
        validade: validadeTexto,
        ...(preco.ok
          ? preco.centavos === 0
            ? { erroValor: ERRO_VALOR_ZERO }
            : {}
          : { erroValor: ERRO_DO_PRECO[preco.motivo] }),
        ...(dias === null ? { erroValidade: ERRO_DA_VALIDADE } : {}),
      });
    }
    const r = await obter().aprovarOrcamento(empresaId, o.id, sessao.contaId, {
      valorCentavos: preco.centavos,
      validadeDias: dias,
    });
    if (r.ok) {
      const chave: ChaveMensagem = r.entregue ? "enviado" : "enviado_sem_conversa";
      return reply.redirect(`${BASE}/${o.id}?msg=${chave}`, 303);
    }
    switch (r.motivo) {
      case "ja_decidido":
        return reply.redirect(`${BASE}/${o.id}?msg=ja_decidido`, 303);
      case "nao_encontrado":
        return naoAchou(reply);
      case "dado_invalido":
        return desenharDetalhe(req, reply, o, {
          status: 400,
          valor: valorTexto,
          validade: validadeTexto,
          erroValor: "Não foi possível guardar este valor. Confira e tente de novo.",
        });
      default: {
        const _exaustivo: never = r.motivo;
        return _exaustivo;
      }
    }
  });

  /** O que `naoOrcar` e `cancelar` têm em comum: ler o motivo, chamar e responder. */
  async function decidir(
    req: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
    qual: "nao_orcar" | "cancelar",
  ): Promise<FastifyReply> {
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const o = await orcamentoDaUrl(req, req.params.id);
    if (o === null) {
      return naoAchou(reply);
    }
    const motivo = textoDoCorpo(req.body, "motivo").replace(/\r\n?/g, "\n").trim();
    const erroDoMotivo = {
      [qual === "nao_orcar" ? "erroMotivoNaoOrcar" : "erroMotivoCancelar"]: ERRO_DO_MOTIVO,
    };
    const digitado = { [qual === "nao_orcar" ? "motivoNaoOrcar" : "motivoCancelar"]: motivo };
    if (motivo.length > MOTIVO_CANCELAMENTO_MAX) {
      return desenharDetalhe(req, reply, o, { status: 400, ...digitado, ...erroDoMotivo });
    }
    const r =
      qual === "nao_orcar"
        ? await obter().naoOrcar(empresaId, o.id, sessao.contaId, motivo === "" ? null : motivo)
        : await obter().cancelarOrcamento(
            empresaId,
            o.id,
            sessao.contaId,
            motivo === "" ? null : motivo,
          );
    if (r.ok) {
      const chave: ChaveMensagem =
        qual === "cancelar" ? "cancelado" : r.entregue ? "nao_orcado" : "nao_orcado_sem_conversa";
      return reply.redirect(`${BASE}/${o.id}?msg=${chave}`, 303);
    }
    switch (r.motivo) {
      case "ja_decidido":
        return reply.redirect(`${BASE}/${o.id}?msg=ja_decidido`, 303);
      case "nao_encontrado":
        return naoAchou(reply);
      case "dado_invalido":
        return desenharDetalhe(req, reply, o, { status: 400, ...digitado, ...erroDoMotivo });
      default: {
        const _exaustivo: never = r.motivo;
        return _exaustivo;
      }
    }
  }

  app.post<{ Params: { id: string } }>(`${BASE}/:id/nao-orcar`, guarda, (req, reply) =>
    decidir(req, reply, "nao_orcar"),
  );
  app.post<{ Params: { id: string } }>(`${BASE}/:id/cancelar`, guarda, (req, reply) =>
    decidir(req, reply, "cancelar"),
  );

  // -------------------------------------------------------------------------------------------
  // A foto (só a imagem, nunca texto)
  // -------------------------------------------------------------------------------------------

  app.get<{ Params: { id: string; fotoId: string } }>(
    `${BASE}/:id/fotos/:fotoId`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const orcamentoId = lerUuid(req.params.id);
      const fotoId = lerUuid(req.params.fotoId);
      if (orcamentoId === null || fotoId === null) {
        return naoEncontrada(reply, "Foto não encontrada", "Esta foto não foi encontrada.");
      }
      let foto: Awaited<ReturnType<OrcamentosPainel["lerFoto"]>>;
      try {
        foto = await obter().lerFoto(empresaId, orcamentoId, fotoId);
      } catch (erro) {
        if (erro instanceof ErroOrcamentosPainel && erro.codigo === "dado_ilegivel") {
          foto = null;
        } else {
          throw erro;
        }
      }
      if (foto === null) {
        return naoEncontrada(reply, "Foto não encontrada", "Esta foto não foi encontrada.");
      }
      // O tipo é o guardado (conferido pelo conteúdo no envio). Nada de cache, nada de script, e o
      // navegador não tenta adivinhar outro tipo.
      return reply
        .code(200)
        .header("content-type", foto.tipoMime)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("content-disposition", "inline")
        .send(foto.bytes);
    },
  );

  // -------------------------------------------------------------------------------------------
  // Regras
  // -------------------------------------------------------------------------------------------

  interface ErrosDaEmpresa {
    readonly desconto?: string;
    readonly limite?: string;
    readonly validade?: string;
  }
  interface DigitadoDaEmpresa {
    readonly desconto: string;
    readonly limite: string;
    readonly validade: string;
  }
  interface ErrosDoServico {
    readonly servicoId: string;
    readonly tipo?: string;
    readonly desconto?: string;
    readonly perguntas?: string;
    readonly digitado: {
      readonly tipoPreco: string;
      readonly desconto: string;
      readonly perguntas: string;
    };
  }
  interface EstadoDasRegras {
    readonly status?: number;
    readonly ok?: ChaveRegras;
    readonly okServicoId?: string;
    readonly empresa?: { readonly erros: ErrosDaEmpresa; readonly digitado: DigitadoDaEmpresa };
    readonly servico?: ErrosDoServico;
  }

  const textoDoLimite = (r: RegrasDeOrcamento): string =>
    r.limiteDonoCentavos === null ? "" : formatarReais(r.limiteDonoCentavos).replace("R$ ", "");

  async function desenharRegras(
    req: FastifyRequest,
    reply: FastifyReply,
    e: EstadoDasRegras,
  ): Promise<FastifyReply> {
    const empresaId = empresaDaConfiguracao(req);
    const [regras, servicos] = await Promise.all([
      obter().lerRegras(empresaId),
      servicosComRegras(empresaId),
    ]);
    const dig: DigitadoDaEmpresa = e.empresa?.digitado ?? {
      desconto: String(regras.descontoMaximoPct),
      limite: textoDoLimite(regras),
      validade: String(regras.validadeDias),
    };
    const erros = e.empresa?.erros ?? {};
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Regras de orçamento e desconto",
      sobretitulo: "Orçamentos",
      largura: "larga",
      conteudo: (csrf) => html`${e.ok === "regras" ? avisoOk(MENSAGENS_DAS_REGRAS.regras) : ""}
<div class="ax-aviso" role="note"><p>${TEXTO_REGRAS_1}</p><p>${TEXTO_REGRAS_2}</p><p>${TEXTO_REGRAS_3}</p></div>
<section class="ax-cartao pn-bloco">
<h2>Regras da empresa</h2>
${formulario({
  acao: `${BASE}/regras`,
  csrf,
  filhos: html`${campoTexto({ nome: "desconto", rotulo: "Desconto máximo (%)", valor: dig.desconto, numerico: true, modo: "numeric", ajuda: "A secretária só dá desconto até este número, na hora. Acima disso, o pedido vem para você. Com 0, ela não dá desconto.", ...(erros.desconto ? { erro: erros.desconto } : {}) })}
${campoTexto({ nome: "limite", rotulo: "Valor que sempre passa por você (R$)", valor: dig.limite, numerico: true, modo: "decimal", obrigatorio: false, ajuda: "Se o valor com desconto passar deste número, o pedido vem para você, mesmo dentro do desconto máximo. Deixe em branco para não ter limite.", ...(erros.limite ? { erro: erros.limite } : {}) })}
${campoTexto({ nome: "validade", rotulo: "Validade padrão (dias)", valor: dig.validade, numerico: true, modo: "numeric", ajuda: `Aparece já preenchida quando você aprova um orçamento. De ${VALIDADE_DIAS_MIN} a ${VALIDADE_DIAS_MAX} dias.`, ...(erros.validade ? { erro: erros.validade } : {}) })}
${botao("Guardar regras da empresa")}`,
})}
</section>
<section class="ax-cartao pn-bloco">
<h2>Regras por serviço</h2>
${servicos.length === 0 ? html`<p class="ax-nota">Você ainda não tem serviços ativos. Cadastre em <a href="/painel/servicos">Serviços</a>.</p>` : ""}
${servicos.map((s) => formularioDoServico(s, csrf, regras, e))}
</section>
<p class="pn-links"><a href="${BASE}">Voltar para os orçamentos</a></p>`,
    });
  }

  function formularioDoServico(
    s: ServicoComRegras,
    csrf: string,
    regras: RegrasDeOrcamento,
    e: EstadoDasRegras,
  ): HtmlSeguro {
    const comErro = e.servico?.servicoId === s.id ? e.servico : undefined;
    const tipo = comErro?.digitado.tipoPreco ?? s.tipoPreco;
    const desconto =
      comErro?.digitado.desconto ??
      (s.descontoMaximoPct === null ? "" : String(s.descontoMaximoPct));
    const perguntas = comErro?.digitado.perguntas ?? s.perguntas.join("\n");
    return html`<div class="pn-orc-servico" id="s-${s.id}">
<h3>${s.nome} <span class="ax-nota">(tabela: ${formatarReais(s.precoCentavos)})</span></h3>
${(e.ok === "servico" || e.ok === "servico_sem_cobranca") && e.okServicoId === s.id ? avisoOk(MENSAGENS_DAS_REGRAS[e.ok]) : ""}
${formulario({
  acao: `${BASE}/regras/servico/${s.id}`,
  csrf,
  filhos: html`${campoSelecao({ nome: "tipo_preco", rotulo: "Como este serviço é cobrado", opcoes: TIPOS_PRECO.map((t) => ({ valor: t, texto: ROTULO_TIPO_PRECO[t] })), selecionado: tipo, ...(comErro?.tipo ? { erro: comErro.tipo } : {}) })}
${campoTexto({ nome: "desconto", rotulo: `Desconto máximo deste serviço (%)`, valor: desconto, numerico: true, modo: "numeric", obrigatorio: false, ajuda: `Em branco: usa o da empresa (${regras.descontoMaximoPct} %).`, ...(comErro?.desconto ? { erro: comErro.desconto } : {}) })}
${campoAreaTexto({ nome: "perguntas", rotulo: "Perguntas que a secretária faz antes de pedir o orçamento", valor: perguntas, linhas: 4, ajuda: `Uma por linha, até ${PERGUNTAS_POR_SERVICO_MAX}. Exemplo: Qual a cor desejada?`, ...(comErro?.perguntas ? { erro: comErro.perguntas } : {}) })}
${botao("Guardar este serviço", "linha")}`,
})}
</div>`;
  }

  app.get<{ Querystring: { ok?: unknown; s?: unknown } }>(
    `${BASE}/regras`,
    guarda,
    async (req, reply) => {
      const okServicoId = lerUuid(req.query.s);
      return desenharRegras(req, reply, {
        ...(ehChaveRegras(req.query.ok) ? { ok: req.query.ok } : {}),
        ...(okServicoId === null ? {} : { okServicoId }),
      });
    },
  );

  app.post(`${BASE}/regras`, guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const digitado: DigitadoDaEmpresa = {
      desconto: textoDoCorpo(req.body, "desconto").trim(),
      limite: textoDoCorpo(req.body, "limite").trim(),
      validade: textoDoCorpo(req.body, "validade").trim(),
    };
    const descontoMaximoPct = /^\d{1,3}$/.test(digitado.desconto)
      ? lerDescontoMaximo(Number(digitado.desconto))
      : null;
    const validadeDias = /^\d{1,3}$/.test(digitado.validade)
      ? lerValidadeDias(Number(digitado.validade))
      : null;
    // Limite: em branco = sem limite; senão, um valor em reais lido sem ponto flutuante.
    let limiteDonoCentavos: number | null = null;
    let erroLimite: string | undefined;
    if (digitado.limite !== "") {
      const p = lerPreco(digitado.limite);
      if (p.ok) {
        limiteDonoCentavos = p.centavos;
      } else {
        erroLimite = ERRO_DO_PRECO[p.motivo];
      }
    }
    if (descontoMaximoPct === null || validadeDias === null || erroLimite !== undefined) {
      return desenharRegras(req, reply, {
        status: 400,
        empresa: {
          digitado,
          erros: {
            ...(descontoMaximoPct === null ? { desconto: ERRO_DO_DESCONTO } : {}),
            ...(erroLimite === undefined ? {} : { limite: erroLimite }),
            ...(validadeDias === null ? { validade: ERRO_DA_VALIDADE } : {}),
          },
        },
      });
    }
    const r = await obter().salvarRegras(empresaId, sessao.contaId, {
      descontoMaximoPct,
      limiteDonoCentavos,
      validadeDias,
    });
    if (r.ok) {
      return reply.redirect(`${BASE}/regras?ok=regras`, 303);
    }
    const campo = {
      desconto_maximo_pct: { desconto: ERRO_DO_DESCONTO },
      limite_dono_centavos: { limite: "Informe um valor válido, em reais." },
      validade_dias: { validade: ERRO_DA_VALIDADE },
    }[r.campo];
    return desenharRegras(req, reply, { status: 400, empresa: { digitado, erros: campo } });
  });

  app.post<{ Params: { servicoId: string } }>(
    `${BASE}/regras/servico/:servicoId`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const servicoId = lerUuid(req.params.servicoId);
      if (servicoId === null) {
        return naoEncontrada(
          reply,
          "Serviço não encontrado",
          "Este serviço não foi encontrado na sua empresa.",
        );
      }
      // O serviço tem de ser desta empresa E estar ativo (a tela só lista os ativos): vale com dado
      // válido ou não, para outra empresa, serviço inativo e id que não existe darem o mesmo 404.
      const ativo = (await servicosComRegras(empresaId)).some((s) => s.id === servicoId);
      if (!ativo) {
        return naoEncontrada(
          reply,
          "Serviço não encontrado",
          "Este serviço não foi encontrado na sua empresa.",
        );
      }
      const tipoTexto = textoDoCorpo(req.body, "tipo_preco");
      const descontoTexto = textoDoCorpo(req.body, "desconto").trim();
      const perguntasTexto = textoDoCorpo(req.body, "perguntas").replace(/\r\n?/g, "\n");
      const digitado = { tipoPreco: tipoTexto, desconto: descontoTexto, perguntas: perguntasTexto };

      const tipoPreco = ehUmDe(TIPOS_PRECO, tipoTexto) ? tipoTexto : null;
      let descontoMaximoPct: number | null = null;
      let erroDesconto: string | undefined;
      if (descontoTexto !== "") {
        descontoMaximoPct = /^\d{1,3}$/.test(descontoTexto)
          ? lerDescontoMaximo(Number(descontoTexto))
          : null;
        if (descontoMaximoPct === null) {
          erroDesconto = ERRO_DO_DESCONTO;
        }
      }
      const perguntas = lerPerguntas(perguntasTexto.split("\n").map((l) => l.trim()));
      if (tipoPreco === null || erroDesconto !== undefined || perguntas === null) {
        return desenharRegras(req, reply, {
          status: 400,
          servico: {
            servicoId,
            digitado,
            ...(erroDesconto === undefined ? {} : { desconto: erroDesconto }),
            ...(perguntas === null ? { perguntas: ERRO_DAS_PERGUNTAS } : {}),
            ...(tipoPreco === null ? { tipo: ERRO_DO_TIPO } : {}),
          },
        });
      }
      const r = await obter().salvarRegrasDoServico(empresaId, sessao.contaId, servicoId, {
        tipoPreco,
        descontoMaximoPct,
        perguntas,
      });
      if (r.ok) {
        const chave = r.cobrancaDesligada ? "servico_sem_cobranca" : "servico";
        return reply.redirect(`${BASE}/regras?ok=${chave}&s=${servicoId}#s-${servicoId}`, 303);
      }
      if (r.motivo === "nao_encontrado") {
        return naoEncontrada(
          reply,
          "Serviço não encontrado",
          "Este serviço não foi encontrado na sua empresa.",
        );
      }
      return desenharRegras(req, reply, {
        status: 400,
        servico: {
          servicoId,
          digitado,
          ...(r.motivo === "desconto_maximo" ? { desconto: ERRO_DO_DESCONTO } : {}),
          ...(r.motivo === "perguntas" ? { perguntas: ERRO_DAS_PERGUNTAS } : {}),
          ...(r.motivo === "tipo_preco" ? { tipo: ERRO_DO_TIPO } : {}),
        },
      });
    },
  );
}
