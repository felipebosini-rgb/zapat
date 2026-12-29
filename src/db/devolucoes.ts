import { ATOR_PAGAMENTO } from "../dominio/atores.ts";
import { contaNaoDevolve } from "../dominio/devolucao-aberta.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { ADIAR_PARADA_H, ESPERAS_DEVOLUCAO_MIN, RESERVA_TAREFA_S } from "../dominio/pagamento.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * As devoluções (fatia B1, PR B, etapa 1): reservar uma tentativa de devolver o pagamento ao MP, e
 * registrar o que aconteceu (feita, falhou, ou repetir mais tarde). Só banco. A chamada ao MP
 * acontece entre `reservar` e `registrarFeita`/`registrarFalha`, na camada de cima.
 *
 * A chave de idempotência é o id da devolução (na rodada 0) ou `<id>-<rodada>`. A mesma chave vai em
 * toda repetição: o MP devolve o resultado do primeiro pedido, e não uma segunda devolução.
 *
 * Ordem das travas: pagamento antes de devolução (`registrarFeita`, e `registrarFalha` quando a falha
 * é `contestado`). `reservar` trava só a devolução, com `SKIP LOCKED`.
 */

const FORMATO_MP = /^[0-9]{1,20}$/;
const FORMATO_CODIGO = /^[a-z_]{1,40}$/;

/**
 * A reserva de uma tentativa. `marca` é o `enviando_ate` da reserva: quem registra a falha confere
 * que ainda é a sua. `consultarAntes` vale quando já houve tentativa ou rodada: antes de mandar de
 * novo, consulta o pagamento (o pedido anterior pode ter sido aceito sem resposta). Vale também na
 * primeira tentativa quando o pagamento já não está `approved` (contestado, devolvido ou em mediação,
 * por aviso ou pela conferência): se o dono já devolveu à mão, ou o cliente já contestou, pedir sem
 * olhar seria devolver em dobro ou pedir por cima de uma contestação.
 */
export interface ReservaDevolucao {
  readonly devolucaoId: string;
  readonly conexaoId: string;
  readonly mpPagamento: string;
  readonly valorCentavos: number;
  readonly chaveIdempotencia: string;
  readonly consultarAntes: boolean;
  readonly marca: string;
}

export type ResultadoReservaDevolucao =
  | { readonly tipo: "nada" }
  | { readonly tipo: "parada" }
  | { readonly tipo: "reservada"; readonly reserva: ReservaDevolucao };

export type ResultadoFalhaDevolucao = "repetir" | "falhou" | "perdida";

export interface Devolucoes {
  /** Toma a próxima devolução pendente e vencida, se a conta dela não está parada e ninguém a tem. */
  reservar(empresaId: EmpresaId, devolucaoId: string): Promise<ResultadoReservaDevolucao>;
  /**
   * Registra a devolução feita. Vale mesmo que a reserva tenha sido tomada: o dinheiro já voltou.
   * `false` se já estava feita.
   */
  registrarFeita(
    empresaId: EmpresaId,
    reserva: ReservaDevolucao,
    mpDevolucao: string | null,
  ): Promise<boolean>;
  /**
   * Registra a falha: repete na próxima espera, ou vira `falhou` (com tentativas = 0) quando acabam.
   * Com `contestado`, grava `charged_back` no pagamento na mesma transação: a contestação é do
   * pagamento, e não some se a tentativa seguinte falhar por outro motivo.
   */
  registrarFalha(
    empresaId: EmpresaId,
    reserva: ReservaDevolucao,
    codigo: string,
  ): Promise<ResultadoFalhaDevolucao>;
}

export interface OpcoesDevolucoes {
  readonly comEmpresa: ComEmpresa;
}

interface LinhaParaReservar {
  readonly id: string;
  readonly rodada: number;
  readonly tentativas: number;
  readonly mp_pagamento: string;
  readonly valor_centavos: number;
  readonly conexao_id: string;
  readonly situacao: string;
}

/** Conta parada (sem acesso, ou desligada): a mesma condição que a lista de devoluções usa. */
async function contaParada(
  tx: Transacao,
  empresaId: EmpresaId,
  conexaoId: string,
): Promise<boolean> {
  const { rows } = await tx.query<{ estado: string; problema: string | null }>(
    "SELECT estado, problema FROM public.mp_conexoes WHERE empresa_id = $1 AND id = $2",
    [empresaId, conexaoId],
  );
  return contaNaoDevolve(rows[0] ?? null);
}

/**
 * Fábrica das devoluções sobre o `comEmpresa` injetado. Cada método é uma transação própria, com o
 * ator de pagamento.
 */
export function criarDevolucoes({ comEmpresa }: OpcoesDevolucoes): Devolucoes {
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
    reservar(empresaId, devolucaoId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoReservaDevolucao> => {
            const { rows } = await tx.query<LinhaParaReservar>(
              `SELECT d.id, d.rodada, d.tentativas, p.mp_pagamento, p.valor_centavos, p.situacao,
                      c.conexao_id
                 FROM public.devolucoes d
                 JOIN public.pagamentos p ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
                 JOIN public.cobrancas c ON c.empresa_id = p.empresa_id AND c.id = p.cobranca_id
                WHERE d.empresa_id = $1 AND d.id = $2
                  AND d.estado = 'pendente' AND d.proxima_em <= clock_timestamp()
                  AND (d.enviando_ate IS NULL OR d.enviando_ate <= clock_timestamp())
                  FOR UPDATE OF d SKIP LOCKED`,
              [empresaId, devolucaoId],
            );
            const l = rows[0];
            if (l === undefined) {
              return { tipo: "nada" };
            }
            if (await contaParada(tx, empresaId, l.conexao_id)) {
              // Não conta como tentativa: a conta voltando a valer não gasta nenhuma.
              await tx.query(
                `UPDATE public.devolucoes
                    SET proxima_em = clock_timestamp() + make_interval(hours => $3::integer)
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, devolucaoId, ADIAR_PARADA_H],
              );
              return { tipo: "parada" };
            }

            // Conta a tentativa ANTES de mandar: se o processo cair depois do envio, a próxima consulta
            // sabe que houve uma.
            const { rows: marcadas } = await tx.query<{ marca: string; tentativas: number }>(
              `UPDATE public.devolucoes
                  SET tentativas = tentativas + 1,
                      enviando_ate = clock_timestamp() + make_interval(secs => $3::integer)
                WHERE empresa_id = $1 AND id = $2
                RETURNING enviando_ate::text AS marca, tentativas`,
              [empresaId, devolucaoId, RESERVA_TAREFA_S],
            );
            const marcada = marcadas[0];
            if (marcada === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            return {
              tipo: "reservada",
              reserva: {
                devolucaoId,
                conexaoId: l.conexao_id,
                mpPagamento: l.mp_pagamento,
                valorCentavos: l.valor_centavos,
                chaveIdempotencia: l.rodada > 0 ? `${devolucaoId}-${l.rodada}` : devolucaoId,
                consultarAntes: l.tentativas > 0 || l.rodada > 0 || l.situacao !== "approved",
                marca: marcada.marca,
              },
            };
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    registrarFeita(empresaId, reserva, mpDevolucao) {
      if (mpDevolucao !== null && !FORMATO_MP.test(mpDevolucao)) {
        return Promise.reject(new ErroPagamentos("dado_incoerente"));
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<boolean> => {
            const { rows: ligada } = await tx.query<{ pagamento_id: string }>(
              "SELECT pagamento_id FROM public.devolucoes WHERE empresa_id = $1 AND id = $2",
              [empresaId, reserva.devolucaoId],
            );
            const pagamentoId = ligada[0]?.pagamento_id;
            if (pagamentoId === undefined) {
              return false;
            }
            // Pagamento primeiro, depois a devolução (a ordem de todas as travas).
            const { rows: pagamentos } = await tx.query<{ valor_centavos: number }>(
              "SELECT valor_centavos FROM public.pagamentos WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
              [empresaId, pagamentoId],
            );
            const pagamento = pagamentos[0];
            if (pagamento === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            const { rows: devolvidas } = await tx.query<{ estado: string }>(
              "SELECT estado FROM public.devolucoes WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
              [empresaId, reserva.devolucaoId],
            );
            if (devolvidas[0] === undefined || devolvidas[0].estado === "feita") {
              return false;
            }
            await tx.query(
              `UPDATE public.devolucoes
                  SET estado = 'feita', mp_devolucao = $3, erro = NULL, enviando_ate = NULL
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, reserva.devolucaoId, mpDevolucao],
            );
            await tx.query(
              `UPDATE public.pagamentos
                  SET situacao = 'refunded', devolvido_centavos = valor_centavos
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, pagamentoId],
            );
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    registrarFalha(empresaId, reserva, codigo) {
      if (!FORMATO_CODIGO.test(codigo)) {
        return Promise.reject(new ErroPagamentos("dado_incoerente"));
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoFalhaDevolucao> => {
            // Contestado: o pagamento é travado antes da devolução (a ordem de todas as travas), para
            // gravar `charged_back` nele. `pagamento_id` não muda, então a leitura sem trava basta.
            let pagamentoContestado: string | null = null;
            if (codigo === "contestado") {
              const { rows: ligada } = await tx.query<{ pagamento_id: string }>(
                "SELECT pagamento_id FROM public.devolucoes WHERE empresa_id = $1 AND id = $2",
                [empresaId, reserva.devolucaoId],
              );
              const pagamentoId = ligada[0]?.pagamento_id;
              if (pagamentoId === undefined) {
                return "perdida";
              }
              const { rows: pagamentos } = await tx.query(
                "SELECT 1 FROM public.pagamentos WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
                [empresaId, pagamentoId],
              );
              if (pagamentos.length === 0) {
                throw new ErroPagamentos("estado_inconsistente");
              }
              pagamentoContestado = pagamentoId;
            }
            const { rows } = await tx.query<{ marca_atual: string | null; tentativas: number }>(
              `SELECT enviando_ate::text AS marca_atual, tentativas
                 FROM public.devolucoes
                WHERE empresa_id = $1 AND id = $2
                  FOR UPDATE`,
              [empresaId, reserva.devolucaoId],
            );
            const l = rows[0];
            // Só a reserva dona da tentativa registra; senão a devolução mudou de mão. Nada vai ao
            // pagamento nesse caso.
            if (l === undefined || l.marca_atual !== reserva.marca) {
              return "perdida";
            }
            // Com a marca certa, a contestação vira a situação do pagamento. Um reembolso não volta.
            if (pagamentoContestado !== null) {
              await tx.query(
                `UPDATE public.pagamentos SET situacao = 'charged_back'
                  WHERE empresa_id = $1 AND id = $2 AND situacao <> 'refunded'`,
                [empresaId, pagamentoContestado],
              );
            }
            // A espera é a da tentativa que acabou de falhar; sem espera, a devolução desiste.
            const espera = ESPERAS_DEVOLUCAO_MIN[l.tentativas - 1];
            if (espera === undefined) {
              await tx.query(
                `UPDATE public.devolucoes
                    SET estado = 'falhou', tentativas = 0, erro = $3, enviando_ate = NULL
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, reserva.devolucaoId, codigo],
              );
              return "falhou";
            }
            await tx.query(
              `UPDATE public.devolucoes
                  SET proxima_em = clock_timestamp() + make_interval(mins => $3::integer),
                      erro = $4, enviando_ate = NULL
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, reserva.devolucaoId, espera, codigo],
            );
            return "repetir";
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },
  };
}
