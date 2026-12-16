import { describe, expect, it, vi } from "vitest";
import type { Plataforma } from "../src/db/plataforma.ts";
import {
  chaveDoIp,
  criarLimiteIp,
  JANELA_MS,
  LIMITE_PEDIDOS,
  MAX_CHAVES,
} from "../src/web/limite-ip.ts";
import { configDeTeste, criarServidorDeTeste, obter } from "./ajudantes/web.ts";

/** Limite por IP do link público (D4: 60 pedidos a cada 5 minutos; IPv6 por /64). Sem banco. */

describe("chaveDoIp", () => {
  it("IPv4 conta pelo endereço; IPv6 pelos primeiros 64 bits", () => {
    expect(chaveDoIp("203.0.113.7")).toBe("203.0.113.7");
    expect(chaveDoIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(chaveDoIp("2001:db8:1:2:1::1")).toBe("2001:db8:1:2::/64");
    expect(chaveDoIp("2001:DB8:1:2::")).toBe("2001:db8:1:2::/64");
    expect(chaveDoIp("2001:0db8:0001:0002:0000:0000:0000:0001")).toBe("2001:db8:1:2::/64");
    expect(chaveDoIp("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(chaveDoIp("::1")).toBe("0:0:0:0::/64");
    expect(chaveDoIp("::")).toBe("0:0:0:0::/64");
    // Outro /64 é outra chave.
    expect(chaveDoIp("2001:db8:1:3::1")).not.toBe(chaveDoIp("2001:db8:1:2::1"));
  });

  it("IPv4 mapeado em IPv6 conta como o IPv4", () => {
    expect(chaveDoIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(chaveDoIp("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });

  it("IP ausente ou inválido cai numa chave única", () => {
    for (const ruim of [undefined, null, "", "lixo", "1.2.3", "fe80::1%eth0", 42, "x".repeat(60)]) {
      expect(chaveDoIp(ruim), String(ruim)).toBe("sem-ip");
    }
  });
});

describe("criarLimiteIp", () => {
  it("padrões: 60 pedidos, 5 minutos, 10 mil chaves", () => {
    expect(LIMITE_PEDIDOS).toBe(60);
    expect(JANELA_MS).toBe(5 * 60 * 1000);
    expect(MAX_CHAVES).toBe(10_000);
  });

  it("deixa passar 60 e recusa o 61º, com o tempo que falta para a janela acabar", () => {
    let agora = 1_000_000;
    const limite = criarLimiteIp({ agora: () => agora });
    for (let i = 1; i <= 60; i++) {
      expect(limite.consumir("203.0.113.7").permitido, `pedido ${i}`).toBe(true);
    }
    agora += 100_000;
    const recusado = limite.consumir("203.0.113.7");
    expect(recusado.permitido).toBe(false);
    expect(recusado.esperarSegundos).toBe(200);
    // Continua recusando até a janela acabar.
    agora += 199_000;
    expect(limite.consumir("203.0.113.7")).toEqual({ permitido: false, esperarSegundos: 1 });
  });

  it("janela fixa: passados 5 minutos do primeiro pedido, a contagem recomeça", () => {
    let agora = 0;
    const limite = criarLimiteIp({ agora: () => agora });
    for (let i = 0; i < 61; i++) {
      limite.consumir("203.0.113.7");
    }
    expect(limite.consumir("203.0.113.7").permitido).toBe(false);
    agora = JANELA_MS - 1;
    expect(limite.consumir("203.0.113.7").permitido).toBe(false);
    agora = JANELA_MS;
    expect(limite.consumir("203.0.113.7").permitido).toBe(true);
    for (let i = 0; i < 59; i++) {
      expect(limite.consumir("203.0.113.7").permitido).toBe(true);
    }
    expect(limite.consumir("203.0.113.7").permitido).toBe(false);
  });

  it("cada IP tem a sua conta; IPv6 divide a conta dentro do /64", () => {
    const limite = criarLimiteIp({ maximo: 2 });
    expect(limite.consumir("2001:db8:1:2::1").permitido).toBe(true);
    expect(limite.consumir("2001:db8:1:2::2").permitido).toBe(true);
    expect(limite.consumir("2001:db8:1:2:ffff:ffff:ffff:ffff").permitido).toBe(false);
    expect(limite.consumir("2001:db8:1:3::1").permitido).toBe(true);
    expect(limite.consumir("203.0.113.1").permitido).toBe(true);
    expect(limite.consumir("203.0.113.1").permitido).toBe(true);
    expect(limite.consumir("203.0.113.1").permitido).toBe(false);
    expect(limite.consumir("203.0.113.2").permitido).toBe(true);
    // O IPv4 mapeado divide a conta com o IPv4.
    expect(limite.consumir("::ffff:203.0.113.1").permitido).toBe(false);
  });

  it("o mapa não passa de maxChaves: janelas vencidas saem primeiro, depois as mais antigas", () => {
    let agora = 0;
    const limite = criarLimiteIp({ maxChaves: 3, agora: () => agora });
    limite.consumir("10.0.0.1");
    agora = 1000;
    limite.consumir("10.0.0.2");
    limite.consumir("10.0.0.3");
    expect(limite.tamanho()).toBe(3);
    // Cheio e nada vencido: sai a mais antiga (10.0.0.1).
    limite.consumir("10.0.0.4");
    expect(limite.tamanho()).toBe(3);
    // Com janelas vencidas, elas saem todas de uma vez.
    agora = JANELA_MS + 1000;
    limite.consumir("10.0.0.5");
    expect(limite.tamanho()).toBe(1);
    // Muitos IPs diferentes: a memória não cresce além do limite.
    const pequeno = criarLimiteIp({ maxChaves: 50, agora: () => agora });
    for (let i = 0; i < 5000; i++) {
      pequeno.consumir(`10.1.${Math.floor(i / 250)}.${i % 250}`);
    }
    expect(pequeno.tamanho()).toBeLessThanOrEqual(50);
  });
});

describe("L1. limite por IP na rota do link", () => {
  /** Plataforma de mentira: conta quantas vezes a rota foi procurar o código. */
  function plataformaContadora() {
    const empresaDoLink = vi.fn(async () => null);
    return { plataforma: { empresaDoLink } as unknown as Plataforma, empresaDoLink };
  }

  const ruim = "/agendar/AAAAAAAAAAAAAAAAAAAAAA?servico=x";

  it("o 61º pedido do mesmo IP em 5 minutos dá 429 com Retry-After, antes de procurar o código", async () => {
    let agora = 5_000_000;
    const { plataforma, empresaDoLink } = plataformaContadora();
    const s = await criarServidorDeTeste({
      plataforma,
      limiteLink: criarLimiteIp({ agora: () => agora }),
    });
    try {
      for (let i = 1; i <= 60; i++) {
        const r = await obter(s, ruim);
        expect(r.statusCode, `pedido ${i}`).toBe(404);
      }
      expect(empresaDoLink).toHaveBeenCalledTimes(60);
      agora += 60_000;
      const bloqueado = await obter(s, ruim);
      expect(bloqueado.statusCode).toBe(429);
      expect(bloqueado.headers["retry-after"]).toBe("240");
      expect(bloqueado.headers["x-robots-tag"]).toContain("noindex");
      expect(bloqueado.headers["cache-control"]).toBe("no-store");
      expect(bloqueado.headers["set-cookie"]).toBeUndefined();
      expect(bloqueado.body).toContain("Muitos pedidos");
      // O limite conta antes de procurar o código: o 61º não foi ao banco.
      expect(empresaDoLink).toHaveBeenCalledTimes(60);
      // Código de formato errado e código de formato certo gastam o mesmo limite.
      expect((await obter(s, "/agendar/curto")).statusCode).toBe(429);
      expect((await obter(s, "/agendar/BBBBBBBBBBBBBBBBBBBBBB")).statusCode).toBe(429);
      expect(empresaDoLink).toHaveBeenCalledTimes(60);
      // Outras páginas do sistema não entram na conta.
      expect((await obter(s, "/entrar")).statusCode).toBe(200);
      expect((await obter(s, "/qualquer-coisa")).statusCode).toBe(404);
      // Passados 5 minutos do primeiro pedido, volta ao normal.
      agora += JANELA_MS;
      expect((await obter(s, ruim)).statusCode).toBe(404);
    } finally {
      await s.fechar();
    }
  });

  it("outro IP não é afetado; IPv6 conta por /64", async () => {
    const { plataforma } = plataformaContadora();
    const s = await criarServidorDeTeste({
      plataforma,
      limiteLink: criarLimiteIp({ maximo: 2 }),
    });
    const de = (remoteAddress: string, url = ruim) =>
      s.app.inject({ method: "GET", url, remoteAddress });
    try {
      expect((await de("203.0.113.7")).statusCode).toBe(404);
      expect((await de("203.0.113.7")).statusCode).toBe(404);
      expect((await de("203.0.113.7")).statusCode).toBe(429);
      expect((await de("203.0.113.8")).statusCode).toBe(404);

      expect((await de("2001:db8:1:2::1")).statusCode).toBe(404);
      expect((await de("2001:db8:1:2:aaaa::9")).statusCode).toBe(404);
      expect((await de("2001:db8:1:2:bbbb::7")).statusCode).toBe(429);
      expect((await de("2001:db8:1:3::1")).statusCode).toBe(404);
    } finally {
      await s.fechar();
    }
  });

  it("com TRUST_PROXY, quem conta é o IP do cliente (X-Forwarded-For), não o do proxy", async () => {
    const { plataforma } = plataformaContadora();
    const s = await criarServidorDeTeste({
      plataforma,
      config: configDeTeste({ TRUST_PROXY: "1" }),
      limiteLink: criarLimiteIp({ maximo: 1 }),
    });
    const de = (cliente: string) =>
      s.app.inject({
        method: "GET",
        url: ruim,
        remoteAddress: "10.0.0.1",
        headers: { "x-forwarded-for": cliente },
      });
    try {
      expect((await de("198.51.100.1")).statusCode).toBe(404);
      expect((await de("198.51.100.1")).statusCode).toBe(429);
      expect((await de("198.51.100.2")).statusCode).toBe(404);
    } finally {
      await s.fechar();
    }
  });

  it("o 429 não revela se o código existe: é igual para qualquer código", async () => {
    const { plataforma } = plataformaContadora();
    const s = await criarServidorDeTeste({ plataforma, limiteLink: criarLimiteIp({ maximo: 0 }) });
    try {
      const corpos = new Set<string>();
      for (const alvo of ["AAAAAAAAAAAAAAAAAAAAAA", "curto", "x".repeat(40)]) {
        const r = await obter(s, `/agendar/${alvo}`);
        expect(r.statusCode).toBe(429);
        const { date: _d, ...cab } = r.headers;
        corpos.add(JSON.stringify([cab, r.body]));
      }
      expect(corpos.size).toBe(1);
    } finally {
      await s.fechar();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// L2 (fatia 1.3d): chave composta em `consumir(ip, extra)`
// ---------------------------------------------------------------------------------------------

describe("L2. consumir(ip, extra)", () => {
  it("o `extra` separa a conta dentro do mesmo IP; IP e extra iguais dividem a conta", () => {
    const limite = criarLimiteIp({ maximo: 2 });
    expect(limite.consumir("203.0.113.7", "link-a").permitido).toBe(true);
    expect(limite.consumir("203.0.113.7", "link-a").permitido).toBe(true);
    expect(limite.consumir("203.0.113.7", "link-a").permitido).toBe(false);
    // Outro `extra` no mesmo IP: conta nova.
    expect(limite.consumir("203.0.113.7", "link-b").permitido).toBe(true);
    // Outro IP com o mesmo `extra`: conta nova.
    expect(limite.consumir("203.0.113.8", "link-a").permitido).toBe(true);
    // IPv6: o mesmo /64 com o mesmo `extra` divide a conta.
    expect(limite.consumir("2001:db8:1:2::1", "link-a").permitido).toBe(true);
    expect(limite.consumir("2001:db8:1:2:ffff::9", "link-a").permitido).toBe(true);
    expect(limite.consumir("2001:db8:1:2:aaaa::7", "link-a").permitido).toBe(false);
  });

  it("sem `extra`, a chave é só a do IP, como no L1 (e não se mistura com a conta de um `extra`)", () => {
    const limite = criarLimiteIp({ maximo: 1 });
    expect(limite.consumir("203.0.113.7").permitido).toBe(true);
    expect(limite.consumir("203.0.113.7").permitido).toBe(false);
    // A conta com `extra` é outra: a do IP sozinho não a gasta.
    expect(limite.consumir("203.0.113.7", "link-a").permitido).toBe(true);
    expect(limite.tamanho()).toBe(2);
    // `chaveDoIp` não mudou.
    expect(chaveDoIp("203.0.113.7")).toBe("203.0.113.7");
  });

  it("a janela e o Retry-After são os da conta composta", () => {
    let agora = 1_000;
    const limite = criarLimiteIp({ maximo: 1, janelaMs: 3_600_000, agora: () => agora });
    limite.consumir("203.0.113.7", "x");
    agora += 600_000;
    expect(limite.consumir("203.0.113.7", "x")).toEqual({
      permitido: false,
      esperarSegundos: 3000,
    });
    agora += 3_000_000;
    expect(limite.consumir("203.0.113.7", "x").permitido).toBe(true);
  });
});
