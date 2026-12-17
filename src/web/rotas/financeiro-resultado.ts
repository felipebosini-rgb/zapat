import type { FastifyInstance } from "fastify";
import { emConstrucao, exigirFinanceiro } from "../financeiro-comum.ts";

/**
 * Resultado do mês (etapa 3e):
 * - R15 GET /painel/financeiro/resultado   `mes?, ok?`
 * Veja o plano técnico, seções 3 e 5.6. Por ora, stub "em construção" já com a guarda.
 */
export function registrarFinanceiroResultado(app: FastifyInstance): void {
  app.get("/painel/financeiro/resultado", { preHandler: exigirFinanceiro }, async (req, reply) =>
    emConstrucao(req, reply, "Resultado do mês"),
  );
}
