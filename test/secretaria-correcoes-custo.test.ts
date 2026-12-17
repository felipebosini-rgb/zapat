import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { custoNanoUsd, custoPiorCasoNanoUsd, MODELO_SONNET } from "../src/secretaria/precos.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { montarMundoDoLaco } from "./ajudantes/laco.ts";
import { texto } from "./ajudantes/modelo-falso.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

// Correções da revisão de segurança (fatia 1.5a-B): o custo de uma chamada nunca é zero.
// O `custoNanoUsd` falha de propósito quando a entrada informada é 777 (contagem "impossível").

vi.mock("../src/secretaria/precos.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/secretaria/precos.ts")>();
  return {
    ...original,
    custoNanoUsd: (modelo: string, uso: { entrada: number }) => {
      if (uso.entrada === 777) {
        throw new RangeError("contagem de tokens inválida");
      }
      return original.custoNanoUsd(modelo, uso as never);
    },
  };
});

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const uso = (entrada: number) => ({
  entrada,
  saida: 100,
  cacheLeitura: 0,
  cacheEscrita5m: 0,
  cacheEscrita1h: 0,
});

async function chamadasDe(w: Awaited<ReturnType<typeof montarMundoDoLaco>>) {
  const conversa = await w.conversa();
  return (await s.conversas.custoDaConversa(w.m.empresa, conversa.id))?.chamadas ?? [];
}

describe("M9: custo da chamada", () => {
  it("o modelo que respondeu fora da tabela é cobrado no preço mais caro, com aviso só com o código", async () => {
    const w = await montarMundoDoLaco(a, s, [
      texto("Olá!", { modeloQueRespondeu: "modelo-que-nao-existe", uso: uso(1000) }),
    ]);
    await w.enviar("oi");
    const [chamada] = await chamadasDe(w);
    // O mais caro da tabela é o Sonnet: 1000 x 2.000 + 100 x 10.000 nano-dólar.
    expect(chamada?.custoNanoUsd).toBe(custoNanoUsd(MODELO_SONNET, uso(1000)));
    expect(chamada?.custoNanoUsd).toBe(3_000_000n);
    const avisos = w.logs.filter((l) => l.msg.includes("fora da tabela de preços"));
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.nivel).toBe("warn");
    expect(avisos[0]?.campos).toEqual({
      empresaId: w.m.empresa,
      conversaId: (await w.conversa()).id,
      codigo: "modelo_sem_preco",
    });
    expect(JSON.stringify(w.logs)).not.toContain("modelo-que-nao-existe");
  });

  it("erro no cálculo cobra o pior caso (saída máxima no preço mais caro), nunca zero", async () => {
    const w = await montarMundoDoLaco(a, s, [texto("Olá!", { uso: uso(777) })]);
    await w.enviar("oi");
    const [chamada] = await chamadasDe(w);
    expect(chamada?.custoNanoUsd).toBe(custoPiorCasoNanoUsd(uso(777), w.config.maxTokens));
    expect(chamada?.custoNanoUsd).toBeGreaterThan(0n);
    // 777 x 2.000 + max(100, maxTokens) x 10.000
    expect(chamada?.custoNanoUsd).toBe(
      777n * 2000n + BigInt(Math.max(100, w.config.maxTokens)) * 10_000n,
    );
    const erros = w.logs.filter((l) => l.msg.startsWith("custo da chamada não calculado"));
    expect(erros).toHaveLength(1);
    expect(Object.keys(erros[0]?.campos ?? {}).sort()).toEqual(["conversaId", "empresaId", "tipo"]);
  });

  it("o custo normal segue igual (o mock só falha na entrada 777)", async () => {
    const w = await montarMundoDoLaco(a, s, [texto("Olá!", { uso: uso(1000) })]);
    await w.enviar("oi");
    const [chamada] = await chamadasDe(w);
    // Haiku: 1000 x 100 + 100 x 500.
    expect(chamada?.custoNanoUsd).toBe(150_000n);
  });
});
