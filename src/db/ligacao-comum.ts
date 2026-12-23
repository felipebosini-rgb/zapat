// Ligação compartilhada (fatia 2.1c-2 PR B, etapa 2): o que ligar pelo painel e ligar por mensagem
// dividem. Só importa `./com-empresa.ts` (tipos) e `../dominio/*`. Sem log, sem `SELECT *`, sem
// `.message` de erro do banco: só `code` e `constraint`.

import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type ConteudoLigada,
  type Minimo,
  SERVICOS_NO_AVISO_MAX,
  type ServicoNoAviso,
} from "../dominio/ligar-secretaria.ts";
import { AUTOR_SEM_DONO } from "../dominio/mudancas.ts";
import type { TipoPreco } from "../dominio/orcamentos.ts";
import type { Transacao } from "./com-empresa.ts";

/** Classe da trava consultiva de mudanças e ligação (D14): `pg_advisory_xact_lock(7306, ...)`. */
export const CLASSE_TRAVA_MUDANCAS = 7306;

/**
 * A trava da empresa para mudanças, desfazer e ligar/desligar (D14, trava 1): põe em fila as
 * operações da mesma empresa entre si. Não trava linha nenhuma.
 */
export async function travarMudancasDaEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
    CLASSE_TRAVA_MUDANCAS,
    `mudancas:${empresaId}`,
  ]);
}

/** As quatro colunas de `app.minimo_da_secretaria()` (ou do mesmo conjunto, com outros nomes). */
export interface LinhaDoMinimo {
  readonly tem_nome?: boolean | null;
  readonly tem_servico?: boolean | null;
  readonly tem_horario?: boolean | null;
  readonly tem_profissional?: boolean | null;
}

/** A única leitura do mínimo a partir de uma linha: ausente ou nula conta como "falta". */
export function minimoDaLinha(linha: LinhaDoMinimo | undefined): Minimo {
  return {
    nome: linha?.tem_nome === true,
    servico: linha?.tem_servico === true,
    horario: linha?.tem_horario === true,
    profissional: linha?.tem_profissional === true,
  };
}

/** O mínimo agora, na transação (a mesma função que o gatilho do banco usa). */
export async function lerMinimo(tx: Transacao): Promise<Minimo> {
  const { rows } = await tx.query<LinhaDoMinimo>(
    "SELECT tem_nome, tem_servico, tem_horario, tem_profissional FROM app.minimo_da_secretaria()",
  );
  return minimoDaLinha(rows[0]);
}

/** Erro do banco que é a recusa do mínimo (23514 na restrição do gatilho), sem ler a mensagem. */
export function ehMinimoRecusado(erro: unknown): boolean {
  const e = erro as { code?: unknown; constraint?: unknown } | null;
  return e?.code === "23514" && e.constraint === "secretaria_config_minimo";
}

/**
 * R20 (A3): ao ligar, as mensagens de cliente que ainda estavam pendentes nas conversas de WhatsApp
 * ativas saem da fila sem resposta. Quem chegou enquanto ela estava desligada não foi respondido e não
 * é respondido agora; a mensagem nova, quando chegar, é a única pendente. Conversa que espera o dono
 * fica como está (a R8 cuida dela). Mesma transação da ligação.
 */
async function tirarDaFilaOsPendentesDoWhatsapp(
  tx: Transacao,
  empresaId: EmpresaId,
): Promise<void> {
  await tx.query(
    `UPDATE public.mensagens m SET processada_em = clock_timestamp()
       FROM public.conversas c
      WHERE m.empresa_id = $1 AND c.empresa_id = m.empresa_id AND c.id = m.conversa_id
        AND c.canal = 'whatsapp' AND c.estado = 'ativa'
        AND m.autor = 'cliente' AND m.processada_em IS NULL`,
    [empresaId],
  );
}

/**
 * Grava o aviso "a secretária foi ligada" de cada dono ativo da empresa (uma linha por dono, o mesmo
 * conteúdo para todos). A lista e a tabela de serviços saem de consultas feitas aqui, na transação.
 * Devolve quantos avisos gravou.
 */
export async function gravarAvisosDeLigada(
  tx: Transacao,
  p: { readonly empresaId: EmpresaId; readonly atorId: ContaId },
): Promise<number> {
  const donos = await tx.query<{ conta_id: string; nome: string }>(
    "SELECT conta_id, nome FROM app.donos_da_empresa() ORDER BY conta_id",
  );
  // A lista e o total saem de UMA consulta: o mesmo retrato dos serviços ativos (R20, e-mail).
  const servicos = await tx.query<{
    nome: string;
    tipo_preco: TipoPreco;
    preco_centavos: number;
    desconto_maximo_pct: number | null;
    cobrar_online: boolean;
    total: number;
  }>(
    `SELECT s.nome, s.tipo_preco, s.preco_centavos, s.desconto_maximo_pct, s.cobrar_online,
            count(*) OVER ()::int AS total
       FROM public.servicos s
      WHERE s.ativo
      ORDER BY lower(s.nome), s.id
      LIMIT $1`,
    [SERVICOS_NO_AVISO_MAX],
  );
  const regra = await tx.query<{
    desconto_maximo_pct: number;
    limite_dono_centavos: number | null;
  }>("SELECT desconto_maximo_pct, limite_dono_centavos FROM public.regras_orcamento");
  const autor = donos.rows.find((d) => d.conta_id === p.atorId);
  const conteudo: ConteudoLigada = {
    autorNome: autor?.nome ?? AUTOR_SEM_DONO,
    servicos: servicos.rows.map(
      (s): ServicoNoAviso => ({
        nome: s.nome,
        tipoPreco: s.tipo_preco,
        precoCentavos: s.preco_centavos,
        descontoMaximoPct: s.desconto_maximo_pct,
        ...(s.cobrar_online ? { cobrarOnline: true as const } : {}),
      }),
    ),
    totalServicos: servicos.rows[0]?.total ?? 0,
    descontoMaximoPct: regra.rows[0]?.desconto_maximo_pct ?? 0,
    limiteDonoCentavos: regra.rows[0]?.limite_dono_centavos ?? null,
  };
  const json = JSON.stringify(conteudo);
  for (const dono of donos.rows) {
    await tx.query(
      `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo)
       VALUES ($1, $2, 'ligada', $3::jsonb)`,
      [p.empresaId, dono.conta_id, json],
    );
  }
  return donos.rows.length;
}

/**
 * Efeitos de passar de desligada para ligada, na mesma transação da ligação (depois do UPDATE, com
 * a trava 7306 já segurada): tira da fila os pendentes do WhatsApp e, se `primeira` (a secretária
 * nunca tinha sido ligada), grava um aviso `ligada` por dono ativo. Devolve quantos avisos gravou.
 */
export async function efeitosDeLigar(
  tx: Transacao,
  p: { readonly empresaId: EmpresaId; readonly atorId: ContaId; readonly primeira: boolean },
): Promise<number> {
  await tirarDaFilaOsPendentesDoWhatsapp(tx, p.empresaId);
  if (!p.primeira) {
    return 0;
  }
  return gravarAvisosDeLigada(tx, { empresaId: p.empresaId, atorId: p.atorId });
}
