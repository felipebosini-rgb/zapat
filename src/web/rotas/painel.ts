import type { FastifyInstance } from "fastify";
import { lerProfissional } from "../../db/agenda.ts";
import { comEmpresa } from "../../db/index.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { botao, formulario } from "../formularios.ts";
import {
  exigirSessao,
  MENSAGEM_ACESSO_PAUSADO,
  MENSAGEM_SEM_VINCULO,
  sessaoDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";
import { empresaEfetiva } from "../sessao.ts";

/** Nome da empresa, lido dentro do contexto dela (RLS). `null` se a linha não aparece. */
async function nomeDaEmpresa(empresaId: EmpresaId): Promise<string | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ nome: string }>(
      "SELECT nome FROM public.empresas WHERE id = $1",
      [empresaId],
    );
    return rows[0]?.nome ?? null;
  });
}

/** Atalhos para as telas de configuração (dono, ou administrador atuando na empresa). */
function linksDeConfiguracao(): HtmlSeguro {
  return html`<p class="pn-links"><a href="/painel/agenda">Agenda</a><a href="/painel/empresa">Dados da empresa</a><a href="/painel/servicos">Serviços</a><a href="/painel/horarios">Horários de funcionamento</a></p>`;
}

/**
 * Início do painel. A empresa vem SEMPRE da sessão (`empresaEfetiva`): nenhum parâmetro da URL ou
 * do formulário escolhe a empresa. Dono: início simples com o nome da empresa. Funcionário ligado a
 * um profissional ativo: 303 para a própria agenda; com o profissional desativado: aviso de acesso
 * pausado; sem vínculo: agenda (em breve). Administrador: só aqui se estiver atuando numa empresa;
 * senão vai para /admin.
 */
export function registrarPainel(app: FastifyInstance): void {
  const { config } = app.painel;

  app.get("/painel", { preHandler: exigirSessao }, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    const empresaId = empresaEfetiva(sessao);

    if (sessao.papel === "admin_axiordos" && empresaId === null) {
      return reply.redirect("/admin", 303);
    }

    // Funcionário ligado a um profissional: a agenda dele (se ele segue ativo) ou o aviso de pausa.
    let acessoPausado = false;
    if (sessao.papel === "funcionario" && empresaId !== null) {
      const profissionalId = lerUuid(sessao.profissionalId);
      if (profissionalId !== null) {
        const profissional = await lerProfissional({ empresaId, profissionalId }, profissionalId);
        if (profissional?.ativo) {
          return reply.redirect("/painel/minha-agenda", 303);
        }
        acessoPausado = true;
      }
    }

    const nomeEmpresa = empresaId === null ? null : await nomeDaEmpresa(empresaId);
    const empresa = nomeEmpresa ?? "sua empresa";

    let titulo: string;
    let conteudo: HtmlSeguro;
    if (sessao.papel === "funcionario" && acessoPausado) {
      titulo = "Acesso pausado";
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Olá, ${sessao.nome}.</p><p class="ax-nota">${MENSAGEM_ACESSO_PAUSADO}</p></div>`;
    } else if (sessao.papel === "funcionario") {
      titulo = "Sua agenda (em breve)";
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Olá, ${sessao.nome}.</p><p class="ax-nota">${MENSAGEM_SEM_VINCULO}</p></div>`;
    } else if (sessao.papel === "admin_axiordos") {
      titulo = empresa;
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Você está vendo o painel de ${empresa} como administrador da Axiordos.</p>
${formulario({ acao: "/admin/parar-atuar", csrf, filhos: botao("Parar de atuar nesta empresa", "linha") })}
${linksDeConfiguracao()}
<p class="pn-links"><a href="/admin">Voltar para a administração</a></p></div>`;
    } else {
      titulo = empresa;
      conteudo = html`<div class="ax-cartao"><p class="ax-intro">Olá, ${sessao.nome}. Este é o painel de ${empresa}.</p><p class="ax-nota">Aqui você configura o seu negócio.</p>
${linksDeConfiguracao()}</div>`;
    }

    return reply.type("text/html; charset=utf-8").send(
      renderizarPagina({
        titulo,
        sobretitulo: sessao.papel === "admin_axiordos" ? "Empresa em atuação" : "Painel",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: acessoPausado ? [] : navegacaoDoPainel(sessao),
        sair: { csrf },
        conteudo,
      }),
    );
  });
}
