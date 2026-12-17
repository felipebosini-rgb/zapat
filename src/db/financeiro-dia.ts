import type { Solicitante } from "../dominio/financeiro.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import { ErroFinanceiro, exigirAcesso } from "./financeiro.ts";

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
}

export interface OpcoesFinanceiroDia {
  readonly comEmpresa: ComEmpresa;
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
  };
}

let padrao: FinanceiroDia | undefined;
const financeiroDiaPadrao = (): FinanceiroDia =>
  (padrao ??= criarFinanceiroDia({ comEmpresa: comEmpresaPadrao }));

/** Ligado ao pool da aplicação, como as funções padrão de `financeiro.ts`. */
export const hojeDoFinanceiro: FinanceiroDia["hojeDoFinanceiro"] = (quem) =>
  financeiroDiaPadrao().hojeDoFinanceiro(quem);
