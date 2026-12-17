/**
 * Ferramentas dos testes do adaptador da Anthropic (fatia 1.5a, PR B): um `fetch` falso que devolve
 * respostas fixas e grava o que foi enviado. Nenhum teste fala com a rede.
 */

export interface PedidoGravado {
  readonly url: string;
  readonly metodo: string;
  readonly cabecalhos: Record<string, string>;
  readonly corpo: Record<string, unknown>;
}

export interface FetchFalso {
  readonly fetch: typeof globalThis.fetch;
  readonly pedidos: PedidoGravado[];
}

export type RespostaFalsa =
  { readonly status: number; readonly corpo: unknown } | { readonly espera: true };

/** Um fetch que atende cada chamada com a próxima resposta da fila (a última se repete). */
export function criarFetchFalso(respostas: readonly RespostaFalsa[]): FetchFalso {
  const pedidos: PedidoGravado[] = [];
  let i = 0;
  const fetch: typeof globalThis.fetch = async (entrada, init) => {
    const cab: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      cab[k.toLowerCase()] = v;
    });
    const texto = typeof init?.body === "string" ? init.body : "{}";
    pedidos.push({
      url: String(entrada),
      metodo: init?.method ?? "GET",
      cabecalhos: cab,
      corpo: JSON.parse(texto) as Record<string, unknown>,
    });
    const r = respostas[Math.min(i, respostas.length - 1)];
    i += 1;
    if (r === undefined) {
      throw new Error("sem resposta falsa");
    }
    if ("espera" in r) {
      // Fica pendurado até o SDK desistir (tempo limite): o abort vira rejeição.
      return new Promise<Response>((_, rejeitar) => {
        init?.signal?.addEventListener("abort", () =>
          rejeitar(new DOMException("abort", "AbortError")),
        );
      });
    }
    return new Response(JSON.stringify(r.corpo), {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch, pedidos };
}

export interface OpcoesMensagemApi {
  readonly modelo?: string;
  readonly stopReason?: string;
  readonly content?: readonly Record<string, unknown>[];
  readonly usage?: Record<string, unknown>;
}

/** O corpo de uma resposta de mensagem da API, com padrões simples. */
export function mensagemDaApi(o: OpcoesMensagemApi = {}): Record<string, unknown> {
  return {
    id: "msg_teste",
    type: "message",
    role: "assistant",
    model: o.modelo ?? "claude-haiku-5-5",
    content: o.content ?? [{ type: "text", text: "Oi!" }],
    stop_reason: o.stopReason ?? "end_turn",
    stop_sequence: null,
    usage: o.usage ?? { input_tokens: 10, output_tokens: 5 },
  };
}

export function erroDaApi(tipo: string, mensagem = "falha"): Record<string, unknown> {
  return { type: "error", error: { type: tipo, message: mensagem } };
}
