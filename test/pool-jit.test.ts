import { afterAll, describe, expect, it } from "vitest";
import { criarPool } from "../src/db/pool.ts";
import { urlAppTeste } from "./ajudantes/banco.ts";

/** O pool do app abre toda conexão com JIT desligado (a grade do link custava ~600 ms com JIT). */
describe("pool do app: JIT", () => {
  const pool = criarPool(urlAppTeste(), 2);
  afterAll(() => pool.end());

  it("a conexão do pool tem jit = off", async () => {
    const { rows } = await pool.query<{ jit: string }>("SHOW jit");
    expect(rows[0]?.jit).toBe("off");
  });
});
