import {
  DIAS_LINK_PUBLICO,
  ehHoraLocal,
  HORIZONTE_DIAS,
  lerDia,
  PASSO_PADRAO_MINUTOS,
} from "../dominio/agenda.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { comEmpresa, type Transacao } from "./com-empresa.ts";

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

/** Um horário da grade do link público: só "livre" ou "indisponível" (R12). */
export interface HorarioDaGrade {
  readonly inicio: Date;
  /** "HH:MM" no fuso da empresa. */
  readonly rotulo: string;
  readonly livre: boolean;
}

/** Consulta da grade do link público. Só isto entra: nada de ignorar, agora, duração nem passo. */
export interface ConsultaGrade {
  readonly servicoId: string;
  readonly profissionalId: string;
  /** Dia local "AAAA-MM-DD". */
  readonly dia: string;
}

/**
 * Grade do dia para o link público (R12). Candidatos: de 15 em 15 minutos dentro das janelas de
 * funcionamento do dia, a partir de agora (relógio do banco), mais os horários livres que caem
 * fora dessa grade (encaixe colado em uma ocupação). Cada candidato é "livre" se está em
 * `app.horarios_livres` e "indisponível" se não, sem distinguir o motivo (compromisso pessoal,
 * agendamento, pausa, antecedência e serviço que não cabe dão o mesmo resultado).
 *
 * Fronteira da R12 (docs/banco.md, "Regras para a 1.3b"): a função NUNCA recebe de fora `ignorar`
 * (sempre NULL), `agora` (sempre o do banco), duração (sempre a do serviço) nem passo (sempre
 * 15); não chama `app.ocupacao` nem `app.motivo_fora_da_agenda`; devolve só (inicio, rotulo, livre).
 *
 * Lista vazia se o serviço não existe ou está inativo, o profissional não existe, está inativo ou
 * não faz o serviço, algum id ou o dia é inválido, ou o dia está fora do horizonte do link
 * (de hoje a hoje + 59 dias, no fuso da empresa).
 */
export async function gradeDoDia(
  empresaId: EmpresaId,
  consulta: ConsultaGrade,
): Promise<HorarioDaGrade[]> {
  const servico = lerUuid(consulta.servicoId);
  const profissional = lerUuid(consulta.profissionalId);
  const dia = lerDia(consulta.dia);
  if (servico === null || profissional === null || dia === null) {
    return [];
  }
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ inicio: Date; rotulo: string; livre: boolean }>(
      `WITH param AS (
         SELECT clock_timestamp() AS agora, e.fuso_horario, s.duracao_min
           FROM public.empresas e
           JOIN public.servicos s ON s.empresa_id = e.id AND s.id = $2::uuid AND s.ativo
           JOIN public.profissionais p ON p.empresa_id = e.id AND p.id = $3::uuid AND p.ativo
           JOIN public.profissionais_servicos ps
             ON ps.empresa_id = e.id AND ps.servico_id = s.id AND ps.profissional_id = p.id
          WHERE e.id = $1::uuid
            AND e.ativo
            AND $4::date BETWEEN (clock_timestamp() AT TIME ZONE e.fuso_horario)::date
                             AND (clock_timestamp() AT TIME ZONE e.fuso_horario)::date + $6::int - 1),
       livres AS (
         SELECT h.inicio
           FROM param
           CROSS JOIN LATERAL app.horarios_livres($3::uuid, param.duracao_min, $4::date,
                                                  NULL::uuid, param.agora, $5::int) h),
       candidatos AS (
         SELECT x.t
           FROM param
           CROSS JOIN LATERAL app.janelas_funcionamento($4::date) j
           CROSS JOIN LATERAL (
             SELECT j.abre + make_interval(mins => g.k * $5::int) AS t
               FROM generate_series(
                 0, (extract(epoch FROM (j.fecha - j.abre)) / 60)::int / $5::int) AS g(k)) x
          WHERE x.t < j.fecha
         UNION
         SELECT l.inicio FROM livres l)
       SELECT c.t AS inicio,
              to_char(c.t AT TIME ZONE param.fuso_horario, 'HH24:MI') AS rotulo,
              EXISTS (SELECT 1 FROM livres l WHERE l.inicio = c.t) AS livre
         FROM candidatos c
         CROSS JOIN param
        WHERE c.t >= param.agora
        ORDER BY c.t`,
      [empresaId, servico, profissional, dia, PASSO_PADRAO_MINUTOS, DIAS_LINK_PUBLICO],
    );
    return rows.map((l) => ({ inicio: l.inicio, rotulo: l.rotulo, livre: l.livre }));
  });
}

// Apoio das telas do painel (só leitura; a conta de hora local acontece no PostgreSQL).
// Mora aqui, e não em agenda.ts, para o link público poder usar sem importar a agenda interna.

/** Instante de agora, pelo relógio do PostgreSQL (o mesmo das regras de antecedência e passado). */
export async function agoraDoBanco(empresaId: EmpresaId): Promise<Date> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ agora: Date }>("SELECT clock_timestamp() AS agora");
    return rows[0]?.agora ?? new Date();
  });
}

/** Dia de hoje "AAAA-MM-DD" no fuso da empresa (relógio do banco). null = empresa inexistente. */
export async function diaDeHoje(empresaId: EmpresaId): Promise<string | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ dia: string }>(
      `SELECT to_char((clock_timestamp() AT TIME ZONE fuso_horario)::date, 'YYYY-MM-DD') AS dia
         FROM public.empresas WHERE id = $1`,
      [empresaId],
    );
    return rows[0]?.dia ?? null;
  });
}

/**
 * Instante de uma hora local ("AAAA-MM-DD" e "HH:MM") no fuso da empresa, calculado no PostgreSQL.
 * null = dia ou hora inválidos, ou empresa inexistente.
 */
export async function instanteLocal(
  empresaId: EmpresaId,
  dia: string,
  hora: string,
): Promise<Date | null> {
  const d = lerDia(dia);
  if (d === null || !ehHoraLocal(hora)) {
    return null;
  }
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ instante: Date }>(
      `SELECT (($1::date + $2::time) AT TIME ZONE fuso_horario) AS instante
         FROM public.empresas WHERE id = $3`,
      [d, hora, empresaId],
    );
    return rows[0]?.instante ?? null;
  });
}

// Predicado de horário livre e serviço do profissional, dentro de uma transação já aberta.
// Mora aqui para o link e a secretária nunca divergirem (fatia 1.5a).

/**
 * O instante é um horário livre para a duração? É o MESMO predicado da grade pública, usado pelo
 * link (marcar e remarcar) e pela secretária (propor e confirmar), numa transação já aberta (movido
 * de `link-marcacao.ts` na fatia 1.5a, com o SQL byte a byte igual):
 * `app.horarios_livres` sem agendamento a desconsiderar, com o relógio do banco, grade de 15
 * minutos (mais o encaixe colado) e o dia dentro dos 60 dias do link. Cobre funcionamento, pausa,
 * compromisso pessoal, agendamento ativo, antecedência, passado, horizonte e empresa inativa (sem
 * empresa ativa não há dia), sem dizer qual.
 * Um instante fora da grade (10:07) não é livre aqui, ao contrário do painel.
 */
export async function horarioLivreNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  profissionalId: string,
  duracaoMin: number,
  inicio: Date,
): Promise<boolean> {
  const { rows } = await tx.query<{ livre: boolean }>(
    `WITH e AS (SELECT fuso_horario, (clock_timestamp() AT TIME ZONE fuso_horario)::date AS hoje
                  FROM public.empresas WHERE id = $1::uuid AND ativo),
          d AS (SELECT ($2::timestamptz AT TIME ZONE e.fuso_horario)::date AS dia FROM e)
     SELECT EXISTS (
       SELECT 1 FROM e, d,
              app.horarios_livres($3::uuid, $4::int, d.dia, NULL::uuid, clock_timestamp(),
                                  $5::int) h
        WHERE h.inicio = $2::timestamptz AND d.dia BETWEEN e.hoje AND e.hoje + $6::int) AS livre`,
    [empresaId, inicio, profissionalId, duracaoMin, PASSO_PADRAO_MINUTOS, DIAS_LINK_PUBLICO - 1],
  );
  return rows[0]?.livre === true;
}

export interface ServicoDoProfissional {
  readonly duracaoMin: number;
  readonly precoCentavos: number;
  /** O serviço cobra online (exige pagamento na reserva). */
  readonly cobrarOnline: boolean;
  /** `fixo`, `a_partir_de` ou `sob_orcamento`: decide se a página mostra o valor. */
  readonly tipoPreco: string;
}

/** Serviço ativo que o profissional ativo faz (sem travar nada). `null` = não vale. */
export async function servicoDoProfissionalNaTransacao(
  tx: Transacao,
  servicoId: string,
  profissionalId: string,
): Promise<ServicoDoProfissional | null> {
  const { rows } = await tx.query<{
    duracao_min: number;
    preco_centavos: number;
    cobrar_online: boolean;
    tipo_preco: string;
  }>(
    `SELECT s.duracao_min, s.preco_centavos, s.cobrar_online, s.tipo_preco
       FROM public.servicos s
       JOIN public.profissionais_servicos ps
         ON ps.empresa_id = s.empresa_id AND ps.servico_id = s.id
       JOIN public.profissionais p
         ON p.empresa_id = ps.empresa_id AND p.id = ps.profissional_id
      WHERE s.id = $1 AND s.ativo AND p.id = $2 AND p.ativo`,
    [servicoId, profissionalId],
  );
  const linha = rows[0];
  return linha === undefined
    ? null
    : {
        duracaoMin: linha.duracao_min,
        precoCentavos: linha.preco_centavos,
        cobrarOnline: linha.cobrar_online === true,
        tipoPreco: linha.tipo_preco,
      };
}
