import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { lerProfissional } from "../db/agenda.ts";
import type { EscopoProfissional } from "../db/com-empresa.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { Papel } from "../dominio/papel.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { paginaErro } from "./layout.ts";
import {
  carregarSessao,
  empresaEfetiva,
  lerTokenSessao,
  limparCookieSessao,
  type SessaoAtual,
} from "./sessao.ts";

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

const escopos = new WeakMap<FastifyRequest, EscopoProfissional>();

/** Texto da página quando o acesso do profissional à agenda está pausado (profissional desativado). */
export const MENSAGEM_ACESSO_PAUSADO =
  "Seu acesso à agenda está pausado. Fale com o dono do negócio.";
/** Texto para a conta de funcionário que ainda não está ligada a um profissional. */
export const MENSAGEM_SEM_VINCULO =
  "Sua conta ainda não está ligada a um profissional da agenda. Peça ao dono do negócio.";

function responder403(
  reply: Parameters<preHandlerAsyncHookHandler>[1],
  titulo: string,
  texto: string,
) {
  return reply
    .code(403)
    .type("text/html; charset=utf-8")
    .send(paginaErro(403, titulo, texto));
}

/**
 * Guarda das rotas do profissional (`/painel/minha-agenda`, `/painel/meus-compromissos`): exige
 * sessão, papel funcionário, conta ligada a um profissional e esse profissional ATIVO. A atividade
 * é relida do banco a cada requisição (desativar corta o acesso na hora; reativar o devolve sem
 * novo login). Sem sessão: 303 para /entrar. Dono, administrador, funcionário sem vínculo e
 * profissional desativado: 403. Depois dela, `escopoDaRequisicao(req)` dá empresa e profissional,
 * SEMPRE os da sessão: nada vem do corpo, da URL nem da query.
 */
export const exigirProfissional: preHandlerAsyncHookHandler = async function guardaProfissional(
  req,
  reply,
) {
  const resposta = await exigirSessao.call(this, req, reply);
  if (resposta !== undefined || reply.sent) {
    return resposta;
  }
  const sessao = sessaoDaRequisicao(req);
  if (sessao.papel !== "funcionario" || sessao.empresaId === null) {
    return responder403(reply, "Acesso negado", "Você não tem permissão para ver esta página.");
  }
  const profissionalId = lerUuid(sessao.profissionalId);
  if (profissionalId === null) {
    return responder403(reply, "Acesso negado", MENSAGEM_SEM_VINCULO);
  }
  const escopo: EscopoProfissional = { empresaId: sessao.empresaId, profissionalId };
  const profissional = await lerProfissional(escopo, profissionalId);
  if (profissional === null || !profissional.ativo) {
    return responder403(reply, "Acesso pausado", MENSAGEM_ACESSO_PAUSADO);
  }
  escopos.set(req, escopo);
};

/**
 * Escopo do profissional da requisição: empresa e profissional da SESSÃO. Só vale depois de
 * `exigirProfissional`; lança se a rota esqueceu a guarda (falha fechada: erro 500, nunca uma
 * página sem escopo).
 */
export function escopoDaRequisicao(req: FastifyRequest): EscopoProfissional {
  const escopo = escopos.get(req);
  if (!escopo) {
    throw new Error("escopoDaRequisicao chamado sem exigirProfissional na rota");
  }
  return escopo;
}
