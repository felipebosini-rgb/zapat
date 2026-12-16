import type { FastifyReply, FastifyRequest } from "fastify";
import type { ConfigPainel } from "../config.ts";
import type { Plataforma } from "../db/plataforma.ts";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { type Papel, parsePapel } from "../dominio/papel.ts";
import { hashToken, pareceToken } from "../seguranca/token.ts";
import "@fastify/cookie";
import "./contexto.ts";

/** Sessão válida, como as páginas a enxergam. */
export interface SessaoAtual {
  readonly contaId: ContaId;
  readonly papel: Papel;
  readonly nome: string;
  readonly email: string;
  /** Empresa da conta (dono/funcionário). null para administrador Axiordos. */
  readonly empresaId: EmpresaId | null;
  /** Empresa em que o administrador está atuando (plataforma.atuar_em_empresa). null se nenhuma. */
  readonly empresaAtuacaoId: EmpresaId | null;
  readonly expiraEm: Date;
  /**
   * Profissional da agenda a que a conta de funcionário está ligada (plataforma.contas.profissional_id).
   * Ausente ou null = sem vínculo. A guarda `exigirProfissional` ainda confere, a cada requisição,
   * se o profissional segue ativo.
   */
  readonly profissionalId?: string | null;
  /** SHA-256 do token do cookie (o que o banco guarda); usado para sair e para atuar em empresa. */
  readonly tokenHash: Buffer;
}

export type DadosSessao = Omit<SessaoAtual, "tokenHash">;

/**
 * Função injetada em criarServidor que consulta o banco (plataforma.sessao_por_token). Deve devolver
 * null para token desconhecido, revogado, expirado (ociosidade ou prazo total) ou conta inativa.
 */
export type BuscarSessao = (tokenHash: Buffer) => Promise<DadosSessao | null>;

/** `BuscarSessao` real: consulta plataforma.sessao_por_token (sessão válida, não ociosa, conta ativa). */
export function buscarSessaoNoBanco(plataforma: Plataforma): BuscarSessao {
  return async (tokenHash) => {
    const s = await plataforma.sessaoPorToken(tokenHash);
    if (s === null) {
      return null;
    }
    return {
      contaId: parseContaId(s.contaId),
      papel: parsePapel(s.papel),
      nome: s.nome,
      email: s.email,
      empresaId: s.empresaId,
      empresaAtuacaoId: s.empresaAtuacaoId,
      expiraEm: s.expiraEm,
      profissionalId: s.profissionalId,
    };
  };
}

/** Empresa cujos dados as páginas devem consultar com comEmpresa(): a da conta, ou a de atuação do admin. */
export function empresaEfetiva(sessao: SessaoAtual): EmpresaId | null {
  return sessao.papel === "admin_axiordos" ? sessao.empresaAtuacaoId : sessao.empresaId;
}

/** Token do cookie de sessão, se existir e tiver a forma certa (43 caracteres base64url). */
export function lerTokenSessao(req: FastifyRequest, config: ConfigPainel): string | null {
  const valor = req.cookies[config.cookieSessao.nome];
  return pareceToken(valor) ? valor : null;
}

/**
 * Grava o cookie de sessão: HttpOnly, SameSite=Lax, Path=/, sem Domain (obrigatório para __Host-),
 * Secure conforme a config (sempre em produção). `maxAgeSegundos` deve acompanhar a expiração do banco.
 */
export function definirCookieSessao(
  reply: FastifyReply,
  config: ConfigPainel,
  token: string,
  maxAgeSegundos: number,
): void {
  reply.setCookie(config.cookieSessao.nome, token, {
    httpOnly: true,
    secure: config.cookieSessao.seguro,
    sameSite: "lax",
    path: "/",
    maxAge: Math.max(0, Math.floor(maxAgeSegundos)),
  });
}

export function limparCookieSessao(reply: FastifyReply, config: ConfigPainel): void {
  reply.clearCookie(config.cookieSessao.nome, {
    httpOnly: true,
    secure: config.cookieSessao.seguro,
    sameSite: "lax",
    path: "/",
  });
}

const carregadas = new WeakMap<FastifyRequest, Promise<SessaoAtual | null>>();

/**
 * Sessão da requisição, consultando o banco (via buscarSessao) uma vez por requisição.
 * null = sem cookie, cookie malformado ou sessão inexistente/expirada/revogada.
 */
export function carregarSessao(req: FastifyRequest): Promise<SessaoAtual | null> {
  let promessa = carregadas.get(req);
  if (!promessa) {
    promessa = buscar(req);
    carregadas.set(req, promessa);
  }
  return promessa;
}

async function buscar(req: FastifyRequest): Promise<SessaoAtual | null> {
  const { config, buscarSessao } = req.server.painel;
  const token = lerTokenSessao(req, config);
  if (token === null) {
    return null;
  }
  const tokenHash = hashToken(token);
  const dados = await buscarSessao(tokenHash);
  return dados === null ? null : { ...dados, tokenHash };
}
