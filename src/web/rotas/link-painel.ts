import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ErroSemPermissao, type LinkDaEmpresa } from "../../db/plataforma.ts";
import { avisoOk, botao, caixaSimples, formulario } from "../formularios.ts";
import { exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";

/**
 * Tela do dono para o link público de horários (`/painel/link`). Só o dono da empresa, ou o
 * administrador Axiordos atuando nela, mexe aqui; funcionário recebe 403 (guarda
 * `exigirConfigurador`). A empresa vem SEMPRE da sessão: as funções do banco recebem o hash da
 * sessão, e nada da URL nem do corpo escolhe a empresa. Toda mudança vai à auditoria com o ator
 * da sessão (feito no banco, sem o código).
 *
 * Mensagens de sucesso por chave fixa na URL (`?ok=`), nunca texto livre. O código aparece só
 * aqui, para o dono copiar (D1); nunca vai a log nem à auditoria.
 */

const SUCESSOS = {
  criado: "O link foi criado e está ligado. Copie o endereço e envie aos seus clientes.",
  ligado: "O link está ligado.",
  desligado: "O link foi desligado. Quem abrir o endereço vai ver que a página não existe.",
  novo: "Pronto: este é o novo endereço. O endereço antigo deixou de funcionar.",
  precos_sim: "O link passa a mostrar os preços dos serviços.",
  precos_nao: "O link não mostra mais os preços dos serviços.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

function semPermissao(reply: FastifyReply): FastifyReply {
  return reply
    .code(403)
    .type("text/html; charset=utf-8")
    .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
}

export function registrarLinkPainel(app: FastifyInstance): void {
  const { config } = app.painel;
  const guarda = { preHandler: exigirConfigurador };

  function entregar(
    req: FastifyRequest,
    reply: FastifyReply,
    p: { titulo: string; conteudo: (csrf: string) => HtmlSeguro },
  ): FastifyReply {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    return reply.type("text/html; charset=utf-8").send(
      renderizarPagina({
        titulo: p.titulo,
        sobretitulo: "Configuração",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao),
        sair: { csrf },
        conteudo: p.conteudo(csrf),
      }),
    );
  }

  const enderecoPublico = (codigo: string): string => `${config.painelUrlBase}/agendar/${codigo}`;

  function conteudoDoLink(csrf: string, link: LinkDaEmpresa | null, ok: ChaveSucesso | null) {
    const aviso = ok ? avisoOk(SUCESSOS[ok]) : "";
    const intro = html`<p class="ax-intro">Um endereço que você manda aos clientes. Quem abrir vê os horários livres do seu negócio, sem precisar entrar em nada.</p>
<p class="ax-nota">Por ali o cliente só consulta: para marcar, ele fala com o seu estabelecimento. Compromissos pessoais e horários já marcados aparecem só como "indisponível".</p>`;
    if (link === null) {
      return html`<div class="ax-cartao">
${aviso}
${intro}
<p class="ax-nota">O link ainda não foi criado.</p>
${formulario({ acao: "/painel/link/criar", csrf, filhos: botao("Ligar o link") })}
</div>`;
    }
    const estado = link.ativo
      ? html`<span class="ax-selo ok">Ligado</span>`
      : html`<span class="ax-selo vazado">Desligado</span>`;
    const explicacao = link.ativo
      ? html`<p class="ax-nota">Quem abrir este endereço vê os horários.</p>`
      : html`<p class="ax-nota">Enquanto estiver desligado, este endereço mostra "página não encontrada". Ao religar, volta o mesmo endereço.</p>`;
    return html`<div class="ax-cartao">
${aviso}
${intro}
<div class="pn-bloco">
<h2>Estado do link ${estado}</h2>
${explicacao}
${
  link.ativo
    ? formulario({ acao: "/painel/link/desligar", csrf, filhos: botao("Desligar", "linha") })
    : formulario({ acao: "/painel/link/ligar", csrf, filhos: botao("Religar") })
}
</div>
<div class="pn-bloco">
<h2>Endereço para copiar</h2>
<label class="ax-campo"><span>Selecione e copie</span>
<input type="text" class="pn-endereco" readonly value="${enderecoPublico(link.codigo)}" spellcheck="false" autocomplete="off" aria-label="Endereço do link de horários">
</label>
<p class="pn-links"><a href="/painel/link/novo">Gerar novo endereço</a></p>
</div>
<div class="pn-bloco">
<h2>Preços</h2>
${formulario({
  acao: "/painel/link/precos",
  csrf,
  filhos: html`${caixaSimples({ nome: "mostrar_precos", valor: "1", texto: "Mostrar preços no link", marcada: link.mostrarPrecos })}
<p class="pn-ajuda">Desmarcado, o cliente vê o nome e a duração dos serviços, sem preço.</p>
${botao("Salvar", "linha")}`,
})}
</div>
</div>`;
  }

  app.get<{ Querystring: { ok?: unknown } }>("/painel/link", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    let link: LinkDaEmpresa | null;
    try {
      link = await app.painel.plataforma.linkDaEmpresa(sessao.tokenHash);
    } catch (erro) {
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    const ok = ehChaveSucesso(req.query.ok) ? req.query.ok : null;
    return entregar(req, reply, {
      titulo: "Link de horários",
      conteudo: (csrf) => conteudoDoLink(csrf, link, ok),
    });
  });

  /** Chama a função do banco com o hash da sessão; falta de permissão vira 403. */
  async function executar(
    req: FastifyRequest,
    reply: FastifyReply,
    fn: (hash: Buffer) => Promise<unknown>,
    ok: ChaveSucesso,
  ): Promise<FastifyReply> {
    let resultado: unknown;
    try {
      resultado = await fn(sessaoDaRequisicao(req).tokenHash);
    } catch (erro) {
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    // `null`: ainda não há link, nada mudou; volta para a tela sem mensagem de sucesso.
    if (resultado === null) {
      return reply.redirect("/painel/link", 303);
    }
    return reply.redirect(`/painel/link?ok=${ok}`, 303);
  }

  const plataforma = () => app.painel.plataforma;

  // Criar só quando ainda não existe: `gerarLink` troca o código de quem já tem link.
  app.post("/painel/link/criar", guarda, async (req, reply) => {
    try {
      const existente = await plataforma().linkDaEmpresa(sessaoDaRequisicao(req).tokenHash);
      if (existente !== null) {
        return reply.redirect("/painel/link", 303);
      }
    } catch (erro) {
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    return executar(req, reply, (h) => plataforma().gerarLink(h), "criado");
  });

  app.post("/painel/link/ligar", guarda, (req, reply) =>
    executar(req, reply, (h) => plataforma().definirLinkAtivo(h, true), "ligado"),
  );

  app.post("/painel/link/desligar", guarda, (req, reply) =>
    executar(req, reply, (h) => plataforma().definirLinkAtivo(h, false), "desligado"),
  );

  app.post("/painel/link/precos", guarda, (req, reply) => {
    const corpo = req.body as Record<string, unknown> | null | undefined;
    const mostrar = corpo?.mostrar_precos === "1";
    return executar(
      req,
      reply,
      (h) => plataforma().definirPrecosLink(h, mostrar),
      mostrar ? "precos_sim" : "precos_nao",
    );
  });

  // Gerar novo endereço: confirmação por GET, depois POST. O endereço antigo deixa de valer.
  app.get("/painel/link/novo", guarda, async (req, reply) => {
    let link: LinkDaEmpresa | null;
    try {
      link = await plataforma().linkDaEmpresa(sessaoDaRequisicao(req).tokenHash);
    } catch (erro) {
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    if (link === null) {
      return reply.redirect("/painel/link", 303);
    }
    return entregar(req, reply, {
      titulo: "Gerar novo endereço",
      conteudo: (csrf) => html`<div class="ax-cartao">
<p class="ax-intro">O endereço atual vai parar de funcionar.</p>
<p class="ax-nota">Quem tiver o endereço antigo (mensagens, redes sociais, cartões) vai ver "página não encontrada". Depois de gerar, envie o novo endereço aos seus clientes. Se o link estiver desligado, ele continua desligado.</p>
${formulario({ acao: "/painel/link/novo", csrf, filhos: botao("Gerar novo endereço") })}
<p class="pn-links"><a href="/painel/link">Voltar sem mudar nada</a></p>
</div>`,
    });
  });

  // Sem link existente, gerar equivale a criar: a mensagem não fala em "novo endereço".
  app.post("/painel/link/novo", guarda, async (req, reply) => {
    let existia: boolean;
    try {
      existia = (await plataforma().linkDaEmpresa(sessaoDaRequisicao(req).tokenHash)) !== null;
    } catch (erro) {
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    return executar(req, reply, (h) => plataforma().gerarLink(h), existia ? "novo" : "criado");
  });
}
