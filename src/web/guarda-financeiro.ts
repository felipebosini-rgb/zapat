import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { empresaDoFinanceiro, type Solicitante } from "../dominio/financeiro.ts";
import { exigirSessao, responderNaoEncontrada, sessaoDaRequisicao } from "./guardas.ts";
import { empresaEfetiva, type SessaoAtual } from "./sessao.ts";

/**
 * Guarda do financeiro (R15 na porta), num arquivo à parte de `guardas.ts` DE PROPÓSITO: o teste FP6
 * (2.5a) exige que nada alcançado pelo link público e pela secretária importe o domínio do
 * financeiro, e `guardas.ts` é importado por `link-painel.ts`. Aqui ficam só as peças que precisam
 * de `empresaDoFinanceiro`; o 404 (`responderNaoEncontrada`) continua em `guardas.ts`.
 */

/** Quem pede, como o serviço do financeiro o recebe. A empresa vem SÓ da sessão (`empresaEfetiva`). */
function solicitanteDaSessao(sessao: SessaoAtual): Solicitante {
  return { contaId: sessao.contaId, papel: sessao.papel, empresaId: empresaEfetiva(sessao) };
}

/**
 * Guarda das rotas do financeiro (R15 na porta): o financeiro é do dono, ou do administrador
 * Axiordos atuando numa empresa. Em TODA rota `/painel/financeiro*` (GET, HEAD e POST), nesta ordem:
 * 1. sem sessão: 303 para /entrar (como as outras guardas);
 * 2. administrador sem empresa em atuação: 303 para /admin, onde escolhe a empresa;
 * 3. quem não pode ver o financeiro (funcionário, papel desconhecido, dono sem empresa; falha
 *    fechada) recebe o MESMO 404 de um endereço que não existe, nunca 403: com 403 ele
 *    descobriria que a página existe.
 * Não consulta o banco: decide só pela sessão (`empresaDoFinanceiro`). Depois dela, as rotas pegam
 * quem pede com `solicitanteDaRequisicao(req)`; a empresa NUNCA vem da URL nem do formulário.
 * Uso: `{ preHandler: exigirFinanceiro }` explícito em cada rota (o teste G1 confere uma a uma).
 */
export const exigirFinanceiro: preHandlerAsyncHookHandler = async function guardaFinanceiro(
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
  if (empresaDoFinanceiro(solicitanteDaSessao(sessao)) === null) {
    return responderNaoEncontrada(reply);
  }
};

/**
 * Quem pede o financeiro nesta requisição. Só vale depois de `exigirFinanceiro` (ou de outra guarda
 * que carregue a sessão); lança se faltar o guarda (falha fechada: 500).
 */
export function solicitanteDaRequisicao(req: FastifyRequest): Solicitante {
  return solicitanteDaSessao(sessaoDaRequisicao(req));
}
