import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { salvarTema } from "../../db/aparencia.ts";
import { lerEmpresa } from "../../db/configuracao.ts";
import {
  CORES_SUGERIDAS,
  type CorHex,
  corEfetiva,
  derivarPaleta,
  type Estilo,
  lerCor,
  lerEstilo,
  TEMA_PADRAO,
  type Tema,
} from "../../dominio/aparencia.ts";
import { avisoErro, avisoOk, botao, botoesDeOpcao, formulario } from "../formularios.ts";
import {
  empresaDaConfiguracao,
  exigirConfigurador,
  negocioDaRequisicao,
  sessaoDaRequisicao,
  temaDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina, renderizarPaginaPublica } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";

/**
 * Tela Aparência (A1 PR B): o dono escolhe estilo e cor, vê a prévia e só então publica. A prévia não grava
 * nada: é a própria página com o tema pedido (parâmetros na URL), e a sessão de quem pede. O endereço
 * `/painel/aparencia/cliente` mostra a página pública de exemplo com o mesmo tema. Só o configurador
 * (dono, ou administrador atuando) chega aqui; funcionário recebe 403.
 */

const NOMES_ESTILO: Record<Estilo, string> = { firme: "Firme", delicado: "Delicado" };

/** Mensagem fixa: nunca ecoa o valor recebido (R21). */
const MSG_ESCOLHA = "Escolha uma cor da lista ou pelo seletor.";

/** Mensagens de sucesso por chave fixa (a URL nunca carrega texto livre). */
const SUCESSOS = {
  aparencia: "A aparência foi salva. Ela já vale para o painel e para a página do cliente.",
  padrao: "A aparência voltou ao padrão.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

/** Cor do seletor quando a empresa está no Firme sem cor escolhida (é o petróleo do padrão). */
const COR_DO_SELETOR_NO_PADRAO = "#15434d";

/** Nome da cor para o dono: "Petróleo", ou "cor padrão do estilo", ou "cor escolhida" (fora da lista). */
function nomeDaCor(cor: CorHex | null): string {
  if (cor === null) {
    return "cor padrão do estilo";
  }
  return CORES_SUGERIDAS.find((c) => c.cor === cor)?.nome.toLowerCase() ?? "cor escolhida";
}

/** Classe da amostra (em amostras.css): `pn-cor-` + o nome sem acento, em minúsculas. */
function classeDaAmostra(nome: string): string {
  return `pn-cor-${nome
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()}`;
}

/** Campo do formulário ou da URL: ausente (ou vazio) vira `undefined`; texto vira texto; o resto é inválido (`null`). */
function campo(valor: unknown): string | undefined | null {
  if (valor === undefined || valor === "") {
    return undefined;
  }
  return typeof valor === "string" ? valor : null;
}

/** Corpo do formulário como objeto (o parser devolve objeto; qualquer outra coisa vira vazio). */
function corpoDe(corpo: unknown): Record<string, unknown> {
  return typeof corpo === "object" && corpo !== null ? (corpo as Record<string, unknown>) : {};
}

/** Há algum campo de tema no pedido (formulário, prévia ou página de exemplo). */
function pediuTema(campos: Record<string, unknown>): boolean {
  return campos.estilo !== undefined || campos.cor !== undefined || campos.pronta !== undefined;
}

/**
 * Tema de um pedido. Estilo obrigatório e exato. A cor vem de `pronta` (botão de cor pronta, que vale mais) ou
 * de `cor` (seletor). Cor ausente ou vazia = cor padrão do estilo. Qualquer outro valor (repetido, não texto,
 * fora de `#rrggbb`) é recusado (null).
 */
function temaDoPedido(campos: Record<string, unknown>): Tema | null {
  const estilo = campo(campos.estilo);
  const e = typeof estilo === "string" ? lerEstilo(estilo) : null;
  if (e === null) {
    return null;
  }
  const pronta = campo(campos.pronta);
  const cor = pronta === undefined ? campo(campos.cor) : pronta;
  if (cor === null) {
    return null;
  }
  if (cor === undefined) {
    return { estilo: e, cor: null };
  }
  const valida = lerCor(cor);
  return valida === null ? null : { estilo: e, cor: valida };
}

/** Parâmetros de URL que levam a um tema (a prévia e a página de exemplo). */
function queryDoTema(tema: Tema): string {
  const partes = [`estilo=${tema.estilo}`];
  if (tema.cor !== null) {
    partes.push(`cor=${encodeURIComponent(tema.cor)}`);
  }
  return partes.join("&");
}

export function registrarAparencia(app: FastifyInstance): void {
  const { config } = app.painel;
  const guarda = { preHandler: exigirConfigurador };

  interface Pagina {
    readonly status?: number;
    /** Tema com que a página é desenhada: o publicado, ou o da prévia. */
    readonly tema: Tema;
    readonly titulo: string;
    readonly conteudo: (csrf: string) => HtmlSeguro;
  }

  function entregar(req: FastifyRequest, reply: FastifyReply, p: Pagina): FastifyReply {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    return reply
      .code(p.status ?? 200)
      .type("text/html; charset=utf-8")
      .send(
        renderizarPagina({
          tema: p.tema,
          titulo: p.titulo,
          sobretitulo: "Configuração",
          area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
          negocio: negocioDaRequisicao(req),
          nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
          sair: { csrf },
          conteudo: p.conteudo(csrf),
        }),
      );
  }

  /** Tela principal: escolher estilo e cor (GET sem parâmetros) e, com erro, a mesma tela com o publicado. */
  function telaPrincipal(
    csrf: string,
    publicado: Tema,
    mostrado: Tema,
    aviso: HtmlSeguro,
  ): HtmlSeguro {
    return html`<div class="ax-cartao">
${aviso}
<p class="ax-intro">Escolha o estilo e a cor. Antes de publicar, você vê como fica.</p>
<p class="ax-nota">Publicado agora: <strong>${NOMES_ESTILO[publicado.estilo]}</strong>, ${nomeDaCor(publicado.cor)}.</p>
<form method="get" action="/painel/aparencia">
${botoesDeOpcao({
  nome: "estilo",
  rotulo: "Estilo",
  opcoes: [
    { valor: "firme", texto: "Firme: cantos retos e títulos fortes" },
    { valor: "delicado", texto: "Delicado: cantos redondos e letra com serifa" },
  ],
  selecionado: mostrado.estilo,
})}
<label class="ax-campo"><span>Cor escolhida no seletor</span>
<input class="pn-seletor-cor" type="color" name="cor" value="${corEfetiva(mostrado) ?? COR_DO_SELETOR_NO_PADRAO}">
</label>
<div class="pn-acoes">${botao("Ver como fica")}</div>
<p class="ax-nota">Ou escolha uma das cores prontas:</p>
<ul class="pn-cores">
${CORES_SUGERIDAS.map(
  (c) =>
    html`<li><button type="submit" name="pronta" value="${c.cor}" class="pn-cor-escolha"><span class="pn-amostra ${classeDaAmostra(c.nome)}"></span>${c.nome}</button></li>`,
)}
</ul>
</form>
<div class="pn-acoes">${formulario({ acao: "/painel/aparencia/padrao", csrf, filhos: botao("Voltar ao padrão", "linha") })}</div>
</div>`;
  }

  /** Tela da prévia: nada foi gravado; o dono publica, descarta ou vê a página do cliente com este visual. */
  function telaPrevia(csrf: string, previa: Tema): HtmlSeguro {
    const cor = corEfetiva(previa);
    const ajustada = cor !== null && derivarPaleta(cor).ajustada;
    return html`<div class="ax-cartao">
<p class="ax-nota"><strong>Você está vendo uma prévia. Nada mudou ainda.</strong></p>
${ajustada ? html`<p class="ax-nota">Ajustamos um pouco a cor para as letras ficarem legíveis.</p>` : ""}
<p class="ax-intro">Estilo ${NOMES_ESTILO[previa.estilo]}, ${nomeDaCor(previa.cor)}.</p>
<div class="pn-acoes">
${formulario({
  acao: "/painel/aparencia",
  csrf,
  filhos: html`<input type="hidden" name="estilo" value="${previa.estilo}">${previa.cor === null ? "" : html`<input type="hidden" name="cor" value="${previa.cor}">`}${botao("Publicar")}`,
})}
<a href="/painel/aparencia/cliente?${queryDoTema(previa)}">Ver a página do cliente com este visual</a>
<a href="/painel/aparencia">Descartar</a>
</div>
</div>`;
  }

  function aviso(chave: ChaveSucesso | null): HtmlSeguro {
    return chave ? avisoOk(SUCESSOS[chave]) : html``;
  }

  /** A tela principal com a mensagem fixa de escolha (400), sempre com o tema publicado. */
  function responderErroDeEscolha(req: FastifyRequest, reply: FastifyReply): FastifyReply {
    const publicado = temaDaRequisicao(req);
    return entregar(req, reply, {
      status: 400,
      tema: publicado,
      titulo: "Aparência",
      conteudo: (csrf) => telaPrincipal(csrf, publicado, publicado, avisoErro(MSG_ESCOLHA)),
    });
  }

  app.get<{ Querystring: { ok?: unknown; estilo?: unknown; cor?: unknown; pronta?: unknown } }>(
    "/painel/aparencia",
    guarda,
    async (req, reply) => {
      const publicado = temaDaRequisicao(req);
      const pediu = pediuTema(req.query);
      if (!pediu) {
        const chave = ehChaveSucesso(req.query.ok) ? req.query.ok : null;
        return entregar(req, reply, {
          tema: publicado,
          titulo: "Aparência",
          conteudo: (csrf) => telaPrincipal(csrf, publicado, publicado, aviso(chave)),
        });
      }
      const previa = temaDoPedido(req.query);
      if (previa === null) {
        return responderErroDeEscolha(req, reply);
      }
      return entregar(req, reply, {
        tema: previa,
        titulo: "Prévia da aparência",
        conteudo: (csrf) => telaPrevia(csrf, previa),
      });
    },
  );

  // Página pública de exemplo: a mesma moldura do cliente, com o nome real e horários fictícios. Não lê agenda.
  app.get<{ Querystring: { estilo?: unknown; cor?: unknown; pronta?: unknown } }>(
    "/painel/aparencia/cliente",
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const pediu = pediuTema(req.query);
      const tema = pediu ? temaDoPedido(req.query) : temaDaRequisicao(req);
      if (tema === null) {
        return reply
          .code(400)
          .type("text/html; charset=utf-8")
          .send(paginaErro(400, "Prévia indisponível", MSG_ESCOLHA));
      }
      const dados = await lerEmpresa(empresaId);
      if (dados === null) {
        return reply
          .code(404)
          .type("text/html; charset=utf-8")
          .send(paginaErro(404, "Empresa não encontrada", "A empresa não existe mais."));
      }
      return reply.type("text/html; charset=utf-8").send(
        renderizarPaginaPublica({
          tema,
          negocio: dados.nome,
          sobre: "Agende o seu horário",
          conteudo: html`<div class="ax-cartao">
<p class="ax-nota"><strong>Prévia: só você vê esta página.</strong> Os serviços e os horários são de exemplo.</p>
<h2 class="pn-pub-h">Serviço de exemplo 1</h2>
<p class="ax-intro">Horários: 09:00, 10:30 e 14:00</p>
<h2 class="pn-pub-h">Serviço de exemplo 2</h2>
<p class="ax-intro">Horários: 15:00 e 16:30</p>
</div>`,
        }),
      );
    },
  );

  app.post("/painel/aparencia", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const atorId = sessaoDaRequisicao(req).contaId;
    const pedido = temaDoPedido(corpoDe(req.body));
    if (pedido === null) {
      return responderErroDeEscolha(req, reply);
    }
    const resultado = await salvarTema(empresaId, atorId, pedido);
    if (resultado === "inexistente") {
      return reply
        .code(404)
        .type("text/html; charset=utf-8")
        .send(paginaErro(404, "Empresa não encontrada", "A empresa não existe mais."));
    }
    return reply.redirect("/painel/aparencia?ok=aparencia", 303);
  });

  app.post("/painel/aparencia/padrao", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const atorId = sessaoDaRequisicao(req).contaId;
    const resultado = await salvarTema(empresaId, atorId, TEMA_PADRAO);
    if (resultado === "inexistente") {
      return reply
        .code(404)
        .type("text/html; charset=utf-8")
        .send(paginaErro(404, "Empresa não encontrada", "A empresa não existe mais."));
    }
    return reply.redirect("/painel/aparencia?ok=padrao", 303);
  });
}
