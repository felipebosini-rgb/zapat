import type { EmpresaId } from "../dominio/empresa-id.ts";
import { type AmbienteMp, RESERVA_MIN } from "../dominio/pagamento.ts";
import { gerarCodigoLink } from "../seguranca/token.ts";
import type { Transacao } from "./com-empresa.ts";

/**
 * Cobranças na reserva (fatia B1, PR A, etapa 2a): as consultas e as gravações que a marcação pelo
 * link e as travas do pagamento precisam. Todas rodam DENTRO da transação do chamador (`tx`), que já
 * tem o contexto da empresa e, quando grava, o ator. Este módulo não abre transação, não importa a
 * agenda interna, a configuração, o pool nem `pg`.
 */

export interface CobrancaDoAgendamento {
  readonly cobrancaId: string;
  /** Agendamento que recebeu a cobrança (o original da cadeia de remarcações). */
  readonly agendamentoOriginalId: string;
  /** Há pagamento desta cobrança com destino `confirmou`. */
  readonly paga: boolean;
}

/**
 * A cobrança de um agendamento, seguindo `remarcado_de_id` até o original (uma remarcação não tem
 * cobrança própria: a do original vale para a cadeia inteira). `null` = o serviço nunca teve
 * cobrança (não cobra online, ou é de antes da fatia).
 */
export async function cobrancaDoAgendamentoNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  agendamentoId: string,
): Promise<CobrancaDoAgendamento | null> {
  const { rows } = await tx.query<{
    cobranca_id: string;
    agendamento_original_id: string;
    paga: boolean;
  }>(
    `WITH RECURSIVE cadeia AS (
       SELECT a.id, a.remarcado_de_id
         FROM public.agendamentos a
        WHERE a.empresa_id = $1 AND a.id = $2
       UNION ALL
       SELECT o.id, o.remarcado_de_id
         FROM cadeia c
         JOIN public.agendamentos o ON o.empresa_id = $1 AND o.id = c.remarcado_de_id
     )
     SELECT co.id AS cobranca_id,
            co.agendamento_id AS agendamento_original_id,
            EXISTS (
              SELECT 1 FROM public.pagamentos p
               WHERE p.empresa_id = co.empresa_id AND p.cobranca_id = co.id
                 AND p.destino = 'confirmou'
            ) AS paga
       FROM cadeia c
       JOIN public.cobrancas co ON co.empresa_id = $1 AND co.agendamento_id = c.id
      LIMIT 1`,
    [empresaId, agendamentoId],
  );
  const linha = rows[0];
  return linha === undefined
    ? null
    : {
        cobrancaId: linha.cobranca_id,
        agendamentoOriginalId: linha.agendamento_original_id,
        paga: linha.paga === true,
      };
}

/**
 * A conta do Mercado Pago ligada da empresa, travada em modo compartilhado (`FOR SHARE`): enquanto a
 * marcação grava a cobrança, a conta não pode sair de `ligada`. Só vale a conta do `ambiente` pedido
 * (a da configuração): conta de outro ambiente não cobra. `null` = nenhuma conta ligada do ambiente.
 */
export async function conexaoLigadaNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  ambiente: AmbienteMp,
): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM public.mp_conexoes
      WHERE empresa_id = $1 AND estado = 'ligada' AND ambiente = $2
        FOR SHARE`,
    [empresaId, ambiente],
  );
  return rows[0]?.id ?? null;
}

export interface NovaCobranca {
  readonly empresaId: EmpresaId;
  readonly agendamentoId: string;
  readonly conexaoId: string;
  readonly valorCentavos: number;
}

/**
 * Cria a cobrança de um agendamento `proposto` (estado `criando`, sem endereço ainda). A reserva
 * vai até `RESERVA_MIN` minutos depois do relógio do banco. Devolve o id.
 */
export async function criarCobrancaNaTransacao(tx: Transacao, nova: NovaCobranca): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO public.cobrancas
       (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp() + make_interval(mins => $6::int))
     RETURNING id`,
    [
      nova.empresaId,
      nova.agendamentoId,
      nova.conexaoId,
      gerarCodigoLink(),
      nova.valorCentavos,
      RESERVA_MIN,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("sem_id");
  }
  return id;
}
