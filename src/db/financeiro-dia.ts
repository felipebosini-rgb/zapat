import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { Solicitante } from "../dominio/financeiro.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import { ATIVO_SEM_ESTORNO, ErroFinanceiro, exigirAcesso } from "./financeiro.ts";
import { agendamentosDeTeste as agendamentosDeTestePadrao } from "./secretaria-painel.ts";

/**
 * "Hoje" do financeiro para a tela (fatia 2.5b-1). O servidor vive em UTC; o dia que o dono vê é o
 * da empresa. Por isso quem diz "hoje" é o banco, com o fuso dela:
 * `clock_timestamp() AT TIME ZONE fuso_horario`. Nunca use `new Date()` do Node para isso.
 *
 * Fica fora de `criarFinanceiro` de propósito: o teste FP5 fixa a lista exata de funções desse
 * objeto (e a do `criarFinanceiroCadastros`), então nada novo entra nelas.
 *
 * R15, como no resto do financeiro: a primeira linha é `exigirAcesso(quem)`. Funcionário, admin sem
 * empresa em atuação e papel desconhecido recebem `ErroFinanceiro("sem_acesso")` ANTES de qualquer
 * consulta. Qualquer outro erro vira `ErroFinanceiro("erro_interno", { cause })`: o texto do banco
 * só fica em `cause`, para o log, e nunca vai para a tela.
 */

export interface HojeDoFinanceiro {
  /** "AAAA-MM-DD": o dia de hoje no calendário da empresa. */
  readonly hoje: string;
  /** O fuso da empresa (nome IANA, por exemplo "America/Sao_Paulo"). */
  readonly fuso: string;
}

export interface FinanceiroDia {
  hojeDoFinanceiro(quem: Solicitante): Promise<HojeDoFinanceiro>;
  /**
   * Quantos atendimentos de HOJE (no fuso da empresa) já começaram, estão confirmados e ainda não
   * têm "Recebido" ativo (fatia 2.5b-2, aviso do painel principal). Sem cofre: não lê o nome do
   * cliente. Os do simulador (selo "teste") não contam.
   */
  contarEsperandoRecebido(quem: Solicitante): Promise<number>;
}

export interface OpcoesFinanceiroDia {
  readonly comEmpresa: ComEmpresa;
  /** Dos ids dados, os que nasceram no simulador da secretária. Padrão: o do serviço da secretária. */
  readonly agendamentosDeTeste?: (
    empresaId: EmpresaId,
    ids: readonly string[],
  ) => Promise<Set<string>>;
}

export function criarFinanceiroDia(opcoes: OpcoesFinanceiroDia): FinanceiroDia {
  return {
    async hojeDoFinanceiro(quem) {
      const empresa = exigirAcesso(quem);
      try {
        return await opcoes.comEmpresa(
          empresa,
          async (tx) => {
            const { rows } = await tx.query<{ hoje: string; fuso: string }>(
              `SELECT to_char((clock_timestamp() AT TIME ZONE e.fuso_horario)::date, 'YYYY-MM-DD') AS hoje,
                      e.fuso_horario AS fuso
                 FROM public.empresas e WHERE e.id = $1`,
              [empresa],
            );
            const linha = rows[0];
            if (linha === undefined) {
              throw new ErroFinanceiro("erro_interno", { cause: new Error("empresa_sem_linha") });
            }
            return { hoje: linha.hoje, fuso: linha.fuso };
          },
          { atorId: quem.contaId },
        );
      } catch (erro) {
        if (erro instanceof ErroFinanceiro) {
          throw erro;
        }
        throw new ErroFinanceiro("erro_interno", { cause: erro });
      }
    },
    async contarEsperandoRecebido(quem) {
      const empresa = exigirAcesso(quem);
      try {
        const ids = await opcoes.comEmpresa(
          empresa,
          async (tx) => {
            const { rows } = await tx.query<{ id: string }>(
              `WITH j AS (SELECT (clock_timestamp() AT TIME ZONE e.fuso_horario)::date AS dia,
                                 e.fuso_horario AS fuso
                            FROM public.empresas e WHERE e.id = $1)
               SELECT a.id
                 FROM public.agendamentos a CROSS JOIN j
                WHERE a.empresa_id = $1 AND a.status = 'confirmado'
                  AND lower(a.periodo) >= (j.dia::timestamp AT TIME ZONE j.fuso)
                  AND lower(a.periodo) <= clock_timestamp()
                  AND NOT EXISTS (
                    SELECT 1 FROM public.lancamentos l
                     WHERE l.empresa_id = a.empresa_id AND l.origem = 'atendimento'
                       AND l.agendamento_id = a.id AND ${ATIVO_SEM_ESTORNO})`,
              [empresa],
            );
            return rows.map((r) => r.id);
          },
          { atorId: quem.contaId },
        );
        if (ids.length === 0) {
          return 0;
        }
        const teste = await (opcoes.agendamentosDeTeste ?? agendamentosDeTestePadrao)(empresa, ids);
        return ids.filter((id) => !teste.has(id)).length;
      } catch (erro) {
        if (erro instanceof ErroFinanceiro) {
          throw erro;
        }
        throw new ErroFinanceiro("erro_interno", { cause: erro });
      }
    },
  };
}

let padrao: FinanceiroDia | undefined;
const financeiroDiaPadrao = (): FinanceiroDia =>
  (padrao ??= criarFinanceiroDia({ comEmpresa: comEmpresaPadrao }));

/** Ligado ao pool da aplicação, como as funções padrão de `financeiro.ts`. */
export const hojeDoFinanceiro: FinanceiroDia["hojeDoFinanceiro"] = (quem) =>
  financeiroDiaPadrao().hojeDoFinanceiro(quem);

/** O número do aviso "N atendimentos de hoje esperam Recebido" no painel principal. */
export const contarEsperandoRecebido: FinanceiroDia["contarEsperandoRecebido"] = (quem) =>
  financeiroDiaPadrao().contarEsperandoRecebido(quem);
