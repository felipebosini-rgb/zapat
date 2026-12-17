import type { FastifyInstance } from "fastify";
import { emConstrucao, exigirFinanceiro } from "../financeiro-comum.ts";

/**
 * Recebido (etapa 3b):
 * - R6 GET  /painel/financeiro/receber/:agendamentoId   `dia` (o dia da lista)
 * - R7 POST /painel/financeiro/receber/:agendamentoId   `dia, valor, forma, data?, acao?`
 * Veja o plano técnico, seções 3 e 5.3. Por ora, stubs "em construção" já com a guarda.
 */
export function registrarFinanceiroReceber(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };
  app.get("/painel/financeiro/receber/:agendamentoId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Recebido"),
  );
  app.post("/painel/financeiro/receber/:agendamentoId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Recebido"),
  );
}
