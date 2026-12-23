import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import { type Ambiente, abrirAmbiente, diaDeHoje, limparTudo, sp } from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { comConexao } from "./ajudantes/mercado-pago-banco.ts";
import {
  donoQuery,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  cabecalhosDoAviso,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * O aviso do Mercado Pago, `POST /avisos/mercado-pago/:referencia` (fatia B1, PR B, etapa 3b): cada
 * passo da ordem, o limite por referência, o corpo que é descartado, a falha de banco e o que o log
 * e o banco guardam depois de um aviso recusado. Banco de verdade e o MP falso.
 */

let a: Ambiente;
const DIA = diaDeHoje(3);
const URL_BASE = "https://painel.teste";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Servidor com o pagamento de teste ligado e o limite de avisos injetado (relógio fixo, se dado). */
async function montar(
  o: { semPagamento?: boolean; limite?: ReturnType<typeof criarLimiteIp> } = {},
): Promise<{ s: ServidorDeTeste; logs: ReturnType<typeof logCapturado> }> {
  const logs = logCapturado();
  const pagamento =
    o.semPagamento === true
      ? null
      : pagamentoOnlineDeTeste(a, mpFalsoDeProducao(), logs, undefined, URL_BASE);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteAvisoPagamento: o.limite ?? criarLimiteIp({ maximo: 60, janelaMs: 60_000 }),
  });
  return { s, logs };
}

/** Uma reserva com cobrança (a referência real), de um mundo de serviço pago. */
async function reservaPaga(): Promise<{ m: Mundo; r: Reserva }> {
  const m = await mundoPagamento(a);
  const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
  return { m, r };
}

/** Envia um aviso. `pares` vai na query; `corpo` e `tipo` são opcionais. */
async function avisar(
  s: ServidorDeTeste,
  referencia: string,
  pares: ReadonlyArray<readonly [string, string]>,
  o: { cabecalhos?: Record<string, string>; corpo?: string; tipo?: string } = {},
) {
  const query = new URLSearchParams(pares as [string, string][]).toString();
  return s.app.inject({
    method: "POST",
    url: `/avisos/mercado-pago/${referencia}${query ? `?${query}` : ""}`,
    headers: {
      ...(o.tipo === undefined ? {} : { "content-type": o.tipo }),
      ...(o.cabecalhos ?? {}),
    },
    ...(o.corpo === undefined ? {} : { payload: o.corpo }),
  });
}

/** Um aviso assinado para o id do pagamento (o que o MP manda de verdade). */
function assinado(mpPagamento: string, agora?: Date): Record<string, string> {
  return cabecalhosDoAviso(mpPagamento, agora === undefined ? {} : { agora });
}

/** Estado da cobrança que o aviso mexe: a contagem e o instante da conferência. */
async function estadoDaCobranca(
  m: Mundo,
  cobrancaId: string,
): Promise<{ avisos_seq: number; conferir_em: string | null }> {
  const linhas = await donoQuery<{ avisos_seq: number; conferir_em: string | null }>(
    a,
    `SELECT avisos_seq, conferir_em::text AS conferir_em FROM public.cobrancas WHERE id = $1`,
    [cobrancaId],
    m.empresa,
  );
  const linha = linhas[0];
  if (linha === undefined) {
    throw new Error("cobrança sumiu");
  }
  return linha;
}

const ID_VALIDO = "123456789";

describe("A1. a ordem dos passos do aviso", () => {
  it("passo 1: sem pagamento ligado, o aviso é o 404 do sistema; referência fora do formato também", async () => {
    const semPagamento = await montar({ semPagamento: true });
    const r = await avisar(semPagamento.s, "a".repeat(22), [
      ["type", "payment"],
      ["data.id", ID_VALIDO],
    ]);
    expect(r.statusCode).toBe(404);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    await semPagamento.s.fechar();

    const ligado = await montar();
    for (const ruim of ["curta", "a".repeat(21), "a".repeat(23), "ç".repeat(22)]) {
      const resposta = await avisar(ligado.s, ruim, [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
      ]);
      expect(resposta.statusCode, ruim).toBe(404);
    }
    await ligado.s.fechar();
  });

  it("passo 2: `type` diferente de payment (ausente, topic antigo, repetido) é 200 e não grava nada", async () => {
    const { m, r } = await reservaPaga();
    const antes = await estadoDaCobranca(m, r.cobrancaId);
    const { s } = await montar();
    expect((await avisar(s, r.referencia, [["data.id", ID_VALIDO]])).statusCode).toBe(200);
    expect(
      (
        await avisar(s, r.referencia, [
          ["topic", "payment"],
          ["id", ID_VALIDO],
        ])
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await avisar(s, r.referencia, [
          ["type", "payment"],
          ["type", "payment"],
          ["data.id", ID_VALIDO],
        ])
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await avisar(s, r.referencia, [
          ["type", "merchant_order"],
          ["data.id", ID_VALIDO],
        ])
      ).statusCode,
    ).toBe(200);
    expect(await estadoDaCobranca(m, r.cobrancaId)).toEqual(antes);
    await s.fechar();
  });

  it("passo 3: data.id fora de ^\\d{1,20}$ (ausente, letra, 21 dígitos, repetido) é 400", async () => {
    const { r } = await reservaPaga();
    const { s } = await montar();
    const casos: Array<ReadonlyArray<readonly [string, string]>> = [
      [["type", "payment"]],
      [
        ["type", "payment"],
        ["data.id", "abc"],
      ],
      [
        ["type", "payment"],
        ["data.id", "1".repeat(21)],
      ],
      [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
        ["data.id", ID_VALIDO],
      ],
      [
        ["type", "payment"],
        ["data.id", "12.3"],
      ],
    ];
    for (const pares of casos) {
      const resposta = await avisar(s, r.referencia, pares, {
        cabecalhos: assinado(ID_VALIDO),
      });
      expect(resposta.statusCode, JSON.stringify(pares)).toBe(400);
    }
    await s.fechar();
  });

  it("passo 4: assinatura falsa ou ausente é 401, com log só do código (sem a referência nem a query)", async () => {
    const { r } = await reservaPaga();
    const { s } = await montar();
    const pares: ReadonlyArray<readonly [string, string]> = [
      ["type", "payment"],
      ["data.id", ID_VALIDO],
    ];
    const semAssinatura = await avisar(s, r.referencia, pares);
    expect(semAssinatura.statusCode).toBe(401);
    const falsa = await avisar(s, r.referencia, pares, {
      cabecalhos: { "x-signature": "ts=1,v1=00", "x-request-id": "x" },
    });
    expect(falsa.statusCode).toBe(401);
    const log = s.logs.texto();
    expect(log).toContain('"codigo":"assinatura_invalida"');
    expect(log).not.toContain(r.referencia);
    expect(log).not.toContain(ID_VALIDO);
    await s.fechar();
  });

  it("passo 5: 61º aviso válido em 1 min é 429 com Retry-After; o limite é por referência", async () => {
    const { r } = await reservaPaga();
    const agora = Date.now();
    const limite = criarLimiteIp({ maximo: 60, janelaMs: 60_000, agora: () => agora });
    const { s } = await montar({ limite });
    const pares = (id: string): ReadonlyArray<readonly [string, string]> => [
      ["type", "payment"],
      ["data.id", id],
    ];
    for (let i = 0; i < 60; i += 1) {
      const id = String(1_000_000 + i);
      const ok = await avisar(s, r.referencia, pares(id), { cabecalhos: assinado(id) });
      expect(ok.statusCode, `aviso ${i + 1}`).toBe(200);
    }
    const recusado = await avisar(s, r.referencia, pares("2000000"), {
      cabecalhos: assinado("2000000"),
    });
    expect(recusado.statusCode).toBe(429);
    expect(Number(recusado.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    // Outra referência tem a sua conta: passa.
    const outraReserva = await reservaPaga();
    const outra = await avisar(s, outraReserva.r.referencia, pares("2000001"), {
      cabecalhos: assinado("2000001"),
    });
    expect(outra.statusCode).toBe(200);
    await s.fechar();
  });

  it("passo 5: 100 avisos com assinatura falsa não gastam o limite dos verdadeiros", async () => {
    const { r } = await reservaPaga();
    const agora = Date.now();
    const limite = criarLimiteIp({ maximo: 60, janelaMs: 60_000, agora: () => agora });
    const { s } = await montar({ limite });
    const pares: ReadonlyArray<readonly [string, string]> = [
      ["type", "payment"],
      ["data.id", ID_VALIDO],
    ];
    for (let i = 0; i < 100; i += 1) {
      const falso = await avisar(s, r.referencia, pares, {
        cabecalhos: { "x-signature": "ts=1,v1=00", "x-request-id": "x" },
      });
      expect(falso.statusCode).toBe(401);
    }
    for (let i = 0; i < 60; i += 1) {
      const id = String(3_000_000 + i);
      const ok = await avisar(
        s,
        r.referencia,
        [
          ["type", "payment"],
          ["data.id", id],
        ],
        { cabecalhos: assinado(id) },
      );
      expect(ok.statusCode, `verdadeiro ${i + 1}`).toBe(200);
    }
    await s.fechar();
  });

  it("passo 6: verdadeiro e falso dão a mesma 200; o verdadeiro conta uma vez mais na conferência", async () => {
    const { m, r } = await reservaPaga();
    const { s } = await montar();
    const antes = await estadoDaCobranca(m, r.cobrancaId);
    const verdadeiro = await avisar(
      s,
      r.referencia,
      [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
      ],
      { cabecalhos: assinado(ID_VALIDO) },
    );
    const inexistente = await avisar(
      s,
      "b".repeat(22),
      [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
      ],
      { cabecalhos: assinado(ID_VALIDO) },
    );
    expect(verdadeiro.statusCode).toBe(200);
    expect(verdadeiro.body).toBe(inexistente.body);
    expect(inexistente.statusCode).toBe(200);
    const depois = await estadoDaCobranca(m, r.cobrancaId);
    expect(depois.avisos_seq).toBe(antes.avisos_seq + 1);
    await s.fechar();
  });
});

describe("A2. o corpo é descartado", () => {
  it("JSON, corpo vazio e corpo mentindo valor e id: 200, usando só a query; 17 KB: 413", async () => {
    const { m, r } = await reservaPaga();
    const { s } = await montar();
    const pares: ReadonlyArray<readonly [string, string]> = [
      ["type", "payment"],
      ["data.id", ID_VALIDO],
    ];
    const json = await avisar(s, r.referencia, pares, {
      tipo: "application/json",
      corpo: JSON.stringify({ action: "payment.updated", data: { id: "999" } }),
      cabecalhos: assinado(ID_VALIDO),
    });
    expect(json.statusCode).toBe(200);
    const vazio = await avisar(s, r.referencia, pares, { cabecalhos: assinado(ID_VALIDO) });
    expect(vazio.statusCode).toBe(200);
    const mentiroso = await avisar(s, r.referencia, pares, {
      tipo: "application/json",
      corpo: JSON.stringify({ valor: 1, status: "approved", data: { id: "888888" } }),
      cabecalhos: assinado(ID_VALIDO),
    });
    expect(mentiroso.statusCode).toBe(200);
    const grande = await avisar(s, r.referencia, pares, {
      tipo: "application/json",
      corpo: "x".repeat(17 * 1024),
      cabecalhos: assinado(ID_VALIDO),
    });
    expect(grande.statusCode).toBe(413);

    const linhas = await donoQuery<{ mp_pagamento: string }>(
      a,
      "SELECT mp_pagamento FROM public.cobrancas_avisos WHERE cobranca_id = $1 ORDER BY mp_pagamento",
      [r.cobrancaId],
      m.empresa,
    );
    expect(linhas.map((x) => x.mp_pagamento)).toEqual([ID_VALIDO]);
    await s.fechar();
  });

  it("A3: JSON em outra rota (/entrar) continua recusado com 415", async () => {
    const { s } = await montar();
    const r = await s.app.inject({
      method: "POST",
      url: "/entrar",
      headers: {
        "content-type": "application/json",
        origin: URL_BASE,
        "sec-fetch-site": "same-origin",
      },
      payload: "{}",
    });
    expect(r.statusCode).toBe(415);
    await s.fechar();
  });
});

describe("C6 (S-d). o log da rota leva o código do erro, nunca a mensagem", () => {
  async function avisoQueFalha(erro: unknown): Promise<{ status: number; log: string }> {
    const { r } = await reservaPaga();
    const base = pagamentoOnlineDeTeste(
      a,
      mpFalsoDeProducao(),
      logCapturado(),
      undefined,
      URL_BASE,
    );
    const s = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: { ...base, receberAviso: async (): Promise<boolean> => Promise.reject(erro) },
      limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
    });
    const resposta = await avisar(
      s,
      r.referencia,
      [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
      ],
      { cabecalhos: assinado(ID_VALIDO) },
    );
    const log = s.logs.texto();
    await s.fechar();
    return { status: resposta.statusCode, log };
  }

  it("erro de pagamento: o log leva o código (dado_incoerente)", async () => {
    const { status, log } = await avisoQueFalha(new ErroPagamentos("dado_incoerente"));
    expect(status).toBe(500);
    expect(log).toContain('"codigo":"dado_incoerente"');
  });

  it("erro sem código: o log leva erro_interno e NÃO a mensagem (que pode trazer dado)", async () => {
    const { status, log } = await avisoQueFalha(new Error("CPF 123.456.789-00 no texto do erro"));
    expect(status).toBe(500);
    expect(log).toContain('"codigo":"erro_interno"');
    expect(log).not.toContain("123.456.789-00");
  });
});

describe("A4. banco fora do ar", () => {
  it("o aviso responde 500 (o MP repete) e o log leva só o código do erro do banco", async () => {
    const { r } = await reservaPaga();
    const logs = logCapturado();
    const base = pagamentoOnlineDeTeste(a, mpFalsoDeProducao(), logs, undefined, URL_BASE);
    const pagamento = {
      ...base,
      receberAviso: async (): Promise<boolean> => {
        throw Object.assign(new Error("conexão recusada pelo servidor do banco"), {
          code: "08006",
        });
      },
    };
    const s = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento,
      limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
    });
    const resposta = await avisar(
      s,
      r.referencia,
      [
        ["type", "payment"],
        ["data.id", ID_VALIDO],
      ],
      { cabecalhos: assinado(ID_VALIDO) },
    );
    expect(resposta.statusCode).toBe(500);
    expect(resposta.body).not.toContain("conexão recusada");
    const log = s.logs.texto();
    expect(log).toContain('"codigo":"08006"');
    expect(log).not.toContain("conexão recusada");
    expect(log).not.toContain(r.referencia);
    await s.fechar();
  });
});

describe("PG42. aviso com a assinatura estragada não mexe na cobrança", () => {
  it("um caractere trocado em cada parte, sem cabeçalho, v1 curto e ts velho: 401; avisos_seq e conferir_em iguais", async () => {
    const { m, r } = await reservaPaga();
    const { s } = await montar();
    const antes = await estadoDaCobranca(m, r.cobrancaId);
    const bom = assinado(ID_VALIDO);
    const assinatura = bom["x-signature"] ?? "";
    const partes = /^ts=(\d+),v1=([0-9a-f]+)$/.exec(assinatura);
    expect(partes).not.toBeNull();
    const [, ts = "", v1 = ""] = partes ?? [];
    const trocar = (texto: string, posicao: number): string =>
      texto.slice(0, posicao) + (texto[posicao] === "0" ? "1" : "0") + texto.slice(posicao + 1);
    const pares: ReadonlyArray<readonly [string, string]> = [
      ["type", "payment"],
      ["data.id", ID_VALIDO],
    ];
    const reqId = bom["x-request-id"] ?? "";
    const casos: Record<string, Record<string, string> | undefined> = {
      "ts trocado": { "x-signature": `ts=${trocar(ts, 3)},v1=${v1}`, "x-request-id": reqId },
      "v1 trocado": { "x-signature": `ts=${ts},v1=${trocar(v1, 10)}`, "x-request-id": reqId },
      "request-id trocado": { "x-signature": assinatura, "x-request-id": `${reqId}x` },
      "sem x-request-id": { "x-signature": assinatura },
      "v1 curto": { "x-signature": `ts=${ts},v1=${v1.slice(0, 20)}`, "x-request-id": reqId },
      "ts velho": {
        ...cabecalhosDoAviso(ID_VALIDO, { agora: new Date(Date.now() - 6 * 24 * 3600 * 1000) }),
      },
    };
    for (const [nome, cabecalhos] of Object.entries(casos)) {
      const resposta = await avisar(s, r.referencia, pares, { cabecalhos: cabecalhos ?? {} });
      expect(resposta.statusCode, nome).toBe(401);
    }
    const depois = await estadoDaCobranca(m, r.cobrancaId);
    expect(depois).toEqual(antes);
    // O log do pedido recusado não leva a referência nem a assinatura.
    expect(s.logs.texto()).not.toContain(r.referencia);
    expect(s.logs.texto()).not.toContain(bom["x-signature"] ?? "");
    await s.fechar();
  });
});

describe("M24. o aviso acorda o laço, sem esperar a varredura de 5 s", () => {
  it("laço ligado; o aviso chega; o pagamento é confirmado em menos de 2,5 s", async () => {
    const mp = mpFalsoDeProducao();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId, credencial } = await ligarComChave(a, mp, base.empresa);
    const m = comConexao(base, conexaoId);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(3),
      checkout: true,
    });
    await mp.criarCheckout(
      credencial.acesso,
      {
        referencia: r.referencia,
        valorCentavos: r.valorCentavos,
        servicoNome: "Corte",
        criadoEm: new Date(),
        reservaAte: new Date(Date.now() + 15 * 60_000),
        chaveIdempotencia: r.cobrancaId,
        avisoUrl: `${URL_BASE}/avisos/mercado-pago/${r.referencia}`,
        voltaUrl: `${URL_BASE}/pagamento/${r.referencia}`,
      },
      new AbortController().signal,
    );
    const pago = mp.controle.pagar(r.referencia, { situacao: "approved" });
    const online = pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE, "producao");

    online.laco.iniciar();
    await new Promise((resolver) => setTimeout(resolver, 300));
    expect(await online.receberAviso(r.referencia, pago)).toBe(true);

    const inicio = Date.now();
    let confirmou = false;
    while (!confirmou && Date.now() - inicio < 2_500) {
      confirmou = (await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).some(
        (p) => p.destino === "confirmou",
      );
      if (!confirmou) {
        await new Promise((resolver) => setTimeout(resolver, 50));
      }
    }
    await online.laco.parar();
    expect(confirmou).toBe(true);
  });
});
