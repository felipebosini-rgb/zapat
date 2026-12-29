import type { ContaId } from "../dominio/conta-id.ts";
import {
  type SituacaoDaDevolucaoAberta,
  situacaoDaDevolucaoAberta,
} from "../dominio/devolucao-aberta.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { MotivoDevolucao, SituacaoMp } from "../dominio/pagamento.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type CifradorEmpresa, ErroCifra } from "../seguranca/cifra.ts";
import type { Cofre } from "./chaves.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * As devoluções que ainda não saíram (B2a, PR F, etapa A1): a lista da tela Pagamento do painel, e a
 * volta de uma devolução `falhou` para a fila (`reabrir`). Só o dono vê e reabre; a
 * empresa vem de `empresaId`, e a RLS confere de novo.
 *
 * A leitura é uma consulta só, sem trava. O nome do cliente é do atendimento ATUAL da cadeia de
 * remarcações, e a decifragem acontece fora da transação (ver `src/db/agenda.ts`).
 */

export const MAX_DEVOLUCOES_ABERTAS = 100;

export interface DevolucaoAberta {
  readonly id: string;
  /** O atendimento atual da cadeia de remarcações. */
  readonly agendamentoId: string;
  readonly servicoNome: string;
  /** Decifrado; "nome indisponível" se não abre. */
  readonly clienteNome: string;
  readonly inicio: Date;
  readonly valorCentavos: number;
  readonly devolvidoCentavos: number;
  readonly motivo: MotivoDevolucao;
  readonly situacao: SituacaoDaDevolucaoAberta;
}

export type ResultadoReabrir = "reaberta" | "ja_em_andamento" | "ja_feita";

export interface DevolucoesAbertas {
  listar(
    empresaId: EmpresaId,
  ): Promise<{ readonly itens: readonly DevolucaoAberta[]; readonly haMais: boolean }>;
  /** `null` = não existe nesta empresa (ou id fora do formato). */
  reabrir(
    empresaId: EmpresaId,
    contaId: ContaId,
    devolucaoId: string,
  ): Promise<ResultadoReabrir | null>;
}

export interface OpcoesDevolucoesAbertas {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

interface LinhaAberta {
  readonly id: string;
  readonly motivo: MotivoDevolucao;
  readonly estado: "pendente" | "falhou";
  readonly erro: string | null;
  readonly valor_centavos: number;
  readonly devolvido_centavos: number;
  readonly situacao_pagamento: SituacaoMp;
  readonly proxima_em: Date | null;
  readonly conta_id: string | null;
  readonly conta_mp_usuario: string | null;
  readonly conta_estado: string | null;
  readonly conta_problema: string | null;
  readonly agendamento_id: string;
  readonly inicio: Date;
  readonly cliente_nome: Buffer;
  readonly servico_nome: string;
}

const NOME_INDISPONIVEL = "nome indisponível";

/** Decifra o nome do cliente; só o item que não abre vira "nome indisponível". */
function nomeDoCliente(cifrador: CifradorEmpresa, cifrado: Buffer): string {
  try {
    return cifrador.decifrar("agendamentos.cliente_nome", cifrado);
  } catch (erro) {
    if (erro instanceof ErroCifra) {
      return NOME_INDISPONIVEL;
    }
    throw erro;
  }
}

export function criarDevolucoesAbertas(o: OpcoesDevolucoesAbertas): DevolucoesAbertas {
  const { comEmpresa, cofre } = o;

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
    listar(empresaId) {
      return executar(async () => {
        // Antes da transação: o cofre pode criar a chave, e isso não cabe dentro de `comEmpresa`.
        const cifrador = await cofre.daEmpresa(empresaId);
        const linhas = await comEmpresa(empresaId, async (tx: Transacao) => {
          const { rows } = await tx.query<LinhaAberta>(
            `SELECT d.id, d.motivo, d.estado, d.erro, d.valor_centavos,
                    p.devolvido_centavos, p.situacao AS situacao_pagamento,
                    CASE WHEN d.proxima_em > clock_timestamp() THEN d.proxima_em END AS proxima_em,
                    m.id AS conta_id, m.mp_usuario AS conta_mp_usuario,
                    m.estado AS conta_estado, m.problema AS conta_problema,
                    at.id AS agendamento_id, lower(at.periodo) AS inicio,
                    at.cliente_nome, s.nome AS servico_nome
               FROM public.devolucoes d
               JOIN public.pagamentos p ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
               JOIN public.cobrancas co ON co.empresa_id = p.empresa_id AND co.id = p.cobranca_id
               LEFT JOIN public.mp_conexoes m ON m.empresa_id = co.empresa_id AND m.id = co.conexao_id
               JOIN public.agendamentos a0 ON a0.empresa_id = co.empresa_id AND a0.id = co.agendamento_id
               JOIN LATERAL (
                 WITH RECURSIVE cadeia AS (
                   SELECT x.id, x.periodo, x.cliente_nome, x.servico_id, 0 AS nivel
                     FROM public.agendamentos x
                    WHERE x.empresa_id = co.empresa_id AND x.id = a0.id
                   UNION ALL
                   SELECT f.id, f.periodo, f.cliente_nome, f.servico_id, c.nivel + 1
                     FROM cadeia c
                     JOIN public.agendamentos f
                       ON f.empresa_id = co.empresa_id AND f.remarcado_de_id = c.id
                 )
                 SELECT id, periodo, cliente_nome, servico_id FROM cadeia
                  ORDER BY nivel DESC LIMIT 1
               ) at ON true
               JOIN public.servicos s ON s.empresa_id = co.empresa_id AND s.id = at.servico_id
              WHERE d.empresa_id = $1
                AND d.estado IN ('pendente', 'falhou')
                AND p.situacao <> 'refunded'
                AND p.devolvido_centavos < p.valor_centavos
              ORDER BY d.criado_em, d.id
              LIMIT ${MAX_DEVOLUCOES_ABERTAS + 1}`,
            [empresaId],
          );
          return rows;
        });
        const haMais = linhas.length > MAX_DEVOLUCOES_ABERTAS;
        const itens = linhas.slice(0, MAX_DEVOLUCOES_ABERTAS).map(
          (l): DevolucaoAberta => ({
            id: l.id,
            agendamentoId: l.agendamento_id,
            servicoNome: l.servico_nome,
            clienteNome: nomeDoCliente(cifrador, l.cliente_nome),
            inicio: l.inicio,
            valorCentavos: l.valor_centavos,
            devolvidoCentavos: l.devolvido_centavos,
            motivo: l.motivo,
            situacao: situacaoDaDevolucaoAberta({
              estado: l.estado,
              erro: l.erro,
              situacaoDoPagamento: l.situacao_pagamento,
              proximaEm: l.proxima_em,
              conta:
                l.conta_id === null || l.conta_mp_usuario === null || l.conta_estado === null
                  ? null
                  : {
                      mpUsuario: l.conta_mp_usuario,
                      estado: l.conta_estado,
                      problema: l.conta_problema,
                    },
            }),
          }),
        );
        return { itens, haMais };
      });
    },

    reabrir(empresaId, contaId, devolucaoId) {
      const id = lerUuid(devolucaoId);
      if (id === null) {
        return Promise.resolve(null);
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoReabrir | null> => {
            // Só `falhou` volta para a fila. Rodada nova: a consulta antes da próxima tentativa é
            // do laço (`reservar` vê `rodada > 0`).
            const { rows: reabertas } = await tx.query<{ id: string }>(
              `UPDATE public.devolucoes
                  SET estado = 'pendente', rodada = rodada + 1, proxima_em = clock_timestamp()
                WHERE empresa_id = $1 AND id = $2 AND estado = 'falhou'
                RETURNING id`,
              [empresaId, id],
            );
            if (reabertas.length === 1) {
              return "reaberta";
            }
            const { rows: atuais } = await tx.query<{ estado: string }>(
              "SELECT estado FROM public.devolucoes WHERE empresa_id = $1 AND id = $2",
              [empresaId, id],
            );
            const atual = atuais[0];
            if (atual === undefined) {
              return null;
            }
            return atual.estado === "feita" ? "ja_feita" : "ja_em_andamento";
          },
          { atorId: contaId },
        ),
      );
    },
  };
}
