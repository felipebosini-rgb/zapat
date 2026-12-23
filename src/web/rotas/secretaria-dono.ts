import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lerEmpresa } from "../../db/configuracao.ts";
import { ler as lerEntrevista } from "../../db/entrevista.ts";
import {
  type ConversaDono,
  type CustoDaConversaDono,
  contextoDonoDe,
  conversaAbertaDoDono,
  custoDaConversaDono,
  transcricao,
} from "../../db/modo-dono-conversas.ts";
import { lerConfigSecretaria } from "../../db/secretaria-config.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { MENSAGEM_DONO_TEXTO_MAX } from "../../dominio/modo-dono.ts";
import type { MotivoSubida } from "../../dominio/secretaria.ts";
import type { ResultadoReceberDono } from "../../modo-dono/laco-dono.ts";
import { textoDoCorpo } from "../corpo.ts";
import { depoisDeResponder } from "../depois-da-resposta.ts";
import { avisoErro, avisoOk, botao, campoAreaTexto, formulario } from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import {
  ehAdministradorAtuando,
  entregarPagina,
  formatarMicrocentavosEmReais,
  TEXTO_DESLIGADA,
} from "../secretaria-comum.ts";
import { formatarDiaHora } from "./agenda.ts";

/** Textos fixos da tela (constantes, para os testes importarem). */
export const NOTA_DO_SIM =
  "As mudanças só são gravadas depois do seu sim. Preço, serviço, equipe, horário, endereço, desconto e textos também mudam por aqui, e dá para ligar ou desligar a secretária: cada mudança fica no histórico do painel e pode ser desfeita lá. Financeiro, lista de clientes e telefones autorizados ficam só no painel.";
export const TEXTO_LGPD_DONO =
  "As mensagens desta conversa são enviadas ao Claude, da Anthropic, nos Estados Unidos, para gerar as respostas. Elas incluem dados da sua agenda e dos seus orçamentos.";
export const AVISO_ADMIN = "Você está falando como Administrador Axiordos nesta empresa";
export const MENSAGEM_RESPONDENDO =
  "A secretária ainda está respondendo à mensagem anterior. A sua mensagem foi guardada e será respondida em seguida.";

const URL_DONO = "/painel/secretaria/dono";
const URL_DONO_MENSAGEM = "/painel/secretaria/dono/mensagem";
const URL_CONFIGURAR = "/painel/secretaria?aviso=configurar";

const ROTULO_SUBIDA: Readonly<Record<MotivoSubida, string>> = {
  recusas_seguidas: "recusas seguidas das ferramentas",
  ferramenta_repetida: "ferramenta repetida",
  trocas_sem_resolver: "muitas trocas sem resolver",
  cliente_repetiu: "o cliente repetiu a mensagem",
  cliente_irritado: "o cliente ficou irritado",
  pedir_reforco: "a própria secretária pediu reforço",
  erro_modelo: "erro do modelo",
};

/** O erro que a tela redesenha quando o turno não respondeu (o texto só volta nos erros que o tinham). */
export interface ErroDoTurnoDono {
  readonly status: number;
  readonly erroGeral: string;
  readonly texto?: string;
}

/**
 * O que a tela faz com o resultado de `receber` (fatia 2.1b, PR C; extraído na 2.1c-2, etapa 3, para a
 * página Começar usar o mesmo tratamento). Respondida vai para a tela do dono (303); na fila, para o
 * aviso de que a secretária ainda responde; as recusas viram o erro que `redesenhar` desenha. Os textos
 * das recusas não mudam. `texto` é o que o dono escreveu: só volta nos erros de limite e de texto inválido.
 */
export async function tratarRecebimentoDoDono(
  req: FastifyRequest,
  reply: FastifyReply,
  empresaId: EmpresaId,
  r: ResultadoReceberDono,
  texto: string,
  redesenhar: (e: ErroDoTurnoDono) => Promise<FastifyReply>,
): Promise<FastifyReply> {
  switch (r.situacao) {
    case "respondida":
      // D27: a rota não sabe se o turno gravou mudança; sem aviso vencido, a tarefa custa uma consulta.
      depoisDeResponder(req, reply, async () => {
        await req.server.painel.avisos.enviarDaEmpresa(empresaId);
      });
      return reply.redirect(URL_DONO, 303);
    case "na_fila":
      return reply.redirect(`${URL_DONO}?msg=respondendo`, 303);
    case "recusada":
      switch (r.motivo) {
        case "nao_configurada":
          return reply.redirect(URL_CONFIGURAR, 303);
        case "limite_simulador":
          return redesenhar({
            status: 429,
            texto,
            erroGeral: `Você chegou ao limite de mensagens de teste de hoje (${req.server.painel.configSecretaria.simuladorPorDia}). O limite protege o custo da Axiordos e volta amanhã.`,
          });
        case "desligada":
          return redesenhar({
            status: 503,
            erroGeral: "O Modo Dono não pode atender esta empresa agora.",
          });
        case "sem_permissao":
          return reply
            .code(403)
            .type("text/html; charset=utf-8")
            .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
        case "dado_invalido":
          return redesenhar({
            status: 400,
            texto,
            erroGeral: "Não foi possível enviar esta mensagem. Confira o texto e tente de novo.",
          });
        case "duplicada":
          return redesenhar({ status: 409, erroGeral: "Esta mensagem já foi recebida." });
        default: {
          const _exaustivo: never = r.motivo;
          return _exaustivo;
        }
      }
    default: {
      const _exaustivo: never = r;
      return _exaustivo;
    }
  }
}

/**
 * "Falar como dono" (fatia 2.1b, PR C): a tela do Modo Dono por texto, no painel. O dono (ou o
 * administrador atuando) escreve como faria no WhatsApp e o laço do dono responde. A página não tem
 * JavaScript: cada mensagem é um POST que roda o turno inteiro e volta por redirecionamento (POST,
 * 303, GET). A empresa e a conta vêm SEMPRE da sessão; o canal é sempre o simulador. O GET só lê:
 * nunca abre conversa. O custo aparece só para o administrador atuando, conferido antes de ler.
 */
export function registrarSecretariaDono(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  interface Estado {
    readonly status?: number;
    readonly texto?: string;
    readonly erroCampo?: string;
    readonly erroGeral?: string;
    readonly respondendo?: boolean;
  }

  async function desenhar(
    req: FastifyRequest,
    reply: FastifyReply,
    e: Estado,
  ): Promise<FastifyReply> {
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDaConfiguracao(req);
    const admin = ehAdministradorAtuando(sessao);

    const [config, empresa, conversa] = await Promise.all([
      lerConfigSecretaria(empresaId),
      lerEmpresa(empresaId),
      conversaAbertaDoDono(empresaId, sessao.contaId, "simulador"),
    ]);
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    const nomeAtendente = config.nomeAtendente ?? "Secretária";
    const mensagens = conversa === null ? [] : await transcricao(contextoDonoDe(conversa));
    // O custo é da Axiordos: só o administrador atuando lê. Papel conferido ANTES da leitura.
    const custo =
      conversa !== null && admin ? await custoDaConversaDono(empresaId, conversa.id) : null;

    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Falar como dono",
      largura: "larga",
      conteudo: (
        csrf,
      ) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}${e.respondendo ? avisoOk(MENSAGEM_RESPONDENDO) : ""}
<div class="ax-aviso" role="note">${TEXTO_LGPD_DONO}</div>
${admin ? html`<div class="ax-aviso" role="note">${AVISO_ADMIN}</div>` : ""}
<section class="ax-cartao pn-bloco">
<h2>Conversa com a secretária</h2>
<p class="ax-nota">${NOTA_DO_SIM}</p>
${
  mensagens.length === 0
    ? html`<p class="ax-nota">Ninguém escreveu ainda. Escreva um pedido, como faria no WhatsApp.</p>`
    : html`<ol class="pn-chat">
${mensagens.map(
  (m) =>
    html`<li class="pn-balao ${m.autor}"><span class="pn-balao-autor">${m.autor === "dono" ? "Você" : nomeAtendente}</span><p>${m.texto}</p></li>`,
)}
</ol>`
}
${formulario({
  acao: URL_DONO_MENSAGEM,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "texto", rotulo: "Escreva como faria no WhatsApp", valor: e.texto ?? "", ...(e.erroCampo ? { erro: e.erroCampo } : {}), maximo: MENSAGEM_DONO_TEXTO_MAX, linhas: 4, obrigatorio: true, ajuda: "A resposta pode levar alguns segundos." })}
${botao("Enviar")}`,
})}
</section>
${custo === null || conversa === null ? "" : blocoDeCusto(conversa, custo, fuso)}
<p class="pn-links"><a href="/painel/secretaria/comecar">Começar</a><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/testar">Testar a secretária</a><a href="/painel/secretaria/historico">Histórico de mudanças</a></p>`,
    });
  }

  function blocoDeCusto(
    conversa: ConversaDono,
    custo: CustoDaConversaDono,
    fuso: string,
  ): HtmlSeguro {
    const soma = (f: (c: (typeof custo.chamadas)[number]) => number): number =>
      custo.chamadas.reduce((t, c) => t + f(c), 0);
    return html`<section class="ax-cartao pn-bloco">
<h2>Custo desta conversa (só para a Axiordos)</h2>
<dl class="pn-dados">
<dt>Modelo atual</dt><dd>${conversa.modeloAtual}</dd>
<dt>Subida de modelo</dt><dd>${
      conversa.subiuEm === null
        ? "Não subiu"
        : html`Subiu em ${formatarDiaHora(conversa.subiuEm, fuso)}${conversa.motivoSubida ? html`, motivo: ${ROTULO_SUBIDA[conversa.motivoSubida]}` : ""}`
    }</dd>
<dt>Chamadas ao modelo</dt><dd class="pn-hora">${custo.chamadas.length}</dd>
<dt>Tokens de entrada</dt><dd class="pn-hora">${soma((c) => c.tokensEntrada)}</dd>
<dt>Tokens de saída</dt><dd class="pn-hora">${soma((c) => c.tokensSaida)}</dd>
<dt>Cache lido</dt><dd class="pn-hora">${soma((c) => c.tokensCacheLeitura)}</dd>
<dt>Cache gravado</dt><dd class="pn-hora">${soma((c) => c.tokensCacheEscrita5m + c.tokensCacheEscrita1h)}</dd>
<dt>Custo</dt><dd class="pn-hora">${formatarMicrocentavosEmReais(custo.custoMicrocentavos)}</dd>
<dt>Alerta de custo</dt><dd>${conversa.alertaCustoEm === null ? "Não atingido" : html`Atingido em ${formatarDiaHora(conversa.alertaCustoEm, fuso)}`}</dd>
<dt>Teto de custo</dt><dd>${conversa.tetoEm === null ? "Não atingido" : html`Atingido em ${formatarDiaHora(conversa.tetoEm, fuso)}`}</dd>
</dl>
</section>`;
  }

  // -------------------------------------------------------------------------------------------
  // Página
  // -------------------------------------------------------------------------------------------

  app.get<{ Querystring: { msg?: unknown } }>(URL_DONO, guarda, async (req, reply) => {
    // Desligado neste ambiente: a página diz isso e não lê o banco.
    if (req.server.painel.modoDono === null) {
      return entregarPagina(req, reply, {
        titulo: "Falar como dono",
        conteudo: () =>
          html`<div class="ax-cartao"><p class="ax-intro">${TEXTO_DESLIGADA}</p><p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a></p></div>`,
      });
    }
    const empresaId = empresaDaConfiguracao(req);
    const config = await lerConfigSecretaria(empresaId);
    // Sem nome, a tela só abre para quem está na configuração guiada (ela pergunta o nome, 2.1c-2).
    if (config.nomeAtendente === null) {
      const entrevista = await lerEntrevista(empresaId);
      if (entrevista?.situacao !== "em_andamento") {
        return reply.redirect(URL_CONFIGURAR, 303);
      }
    }
    return desenhar(req, reply, { respondendo: req.query.msg === "respondendo" });
  });

  // -------------------------------------------------------------------------------------------
  // Mensagem do dono
  // -------------------------------------------------------------------------------------------

  app.post(URL_DONO_MENSAGEM, guarda, async (req, reply) => {
    const { modoDono } = req.server.painel;
    if (modoDono === null) {
      return reply.redirect(URL_DONO, 303);
    }
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    const bruto = textoDoCorpo(req.body, "texto");
    const texto = bruto.replace(/\r\n?/g, "\n").trim();
    if (texto === "") {
      return desenhar(req, reply, { status: 400, erroCampo: "Escreva uma mensagem." });
    }
    if (texto.length > MENSAGEM_DONO_TEXTO_MAX) {
      return desenhar(req, reply, {
        status: 400,
        texto,
        erroCampo: `Use no máximo ${MENSAGEM_DONO_TEXTO_MAX.toLocaleString("pt-BR")} letras.`,
      });
    }

    const r = await modoDono.receber({
      empresaId,
      contaId: sessao.contaId,
      canal: "simulador",
      texto,
    });

    return tratarRecebimentoDoDono(req, reply, empresaId, r, texto, (e) => desenhar(req, reply, e));
  });
}
