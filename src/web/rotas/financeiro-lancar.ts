import type { FastifyInstance } from "fastify";
import { emConstrucao, exigirFinanceiro } from "../financeiro-comum.ts";

/**
 * Entrou e Saiu dinheiro (etapa 3c):
 * - R2 GET  /painel/financeiro/entrou     R3 POST /painel/financeiro/entrou
 *   (`valor, forma, categoria, data?, anotacao?, pedido, acao?`)
 * - R4 GET  /painel/financeiro/saiu       R5 POST /painel/financeiro/saiu
 * Veja o plano técnico, seções 3 e 5.2. Por ora, stubs "em construção" já com a guarda.
 */
export function registrarFinanceiroLancar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };
  app.get("/painel/financeiro/entrou", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Entrou dinheiro"),
  );
  app.post("/painel/financeiro/entrou", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Entrou dinheiro"),
  );
  app.get("/painel/financeiro/saiu", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Saiu dinheiro"),
  );
  app.post("/painel/financeiro/saiu", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Saiu dinheiro"),
  );
}
