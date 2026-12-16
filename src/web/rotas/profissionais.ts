import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  contarAgendamentosFuturos,
  criarProfissional,
  desativarProfissional,
  editarProfissionalComServicos,
  lerProfissional,
  listarProfissionais,
  type Profissional,
  reativarProfissional,
} from "../../db/agenda.ts";
import { listarServicos, type Servico } from "../../db/configuracao.ts";
import {
  ErroEmailJaCadastrado,
  ErroLimiteConvites,
  ErroProfissionalInativo,
  ErroProfissionalInexistente,
  ErroProfissionalJaTemConta,
  ErroSemPermissao,
} from "../../db/plataforma.ts";
import { NOME_PROFISSIONAL_MAX } from "../../dominio/agenda.ts";
import { parseEmail } from "../../dominio/email.ts";
import { temCaractereDeControle } from "../../dominio/texto.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { modeloConvite } from "../../email/modelos.ts";
import { gerarToken, hashToken } from "../../seguranca/token.ts";
import { textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  caixasDeSelecao,
  campoTexto,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import { entregarPagina, idDaUrl, paginaNaoEncontrada, parametro } from "./agenda.ts";

const SO_TEXTO = "Use só letras, números e pontuação.";

const SUCESSOS = {
  criado: "Profissional cadastrado.",
  salvo: "Profissional salvo.",
  desativado: "Profissional desativado. Ele não aparece mais para marcar horários.",
  reativado: "Profissional reativado.",
  convite: "Convite enviado. O link vale 30 minutos.",
  convite_sem_envio:
    "O convite foi criado, mas o e-mail não pôde ser enviado. Peça para a pessoa usar 'Esqueci minha senha' na tela de entrada.",
  ligada: "Esta pessoa já tinha conta. O acesso dela à agenda foi ligado a este profissional.",
  acesso_tirado: "Acesso tirado.",
  acesso_devolvido: "Acesso devolvido.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

/** Valores repetidos de um campo do corpo (caixas de seleção). Só textos. */
function listaDoCorpo(corpo: unknown, campo: string): string[] {
  const v = (corpo as Record<string, unknown> | null | undefined)?.[campo];
  if (typeof v === "string") {
    return [v];
  }
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function textoDeServico(s: Servico): string {
  return s.ativo ? s.nome : `${s.nome} (desativado)`;
}

/**
 * Profissionais no painel: listar, criar, editar (nome e serviços que faz), desativar e reativar.
 * Dono ou administrador atuando; funcionário 403. Nunca se apaga: só desativa.
 */
export function registrarProfissionais(app: FastifyInstance): void {
  const { config, plataforma: plat, enviador } = app.painel;
  const guarda = { preHandler: exigirConfigurador };
  const entregar = (
    req: FastifyRequest,
    reply: FastifyReply,
    p: Parameters<typeof entregarPagina>[3],
  ) => entregarPagina(config, req, reply, { sobretitulo: "Equipe", ...p });

  const semProfissional = (reply: FastifyReply) =>
    paginaNaoEncontrada(
      reply,
      "Profissional não encontrado",
      "Este profissional não foi encontrado na sua empresa.",
    );

  function formularioProfissional(o: {
    csrf: string;
    acao: string;
    servicos: readonly Servico[];
    nome: string;
    marcados: ReadonlySet<string>;
    erros: Record<string, string>;
    textoBotao: string;
  }): HtmlSeguro {
    return formulario({
      acao: o.acao,
      csrf: o.csrf,
      filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do profissional", valor: o.nome, ...(o.erros.nome ? { erro: o.erros.nome } : {}), maximo: NOME_PROFISSIONAL_MAX, autocomplete: "off", ajuda: "Exemplo: Ju." })}
${
  o.servicos.length === 0
    ? html`<p class="ax-nota">Você ainda não cadastrou serviços. <a href="/painel/servicos/novo">Cadastrar um serviço</a>.</p>`
    : caixasDeSelecao({
        nome: "servico",
        rotulo: "Serviços que ele faz",
        opcoes: o.servicos.map((s) => ({
          valor: s.id,
          texto: textoDeServico(s),
          marcado: o.marcados.has(s.id),
        })),
        ...(o.erros.servico ? { erro: o.erros.servico } : {}),
        ajuda: "Marque os serviços que este profissional atende.",
      })
}
${botao(o.textoBotao)}`,
    });
  }

  // ---------------------------------------------------------------------------------------
  // Lista
  // ---------------------------------------------------------------------------------------

  app.get("/painel/profissionais", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const [profissionais, servicos] = await Promise.all([
      listarProfissionais(empresaId),
      listarServicos(empresaId),
    ]);
    const nomes = new Map(servicos.map((s) => [s.id, s.nome]));
    const ok = parametro(req, "ok");
    return entregar(req, reply, {
      titulo: "Profissionais",
      largura: "larga",
      conteudo: () => html`${ehChaveSucesso(ok) ? avisoOk(SUCESSOS[ok]) : ""}
<section class="ax-cartao">
<p class="pn-links"><a class="ax-botao" href="/painel/profissionais/novo">Novo profissional</a></p>
${
  profissionais.length === 0
    ? html`<p class="ax-nota">Você ainda não cadastrou nenhum profissional. Use o botão acima para começar.</p>`
    : html`<table class="ax-tabela">
<thead><tr><th scope="col">Nome</th><th scope="col">Serviços que faz</th><th scope="col">Situação</th><th scope="col"><span class="ax-oculto">Ações</span></th></tr></thead>
<tbody>
${profissionais.map(
  (p) =>
    html`<tr><td>${p.nome}</td><td>${
      p.servicoIds
        .map((id) => nomes.get(id) ?? "")
        .filter(Boolean)
        .join(", ") || "Nenhum"
    }</td><td>${p.ativo ? html`<span class="ax-selo ok">Ativo</span>` : html`<span class="ax-selo vazado">Desativado</span>`}</td><td><a href="/painel/profissionais/${p.id}">Editar</a></td></tr>`,
)}
</tbody></table>`
}
</section>
<p class="pn-links"><a href="/painel/agenda">Voltar para a agenda</a></p>`,
    });
  });

  // ---------------------------------------------------------------------------------------
  // Novo
  // ---------------------------------------------------------------------------------------

  async function paginaNovo(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      status?: number;
      nome: string;
      marcados?: ReadonlySet<string>;
      erros?: Record<string, string>;
    },
  ): Promise<FastifyReply> {
    const servicos = await listarServicos(empresaDaConfiguracao(req));
    // Na criação, todos os serviços ativos vêm marcados.
    const marcados = e.marcados ?? new Set(servicos.filter((s) => s.ativo).map((s) => s.id));
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Novo profissional",
      conteudo: (
        csrf,
      ) => html`<div class="ax-cartao">${formularioProfissional({ csrf, acao: "/painel/profissionais/novo", servicos, nome: e.nome, marcados, erros: e.erros ?? {}, textoBotao: "Cadastrar" })}</div>
<p class="pn-links"><a href="/painel/profissionais">Voltar para os profissionais</a></p>`,
    });
  }

  app.get("/painel/profissionais/novo", guarda, async (req, reply) =>
    paginaNovo(req, reply, { nome: "" }),
  );

  app.post("/painel/profissionais/novo", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const nome = textoDoCorpo(req.body, "nome");
    const escolhidos = listaDoCorpo(req.body, "servico");
    const servicos = await listarServicos(empresaId);
    const conhecidos = new Set(servicos.map((s) => s.id));
    const ids = [...new Set(escolhidos.map((i) => lerUuid(i)))];
    if (ids.some((i) => i === null || !conhecidos.has(i))) {
      return paginaNovo(req, reply, {
        status: 400,
        nome,
        marcados: new Set(escolhidos),
        erros: { servico: "Escolha só serviços da lista." },
      });
    }
    if (temCaractereDeControle(nome)) {
      return paginaNovo(req, reply, {
        status: 400,
        nome,
        marcados: new Set(escolhidos),
        erros: { nome: SO_TEXTO },
      });
    }
    const r = await criarProfissional(empresaId, sessaoDaRequisicao(req).contaId, {
      nome,
      servicoIds: ids as string[],
    });
    if (r.ok) {
      return reply.redirect("/painel/profissionais?ok=criado", 303);
    }
    const marcados = new Set(ids as string[]);
    switch (r.motivo) {
      case "nome_invalido":
        return paginaNovo(req, reply, {
          status: 400,
          nome,
          marcados,
          erros: { nome: `Informe o nome, com até ${NOME_PROFISSIONAL_MAX} letras.` },
        });
      case "nome_repetido":
        return paginaNovo(req, reply, {
          status: 409,
          nome,
          marcados,
          erros: { nome: "Já existe um profissional com este nome." },
        });
      case "servico_inexistente":
        return paginaNovo(req, reply, {
          status: 400,
          nome,
          marcados,
          erros: { servico: "Escolha só serviços da lista." },
        });
      default: {
        const _exaustivo: never = r.motivo;
        return _exaustivo;
      }
    }
  });

  // ---------------------------------------------------------------------------------------
  // Editar, desativar, reativar
  // ---------------------------------------------------------------------------------------

  function acessoAoPainel(o: {
    csrf: string;
    p: Profissional;
    ehDono: boolean;
    acesso: { email: string; situacao: "suspenso" | "convite_pendente" | "ativo" } | null;
  }): HtmlSeguro {
    const { csrf, p, acesso } = o;
    if (!o.ehDono) {
      return html`<p class="ax-nota">O dono do negócio convida os profissionais.</p>`;
    }
    const base = `/painel/profissionais/${p.id}`;
    if (acesso === null) {
      return p.ativo
        ? html`<p class="ax-nota">Convide por e-mail para este profissional ver só a agenda dele.</p>
${formulario({ acao: `${base}/convite`, csrf, filhos: html`${campoTexto({ nome: "email", rotulo: "E-mail do profissional", tipo: "email", valor: "" })}${botao("Enviar convite")}` })}`
        : html`<p class="ax-nota">Reative o profissional para convidar.</p>`;
    }
    if (acesso.situacao === "suspenso") {
      return html`<p>O acesso de ${acesso.email} está pausado.</p>
${formulario({ acao: `${base}/acesso/devolver`, csrf, filhos: botao("Devolver o acesso") })}`;
    }
    const nota =
      acesso.situacao === "convite_pendente"
        ? html`<p class="ax-nota">Convite enviado para ${acesso.email}. Falta definir a senha: o link vale 30 minutos. Se o link vencer, a pessoa usa "Esqueci minha senha" na tela de entrada.</p>`
        : html`<p>${acesso.email} tem acesso ao painel.</p>`;
    return html`${nota}
${formulario({ acao: `${base}/acesso/tirar`, csrf, filhos: botao("Tirar o acesso", "linha") })}`;
  }

  async function paginaEdicao(
    req: FastifyRequest,
    reply: FastifyReply,
    p: Profissional,
    e: {
      status?: number;
      sucesso?: ChaveSucesso;
      erroGeral?: string;
      nome?: string;
      marcados?: ReadonlySet<string>;
      erros?: Record<string, string>;
    },
  ): Promise<FastifyReply> {
    const servicos = await listarServicos(empresaDaConfiguracao(req));
    const sessao = sessaoDaRequisicao(req);
    const ehDono = sessao.papel === "dono";
    const acesso = ehDono
      ? ((await plat.acessoDosProfissionais(sessao.tokenHash)).find(
          (a) => a.profissionalId === p.id,
        ) ?? null)
      : null;
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Editar profissional",
      conteudo: (
        csrf,
      ) => html`${e.sucesso ? avisoOk(SUCESSOS[e.sucesso]) : ""}${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
<p class="pn-links">${p.ativo ? html`<span class="ax-selo ok">Ativo</span>` : html`<span class="ax-selo vazado">Desativado</span>`}</p>
${formularioProfissional({ csrf, acao: `/painel/profissionais/${p.id}`, servicos, nome: e.nome ?? p.nome, marcados: e.marcados ?? new Set(p.servicoIds), erros: e.erros ?? {}, textoBotao: "Salvar" })}
</div>
<div class="ax-cartao">
<h2>Acesso ao painel</h2>
${acessoAoPainel({ csrf, p, ehDono, acesso })}
</div>
<div class="ax-cartao">
${
  p.ativo
    ? html`<p class="ax-nota">Desativar tira o profissional da lista para marcar horários. Os horários que já passaram continuam guardados.</p>
${formulario({ acao: `/painel/profissionais/${p.id}/desativar`, csrf, filhos: botao("Desativar profissional", "linha") })}`
    : html`<p class="ax-nota">Este profissional está desativado. Reative para voltar a marcar horários com ele.</p>
${formulario({ acao: `/painel/profissionais/${p.id}/reativar`, csrf, filhos: botao("Reativar profissional") })}`
}
</div>
<p class="pn-links"><a href="/painel/profissionais">Voltar para os profissionais</a></p>`,
    });
  }

  app.get("/painel/profissionais/:id", guarda, async (req, reply) => {
    const id = idDaUrl(req);
    const p = id === null ? null : await lerProfissional(empresaDaConfiguracao(req), id);
    if (p === null) {
      return semProfissional(reply);
    }
    const ok = parametro(req, "ok");
    return paginaEdicao(req, reply, p, ehChaveSucesso(ok) ? { sucesso: ok } : {});
  });

  app.post("/painel/profissionais/:id", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const ator = sessaoDaRequisicao(req).contaId;
    const id = idDaUrl(req);
    const p = id === null ? null : await lerProfissional(empresaId, id);
    if (id === null || p === null) {
      return semProfissional(reply);
    }
    const nome = textoDoCorpo(req.body, "nome");
    const escolhidos = listaDoCorpo(req.body, "servico");
    const servicos = await listarServicos(empresaId);
    const conhecidos = new Set(servicos.map((s) => s.id));
    const ids = [...new Set(escolhidos.map((i) => lerUuid(i)))];
    if (ids.some((i) => i === null || !conhecidos.has(i))) {
      return paginaEdicao(req, reply, p, {
        status: 400,
        nome,
        marcados: new Set(escolhidos),
        erros: { servico: "Escolha só serviços da lista." },
      });
    }
    const marcados = new Set(ids as string[]);
    if (temCaractereDeControle(nome)) {
      return paginaEdicao(req, reply, p, {
        status: 400,
        nome,
        marcados,
        erros: { nome: SO_TEXTO },
      });
    }
    const r = await editarProfissionalComServicos(empresaId, ator, id, {
      nome,
      servicoIds: [...marcados],
    });
    if (r === "nao_encontrado") {
      return semProfissional(reply);
    }
    if (r === "nome_invalido") {
      return paginaEdicao(req, reply, p, {
        status: 400,
        nome,
        marcados,
        erros: { nome: `Informe o nome, com até ${NOME_PROFISSIONAL_MAX} letras.` },
      });
    }
    if (r === "nome_repetido") {
      return paginaEdicao(req, reply, p, {
        status: 409,
        nome,
        marcados,
        erros: { nome: "Já existe outro profissional com este nome." },
      });
    }
    if (r === "servico_inexistente") {
      return paginaEdicao(req, reply, p, {
        status: 400,
        nome,
        marcados,
        erros: { servico: "Escolha só serviços da lista." },
      });
    }
    return reply.redirect(`/painel/profissionais/${id}?ok=salvo`, 303);
  });

  app.post("/painel/profissionais/:id/desativar", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const p = id === null ? null : await lerProfissional(empresaId, id);
    if (id === null || p === null) {
      return semProfissional(reply);
    }
    const r = await desativarProfissional(empresaId, sessaoDaRequisicao(req).contaId, id);
    if (r === "nao_encontrado") {
      return semProfissional(reply);
    }
    if (r === "com_agendamento_futuro") {
      const n = await contarAgendamentosFuturos(empresaId, id);
      const quantos =
        n === 1 ? "1 horário marcado" : n > 1 ? `${n} horários marcados` : "horários marcados";
      return paginaEdicao(req, reply, p, {
        status: 409,
        erroGeral: `Não dá para desativar agora: ${p.nome} tem ${quantos} daqui para frente. Cancele ou remarque esses horários e tente de novo.`,
      });
    }
    return reply.redirect(`/painel/profissionais/${id}?ok=desativado`, 303);
  });

  app.post("/painel/profissionais/:id/reativar", guarda, async (req, reply) => {
    const id = idDaUrl(req);
    const achou =
      id === null
        ? false
        : await reativarProfissional(
            empresaDaConfiguracao(req),
            sessaoDaRequisicao(req).contaId,
            id,
          );
    if (id === null || !achou) {
      return semProfissional(reply);
    }
    return reply.redirect(`/painel/profissionais/${id}?ok=reativado`, 303);
  });

  // ---------------------------------------------------------------------------------------
  // Acesso do profissional ao painel (só o dono)
  // ---------------------------------------------------------------------------------------

  const semPermissao = (reply: FastifyReply) =>
    reply
      .code(403)
      .type("text/html; charset=utf-8")
      .send(
        paginaErro(
          403,
          "Sem permissão",
          "Só o dono do negócio pode mudar o acesso dos profissionais.",
        ),
      );

  app.post("/painel/profissionais/:id/convite", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    if (sessao.papel !== "dono") {
      return semPermissao(reply);
    }
    const id = idDaUrl(req);
    const p = id === null ? null : await lerProfissional(empresaDaConfiguracao(req), id);
    if (id === null || p === null) {
      return semProfissional(reply);
    }
    const email = parseEmail(textoDoCorpo(req.body, "email"));
    if (email === null) {
      return paginaEdicao(req, reply, p, {
        status: 400,
        erroGeral: "Este e-mail não parece certo.",
      });
    }
    const token = gerarToken();
    let r: Awaited<ReturnType<typeof plat.convidarProfissional>>;
    try {
      r = await plat.convidarProfissional(sessao.tokenHash, {
        profissionalId: id,
        email,
        conviteTokenHash: hashToken(token),
      });
    } catch (erro) {
      const falha = (status: number, texto: string) =>
        paginaEdicao(req, reply, p, { status, erroGeral: texto });
      if (erro instanceof ErroEmailJaCadastrado) {
        return falha(409, "Não foi possível usar este e-mail. Use outro e-mail.");
      }
      if (erro instanceof ErroLimiteConvites) {
        return falha(429, "Você já enviou muitos convites. Tente de novo mais tarde.");
      }
      if (erro instanceof ErroProfissionalInativo) {
        return falha(409, "Este profissional está desativado. Reative antes de convidar.");
      }
      if (erro instanceof ErroProfissionalJaTemConta) {
        return falha(409, "Este profissional já tem acesso ao painel.");
      }
      if (erro instanceof ErroProfissionalInexistente) {
        return semProfissional(reply);
      }
      if (erro instanceof ErroSemPermissao) {
        return semPermissao(reply);
      }
      throw erro;
    }
    if (r.situacao === "ligada") {
      return reply.redirect(`/painel/profissionais/${id}?ok=ligada`, 303);
    }
    let enviado = false;
    try {
      await enviador.enviar(
        modeloConvite({ para: email, nome: p.nome, token, painelUrlBase: config.painelUrlBase }),
      );
      enviado = true;
    } catch (erroEnvio) {
      req.log.error({ err: erroEnvio }, "convite de profissional não enviado");
    }
    return reply.redirect(
      `/painel/profissionais/${id}?ok=${enviado ? "convite" : "convite_sem_envio"}`,
      303,
    );
  });

  async function mudarAcesso(
    req: FastifyRequest,
    reply: FastifyReply,
    ativo: boolean,
  ): Promise<FastifyReply> {
    const sessao = sessaoDaRequisicao(req);
    if (sessao.papel !== "dono") {
      return semPermissao(reply);
    }
    const id = idDaUrl(req);
    let achou = false;
    if (id !== null) {
      try {
        achou = await plat.alterarAcessoProfissional(sessao.tokenHash, id, ativo);
      } catch (erro) {
        if (erro instanceof ErroSemPermissao) {
          return semPermissao(reply);
        }
        throw erro;
      }
    }
    if (id === null || !achou) {
      return semProfissional(reply);
    }
    return reply.redirect(
      `/painel/profissionais/${id}?ok=${ativo ? "acesso_devolvido" : "acesso_tirado"}`,
      303,
    );
  }

  app.post("/painel/profissionais/:id/acesso/tirar", guarda, (req, reply) =>
    mudarAcesso(req, reply, false),
  );
  app.post("/painel/profissionais/:id/acesso/devolver", guarda, (req, reply) =>
    mudarAcesso(req, reply, true),
  );
}
