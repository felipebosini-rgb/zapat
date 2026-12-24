import { describe, expect, it, vi } from "vitest";
import { criarRespostas } from "../src/db/respostas.ts";
import { criarSecretaria } from "../src/secretaria/canal.ts";
import { criarLaco } from "../src/secretaria/laco.ts";

/**
 * Correção 3A, C1 (revisão 1, achado 4): sem `conversas` e `agenda` injetadas (o caminho de produção),
 * `criarSecretaria` monta as respostas do negócio e as entrega ao laço. Teste de montagem: o laço é
 * espiado e os módulos do banco ficam trocados por fantasmas, então nenhuma consulta roda.
 */
vi.mock("../src/db/respostas.ts", async (importarOriginal) => ({
  ...(await importarOriginal<typeof import("../src/db/respostas.ts")>()),
  criarRespostas: vi.fn(() => ({ marca: "respostas de produção" })),
}));

vi.mock("../src/db/chaves.ts", async (importarOriginal) => ({
  ...(await importarOriginal<typeof import("../src/db/chaves.ts")>()),
  obterCofre: vi.fn(() => ({ marca: "cofre de teste" })),
}));

vi.mock("../src/secretaria/laco.ts", async (importarOriginal) => ({
  ...(await importarOriginal<typeof import("../src/secretaria/laco.ts")>()),
  criarLaco: vi.fn(() => ({
    receber: async () => ({ situacao: "respondida", conversaId: "", respostas: [] }),
  })),
}));

describe("RC-canal correção 3A: criarSecretaria em produção monta as respostas do negócio", () => {
  it("sem conversas e agenda injetadas, o laço recebe o módulo de respostas de produção", () => {
    criarSecretaria({
      modelo: {} as never,
      saida: { entregar: async () => {} },
      config: {} as never,
      configEmpresa: {} as never,
      situacao: {} as never,
    } as never);

    const montado = vi.mocked(criarRespostas).mock.results.at(-1)?.value;
    expect(montado).toEqual({ marca: "respostas de produção" });
    const opcoesDoLaco = vi.mocked(criarLaco).mock.calls.at(-1)?.[0];
    expect(opcoesDoLaco?.respostas).toBe(montado);
  });
});
