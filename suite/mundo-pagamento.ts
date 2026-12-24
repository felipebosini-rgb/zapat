/**
 * O pagamento dos roteiros do conjunto `pagamento` (B1, PR C2, etapa 3): o Corte passa a cobrar online,
 * uma conta do Mercado Pago FALSA de ambiente `teste` fica ligada com chave, e a conversa recebe o
 * pagamento com `cobranca: { ambiente: "teste" }`. Conta `teste` com simulador: o link sai de verdade,
 * e nada chega à rede (o falso responde). Os roteiros sem `pagamento` não passam por aqui.
 */

import { obterCofre } from "../src/db/chaves.ts";
import { criarSecretariaAgenda, type SecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { CobrancaDaConversa } from "../src/secretaria/cobranca.ts";
import type { Ambiente } from "../test/ajudantes/agenda.ts";
import { cobrarOnline } from "../test/ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  pagamentoOnlineDeTeste,
} from "../test/ajudantes/pagamento-online.ts";
import type { Mundo } from "./tipos.ts";

/** O que a conversa do roteiro de pagamento usa: a agenda com cobrança e a cobrança do canal. */
export interface PagamentoDoRoteiro {
  /** A agenda da secretária com a conta `teste` ligada (`criarSecretaria` recebe esta). */
  readonly agenda: SecretariaAgenda;
  /** A cobrança que `criarSecretaria` recebe: as três ações do pagamento, com contagem. */
  readonly cobranca: CobrancaDaConversa;
  /** Quantas vezes a conversa pediu a conferência de uma cobrança (conta chamadas, não sucessos). */
  adiantamentos(): number;
  /** O endereço da página de pagamento de uma referência (o mesmo que a conversa entrega). */
  enderecoDaPagina(referencia: string): string;
}

/** Marca o Corte como cobrado online e liga a conta de teste. Semeia a conta como dono, no mundo. */
export async function prepararPagamento(a: Ambiente, mundo: Mundo): Promise<PagamentoDoRoteiro> {
  await cobrarOnline(a, mundo.empresa, mundo.corte.id);
  const mp = criarMercadoPagoFalso({ ambiente: "teste" });
  await ligarComChave(a, mp, mundo.empresa);
  // `undefined` no relógio e na URL: o padrão do ajudante (relógio real, painel de teste).
  const online = pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, undefined, "teste");
  let adiantamentos = 0;
  const cobranca: CobrancaDaConversa = {
    ambiente: "teste",
    abrirPagamento: online.abrirPagamento,
    adiantarConferencia: (empresaId, cobrancaId) => {
      adiantamentos += 1;
      return online.adiantarConferencia(empresaId, cobrancaId);
    },
    enderecoDaPagina: online.enderecoDaPagina,
  };
  const agenda = criarSecretariaAgenda({
    comEmpresa: a.comEmpresa,
    cofre: obterCofre(),
    cobranca: { ambiente: "teste" },
  });
  return {
    agenda,
    cobranca,
    adiantamentos: () => adiantamentos,
    enderecoDaPagina: online.enderecoDaPagina,
  };
}
