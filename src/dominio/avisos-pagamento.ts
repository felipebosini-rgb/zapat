import { z } from "zod";

/**
 * Avisos de e-mail sobre a conta do Mercado Pago (B2a, PR C, etapa 1): o conteúdo gravado na fila
 * (sem nome da conta, sem chave) e a situação da conta na hora do envio. Puro: sem banco e sem rede.
 */

/** O que a fila guarda. Nunca o nome da conta (rótulo), e-mail, chave, `code` ou `state`. */
export type ConteudoContaMp =
  | {
      readonly evento: "ligada";
      readonly conexaoId: string;
      readonly contaNumero: string;
      readonly autorNome: string;
    }
  | {
      readonly evento: "trocada";
      readonly conexaoId: string;
      readonly contaNumero: string;
      readonly autorNome: string;
      readonly contaAnterior: string;
    }
  | {
      readonly evento: "desligada";
      readonly conexaoId: string;
      readonly contaNumero: string;
      readonly autorNome: string;
    }
  | { readonly evento: "problema"; readonly conexaoId: string; readonly contaNumero: string };

const UUID_MINUSCULO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMERO_DA_CONTA = /^[0-9]{1,20}$/;

const campos = {
  conexaoId: z.string().regex(UUID_MINUSCULO),
  contaNumero: z.string().regex(NUMERO_DA_CONTA),
};
const campoAutor = { autorNome: z.string().min(1).max(200) };

const conteudoSchema = z.discriminatedUnion("evento", [
  z.strictObject({ evento: z.literal("ligada"), ...campos, ...campoAutor }),
  z.strictObject({
    evento: z.literal("trocada"),
    ...campos,
    ...campoAutor,
    contaAnterior: z.string().regex(NUMERO_DA_CONTA),
  }),
  z.strictObject({ evento: z.literal("desligada"), ...campos, ...campoAutor }),
  z.strictObject({ evento: z.literal("problema"), ...campos }),
]);

/** Lê o conteúdo gravado no aviso. Ilegível (ou com campo a mais): `null`. */
export function lerConteudoContaMp(bruto: unknown): ConteudoContaMp | null {
  const lido = conteudoSchema.safeParse(bruto);
  return lido.success ? lido.data : null;
}

/** A conta como está na hora do envio. `rotulo` já decifrado. */
export interface ContaDoAviso {
  readonly estado: "ligada" | "sem_acesso" | "encerrando" | "desligada";
  readonly problema: string | null;
  readonly expiraEm: Date | null;
  readonly rotulo: string | null;
}

/** Se a conta do aviso recebe os pagamentos novos na hora do envio. */
export type RecebeAgora = "sim" | "nao" | "desconhecido";

/**
 * Conta ligada que não recebe é a que perdeu o acesso. Conta ligada com outro problema (recusa de
 * renovação) ainda cobra até vencer. `indisponivel` (a leitura falhou): não se sabe.
 */
export function contaRecebeAgora(conta: ContaDoAviso | "indisponivel"): RecebeAgora {
  if (conta === "indisponivel") {
    return "desconhecido";
  }
  if (conta.estado !== "ligada") {
    return "nao";
  }
  return conta.problema === "sem_acesso" ? "nao" : "sim";
}

export type SituacaoDoProblema =
  | { readonly tipo: "vai_parar"; readonly ate: Date | null }
  | { readonly tipo: "parou" }
  | { readonly tipo: "geral" }
  | { readonly tipo: "sem_efeito" };

/**
 * O que o aviso de problema diz à pessoa. `indisponivel`: a conta não pôde ser lida (geral). Conta
 * trocada ou desligada não tem problema para contar (o aviso dela é outro); conta ligada sem problema
 * também não. `ate` é a data em que a conta para, se ainda não passou; no instante exato, já não vale.
 */
export function situacaoDoProblema(
  conta: ContaDoAviso | "indisponivel",
  agora: Date,
): SituacaoDoProblema {
  if (conta === "indisponivel") {
    return { tipo: "geral" };
  }
  if (conta.estado === "encerrando" || conta.estado === "desligada") {
    return { tipo: "sem_efeito" };
  }
  if (conta.estado === "sem_acesso") {
    return { tipo: "parou" };
  }
  if (conta.problema === null) {
    return { tipo: "sem_efeito" };
  }
  if (conta.problema === "sem_acesso") {
    return { tipo: "parou" };
  }
  if (conta.expiraEm !== null && conta.expiraEm.getTime() > agora.getTime()) {
    return { tipo: "vai_parar", ate: conta.expiraEm };
  }
  return { tipo: "vai_parar", ate: null };
}
