import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { ehTelefoneDeTeste, PREFIXO_TELEFONE_TESTE } from "../dominio/secretaria.ts";
import { normalizarTelefone } from "../dominio/telefone.ts";
import { type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";

/**
 * Quem é o remetente (R16, fatia 2.1b): o número de origem de uma mensagem diz se quem escreve é o
 * dono (telefone pessoal autorizado, tabela `telefones_dono`) ou um cliente. A pergunta é feita
 * ao banco ANTES de qualquer chamada ao modelo e nunca pelo texto: "sou o dono" não muda nada.
 *
 * Falha fechada para o lado SEM poder: qualquer coisa que não seja um dono comprovado (telefone
 * inválido, de teste, desconhecido, de outra empresa, desligado, conta que deixou de ser dona,
 * erro de leitura) devolve `cliente`. Nunca devolve o telefone, nunca grava e nunca registra texto:
 * só o tipo do erro vai para `aoFalhar`, quando há.
 *
 * Importa só `com-empresa`, `chaves` e `dominio/*` (teste de fronteira DA22).
 */

export type PerfilDoRemetente =
  { readonly perfil: "dono"; readonly contaId: ContaId } | { readonly perfil: "cliente" };

export interface ModoDonoTelefones {
  /**
   * `dono` só se o telefone é um telefone ativo autorizado DESTA empresa e a conta dele ainda é uma
   * conta ativa de papel `dono` da empresa (reconferida a cada mensagem). A empresa é a do número de
   * destino (ou da sessão), nunca do texto.
   */
  perfilDoRemetente(empresaId: EmpresaId, telefoneBruto: string): Promise<PerfilDoRemetente>;
}

export interface OpcoesModoDonoTelefones {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  /** Chamado com o TIPO do erro (nome da classe), nunca com mensagem, texto ou telefone. */
  readonly aoFalhar?: (tipoDoErro: string) => void;
}

const CLIENTE: PerfilDoRemetente = { perfil: "cliente" };

function tipoDoErro(erro: unknown): string {
  if (erro instanceof Error && typeof erro.name === "string" && /^\w{1,60}$/.test(erro.name)) {
    return erro.name;
  }
  return "desconhecido";
}

export function criarModoDonoTelefones({
  comEmpresa,
  cofre,
  aoFalhar,
}: OpcoesModoDonoTelefones): ModoDonoTelefones {
  return {
    async perfilDoRemetente(empresaId, telefoneBruto) {
      try {
        const e164 = typeof telefoneBruto === "string" ? normalizarTelefone(telefoneBruto) : null;
        if (e164 === null || ehTelefoneDeTeste(e164) || e164.startsWith(PREFIXO_TELEFONE_TESTE)) {
          return CLIENTE;
        }
        // Cofre ANTES de comEmpresa, nunca dentro.
        const indice = (await cofre.daEmpresa(empresaId)).indiceTelefone(e164);
        // Só leitura, sem ator: a RLS da empresa limita a procura à empresa de destino.
        const conta = await comEmpresa(empresaId, async (tx) => {
          const { rows } = await tx.query<{ conta_id: string; pode: boolean }>(
            `SELECT t.conta_id, app.conta_pode_ser_dona(t.conta_id, t.empresa_id) AS pode
               FROM public.telefones_dono t
              WHERE t.empresa_id = $1 AND t.telefone_indice = $2 AND t.ativo`,
            [empresaId, indice],
          );
          const l = rows[0];
          return l?.pode ? l.conta_id : null;
        });
        return conta === null ? CLIENTE : { perfil: "dono", contaId: parseContaId(conta) };
      } catch (erro) {
        aoFalhar?.(tipoDoErro(erro));
        return CLIENTE;
      }
    },
  };
}

const padrao = (): ModoDonoTelefones =>
  criarModoDonoTelefones({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const perfilDoRemetente: ModoDonoTelefones["perfilDoRemetente"] = (
  empresaId,
  telefoneBruto,
) => padrao().perfilDoRemetente(empresaId, telefoneBruto);
