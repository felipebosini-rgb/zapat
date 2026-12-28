import type { AmbienteMp, PagamentoRecebido } from "../dominio/pagamento.ts";

/**
 * Porta do Mercado Pago (fatia B1, PR B). O resto do programa fala só com esta interface: o
 * adaptador real (`mercado-pago.ts`) e o falso em memória (`falso.ts`) a implementam.
 */

/** Motivo fechado de uma falha. Nenhum texto que veio do MP entra aqui. */
export type CodigoErroMp =
  "sem_rede" | "prazo" | "recusado" | "sem_acesso" | "limite" | "resposta_invalida";

/**
 * `message` é o próprio código, e não há `cause`: corpo, chave e mensagem do MP nunca saem daqui,
 * nem em `JSON.stringify`, nem em `String`, nem em log.
 */
export class ErroMercadoPago extends Error {
  readonly codigo: CodigoErroMp;

  constructor(codigo: CodigoErroMp) {
    super(codigo);
    this.name = "ErroMercadoPago";
    this.codigo = codigo;
  }
}

/** O que o MP devolve ao trocar o código (ou renovar): a chave de uso e a de renovação. */
export interface CredencialMp {
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly acesso: string;
  readonly renovacao: string;
  readonly expiraEmSegundos: number;
}

/** O que a reserva pede ao MP para abrir o checkout (valores da cobrança, nunca dados do cliente). */
export interface PedidoDeCheckout {
  readonly referencia: string;
  readonly valorCentavos: number;
  readonly servicoNome: string;
  readonly criadoEm: Date;
  readonly reservaAte: Date;
  readonly chaveIdempotencia: string;
  readonly avisoUrl: string;
  readonly voltaUrl: string;
}

/** O que se lê da conta autorizada, só para o dono a reconhecer. Endereço, telefone e documento não. */
export interface ContaMp {
  readonly mpUsuario: string;
  readonly nome: string | null;
  readonly apelido: string | null;
  readonly email: string | null;
}

export interface ProvedorPagamento {
  urlDeAutorizacao(p: { estado: string; desafio: string; volta: string }): string;
  trocarCodigo(
    p: { codigo: string; verificador: string; volta: string },
    sinal?: AbortSignal,
  ): Promise<CredencialMp>;
  renovar(p: { renovacao: string }, sinal?: AbortSignal): Promise<CredencialMp>;
  consultarConta(acesso: string, sinal?: AbortSignal): Promise<ContaMp>;
  criarCheckout(
    acesso: string,
    p: PedidoDeCheckout,
    sinal?: AbortSignal,
  ): Promise<{ id: string; url: string }>;
  consultarPagamento(
    acesso: string,
    mpPagamento: string,
    sinal?: AbortSignal,
  ): Promise<PagamentoRecebido | null>;
  buscarPorReferencia(
    acesso: string,
    referencia: string,
    sinal?: AbortSignal,
  ): Promise<{ pagamentos: PagamentoRecebido[]; invalidos: number }>;
  devolver(
    acesso: string,
    p: { mpPagamento: string; chaveIdempotencia: string },
    sinal?: AbortSignal,
  ): Promise<{ id: string; situacao: "aprovada" | "em_andamento" }>;
}
