import { HORIZONTE_DIAS, lerDia, PASSO_PADRAO_MINUTOS } from "../dominio/agenda.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { comEmpresa } from "./com-empresa.ts";

/**
 * Horários livres de um profissional num dia local. Só lê `app.horarios_livres` (que devolve
 * instante e rótulo "HH:MM" no fuso da empresa, calculados no PostgreSQL) e acrescenta as regras
 * que dependem do serviço e do horizonte. Nada aqui mostra título, descrição nem cliente (R12):
 * o resultado é só (instante, rótulo).
 */

export interface HorarioLivre {
  readonly inicio: Date;
  /** "HH:MM" no fuso da empresa. */
  readonly rotulo: string;
}

export interface ConsultaHorarios {
  readonly profissionalId: string;
  /** Dia local "AAAA-MM-DD". */
  readonly dia: string;
  /**
   * Serviço a marcar: a duração vem dele e só há horário se ele está ativo e o profissional o faz.
   * Sem serviço, informe `duracaoMin`.
   */
  readonly servicoId?: string;
  /** Duração em minutos (5 a 720). Prevalece sobre a do serviço (usado ao remarcar). */
  readonly duracaoMin?: number;
  /** Agendamento a desconsiderar (o que está sendo remarcado). */
  readonly ignorarAgendamentoId?: string;
  /** Relógio de teste. Padrão: agora, no banco. */
  readonly agora?: Date;
  /** Grade em minutos (padrão 15). */
  readonly passoMin?: number;
}

/**
 * Lista vazia quando o dia está fora do horizonte (de hoje a hoje + 180 dias, no fuso da
 * empresa), o profissional não existe ou está inativo, ou o serviço não vale.
 */
export async function horariosLivres(
  empresaId: EmpresaId,
  consulta: ConsultaHorarios,
): Promise<HorarioLivre[]> {
  const profissional = lerUuid(consulta.profissionalId);
  const dia = lerDia(consulta.dia);
  const servico = consulta.servicoId === undefined ? null : lerUuid(consulta.servicoId);
  const ignorar =
    consulta.ignorarAgendamentoId === undefined ? null : lerUuid(consulta.ignorarAgendamentoId);
  if (
    profissional === null ||
    dia === null ||
    (consulta.servicoId !== undefined && servico === null) ||
    (consulta.ignorarAgendamentoId !== undefined && ignorar === null)
  ) {
    return [];
  }
  return comEmpresa(empresaId, async (tx) => {
    let duracao = consulta.duracaoMin ?? null;
    if (servico !== null) {
      const { rows } = await tx.query<{ duracao_min: number }>(
        `SELECT s.duracao_min
           FROM public.servicos s
           JOIN public.profissionais_servicos ps
             ON ps.empresa_id = s.empresa_id AND ps.servico_id = s.id
          WHERE s.id = $1 AND s.ativo AND ps.profissional_id = $2`,
        [servico, profissional],
      );
      const linha = rows[0];
      if (linha === undefined) {
        return [];
      }
      duracao ??= linha.duracao_min;
    }
    if (duracao === null || !Number.isInteger(duracao) || duracao < 5 || duracao > 720) {
      return [];
    }
    const passo = consulta.passoMin ?? PASSO_PADRAO_MINUTOS;
    if (!Number.isInteger(passo) || passo < 1 || passo > 720) {
      return [];
    }
    const agoraTexto = consulta.agora === undefined ? null : consulta.agora;
    const { rows } = await tx.query<{ inicio: Date; rotulo: string }>(
      `WITH param AS (
         SELECT COALESCE($1::timestamptz, clock_timestamp()) AS agora, e.fuso_horario
           FROM public.empresas e WHERE e.id = $2)
       SELECT h.inicio, h.rotulo
         FROM param
         CROSS JOIN LATERAL app.horarios_livres($3::uuid, $4::int, $5::date, $6::uuid,
                                                param.agora, $7::int) h
        WHERE $5::date BETWEEN (param.agora AT TIME ZONE param.fuso_horario)::date
                           AND (param.agora AT TIME ZONE param.fuso_horario)::date + $8::int
        ORDER BY h.inicio`,
      [agoraTexto, empresaId, profissional, duracao, dia, ignorar, passo, HORIZONTE_DIAS],
    );
    return rows.map((l) => ({ inicio: l.inicio, rotulo: l.rotulo }));
  });
}
