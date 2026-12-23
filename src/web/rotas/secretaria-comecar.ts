import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { escolherRamo, iniciar, ler as lerEntrevista, lerFoto } from "../../db/entrevista.ts";
import {
  type Bloco,
  type Entrevista,
  type EstadoDoBloco,
  estadoDosBlocos,
  ROTULO_DO_BLOCO,
} from "../../dominio/entrevista.ts";
import { RAMOS, type Ramo, ROTULO_DO_RAMO } from "../../dominio/ramos.ts";
import { textoDoCorpo } from "../corpo.ts";
import { avisoErro, botao, botoesDeOpcao, formulario } from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { entregarPagina, TEXTO_DESLIGADA } from "../secretaria-comum.ts";
import { TEXTO_LGPD_DONO, tratarRecebimentoDoDono } from "./secretaria-dono.ts";
import { cartaoDaLigacao, lerDadosDoCartao } from "./secretaria-ligar.ts";

/**
 * Página "Começar" (fatia 2.1c-2, PR C, etapa 3): a entrada da configuração guiada no painel. Mostra
 * o cartão da conversa, os 8 assuntos com a situação de cada um, o cartão de ligar e os links. A
 * empresa e a conta vêm SEMPRE da sessão. O GET só lê; o POST grava o ramo (uma vez) e manda o
 * "Quero configurar" pelo mesmo laço do dono, no simulador.
 */

const URL_COMECAR = "/painel/secretaria/comecar";
const URL_DONO = "/painel/secretaria/dono";

/** A mensagem que o POST manda ao laço: o mesmo texto que o dono escreveria para começar. */
export const TEXTO_DE_COMECAR = "Quero configurar";

export const TEXTO_CARTAO_DA_CONVERSA = "Configurar conversando";
export const TEXTO_CONVERSA_ABERTA =
  "Eu pergunto um assunto por vez e você responde como no WhatsApp. Nada muda sem o seu sim.";
export const TEXTO_CONVERSA_NO_LIMITE =
  "A conversa de configuração chegou ao limite. O que você confirmou está gravado. Complete o que falta pelos links abaixo.";
export const TEXTO_CONVERSA_CONCLUIDA =
  "A configuração pela conversa terminou. Para mudar algo, fale com a secretária ou use os links abaixo.";
export const TEXTO_RAMO_OBRIGATORIO = "Escolha o seu ramo.";
export const TEXTO_QUAL_RAMO = "Qual é o seu ramo?";
export const ROTULO_CONVERSAR = "Conversar com a secretária";
export const ROTULO_CONTINUAR = "Continuar a conversa";
export const TEXTO_CARTAO_DOS_ASSUNTOS = "O que ela precisa saber";

/** Para onde leva cada assunto. Nome, políticas e perguntas são resolvidos na própria configuração. */
export const LINK_DO_BLOCO: Readonly<Record<Bloco, string>> = {
  nome: "/painel/secretaria#configuracao",
  servicos: "/painel/servicos",
  horarios: "/painel/horarios",
  equipe: "/painel/profissionais",
  contato: "/painel/empresa",
  politicas: "/painel/secretaria#configuracao",
  descontos: "/painel/orcamentos/regras",
  perguntas: "/painel/secretaria#configuracao",
};

/** Sem entrevista, a leitura usa esta: nada resolvido, nenhum ramo. Nunca é gravada. */
const SEM_ENTREVISTA: Entrevista = {
  ramo: null,
  situacao: "em_andamento",
  resolvidos: [],
  ofertasDeLigar: 0,
  tetoEm: null,
  iniciadaPor: "",
  iniciadaEm: new Date(0),
};

/**
 * A situação de um assunto na página. Obrigatório: pronto ou falta. Opcional: visto ou opcional (o
 * banco não separa "respondido" de "pulado", por isso "visto" cobre os dois).
 */
export function situacaoDoBloco(e: EstadoDoBloco): "pronto" | "falta" | "visto" | "opcional" {
  if (e.obrigatorio) {
    return e.pronto ? "pronto" : "falta";
  }
  return e.pronto ? "visto" : "opcional";
}

/** A conversa pode começar ou seguir: sem entrevista, ou em andamento e sem o teto. */
export function conversaAberta(e: Entrevista | null): boolean {
  return e === null || (e.situacao === "em_andamento" && e.tetoEm === null);
}

/** O ramo que o formulário mandou, se é exatamente um dos quatro. Lista, vazio e outro valor não valem. */
export function ramoDoFormulario(bruto: string): Ramo | null {
  return RAMOS.find((r) => r === bruto) ?? null;
}

/** "nome" vira "Nome"; "endereço e pagamento" vira "Endereço e pagamento". */
export function primeiraMaiuscula(texto: string): string {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

export function registrarSecretariaComecar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  interface Estado {
    readonly status?: number;
    readonly erroCampo?: string;
    readonly erroGeral?: string;
  }

  /** O cartão "Configurar conversando": o que aparece depende do Modo Dono e do estado da entrevista. */
  function cartaoDaConversa(
    csrf: string,
    modoLigado: boolean,
    entrevista: Entrevista | null,
    erroCampo: string | undefined,
  ): HtmlSeguro {
    if (!modoLigado) {
      return html`<p class="ax-nota">${TEXTO_DESLIGADA}</p>`;
    }
    if (!conversaAberta(entrevista)) {
      const texto =
        entrevista?.situacao === "concluida" ? TEXTO_CONVERSA_CONCLUIDA : TEXTO_CONVERSA_NO_LIMITE;
      return html`<p class="ax-intro">${texto}</p>
<p class="pn-links"><a href="${URL_DONO}">Falar como dono</a></p>`;
    }
    const botaoDaConversa = entrevista === null ? ROTULO_CONVERSAR : ROTULO_CONTINUAR;
    return html`<p class="ax-intro">${TEXTO_CONVERSA_ABERTA}</p>
${formulario({
  acao: URL_COMECAR,
  csrf,
  filhos: html`${botoesDeOpcao({
    nome: "ramo",
    rotulo: TEXTO_QUAL_RAMO,
    opcoes: RAMOS.map((r) => ({ valor: r, texto: ROTULO_DO_RAMO[r] })),
    ...(entrevista?.ramo ? { selecionado: entrevista.ramo } : {}),
    ...(erroCampo ? { erro: erroCampo } : {}),
  })}
${botao(botaoDaConversa)}`,
})}
<p class="ax-nota">${TEXTO_LGPD_DONO}</p>`;
  }

  async function desenhar(
    req: FastifyRequest,
    reply: FastifyReply,
    e: Estado,
  ): Promise<FastifyReply> {
    const empresaId = empresaDaConfiguracao(req);
    const [entrevista, foto, cartao] = await Promise.all([
      lerEntrevista(empresaId),
      lerFoto(empresaId),
      lerDadosDoCartao(empresaId),
    ]);
    const modoLigado = req.server.painel.modoDono !== null;
    const estados = estadoDosBlocos(foto, entrevista ?? SEM_ENTREVISTA);

    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Começar",
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<section class="ax-cartao pn-bloco">
<h2 class="ax-titulo-secao">${TEXTO_CARTAO_DA_CONVERSA}</h2>
${cartaoDaConversa(csrf, modoLigado, entrevista, e.erroCampo)}
</section>
<section class="ax-cartao pn-bloco">
<h2 class="ax-titulo-secao">${TEXTO_CARTAO_DOS_ASSUNTOS}</h2>
<ul class="pn-avisos">
${estados.map(
  (x) =>
    html`<li><a href="${LINK_DO_BLOCO[x.bloco]}">${primeiraMaiuscula(ROTULO_DO_BLOCO[x.bloco])}</a>: ${situacaoDoBloco(x)}</li>`,
)}
</ul>
</section>
${cartaoDaLigacao(csrf, cartao)}
<p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a><a href="${URL_DONO}">Falar como dono</a></p>`,
    });
  }

  app.get(URL_COMECAR, guarda, async (req, reply) => desenhar(req, reply, {}));

  app.post(URL_COMECAR, guarda, async (req, reply) => {
    const { modoDono } = req.server.painel;
    if (modoDono === null) {
      return reply.redirect(URL_COMECAR, 303);
    }
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const ramo = ramoDoFormulario(textoDoCorpo(req.body, "ramo"));
    if (ramo === null) {
      return desenhar(req, reply, { status: 400, erroCampo: TEXTO_RAMO_OBRIGATORIO });
    }

    const atual = await lerEntrevista(empresaId);
    if (!conversaAberta(atual)) {
      return reply.redirect(URL_COMECAR, 303);
    }
    if (atual === null) {
      // Corrida: se outra aba iniciou a entrevista com outro ramo, a devolvida vence e o ramo muda.
      const criada = await iniciar(empresaId, sessao.contaId, ramo);
      if (criada.ramo !== ramo) {
        await escolherRamo(empresaId, sessao.contaId, ramo);
      }
    } else if (atual.ramo !== ramo) {
      await escolherRamo(empresaId, sessao.contaId, ramo);
    }

    const r = await modoDono.receber({
      empresaId,
      contaId: sessao.contaId,
      canal: "simulador",
      texto: TEXTO_DE_COMECAR,
    });
    return tratarRecebimentoDoDono(req, reply, empresaId, r, TEXTO_DE_COMECAR, (erro) =>
      desenhar(req, reply, { status: erro.status, erroGeral: erro.erroGeral }),
    );
  });
}
