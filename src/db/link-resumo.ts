import type { EmpresaId } from "../dominio/empresa-id.ts";
import { comEmpresa } from "./com-empresa.ts";

/**
 * Resumo do link para o painel (fatia 1.3d): quantas marcações o link recebeu hoje. Só importa
 * `com-empresa.ts`: o painel mostra um número, nunca quem marcou, e nada daqui toca cifra.
 */

/**
 * Quantos agendamentos foram FEITOS pelo link hoje, no fuso da empresa (relógio do banco): origem
 * `link`, que não são remarcação, com `criado_em` no dia de hoje local. Conta os que foram
 * cancelados depois (a marcação aconteceu); uma remarcação não conta como marcação nova; outra
 * empresa não conta (RLS). Não conta a reserva ainda `proposto` (aguarda pagamento) nem a `expirado`
 * (a reserva venceu sem pagamento: nunca virou marcação). 0 se a empresa não existe.
 */
export async function contarMarcacoesDoLinkHoje(empresaId: EmpresaId): Promise<number> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM public.agendamentos a
         JOIN public.empresas e ON e.id = a.empresa_id
        WHERE a.empresa_id = $1::uuid AND a.origem = 'link' AND a.remarcado_de_id IS NULL
          AND a.status NOT IN ('proposto', 'expirado')
          AND (a.criado_em AT TIME ZONE e.fuso_horario)::date
              = (clock_timestamp() AT TIME ZONE e.fuso_horario)::date`,
      [empresaId],
    );
    return rows[0]?.n ?? 0;
  });
}
