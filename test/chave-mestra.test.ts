import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ConfigInvalidaError } from "../src/config.ts";
import { type EmpresaId, parseEmpresaId } from "../src/dominio/empresa-id.ts";
import { lerProvedorChaveMestra, provedorDoAmbiente } from "../src/seguranca/chave-mestra.ts";
import { ErroCifra } from "../src/seguranca/cifra.ts";

const EMPRESA_A: EmpresaId = parseEmpresaId("0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b");
const EMPRESA_B: EmpresaId = parseEmpresaId("0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2c");

const nova = (): string => randomBytes(32).toString("base64");

describe("K6. chave mestra do ambiente", () => {
  it("aceita base64 padrão de 32 bytes e informa um mestra_id que não contém a chave", () => {
    const chave = randomBytes(32);
    const provedor = provedorDoAmbiente({ CHAVE_MESTRA: chave.toString("base64") });
    expect(provedor.idAtual).toMatch(/^env:[0-9a-f]{16}$/);
    for (const forma of [
      chave.toString("hex"),
      chave.toString("base64"),
      chave.toString("base64url"),
      chave.toString("hex").slice(0, 16),
    ]) {
      expect(provedor.idAtual).not.toContain(forma);
    }
    // O id é estável para a mesma chave e muda com a chave.
    expect(provedorDoAmbiente({ CHAVE_MESTRA: chave.toString("base64") }).idAtual).toBe(
      provedor.idAtual,
    );
    expect(provedorDoAmbiente({ CHAVE_MESTRA: nova() }).idAtual).not.toBe(provedor.idAtual);
  });

  it("o mestra_id cabe na restrição do banco", () => {
    expect(provedorDoAmbiente({ CHAVE_MESTRA: nova() }).idAtual).toMatch(
      /^[A-Za-z0-9:._-]{1,255}$/,
    );
  });

  it("recusa chave ausente, vazia ou só espaços, citando só o nome da variável", () => {
    for (const env of [{}, { CHAVE_MESTRA: "" }, { CHAVE_MESTRA: "   " }]) {
      expect(() => provedorDoAmbiente(env)).toThrow(ConfigInvalidaError);
      expect(() => provedorDoAmbiente(env)).toThrow(/CHAVE_MESTRA/);
    }
    expect(() => lerProvedorChaveMestra({})).toThrow(/CHAVE_MESTRA/);
  });

  it("recusa base64 ruim e tamanhos diferentes de 32 bytes, sem repetir o valor", () => {
    const ruins = [
      "isto não é base64!!",
      "====",
      randomBytes(31).toString("base64"),
      randomBytes(33).toString("base64"),
      randomBytes(16).toString("base64"),
      randomBytes(64).toString("base64"),
      `${randomBytes(32).toString("base64url")}x`, // 1 caractere a mais
      randomBytes(32).toString("hex"), // 64 caracteres hex: decodifica para outro tamanho
      // base64url (com - ou _) não é base64 padrão; força caracteres do alfabeto url.
      Buffer.from(Array.from({ length: 32 }, () => 0xfb)).toString("base64url"),
      // sem o preenchimento "="
      randomBytes(32).toString("base64").replace(/=+$/, ""),
      // espaço no meio
      `${nova().slice(0, 10)} ${nova().slice(10)}`,
    ];
    for (const ruim of ruins) {
      let mensagem = "";
      try {
        provedorDoAmbiente({ CHAVE_MESTRA: ruim });
      } catch (erro) {
        expect(erro).toBeInstanceOf(ConfigInvalidaError);
        mensagem = (erro as Error).message;
      }
      expect(mensagem, `deveria recusar ${ruim.slice(0, 6)}...`).toMatch(/CHAVE_MESTRA/);
      expect(mensagem).not.toContain(ruim);
    }
  });

  it("aceita espaços nas pontas (arquivo .env) e a chave anterior opcional", () => {
    const a = nova();
    const b = nova();
    expect(provedorDoAmbiente({ CHAVE_MESTRA: ` ${a}\n` }).idAtual).toBe(
      provedorDoAmbiente({ CHAVE_MESTRA: a }).idAtual,
    );
    expect(() => provedorDoAmbiente({ CHAVE_MESTRA: a, CHAVE_MESTRA_ANTERIOR: b })).not.toThrow();
    expect(() => provedorDoAmbiente({ CHAVE_MESTRA: a, CHAVE_MESTRA_ANTERIOR: "" })).not.toThrow();
  });

  it("recusa chave anterior igual à atual ou inválida", () => {
    const a = nova();
    expect(() => provedorDoAmbiente({ CHAVE_MESTRA: a, CHAVE_MESTRA_ANTERIOR: a })).toThrow(
      /CHAVE_MESTRA_ANTERIOR/,
    );
    expect(() => provedorDoAmbiente({ CHAVE_MESTRA: a, CHAVE_MESTRA_ANTERIOR: ` ${a} ` })).toThrow(
      /CHAVE_MESTRA_ANTERIOR/,
    );
    for (const ruim of [
      "xx",
      randomBytes(31).toString("base64"),
      randomBytes(33).toString("base64"),
    ]) {
      expect(() => provedorDoAmbiente({ CHAVE_MESTRA: a, CHAVE_MESTRA_ANTERIOR: ruim })).toThrow(
        /CHAVE_MESTRA_ANTERIOR/,
      );
    }
  });

  it("embrulha e desembrulha a DEK; cada embrulho é diferente", async () => {
    const provedor = provedorDoAmbiente({ CHAVE_MESTRA: nova() });
    const dek = randomBytes(32);
    const ctx = { empresaId: EMPRESA_A, versao: 1 };
    const e1 = await provedor.embrulhar(dek, ctx);
    const e2 = await provedor.embrulhar(dek, ctx);
    expect(e1.mestraId).toBe(provedor.idAtual);
    expect(e1.cifrada.length).toBe(60); // nonce 12 + DEK 32 + tag 16
    expect(e1.cifrada.equals(e2.cifrada)).toBe(false);
    expect(e1.cifrada.includes(dek)).toBe(false);
    expect((await provedor.desembrulhar(e1.cifrada, e1.mestraId, ctx)).equals(dek)).toBe(true);
  });

  it("o AAD da DEK amarra empresa e versão; adulterar falha com autenticacao_falhou", async () => {
    const provedor = provedorDoAmbiente({ CHAVE_MESTRA: nova() });
    const dek = randomBytes(32);
    const { cifrada, mestraId } = await provedor.embrulhar(dek, {
      empresaId: EMPRESA_A,
      versao: 1,
    });
    await expect(
      provedor.desembrulhar(cifrada, mestraId, { empresaId: EMPRESA_B, versao: 1 }),
    ).rejects.toMatchObject({ codigo: "autenticacao_falhou" });
    await expect(
      provedor.desembrulhar(cifrada, mestraId, { empresaId: EMPRESA_A, versao: 2 }),
    ).rejects.toMatchObject({ codigo: "autenticacao_falhou" });
    for (let i = 0; i < cifrada.length; i++) {
      const adulterada = Buffer.from(cifrada);
      adulterada[i] = (adulterada[i] ?? 0) ^ 0x01;
      await expect(
        provedor.desembrulhar(adulterada, mestraId, { empresaId: EMPRESA_A, versao: 1 }),
      ).rejects.toBeInstanceOf(ErroCifra);
    }
    await expect(
      provedor.desembrulhar(cifrada.subarray(0, 59), mestraId, { empresaId: EMPRESA_A, versao: 1 }),
    ).rejects.toMatchObject({ codigo: "formato_invalido" });
  });

  it("outra chave mestra não desembrulha; mestra_id desconhecido é chave_mestra_desconhecida", async () => {
    const a = nova();
    const b = nova();
    const soA = provedorDoAmbiente({ CHAVE_MESTRA: a });
    const soB = provedorDoAmbiente({ CHAVE_MESTRA: b });
    const ctx = { empresaId: EMPRESA_A, versao: 1 };
    const { cifrada, mestraId } = await soA.embrulhar(randomBytes(32), ctx);
    await expect(soB.desembrulhar(cifrada, mestraId, ctx)).rejects.toMatchObject({
      codigo: "chave_mestra_desconhecida",
    });
    // Mesmo se alguém reescrever o mestra_id para o da outra chave, a autenticação falha.
    await expect(soB.desembrulhar(cifrada, soB.idAtual, ctx)).rejects.toMatchObject({
      codigo: "autenticacao_falhou",
    });
  });

  it("a chave anterior só desembrulha: embrulha sempre com a atual", async () => {
    const a = nova();
    const b = nova();
    const antiga = provedorDoAmbiente({ CHAVE_MESTRA: a });
    const ctx = { empresaId: EMPRESA_A, versao: 1 };
    const dek = randomBytes(32);
    const velho = await antiga.embrulhar(dek, ctx);
    const rotacionada = provedorDoAmbiente({ CHAVE_MESTRA: b, CHAVE_MESTRA_ANTERIOR: a });
    expect(rotacionada.idAtual).not.toBe(antiga.idAtual);
    expect((await rotacionada.desembrulhar(velho.cifrada, velho.mestraId, ctx)).equals(dek)).toBe(
      true,
    );
    const novo = await rotacionada.embrulhar(dek, ctx);
    expect(novo.mestraId).toBe(rotacionada.idAtual);
  });

  it("recusa DEK que não tem 32 bytes", async () => {
    const provedor = provedorDoAmbiente({ CHAVE_MESTRA: nova() });
    await expect(
      provedor.embrulhar(randomBytes(31), { empresaId: EMPRESA_A, versao: 1 }),
    ).rejects.toMatchObject({ codigo: "formato_invalido" });
  });
});
