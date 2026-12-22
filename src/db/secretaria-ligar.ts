import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type ConteudoLigada,
  type Minimo,
  minimoCompleto,
  SERVICOS_NO_AVISO_MAX,
  type ServicoNoAviso,
} from "../dominio/ligar-secretaria.ts";
import { AUTOR_SEM_DONO } from "../dominio/mudancas.ts";
import type { TipoPreco } from "../dominio/orcamentos.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";

/**
 * Ligar e desligar a secretária (fatia 2.1c-2, PR A). A chave da secretária (`ligada`) e a primeira
 * ligação ficam em `public.secretaria_config`; o mínimo vem de `app.minimo_da_secretaria()`. Quem
 * liga e desliga é uma pessoa (dono ou administrador atuando): os atores de sistema são recusados
 * aqui e pelo trigger do banco. Sem log, sem `SELECT *`, sem `.message`.
 */

/** Classe da trava consultiva de mudanças (a mesma de `db/mudancas-config.ts`, D14). */
const CLASSE_TRAVA_MUDANCAS = 7306;

export interface SituacaoDaSecretaria {
  readonly ligada: boolean;
  readonly minimo: Minimo;
  /** Ligada e com o mínimo completo: a secretária responde os clientes. */
  readonly atende: boolean;
  readonly primeiraLigacaoEm: Date | null;
}

export type ResultadoLigar =
  | { readonly ok: true; readonly primeira: boolean }
  | { readonly ok: false; readonly motivo: "minimo_incompleto"; readonly minimo: Minimo };

export interface SecretariaLigar {
  /** Uma consulta só. Erro do banco sobe: nunca vira "desligada". */
  lerSituacao(empresaId: EmpresaId): Promise<SituacaoDaSecretaria>;
  ligar(empresaId: EmpresaId, atorId: ContaId): Promise<ResultadoLigar>;
  desligar(empresaId: EmpresaId, atorId: ContaId): Promise<{ ok: true; mudou: boolean }>;
  /** Conversas de clientes (canal whatsapp) com a janela de 24 horas aberta agora. */
  conversasDeClientesAbertas(empresaId: EmpresaId): Promise<number>;
}

/** Erro de ligar/desligar: o código é fixo e nunca leva texto. */
export class ErroSecretariaLigar extends Error {
  readonly codigo: "ator_invalido" | "erro_interno";
  constructor(codigo: "ator_invalido" | "erro_interno", opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroSecretariaLigar";
    this.codigo = codigo;
  }
}

export interface OpcoesSecretariaLigar {
  readonly comEmpresa: ComEmpresa;
}

/**
 * A trava da empresa para ligar e desligar: a MESMA chave e o MESMO comando de
 * `travarMudancasDaEmpresa` (db/mudancas-config.ts), para que uma mudança de preço e uma ligação
 * da mesma empresa fiquem em fila. A PR B junta os dois num só módulo; até lá a chave é a mesma.
 */
async function travarLigacaoDaEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
    CLASSE_TRAVA_MUDANCAS,
    `mudancas:${empresaId}`,
  ]);
}

/** As quatro colunas de `app.minimo_da_secretaria()` (ou do mesmo conjunto, com outros nomes). */
interface LinhaDoMinimo {
  readonly tem_nome?: boolean | null;
  readonly tem_servico?: boolean | null;
  readonly tem_horario?: boolean | null;
  readonly tem_profissional?: boolean | null;
}

/** A única leitura do mínimo a partir de uma linha: ausente ou nula conta como "falta". */
function minimoDaLinha(linha: LinhaDoMinimo | undefined): Minimo {
  return {
    nome: linha?.tem_nome === true,
    servico: linha?.tem_servico === true,
    horario: linha?.tem_horario === true,
    profissional: linha?.tem_profissional === true,
  };
}

async function lerMinimo(tx: Transacao): Promise<Minimo> {
  const { rows } = await tx.query<LinhaDoMinimo>(
    "SELECT tem_nome, tem_servico, tem_horario, tem_profissional FROM app.minimo_da_secretaria()",
  );
  return minimoDaLinha(rows[0]);
}

function ehAtorDeSistema(atorId: ContaId): boolean {
  return atorId === ATOR_SECRETARIA || atorId === ATOR_LINK_PUBLICO;
}

/** Erro do banco que é a recusa do mínimo (23514 na restrição do gatilho), sem ler a mensagem. */
function ehMinimoRecusado(erro: unknown): boolean {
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
 * conteúdo para todos). Roda dentro da transação de `ligar`, com o ator da ligação. Devolve quantos
 * avisos gravou.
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
    total: number;
  }>(
    `SELECT s.nome, s.tipo_preco, s.preco_centavos, s.desconto_maximo_pct,
            count(*) OVER ()::int AS total
       FROM public.servicos s
      WHERE s.ativo
      ORDER BY lower(s.nome), s.id
      LIMIT $1`,
    [SERVICOS_NO_AVISO_MAX],
  );
  const regra = await tx.query<{ desconto_maximo_pct: number }>(
    "SELECT desconto_maximo_pct FROM public.regras_orcamento",
  );
  const autor = donos.rows.find((d) => d.conta_id === p.atorId);
  const conteudo: ConteudoLigada = {
    autorNome: autor?.nome ?? AUTOR_SEM_DONO,
    servicos: servicos.rows.map(
      (s): ServicoNoAviso => ({
        nome: s.nome,
        tipoPreco: s.tipo_preco,
        precoCentavos: s.preco_centavos,
        descontoMaximoPct: s.desconto_maximo_pct,
      }),
    ),
    totalServicos: servicos.rows[0]?.total ?? 0,
    descontoMaximoPct: regra.rows[0]?.desconto_maximo_pct ?? 0,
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

export function criarSecretariaLigar({ comEmpresa }: OpcoesSecretariaLigar): SecretariaLigar {
  const api: SecretariaLigar = {
    async lerSituacao(empresaId) {
      const { rows } = await comEmpresa(empresaId, (tx) =>
        tx.query<{
          ligada: boolean | null;
          primeira_ligacao_em: Date | null;
          tem_nome: boolean;
          tem_servico: boolean;
          tem_horario: boolean;
          tem_profissional: boolean;
        }>(
          `SELECT c.ligada, c.primeira_ligacao_em,
                  m.tem_nome, m.tem_servico, m.tem_horario, m.tem_profissional
             FROM app.minimo_da_secretaria() m
             LEFT JOIN public.secretaria_config c ON c.empresa_id = $1`,
          [empresaId],
        ),
      );
      const linha = rows[0];
      const minimo = minimoDaLinha(linha);
      const ligada = linha?.ligada === true;
      return {
        ligada,
        minimo,
        atende: ligada && minimoCompleto(minimo),
        primeiraLigacaoEm: linha?.primeira_ligacao_em ?? null,
      };
    },

    async ligar(empresaId, atorId) {
      if (ehAtorDeSistema(atorId)) {
        throw new ErroSecretariaLigar("ator_invalido");
      }
      try {
        const resultado = await comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoLigar | { readonly ok: "corrida" }> => {
            await travarLigacaoDaEmpresa(tx, empresaId);
            const atual = await tx.query<{ ligada: boolean; primeira_ligacao_em: Date | null }>(
              `SELECT ligada, primeira_ligacao_em
                 FROM public.secretaria_config
                WHERE empresa_id = $1
                  FOR NO KEY UPDATE`,
              [empresaId],
            );
            const linha = atual.rows[0];
            if (linha?.ligada === true) {
              return { ok: true, primeira: false };
            }
            const minimo = await lerMinimo(tx);
            if (linha === undefined || !minimoCompleto(minimo)) {
              return { ok: false, motivo: "minimo_incompleto", minimo };
            }
            // Um ponto de salvamento: a recusa do gatilho (corrida com o painel) não aborta a transação.
            await tx.query("SAVEPOINT secretaria_ligar");
            try {
              await tx.query(
                "UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1",
                [empresaId],
              );
            } catch (erro) {
              if (!ehMinimoRecusado(erro)) {
                throw erro;
              }
              await tx.query("ROLLBACK TO SAVEPOINT secretaria_ligar");
              return { ok: "corrida" };
            }
            // Passou de desligada para ligada: o que ficou pendente enquanto estava desligada não é respondido.
            await tirarDaFilaOsPendentesDoWhatsapp(tx, empresaId);
            const primeira = linha.primeira_ligacao_em === null;
            if (primeira) {
              await gravarAvisosDeLigada(tx, { empresaId, atorId });
            }
            return { ok: true, primeira };
          },
          { atorId },
        );
        if (resultado.ok === "corrida") {
          // Lido de novo, em outra transação: o painel pode ter tirado um item entre as duas leituras.
          const situacao = await api.lerSituacao(empresaId);
          return { ok: false, motivo: "minimo_incompleto", minimo: situacao.minimo };
        }
        return resultado;
      } catch (erro) {
        if (erro instanceof ErroSecretariaLigar) {
          throw erro;
        }
        throw new ErroSecretariaLigar("erro_interno", { cause: erro });
      }
    },

    async desligar(empresaId, atorId) {
      if (ehAtorDeSistema(atorId)) {
        throw new ErroSecretariaLigar("ator_invalido");
      }
      try {
        const r = await comEmpresa(
          empresaId,
          async (tx) => {
            await travarLigacaoDaEmpresa(tx, empresaId);
            return tx.query(
              "UPDATE public.secretaria_config SET ligada = false WHERE empresa_id = $1 AND ligada",
              [empresaId],
            );
          },
          { atorId },
        );
        return { ok: true, mudou: r.rowCount === 1 };
      } catch (erro) {
        throw new ErroSecretariaLigar("erro_interno", { cause: erro });
      }
    },

    async conversasDeClientesAbertas(empresaId) {
      const { rows } = await comEmpresa(empresaId, (tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n
             FROM public.conversas
            WHERE canal = 'whatsapp' AND janela_fim > clock_timestamp()`,
        ),
      );
      return rows[0]?.n ?? 0;
    },
  };
  return api;
}

const padrao = (): SecretariaLigar => criarSecretariaLigar({ comEmpresa: comEmpresaPadrao });

/** Situação da secretária (ligada, mínimo, atende), com o pool da aplicação. */
export const lerSituacao: SecretariaLigar["lerSituacao"] = (empresaId) =>
  padrao().lerSituacao(empresaId);

/** Liga a secretária, com o pool da aplicação. */
export const ligar: SecretariaLigar["ligar"] = (empresaId, atorId) =>
  padrao().ligar(empresaId, atorId);

/** Desliga a secretária, com o pool da aplicação. */
export const desligar: SecretariaLigar["desligar"] = (empresaId, atorId) =>
  padrao().desligar(empresaId, atorId);

/** Conversas de clientes abertas, com o pool da aplicação. */
export const conversasDeClientesAbertas: SecretariaLigar["conversasDeClientesAbertas"] = (
  empresaId,
) => padrao().conversasDeClientesAbertas(empresaId);
