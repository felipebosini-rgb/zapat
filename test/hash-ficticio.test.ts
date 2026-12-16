import { hash, verify } from "@node-rs/argon2";
import { describe, expect, it, vi } from "vitest";
import { verificarSenha } from "../src/seguranca/senha-hash.ts";
import { criarServidorDeTeste } from "./ajudantes/web.ts";

// Espiões no hash e no verify do Argon2. Arquivo próprio: o hash fictício vale por processo (por
// arquivo de teste), então aqui ninguém o gerou antes de criarServidor.
vi.mock("@node-rs/argon2", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@node-rs/argon2")>();
  return { ...original, hash: vi.fn(original.hash), verify: vi.fn(original.verify) };
});

describe("S7: o hash fictício é gerado na subida do servidor", () => {
  it("criarServidor gera o hash fictício; o login de e-mail inexistente só confere, não gera hash", async () => {
    expect(vi.mocked(hash)).not.toHaveBeenCalled();
    const s = await criarServidorDeTeste();
    try {
      // Já na subida (antes de qualquer pedido).
      expect(vi.mocked(hash)).toHaveBeenCalledTimes(1);

      // Conta inexistente: confere contra o fictício (verify roda uma vez), sem gerar outro hash.
      expect(await verificarSenha(null, "qualquer-senha-1")).toBe(false);
      expect(vi.mocked(verify)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(hash)).toHaveBeenCalledTimes(1);

      // Um segundo servidor no mesmo processo reaproveita o mesmo hash.
      const outro = await criarServidorDeTeste();
      await outro.fechar();
      expect(vi.mocked(hash)).toHaveBeenCalledTimes(1);
    } finally {
      await s.fechar();
    }
  });
});
