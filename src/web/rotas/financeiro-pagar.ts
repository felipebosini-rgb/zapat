import type { FastifyInstance } from "fastify";
import { emConstrucao, exigirFinanceiro } from "../financeiro-comum.ts";

/**
 * Paguei (etapa 3d):
 * - R8  GET  /painel/financeiro/pagar/fixa/:contaFixaId   `mes?, volta?`
 * - R9  POST /painel/financeiro/pagar/fixa/:contaFixaId   `mes, valor, forma, data?, volta`
 * - R10 GET  /painel/financeiro/pagar/conta/:contaId
 * - R11 POST /painel/financeiro/pagar/conta/:contaId      `valor, forma, data?`
 * Veja o plano técnico, seções 3 e 5.4. Por ora, stubs "em construção" já com a guarda.
 */
export function registrarFinanceiroPagar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };
  app.get("/painel/financeiro/pagar/fixa/:contaFixaId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Paguei"),
  );
  app.post("/painel/financeiro/pagar/fixa/:contaFixaId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Paguei"),
  );
  app.get("/painel/financeiro/pagar/conta/:contaId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Paguei"),
  );
  app.post("/painel/financeiro/pagar/conta/:contaId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Paguei"),
  );
}
