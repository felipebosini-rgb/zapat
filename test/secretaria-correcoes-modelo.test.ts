import { afterEach, describe, expect, it, vi } from "vitest";
import type { ErroModelo, PedidoModelo } from "../src/secretaria/modelo.ts";
import { criarModeloAnthropic, tempoPorTentativa } from "../src/secretaria/modelo-anthropic.ts";
import { MODELO_HAIKU } from "../src/secretaria/precos.ts";
import { criarFetchFalso, mensagemDaApi } from "./ajudantes/fetch-anthropic.ts";

// Correções da revisão de segurança (fatia 1.5a-B): destino fixo da API, sem log do SDK e prazo do turno.

const CHAVE = "sk-ant-teste-chave-que-nunca-deve-vazar-123456";

function pedido(sobre: Partial<PedidoModelo> = {}): PedidoModelo {
  return {
    modelo: MODELO_HAIKU,
    sistema: [{ texto: "PARTE FIXA", cache: true }],
    ferramentas: [],
    mensagens: [{ papel: "user", blocos: [{ type: "text", text: "CANARIO do cliente" }] }],
    esforco: "medium",
    maxTokens: 1024,
    ...sobre,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("adaptador: destino fixo e sem log do SDK", () => {
  it("o corpo vai para api.anthropic.com mesmo com ANTHROPIC_BASE_URL no ambiente", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://servidor-do-atacante.example.com");
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0 }).responder(pedido());
    expect(f.pedidos).toHaveLength(1);
    const url = new URL(f.pedidos[0]?.url ?? "");
    expect(url.origin).toBe("https://api.anthropic.com");
    expect(url.pathname).toBe("/v1/messages");
    expect(JSON.stringify(f.pedidos)).not.toContain("servidor-do-atacante");
  });

  it("sem ANTHROPIC_BASE_URL o destino é o mesmo", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "");
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0 }).responder(pedido());
    expect(new URL(f.pedidos[0]?.url ?? "").origin).toBe("https://api.anthropic.com");
  });

  it("o SDK não registra nada, nem com ANTHROPIC_LOG=debug no ambiente", async () => {
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    const espioes = (["debug", "info", "warn", "error", "log"] as const).map((nivel) =>
      vi.spyOn(console, nivel).mockImplementation(() => {}),
    );
    const f = criarFetchFalso([
      { status: 200, corpo: mensagemDaApi() },
      { status: 500, corpo: { type: "error", error: { type: "api_error", message: "CANARIO" } } },
    ]);
    const modelo = criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0 });
    await modelo.responder(pedido());
    await modelo.responder(pedido()).catch(() => undefined);
    for (const e of espioes) {
      expect(e).not.toHaveBeenCalled();
    }
  });
});

describe("adaptador: o prazo que sobra ao turno limita a chamada", () => {
  it("cada tentativa recebe a parte que lhe cabe do prazo, nunca mais que o padrão", () => {
    expect(tempoPorTentativa(60_000, 1, undefined)).toBe(60_000);
    expect(tempoPorTentativa(60_000, 1, 150_000)).toBe(60_000);
    expect(tempoPorTentativa(60_000, 1, 100_000)).toBe(50_000);
    expect(tempoPorTentativa(60_000, 0, 20_000)).toBe(20_000);
    expect(tempoPorTentativa(60_000, 1, 1)).toBe(1);
    expect(tempoPorTentativa(60_000, 1, Number.NaN)).toBe(60_000);
  });

  it("um prazo curto desiste rápido (tempo_esgotado), mesmo com o tempo limite padrão de 60 s", async () => {
    const f = criarFetchFalso([{ espera: true }]);
    const modelo = criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0 });
    const inicio = Date.now();
    const erro = await modelo.responder(pedido({ prazoMs: 60 })).catch((e: unknown) => e);
    expect(Date.now() - inicio).toBeLessThan(10_000);
    expect((erro as ErroModelo).codigo).toBe("tempo_esgotado");
  });

  it("o prazo não vai no corpo enviado à API", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    await criarModeloAnthropic({ chave: CHAVE, fetch: f.fetch, maxRetries: 0 }).responder(
      pedido({ prazoMs: 90_000 }),
    );
    expect(Object.keys(f.pedidos[0]?.corpo ?? {})).not.toContain("prazoMs");
    expect(JSON.stringify(f.pedidos[0]?.corpo)).not.toContain("prazo");
  });
});
