import { describe, expect, it, vi } from "vitest";
import {
  SENHA_MAXIMO,
  SENHA_MINIMO,
  senhaParaConferir,
  validarSenha,
} from "../src/dominio/senha.ts";
import {
  hashSenha,
  PARAMETROS_ARGON2,
  precisaRehash,
  verificarSenha,
} from "../src/seguranca/senha-hash.ts";
import { ehSenhaComum, SENHAS_COMUNS } from "../src/seguranca/senhas-comuns.ts";

describe("R9.1: hash Argon2id", () => {
  it("gera $argon2id com parâmetros >= mínimo e sem a senha", async () => {
    const senha = "uma frase longa e incomum 7391";
    const h = await hashSenha(senha);
    expect(h.startsWith("$argon2id$v=19$")).toBe(true);
    const m = /\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(h);
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(19456);
    expect(Number(m?.[2])).toBeGreaterThanOrEqual(2);
    expect(Number(m?.[3])).toBeGreaterThanOrEqual(1);
    expect(h).not.toContain(senha);
    expect(h).not.toContain(Buffer.from(senha).toString("base64"));
  });

  it("tem sal aleatório: o mesmo texto dá hashes diferentes", async () => {
    expect(await hashSenha("mesma senha incomum 55")).not.toBe(
      await hashSenha("mesma senha incomum 55"),
    );
  });

  it("verifica certo e errado; hash inválido dá false sem lançar", async () => {
    const h = await hashSenha("correta e incomum 4821");
    expect(await verificarSenha(h, "correta e incomum 4821")).toBe(true);
    expect(await verificarSenha(h, "errada")).toBe(false);
    expect(await verificarSenha("lixo", "qualquer")).toBe(false);
  });

  it("normaliza NFKC no hash e na conferência", async () => {
    const h = await hashSenha("ｓｅｎｈａ incomum 9917");
    expect(await verificarSenha(h, "senha incomum 9917")).toBe(true);
  });

  it("hash nulo (conta inexistente) confere contra o fictício e dá sempre false", async () => {
    expect(await verificarSenha(null, "qualquer coisa")).toBe(false);
    expect(await verificarSenha(undefined, "")).toBe(false);
  });

  it("verificação para conta inexistente chama verify (tempo igual)", async () => {
    vi.resetModules();
    const verify = vi.fn(async () => true);
    vi.doMock("@node-rs/argon2", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@node-rs/argon2")>()),
      verify,
    }));
    const modulo = await import("../src/seguranca/senha-hash.ts");
    expect(await modulo.verificarSenha(null, "x")).toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
    vi.doUnmock("@node-rs/argon2");
    vi.resetModules();
  });
});

describe("R9.5: rehash quando os parâmetros mudam", () => {
  it("hash atual não precisa de rehash", async () => {
    expect(precisaRehash(await hashSenha("senha atual incomum 123"))).toBe(false);
  });

  it("hash com parâmetros diferentes, outro algoritmo ou ilegível precisa", async () => {
    const { hash } = await import("@node-rs/argon2");
    const fraco = await hash("x senha incomum", { memoryCost: 8192, timeCost: 1, parallelism: 1 });
    expect(precisaRehash(fraco)).toBe(true);
    const mais = await hash("x senha incomum", {
      memoryCost: PARAMETROS_ARGON2.memoryCost,
      timeCost: PARAMETROS_ARGON2.timeCost + 1,
      parallelism: 1,
    });
    expect(precisaRehash(mais)).toBe(true);
    const argon2i = await hash("x senha incomum", { algorithm: 1 });
    expect(precisaRehash(argon2i)).toBe(true);
    expect(precisaRehash("texto qualquer")).toBe(true);
  });
});

describe("R9.6: política de senha", () => {
  it("recusa menos de 8 caracteres", () => {
    expect(validarSenha("Ab1!xyz")).toMatchObject({ ok: false, motivo: "curta" });
    expect(validarSenha("")).toMatchObject({ ok: false, motivo: "curta" });
    expect(validarSenha(undefined)).toMatchObject({ ok: false, motivo: "curta" });
  });

  it("aceita exatamente 8 e 128; recusa 129", () => {
    expect(validarSenha("kz9#Qm2v").ok).toBe(true);
    const de128 = `kz9#${"Qm2v".repeat(31)}`;
    expect(Array.from(de128)).toHaveLength(SENHA_MAXIMO);
    expect(validarSenha(de128).ok).toBe(true);
    expect(validarSenha(`${de128}a`)).toMatchObject({ ok: false, motivo: "longa" });
  });

  it("conta caracteres e não bytes (emoji conta 1)", () => {
    expect(validarSenha("😀😁😂🤣😃😄😅😆").ok).toBe(true);
    expect(validarSenha("😀".repeat(7))).toMatchObject({ ok: false, motivo: "curta" });
  });

  it("recusa senhas comuns, sem diferenciar maiúsculas", () => {
    for (const comum of [
      "12345678",
      "senha123",
      "SENHA123",
      "Brasil123",
      "Password1",
      "qwertyuiop",
      "aaaaaaaa",
      "Flamengo1",
    ]) {
      expect(validarSenha(comum), comum).toMatchObject({ ok: false, motivo: "comum" });
    }
  });

  it("a comparação usa NFKC (variações de largura total também são recusadas)", () => {
    expect(validarSenha("１２３４５６７８")).toMatchObject({ ok: false, motivo: "comum" });
  });

  it("devolve a senha normalizada quando aceita; espaços fazem parte", () => {
    expect(validarSenha("  cavalo bateria grampo ")).toEqual({
      ok: true,
      senha: "  cavalo bateria grampo ",
    });
  });

  it("lista embutida tem pelo menos mil entradas, todas minúsculas e com 8+ caracteres", () => {
    expect(SENHAS_COMUNS.size).toBeGreaterThanOrEqual(1000);
    for (const s of SENHAS_COMUNS) {
      expect(s).toBe(s.toLowerCase());
      expect(s.length).toBeGreaterThanOrEqual(SENHA_MINIMO);
    }
    expect(ehSenhaComum("frase longa e incomum 8841")).toBe(false);
  });

  it("senhaParaConferir (login) normaliza, não aplica lista e limita o tamanho", () => {
    expect(senhaParaConferir("senha123")).toBe("senha123");
    expect(senhaParaConferir("")).toBeNull();
    expect(senhaParaConferir("a".repeat(SENHA_MAXIMO + 1))).toBeNull();
    expect(senhaParaConferir(42)).toBeNull();
  });
});
