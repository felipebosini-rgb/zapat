import type { FastifyInstance } from "fastify";
import { emConstrucao, exigirFinanceiro } from "../financeiro-comum.ts";

/**
 * Tudo deste mês e Desfazer (etapa 3e):
 * - R12 GET  /painel/financeiro/mes                         `mes?, ok?`
 * - R13 GET  /painel/financeiro/desfazer/:lancamentoId      `mes`
 * - R14 POST /painel/financeiro/desfazer/:lancamentoId      `mes, motivo?`
 * Veja o plano técnico, seções 3 e 5.5. Por ora, stubs "em construção" já com a guarda.
 */
export function registrarFinanceiroMes(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };
  app.get("/painel/financeiro/mes", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Tudo deste mês"),
  );
  app.get("/painel/financeiro/desfazer/:lancamentoId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Desfazer"),
  );
  app.post("/painel/financeiro/desfazer/:lancamentoId", guarda, async (req, reply) =>
    emConstrucao(req, reply, "Desfazer"),
  );
}
