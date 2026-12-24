import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { avisosEmail } from "../../db/avisos-email.ts";
import { comEmpresa } from "../../db/com-empresa.ts";
import { lerEmpresa } from "../../db/configuracao.ts";
import {
  type CursorDeMudancas,
  criarMudancasConfig,
  type MudancaDetalhada,
} from "../../db/mudancas-config.ts";
import { lerSituacao } from "../../db/secretaria-ligar.ts";
import { type EstadoDoAviso, textoDoEmail } from "../../dominio/avisos.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { descreverItens, inverterItens, type LinhaDaMudanca } from "../../dominio/mudancas.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { avisoErro, avisoOk, botao, formulario } from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { entregarPagina, naoEncontrada } from "../secretaria-comum.ts";
import { formatarDiaHora } from "./agenda.ts";

/** Textos fixos (constantes, para os testes importarem). */
export const TEXTO_HISTORICO_VAZIO = "Nenhuma mudança por mensagem até agora.";
export const TEXTO_INTRO_HISTORICO =
  "Aqui ficam as mudanças feitas por mensagem no Falar como dono. O que você muda direto no painel não aparece aqui.";
export const NOTA_DO_DESFAZER =
  "Desfazer não apaga nada: cria uma nova linha no histórico. Se o valor já mudou de novo depois desta mudança, o desfazer é recusado e nada muda.";
export const TEXTO_JA_ALTERADO =
  "Não dá para desfazer: o valor mudou de novo depois desta mudança. Nada foi alterado. Se quiser outro valor, mude no painel.";
export const TEXTO_PRECO_ZERADO =
  "Não dá para desfazer: um serviço voltaria a custar R$ 0,00. Nada foi alterado. Acerte o preço em Serviços, no painel.";
export const TEXTO_NOME_REPETIDO =
  "Não dá para desfazer: já existe outro serviço com o nome que voltaria. Nada foi alterado. Mude o nome em Serviços, no painel.";
export const TEXTO_TEM_AGENDAMENTO =
  "Não dá para desfazer: esse profissional tem atendimento marcado. Nada foi alterado. Remarque ou cancele os atendimentos dele na Agenda e tente de novo.";
/** Desfazer uma desativação de resposta com a lista de respostas já cheia (4.000 letras). */
export const TEXTO_LISTA_CHEIA =
  "A lista de respostas está cheia (4.000 letras). Desative uma antes de desfazer esta mudança.";
export const TEXTO_MINIMO_INCOMPLETO =
  "Não dá para ligar de novo: ainda falta completar o básico. Nada foi alterado. Veja o que falta em Secretária, no painel.";
/** Mudança de uma versão mais nova do sistema: a linha mostra só autor e data, sem desfazer. */
export const TEXTO_VERSAO_NOVA = "Mudança de uma versão mais nova do sistema.";
/** Desfazer uma resposta guardada não apaga a mensagem que o cliente já recebeu (PR C, etapa 1). */
export const TEXTO_RESPOSTA_NAO_APAGADA = "Se o cliente recebeu a mensagem, ela não é apagada.";
/** Sem primeira ligação ainda: o e-mail de dinheiro desta mudança sai quando a secretária for ligada. */
export const NOTA_DO_AVISO_NA_LIGACAO = "Vai no e-mail de quando você ligar a secretária.";

const URL_HISTORICO = "/painel/secretaria/historico";
const TEXTO_DESFEITA = "Mudança desfeita.";
const TEXTO_JA_DESFEITA = "Esta mudança já foi desfeita.";
const TEXTO_NAO_E_MUDANCA = "Um desfazer não pode ser desfeito.";
const FUSO_PADRAO = "America/Sao_Paulo";

/**
 * Lê o cursor da query (`<milissegundos>_<uuid>`). Qualquer outra coisa (vazio, lista, número grande,
 * uuid torto) é `null`, e `null` é a primeira página (D30).
 */
export function lerCursor(valor: unknown): CursorDeMudancas | null {
  if (typeof valor !== "string") {
    return null;
  }
  const m = /^(\d{1,15})_(.+)$/.exec(valor);
  const id = m?.[2] === undefined ? null : lerUuid(m[2]);
  if (m?.[1] === undefined || id === null) {
    return null;
  }
  return { criadoEm: new Date(Number(m[1])), id };
}

async function fusoDaEmpresa(empresaId: EmpresaId): Promise<string> {
  return (await lerEmpresa(empresaId))?.fusoHorario ?? FUSO_PADRAO;
}

function tabelaDeMudanca(
  rotuloAntes: string,
  rotuloDepois: string,
  linhas: readonly LinhaDaMudanca[],
): HtmlSeguro {
  return html`<table class="ax-tabela">
<thead><tr><th>Item</th><th>${rotuloAntes}</th><th>${rotuloDepois}</th></tr></thead>
<tbody>${linhas.map((l) => html`<tr><td>${l.rotulo}</td><td>${l.antes}</td><td>${l.depois}</td></tr>`)}</tbody>
</table>`;
}

/**
 * A nota de um aviso que ficou para a primeira ligação (fatia 2.1c-2): antes da primeira ligação,
 * diz que sai quando ligar; depois, o estado do aviso `ligada` (sem aviso, sem nota).
 * Mudança desfeita antes da primeira ligação (ou sem nunca ter ligado) não vai no e-mail: sem nota.
 * Desfeita depois da ligação já saiu no e-mail com o valor que não vale mais: a nota fica (a linha
 * "Desfeita em" vem logo abaixo). Desfeita no mesmo instante da ligação conta como depois.
 */
function notaDaLigacao(
  primeiraLigacaoEm: Date | null,
  textoLigada: string | null,
  desfeitaEm: Date | null,
): string | null {
  const desfeitaAntesDaLigacao =
    desfeitaEm !== null &&
    (primeiraLigacaoEm === null || desfeitaEm.getTime() < primeiraLigacaoEm.getTime());
  if (desfeitaAntesDaLigacao) {
    return null;
  }
  if (primeiraLigacaoEm === null) {
    return NOTA_DO_AVISO_NA_LIGACAO;
  }
  return textoLigada === null ? null : `Primeira ligação: ${textoLigada}`;
}

function itemDoHistorico(
  m: MudancaDetalhada,
  fuso: string,
  estados: readonly EstadoDoAviso[],
  nota: string | null,
): HtmlSeguro {
  if (!m.legivel) {
    return html`<li>
<p><strong>${m.autorNome}</strong>, ${formatarDiaHora(m.criadoEm, fuso)}</p>
<p class="ax-nota">${TEXTO_VERSAO_NOVA}</p>
</li>`;
  }
  const situacao = textoDoEmail(estados);
  return html`<li>
<p><strong>${m.autorNome}</strong>, ${formatarDiaHora(m.criadoEm, fuso)}${m.origem === "desfazer" ? html` <span class="ax-selo vazado">Desfez uma mudança</span>` : ""}</p>
<ul>${m.linhas.map((l) => html`<li>${l.rotulo}: de ${l.antes} para ${l.depois}</li>`)}</ul>
${situacao === null ? "" : html`<p class="ax-nota">${situacao}</p>`}
${nota === null ? "" : html`<p class="ax-nota">${nota}</p>`}
${
  m.desfeita !== null
    ? html`<p class="ax-nota">Desfeita em ${formatarDiaHora(m.desfeita.em, fuso)}.</p>`
    : m.origem === "modo_dono"
      ? html`<p class="pn-links"><a href="${URL_HISTORICO}/${m.id}/desfazer">Desfazer</a></p>`
      : ""
}
</li>`;
}

/**
 * Histórico das mudanças por mensagem e o desfazer (fatia 2.1c-1, PR B). Só o dono e o administrador
 * atuando (`exigirConfigurador`); a empresa e a conta vêm sempre da sessão. O GET só lê; o único
 * caminho que grava é o POST do desfazer.
 */
export function registrarSecretariaHistorico(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };
  const mudancas = criarMudancasConfig({ comEmpresa });

  const naoAchouMudanca = (reply: FastifyReply): FastifyReply =>
    naoEncontrada(
      reply,
      "Mudança não encontrada",
      "Esta mudança não foi encontrada na sua empresa.",
    );

  // -------------------------------------------------------------------------------------------
  // Lista
  // -------------------------------------------------------------------------------------------

  app.get<{ Querystring: { c?: unknown; ok?: unknown; aviso?: unknown } }>(
    URL_HISTORICO,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const cursor = lerCursor(req.query.c);
      const [pagina, fuso] = await Promise.all([
        mudancas.listar(empresaId, cursor ?? undefined),
        fusoDaEmpresa(empresaId),
      ]);
      const estados = await avisosEmail.estadosPorMudanca(
        empresaId,
        pagina.mudancas.map((m) => m.id),
      );
      // O e-mail da primeira ligação da secretária (fatia 2.1c-2): uma nota no topo da lista.
      const textoLigada = textoDoEmail(await avisosEmail.estadoDoAvisoLigada(empresaId));
      // Só se a página tem mudança de dinheiro que ficou para a ligação: lê se já foi ligada.
      const temAvisoNaLigacao = pagina.mudancas.some((m) => m.avisoNaLigacao);
      const primeiraLigacaoEm = temAvisoNaLigacao
        ? (await lerSituacao(empresaId)).primeiraLigacaoEm
        : null;
      const aviso =
        req.query.ok === "desfeita"
          ? avisoOk(TEXTO_DESFEITA)
          : req.query.aviso === "ja_desfeita"
            ? avisoErro(TEXTO_JA_DESFEITA)
            : req.query.aviso === "nao_e_mudanca"
              ? avisoErro(TEXTO_NAO_E_MUDANCA)
              : "";
      const proximo = pagina.proximo;
      return entregarPagina(req, reply, {
        titulo: "Histórico de mudanças",
        largura: "larga",
        conteudo: () => html`${aviso}
${textoLigada === null ? "" : html`<p class="ax-nota">Primeira ligação: ${textoLigada}</p>`}
<section class="ax-cartao pn-bloco">
<p class="ax-intro">${TEXTO_INTRO_HISTORICO}</p>
${
  pagina.mudancas.length === 0
    ? html`<p class="ax-nota">${TEXTO_HISTORICO_VAZIO}</p>`
    : html`<ul>${pagina.mudancas.map((m) =>
        itemDoHistorico(
          m,
          fuso,
          estados.get(m.id) ?? [],
          m.avisoNaLigacao
            ? notaDaLigacao(primeiraLigacaoEm, textoLigada, m.desfeita?.em ?? null)
            : null,
        ),
      )}</ul>`
}
${proximo === null ? "" : html`<p class="pn-links"><a href="${URL_HISTORICO}?c=${proximo.criadoEm.getTime()}_${proximo.id}">Mudanças mais antigas</a></p>`}
</section>
<p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/dono">Falar como dono</a></p>`,
      });
    },
  );

  // -------------------------------------------------------------------------------------------
  // Confirmação do desfazer (GET só lê; D29)
  // -------------------------------------------------------------------------------------------

  interface EstadoDaConfirmacao {
    readonly status?: number;
    readonly mensagem?: string;
    readonly atual?: readonly LinhaDaMudanca[];
    /** Mostra o formulário (só no GET e em caso de recusa sem divergência, nunca no 409). */
    readonly comFormulario: boolean;
  }

  async function paginaDaConfirmacao(
    req: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
    empresaId: EmpresaId,
    id: string,
    e: EstadoDaConfirmacao,
  ): Promise<FastifyReply> {
    const m = await mudancas.ler(empresaId, id);
    if (m === null) {
      return naoAchouMudanca(reply);
    }
    const fuso = await fusoDaEmpresa(empresaId);
    if (!m.legivel) {
      // Versão mais nova: só o texto, sem tabela nem formulário (GET 200; POST 409 com o mesmo texto).
      return entregarPagina(req, reply, {
        ...(e.status ? { status: e.status } : {}),
        titulo: "Desfazer mudança",
        largura: "larga",
        conteudo: () => html`<section class="ax-cartao pn-bloco">
<p class="ax-intro"><strong>${m.autorNome}</strong>, ${formatarDiaHora(m.criadoEm, fuso)}</p>
<p class="ax-nota">${TEXTO_VERSAO_NOVA}</p>
</section>
<p class="pn-links"><a href="${URL_HISTORICO}">Voltar ao histórico</a></p>`,
      });
    }
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Desfazer mudança",
      largura: "larga",
      conteudo: (csrf) => html`${e.mensagem ? avisoErro(e.mensagem) : ""}
<section class="ax-cartao pn-bloco">
<p class="ax-intro"><strong>${m.autorNome}</strong>, ${formatarDiaHora(m.criadoEm, fuso)}</p>
${
  e.atual === undefined
    ? tabelaDeMudanca(
        "Como está pela mudança",
        "Volta para",
        descreverItens(inverterItens(m.itens)),
      )
    : tabelaDeMudanca("Como a mudança deixou", "Como está agora", e.atual)
}
${
  m.desfeita !== null
    ? html`<p class="ax-nota">Esta mudança já foi desfeita em ${formatarDiaHora(m.desfeita.em, fuso)}.</p>`
    : m.origem === "desfazer"
      ? html`<p class="ax-nota">${TEXTO_NAO_E_MUDANCA}</p>`
      : e.comFormulario
        ? html`<p class="ax-nota">${NOTA_DO_DESFAZER}</p>
${m.tipo === "guardar_resposta" ? html`<p class="ax-nota">${TEXTO_RESPOSTA_NAO_APAGADA}</p>` : ""}
${formulario({ acao: `${URL_HISTORICO}/${m.id}/desfazer`, csrf, filhos: botao("Desfazer esta mudança") })}`
        : ""
}
</section>
<p class="pn-links"><a href="${URL_HISTORICO}">Voltar ao histórico</a></p>`,
    });
  }

  app.get<{ Params: { id: string } }>(
    `${URL_HISTORICO}/:id/desfazer`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      return paginaDaConfirmacao(req, reply, empresaId, req.params.id, { comFormulario: true });
    },
  );

  // -------------------------------------------------------------------------------------------
  // Desfazer
  // -------------------------------------------------------------------------------------------

  app.post<{ Params: { id: string } }>(
    `${URL_HISTORICO}/:id/desfazer`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const r = await mudancas.desfazer(empresaId, sessao.contaId, req.params.id);
      if (r.ok) {
        return reply.redirect(`${URL_HISTORICO}?ok=desfeita`, 303);
      }
      switch (r.motivo) {
        case "ja_desfeita":
          return reply.redirect(`${URL_HISTORICO}?aviso=ja_desfeita`, 303);
        case "nao_e_mudanca":
          return reply.redirect(`${URL_HISTORICO}?aviso=nao_e_mudanca`, 303);
        case "nao_encontrado":
          return naoAchouMudanca(reply);
        case "ja_alterado":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_JA_ALTERADO,
            atual: r.atual,
            comFormulario: false,
          });
        case "preco_zerado":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_PRECO_ZERADO,
            comFormulario: false,
          });
        case "nome_repetido":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_NOME_REPETIDO,
            comFormulario: false,
          });
        case "tem_agendamento":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_TEM_AGENDAMENTO,
            comFormulario: false,
          });
        case "minimo_incompleto":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_MINIMO_INCOMPLETO,
            comFormulario: false,
          });
        case "lista_cheia":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            mensagem: TEXTO_LISTA_CHEIA,
            comFormulario: false,
          });
        case "versao_nova":
          return paginaDaConfirmacao(req, reply, empresaId, req.params.id, {
            status: 409,
            comFormulario: false,
          });
        default: {
          const _exaustivo: never = r;
          return _exaustivo;
        }
      }
    },
  );
}
