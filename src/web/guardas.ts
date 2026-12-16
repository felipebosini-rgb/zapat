import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { Papel } from "../dominio/papel.ts";
import { paginaErro } from "./layout.ts";
import { carregarSessao, lerTokenSessao, limparCookieSessao, type SessaoAtual } from "./sessao.ts";

const guardadas = new WeakMap<FastifyRequest, SessaoAtual>();

/**
 * Sessão já validada por exigirSessao/exigirPapel nesta requisição. Lança se a rota esqueceu o guarda
 * (falha fechada: erro 500 em vez de página sem dono).
 */
export function sessaoDaRequisicao(req: FastifyRequest): SessaoAtual {
  const sessao = guardadas.get(req);
  if (!sessao) {
    throw new Error("sessaoDaRequisicao chamado sem exigirSessao/exigirPapel na rota");
  }
  return sessao;
}

/**
 * Guarda de rota: sem sessão válida, redireciona (303) para /entrar e apaga cookie inválido.
 * Uso: `app.get("/painel", { preHandler: exigirSessao }, handler)`; no handler, `sessaoDaRequisicao(req)`.
 */
export const exigirSessao: preHandlerAsyncHookHandler = async (req, reply) => {
  const sessao = await carregarSessao(req);
  if (sessao === null) {
    if (
      lerTokenSessao(req, req.server.painel.config) !== null ||
      req.cookies[req.server.painel.config.cookieSessao.nome]
    ) {
      limparCookieSessao(reply, req.server.painel.config);
    }
    return reply.redirect("/entrar", 303);
  }
  guardadas.set(req, sessao);
};

/**
 * Guarda de rota: exige sessão E um dos papéis. Sem sessão: /entrar (303). Papel errado: 403.
 * Uso: `app.get("/admin", { preHandler: exigirPapel("admin_axiordos") }, handler)`.
 */
export function exigirPapel(...papeis: readonly Papel[]): preHandlerAsyncHookHandler {
  return async function guardaPapel(req, reply) {
    const resposta = await exigirSessao.call(this, req, reply);
    if (resposta !== undefined || reply.sent) {
      return resposta;
    }
    const sessao = sessaoDaRequisicao(req);
    if (!papeis.includes(sessao.papel)) {
      return reply
        .code(403)
        .type("text/html; charset=utf-8")
        .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
    }
  };
}
