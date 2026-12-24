import { ATOR_PAGAMENTO } from "../dominio/atores.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  ADIAR_PARADA_H,
  CONFERENCIAS_MIN,
  DIAS_EM_ANALISE,
  ESPERAS_CONFERENCIA_MIN,
  INTERVALO_ADIANTAR_S,
  RESERVA_MIN,
  RESERVA_TAREFA_S,
} from "../dominio/pagamento.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * A conferência de uma cobrança (fatia B1, PR B, etapa 1): o que o aviso do MP muda, a reserva de uma
 * conferência, e o fechamento dela (com sucesso, com falha, ou perdida para outro processo). Só banco:
 * a consulta ao MP acontece entre `reservar` e o fechamento, na camada de cima.
 *
 * Ordem das travas: cobrança `FOR UPDATE` (e, na reserva, `SKIP LOCKED`). Nada aqui toca conexão nem
 * devolução. Toda hora vem do banco (`clock_timestamp()`); o instante da reserva volta como texto,
 * com microssegundos, e é usado de volta na comparação (o `Date` do Node perderia a precisão).
 */

/** Quantos avisos diferentes uma cobrança guarda (o 21º não é gravado, mas não é erro). */
const AVISOS_MAX = 20;

/** Situações do pagamento que ainda pedem consulta ao MP. */
const SITUACOES_A_CONSULTAR = ["pending", "in_process", "authorized", "in_mediation"];

/** Situações em que o pagamento ainda pode virar dinheiro: a conferência continua um dia por vez. */
const SITUACOES_EM_ANALISE = ["pending", "in_process", "authorized"];

/** O último ponto de CONFERENCIAS_MIN (o que o banco confere antes de encerrar uma cobrança). */
const ULTIMO_PONTO_MIN = CONFERENCIAS_MIN[CONFERENCIAS_MIN.length - 1] ?? 0;

const FORMATO_MP_PAGAMENTO = /^[0-9]{1,20}$/;

/**
 * A reserva de uma conferência. `inicio` e `marca` são texto do banco, com microssegundos: `marca` é o
 * `conferindo_ate` da reserva (quem fecha confere que ainda é a sua), e `inicio` é o começo da consulta
 * (vira `consultada_em` no sucesso).
 */
export interface ReservaConferencia {
  readonly cobrancaId: string;
  readonly conexaoId: string;
  readonly referencia: string;
  readonly avisosSeq: number;
  readonly inicio: string;
  readonly marca: string;
  /** Avisos que ainda não foram consultados (o sucesso os marca). */
  readonly avisos: readonly string[];
  /** O que consultar no MP: os avisos, mais os pagamentos ainda sem situação final, sem repetir. */
  readonly consultar: readonly string[];
}

export type ResultadoReserva =
  | { readonly tipo: "nada" }
  | { readonly tipo: "parada" }
  | { readonly tipo: "reservada"; readonly reserva: ReservaConferencia };

export type ResultadoFechamento = "fechada" | "chegou_aviso" | "perdida";

export interface Conferencias {
  /** Um aviso do MP: marca a cobrança para consultar. `false` se a cobrança não existe nesta empresa. */
  receberAviso(empresaId: EmpresaId, cobrancaId: string, mpPagamento: string): Promise<boolean>;
  /** Toma a próxima conferência da cobrança, se houver uma vencida e ninguém a tem. */
  reservar(empresaId: EmpresaId, cobrancaId: string): Promise<ResultadoReserva>;
  /** Fecha a reserva com a consulta feita (avança os pontos). */
  fecharComSucesso(empresaId: EmpresaId, reserva: ReservaConferencia): Promise<ResultadoFechamento>;
  /** Fecha a reserva com a consulta falha (não gasta um ponto; repete em breve). */
  fecharComFalha(empresaId: EmpresaId, reserva: ReservaConferencia): Promise<ResultadoFechamento>;
  /**
   * O "já paguei" da pessoa: põe a cobrança `aguardando` na frente da conferência (no máximo uma vez
   * por `INTERVALO_ADIANTAR_S`). `false` se nada foi gravado (não aguardando, ainda no intervalo,
   * ou de outra empresa). Quem chama acorda o laço quando der `true`.
   */
  adiantar(empresaId: EmpresaId, cobrancaId: string): Promise<boolean>;
}

export interface OpcoesConferencias {
  readonly comEmpresa: ComEmpresa;
}

interface LinhaReservada {
  readonly id: string;
  readonly conexao_id: string;
  readonly referencia: string;
  readonly avisos_seq: number;
}

interface LinhaParaFechar {
  readonly estado: string;
  readonly marca_atual: string | null;
  readonly avisos_seq: number;
  readonly falhas: number;
}

/**
 * O próximo ponto de CONFERENCIAS_MIN depois de `inicio`, em texto, ou `null` se não há. O ponto de
 * 15 minutos é `greatest(criado + 15, reserva_até)`: nunca antes do fim da reserva.
 */
async function proximoPonto(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
  inicio: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ proximo: string | null }>(
    `SELECT min(x.t)::text AS proximo
       FROM (
         SELECT CASE WHEN p.minutos = $3::integer
                     THEN greatest(c.criado_em + make_interval(mins => $3::integer), c.reserva_ate)
                     ELSE c.criado_em + make_interval(mins => p.minutos)
                END AS t
           FROM public.cobrancas c
          CROSS JOIN unnest($4::integer[]) AS p(minutos)
          WHERE c.empresa_id = $1 AND c.id = $2
       ) x
      WHERE x.t > $5::timestamptz`,
    [empresaId, cobrancaId, RESERVA_MIN, [...CONFERENCIAS_MIN], inicio],
  );
  return rows[0]?.proximo ?? null;
}

/** Só a fechar com sucesso: há pagamento ainda em análise e a conferência está dentro da janela. */
async function emAnaliseDentroDaJanela(
  tx: Transacao,
  empresaId: EmpresaId,
  cobrancaId: string,
  inicio: string,
): Promise<boolean> {
  const { rows } = await tx.query<{ em_analise: boolean; dentro: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.pagamentos p
                     WHERE p.empresa_id = $1 AND p.cobranca_id = $2
                       AND p.situacao = ANY ($3::text[])) AS em_analise,
            $5::timestamptz < c.criado_em + make_interval(mins => $4::integer)
                              + make_interval(days => $6::integer) AS dentro
       FROM public.cobrancas c
      WHERE c.empresa_id = $1 AND c.id = $2`,
    [empresaId, cobrancaId, SITUACOES_EM_ANALISE, ULTIMO_PONTO_MIN, inicio, DIAS_EM_ANALISE],
  );
  const l = rows[0];
  return l?.em_analise === true && l.dentro === true;
}

/** Fecha a reserva. Chamada com a cobrança já travada pelo chamador (`FOR UPDATE` aqui). */
async function fechar(
  tx: Transacao,
  empresaId: EmpresaId,
  reserva: ReservaConferencia,
  sucesso: boolean,
): Promise<ResultadoFechamento> {
  const { rows } = await tx.query<LinhaParaFechar>(
    `SELECT c.estado, c.conferindo_ate::text AS marca_atual, c.avisos_seq, c.falhas
       FROM public.cobrancas c
      WHERE c.empresa_id = $1 AND c.id = $2
        FOR UPDATE`,
    [empresaId, reserva.cobrancaId],
  );
  const l = rows[0];
  // Outro processo tomou a reserva (ela venceu): nada é gravado.
  if (l === undefined || l.marca_atual !== reserva.marca) {
    return "perdida";
  }
  // Chegou aviso enquanto consultava: só solta a reserva. O aviso já pôs `conferir_em`, então a
  // próxima reserva confere de novo logo.
  if (l.avisos_seq !== reserva.avisosSeq) {
    await tx.query(
      "UPDATE public.cobrancas SET conferindo_ate = NULL WHERE empresa_id = $1 AND id = $2",
      [empresaId, reserva.cobrancaId],
    );
    return "chegou_aviso";
  }

  if (!sucesso) {
    // Falha: a espera é a da falha de número n (depois da última, 60 min), e o próximo ponto, se
    // vier antes, vence.
    const n = l.falhas + 1;
    const espera = ESPERAS_CONFERENCIA_MIN[Math.min(n, ESPERAS_CONFERENCIA_MIN.length) - 1] ?? 60;
    const proximo = await proximoPonto(tx, empresaId, reserva.cobrancaId, reserva.inicio);
    await tx.query(
      `UPDATE public.cobrancas
          SET falhas = falhas + 1,
              conferindo_ate = NULL,
              conferir_em = LEAST($3::timestamptz + make_interval(mins => $4::integer),
                                  $5::timestamptz)
        WHERE empresa_id = $1 AND id = $2`,
      [empresaId, reserva.cobrancaId, reserva.inicio, espera, proximo],
    );
    return "fechada";
  }

  // Sucesso: os avisos desta consulta ficam consultados.
  if (reserva.avisos.length > 0) {
    await tx.query(
      `UPDATE public.cobrancas_avisos SET consultado_em = clock_timestamp()
        WHERE empresa_id = $1 AND cobranca_id = $2 AND mp_pagamento = ANY ($3::text[])`,
      [empresaId, reserva.cobrancaId, [...reserva.avisos]],
    );
  }
  const proximo = await proximoPonto(tx, empresaId, reserva.cobrancaId, reserva.inicio);
  // Sem próximo ponto: se ainda há pagamento em análise dentro da janela, um dia depois; senão a
  // conferência acaba (e a cobrança, se `aguardando`, encerra: o banco confere a consulta).
  const emAnalise =
    proximo === null &&
    (await emAnaliseDentroDaJanela(tx, empresaId, reserva.cobrancaId, reserva.inicio));
  const encerra = proximo === null && !emAnalise && l.estado === "aguardando";
  await tx.query(
    `UPDATE public.cobrancas
        SET consultada_em = $3::timestamptz,
            conferencias = conferencias + 1,
            falhas = 0,
            conferindo_ate = NULL,
            conferir_em = CASE
              WHEN $4::timestamptz IS NOT NULL THEN $4::timestamptz
              WHEN $5::boolean THEN $3::timestamptz + make_interval(days => 1)
              ELSE NULL END,
            estado = CASE WHEN $6::boolean THEN 'encerrada' ELSE estado END
      WHERE empresa_id = $1 AND id = $2`,
    [empresaId, reserva.cobrancaId, reserva.inicio, proximo, emAnalise, encerra],
  );
  return "fechada";
}

/**
 * Fábrica das conferências sobre o `comEmpresa` injetado. Cada método é uma transação própria, com o
 * ator de pagamento.
 */
export function criarConferencias({ comEmpresa }: OpcoesConferencias): Conferencias {
  async function executar<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (erro) {
      if (erro instanceof ErroPagamentos) {
        throw erro;
      }
      throw new ErroPagamentos("erro_interno", { cause: erro });
    }
  }

  return {
    receberAviso(empresaId, cobrancaId, mpPagamento) {
      if (!FORMATO_MP_PAGAMENTO.test(mpPagamento)) {
        return Promise.reject(new ErroPagamentos("dado_incoerente"));
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<boolean> => {
            const { rows } = await tx.query<{ id: string }>(
              "SELECT id FROM public.cobrancas WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
              [empresaId, cobrancaId],
            );
            if (rows[0] === undefined) {
              return false;
            }
            // Aviso já visto: volta a ser consultado. Vem ANTES do INSERT: o gatilho de limite roda no
            // INSERT mesmo quando ele daria conflito.
            const { rowCount: revistos } = await tx.query(
              `UPDATE public.cobrancas_avisos SET consultado_em = NULL
                WHERE empresa_id = $1 AND cobranca_id = $2 AND mp_pagamento = $3`,
              [empresaId, cobrancaId, mpPagamento],
            );
            if ((revistos ?? 0) === 0) {
              const { rows: contagem } = await tx.query<{ n: number }>(
                `SELECT count(*)::integer AS n FROM public.cobrancas_avisos
                  WHERE empresa_id = $1 AND cobranca_id = $2`,
                [empresaId, cobrancaId],
              );
              // Com o limite cheio, não grava e não falha: a busca por referência acha o pagamento.
              if ((contagem[0]?.n ?? 0) < AVISOS_MAX) {
                await tx.query(
                  `INSERT INTO public.cobrancas_avisos (empresa_id, cobranca_id, mp_pagamento)
                   VALUES ($1, $2, $3)`,
                  [empresaId, cobrancaId, mpPagamento],
                );
              }
            }
            await tx.query(
              `UPDATE public.cobrancas
                  SET avisos_seq = avisos_seq + 1, conferir_em = clock_timestamp()
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, cobrancaId],
            );
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    reservar(empresaId, cobrancaId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoReserva> => {
            const { rows: relogio } = await tx.query<{ agora: string }>(
              "SELECT clock_timestamp()::text AS agora",
            );
            const agora = relogio[0]?.agora;
            if (agora === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            // Só a cobrança vencida e sem reserva. Com SKIP LOCKED, quem chega depois não espera.
            const { rows } = await tx.query<LinhaReservada>(
              `SELECT c.id, c.conexao_id, c.referencia, c.avisos_seq
                 FROM public.cobrancas c
                WHERE c.empresa_id = $1 AND c.id = $2
                  AND c.conferir_em IS NOT NULL AND c.conferir_em <= clock_timestamp()
                  AND (c.conferindo_ate IS NULL OR c.conferindo_ate <= clock_timestamp())
                  FOR UPDATE SKIP LOCKED`,
              [empresaId, cobrancaId],
            );
            const l = rows[0];
            if (l === undefined) {
              return { tipo: "nada" };
            }

            // A conta da cobrança decide se a conferência pode andar agora.
            const { rows: contas } = await tx.query<{ estado: string; problema: string | null }>(
              "SELECT estado, problema FROM public.mp_conexoes WHERE empresa_id = $1 AND id = $2",
              [empresaId, l.conexao_id],
            );
            const conta = contas[0];
            if (conta === undefined || conta.estado === "desligada") {
              // Sem conta ligada, a cobrança não tem o que conferir: sai da fila até religar.
              await tx.query(
                "UPDATE public.cobrancas SET conferir_em = NULL WHERE empresa_id = $1 AND id = $2",
                [empresaId, cobrancaId],
              );
              return { tipo: "parada" };
            }
            if (conta.estado === "sem_acesso" || conta.problema === "sem_acesso") {
              await tx.query(
                `UPDATE public.cobrancas
                    SET conferir_em = clock_timestamp() + make_interval(hours => $3::integer)
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, cobrancaId, ADIAR_PARADA_H],
              );
              return { tipo: "parada" };
            }

            const { rows: marcadas } = await tx.query<{ marca: string }>(
              `UPDATE public.cobrancas
                  SET conferindo_ate = $3::timestamptz + make_interval(secs => $4::integer)
                WHERE empresa_id = $1 AND id = $2
                RETURNING conferindo_ate::text AS marca`,
              [empresaId, cobrancaId, agora, RESERVA_TAREFA_S],
            );
            const marca = marcadas[0]?.marca;
            if (marca === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }

            const { rows: avisosRows } = await tx.query<{ mp_pagamento: string }>(
              `SELECT mp_pagamento FROM public.cobrancas_avisos
                WHERE empresa_id = $1 AND cobranca_id = $2 AND consultado_em IS NULL
                ORDER BY criado_em, id`,
              [empresaId, cobrancaId],
            );
            const { rows: pagamentosRows } = await tx.query<{ mp_pagamento: string }>(
              `SELECT mp_pagamento FROM public.pagamentos
                WHERE empresa_id = $1 AND cobranca_id = $2 AND situacao = ANY ($3::text[])
                ORDER BY mp_pagamento`,
              [empresaId, cobrancaId, SITUACOES_A_CONSULTAR],
            );
            const avisos = avisosRows.map((r) => r.mp_pagamento);
            const consultar = [
              ...new Set([...avisos, ...pagamentosRows.map((r) => r.mp_pagamento)]),
            ];
            return {
              tipo: "reservada",
              reserva: {
                cobrancaId,
                conexaoId: l.conexao_id,
                referencia: l.referencia,
                avisosSeq: l.avisos_seq,
                inicio: agora,
                marca,
                avisos,
                consultar,
              },
            };
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    fecharComSucesso(empresaId, reserva) {
      return executar(() =>
        comEmpresa(empresaId, (tx) => fechar(tx, empresaId, reserva, true), {
          atorId: ATOR_PAGAMENTO,
        }),
      );
    },

    fecharComFalha(empresaId, reserva) {
      return executar(() =>
        comEmpresa(empresaId, (tx) => fechar(tx, empresaId, reserva, false), {
          atorId: ATOR_PAGAMENTO,
        }),
      );
    },

    adiantar(empresaId, cobrancaId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<boolean> => {
            // Só a linha que está parada há um intervalo (atualizado_em conta toda gravação, esta inclusive).
            const { rowCount } = await tx.query(
              `UPDATE public.cobrancas SET conferir_em = clock_timestamp()
                WHERE empresa_id = $1 AND id = $2 AND estado = 'aguardando'
                  AND atualizado_em <= clock_timestamp() - make_interval(secs => $3::int)
                  AND (conferir_em IS NULL OR conferir_em > clock_timestamp())`,
              [empresaId, cobrancaId, INTERVALO_ADIANTAR_S],
            );
            return (rowCount ?? 0) > 0;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },
  };
}
