import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ConfigPainel } from "../config.ts";
import {
  CAMPO_CSRF,
  csrfDaPreSessao,
  csrfDaSessao,
  csrfPreSessaoValido,
  csrfSessaoValido,
} from "../seguranca/csrf.ts";
import { origemPermitida } from "../seguranca/origem.ts";
import { gerarToken, pareceToken } from "../seguranca/token.ts";
import { paginaErro } from "./layout.ts";
import { lerTokenSessao } from "./sessao.ts";

const METODOS_SEGUROS = new Set(["GET", "HEAD", "OPTIONS"]);
const DURACAO_PRE_SESSAO_SEGUNDOS = 2 * 60 * 60;

/**
 * Token `_csrf` para pôr num formulário desta resposta.
 * - Quem tem cookie de sessão: derivado dele (csrfDaSessao).
 * - Os demais: derivado do cookie anônimo de pré-sessão, criado aqui se ainda não existir.
 * Chame ao renderizar qualquer página com formulário POST.
 */
export function csrfParaFormulario(
  req: FastifyRequest,
  reply: FastifyReply,
  config: ConfigPainel,
): string {
  const tokenSessao = lerTokenSessao(req, config);
  if (tokenSessao !== null) {
    return csrfDaSessao(tokenSessao);
  }
  let tokenPre = req.cookies[config.cookiePre.nome];
  if (!pareceToken(tokenPre)) {
    tokenPre = gerarToken();
    reply.setCookie(config.cookiePre.nome, tokenPre, {
      httpOnly: true,
      secure: config.cookieSessao.seguro,
      sameSite: "lax",
      path: "/",
      maxAge: DURACAO_PRE_SESSAO_SEGUNDOS,
    });
  }
  return csrfDaPreSessao(tokenPre);
}

function csrfRequisicaoValido(req: FastifyRequest, config: ConfigPainel): boolean {
  const corpo = req.body as Record<string, unknown> | null | undefined;
  const enviado = corpo?.[CAMPO_CSRF];
  const tokenSessao = lerTokenSessao(req, config);
  if (tokenSessao !== null && csrfSessaoValido(tokenSessao, enviado)) {
    return true;
  }
  // O token da pré-sessão (cookie anônimo) só vale nas rotas que o declaram (as de antes do login).
  if (!req.routeOptions.config.csrfPreSessao) {
    return false;
  }
  const tokenPre = req.cookies[config.cookiePre.nome];
  return pareceToken(tokenPre) && csrfPreSessaoValido(tokenPre, enviado);
}

/**
 * Registra, para TODA rota registrada depois, a defesa contra CSRF em métodos que mudam estado:
 * 1. onRequest: Origin/Sec-Fetch-Site (origem.ts) contra PAINEL_URL_BASE; falha = 403.
 * 2. preValidation: `_csrf` do corpo confere com o cookie de sessão; o da pré-sessão só nas rotas com
 *    `config: { csrfPreSessao: true }` (/entrar, /esqueci-senha, /redefinir, /sair); falha = 403.
 * Rotas que não vêm de navegador (ex.: webhook da Meta) optam por sair com `config: { semProtecaoCsrf: true }`.
 * Os formulários públicos do link (sem sessão e sem cookie) optam por `config: { semTokenCsrf: true }`:
 * pulam só o `_csrf` e continuam sujeitas à checagem de origem do passo 1.
 * Também remove o parser de JSON: só formulários (application/x-www-form-urlencoded) são aceitos.
 */
export function registrarProtecao(app: FastifyInstance, config: ConfigPainel): void {
  app.addHook("onRequest", async (req, reply) => {
    if (METODOS_SEGUROS.has(req.method) || req.routeOptions.config.semProtecaoCsrf) {
      return;
    }
    const permitida = origemPermitida(
      {
        origin: firstHeader(req.headers.origin),
        secFetchSite: firstHeader(req.headers["sec-fetch-site"]),
      },
      config.painelUrlBase,
    );
    if (!permitida) {
      req.log.warn("POST recusado: origem não permitida");
      return reply
        .code(403)
        .type("text/html; charset=utf-8")
        .send(paginaErro(403, "Pedido recusado", "A origem deste pedido não é permitida."));
    }
  });

  app.addHook("preValidation", async (req, reply) => {
    if (
      METODOS_SEGUROS.has(req.method) ||
      req.routeOptions.config.semProtecaoCsrf ||
      req.routeOptions.config.semTokenCsrf
    ) {
      return;
    }
    if (!csrfRequisicaoValido(req, config)) {
      req.log.warn("POST recusado: _csrf ausente ou inválido");
      return reply
        .code(403)
        .type("text/html; charset=utf-8")
        .send(
          paginaErro(
            403,
            "Formulário expirado",
            "Não foi possível confirmar este envio. Volte, recarregue a página e tente de novo.",
          ),
        );
    }
  });
}

function firstHeader(valor: string | string[] | undefined): string | undefined {
  return Array.isArray(valor) ? valor[0] : valor;
}
