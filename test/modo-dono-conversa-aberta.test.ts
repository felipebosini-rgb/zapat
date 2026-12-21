import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { Canal } from "../src/dominio/secretaria.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import {
  abrirConversaDono,
  deslocarJanelaDono,
  type MundoDono,
  modoDonoDe,
  mundoDono,
  semearConta,
} from "./ajudantes/modo-dono.ts";

/**
 * DC-C: a leitura nova do módulo de conversas do Modo Dono (`conversaAbertaDoDono`, fatia 2.1b,
 * PR C). Só lê: por conta e canal, na janela aberta, na empresa da sessão.
 */

let a: Ambiente;
let w: MundoDono;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  w = await mundoDono(a);
});

async function contarConversas(): Promise<number> {
  return comoDono(a.dono, w.empresa, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.conversas_dono",
    );
    return rows[0]?.n ?? -1;
  });
}

describe("DC-C conversaAbertaDoDono (leitura da conversa do dono)", () => {
  it("DC-C1 sem conversa aberta devolve null", async () => {
    const m = modoDonoDe(a);
    expect(await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador")).toBeNull();
  });

  it("DC-C2 devolve a conversa aberta pela mesma conta no simulador, com o mesmo id", async () => {
    const m = modoDonoDe(a);
    const aberta = await abrirConversaDono(w, { canal: "simulador" });
    const lida = await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador");
    expect(lida).not.toBeNull();
    expect(lida?.id).toBe(aberta.id);
  });

  it("DC-C3 outra conta da mesma empresa recebe null (cada um tem a sua janela)", async () => {
    const m = modoDonoDe(a);
    await abrirConversaDono(w, { canal: "simulador" });
    const outra: ContaId = await semearConta(a, w.empresa);
    expect(await m.conversas.conversaAbertaDoDono(w.empresa, outra, "simulador")).toBeNull();
  });

  it("DC-C4 a mesma conta, em outra empresa, recebe null", async () => {
    const m = modoDonoDe(a);
    await abrirConversaDono(w, { canal: "simulador" });
    const outra = await mundoDono(a, { nome: "Oficina do Beto" });
    expect(await m.conversas.conversaAbertaDoDono(outra.empresa, w.conta, "simulador")).toBeNull();
  });

  it("DC-C5 com 23 horas a janela ainda está aberta; com 25 horas, fechada: null", async () => {
    const m = modoDonoDe(a);
    const aberta = await abrirConversaDono(w, { canal: "simulador" });
    await deslocarJanelaDono(a, w.empresa, w.conta, aberta.id, 23);
    const ainda = await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador");
    expect(ainda?.id).toBe(aberta.id);
    await deslocarJanelaDono(a, w.empresa, w.conta, aberta.id, 2);
    expect(await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador")).toBeNull();
  });

  it("DC-C5b uma janela que fechou há instantes (24 horas) já está fechada, sem tolerância: null", async () => {
    const m = modoDonoDe(a);
    const aberta = await abrirConversaDono(w, { canal: "simulador" });
    await deslocarJanelaDono(a, w.empresa, w.conta, aberta.id, 24);
    expect(await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador")).toBeNull();
  });

  it("DC-C6 pedir o canal whatsapp quando a conversa é do simulador devolve null", async () => {
    const m = modoDonoDe(a);
    await abrirConversaDono(w, { canal: "simulador" });
    expect(await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "whatsapp")).toBeNull();
  });

  it("DC-C7 conta que não é UUID e canal inválido devolvem null, sem exceção", async () => {
    const m = modoDonoDe(a);
    await abrirConversaDono(w, { canal: "simulador" });
    expect(
      await m.conversas.conversaAbertaDoDono(
        w.empresa,
        "nao-e-uuid" as unknown as ContaId,
        "simulador",
      ),
    ).toBeNull();
    expect(
      await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "sms" as unknown as Canal),
    ).toBeNull();
  });

  it("DC-C8 a leitura não grava: a contagem de conversas é a mesma antes e depois", async () => {
    const m = modoDonoDe(a);
    await abrirConversaDono(w, { canal: "simulador" });
    const antes = await contarConversas();
    await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "simulador");
    await m.conversas.conversaAbertaDoDono(w.empresa, w.conta, "whatsapp");
    expect(await contarConversas()).toBe(antes);
  });
});
