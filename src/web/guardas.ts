import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { temaDaEmpresa } from "../db/aparencia.ts";
import { TEMA_PADRAO, type Tema } from "../dominio/aparencia.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { Papel } from "../dominio/papel.ts";
import { paginaErro, paginaNaoEncontrada } from "./layout.ts";
import {
  carregarSessao,
  empresaEfetiva,
  lerTokenSessao,
  limparCookieSessao,
  type SessaoAtual,
} from "./sessao.ts";

const guardadas = new WeakMap<FastifyRequest, SessaoAtual>();
const temasDaRequisicao = new WeakMap<FastifyRequest, Tema>();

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
  // A aparência da empresa da sessão é lida aqui, uma vez, para as páginas (que são síncronas).
  temasDaRequisicao.set(req, await temaDaEmpresaDaSessao(sessao));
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

/**
 * Guarda das rotas de configuração da empresa (`/painel/empresa`, `/painel/servicos`,
 * `/painel/horarios`): só o dono da empresa, ou o administrador Axiordos atuando numa empresa.
 * Funcionário: 403 (nunca configura). Administrador sem empresa em atuação: 303 para /admin, onde
 * escolhe a empresa. Sem sessão: 303 para /entrar. Depois dela, `empresaDaConfiguracao(req)` dá a empresa.
 */
export const exigirConfigurador: preHandlerAsyncHookHandler = async function guardaConfigurador(
  req,
  reply,
) {
  const resposta = await exigirSessao.call(this, req, reply);
  if (resposta !== undefined || reply.sent) {
    return resposta;
  }
  const sessao = sessaoDaRequisicao(req);
  if (sessao.papel === "admin_axiordos" && sessao.empresaAtuacaoId === null) {
    return reply.redirect("/admin", 303);
  }
  if (sessao.papel === "funcionario" || empresaEfetiva(sessao) === null) {
    return reply
      .code(403)
      .type("text/html; charset=utf-8")
      .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
  }
};

/**
 * Empresa da requisição de configuração: SEMPRE a da sessão (`empresaEfetiva`), nunca do corpo nem
 * da URL. Só vale depois de `exigirConfigurador`; lança se faltar (falha fechada: 500).
 */
export function empresaDaConfiguracao(req: FastifyRequest): EmpresaId {
  const empresaId = empresaEfetiva(sessaoDaRequisicao(req));
  if (empresaId === null) {
    throw new Error("empresaDaConfiguracao chamado sem exigirConfigurador na rota");
  }
  return empresaId;
}

/** Aparência da empresa da sessão; sem empresa efetiva (admin sem atuação), o padrão. */
async function temaDaEmpresaDaSessao(sessao: SessaoAtual): Promise<Tema> {
  const empresaId = empresaEfetiva(sessao);
  return empresaId === null ? TEMA_PADRAO : temaDaEmpresa(empresaId);
}

/**
 * Aparência da empresa da requisição, já lida por exigirSessao (que roda antes de toda rota de
 * painel). Lança se a rota esqueceu o guarda (falha fechada: 500, como `sessaoDaRequisicao`).
 */
export function temaDaRequisicao(req: FastifyRequest): Tema {
  const tema = temasDaRequisicao.get(req);
  if (tema === undefined) {
    throw new Error("temaDaRequisicao chamado sem exigirSessao/exigirPapel na rota");
  }
  return tema;
}

/**
 * Responde o 404 do sistema (o MESMO de um endereço que não existe): status 404, HTML e o corpo de
 * `paginaNaoEncontrada()`. Usado para esconder do funcionário as rotas do financeiro.
 */
export function responderNaoEncontrada(reply: FastifyReply): FastifyReply {
  return reply.code(404).type("text/html; charset=utf-8").send(paginaNaoEncontrada());
}
