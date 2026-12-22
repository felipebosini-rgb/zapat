import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { comEmpresa } from "../../db/index.ts";
import { lerConversa } from "../../db/secretaria-conversas.ts";
import { telefoneDaConversa } from "../../db/secretaria-painel.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  conferirFoto,
  FOTO_TAMANHO_MAX_BYTES,
  FOTOS_POR_CONVERSA_MAX,
} from "../../dominio/orcamentos.ts";
import { MENSAGEM_TEXTO_MAX } from "../../dominio/secretaria.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { avisoErro } from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import { ehArquivoRecebido, registrarLeitorMultipart } from "../multipart.ts";
import { entregarPagina, naoEncontrada, podeConfigurarSecretaria } from "../secretaria-comum.ts";

/**
 * Foto no simulador (fatia 2.1a, PR C): `POST /painel/secretaria/testar/:conversaId/foto`.
 *
 * Mora num plugin ENCAPSULADO do Fastify: o leitor `multipart/form-data` (`../multipart.ts`) vale só
 * aqui, e o teto do corpo é o `bodyLimit` desta rota (6 MB: a foto de até 5 MB mais a legenda e as
 * margens do formulário). Em qualquer outra rota do painel o multipart continua dando 415.
 *
 * Ordem: Origin (global, antes do corpo) → corpo lido com o teto → `_csrf` (global) → papel (dono ou
 * administrador atuando) → conversa DESTA empresa e de teste → foto conferida pelo CONTEÚDO (nunca
 * pelo nome nem pelo tipo que o navegador diz) → a mesma porta da secretária que a mensagem de
 * texto usa. O modelo nunca vê a imagem. Nada do que o cliente de teste escreve, o nome do arquivo
 * ou os bytes vão para o log.
 */

const URL_TESTAR = "/painel/secretaria/testar";

/** Teto do corpo desta rota: a foto de 5 MB, a legenda e o cabeçalho do formulário cabem com folga. */
export const CORPO_FOTO_MAX_BYTES = 6 * 1024 * 1024;

const TEXTO_5_MB = `${FOTO_TAMANHO_MAX_BYTES / 1024 / 1024} MB`;

/** Avisos que o redirecionamento leva pela URL (as mesmas chaves da conversa de teste). */
const REDIRECIONAMENTO = {
  respondida: "",
  na_fila: "?msg=respondendo",
  calada: "?msg=calada",
} as const;

/** Uma foto da conversa, com o orçamento a que ela foi ligada (`null` = ainda solta). */
export interface FotoDaConversa {
  readonly id: string;
  readonly mensagemSeq: number;
  readonly orcamentoId: string | null;
}

/**
 * As fotos (ainda válidas) de uma conversa. Só ids e números: nada pessoal, nada decifrado. A
 * empresa é a da sessão e vale o isolamento por linha (RLS).
 */
export async function fotosDaConversa(
  empresaId: EmpresaId,
  conversaId: string,
): Promise<FotoDaConversa[]> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{
      id: string;
      mensagem_seq: number;
      orcamento_id: string | null;
    }>(
      `SELECT id, mensagem_seq, orcamento_id
         FROM public.fotos_orcamento
        WHERE empresa_id = $1 AND conversa_id = $2 AND expira_em > clock_timestamp()
        ORDER BY mensagem_seq, id`,
      [empresaId, conversaId],
    );
    return rows.map((l) => ({
      id: l.id,
      mensagemSeq: l.mensagem_seq,
      orcamentoId: l.orcamento_id,
    }));
  });
}

/** Erros do corpo (grande demais, tipo de corpo que a rota não lê, multipart quebrado), sem sessão. */
function tratarErro(erro: FastifyError, req: FastifyRequest, reply: FastifyReply): FastifyReply {
  const codigo = (erro as { statusCode?: unknown }).statusCode;
  const status = typeof codigo === "number" && codigo >= 400 && codigo < 500 ? codigo : 500;
  if (status === 500) {
    req.log.error({ err: erro }, "erro não tratado");
  }
  const [titulo, mensagem] =
    status === 413
      ? ["Foto grande demais", `A foto é grande demais. O limite é de ${TEXTO_5_MB}.`]
      : status === 415
        ? ["Tipo de arquivo não aceito", "Envie uma foto em JPEG, PNG ou WebP."]
        : status === 500
          ? ["Algo deu errado", "Tente de novo em instantes."]
          : ["Pedido inválido", "Não foi possível processar este pedido."];
  return reply
    .code(status)
    .type("text/html; charset=utf-8")
    .send(paginaErro(status, titulo, mensagem));
}

export function registrarSecretariaSimuladorFoto(app: FastifyInstance): void {
  app.register(async (sub) => {
    // O plugin herda os leitores do servidor (só o de formulário comum, com 16 KB). Com o `bodyLimit` de
    // 6 MB da rota, esse leitor herdado aceitaria até 6 MB de `application/x-www-form-urlencoded` antes
    // de qualquer conferência: aqui só entra multipart. Qualquer outro leitor herdado cai fora também.
    for (const tipo of ["application/x-www-form-urlencoded", "application/json", "text/plain"]) {
      if (sub.hasContentTypeParser(tipo)) {
        sub.removeContentTypeParser(tipo);
      }
    }
    registrarLeitorMultipart(sub);
    sub.setErrorHandler(tratarErro);

    function paginaDeErro(
      req: FastifyRequest,
      reply: FastifyReply,
      status: number,
      conversaId: string,
      mensagem: string,
    ): FastifyReply {
      return entregarPagina(req, reply, {
        status,
        titulo: "Testar a secretária",
        conteudo: () =>
          html`${avisoErro(mensagem)}<p class="pn-links"><a href="${URL_TESTAR}/${conversaId}">Voltar para a conversa de teste</a></p>`,
      });
    }

    const paginaDeLimite = (
      req: FastifyRequest,
      reply: FastifyReply,
      conversaId: string,
    ): FastifyReply =>
      paginaDeErro(
        req,
        reply,
        409,
        conversaId,
        `Cada conversa de teste recebe até ${FOTOS_POR_CONVERSA_MAX} fotos. Comece uma nova conversa para enviar mais.`,
      );

    sub.post<{ Params: { conversaId: string } }>(
      `${URL_TESTAR}/:conversaId/foto`,
      {
        // Sessão e papel ANTES de ler o corpo (o corpo tem até 6 MB): anônimo recebe 303 para /entrar e
        // funcionário 403 sem que nada do corpo seja lido. O preHandler repete a guarda (a varredura de
        // guardas olha o preHandler e ele é a garantia de que `sessaoDaRequisicao` vale no handler).
        onRequest: exigirConfigurador,
        preHandler: exigirConfigurador,
        bodyLimit: CORPO_FOTO_MAX_BYTES,
      },
      async (req, reply) => {
        const empresaId = empresaDaConfiguracao(req);
        const sessao = sessaoDaRequisicao(req);
        if (!podeConfigurarSecretaria(sessao)) {
          return reply
            .code(403)
            .type("text/html; charset=utf-8")
            .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
        }
        const naoAchou = (): FastifyReply =>
          naoEncontrada(
            reply,
            "Conversa não encontrada",
            "Esta conversa de teste não foi encontrada na sua empresa.",
          );

        // A conversa da URL só vale se for DESTA empresa e do simulador.
        const conversaId = lerUuid(req.params.conversaId);
        if (conversaId === null) {
          return naoAchou();
        }
        const conversa = await lerConversa(empresaId, conversaId);
        if (conversa === null || !conversa.teste || conversa.canal !== "simulador") {
          return naoAchou();
        }
        const { secretaria } = req.server.painel;
        if (secretaria === null) {
          return reply.redirect(URL_TESTAR, 303);
        }

        const corpo = (req.body ?? {}) as Record<string, unknown>;
        const arquivo = corpo.foto;
        if (!ehArquivoRecebido(arquivo)) {
          return paginaDeErro(req, reply, 400, conversa.id, "Escolha uma foto para enviar.");
        }
        const legenda = (typeof corpo.texto === "string" ? corpo.texto : "")
          .replace(/\r\n?/g, "\n")
          .trim();
        if (legenda.length > MENSAGEM_TEXTO_MAX) {
          return paginaDeErro(
            req,
            reply,
            400,
            conversa.id,
            `Use no máximo ${MENSAGEM_TEXTO_MAX.toLocaleString("pt-BR")} letras na legenda.`,
          );
        }
        if (!conversa.orcamentosLigados) {
          return paginaDeErro(
            req,
            reply,
            409,
            conversa.id,
            "Esta conversa de teste não recebe fotos, porque a empresa não tinha orçamentos configurados quando ela começou. Configure os orçamentos e comece uma nova conversa.",
          );
        }
        if (conversa.janelaFim.getTime() <= Date.now()) {
          return paginaDeErro(
            req,
            reply,
            409,
            conversa.id,
            "Esta conversa de teste terminou. Comece uma nova conversa.",
          );
        }

        // O tipo vem do CONTEÚDO: nem o nome do arquivo nem o tipo que o navegador declara valem.
        const conferida = conferirFoto(arquivo.bytes);
        if (!conferida.ok) {
          switch (conferida.motivo) {
            case "grande":
              return paginaDeErro(
                req,
                reply,
                413,
                conversa.id,
                `A foto é grande demais. O limite é de ${TEXTO_5_MB}.`,
              );
            case "tipo_invalido":
              return paginaDeErro(
                req,
                reply,
                415,
                conversa.id,
                "Este arquivo não é uma foto aceita. Envie uma foto em JPEG, PNG ou WebP.",
              );
            case "vazia":
              return paginaDeErro(req, reply, 400, conversa.id, "Escolha uma foto para enviar.");
            default: {
              const _exaustivo: never = conferida.motivo;
              return _exaustivo;
            }
          }
        }

        // Aviso amigável do limite; quem garante o limite de verdade é o banco, na mesma transação.
        const fotos = await fotosDaConversa(empresaId, conversa.id);
        if (fotos.length >= FOTOS_POR_CONVERSA_MAX) {
          return paginaDeLimite(req, reply, conversa.id);
        }

        const telefone = await telefoneDaConversa(empresaId, conversa.id);
        if (telefone === null) {
          return naoAchou();
        }
        const r = await secretaria.receber({
          empresaId,
          canal: "simulador",
          telefone,
          texto: legenda,
          iniciadaPor: sessao.contaId,
          foto: { bytes: arquivo.bytes, tipoMime: conferida.tipoMime },
        });

        switch (r.situacao) {
          case "respondida":
          case "na_fila":
          case "calada":
            return reply.redirect(
              `${URL_TESTAR}/${r.conversaId}${REDIRECIONAMENTO[r.situacao]}`,
              303,
            );
          case "recusada":
            switch (r.motivo) {
              case "nao_configurada":
                return reply.redirect("/painel/secretaria?aviso=configurar", 303);
              case "nao_ligada":
                return reply.redirect("/painel/secretaria", 303);
              case "limite_simulador":
                return paginaDeErro(
                  req,
                  reply,
                  429,
                  conversa.id,
                  `Você chegou ao limite de mensagens de teste de hoje (${req.server.painel.configSecretaria.simuladorPorDia}). O limite protege o custo da Axiordos e volta amanhã.`,
                );
              case "desligada":
                return paginaDeErro(
                  req,
                  reply,
                  503,
                  conversa.id,
                  "A secretária está desligada para esta empresa.",
                );
              case "duplicada":
                return paginaDeErro(req, reply, 409, conversa.id, "Esta mensagem já foi recebida.");
              case "dado_invalido": {
                // O banco recusa a foto de além do limite na mesma transação e a secretária devolve só
                // "dado inválido": quem perdeu uma corrida pela última vaga recebe o aviso do limite.
                const agora = await fotosDaConversa(empresaId, conversa.id);
                if (agora.length >= FOTOS_POR_CONVERSA_MAX) {
                  return paginaDeLimite(req, reply, conversa.id);
                }
                return paginaDeErro(
                  req,
                  reply,
                  400,
                  conversa.id,
                  "Não foi possível enviar esta foto. Confira o arquivo e tente de novo. Se continuar, o envio de fotos pode não estar disponível neste ambiente.",
                );
              }
              default: {
                const _exaustivo: never = r.motivo;
                return _exaustivo;
              }
            }
          default: {
            const _exaustivo: never = r;
            return _exaustivo;
          }
        }
      },
    );
  });
}
