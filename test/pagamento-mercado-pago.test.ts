import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { enderecoDeCheckoutValido } from "../src/dominio/checkout-mp.ts";
import type { PagamentoRecebido } from "../src/dominio/pagamento.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import { criarMercadoPago } from "../src/pagamento/mercado-pago.ts";
import {
  type CodigoErroMp,
  ErroMercadoPago,
  type PedidoDeCheckout,
} from "../src/pagamento/provedor.ts";

function desafioDe(verificador: string): string {
  return createHash("sha256").update(verificador).digest("base64url");
}

const CLIENTE = "cliente-de-teste";
const SEGREDO_CLIENTE = "segredo-cliente-de-teste-XYZ";
/** Texto que só o corpo de uma resposta do MP tem: se sair em erro ou em JSON, o teste acusa. */
const MARCA_DO_CORPO = "CORPO-DE-MP-NAO-PODE-SAIR";
const CREDENCIAL_TESTE = {
  access_token: "APP_USR-acesso-de-teste",
  refresh_token: "TG-renovacao-de-teste",
  user_id: 1234567890,
  expires_in: 15552000,
  live_mode: false,
};

type Entrada = string | URL | Request;

interface Gravacao {
  readonly url: string;
  readonly init: RequestInit;
}

/** `fetch` falso que anota cada pedido e responde do jeito pedido. */
function gravador(responder: (url: string) => Response | Promise<Response>): {
  readonly buscar: typeof fetch;
  readonly chamadas: Gravacao[];
} {
  const chamadas: Gravacao[] = [];
  const buscar = (async (entrada: Entrada, init?: RequestInit): Promise<Response> => {
    const url = String(entrada);
    chamadas.push({ url, init: init ?? {} });
    return responder(url);
  }) as unknown as typeof fetch;
  return { buscar, chamadas };
}

function resposta(status: number, corpo?: unknown): Response {
  if (corpo === undefined) {
    return new Response(null, { status });
  }
  const texto = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  return new Response(texto, { status, headers: { "content-type": "application/json" } });
}

function cabecalhosDe(init: RequestInit): Record<string, string> {
  return { ...(init.headers as Record<string, string>) };
}

function corpoDe(init: RequestInit): unknown {
  return JSON.parse(String(init.body));
}

function mp(buscar: typeof fetch, extras: { prazoMs?: number } = {}) {
  return criarMercadoPago({
    clientId: CLIENTE,
    clientSecret: SEGREDO_CLIENTE,
    ambiente: "teste",
    buscar,
    ...extras,
  });
}

/** O erro do MP, ou falha o teste se a chamada deu certo. */
async function erroDe(promessa: Promise<unknown>): Promise<ErroMercadoPago> {
  try {
    await promessa;
  } catch (erro) {
    if (erro instanceof ErroMercadoPago) {
      return erro;
    }
    throw erro;
  }
  throw new Error("esperava um erro do Mercado Pago e a chamada deu certo");
}

/** O erro não pode carregar corpo, chave nem segredo, em nenhuma forma de ler. */
function semVazamento(erro: ErroMercadoPago): void {
  for (const trecho of [MARCA_DO_CORPO, SEGREDO_CLIENTE, CREDENCIAL_TESTE.access_token]) {
    expect(erro.message).not.toContain(trecho);
    expect(String(erro)).not.toContain(trecho);
    expect(JSON.stringify(erro)).not.toContain(trecho);
  }
}

const PEDIDO: PedidoDeCheckout = {
  referencia: "ref-1",
  valorCentavos: 7999,
  servicoNome: "Corte",
  criadoEm: new Date("2027-01-10T12:00:00Z"),
  reservaAte: new Date("2027-01-10T12:15:00Z"),
  chaveIdempotencia: "cobr-1",
  avisoUrl: "https://painel.exemplo.com.br/avisos/mercado-pago/ref-1",
  voltaUrl: "https://painel.exemplo.com.br/pagamento/ref-1",
};

const PAGAMENTO_CRU = {
  id: 123456,
  external_reference: "ref-1",
  collector_id: 987654,
  live_mode: false,
  currency_id: "BRL",
  status: "approved",
  transaction_amount: 79.99,
  transaction_amount_refunded: 0,
  fee_details: [
    { amount: 3.99, fee_payer: "collector" },
    { amount: 1.0, fee_payer: "payer" },
  ],
  transaction_details: { net_received_amount: 76 },
  date_approved: "2027-01-10T12:02:00.000+00:00",
};

/** Pagamento como vem do MP, com um campo trocado ou removido pelo teste. */
function pagamentoComo(mudanca: Record<string, unknown>): Record<string, unknown> {
  return { ...PAGAMENTO_CRU, ...mudanca };
}

describe("MP1: URL de autorização com PKCE", () => {
  it("parâmetros exatos da tabela, na ordem", () => {
    const url = new URL(
      mp(gravador(() => resposta(200)).buscar).urlDeAutorizacao({
        estado: "estado-1",
        desafio: "desafio-1",
        volta: "https://painel.exemplo.com.br/pagamento/volta",
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.mercadopago.com/authorization");
    expect(Array.from(url.searchParams.entries())).toEqual([
      ["client_id", CLIENTE],
      ["response_type", "code"],
      ["platform_id", "mp"],
      ["state", "estado-1"],
      ["redirect_uri", "https://painel.exemplo.com.br/pagamento/volta"],
      ["code_challenge", "desafio-1"],
      ["code_challenge_method", "S256"],
    ]);
  });
});

describe("MP2: cada função manda o pedido exato", () => {
  it("trocarCodigo no ambiente de teste: POST /oauth/token com test_token", async () => {
    const g = gravador(() => resposta(200, CREDENCIAL_TESTE));
    const credencial = await mp(g.buscar).trocarCodigo({
      codigo: "cod-1",
      verificador: "verif-1",
      volta: "https://painel.exemplo.com.br/pagamento/volta",
    });
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/oauth/token");
    expect(c?.init.method).toBe("POST");
    expect(c?.init.redirect).toBe("error");
    expect(cabecalhosDe(c?.init ?? {})).toEqual({ "Content-Type": "application/json" });
    expect(corpoDe(c?.init ?? {})).toEqual({
      client_id: CLIENTE,
      client_secret: SEGREDO_CLIENTE,
      grant_type: "authorization_code",
      code: "cod-1",
      redirect_uri: "https://painel.exemplo.com.br/pagamento/volta",
      code_verifier: "verif-1",
      test_token: "true",
    });
    expect(credencial).toEqual({
      mpUsuario: "1234567890",
      ambiente: "teste",
      acesso: CREDENCIAL_TESTE.access_token,
      renovacao: CREDENCIAL_TESTE.refresh_token,
      expiraEmSegundos: 15552000,
    });
  });

  it("trocarCodigo em produção: sem test_token", async () => {
    const g = gravador(() => resposta(200, { ...CREDENCIAL_TESTE, live_mode: true }));
    const provedor = criarMercadoPago({
      clientId: CLIENTE,
      clientSecret: SEGREDO_CLIENTE,
      ambiente: "producao",
      buscar: g.buscar,
    });
    const credencial = await provedor.trocarCodigo({
      codigo: "cod-1",
      verificador: "verif-1",
      volta: "https://painel.exemplo.com.br/pagamento/volta",
    });
    expect(corpoDe(g.chamadas[0]?.init ?? {})).not.toHaveProperty("test_token");
    expect(credencial.ambiente).toBe("producao");
  });

  it("renovar: POST /oauth/token com refresh_token", async () => {
    const g = gravador(() => resposta(200, CREDENCIAL_TESTE));
    await mp(g.buscar).renovar({ renovacao: "TG-antiga" });
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/oauth/token");
    expect(corpoDe(c?.init ?? {})).toEqual({
      client_id: CLIENTE,
      client_secret: SEGREDO_CLIENTE,
      grant_type: "refresh_token",
      refresh_token: "TG-antiga",
    });
  });

  it("criarCheckout: cabeçalhos e corpo exatos", async () => {
    const g = gravador(() =>
      resposta(201, {
        id: "pref-1",
        init_point: "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1",
      }),
    );
    const checkout = await mp(g.buscar).criarCheckout("APP_USR-acesso", PEDIDO);
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/checkout/preferences");
    expect(c?.init.method).toBe("POST");
    expect(cabecalhosDe(c?.init ?? {})).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer APP_USR-acesso",
      "X-Idempotency-Key": "cobr-1",
    });
    expect(checkout).toEqual({
      id: "pref-1",
      url: "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1",
    });
  });

  it("consultarPagamento: GET com só o Authorization", async () => {
    const g = gravador(() => resposta(200, pagamentoComo({})));
    await mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456");
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/v1/payments/123456");
    expect(c?.init.method).toBe("GET");
    expect(c?.init.body).toBeUndefined();
    expect(cabecalhosDe(c?.init ?? {})).toEqual({ Authorization: "Bearer APP_USR-acesso" });
  });

  it("buscarPorReferencia: a URL da busca com a ordem e o limite", async () => {
    const g = gravador(() =>
      resposta(200, { results: [], paging: { total: 0, limit: 50, offset: 0 } }),
    );
    await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(g.chamadas.map((c) => c.url)).toEqual([
      "https://api.mercadopago.com/v1/payments/search?external_reference=ref-1&sort=date_created&criteria=desc&limit=50&offset=0",
    ]);
  });

  it("devolver: POST com X-Idempotency-Key e corpo {}", async () => {
    const g = gravador(() => resposta(201, { id: 999, status: "approved" }));
    const devolvido = await mp(g.buscar).devolver("APP_USR-acesso", {
      mpPagamento: "123456",
      chaveIdempotencia: "dev-1",
    });
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/v1/payments/123456/refunds");
    expect(c?.init.method).toBe("POST");
    expect(cabecalhosDe(c?.init ?? {})).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer APP_USR-acesso",
      "X-Idempotency-Key": "dev-1",
    });
    expect(c?.init.body).toBe("{}");
    expect(devolvido).toEqual({ id: "999", situacao: "aprovada" });
  });
});

describe("MP3: corpo do checkout", () => {
  it("7999 centavos, criado às 12:00 e reserva até 12:15 (UTC): datas no formato do MP", async () => {
    const g = gravador(() =>
      resposta(201, {
        id: "pref-1",
        init_point: "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1",
      }),
    );
    await mp(g.buscar).criarCheckout("APP_USR-acesso", PEDIDO);
    expect(corpoDe(g.chamadas[0]?.init ?? {})).toEqual({
      items: [
        {
          id: "ref-1",
          title: "Corte",
          quantity: 1,
          currency_id: "BRL",
          unit_price: 79.99,
        },
      ],
      external_reference: "ref-1",
      notification_url: "https://painel.exemplo.com.br/avisos/mercado-pago/ref-1",
      back_urls: {
        success: "https://painel.exemplo.com.br/pagamento/ref-1",
        pending: "https://painel.exemplo.com.br/pagamento/ref-1",
        failure: "https://painel.exemplo.com.br/pagamento/ref-1",
      },
      expires: true,
      expiration_date_from: "2027-01-10T12:00:00.000+00:00",
      expiration_date_to: "2027-01-10T12:15:00.000+00:00",
      date_of_expiration: "2027-01-10T12:45:00.000+00:00",
      binary_mode: true,
      payment_methods: { excluded_payment_types: [{ id: "ticket" }, { id: "atm" }] },
    });
  });

  it("resposta sem init_point de checkout válido: resposta_invalida", async () => {
    const g = gravador(() =>
      resposta(201, { id: "pref-1", init_point: "https://pagamento.exemplo.com/x" }),
    );
    const erro = await erroDe(mp(g.buscar).criarCheckout("APP_USR-acesso", PEDIDO));
    expect(erro.codigo).toBe("resposta_invalida");
  });
});

describe("MP4: cada status vira o código certo, sem corpo nem segredo no erro", () => {
  const TABELA_GERAL: Array<[number, CodigoErroMp]> = [
    [401, "sem_acesso"],
    [429, "limite"],
    [500, "sem_rede"],
    [503, "sem_rede"],
    [400, "recusado"],
    [403, "recusado"],
    [422, "recusado"],
  ];

  it.each(TABELA_GERAL)("consultarPagamento com status %i: %s", async (status, codigo) => {
    const g = gravador(() => resposta(status, { message: MARCA_DO_CORPO }));
    const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"));
    expect(erro.codigo).toBe(codigo);
    semVazamento(erro);
  });

  const TABELA_OAUTH: Array<[number, unknown, CodigoErroMp]> = [
    [400, { error: "invalid_grant", message: MARCA_DO_CORPO }, "recusado"],
    [400, { error: "invalid_client", message: MARCA_DO_CORPO }, "sem_rede"],
    [401, { error: "invalid_client", message: MARCA_DO_CORPO }, "sem_rede"],
    [401, { error: "invalid_grant" }, "recusado"],
    [403, { error: "forbidden" }, "sem_rede"],
    [429, { error: "invalid_grant" }, "limite"],
    [500, { error: "invalid_grant" }, "sem_rede"],
  ];

  it.each(TABELA_OAUTH)(
    "/oauth/token com status %i e corpo %j: %s",
    async (status, corpo, codigo) => {
      const g = gravador(() => resposta(status, corpo));
      const erro = await erroDe(
        mp(g.buscar).trocarCodigo({
          codigo: "c",
          verificador: "v",
          volta: "https://x.exemplo.com",
        }),
      );
      expect(erro.codigo).toBe(codigo);
      semVazamento(erro);
    },
  );

  it("404 em consultarPagamento não é erro: null", async () => {
    const g = gravador(() => resposta(404, { message: MARCA_DO_CORPO }));
    expect(await mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456")).toBeNull();
  });

  it("falha de conexão: sem_rede", async () => {
    const buscar = (async () => {
      throw new TypeError("falha de rede");
    }) as unknown as typeof fetch;
    const erro = await erroDe(mp(buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("sem_rede");
    semVazamento(erro);
  });

  it("2xx com corpo que não é JSON: resposta_invalida", async () => {
    const g = gravador(() => resposta(200, "isto não é json"));
    const erro = await erroDe(mp(g.buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("resposta_invalida");
    semVazamento(erro);
  });

  it("2xx sem corpo (204): resposta_invalida, não erro de programa", async () => {
    const g = gravador(() => resposta(204));
    const erro = await erroDe(mp(g.buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it("2xx sem access_token: resposta_invalida", async () => {
    const { access_token: _, ...semAcesso } = CREDENCIAL_TESTE;
    const g = gravador(() => resposta(200, semAcesso));
    const erro = await erroDe(mp(g.buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it("credencial com live_mode diferente do ambiente configurado: resposta_invalida", async () => {
    const g = gravador(() => resposta(200, { ...CREDENCIAL_TESTE, live_mode: true }));
    const erro = await erroDe(mp(g.buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("resposta_invalida");
  });
});

describe("MP5: prazo, cancelamento e tamanho da resposta", () => {
  it("resposta que nunca chega: prazo", async () => {
    const buscar = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const erro = await erroDe(mp(buscar, { prazoMs: 50 }).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("prazo");
  });

  it("corpo que trava no meio: prazo", async () => {
    const meio = new ReadableStream<Uint8Array>({
      start(controle) {
        controle.enqueue(new TextEncoder().encode('{"access_token":"'));
      },
    });
    const buscar = (async () => new Response(meio, { status: 200 })) as unknown as typeof fetch;
    const erro = await erroDe(mp(buscar, { prazoMs: 50 }).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("prazo");
  });

  it("sinal cancelado antes do pedido: prazo", async () => {
    const g = gravador(() => resposta(200, CREDENCIAL_TESTE));
    const controle = new AbortController();
    controle.abort();
    const erro = await erroDe(
      mp(g.buscar).trocarCodigo(
        { codigo: "c", verificador: "v", volta: "https://x.exemplo.com" },
        controle.signal,
      ),
    );
    expect(erro.codigo).toBe("prazo");
  });

  it("sinal cancelado durante um pedido que não responde: prazo", async () => {
    const buscar = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const controle = new AbortController();
    setTimeout(() => controle.abort(), 20);
    const erro = await erroDe(mp(buscar).renovar({ renovacao: "TG" }, controle.signal));
    expect(erro.codigo).toBe("prazo");
  });

  it("corpo de exatamente 256 KB passa; 256 KB + 1 byte é resposta_invalida", async () => {
    const limite = 256 * 1024;
    const tamanhoDoCorpo = (n: number): string => {
      const vazio = JSON.stringify({ ...CREDENCIAL_TESTE, lixo: "" });
      return JSON.stringify({ ...CREDENCIAL_TESTE, lixo: "x".repeat(n - vazio.length) });
    };
    const exato = gravador(() => resposta(200, tamanhoDoCorpo(limite)));
    const credencial = await mp(exato.buscar).renovar({ renovacao: "TG" });
    expect(credencial.mpUsuario).toBe("1234567890");
    const passou = gravador(() => resposta(200, tamanhoDoCorpo(limite + 1)));
    const erro = await erroDe(mp(passou.buscar).renovar({ renovacao: "TG" }));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it("sem prazoMs, o prazo padrão é de cerca de 8 s", async () => {
    const buscar = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const inicio = Date.now();
    const erro = await erroDe(
      criarMercadoPago({
        clientId: CLIENTE,
        clientSecret: SEGREDO_CLIENTE,
        ambiente: "teste",
        buscar,
      }).renovar({
        renovacao: "TG",
      }),
    );
    const decorrido = Date.now() - inicio;
    expect(erro.codigo).toBe("prazo");
    expect(decorrido).toBeGreaterThanOrEqual(7_500);
    expect(decorrido).toBeLessThan(9_500);
  }, 20_000);
});

describe("MP6: pagamento lido campo a campo", () => {
  it("o pagamento certo vira PagamentoRecebido", async () => {
    const g = gravador(() => resposta(200, PAGAMENTO_CRU));
    const pagamento = await mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456");
    expect(pagamento).toEqual({
      mpPagamento: "123456",
      referencia: "ref-1",
      recebedor: "987654",
      ambiente: "teste",
      moeda: "BRL",
      situacao: "approved",
      valorCentavos: 7999,
      devolvidoCentavos: 0,
      taxaCentavos: 399,
      liquidoCentavos: 7600,
      aprovadoEm: new Date("2027-01-10T12:02:00.000Z"),
    });
  });

  const OBRIGATORIOS = [
    "id",
    "collector_id",
    "live_mode",
    "currency_id",
    "status",
    "transaction_amount",
  ];

  it.each(OBRIGATORIOS)("campo %s ausente: resposta_invalida", async (campo) => {
    const corpo: Record<string, unknown> = { ...PAGAMENTO_CRU };
    delete corpo[campo];
    const g = gravador(() => resposta(200, corpo));
    const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it.each(OBRIGATORIOS)("campo %s de tipo errado: resposta_invalida", async (campo) => {
    const g = gravador(() => resposta(200, pagamentoComo({ [campo]: { errado: true } })));
    const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it("external_reference de tipo errado: resposta_invalida; nulo vira texto vazio", async () => {
    const errado = gravador(() => resposta(200, pagamentoComo({ external_reference: 5 })));
    expect((await erroDe(mp(errado.buscar).consultarPagamento("APP_USR-acesso", "1"))).codigo).toBe(
      "resposta_invalida",
    );
    const nulo = gravador(() => resposta(200, pagamentoComo({ external_reference: null })));
    const pagamento = await mp(nulo.buscar).consultarPagamento("APP_USR-acesso", "1");
    expect(pagamento?.referencia).toBe("");
  });

  it("status desconhecido: resposta_invalida", async () => {
    const g = gravador(() => resposta(200, pagamentoComo({ status: "pagou" })));
    const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it("valor 80.001 (não cabe em centavos): resposta_invalida", async () => {
    const g = gravador(() => resposta(200, pagamentoComo({ transaction_amount: 80.001 })));
    const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"));
    expect(erro.codigo).toBe("resposta_invalida");
  });

  it.each(["B1", "123456789012345678901", "1234567890123456789012"])(
    "id %s fora de 1 a 20 dígitos: não chama o MP",
    async (id) => {
      const g = gravador(() => resposta(200, PAGAMENTO_CRU));
      const erro = await erroDe(mp(g.buscar).consultarPagamento("APP_USR-acesso", id));
      expect(erro.codigo).toBe("resposta_invalida");
      expect(g.chamadas).toHaveLength(0);
    },
  );

  it("na busca, um item inválido conta em invalidos e os outros vêm", async () => {
    const g = gravador(() =>
      resposta(200, {
        results: [PAGAMENTO_CRU, pagamentoComo({ status: "pagou" }), pagamentoComo({ id: 777 })],
        paging: { total: 3, limit: 50, offset: 0 },
      }),
    );
    const busca = await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(busca.invalidos).toBe(1);
    expect(busca.pagamentos.map((p) => p.mpPagamento)).toEqual(["123456", "777"]);
  });
});

describe("MP7: taxas, estorno e líquido", () => {
  async function lerCom(mudanca: Record<string, unknown>): Promise<PagamentoRecebido | null> {
    const g = gravador(() => resposta(200, pagamentoComo(mudanca)));
    return mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456");
  }

  it("taxa: só a do vendedor (3,99; a do cliente de 1,00 fica de fora)", async () => {
    expect((await lerCom({}))?.taxaCentavos).toBe(399);
  });

  it("lista de taxas vazia: 0", async () => {
    expect((await lerCom({ fee_details: [] }))?.taxaCentavos).toBe(0);
  });

  it("sem lista de taxas: null", async () => {
    const { fee_details: _, ...sem } = PAGAMENTO_CRU;
    const g = gravador(() => resposta(200, sem));
    expect(
      (await mp(g.buscar).consultarPagamento("APP_USR-acesso", "123456"))?.taxaCentavos,
    ).toBeNull();
  });

  it("estornado 0, nulo e 80: 0, 0 e 8000", async () => {
    expect((await lerCom({ transaction_amount_refunded: 0 }))?.devolvidoCentavos).toBe(0);
    expect((await lerCom({ transaction_amount_refunded: null }))?.devolvidoCentavos).toBe(0);
    expect((await lerCom({ transaction_amount_refunded: 80 }))?.devolvidoCentavos).toBe(8000);
  });

  it("líquido ausente: null; líquido 0: 0", async () => {
    expect((await lerCom({ transaction_details: {} }))?.liquidoCentavos).toBeNull();
    expect(
      (await lerCom({ transaction_details: { net_received_amount: 0 } }))?.liquidoCentavos,
    ).toBe(0);
  });

  it("data de aprovação nula: null", async () => {
    expect((await lerCom({ date_approved: null }))?.aprovadoEm).toBeNull();
  });

  // C2 (A2): taxa e líquido são informativos. Ilegíveis viram null; o pagamento nunca cai por eles.
  it("C2: taxa do vendedor com casas a mais (3,992): taxa null, o pagamento sai inteiro", async () => {
    const r = await lerCom({ fee_details: [{ amount: 3.992, fee_payer: "collector" }] });
    expect(r).not.toBeNull();
    expect(r?.taxaCentavos).toBeNull();
    expect(r?.valorCentavos).toBe(7999);
    expect(r?.situacao).toBe("approved");
    expect(r?.liquidoCentavos).toBe(7600);
  });

  it("C2: líquido negativo (-1,5) ou com casas a mais (76,001): líquido null, o resto sai", async () => {
    const negativo = await lerCom({ transaction_details: { net_received_amount: -1.5 } });
    expect(negativo?.liquidoCentavos).toBeNull();
    expect(negativo?.taxaCentavos).toBe(399);
    const casas = await lerCom({ transaction_details: { net_received_amount: 76.001 } });
    expect(casas?.liquidoCentavos).toBeNull();
    expect(casas?.valorCentavos).toBe(7999);
  });

  it("C2: líquido em texto e transação que não é objeto: líquido null", async () => {
    expect(
      (await lerCom({ transaction_details: { net_received_amount: "76" } }))?.liquidoCentavos,
    ).toBeNull();
    expect((await lerCom({ transaction_details: "torto" }))?.liquidoCentavos).toBeNull();
    expect((await lerCom({ transaction_details: "torto" }))?.valorCentavos).toBe(7999);
  });

  it("C2: taxas que não são lista, item que não é objeto, ou taxa de tipo errado: taxa null", async () => {
    expect(
      (await lerCom({ fee_details: { amount: 3.99, fee_payer: "collector" } }))?.taxaCentavos,
    ).toBeNull();
    expect((await lerCom({ fee_details: [1] }))?.taxaCentavos).toBeNull();
    expect(
      (await lerCom({ fee_details: [{ amount: "3,99", fee_payer: "collector" }] }))?.taxaCentavos,
    ).toBeNull();
  });

  it("C2: uma taxa ilegível do vendedor deixa o total null, mesmo com outra boa", async () => {
    const r = await lerCom({
      fee_details: [
        { amount: 3.99, fee_payer: "collector" },
        { amount: 0.001, fee_payer: "collector" },
      ],
    });
    expect(r?.taxaCentavos).toBeNull();
    expect(r?.valorCentavos).toBe(7999);
  });

  it("C2: taxa ilegível do cliente (que não é do vendedor) fica de fora: a do vendedor vale", async () => {
    const r = await lerCom({
      fee_details: [
        { amount: 3.99, fee_payer: "collector" },
        { amount: "xx", fee_payer: "payer" },
      ],
    });
    expect(r?.taxaCentavos).toBe(399);
  });
});

describe("MP8: busca com paginação", () => {
  /** Um MP que tem `total` pagamentos, servidos de 50 em 50. */
  function mpComPagamentos(total: number): ReturnType<typeof gravador> {
    return gravador((url) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      const quantos = Math.max(0, Math.min(50, total - offset));
      const results = Array.from({ length: quantos }, (_, i) =>
        pagamentoComo({ id: 1000 + offset + i }),
      );
      return resposta(200, { results, paging: { total, limit: 50, offset } });
    });
  }

  it("120 resultados em 3 páginas, sem pedir a 4ª", async () => {
    const g = mpComPagamentos(120);
    const busca = await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(g.chamadas.map((c) => new URL(c.url).searchParams.get("offset"))).toEqual([
      "0",
      "50",
      "100",
    ]);
    expect(busca.pagamentos).toHaveLength(120);
    expect(busca.invalidos).toBe(0);
  });

  it("exatamente 100 resultados: 2 páginas, não 3", async () => {
    const g = mpComPagamentos(100);
    const busca = await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(g.chamadas).toHaveLength(2);
    expect(busca.pagamentos).toHaveLength(100);
  });

  it("mais de 200 resultados: para na 4ª página, mesmo com total maior", async () => {
    const g = mpComPagamentos(400);
    const busca = await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(g.chamadas).toHaveLength(4);
    expect(busca.pagamentos).toHaveLength(200);
  });

  it("busca sem nenhum resultado: uma página só", async () => {
    const g = gravador(() =>
      resposta(200, { results: [], paging: { total: 0, limit: 50, offset: 0 } }),
    );
    const busca = await mp(g.buscar).buscarPorReferencia("APP_USR-acesso", "ref-1");
    expect(g.chamadas).toHaveLength(1);
    expect(busca).toEqual({ pagamentos: [], invalidos: 0 });
  });
});

describe("PG55: endereço de checkout", () => {
  it("recusa http, outro host, host que termina igual, usuário, porta, tamanho, texto e nulo", () => {
    const base = "https://www.mercadopago.com.br/";
    const duzentosEUm = base + "a".repeat(2001 - base.length);
    expect(duzentosEUm).toHaveLength(2001);
    const recusados: unknown[] = [
      "http://www.mercadopago.com.br/checkout",
      "https://www.exemplo.com.br/checkout",
      "https://mercadopago.com.br.exemplo.com/checkout",
      "https://x@www.mercadopago.com.br/checkout",
      "https://www.mercadopago.com.br:8443/checkout",
      duzentosEUm,
      "texto solto",
      null,
      undefined,
      5,
    ];
    for (const url of recusados) {
      expect(enderecoDeCheckoutValido(url)).toBe(false);
    }
  });

  it("os quatro hosts da lista passam; 2000 caracteres ainda passam", () => {
    const base = "https://www.mercadopago.com.br/";
    expect(enderecoDeCheckoutValido(base + "a".repeat(2000 - base.length))).toBe(true);
    for (const host of [
      "https://www.mercadopago.com.br/checkout",
      "https://mercadopago.com.br/checkout",
      "https://www.mercadopago.com/checkout",
      "https://sandbox.mercadopago.com.br/checkout",
    ]) {
      expect(enderecoDeCheckoutValido(host)).toBe(true);
    }
  });
});

describe("FA1: controles do Mercado Pago falso", () => {
  const VOLTA = "https://painel.exemplo.com.br/pagamento/volta";

  async function codigoTrocado(
    falso: ReturnType<typeof criarMercadoPagoFalso>,
    conta: string,
    verificador: string,
  ) {
    const codigo = falso.controle.codigoPara(conta, desafioDe(verificador));
    return falso.trocarCodigo({ codigo, verificador, volta: VOLTA });
  }

  it("código de uso único: troca com o verificador certo, uma vez", async () => {
    const falso = criarMercadoPagoFalso();
    const credencial = await codigoTrocado(falso, "555", "verif-1");
    expect(credencial.mpUsuario).toBe("555");
    const codigo = falso.controle.codigoPara("555", desafioDe("verif-2"));
    await expect(
      falso.trocarCodigo({ codigo, verificador: "errado", volta: VOLTA }),
    ).rejects.toMatchObject({ codigo: "recusado" });
    await expect(
      falso.trocarCodigo({ codigo, verificador: "verif-2", volta: VOLTA }),
    ).resolves.toMatchObject({ mpUsuario: "555" });
    await expect(
      falso.trocarCodigo({ codigo, verificador: "verif-2", volta: VOLTA }),
    ).rejects.toMatchObject({ codigo: "recusado" });
  });

  it("renovar: chave de renovação nova; a usada morre; o acesso antigo continua valendo", async () => {
    const falso = criarMercadoPagoFalso();
    const primeira = falso.controle.credencial("555");
    const nova = await falso.renovar({ renovacao: primeira.renovacao });
    expect(nova.acesso).not.toBe(primeira.acesso);
    await expect(falso.renovar({ renovacao: primeira.renovacao })).rejects.toMatchObject({
      codigo: "recusado",
    });
    await expect(falso.consultarPagamento(primeira.acesso, "10000001")).resolves.toBeNull();
  });

  it("revogar acesso: sem_acesso; revogar renovação: recusado", async () => {
    const falso = criarMercadoPagoFalso();
    const credencial = falso.controle.credencial("555");
    falso.controle.revogar(credencial.acesso);
    await expect(falso.consultarPagamento(credencial.acesso, "1")).rejects.toMatchObject({
      codigo: "sem_acesso",
    });
    const outra = falso.controle.credencial("555");
    falso.controle.revogarRenovacao(outra.renovacao);
    await expect(falso.renovar({ renovacao: outra.renovacao })).rejects.toMatchObject({
      codigo: "recusado",
    });
  });

  it("urlDeAutorizacao: volta com code e state, de uma conta padrão", async () => {
    const falso = criarMercadoPagoFalso();
    const url = falso.urlDeAutorizacao({
      estado: "est-9",
      desafio: desafioDe("verif-3"),
      volta: VOLTA,
    });
    const achada = new URL(url);
    expect(`${achada.origin}${achada.pathname}`).toBe(VOLTA);
    expect(achada.searchParams.get("state")).toBe("est-9");
    const codigo = achada.searchParams.get("code") ?? "";
    expect(codigo.startsWith("falso-")).toBe(true);
    const credencial = await falso.trocarCodigo({ codigo, verificador: "verif-3", volta: VOLTA });
    expect(credencial.mpUsuario).toBe("1234567890");
  });

  it("criarCheckout: a mesma chave devolve o mesmo checkout, com a url do MP", async () => {
    const falso = criarMercadoPagoFalso();
    const credencial = falso.controle.credencial("555");
    const primeiro = await falso.criarCheckout(credencial.acesso, PEDIDO);
    const segundo = await falso.criarCheckout(credencial.acesso, PEDIDO);
    expect(segundo).toEqual(primeiro);
    expect(primeiro.url).toBe(
      `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${primeiro.id}`,
    );
    expect(enderecoDeCheckoutValido(primeiro.url)).toBe(true);
    expect(falso.controle.checkouts).toHaveLength(1);
    expect(falso.controle.checkouts[0]?.pedido.valorCentavos).toBe(7999);
  });

  it("pagar: id só de dígitos, do valor e da conta do checkout; só a conta enxerga", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    const outra = falso.controle.credencial("777");
    await falso.criarCheckout(dono.acesso, PEDIDO);
    const id = falso.controle.pagar("ref-1");
    expect(id).toMatch(/^\d+$/);
    const visto = await falso.consultarPagamento(dono.acesso, id);
    expect(visto).toMatchObject({
      mpPagamento: id,
      situacao: "approved",
      valorCentavos: 7999,
      recebedor: "555",
    });
    expect(await falso.consultarPagamento(outra.acesso, id)).toBeNull();
    expect((await falso.buscarPorReferencia(outra.acesso, "ref-1")).pagamentos).toEqual([]);
  });

  it("mudar e esconderDaBusca: some da busca, mas a consulta pelo id acha", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    await falso.criarCheckout(dono.acesso, PEDIDO);
    const id = falso.controle.pagar("ref-1");
    falso.controle.mudar(id, { situacao: "pending" });
    expect((await falso.consultarPagamento(dono.acesso, id))?.situacao).toBe("pending");
    expect((await falso.buscarPorReferencia(dono.acesso, "ref-1")).pagamentos).toHaveLength(1);
    falso.controle.esconderDaBusca(id);
    expect((await falso.buscarPorReferencia(dono.acesso, "ref-1")).pagamentos).toEqual([]);
    expect((await falso.consultarPagamento(dono.acesso, id))?.mpPagamento).toBe(id);
  });

  it("devolver: uma devolução por chave; repetir com a mesma chave não registra de novo", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    await falso.criarCheckout(dono.acesso, PEDIDO);
    const id = falso.controle.pagar("ref-1");
    const primeira = await falso.devolver(dono.acesso, {
      mpPagamento: id,
      chaveIdempotencia: "d-1",
    });
    const repetida = await falso.devolver(dono.acesso, {
      mpPagamento: id,
      chaveIdempotencia: "d-1",
    });
    expect(repetida).toEqual(primeira);
    expect(falso.controle.devolucoes).toHaveLength(1);
    expect((await falso.consultarPagamento(dono.acesso, id))?.situacao).toBe("refunded");
    await expect(
      falso.devolver(dono.acesso, { mpPagamento: id, chaveIdempotencia: "d-2" }),
    ).rejects.toMatchObject({ codigo: "recusado" });
  });

  it("semSaldo: recusado e nada fica registrado", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    await falso.criarCheckout(dono.acesso, PEDIDO);
    const id = falso.controle.pagar("ref-1");
    falso.controle.semSaldo = true;
    await expect(
      falso.devolver(dono.acesso, { mpPagamento: id, chaveIdempotencia: "d-1" }),
    ).rejects.toMatchObject({ codigo: "recusado" });
    expect(falso.controle.devolucoes).toHaveLength(0);
  });

  it("perder a resposta da devolução e repetir com a mesma chave: 1 devolução no falso", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    await falso.criarCheckout(dono.acesso, PEDIDO);
    const id = falso.controle.pagar("ref-1");
    falso.controle.perderRespostas.devolver = 1;
    await expect(
      falso.devolver(dono.acesso, { mpPagamento: id, chaveIdempotencia: "d-1" }),
    ).rejects.toMatchObject({ codigo: "prazo" });
    const repetida = await falso.devolver(dono.acesso, {
      mpPagamento: id,
      chaveIdempotencia: "d-1",
    });
    expect(repetida.situacao).toBe("aprovada");
    expect(falso.controle.devolucoes).toHaveLength(1);
  });

  it("perder a resposta do checkout: repetir com a mesma chave não cria outro", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    falso.controle.perderRespostas.criarCheckout = 1;
    await expect(falso.criarCheckout(dono.acesso, PEDIDO)).rejects.toMatchObject({
      codigo: "prazo",
    });
    await falso.criarCheckout(dono.acesso, PEDIDO);
    expect(falso.controle.checkouts).toHaveLength(1);
  });

  it("perder a resposta da renovação: a chave já foi usada", async () => {
    const falso = criarMercadoPagoFalso();
    const credencial = falso.controle.credencial("555");
    falso.controle.perderRespostas.renovar = 1;
    await expect(falso.renovar({ renovacao: credencial.renovacao })).rejects.toMatchObject({
      codigo: "prazo",
    });
    await expect(falso.renovar({ renovacao: credencial.renovacao })).rejects.toMatchObject({
      codigo: "recusado",
    });
  });

  it("fora: tudo lança sem_rede e as chamadas são contadas", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    falso.controle.fora = true;
    await expect(falso.consultarPagamento(dono.acesso, "1")).rejects.toMatchObject({
      codigo: "sem_rede",
    });
    await expect(falso.renovar({ renovacao: dono.renovacao })).rejects.toMatchObject({
      codigo: "sem_rede",
    });
    await expect(
      falso.devolver(dono.acesso, { mpPagamento: "1", chaveIdempotencia: "x" }),
    ).rejects.toMatchObject({
      codigo: "sem_rede",
    });
    await expect(falso.consultarConta(dono.acesso)).rejects.toMatchObject({
      codigo: "sem_rede",
    });
    expect(falso.controle.chamadas.consultarPagamento).toBe(1);
    expect(falso.controle.chamadas.renovar).toBe(1);
    expect(falso.controle.chamadas.devolver).toBe(1);
    expect(falso.controle.chamadas.consultarConta).toBe(1);
  });

  it("demora respeita o sinal: cancelar no meio dá prazo", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    falso.controle.demora = 5_000;
    const controle = new AbortController();
    setTimeout(() => controle.abort(), 20);
    await expect(falso.consultarPagamento(dono.acesso, "1", controle.signal)).rejects.toMatchObject(
      { codigo: "prazo" },
    );
  });

  it("sinal já cancelado com demora: prazo na hora, sem esperar a demora", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("555");
    falso.controle.demora = 5_000;
    const controle = new AbortController();
    controle.abort();
    await expect(falso.consultarPagamento(dono.acesso, "1", controle.signal)).rejects.toMatchObject(
      { codigo: "prazo" },
    );
  });
});

describe("A16: consultarConta (adaptador real)", () => {
  /** Texto que só o perfil do MP tem (endereço, telefone e documento): não pode sair do resultado. */
  const MARCA_DO_PERFIL = "PERFIL-DE-MP-NAO-PODE-SAIR";
  const PERFIL = {
    id: 111,
    first_name: "Maria",
    last_name: "Souza",
    nickname: "MARIA22",
    email: "maria@exemplo.com.br",
    address: { street_name: MARCA_DO_PERFIL, zip_code: MARCA_DO_PERFIL },
    phone: { area_code: "11", number: MARCA_DO_PERFIL },
    identification: { type: "CPF", number: MARCA_DO_PERFIL },
  };

  it("devolve só os quatro campos; endereço, telefone e documento não entram", async () => {
    const g = gravador(() => resposta(200, PERFIL));
    const conta = await mp(g.buscar).consultarConta("APP_USR-acesso");
    expect(conta).toEqual({
      mpUsuario: "111",
      nome: "Maria Souza",
      apelido: "MARIA22",
      email: "maria@exemplo.com.br",
    });
    expect(JSON.stringify(conta)).not.toContain(MARCA_DO_PERFIL);
  });

  it("pedido: GET /users/me com o Authorization, sem corpo e sem seguir redirecionamento", async () => {
    const g = gravador(() => resposta(200, PERFIL));
    await mp(g.buscar).consultarConta("APP_USR-acesso");
    const [c] = g.chamadas;
    expect(c?.url).toBe("https://api.mercadopago.com/users/me");
    expect(c?.init.method).toBe("GET");
    expect(c?.init.body).toBeUndefined();
    expect(c?.init.redirect).toBe("error");
    expect(cabecalhosDe(c?.init ?? {})).toEqual({ Authorization: "Bearer APP_USR-acesso" });
  });

  it("só o id: nome, apelido e e-mail nulos", async () => {
    const g = gravador(() => resposta(200, { id: "111" }));
    await expect(mp(g.buscar).consultarConta("APP_USR-acesso")).resolves.toEqual({
      mpUsuario: "111",
      nome: null,
      apelido: null,
      email: null,
    });
  });

  it("campos de tipo errado viram nulo e a chamada segue: sobrenome vira o nome", async () => {
    const g = gravador(() =>
      resposta(200, { id: 111, first_name: 5, last_name: "Souza", nickname: {}, email: ["x"] }),
    );
    await expect(mp(g.buscar).consultarConta("APP_USR-acesso")).resolves.toEqual({
      mpUsuario: "111",
      nome: "Souza",
      apelido: null,
      email: null,
    });
  });

  it("nome com espaço nas pontas; sobrenome só de espaço não entra", async () => {
    const g = gravador(() => resposta(200, { id: 111, first_name: " Maria ", last_name: "  " }));
    await expect(mp(g.buscar).consultarConta("APP_USR-acesso")).resolves.toMatchObject({
      nome: "Maria",
    });
  });

  it.each([
    ["sem id", { first_name: "Maria" }],
    ["id com letra", { id: "12a" }],
    ["id decimal", { id: 1.5 }],
    ["corpo em forma de lista", []],
    ["corpo que não é JSON", `<html>${MARCA_DO_PERFIL}`],
  ])("%s: resposta_invalida, sem vazamento", async (_descricao, corpo) => {
    const g = gravador(() => resposta(200, corpo));
    const erro = await erroDe(mp(g.buscar).consultarConta("APP_USR-acesso"));
    expect(erro.codigo).toBe("resposta_invalida");
    semVazamento(erro);
  });

  it.each<[number, CodigoErroMp]>([
    [401, "sem_acesso"],
    [404, "recusado"],
    [429, "limite"],
    [500, "sem_rede"],
  ])("status %i: %s, sem vazamento", async (status, codigo) => {
    const g = gravador(() => resposta(status, { message: MARCA_DO_PERFIL }));
    const erro = await erroDe(mp(g.buscar).consultarConta("APP_USR-acesso"));
    expect(erro.codigo).toBe(codigo);
    semVazamento(erro);
  });

  it("resposta que não chega: prazo", async () => {
    const buscar = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const erro = await erroDe(mp(buscar, { prazoMs: 50 }).consultarConta("APP_USR-acesso"));
    expect(erro.codigo).toBe("prazo");
  });
});

describe("FA2: consultarConta do Mercado Pago falso", () => {
  it("sem configurar: só o número, e nome, apelido e e-mail nulos", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    await expect(falso.consultarConta(dono.acesso)).resolves.toEqual({
      mpUsuario: "111",
      nome: null,
      apelido: null,
      email: null,
    });
  });

  it("definirConta: devolve o nome e os outros nulos; de novo só com o apelido, o nome some", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    falso.controle.definirConta("111", { nome: "Maria Souza" });
    await expect(falso.consultarConta(dono.acesso)).resolves.toEqual({
      mpUsuario: "111",
      nome: "Maria Souza",
      apelido: null,
      email: null,
    });
    falso.controle.definirConta("111", { apelido: "MARIA22" });
    await expect(falso.consultarConta(dono.acesso)).resolves.toEqual({
      mpUsuario: "111",
      nome: null,
      apelido: "MARIA22",
      email: null,
    });
  });

  it("acesso revogado e acesso desconhecido: sem_acesso", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    falso.controle.revogar(dono.acesso);
    await expect(falso.consultarConta(dono.acesso)).rejects.toMatchObject({
      codigo: "sem_acesso",
    });
    await expect(falso.consultarConta("acesso-que-nao-existe")).rejects.toMatchObject({
      codigo: "sem_acesso",
    });
  });

  it("falhaDaConta: consultarConta dá o código; as outras chamadas seguem", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    falso.controle.falhaDaConta = "limite";
    await expect(falso.consultarConta(dono.acesso)).rejects.toMatchObject({ codigo: "limite" });
    await expect(falso.buscarPorReferencia(dono.acesso, "ref-x")).resolves.toMatchObject({
      pagamentos: [],
    });
    falso.controle.falhaDaConta = null;
    await expect(falso.consultarConta(dono.acesso)).resolves.toMatchObject({ mpUsuario: "111" });
  });

  it("outroIdDaConta: mpUsuario é o outro número; o nome continua o da conta", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    falso.controle.definirConta("111", { nome: "Maria Souza" });
    falso.controle.outroIdDaConta = "999";
    await expect(falso.consultarConta(dono.acesso)).resolves.toMatchObject({
      mpUsuario: "999",
      nome: "Maria Souza",
    });
  });

  it("chamadas.consultarConta conta cada chamada, com falha ou não", async () => {
    const falso = criarMercadoPagoFalso();
    const dono = falso.controle.credencial("111");
    await falso.consultarConta(dono.acesso);
    falso.controle.falhaDaConta = "recusado";
    await expect(falso.consultarConta(dono.acesso)).rejects.toMatchObject({ codigo: "recusado" });
    expect(falso.controle.chamadas.consultarConta).toBe(2);
  });
});
