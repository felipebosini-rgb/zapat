import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizarIp } from "../src/seguranca/ip.ts";
import { abrirDono } from "./ajudantes/banco.ts";

const VALIDOS = [
  "127.0.0.1",
  "203.0.113.7",
  "10.0.0.1",
  "::1",
  "2001:db8::1",
  "2001:DB8:0:0:0:0:0:1",
  "::ffff:192.0.2.1",
  "  198.51.100.9  ",
];

const INVALIDOS: unknown[] = [
  undefined,
  null,
  42,
  "",
  "   ",
  "lixo",
  "999.999.999.999",
  "1.2.3.4.5",
  "1.2.3",
  "fe80::1%eth0",
  "::g",
  "1.2.3.4, 5.6.7.8",
  "1.2.3.4:80",
  "<script>alert(1)</script>",
  "' OR 1=1 --",
  `${"1".repeat(60)}`,
  "2001:db8::1/64",
];

describe("S1: normalizarIp", () => {
  let dono: pg.Client;
  beforeAll(async () => {
    dono = await abrirDono();
  });
  afterAll(async () => {
    await dono.end();
  });

  it("aceita IPv4 e IPv6 e tudo o que devolve o PostgreSQL aceita como inet", async () => {
    for (const v of VALIDOS) {
      const ip = normalizarIp(v);
      expect(ip, String(v)).not.toBeNull();
      await expect(dono.query("SELECT $1::inet", [ip]), String(v)).resolves.toBeTruthy();
    }
  });

  it("trata como ausente (null) tudo o que não é IP, em vez de deixar o PostgreSQL dar erro", async () => {
    for (const v of INVALIDOS) {
      expect(normalizarIp(v), JSON.stringify(v)).toBeNull();
    }
  });
});
