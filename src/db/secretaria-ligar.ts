import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { type Minimo, minimoCompleto } from "../dominio/ligar-secretaria.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import {
  efeitosDeLigar,
  ehMinimoRecusado,
  lerMinimo,
  minimoDaLinha,
  travarMudancasDaEmpresa,
} from "./ligacao-comum.ts";

/**
 * Ligar e desligar a secretária (fatia 2.1c-2, PR A). A chave da secretária (`ligada`) e a primeira
 * ligação ficam em `public.secretaria_config`; o mínimo vem de `app.minimo_da_secretaria()`. Quem
 * liga e desliga é uma pessoa (dono ou administrador atuando): os atores de sistema são recusados
 * aqui e pelo trigger do banco. Sem log, sem `SELECT *`, sem `.message`.
 */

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

function ehAtorDeSistema(atorId: ContaId): boolean {
  return atorId === ATOR_SECRETARIA || atorId === ATOR_LINK_PUBLICO;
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
            await travarMudancasDaEmpresa(tx, empresaId);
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
            // Passou de desligada para ligada: fila do WhatsApp e, na primeira vez, o aviso por dono.
            const primeira = linha.primeira_ligacao_em === null;
            await efeitosDeLigar(tx, { empresaId, atorId, primeira });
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
            await travarMudancasDaEmpresa(tx, empresaId);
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
