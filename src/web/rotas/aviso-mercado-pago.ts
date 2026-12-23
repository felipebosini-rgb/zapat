import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { codigoParaLog } from "../codigo-log.ts";
import { paginaNaoEncontrada } from "../layout.ts";
import type { LimiteIp } from "../limite-ip.ts";

/**
 * O aviso do Mercado Pago (fatia B1, PR B, etapa 3b): `POST /avisos/mercado-pago/:referencia`. Sem
 * sessão e sem cookie: quem prova que é o MP é a assinatura (`x-signature`, `x-request-id` e o
 * `data.id` da query). A ordem é esta, e cada passo para a requisição:
 *   1. sem pagamento ligado, ou referência fora do formato: 404 do sistema;
 *   2. `type` da query diferente de `payment` (ausente, repetido, `topic` antigo): 200, sem efeito;
 *   3. `data.id` da query fora de `^\d{1,20}$`: 400;
 *   4. assinatura falsa ou ausente: 401 (e o log só com o código);
 *   5. limite de 60 por minuto POR REFERÊNCIA: 429 com `Retry-After`. Vem depois da assinatura, para
 *      quem não tem o segredo não gastar o limite dos avisos verdadeiros;
 *   6. `receberAviso`: a resposta é a mesma 200 para verdadeiro e falso (não revela se a referência
 *      existe). Erro de banco: 500, e o MP repete.
 *
 * O corpo é lido até 16 KB e DESCARTADO: nada dele é usado (o valor, o id e a situação que vierem nele
 * são ignorados). O resto do servidor segue aceitando só formulário: o leitor é desta rota apenas.
 * O log do pedido não leva a referência, a query nem os cabeçalhos (o `urlSemQuery` do servidor já
 * troca a referência por `[codigo]`); o erro sai só com o código.
 */

const REFERENCIA = /^[A-Za-z0-9_-]{22}$/;
const ID_DO_PAGAMENTO = /^\d{1,20}$/;
const CORPO_MAX_BYTES = 16 * 1024;
/** Chave do limite: o aviso não tem um IP útil (o MP usa poucos endereços), então a conta é por referência. */
const CHAVE_DO_LIMITE = "0.0.0.0";

function texto(reply: FastifyReply, status: number, corpo: string): FastifyReply {
  return reply.code(status).type("text/plain; charset=utf-8").send(corpo);
}

function naoEncontrada(reply: FastifyReply): FastifyReply {
  return reply.code(404).type("text/html; charset=utf-8").send(paginaNaoEncontrada());
}

function cabecalho(valor: string | string[] | undefined): string | undefined {
  return typeof valor === "string" ? valor : undefined;
}

export function registrarAvisoMercadoPago(app: FastifyInstance, limite: LimiteIp): void {
  app.register(async (escopo) => {
    // Só o leitor desta rota: o corpo vai como bytes e é descartado, seja qual for o tipo.
    escopo.removeAllContentTypeParsers();
    escopo.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: CORPO_MAX_BYTES },
      (_req, _corpo, feito) => {
        feito(null);
      },
    );

    escopo.post(
      "/avisos/mercado-pago/:referencia",
      { config: { semProtecaoCsrf: true } },
      async (req: FastifyRequest, reply: FastifyReply) => {
        const { referencia = "" } = req.params as { referencia?: string };
        const pagamento = req.server.painel.pagamento;
        // 1. Sem pagamento ligado, ou referência que não tem o formato: o 404 de sempre.
        if (pagamento === null || !REFERENCIA.test(referencia)) {
          return naoEncontrada(reply);
        }

        // 2. Só o aviso de pagamento conta. Qualquer outro tipo (ou repetido) é aceito e não faz nada.
        const consulta = req.query as Record<string, unknown>;
        if (consulta.type !== "payment") {
          return texto(reply, 200, "ok");
        }

        // 3. O id do pagamento vem na query, e só ela: o corpo nunca entra.
        const idDado = consulta["data.id"];
        if (typeof idDado !== "string" || !ID_DO_PAGAMENTO.test(idDado)) {
          return texto(reply, 400, "pedido inválido");
        }

        // 4. Assinatura: quem não tem o segredo para aqui, sem gastar o limite.
        const assinado = pagamento.avisoValido({
          cabecalho: cabecalho(req.headers["x-signature"]),
          idPedido: cabecalho(req.headers["x-request-id"]),
          idDado,
        });
        if (!assinado) {
          req.log.warn({ codigo: "assinatura_invalida" }, "aviso do Mercado Pago recusado");
          return texto(reply, 401, "não autorizado");
        }

        // 5. Limite por referência, depois da assinatura.
        const decisao = limite.consumir(CHAVE_DO_LIMITE, referencia);
        if (!decisao.permitido) {
          reply.header("retry-after", String(decisao.esperarSegundos));
          return texto(reply, 429, "muitos pedidos");
        }

        // 6. Grava o aviso (e acorda o laço). Verdadeiro ou falso, a resposta é a mesma.
        try {
          await pagamento.receberAviso(referencia, idDado);
        } catch (erro) {
          req.log.error({ codigo: codigoParaLog(erro) }, "aviso do Mercado Pago não gravado");
          return texto(reply, 500, "erro");
        }
        return texto(reply, 200, "ok");
      },
    );
  });
}
