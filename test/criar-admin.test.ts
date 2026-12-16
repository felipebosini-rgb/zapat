import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { precisaRehash } from "../src/seguranca/senha-hash.ts";
import { rodarCriarAdmin, varrerBancoTodo } from "./ajudantes/acesso.ts";
import { abrirDono, reiniciarDados } from "./ajudantes/banco.ts";

let dono: pg.Client;
beforeAll(async () => {
  dono = await abrirDono();
});
afterAll(async () => {
  await dono.end();
});
beforeEach(async () => {
  await reiniciarDados(dono);
});

const contas = async () =>
  (
    await dono.query<{
      email: string;
      nome: string;
      papel: string;
      senha_hash: string;
      empresa_id: string | null;
    }>("SELECT email, nome, papel, senha_hash, empresa_id FROM plataforma.contas")
  ).rows;

describe("pnpm admin:criar (scripts/criar-admin.ts)", () => {
  it("grava a conta admin com hash Argon2id; a senha não aparece em lugar nenhum", async () => {
    const senha = "Girassol-Roxo-Lago-93";
    const r = await rodarCriarAdmin(["  Admin@Axiordos.TEST ", "Ana Admin", senha, senha]);
    expect(r.codigo).toBe(0);
    expect(r.saida).toContain("Administrador criado: admin@axiordos.test");
    expect(r.saida + r.erro).not.toContain(senha);

    const linhas = await contas();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      email: "admin@axiordos.test",
      nome: "Ana Admin",
      papel: "admin_axiordos",
      empresa_id: null,
    });
    expect(linhas[0]?.senha_hash.startsWith("$argon2id$")).toBe(true);
    expect(precisaRehash(linhas[0]?.senha_hash ?? "")).toBe(false);
    expect(await varrerBancoTodo(dono, senha, [])).toEqual([]);
    const { rows } = await dono.query(
      "SELECT 1 FROM plataforma.eventos_acesso WHERE tipo = 'admin_criado'",
    );
    expect(rows).toHaveLength(1);
  });

  it.each([
    ["senha comum", ["a@x.test", "Ana", "12345678", "12345678"], "muito comum"],
    ["senha curta", ["a@x.test", "Ana", "Ab1!xyz", "Ab1!xyz"], "pelo menos 8"],
    [
      "senhas diferentes",
      ["a@x.test", "Ana", "Girassol-Roxo-Lago-93", "Outra-Coisa-Boa-11"],
      "não são iguais",
    ],
    [
      "e-mail ruim",
      ["sem-arroba", "Ana", "Girassol-Roxo-Lago-93", "Girassol-Roxo-Lago-93"],
      "e-mail não parece",
    ],
    [
      "nome em branco",
      ["a@x.test", "   ", "Girassol-Roxo-Lago-93", "Girassol-Roxo-Lago-93"],
      "Informe um nome",
    ],
  ])("recusa %s e não grava nada", async (_nome, linhas, trecho) => {
    const r = await rodarCriarAdmin(linhas);
    expect(r.codigo).toBe(1);
    expect(r.erro).toContain(trecho);
    expect(await contas()).toHaveLength(0);
  });

  it("e-mail que já existe: recusa com mensagem clara", async () => {
    const senha = "Girassol-Roxo-Lago-93";
    expect((await rodarCriarAdmin(["a@x.test", "Ana", senha, senha])).codigo).toBe(0);
    const r = await rodarCriarAdmin(["A@X.test", "Outra", senha, senha]);
    expect(r.codigo).toBe(1);
    expect(r.erro).toContain("Já existe uma conta com este e-mail.");
    expect(await contas()).toHaveLength(1);
  });

  it("entrada que acaba antes do fim: erro claro, nada gravado", async () => {
    const r = await rodarCriarAdmin(["a@x.test"]);
    expect(r.codigo).toBe(1);
    expect(await contas()).toHaveLength(0);
  });
});
