import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lerEmpresa } from "../../db/configuracao.ts";
import {
  dispensarPergunta,
  type ModoDaResposta,
  mudarPeloPainel,
  type PerguntaPorId,
  perguntaPorId,
  perguntasEsperando,
  type RespostaComSituacao,
  type RespostaGuardada,
  responderPeloPainel,
  respostaPorId,
  respostasAtivas,
  todasAsRespostas,
} from "../../db/respostas.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  RESPOSTA_PERGUNTA_MAX,
  RESPOSTA_TEXTO_MAX,
  RESPOSTAS_TOTAL_MAX,
  type TextoDaResposta,
  textoParaCliente,
} from "../../dominio/respostas.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { conferirResposta } from "../../modo-dono/conferir-resposta.ts";
import { type Erros, textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  campoAreaTexto,
  campoSelecao,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import { entregarPagina, naoEncontrada } from "../secretaria-comum.ts";
import { formatarDiaHora } from "./agenda.ts";

/** Textos fixos (constantes, para os testes importarem). */
export const TEXTO_PERGUNTAS_VAZIA = "Nenhuma pergunta esperando.";
export const TEXTO_RESPOSTAS_VAZIA = "Nenhuma resposta guardada até agora.";
export const NOTA_RESPOSTAS =
  "Estas respostas vão em toda conversa. Preço não entra aqui: ele fica na tabela de serviços.";
export const NOTA_JANELA_FECHADA_NA_LISTA =
  "O cliente não vai receber: já passaram 24 horas da última mensagem dele.";
export const NOTA_JANELA_FECHADA_NA_PERGUNTA =
  "O cliente não vai receber: já passaram 24 horas da última mensagem dele. Posso guardar para os próximos.";
export const NOTA_BOTOES = "O texto só sai depois que você apertar um dos botões.";
export const TEXTO_INDISPONIVEL = "Não consigo ler esta pergunta.";
export const TEXTO_DECIDIDA =
  "Essa pergunta já foi respondida ou dispensada. Nada foi enviado de novo.";
export const TEXTO_LISTA_CHEIA =
  "A lista de respostas está cheia (4.000 letras). Desative uma antes de guardar outra. Nada foi enviado.";
export const TEXTO_LISTA_CHEIA_REATIVAR =
  "A lista de respostas está cheia (4.000 letras). Desative outra antes de reativar esta.";
export const NOTA_DISPENSAR = "Dispensar não avisa o cliente.";
export const NOTA_TROCAR = "Se escolher uma, a pergunta e a resposta antigas saem e ficam estas.";
export const TEXTO_SO_DESTA_VEZ_SEM_JANELA =
  "Não deu para enviar: já passaram 24 horas da última mensagem do cliente. A pergunta continua na lista.";
export const TEXTO_MUDOU = "Essa resposta mudou enquanto você escrevia. Confira e tente de novo.";
export const TEXTO_DESATIVADA_NA_TROCA =
  "A resposta que você ia trocar foi desativada. Escolha outra ou guarde como nova.";
export const TEXTO_MUDOU_NA_LISTA =
  "Essa resposta mudou enquanto você olhava. Confira e tente de novo.";
export const TEXTO_NAO_USO = "Não consigo usar esse texto. Escreva de outro jeito.";
export const TEXTO_DESATIVADA_ANTES_DE_EDITAR = "Reative a resposta antes de editar.";
export const TEXTO_SALVA = "Resposta salva. As conversas abertas ficam sabendo.";
export const TEXTO_DESATIVADA =
  "Resposta desativada. Se perguntarem, a secretária volta a consultar você.";
export const TEXTO_REATIVADA = "Resposta reativada.";
export const TEXTO_DISPENSADA = "Pergunta dispensada. O cliente não recebeu nada.";
export const TEXTO_ENVIADA_GUARDADA =
  "Pronto. O cliente recebeu a resposta, e eu vou responder assim sempre.";
export const TEXTO_GUARDADA =
  "Guardei a resposta. O cliente não recebeu, porque já passaram 24 horas da última mensagem dele.";
export const TEXTO_ENVIADA = "Pronto. O cliente recebeu a resposta. Não guardei para os próximos.";
export const TEXTO_PEDIDO_INVALIDO = "Esse pedido não é válido. Abra a pergunta de novo.";

/** Mensagens que outras telas mandam pela URL: chave fixa, nunca texto livre. */
const OK_DA_URL = {
  enviada_guardada: TEXTO_ENVIADA_GUARDADA,
  guardada: TEXTO_GUARDADA,
  enviada: TEXTO_ENVIADA,
  dispensada: TEXTO_DISPENSADA,
  salva: TEXTO_SALVA,
  desativada: TEXTO_DESATIVADA,
  reativada: TEXTO_REATIVADA,
} as const satisfies Record<string, string>;

const AVISO_DA_URL = {
  ja_decidida: TEXTO_DECIDIDA,
  desativada: TEXTO_DESATIVADA_ANTES_DE_EDITAR,
  lista_cheia: TEXTO_LISTA_CHEIA,
  lista_cheia_reativar: TEXTO_LISTA_CHEIA_REATIVAR,
  mudou: TEXTO_MUDOU_NA_LISTA,
} as const satisfies Record<string, string>;

const URL_RESPOSTAS = "/painel/secretaria/respostas";
const FUSO_PADRAO = "America/Sao_Paulo";

function textoDaChave(mapa: Readonly<Record<string, string>>, chave: unknown): string | undefined {
  return typeof chave === "string" && Object.hasOwn(mapa, chave) ? mapa[chave] : undefined;
}

/** Quebras de linha e espaços repetidos viram um espaço, e as pontas saem (a pergunta cabe numa linha). */
function umaLinha(texto: string): string {
  return texto.replace(/\s+/gu, " ").trim();
}

async function fusoDaEmpresa(empresaId: EmpresaId): Promise<string> {
  return (await lerEmpresa(empresaId))?.fusoHorario ?? FUSO_PADRAO;
}

/** Hash curto do par (pergunta, texto): a versão que o formulário leva de volta (sha256 em hex). */
function digestoDaResposta(pergunta: string, texto: string): string {
  return createHash("sha256")
    .update(JSON.stringify([pergunta, texto]), "utf8")
    .digest("hex")
    .slice(0, 12);
}

/** `<uuid>.<12 caracteres do hash>`: o valor de cada opção de "Trocar" e do campo `versao`. */
function versaoDaResposta(r: TextoDaResposta & { readonly id: string }): string {
  return `${r.id}.${digestoDaResposta(r.pergunta, r.texto)}`;
}

/**
 * A resposta que a versão descreve, se ainda existe, está ativa e o hash confere. `null` = mudou
 * (ou não existe, ou é de outra empresa): quem chama responde 400 com `TEXTO_MUDOU`.
 */
async function respostaDaVersao(
  empresaId: EmpresaId,
  versao: string,
): Promise<RespostaComSituacao | null> {
  const m = /^([^.]+)\.([0-9a-f]{12})$/.exec(versao);
  if (m === null) {
    return null;
  }
  const id = lerUuid(m[1] ?? "");
  if (id === null) {
    return null;
  }
  const r = await respostaPorId(empresaId, id);
  if (r === null || !r.ativa || digestoDaResposta(r.pergunta, r.texto) !== m[2]) {
    return null;
  }
  return r;
}

/** O texto de uma opção de "Trocar": "Pergunta: resposta", com quebras viradas em espaço e até 80 letras. */
function rotuloDaOpcao(r: RespostaGuardada): string {
  const letras = [...`${r.pergunta}: ${r.texto}`.replace(/\s+/gu, " ")];
  return letras.length > 80 ? `${letras.slice(0, 79).join("")}…` : letras.join("");
}

function itemDaPergunta(
  p: { id: string; pergunta: string; criadaEm: Date; janelaAberta: boolean; teste: boolean },
  csrf: string,
  fuso: string,
): HtmlSeguro {
  return html`<li class="pn-aviso">
<p class="pn-aviso-motivo"><strong>“${p.pergunta}”</strong> <span class="ax-nota">${formatarDiaHora(p.criadaEm, fuso)}</span>${p.teste ? html` <span class="ax-selo vazado">teste</span>` : ""}</p>
${p.janelaAberta ? "" : html`<p class="ax-nota">${NOTA_JANELA_FECHADA_NA_LISTA}</p>`}
<div class="pn-fin-acoes"><a class="ax-botao" href="${URL_RESPOSTAS}/perguntas/${p.id}">Responder</a>${formulario({ acao: `${URL_RESPOSTAS}/perguntas/${p.id}/dispensar`, csrf, filhos: botao("Dispensar", "linha") })}<span class="ax-nota">${NOTA_DISPENSAR}</span></div>
</li>`;
}

function itemDaResposta(r: RespostaComSituacao, csrf: string): HtmlSeguro {
  const base = `${URL_RESPOSTAS}/${r.id}`;
  return html`<li class="pn-aviso">
<p><strong>“${r.pergunta}”</strong>${r.ativa ? "" : html` <span class="ax-selo vazado">desativada</span>`}</p>
<p class="pn-quebra">${r.texto}</p>
<div class="pn-fin-acoes">${r.ativa ? html`<a class="ax-botao linha" href="${base}/editar">Editar</a>${formulario({ acao: `${base}/desativar`, csrf, filhos: botao("Desativar", "linha") })}` : formulario({ acao: `${base}/reativar`, csrf, filhos: botao("Reativar", "linha") })}</div>
</li>`;
}

/**
 * Perguntas e respostas da secretária (fatia 2.1c-3, PR B): a lista, responder uma pergunta, editar,
 * desativar e reativar uma resposta. Tudo passa por `exigirConfigurador` (dono ou administrador
 * atuando; funcionário 403). A empresa e a conta vêm SEMPRE da sessão; quem grava é a camada de banco
 * (`src/db/respostas.ts`), e o texto passa por `conferirResposta` antes de qualquer escrita.
 */
export function registrarSecretariaRespostas(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  const naoAchouPergunta = (reply: FastifyReply): FastifyReply =>
    naoEncontrada(
      reply,
      "Pergunta não encontrada",
      "Esta pergunta não foi encontrada na sua empresa.",
    );
  const naoAchouResposta = (reply: FastifyReply): FastifyReply =>
    naoEncontrada(
      reply,
      "Resposta não encontrada",
      "Esta resposta não foi encontrada na sua empresa.",
    );
  const pedidoInvalido = (reply: FastifyReply): FastifyReply =>
    reply
      .code(400)
      .type("text/html; charset=utf-8")
      .send(paginaErro(400, "Pedido inválido", TEXTO_PEDIDO_INVALIDO));

  // -------------------------------------------------------------------------------------------
  // Lista
  // -------------------------------------------------------------------------------------------

  app.get<{ Querystring: { ok?: unknown; aviso?: unknown } }>(
    URL_RESPOSTAS,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const [perguntas, guardadas, fuso] = await Promise.all([
        perguntasEsperando(empresaId),
        todasAsRespostas(empresaId),
        fusoDaEmpresa(empresaId),
      ]);
      const ok = textoDaChave(OK_DA_URL, req.query.ok);
      const aviso = textoDaChave(AVISO_DA_URL, req.query.aviso);
      return entregarPagina(req, reply, {
        titulo: "Perguntas e respostas",
        largura: "larga",
        conteudo: (
          csrf,
        ) => html`<div class="pn-pagina">${ok === undefined ? "" : avisoOk(ok)}${aviso === undefined ? "" : avisoErro(aviso)}
<section class="ax-cartao pn-bloco">
<h2>Perguntas esperando você</h2>
${
  perguntas.length === 0
    ? html`<p class="ax-nota">${TEXTO_PERGUNTAS_VAZIA}</p>`
    : html`<ul class="pn-avisos">${perguntas.map((p) => itemDaPergunta(p, csrf, fuso))}</ul>`
}
</section>
<section class="ax-cartao pn-bloco">
<h2>Respostas guardadas</h2>
<p class="ax-intro">${NOTA_RESPOSTAS}</p>
<p class="ax-nota">Você usou ${guardadas.usadas.toLocaleString("pt-BR")} de ${RESPOSTAS_TOTAL_MAX.toLocaleString("pt-BR")} letras.</p>
${
  guardadas.respostas.length === 0
    ? html`<p class="ax-nota">${TEXTO_RESPOSTAS_VAZIA}</p>`
    : html`<ul class="pn-avisos">${guardadas.respostas.map((r) => itemDaResposta(r, csrf))}</ul>`
}
</section>
<p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/avisos">Avisos</a></p></div>`,
      });
    },
  );

  // -------------------------------------------------------------------------------------------
  // Responder uma pergunta
  // -------------------------------------------------------------------------------------------

  interface ValoresDaPergunta {
    readonly resposta: string;
    readonly pergunta_guardada: string;
    readonly substitui: string;
  }

  async function paginaDaPergunta(
    req: FastifyRequest,
    reply: FastifyReply,
    empresaId: EmpresaId,
    p: PerguntaPorId,
    e: {
      readonly status?: number;
      readonly valores: ValoresDaPergunta;
      readonly erros?: Erros;
      readonly aviso?: string;
    },
  ): Promise<FastifyReply> {
    const [ativas, fuso] = await Promise.all([
      respostasAtivas(empresaId),
      fusoDaEmpresa(empresaId),
    ]);
    const erros = e.erros ?? {};
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Responder pergunta",
      largura: "larga",
      conteudo: (
        csrf,
      ) => html`<div class="pn-pagina">${e.aviso === undefined ? "" : avisoErro(e.aviso)}
<section class="ax-cartao pn-bloco">
<p class="ax-intro"><strong>${p.legivel ? html`“${p.pergunta}”` : TEXTO_INDISPONIVEL}</strong></p>
<p class="ax-nota">${formatarDiaHora(p.criadaEm, fuso)}${p.teste ? html` <span class="ax-selo vazado">teste</span>` : ""}</p>
${
  p.legivel
    ? html`${formulario({
        acao: `${URL_RESPOSTAS}/perguntas/${p.id}`,
        csrf,
        filhos: html`${campoAreaTexto({ nome: "resposta", rotulo: "O que respondo?", valor: e.valores.resposta, obrigatorio: true, maximo: RESPOSTA_TEXTO_MAX, linhas: 6, ...(erros.resposta ? { erro: erros.resposta } : {}) })}
${campoAreaTexto({ nome: "pergunta_guardada", rotulo: "Guardar para a pergunta", valor: e.valores.pergunta_guardada, obrigatorio: true, maximo: RESPOSTA_PERGUNTA_MAX, linhas: 2, ajuda: "Escreva de um jeito que sirva para qualquer cliente.", ...(erros.pergunta_guardada ? { erro: erros.pergunta_guardada } : {}) })}
${campoSelecao({ nome: "substitui", rotulo: "Trocar uma resposta que já existe", opcoes: [{ valor: "", texto: "Não, é uma resposta nova" }, ...ativas.map((r) => ({ valor: versaoDaResposta(r), texto: rotuloDaOpcao(r) }))], selecionado: e.valores.substitui, obrigatorio: false, ajuda: NOTA_TROCAR })}
${
  p.janelaAberta
    ? html`<p class="ax-nota">O cliente vai receber:</p>
<p class="ax-nota pn-quebra">${textoParaCliente(p.pergunta, "[a sua resposta]")}</p>`
    : html`<p class="ax-nota">${NOTA_JANELA_FECHADA_NA_PERGUNTA}</p>`
}
<p class="ax-nota">${NOTA_BOTOES}</p>
${botao(p.janelaAberta ? "Enviar e guardar" : "Guardar", "principal", { nome: "modo", valor: "guardar" })}
${p.janelaAberta ? botao("Só desta vez", "linha", { nome: "modo", valor: "so_desta_vez" }) : ""}`,
      })}`
    : html`<p class="ax-nota">${TEXTO_INDISPONIVEL}</p>
${formulario({ acao: `${URL_RESPOSTAS}/perguntas/${p.id}/dispensar`, csrf, filhos: botao("Dispensar", "linha") })}`
}
</section>
<p class="pn-links"><a href="${URL_RESPOSTAS}">Voltar às perguntas e respostas</a></p></div>`,
    });
  }

  /**
   * A volta com a versão velha de "Trocar" (400): a página seleciona a opção ATUAL do mesmo id, se a
   * resposta ainda está ativa. Se não está, o aviso muda e "Trocar" volta a "resposta nova". Sem isso
   * a opção velha sumia da lista, o navegador mostrava "Não, é uma resposta nova" e o segundo envio
   * criava outra resposta em silêncio.
   */
  async function voltaDaTroca(
    empresaId: EmpresaId,
    valores: ValoresDaPergunta,
    aviso: string,
  ): Promise<{ readonly valores: ValoresDaPergunta; readonly aviso: string }> {
    const m = /^([^.]+)\.[0-9a-f]{12}$/.exec(valores.substitui);
    const id = m === null ? null : lerUuid(m[1] ?? "");
    const achada = id === null ? null : await respostaPorId(empresaId, id);
    if (achada === null) {
      return { valores: { ...valores, substitui: "" }, aviso };
    }
    if (!achada.ativa) {
      return {
        valores: { ...valores, substitui: "" },
        aviso: TEXTO_DESATIVADA_NA_TROCA,
      };
    }
    return { valores: { ...valores, substitui: versaoDaResposta(achada) }, aviso };
  }

  app.get<{ Params: { id: string } }>(
    `${URL_RESPOSTAS}/perguntas/:id`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const p = await perguntaPorId(empresaId, req.params.id);
      if (p === null) {
        return naoAchouPergunta(reply);
      }
      if (p.estado !== "esperando") {
        return reply.redirect(`${URL_RESPOSTAS}?aviso=ja_decidida`, 303);
      }
      return paginaDaPergunta(req, reply, empresaId, p, {
        valores: { resposta: "", pergunta_guardada: p.pergunta, substitui: "" },
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    `${URL_RESPOSTAS}/perguntas/:id`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const p = await perguntaPorId(empresaId, req.params.id);
      if (p === null) {
        return naoAchouPergunta(reply);
      }
      const modoBruto = textoDoCorpo(req.body, "modo");
      if (modoBruto !== "guardar" && modoBruto !== "so_desta_vez") {
        return pedidoInvalido(reply);
      }
      const modo: ModoDaResposta = modoBruto;
      if (p.estado !== "esperando") {
        return reply.redirect(`${URL_RESPOSTAS}?aviso=ja_decidida`, 303);
      }
      const valores: ValoresDaPergunta = {
        resposta: textoDoCorpo(req.body, "resposta"),
        pergunta_guardada: umaLinha(textoDoCorpo(req.body, "pergunta_guardada")),
        substitui: textoDoCorpo(req.body, "substitui"),
      };
      if (!p.legivel) {
        return paginaDaPergunta(req, reply, empresaId, p, {
          status: 400,
          valores,
          aviso: TEXTO_INDISPONIVEL,
        });
      }
      // Confere ANTES de gravar (R17): o texto, e a pergunta guardada só quando vai guardar.
      const conferido = conferirResposta({
        texto: valores.resposta,
        perguntaOriginal: p.pergunta,
        perguntaGuardada: modo === "guardar" ? valores.pergunta_guardada : null,
      });
      if (!conferido.ok) {
        return paginaDaPergunta(req, reply, empresaId, p, {
          status: 400,
          valores,
          erros: {
            [conferido.campo === "texto" ? "resposta" : "pergunta_guardada"]: conferido.frase,
          },
        });
      }
      // "Trocar" só existe ao guardar. A versão da opção tem de ser a que está no banco agora.
      let substitui: { readonly id: string; readonly antes: TextoDaResposta } | null = null;
      if (modo === "guardar" && valores.substitui !== "") {
        const alvo = await respostaDaVersao(empresaId, valores.substitui);
        if (alvo === null) {
          const volta = await voltaDaTroca(empresaId, valores, TEXTO_MUDOU);
          return paginaDaPergunta(req, reply, empresaId, p, {
            status: 400,
            valores: volta.valores,
            aviso: volta.aviso,
          });
        }
        substitui = { id: alvo.id, antes: { pergunta: alvo.pergunta, texto: alvo.texto } };
      }
      const r = await responderPeloPainel({
        empresaId,
        conta: sessao.contaId,
        perguntaId: p.id,
        texto: conferido.texto,
        perguntaGuardada: conferido.perguntaGuardada ?? "",
        modo,
        substitui,
      });
      if (r.ok) {
        const chave =
          r.respostaId === null ? "enviada" : r.entregue ? "enviada_guardada" : "guardada";
        return reply.redirect(`${URL_RESPOSTAS}?ok=${chave}`, 303);
      }
      switch (r.motivo) {
        case "ja_decidido":
          return reply.redirect(`${URL_RESPOSTAS}?aviso=ja_decidida`, 303);
        case "nao_encontrado":
          return naoAchouPergunta(reply);
        case "janela_fechada":
          return paginaDaPergunta(req, reply, empresaId, p, {
            status: 400,
            valores,
            aviso: TEXTO_SO_DESTA_VEZ_SEM_JANELA,
          });
        case "lista_cheia":
          return paginaDaPergunta(req, reply, empresaId, p, {
            status: 400,
            valores,
            aviso: TEXTO_LISTA_CHEIA,
          });
        case "ja_alterado": {
          const volta = await voltaDaTroca(empresaId, valores, TEXTO_MUDOU);
          return paginaDaPergunta(req, reply, empresaId, p, {
            status: 400,
            valores: volta.valores,
            aviso: volta.aviso,
          });
        }
        case "dado_invalido":
          return paginaDaPergunta(req, reply, empresaId, p, {
            status: 400,
            valores,
            aviso: TEXTO_NAO_USO,
          });
        default: {
          const _exaustivo: never = r.motivo;
          return _exaustivo;
        }
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    `${URL_RESPOSTAS}/perguntas/:id/dispensar`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const r = await dispensarPergunta(empresaId, req.params.id, sessao.contaId);
      if (r.ok) {
        return reply.redirect(`${URL_RESPOSTAS}?ok=dispensada`, 303);
      }
      if (r.motivo === "ja_decidido") {
        return reply.redirect(`${URL_RESPOSTAS}?aviso=ja_decidida`, 303);
      }
      return naoAchouPergunta(reply);
    },
  );

  // -------------------------------------------------------------------------------------------
  // Editar uma resposta
  // -------------------------------------------------------------------------------------------

  interface ValoresDaEdicao {
    readonly pergunta: string;
    readonly resposta: string;
  }

  async function paginaDaEdicao(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      readonly status?: number;
      readonly id: string;
      readonly valores: ValoresDaEdicao;
      readonly versao: string;
      readonly erros?: Erros;
      readonly aviso?: string;
    },
  ): Promise<FastifyReply> {
    const erros = e.erros ?? {};
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Editar resposta",
      largura: "larga",
      conteudo: (
        csrf,
      ) => html`<div class="pn-pagina">${e.aviso === undefined ? "" : avisoErro(e.aviso)}
<section class="ax-cartao pn-bloco">
${formulario({
  acao: `${URL_RESPOSTAS}/${e.id}/editar`,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "pergunta", rotulo: "Pergunta", valor: e.valores.pergunta, obrigatorio: true, maximo: RESPOSTA_PERGUNTA_MAX, linhas: 2, ...(erros.pergunta ? { erro: erros.pergunta } : {}) })}
${campoAreaTexto({ nome: "resposta", rotulo: "Resposta", valor: e.valores.resposta, obrigatorio: true, maximo: RESPOSTA_TEXTO_MAX, linhas: 6, ...(erros.resposta ? { erro: erros.resposta } : {}) })}
<input type="hidden" name="versao" value="${e.versao}">
${botao("Salvar")}`,
})}
</section>
<p class="pn-links"><a href="${URL_RESPOSTAS}">Voltar às perguntas e respostas</a></p></div>`,
    });
  }

  app.get<{ Params: { id: string } }>(`${URL_RESPOSTAS}/:id/editar`, guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const r = await respostaPorId(empresaId, req.params.id);
    if (r === null) {
      return naoAchouResposta(reply);
    }
    if (!r.ativa) {
      return reply.redirect(`${URL_RESPOSTAS}?aviso=desativada`, 303);
    }
    return paginaDaEdicao(req, reply, {
      id: r.id,
      valores: { pergunta: r.pergunta, resposta: r.texto },
      versao: versaoDaResposta(r),
    });
  });

  app.post<{ Params: { id: string } }>(
    `${URL_RESPOSTAS}/:id/editar`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const r = await respostaPorId(empresaId, req.params.id);
      if (r === null) {
        return naoAchouResposta(reply);
      }
      if (!r.ativa) {
        return reply.redirect(`${URL_RESPOSTAS}?aviso=desativada`, 303);
      }
      const digitado: ValoresDaEdicao = {
        pergunta: umaLinha(textoDoCorpo(req.body, "pergunta")),
        resposta: textoDoCorpo(req.body, "resposta"),
      };
      // A resposta mudou desde que a tela foi aberta: mostra o que está no banco agora.
      if (textoDoCorpo(req.body, "versao") !== versaoDaResposta(r)) {
        return paginaDaEdicao(req, reply, {
          status: 400,
          id: r.id,
          valores: { pergunta: r.pergunta, resposta: r.texto },
          versao: versaoDaResposta(r),
          aviso: TEXTO_MUDOU,
        });
      }
      const conferido = conferirResposta({
        texto: digitado.resposta,
        perguntaOriginal: digitado.pergunta,
        perguntaGuardada: digitado.pergunta,
      });
      if (!conferido.ok) {
        return paginaDaEdicao(req, reply, {
          status: 400,
          id: r.id,
          valores: digitado,
          versao: versaoDaResposta(r),
          erros: { [conferido.campo === "texto" ? "resposta" : "pergunta"]: conferido.frase },
        });
      }
      const novaPergunta = conferido.perguntaGuardada ?? "";
      const novoTexto = conferido.texto;
      if (novaPergunta === r.pergunta && novoTexto === r.texto) {
        return reply.redirect(URL_RESPOSTAS, 303);
      }
      const res = await mudarPeloPainel({
        empresaId,
        conta: sessao.contaId,
        item: {
          alvo: "resposta",
          id: r.id,
          nome: novaPergunta,
          antes: { pergunta: r.pergunta, texto: r.texto },
          depois: { pergunta: novaPergunta, texto: novoTexto },
        },
      });
      if (res.ok) {
        return reply.redirect(`${URL_RESPOSTAS}?ok=salva`, 303);
      }
      switch (res.motivo) {
        case "nao_encontrado":
          return naoAchouResposta(reply);
        case "lista_cheia":
          return paginaDaEdicao(req, reply, {
            status: 400,
            id: r.id,
            valores: digitado,
            versao: versaoDaResposta(r),
            aviso: TEXTO_LISTA_CHEIA,
          });
        case "ja_alterado": {
          const atual = await respostaPorId(empresaId, r.id);
          if (atual === null) {
            return naoAchouResposta(reply);
          }
          return paginaDaEdicao(req, reply, {
            status: 400,
            id: atual.id,
            valores: { pergunta: atual.pergunta, resposta: atual.texto },
            versao: versaoDaResposta(atual),
            aviso: TEXTO_MUDOU,
          });
        }
        case "dado_invalido":
          return paginaDaEdicao(req, reply, {
            status: 400,
            id: r.id,
            valores: digitado,
            versao: versaoDaResposta(r),
            aviso: TEXTO_NAO_USO,
          });
        default: {
          const _exaustivo: never = res.motivo;
          return _exaustivo;
        }
      }
    },
  );

  // -------------------------------------------------------------------------------------------
  // Desativar e reativar (um item de mudança cada: mesma trava e mesmo registro de auditoria)
  // -------------------------------------------------------------------------------------------

  async function mudarAtiva(
    req: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
    ativa: boolean,
  ): Promise<FastifyReply> {
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const r = await respostaPorId(empresaId, req.params.id);
    if (r === null) {
      return naoAchouResposta(reply);
    }
    const ok = ativa ? "reativada" : "desativada";
    if (r.ativa === ativa) {
      return reply.redirect(`${URL_RESPOSTAS}?ok=${ok}`, 303);
    }
    const res = await mudarPeloPainel({
      empresaId,
      conta: sessao.contaId,
      item: {
        alvo: "resposta",
        id: r.id,
        nome: r.pergunta,
        antes: { ativa: !ativa },
        depois: { ativa },
      },
    });
    if (res.ok) {
      return reply.redirect(`${URL_RESPOSTAS}?ok=${ok}`, 303);
    }
    if (res.motivo === "nao_encontrado") {
      return naoAchouResposta(reply);
    }
    // Só a reativação pode estourar o teto: a mensagem diz para desativar outra antes.
    const aviso =
      res.motivo !== "lista_cheia" ? "mudou" : ativa ? "lista_cheia_reativar" : "lista_cheia";
    return reply.redirect(`${URL_RESPOSTAS}?aviso=${aviso}`, 303);
  }

  app.post<{ Params: { id: string } }>(`${URL_RESPOSTAS}/:id/desativar`, guarda, (req, reply) =>
    mudarAtiva(req, reply, false),
  );
  app.post<{ Params: { id: string } }>(`${URL_RESPOSTAS}/:id/reativar`, guarda, (req, reply) =>
    mudarAtiva(req, reply, true),
  );
}
