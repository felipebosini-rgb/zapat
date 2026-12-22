import type { FastifyInstance } from "fastify";
import { cssDoTema, lerCor, VERSAO_TEMA } from "../../dominio/aparencia.ts";
import { responderNaoEncontrada } from "../guardas.ts";

/**
 * Folha da cor da empresa: `GET /tema/v1/<rrggbb>.css`. Pública, sem sessão, sem banco e sem cookie.
 * A folha é função só da cor (não há dado de empresa nela), por isso o cache é imutável. Qualquer
 * outro endereço é o 404 do sistema; o corpo nunca copia o texto do endereço (R21).
 */
export function registrarTema(app: FastifyInstance): void {
  app.get<{ Params: { arquivo: string } }>(`/tema/${VERSAO_TEMA}/:arquivo`, async (req, reply) => {
    const casa = /^([0-9a-f]{6})\.css$/.exec(req.params.arquivo);
    const cor = casa?.[1] === undefined ? null : lerCor(`#${casa[1]}`);
    if (cor === null) {
      return responderNaoEncontrada(reply);
    }
    return reply
      .header("cache-control", "public, max-age=31536000, immutable")
      .type("text/css; charset=utf-8")
      .send(cssDoTema(cor));
  });
}
