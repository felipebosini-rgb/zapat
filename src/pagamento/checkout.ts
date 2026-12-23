import type { Checkout, DadosDoCheckout, Pagamentos } from "../db/pagamentos.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";

/**
 * Abrir o pagamento de uma reserva: pede o endereço ao Mercado Pago FORA de qualquer transação
 * (rede nunca dentro de `comEmpresa`) e grava o resultado com `gravarCheckout`. A chamada ao MP é
 * injetada aqui; a implementação real (com a chave da conta e a lista de hosts) é da PR B.
 *
 * Contrato: só quem recebeu `repetido: false` na marcação chama `abrirPagamento`. O repetido (duplo
 * clique) apenas lê a gestão: se o endereço ainda não existe, a página mostra a espera.
 *
 * Idempotência: a chave enviada ao MP é o id da cobrança, nas duas tentativas. Prazo: `prazoMs` é o
 * total de todas as tentativas e vale mesmo se `criarCheckout` ignorar o sinal de cancelamento.
 * Falha em tudo, dados ausentes ou gravação recusada: a reserva é desfeita (`desistirDoCheckout`) e
 * o resultado é `{ ok: false }`. Erro de `criarCheckout` nunca sai daqui (a mensagem pode ter dado).
 */

export type CriarCheckout = (
  dados: DadosDoCheckout & { readonly chaveIdempotencia: string },
  sinal: AbortSignal,
) => Promise<Checkout>;

export type ResultadoAbrirPagamento =
  { readonly ok: true; readonly url: string } | { readonly ok: false };

export type AbrirPagamento = (
  empresaId: EmpresaId,
  cobrancaId: string,
) => Promise<ResultadoAbrirPagamento>;

export interface OpcoesAbrirPagamento {
  readonly pagamentos: Pick<
    Pagamentos,
    "dadosDoCheckout" | "gravarCheckout" | "desistirDoCheckout"
  >;
  readonly criarCheckout: CriarCheckout;
  /** Tentativas de `criarCheckout` (a chave de idempotência é a mesma em todas). */
  readonly tentativas?: number;
  /** Prazo total, em milissegundos, de todas as tentativas. */
  readonly prazoMs?: number;
}

/** Uma tentativa; erro vira `null` (a mensagem do erro nunca é lida). */
async function tentar(
  criar: CriarCheckout,
  dados: DadosDoCheckout,
  cobrancaId: string,
  sinal: AbortSignal,
): Promise<Checkout | null> {
  try {
    return await criar({ ...dados, chaveIdempotencia: cobrancaId }, sinal);
  } catch {
    return null;
  }
}

export function criarAbrirPagamento({
  pagamentos,
  criarCheckout,
  tentativas = 2,
  prazoMs = 10_000,
}: OpcoesAbrirPagamento): AbrirPagamento {
  return async (empresaId, cobrancaId) => {
    const desistir = async (): Promise<void> => {
      try {
        await pagamentos.desistirDoCheckout(empresaId, cobrancaId);
      } catch {
        // A liberação encerra a cobrança depois: a reserva nunca fica presa para sempre.
      }
    };
    try {
      const dados = await pagamentos.dadosDoCheckout(empresaId, cobrancaId);
      if (dados === null) {
        await desistir();
        return { ok: false };
      }
      const controle = new AbortController();
      let relogio: ReturnType<typeof setTimeout> | undefined;
      const prazo = new Promise<"prazo">((resolver) => {
        relogio = setTimeout(() => {
          controle.abort();
          resolver("prazo");
        }, prazoMs);
      });
      try {
        for (let i = 0; i < tentativas; i += 1) {
          const r = await Promise.race([
            tentar(criarCheckout, dados, cobrancaId, controle.signal),
            prazo,
          ]);
          if (r === "prazo") {
            break;
          }
          if (r !== null) {
            if (await pagamentos.gravarCheckout(empresaId, cobrancaId, r)) {
              return { ok: true, url: r.url };
            }
            break;
          }
        }
      } finally {
        clearTimeout(relogio);
      }
      await desistir();
      return { ok: false };
    } catch {
      await desistir();
      return { ok: false };
    }
  };
}
