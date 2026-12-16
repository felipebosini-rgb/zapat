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
import { NOME_PROFISSIONAL_MAX } from "../../dominio/agenda.ts";
import { temCaractereDeControle } from "../../dominio/texto.ts";
import { lerUuid } from "../../dominio/uuid.ts";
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
import { entregarPagina, idDaUrl, paginaNaoEncontrada, parametro } from "./agenda.ts";

const SO_TEXTO = "Use só letras, números e pontuação.";

const SUCESSOS = {
  criado: "Profissional cadastrado.",
  salvo: "Profissional salvo.",
  desativado: "Profissional desativado. Ele não aparece mais para marcar horários.",
  reativado: "Profissional reativado.",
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
  const { config } = app.painel;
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
}
