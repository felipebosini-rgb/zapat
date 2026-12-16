import { describe, expect, it } from "vitest";
import { ConfigInvalidaError, lerConfig } from "../src/config.ts";

const URL_OK = "postgres://zapat_app:segredo@localhost:5432/zapat";

describe("lerConfig", () => {
  it("falha se DATABASE_URL_APP faltar", () => {
    expect(() => lerConfig({})).toThrow(ConfigInvalidaError);
    expect(() => lerConfig({ DATABASE_URL_APP: "  " })).toThrow(/DATABASE_URL_APP/);
  });

  it("falha com URL inválida ou protocolo errado, sem vazar a URL", () => {
    expect(() => lerConfig({ DATABASE_URL_APP: "isso não é url" })).toThrow(ConfigInvalidaError);
    try {
      lerConfig({ DATABASE_URL_APP: "mysql://u:segredo@h/db" });
      expect.unreachable();
    } catch (erro) {
      expect(String(erro)).not.toContain("segredo");
    }
  });

  it("lê a URL e usa pool 10 por padrão", () => {
    expect(lerConfig({ DATABASE_URL_APP: URL_OK })).toEqual({
      databaseUrlApp: URL_OK,
      dbPoolMax: 10,
    });
  });

  it("valida DB_POOL_MAX", () => {
    expect(lerConfig({ DATABASE_URL_APP: URL_OK, DB_POOL_MAX: "3" }).dbPoolMax).toBe(3);
    for (const ruim of ["0", "abc", "1.5", "1000"]) {
      expect(() => lerConfig({ DATABASE_URL_APP: URL_OK, DB_POOL_MAX: ruim })).toThrow(
        ConfigInvalidaError,
      );
    }
  });
});
