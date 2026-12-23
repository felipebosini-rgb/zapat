import { describe, expect, it } from "vitest";
import { ConfigInvalidaError, lerChaveAnthropic, lerConfigSecretaria } from "../src/config.ts";
import { microcentavosDeNano } from "../src/dominio/secretaria.ts";
import { DEFINICOES_FERRAMENTAS } from "../src/secretaria/ferramentas.ts";
import {
  type DefinicaoFerramenta,
  ErroModelo,
  MAX_FERRAMENTAS_ESTRITAS,
  type PedidoModelo,
} from "../src/secretaria/modelo.ts";
import {
  BETA_RACIOCINIO_DESCARTAVEL,
  BETA_TROCA_NO_SERVIDOR,
  criarModeloAnthropic,
  montarPedidoAnthropic,
} from "../src/secretaria/modelo-anthropic.ts";
import {
  custoNanoUsd,
  exigirPreco,
  MODELO_HAIKU,
  MODELO_SONNET,
  modeloTemPreco,
  PRECOS,
} from "../src/secretaria/precos.ts";
import {
  criarFetchFalso,
  erroDaApi,
  type FetchFalso,
  mensagemDaApi,
} from "./ajudantes/fetch-anthropic.ts";

const CHAVE = "sk-ant-teste-chave-que-nunca-deve-vazar-123456";

const USO0 = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 };

// ---------------------------------------------------------------------------------------------
// P1: preços, custo inteiro, câmbio, faixa de prompt longo, modelo sem preço
// ---------------------------------------------------------------------------------------------

describe("P1 preços e custo (R13: tudo inteiro)", () => {
  it("a tabela traz exatamente os preços aprovados, em nano-dólar por token", () => {
    expect(PRECOS[MODELO_HAIKU]?.padrao).toEqual({
      entrada: 100n,
      saida: 500n,
      cacheLeitura: 10n,
      cacheEscrita5m: 125n,
      cacheEscrita1h: 200n,
    });
    expect(PRECOS[MODELO_HAIKU]?.promptLongo).toEqual({
      acimaDeTokens: 100_000,
      tabela: {
        entrada: 500n,
        saida: 2_500n,
        cacheLeitura: 50n,
        cacheEscrita5m: 625n,
        cacheEscrita1h: 1_000n,
      },
    });
    expect(PRECOS[MODELO_SONNET]?.padrao).toEqual({
      entrada: 2_000n,
      saida: 10_000n,
      cacheLeitura: 100n,
      cacheEscrita5m: 2_500n,
      cacheEscrita1h: 4_000n,
    });
    expect(PRECOS[MODELO_SONNET]?.promptLongo).toBeUndefined();
  });

  it("o custo é bigint inteiro e soma as cinco parcelas", () => {
    const custo = custoNanoUsd(MODELO_HAIKU, {
      entrada: 1_500,
      saida: 400,
      cacheLeitura: 5_000,
      cacheEscrita5m: 200,
      cacheEscrita1h: 100,
    });
    expect(typeof custo).toBe("bigint");
    expect(custo).toBe(1_500n * 100n + 400n * 500n + 5_000n * 10n + 200n * 125n + 100n * 200n);
    expect(
      custoNanoUsd(MODELO_SONNET, { ...USO0, entrada: 1_000, saida: 1_000, cacheLeitura: 1_000 }),
    ).toBe(1_000n * 2_000n + 1_000n * 10_000n + 1_000n * 100n);
    expect(custoNanoUsd(MODELO_HAIKU, USO0)).toBe(0n);
  });

  it("converte para microcentavo arredondando para cima (a conta nunca subestima o teto)", () => {
    // 1 nano-dólar a R$ 5,50 (550 centavos por dólar) = 0,55 microcentavo: sobe para 1.
    expect(microcentavosDeNano(1n, 550)).toBe(1n);
    expect(microcentavosDeNano(0n, 550)).toBe(0n);
    expect(microcentavosDeNano(1000n, 550)).toBe(550n);
    expect(microcentavosDeNano(1001n, 550)).toBe(551n);
    // Uma chamada típica do Haiku custa menos de um centavo (100.000.000 de microcentavos = R$ 1).
    const nano = custoNanoUsd(MODELO_HAIKU, {
      entrada: 1_500,
      saida: 400,
      cacheLeitura: 5_000,
      cacheEscrita5m: 0,
      cacheEscrita1h: 0,
    });
    const micro = microcentavosDeNano(nano, 550);
    expect(micro > 0n).toBe(true);
    expect(micro < 1_000_000n).toBe(true);
  });

  it("o câmbio muda o custo em reais, não o em dólares", () => {
    const nano = custoNanoUsd(MODELO_SONNET, { ...USO0, entrada: 10_000, saida: 2_000 });
    expect(microcentavosDeNano(nano, 600)).toBeGreaterThan(microcentavosDeNano(nano, 500));
    expect(() => microcentavosDeNano(nano, 0)).toThrow(RangeError);
    expect(() => microcentavosDeNano(nano, 5.5)).toThrow(RangeError);
  });

  it("Haiku acima de 100 mil tokens de prompt paga a faixa cara em tudo (cache conta no limite, V1)", () => {
    // Exatamente 100.000: faixa normal.
    expect(custoNanoUsd(MODELO_HAIKU, { ...USO0, entrada: 100_000, saida: 100 })).toBe(
      100_000n * 100n + 100n * 500n,
    );
    // 100.001: a requisição inteira (entrada e saída) paga a faixa de prompt longo.
    expect(custoNanoUsd(MODELO_HAIKU, { ...USO0, entrada: 100_001, saida: 100 })).toBe(
      100_001n * 500n + 100n * 2_500n,
    );
    // A leitura e as escritas de cache entram na conta do tamanho do prompt.
    expect(custoNanoUsd(MODELO_HAIKU, { ...USO0, entrada: 1_000, cacheLeitura: 99_001 })).toBe(
      1_000n * 500n + 99_001n * 50n,
    );
    expect(
      custoNanoUsd(MODELO_HAIKU, { ...USO0, cacheEscrita5m: 60_000, cacheEscrita1h: 40_001 }),
    ).toBe(60_000n * 625n + 40_001n * 1_000n);
  });

  it("o Sonnet não tem faixa de prompt longo", () => {
    expect(custoNanoUsd(MODELO_SONNET, { ...USO0, entrada: 500_000 })).toBe(500_000n * 2_000n);
  });

  it("modelo sem preço na tabela não calcula custo (nunca se adivinha preço)", () => {
    expect(modeloTemPreco("claude-opus-5-5")).toBe(false);
    expect(modeloTemPreco("__proto__")).toBe(false);
    expect(() => exigirPreco("claude-opus-5-5")).toThrow(RangeError);
    expect(() => custoNanoUsd("claude-opus-5-5", USO0)).toThrow(RangeError);
  });

  it("contagem de tokens inválida (fração, negativa, não finita) é recusada", () => {
    expect(() => custoNanoUsd(MODELO_HAIKU, { ...USO0, entrada: 1.5 })).toThrow(RangeError);
    expect(() => custoNanoUsd(MODELO_HAIKU, { ...USO0, saida: -1 })).toThrow(RangeError);
    expect(() => custoNanoUsd(MODELO_HAIKU, { ...USO0, cacheLeitura: Number.NaN })).toThrow(
      RangeError,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Configuração da secretária
// ---------------------------------------------------------------------------------------------

describe("configuração da secretária (lerConfigSecretaria e lerChaveAnthropic)", () => {
  it("os padrões são os do plano", () => {
    const c = lerConfigSecretaria({});
    expect(c).toEqual({
      modeloPadrao: "claude-haiku-5-5",
      modeloReforco: "claude-sonnet-5-5",
      esforcoPadrao: "medium",
      esforcoReforco: "medium",
      maxTokens: 4096,
      cambioCentavosPorDolar: 550,
      tetoMicrocentavos: 50_000_000n,
      alertaMicrocentavos: 40_000_000n,
      estrategia: "haiku_com_subida",
      simuladorPorDia: 100,
      tetoEntrevistaMicrocentavos: 300_000_000n,
    });
  });

  it("aceita valores válidos", () => {
    const c = lerConfigSecretaria({
      SECRETARIA_ESFORCO_PADRAO: "low",
      SECRETARIA_ESFORCO_REFORCO: "high",
      SECRETARIA_MAX_TOKENS: "2048",
      SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR: "600",
      SECRETARIA_TETO_CENTAVOS: "30",
      SECRETARIA_ALERTA_CENTAVOS: "20",
      SECRETARIA_ESTRATEGIA: "so_sonnet",
      SECRETARIA_SIMULADOR_POR_DIA: "10",
    });
    expect(c.esforcoPadrao).toBe("low");
    expect(c.esforcoReforco).toBe("high");
    expect(c.maxTokens).toBe(2048);
    expect(c.cambioCentavosPorDolar).toBe(600);
    expect(c.tetoMicrocentavos).toBe(30_000_000n);
    expect(c.alertaMicrocentavos).toBe(20_000_000n);
    expect(c.estrategia).toBe("so_sonnet");
    expect(c.simuladorPorDia).toBe(10);
  });

  it("modelo sem preço na tabela impede a aplicação de subir", () => {
    expect(() => lerConfigSecretaria({ SECRETARIA_MODELO_PADRAO: "claude-opus-5-5" })).toThrow(
      ConfigInvalidaError,
    );
    expect(() => lerConfigSecretaria({ SECRETARIA_MODELO_REFORCO: "outro-modelo" })).toThrow(
      ConfigInvalidaError,
    );
  });

  it.each([
    ["SECRETARIA_MAX_TOKENS", "1023"],
    ["SECRETARIA_MAX_TOKENS", "16001"],
    ["SECRETARIA_MAX_TOKENS", "abc"],
    ["SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR", "99"],
    ["SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR", "2001"],
    ["SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR", "5.5"],
    ["SECRETARIA_ESFORCO_PADRAO", "max"],
    ["SECRETARIA_ESFORCO_REFORCO", "xhigh"],
    ["SECRETARIA_ESTRATEGIA", "haiku_esforco"],
    ["SECRETARIA_ESTRATEGIA", "qualquer"],
    ["SECRETARIA_SIMULADOR_POR_DIA", "0"],
    ["SECRETARIA_TETO_CENTAVOS", "0"],
  ])("recusa %s=%s", (nome, valor) => {
    expect(() => lerConfigSecretaria({ [nome]: valor })).toThrow(ConfigInvalidaError);
  });

  it("o alerta tem de ser menor que o teto", () => {
    expect(() =>
      lerConfigSecretaria({ SECRETARIA_TETO_CENTAVOS: "40", SECRETARIA_ALERTA_CENTAVOS: "40" }),
    ).toThrow(ConfigInvalidaError);
    expect(() => lerConfigSecretaria({ SECRETARIA_TETO_CENTAVOS: "30" })).toThrow(
      ConfigInvalidaError,
    );
  });

  it("a chave da API é lida à parte: ausente ou vazia desliga a secretária, e nunca entra na configuração", () => {
    expect(lerChaveAnthropic({})).toBeNull();
    expect(lerChaveAnthropic({ ANTHROPIC_API_KEY: "" })).toBeNull();
    expect(lerChaveAnthropic({ ANTHROPIC_API_KEY: "   " })).toBeNull();
    expect(lerChaveAnthropic({ ANTHROPIC_API_KEY: ` ${CHAVE} ` })).toBe(CHAVE);
    const c = lerConfigSecretaria({ ANTHROPIC_API_KEY: CHAVE });
    expect(JSON.stringify(c, (_, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(
      CHAVE,
    );
  });

  it("o ambiente dos testes não tem chave (o CI nunca chama a API)", () => {
    expect(lerChaveAnthropic(process.env)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// P2: o adaptador real, com `fetch` falso (V5)
// ---------------------------------------------------------------------------------------------

const FERRAMENTA = {
  name: "ver_servicos",
  description: "Lista os serviços.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
};

function pedido(sobre: Partial<PedidoModelo> = {}): PedidoModelo {
  return {
    modelo: MODELO_HAIKU,
    sistema: [
      { texto: "PARTE FIXA", cache: true },
      { texto: "PARTE DA EMPRESA", cache: true },
    ],
    ferramentas: [FERRAMENTA],
    mensagens: [{ papel: "user", blocos: [{ type: "text", text: "oi" }] }],
    esforco: "medium",
    maxTokens: 4096,
    ...sobre,
  };
}

function modeloCom(f: FetchFalso, extra: { timeoutMs?: number } = {}) {
  return criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0, ...extra });
}

const unico = (f: FetchFalso) => {
  const p = f.pedidos[0];
  if (p === undefined) {
    throw new Error("nenhum pedido enviado");
  }
  return p;
};

function chavesDe(valor: unknown, achadas = new Set<string>()): Set<string> {
  if (Array.isArray(valor)) {
    for (const v of valor) {
      chavesDe(v, achadas);
    }
  } else if (typeof valor === "object" && valor !== null) {
    for (const [k, v] of Object.entries(valor)) {
      achadas.add(k);
      chavesDe(v, achadas);
    }
  }
  return achadas;
}

describe("P2 adaptador da Anthropic (fetch falso)", () => {
  it("o corpo leva modelo, limite, esforço, raciocínio adaptativo, tool_choice auto e strict", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido({ esforco: "low", maxTokens: 2048 }));
    const p = unico(f);
    expect(p.metodo).toBe("POST");
    expect(p.url).toContain("/v1/messages");
    expect(p.corpo.model).toBe("claude-haiku-5-5");
    expect(p.corpo.max_tokens).toBe(2048);
    expect(p.corpo.thinking).toEqual({ type: "adaptive" });
    expect(p.corpo.output_config).toEqual({ effort: "low" });
    expect(p.corpo.tool_choice).toEqual({ type: "auto" });
    expect(p.corpo.stream).toBe(false);
    const tools = p.corpo.tools as Array<Record<string, unknown>>;
    expect(tools).toHaveLength(1);
    expect(tools[0]?.strict).toBe(true);
    expect(tools[0]?.name).toBe("ver_servicos");
    expect(
      (tools[0]?.input_schema as Record<string, unknown> | undefined)?.additionalProperties,
    ).toBe(false);
  });

  it("três marcas de cache: fim da parte fixa, fim da parte da empresa e a automática da cauda", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido());
    const p = unico(f);
    const sistema = p.corpo.system as Array<Record<string, unknown>>;
    expect(sistema.map((s) => s.text)).toEqual(["PARTE FIXA", "PARTE DA EMPRESA"]);
    expect(sistema.map((s) => s.cache_control)).toEqual([
      { type: "ephemeral" },
      { type: "ephemeral" },
    ]);
    expect(p.corpo.cache_control).toEqual({ type: "ephemeral" });
    // Nenhuma marca a mais (o limite é 4): as 3 acima e nada nas ferramentas nem nas mensagens.
    expect(JSON.stringify(p.corpo.tools)).not.toContain("cache_control");
    expect(JSON.stringify(p.corpo.messages)).not.toContain("cache_control");
  });

  it("nunca envia temperature, top_p, top_k nem budget_tokens, nem prefill", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido({ descartarRaciocinioInvalido: true }));
    const chaves = chavesDe(unico(f).corpo);
    for (const proibida of ["temperature", "top_p", "top_k", "budget_tokens"]) {
      expect(chaves.has(proibida)).toBe(false);
    }
    const mensagens = unico(f).corpo.messages as Array<{ role: string }>;
    expect(mensagens.at(-1)?.role).toBe("user");
  });

  it("a chave vai só no cabeçalho de autenticação, nunca no corpo", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido());
    const p = unico(f);
    expect(p.cabecalhos.authorization).toBe(`Bearer ${CHAVE}`);
    expect(JSON.stringify(p.corpo)).not.toContain(CHAVE);
  });

  it("Haiku: sem troca no servidor e sem beta (o Haiku 5.5 não tem fallbacks)", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido({ modelo: MODELO_HAIKU }));
    const p = unico(f);
    expect(p.corpo.fallbacks).toBeUndefined();
    expect(p.cabecalhos["anthropic-beta"]).toBeUndefined();
  });

  it('Sonnet: fallbacks "default" com o beta server-side-fallback-2026-07-01 (V3)', async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi({ modelo: MODELO_SONNET }) }]);
    await modeloCom(f).responder(pedido({ modelo: MODELO_SONNET }));
    const p = unico(f);
    expect(p.corpo.model).toBe("claude-sonnet-5-5");
    expect(p.corpo.fallbacks).toBe("default");
    expect(p.cabecalhos["anthropic-beta"]).toBe(BETA_TROCA_NO_SERVIDOR);
    expect(BETA_TROCA_NO_SERVIDOR).toBe("server-side-fallback-2026-07-01");
  });

  it("raciocínio descartável (drop_block, V4) só quando o pedido manda, com o beta certo", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(pedido({ descartarRaciocinioInvalido: true }));
    const p = unico(f);
    expect(p.corpo.thinking).toEqual({
      type: "adaptive",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });
    expect(p.cabecalhos["anthropic-beta"]).toBe(BETA_RACIOCINIO_DESCARTAVEL);
    expect(BETA_RACIOCINIO_DESCARTAVEL).toBe("thinking-binding-controls-2026-08-01");

    const g = criarFetchFalso([{ status: 200, corpo: mensagemDaApi({ modelo: MODELO_SONNET }) }]);
    await modeloCom(g).responder(
      pedido({ modelo: MODELO_SONNET, descartarRaciocinioInvalido: true }),
    );
    const betas = unico(g)
      .cabecalhos["anthropic-beta"]?.split(",")
      .map((b) => b.trim());
    expect(betas?.sort()).toEqual([BETA_TROCA_NO_SERVIDOR, BETA_RACIOCINIO_DESCARTAVEL].sort());
  });

  it("as mensagens e os blocos seguem sem mudança (raciocínio e chamadas de ferramenta voltam intactos)", async () => {
    const raciocinio = { type: "thinking", thinking: "", signature: "ASSINATURA-OPACA==" };
    const chamada = { type: "tool_use", id: "toolu_1", name: "ver_servicos", input: {} };
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await modeloCom(f).responder(
      pedido({
        mensagens: [
          { papel: "user", blocos: [{ type: "text", text: "quero cortar" }] },
          { papel: "assistant", blocos: [raciocinio, chamada] },
          {
            papel: "user",
            blocos: [{ type: "tool_result", tool_use_id: "toolu_1", content: "[]" }],
          },
        ],
      }),
    );
    const enviadas = unico(f).corpo.messages as Array<{ role: string; content: unknown }>;
    expect(enviadas.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(enviadas[1]?.content).toEqual([raciocinio, chamada]);
    expect(enviadas[2]?.content).toEqual([
      { type: "tool_result", tool_use_id: "toolu_1", content: "[]" },
    ]);
  });

  it("devolve os blocos como vieram, o uso (com cache por validade) e o modelo que respondeu", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "SIG" },
      { type: "text", text: "Olá, posso ajudar?" },
      { type: "tool_use", id: "toolu_9", name: "ver_servicos", input: {} },
    ];
    const f = criarFetchFalso([
      {
        status: 200,
        corpo: mensagemDaApi({
          content,
          stopReason: "tool_use",
          usage: {
            input_tokens: 120,
            output_tokens: 33,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 300,
            cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 100 },
          },
        }),
      },
    ]);
    const r = await modeloCom(f).responder(pedido());
    expect(r.blocos).toEqual(content);
    expect(r.paradaPor).toBe("tool_use");
    expect(r.modeloQueRespondeu).toBe("claude-haiku-5-5");
    expect(r.uso).toEqual({
      entrada: 120,
      saida: 33,
      cacheLeitura: 5000,
      cacheEscrita5m: 200,
      cacheEscrita1h: 100,
    });
    expect(r.tentativasDescartadas).toBeUndefined();
  });

  it("escrita de cache sem o detalhe por validade conta como a de 5 minutos", async () => {
    const f = criarFetchFalso([
      {
        status: 200,
        corpo: mensagemDaApi({
          usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 700 },
        }),
      },
    ]);
    const r = await modeloCom(f).responder(pedido());
    expect(r.uso.cacheEscrita5m).toBe(700);
    expect(r.uso.cacheEscrita1h).toBe(0);
    expect(r.uso.cacheLeitura).toBe(0);
  });

  it.each([
    ["end_turn", "end_turn"],
    ["tool_use", "tool_use"],
    ["max_tokens", "max_tokens"],
    ["refusal", "refusal"],
    ["pause_turn", "outro"],
    ["stop_sequence", "outro"],
  ] as const)("stop_reason %s vira %s (e recusa de segurança não lança)", async (api, esperado) => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi({ stopReason: api }) }]);
    const r = await modeloCom(f).responder(pedido());
    expect(r.paradaPor).toBe(esperado);
  });

  it("troca no servidor: as tentativas recusadas vêm à parte, cada uma com o seu modelo", async () => {
    const f = criarFetchFalso([
      {
        status: 200,
        corpo: mensagemDaApi({
          modelo: "claude-fable-5",
          usage: {
            input_tokens: 50,
            output_tokens: 20,
            iterations: [
              {
                type: "message",
                model: MODELO_SONNET,
                input_tokens: 40,
                output_tokens: 3,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
                cache_creation: null,
              },
              {
                type: "fallback_message",
                model: "claude-fable-5",
                input_tokens: 50,
                output_tokens: 20,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
                cache_creation: null,
              },
            ],
          },
        }),
      },
    ]);
    const r = await modeloCom(f).responder(pedido({ modelo: MODELO_SONNET }));
    expect(r.modeloQueRespondeu).toBe("claude-fable-5");
    expect(r.uso.entrada).toBe(50);
    expect(r.tentativasDescartadas).toEqual([
      {
        modelo: MODELO_SONNET,
        uso: { entrada: 40, saida: 3, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
      },
    ]);
  });

  it.each([
    [429, "rate_limit_error", "limite_taxa"],
    [401, "authentication_error", "autenticacao"],
    [403, "permission_error", "autenticacao"],
    [400, "invalid_request_error", "requisicao_invalida"],
    [404, "not_found_error", "requisicao_invalida"],
    [500, "api_error", "indisponivel"],
    [503, "api_error", "indisponivel"],
    [529, "overloaded_error", "indisponivel"],
  ] as const)(
    "HTTP %i (%s) vira o código %s, sem a mensagem do provedor",
    async (status, tipo, codigo) => {
      const segredo = "TEXTO-DA-CONVERSA-QUE-NAO-PODE-VAZAR";
      const f = criarFetchFalso([{ status, corpo: erroDaApi(tipo, segredo) }]);
      const erro = await modeloCom(f)
        .responder(pedido())
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(erro).toBeInstanceOf(ErroModelo);
      const e = erro as ErroModelo;
      expect(e.codigo).toBe(codigo);
      expect(e.status).toBe(status);
      expect(e.message).toBe(codigo);
      expect(e.cause).toBeUndefined();
      const tudo = `${e.message} ${e.stack ?? ""} ${JSON.stringify(e)}`;
      expect(tudo).not.toContain(segredo);
      expect(tudo).not.toContain(CHAVE);
    },
  );

  it("tempo esgotado vira tempo_esgotado", async () => {
    const f = criarFetchFalso([{ espera: true }]);
    const erro = await modeloCom(f, { timeoutMs: 30 })
      .responder(pedido())
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(erro).toBeInstanceOf(ErroModelo);
    expect((erro as ErroModelo).codigo).toBe("tempo_esgotado");
  });

  it("falha de conexão vira indisponivel", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const modelo = criarModeloAnthropic({ chave: CHAVE, fetch, maxRetries: 0 });
    const erro = await modelo.responder(pedido()).then(
      () => null,
      (e: unknown) => e,
    );
    expect((erro as ErroModelo).codigo).toBe("indisponivel");
  });

  it("a chave nunca aparece no corpo montado nem no pedido puro", () => {
    const { corpo } = montarPedidoAnthropic(pedido({ modelo: MODELO_SONNET }));
    expect(JSON.stringify(corpo)).not.toContain(CHAVE);
  });
});

// Rodada 2, 4.6 (D61): `estrita` decide o `strict` do corpo; a chave `estrita` nunca vai à API.
describe("D61 ferramenta estrita ou não (rodada 2, 4.6)", () => {
  const definicao = (sobre: Partial<DefinicaoFerramenta>): DefinicaoFerramenta => ({
    name: "ferramenta_de_teste",
    description: "Ferramenta de teste.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    ...sobre,
  });

  it.each<[string, Partial<DefinicaoFerramenta>, boolean]>([
    ["sem estrita", {}, true],
    ["estrita: true", { estrita: true }, true],
    ["estrita: false", { estrita: false }, false],
  ])("%s: o strict no corpo é %s", (_nome, sobre, esperado) => {
    const { corpo } = montarPedidoAnthropic(pedido({ ferramentas: [definicao(sobre)] }));
    const tools = corpo.tools as unknown as Array<Record<string, unknown>>;
    expect(tools[0]?.strict).toBe(esperado);
  });

  it("as chaves de cada ferramenta no corpo são exatamente name, description, input_schema e strict", () => {
    for (const sobre of [{}, { estrita: true }, { estrita: false }]) {
      const { corpo } = montarPedidoAnthropic(pedido({ ferramentas: [definicao(sobre)] }));
      const tools = corpo.tools as unknown as Array<Record<string, unknown>>;
      expect(Object.keys(tools[0] ?? {}).sort()).toEqual([
        "description",
        "input_schema",
        "name",
        "strict",
      ]);
    }
  });

  it("nenhuma definição da secretária de clientes tem a chave estrita, e são no máximo MAX_FERRAMENTAS_ESTRITAS", () => {
    expect(DEFINICOES_FERRAMENTAS.some((d) => "estrita" in d)).toBe(false);
    expect(DEFINICOES_FERRAMENTAS.length).toBeLessThanOrEqual(MAX_FERRAMENTAS_ESTRITAS);
  });
});
