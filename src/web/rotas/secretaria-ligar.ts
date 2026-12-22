import type { FastifyInstance } from "fastify";
import { avisosEmail } from "../../db/avisos-email.ts";
import {
  conversasDeClientesAbertas,
  desligar,
  lerSituacao,
  ligar,
  type SituacaoDaSecretaria,
} from "../../db/secretaria-ligar.ts";
import { type EstadoDoAviso, textoDoEmail } from "../../dominio/avisos.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  ITENS_DO_MINIMO,
  minimoCompleto,
  TEXTO_CONFIRMACAO_DESLIGAR,
  TEXTO_DESLIGADA_LIGACAO,
  TEXTO_INCOMPLETA,
  TEXTO_LIGADA,
  TEXTO_PARADA,
  textoDasConversasAbertas,
  textoDasFaltas,
} from "../../dominio/ligar-secretaria.ts";
import { depoisDeResponder } from "../depois-da-resposta.ts";
import { botao, formulario } from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { entregarPagina } from "../secretaria-comum.ts";

/**
 * Ligar e desligar a secretária no painel (fatia 2.1c-2, R20). Só o dono ou o administrador atuando
 * (`exigirConfigurador`); a empresa vem SEMPRE da sessão. O GET de desligar só lê; quem grava é o
 * POST, com a conta da sessão como ator.
 */

/** O que o cartão da página de configuração mostra: a situação e a situação do e-mail da ligação. */
export interface DadosDoCartao {
  readonly situacao: SituacaoDaSecretaria;
  readonly emailEstados: readonly EstadoDoAviso[];
}

export async function lerDadosDoCartao(empresaId: EmpresaId): Promise<DadosDoCartao> {
  const [situacao, emailEstados] = await Promise.all([
    lerSituacao(empresaId),
    avisosEmail.estadoDoAvisoLigada(empresaId),
  ]);
  return { situacao, emailEstados };
}

/** O cartão do topo da configuração: ligada, ligada mas parada, ou desligada, com o que falta. */
export function cartaoDaLigacao(csrf: string, dados: DadosDoCartao): HtmlSeguro {
  const { situacao } = dados;
  const faltas = textoDasFaltas(situacao.minimo);
  const titulo = !situacao.ligada
    ? TEXTO_DESLIGADA_LIGACAO.titulo
    : situacao.atende
      ? TEXTO_LIGADA.titulo
      : `${TEXTO_PARADA.titulo}: ${faltas}`;
  const explica = !situacao.ligada
    ? TEXTO_DESLIGADA_LIGACAO.explica
    : situacao.atende
      ? TEXTO_LIGADA.explica
      : TEXTO_PARADA.explica;
  const email = textoDoEmail(dados.emailEstados);
  const acao = situacao.ligada
    ? html`<p class="pn-links"><a href="/painel/secretaria/desligar">Desligar</a></p>`
    : minimoCompleto(situacao.minimo)
      ? formulario({
          acao: "/painel/secretaria/ligar",
          csrf,
          filhos: botao("Ligar a secretária"),
        })
      : html`<p class="ax-nota">${TEXTO_INCOMPLETA}</p>`;
  return html`<div class="ax-cartao pn-bloco">
<h2 class="ax-titulo-secao">${titulo}</h2>
<p class="ax-intro">${explica}</p>
<ul class="pn-avisos">
${ITENS_DO_MINIMO.map(
  (item) =>
    html`<li><a href="${item.href}">${item.rotulo}</a>: ${situacao.minimo[item.chave] ? "pronto" : "falta"}</li>`,
)}
</ul>
${email === null ? "" : html`<p class="ax-nota">E-mail da primeira ligação: ${email}</p>`}
${acao}
</div>`;
}

export function registrarSecretariaLigar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  app.post("/painel/secretaria/ligar", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDaConfiguracao(req);
    const resultado = await ligar(empresaId, sessao.contaId);
    if (!resultado.ok) {
      return reply.redirect("/painel/secretaria?aviso=incompleta", 303);
    }
    if (resultado.primeira) {
      // A primeira ligação manda o e-mail com a tabela de preços, depois da resposta (molde de secretaria-dono).
      depoisDeResponder(req, reply, async () => {
        await req.server.painel.avisos.enviarDaEmpresa(empresaId);
      });
    }
    return reply.redirect("/painel/secretaria?ok=ligada", 303);
  });

  app.get("/painel/secretaria/desligar", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const situacao = await lerSituacao(empresaId);
    if (!situacao.ligada) {
      return reply.redirect("/painel/secretaria", 303);
    }
    const abertas = await conversasDeClientesAbertas(empresaId);
    return entregarPagina(req, reply, {
      titulo: "Desligar a secretária",
      sobretitulo: "Configuração",
      conteudo: (csrf) => html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Desligar a secretária</h2>
<p class="ax-intro">${textoDasConversasAbertas(abertas)}</p>
${TEXTO_CONFIRMACAO_DESLIGAR.map((t) => html`<p class="ax-nota">${t}</p>`)}
${formulario({ acao: "/painel/secretaria/desligar", csrf, filhos: botao("Desligar a secretária") })}
</div>
<p class="pn-links"><a href="/painel/secretaria">Voltar</a></p>`,
    });
  });

  app.post("/painel/secretaria/desligar", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDaConfiguracao(req);
    await desligar(empresaId, sessao.contaId);
    return reply.redirect("/painel/secretaria?ok=desligada", 303);
  });
}
