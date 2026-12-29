import { contaNaoDevolve } from "../dominio/devolucao-aberta.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type AmbienteMp,
  type EstadoDevolucao,
  type FatosDaReserva,
  type MotivoDevolucao,
  RESERVA_MIN,
  type SituacaoMp,
} from "../dominio/pagamento.ts";
import {
  type FatosDoPagamento,
  type PagamentoLido,
  resumirSituacoes,
  type SituacaoDaDevolucao,
  situacaoDaDevolucao,
} from "../dominio/selo-pagamento.ts";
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

interface LinhaPagamentoDoAgendamento {
  pedido_id: string;
  reserva_ate: Date;
  pagamento_id: string | null;
  mp_pagamento: string | null;
  situacao: SituacaoMp | null;
  destino: PagamentoLido["destino"] | null;
  valor_centavos: number | null;
  devolvido_centavos: number | null;
  aprovado_em: Date | null;
  devolucao_estado: EstadoDevolucao | null;
  devolucao_motivo: MotivoDevolucao | null;
  devolucao_valor_centavos: number | null;
  conta_estado: string | null;
  conta_problema: string | null;
}

/**
 * Os pagamentos de cada atendimento pedido, pela cadeia de remarcações (a cobrança é do original, e
 * a remarcação herda o que ele pagou). Chave = id pedido; id sem cobrança (ou de outra empresa) não
 * entra. Uma consulta só, sem trava. `ids` vazio não consulta.
 */
export async function pagamentosDosAgendamentosNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  ids: readonly string[],
): Promise<ReadonlyMap<string, FatosDoPagamento>> {
  if (ids.length === 0) {
    return new Map();
  }
  const { rows } = await tx.query<LinhaPagamentoDoAgendamento>(
    `WITH RECURSIVE cadeia AS (
       SELECT a.id AS pedido_id, a.id, a.remarcado_de_id
         FROM public.agendamentos a
        WHERE a.empresa_id = $1 AND a.id = ANY($2::uuid[])
       UNION ALL
       SELECT c.pedido_id, o.id, o.remarcado_de_id
         FROM cadeia c
         JOIN public.agendamentos o ON o.empresa_id = $1 AND o.id = c.remarcado_de_id
     )
     SELECT c.pedido_id, co.reserva_ate,
            p.id AS pagamento_id, p.mp_pagamento, p.situacao, p.destino,
            p.valor_centavos, p.devolvido_centavos, p.aprovado_em,
            d.estado AS devolucao_estado, d.motivo AS devolucao_motivo,
            d.valor_centavos AS devolucao_valor_centavos,
            m.estado AS conta_estado, m.problema AS conta_problema
       FROM cadeia c
       JOIN public.cobrancas co ON co.empresa_id = $1 AND co.agendamento_id = c.id
       LEFT JOIN public.mp_conexoes m ON m.empresa_id = co.empresa_id AND m.id = co.conexao_id
       LEFT JOIN public.pagamentos p ON p.empresa_id = co.empresa_id AND p.cobranca_id = co.id
       LEFT JOIN public.devolucoes d ON d.empresa_id = p.empresa_id AND d.pagamento_id = p.id
      ORDER BY c.pedido_id, p.criado_em, p.id`,
    [empresaId, ids],
  );
  const porPedido = new Map<string, { reservaAte: Date; pagamentos: PagamentoLido[] }>();
  for (const l of rows) {
    let fatos = porPedido.get(l.pedido_id);
    if (fatos === undefined) {
      fatos = { reservaAte: l.reserva_ate, pagamentos: [] };
      porPedido.set(l.pedido_id, fatos);
    }
    if (l.pagamento_id !== null && l.mp_pagamento !== null && l.situacao !== null) {
      // Conta sem linha (não deveria acontecer: `conexao_id` é obrigatório) conta como parada.
      const conta =
        l.conta_estado === null ? null : { estado: l.conta_estado, problema: l.conta_problema };
      const parada = l.devolucao_estado !== null && contaNaoDevolve(conta);
      fatos.pagamentos.push({
        mpPagamento: l.mp_pagamento,
        situacao: l.situacao,
        destino: l.destino ?? "nenhum",
        valorCentavos: l.valor_centavos ?? 0,
        devolvidoCentavos: l.devolvido_centavos ?? 0,
        aprovadoEm: l.aprovado_em,
        devolucao:
          l.devolucao_estado === null || l.devolucao_motivo === null
            ? null
            : {
                estado: l.devolucao_estado,
                motivo: l.devolucao_motivo,
                valorCentavos: l.devolucao_valor_centavos ?? 0,
              },
        ...(parada ? { contaParada: true as const } : {}),
      });
    }
  }
  return porPedido;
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

/**
 * Quantas reservas de serviço pago o cliente tem aguardando pagamento (`proposto`, de qualquer origem).
 * Sob a trava do cliente (7301): o link e a secretária contam ao mesmo tempo, sem uma passar a outra.
 */
export async function propostosDoClienteNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  clienteId: string,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM public.agendamentos
      WHERE empresa_id = $1 AND cliente_id = $2 AND status = 'proposto'`,
    [empresaId, clienteId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Há conta do MP ligada do ambiente? Leitura sem trava: serve para decidir o motivo da recusa
 * antes do profissional. A gravação confere de novo com `conexaoLigadaNaTransacao` (FOR SHARE).
 */
export async function conexaoLigadaSemTrava(
  tx: Transacao,
  empresaId: EmpresaId,
  ambiente: AmbienteMp,
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM public.mp_conexoes
      WHERE empresa_id = $1 AND estado = 'ligada' AND ambiente = $2`,
    [empresaId, ambiente],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * A reserva nasceu de proposta confirmada numa conversa de TESTE e a conta é de PRODUÇÃO: nunca
 * pode cobrar de verdade. Aliases fixos: `a` = agendamento original da cobrança, `m` = conta do MP
 * da cobrança. Usado aqui e em `dadosDoCheckout` (pagamentos.ts), que é a porta de toda abertura.
 */
export const NASCEU_EM_TESTE_COM_CONTA_REAL = `(m.ambiente = 'producao' AND EXISTS (
  SELECT 1
    FROM public.propostas_agendamento pr
    JOIN public.conversas cv ON cv.empresa_id = pr.empresa_id AND cv.id = pr.conversa_id
   WHERE pr.empresa_id = a.empresa_id AND pr.agendamento_id = a.id
     AND pr.estado = 'confirmada' AND cv.teste))`;

/** O que a leitura de reservas devolve (sem nada do que a secretária não pode mostrar). */
export interface ReservaLida {
  readonly fatos: FatosDaReserva;
  readonly cobrancaId: string;
  readonly referencia: string;
  /** Agendamento original da cadeia (o que a cobrança cobre). */
  readonly agendamentoId: string;
  readonly valorCentavos: number;
  /** Endereço do pagamento: NUNCA sai da conversa; só a situação decide o que se diz. */
  readonly checkoutUrl: string | null;
  /** Há pagamento em análise (in_process ou authorized) sem destino decidido. */
  readonly emAnalise: boolean;
  readonly reservaAte: Date;
  /** Quando a cobrança foi criada (a janela de 24 h da secretária usa esta data). */
  readonly criadoEm: Date;
  /** "HH:MM" do fim da reserva, no fuso da empresa. */
  readonly reservaRotulo: string;
  readonly servicoNome: string;
  /** Início do atual da cadeia. */
  readonly inicio: Date;
  /** Dia local "AAAA-MM-DD" e hora "HH:MM" do atual da cadeia. */
  readonly dia: string;
  readonly hora: string;
  /**
   * A devolução escolhida (a de `resumirSituacoes`). Contestada sai como `falhou`: a secretária, que
   * lê isto, continua dizendo para falar com o responsável. Quem mostra ao cliente lê
   * `devolucaoContestada`.
   */
  readonly devolucao: { readonly motivo: MotivoDevolucao; readonly estado: EstadoDevolucao } | null;
  /** A devolução escolhida está contestada no cartão (charged_back ou in_mediation). */
  readonly devolucaoContestada: boolean;
}

/** O estado gravado que a secretária lê de uma devolução contestada: `falhou` (ver `ReservaLida`). */
function estadoDaDevolucao(situacao: SituacaoDaDevolucao): EstadoDevolucao {
  return situacao === "contestada" ? "falhou" : situacao;
}

/** Filtro da leitura: exatamente um dos três. */
export type FiltroReservas =
  | { readonly cobrancaId: string }
  | { readonly agendamentoId: string }
  | { readonly clienteId: string };

/** Quantas reservas uma leitura devolve no máximo (as mais novas primeiro). */
const MAX_RESERVAS_LIDAS = 50;

interface LinhaReserva {
  cobranca_id: string;
  referencia: string;
  valor_centavos: number;
  cobranca_estado: FatosDaReserva["estadoCobranca"];
  checkout_url: string | null;
  reserva_ate: Date;
  criado_em: Date;
  reserva_rotulo: string;
  agendamento_id: string;
  status_original: FatosDaReserva["statusOriginal"];
  status_atual: FatosDaReserva["statusOriginal"];
  inicio: Date;
  dia: string;
  hora: string;
  servico_nome: string;
  pago: boolean;
  em_analise: boolean;
  prazo_passou: boolean;
  teste_sem_cobranca: boolean;
}

/**
 * As reservas (cobranças) que casam com o filtro, sem trava, na mesma consulta. Com `clienteId`, só
 * as `proposto` e as cobranças criadas nas últimas 24 h. O "atual" é o último da cadeia de
 * remarcações (a cadeia anda para a frente, por `remarcado_de_id`). A devolução escolhida é a de
 * `resumirSituacoes`, e, na situação escolhida, a mais recente.
 */
export async function lerReservasNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  filtro: FiltroReservas,
): Promise<ReservaLida[]> {
  const cobrancaId = "cobrancaId" in filtro ? filtro.cobrancaId : null;
  const agendamentoId = "agendamentoId" in filtro ? filtro.agendamentoId : null;
  const clienteId = "clienteId" in filtro ? filtro.clienteId : null;
  const { rows } = await tx.query<LinhaReserva>(
    `SELECT co.id AS cobranca_id, co.referencia, co.valor_centavos,
            co.estado AS cobranca_estado, co.checkout_url,
            co.reserva_ate, co.criado_em,
            to_char(co.reserva_ate AT TIME ZONE e.fuso_horario, 'HH24:MI') AS reserva_rotulo,
            a.id AS agendamento_id, a.status AS status_original, at.status AS status_atual,
            lower(at.periodo) AS inicio,
            to_char(lower(at.periodo) AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD') AS dia,
            to_char(lower(at.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora,
            s.nome AS servico_nome,
            EXISTS (
              SELECT 1 FROM public.pagamentos p
               WHERE p.empresa_id = co.empresa_id AND p.cobranca_id = co.id
                 AND p.destino = 'confirmou'
            ) AS pago,
            EXISTS (
              SELECT 1 FROM public.pagamentos p
               WHERE p.empresa_id = co.empresa_id AND p.cobranca_id = co.id
                 AND p.situacao IN ('in_process', 'authorized') AND p.destino = 'nenhum'
            ) AS em_analise,
            co.reserva_ate <= clock_timestamp() AS prazo_passou,
            ${NASCEU_EM_TESTE_COM_CONTA_REAL} AS teste_sem_cobranca
       FROM public.cobrancas co
       JOIN public.agendamentos a ON a.empresa_id = co.empresa_id AND a.id = co.agendamento_id
       JOIN public.mp_conexoes m ON m.empresa_id = co.empresa_id AND m.id = co.conexao_id
       JOIN public.empresas e ON e.id = co.empresa_id
       JOIN LATERAL (
         WITH RECURSIVE cadeia AS (
           SELECT x.id, x.status, x.periodo, x.servico_id, 0 AS nivel
             FROM public.agendamentos x
            WHERE x.empresa_id = co.empresa_id AND x.id = a.id
           UNION ALL
           SELECT f.id, f.status, f.periodo, f.servico_id, c.nivel + 1
             FROM cadeia c
             JOIN public.agendamentos f
               ON f.empresa_id = co.empresa_id AND f.remarcado_de_id = c.id
         )
         SELECT id, status, periodo, servico_id FROM cadeia ORDER BY nivel DESC LIMIT 1
       ) at ON true
       JOIN public.servicos s ON s.empresa_id = co.empresa_id AND s.id = at.servico_id
      WHERE co.empresa_id = $1
        AND ($2::uuid IS NULL OR co.id = $2::uuid)
        AND ($3::uuid IS NULL OR a.id = $3::uuid)
        AND ($4::uuid IS NULL OR (
              a.cliente_id = $4::uuid
              AND (a.status = 'proposto'
                   OR co.criado_em > clock_timestamp() - make_interval(hours => 24))))
      ORDER BY co.criado_em DESC, co.id DESC
      LIMIT ${MAX_RESERVAS_LIDAS}`,
    [empresaId, cobrancaId, agendamentoId, clienteId],
  );
  if (rows.length === 0) {
    return [];
  }
  const { rows: devolucoes } = await tx.query<{
    cobranca_id: string;
    estado: EstadoDevolucao;
    motivo: MotivoDevolucao;
    situacao: SituacaoMp;
    valor_pagamento: number;
    devolvido_centavos: number;
  }>(
    `SELECT p.cobranca_id, d.estado, d.motivo,
            p.situacao, p.valor_centavos AS valor_pagamento, p.devolvido_centavos
       FROM public.devolucoes d
       JOIN public.pagamentos p ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
      WHERE p.empresa_id = $1 AND p.cobranca_id = ANY($2::uuid[])
      ORDER BY d.criado_em DESC, d.id DESC`,
    [empresaId, rows.map((l) => l.cobranca_id)],
  );
  return rows.map((l): ReservaLida => {
    // Cada devolução com a situação que o MP já informou; a ordem (mais recente primeiro) é a da consulta.
    const porLinha = devolucoes
      .filter((d) => d.cobranca_id === l.cobranca_id)
      .flatMap((d) => {
        const situacao = situacaoDaDevolucao({
          situacao: d.situacao,
          valorCentavos: d.valor_pagamento,
          devolvidoCentavos: d.devolvido_centavos,
          devolucao: { estado: d.estado },
        });
        return situacao === null ? [] : [{ linha: d, situacao }];
      });
    const situacao = resumirSituacoes(porLinha.map((x) => x.situacao));
    const escolhida =
      situacao === null ? undefined : porLinha.find((x) => x.situacao === situacao)?.linha;
    const devolucao =
      situacao === null || escolhida === undefined
        ? null
        : { motivo: escolhida.motivo, estado: estadoDaDevolucao(situacao) };
    return {
      fatos: {
        statusOriginal: l.status_original,
        statusAtual: l.status_atual,
        estadoCobranca: l.cobranca_estado,
        pago: l.pago,
        prazoPassou: l.prazo_passou,
        devolucao,
        testeSemCobranca: l.teste_sem_cobranca,
      },
      cobrancaId: l.cobranca_id,
      referencia: l.referencia,
      agendamentoId: l.agendamento_id,
      valorCentavos: l.valor_centavos,
      checkoutUrl: l.checkout_url,
      emAnalise: l.em_analise,
      reservaAte: l.reserva_ate,
      criadoEm: l.criado_em,
      reservaRotulo: l.reserva_rotulo,
      servicoNome: l.servico_nome,
      inicio: l.inicio,
      dia: l.dia,
      hora: l.hora,
      devolucao,
      devolucaoContestada: situacao === "contestada",
    };
  });
}
