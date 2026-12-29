/**
 * Situação de uma devolução que ainda não saiu (B2a, PR F, etapa A1). Puro: sem banco, sem rede. A
 * lista de devoluções abertas (`src/db/devolucoes-abertas.ts`) junta os fatos e pergunta aqui o que a
 * tela diz e se a pessoa pode pedir nova tentativa.
 */
import type { SituacaoMp } from "./pagamento.ts";

export interface FatosDaDevolucaoAberta {
  readonly estado: "pendente" | "falhou";
  readonly erro: string | null;
  readonly situacaoDoPagamento: SituacaoMp;
  /** Próxima tentativa; nula se a hora já passou (relógio do banco). */
  readonly proximaEm: Date | null;
  /** Número da conta no MP; nula quando a conexão não existe. */
  readonly conta: {
    readonly mpUsuario: string;
    readonly estado: string;
    readonly problema: string | null;
  } | null;
}

export type SituacaoDaDevolucaoAberta =
  | { readonly tipo: "contestada" }
  | { readonly tipo: "conta_parada"; readonly mpUsuario: string }
  | { readonly tipo: "conta_desligada"; readonly mpUsuario: string | null }
  | { readonly tipo: "falhou"; readonly codigo: string | null }
  | { readonly tipo: "em_andamento"; readonly proximaEm: Date | null };

/** Conta que não devolve: sem linha, desligada, sem acesso, ou com o problema "sem acesso". */
export function contaNaoDevolve(
  conta: { estado: string; problema: string | null } | null,
): boolean {
  return (
    conta === null ||
    conta.estado === "desligada" ||
    conta.estado === "sem_acesso" ||
    conta.problema === "sem_acesso"
  );
}

/**
 * A primeira regra que casa vence. A contestação vem antes da conta parada de propósito: com a conta
 * parada e o pagamento contestado, "devolva direto no Mercado Pago" devolveria em dobro. A contestação
 * é a situação do pagamento (`charged_back`, `in_mediation`): o laço a grava nele antes de a tentativa
 * falhar, e ela continua aqui quando a tentativa seguinte falha por outro motivo.
 *
 * A condição de conta parada é a de `contaNaoDevolve`, a mesma que o laço usa para não reservar a
 * devolução: quando a lista diz que a conta está parada, o laço também não devolve.
 */
export function situacaoDaDevolucaoAberta(f: FatosDaDevolucaoAberta): SituacaoDaDevolucaoAberta {
  if (f.situacaoDoPagamento === "charged_back" || f.situacaoDoPagamento === "in_mediation") {
    return { tipo: "contestada" };
  }
  if (contaNaoDevolve(f.conta)) {
    if (
      f.conta !== null &&
      (f.conta.estado === "sem_acesso" || f.conta.problema === "sem_acesso")
    ) {
      return { tipo: "conta_parada", mpUsuario: f.conta.mpUsuario };
    }
    return { tipo: "conta_desligada", mpUsuario: f.conta?.mpUsuario ?? null };
  }
  if (f.estado === "falhou") {
    return { tipo: "falhou", codigo: f.erro };
  }
  return { tipo: "em_andamento", proximaEm: f.proximaEm };
}

/** Só a devolução que falhou aceita nova tentativa pela pessoa. */
export function podeTentarDeNovo(s: SituacaoDaDevolucaoAberta): boolean {
  return s.tipo === "falhou";
}
