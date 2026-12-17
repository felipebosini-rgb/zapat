import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { servicosDoLink } from "../src/db/link-publico.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { cenaOrcamentos, semearServicoOrc } from "./ajudantes/orcamentos.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(4);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

describe("OA23. o link público e o tipo de preço", () => {
  it("preço fixo continua aparecendo quando a empresa mostra preços", async () => {
    const c = await cenaOrcamentos(a, s);
    const lista = await servicosDoLink(c.empresa, true);
    const corte = lista.find((x) => x.nome === "Corte");
    expect(corte?.precoCentavos).toBe(5000);
  });

  it("'a partir de' e 'sob orçamento' nunca mostram preço no link, mesmo com preços ligados", async () => {
    const c = await cenaOrcamentos(a, s);
    const lista = await servicosDoLink(c.empresa, true);
    expect(lista.find((x) => x.nome === "Progressiva")?.precoCentavos).toBeNull();
    expect(lista.find((x) => x.nome === "Mechas")?.precoCentavos).toBeNull();
    expect(JSON.stringify(lista)).not.toContain("123400");
    expect(JSON.stringify(lista)).not.toContain("18000");
  });

  it("com preços desligados, nenhum serviço mostra preço (como antes)", async () => {
    const c = await cenaOrcamentos(a, s);
    const lista = await servicosDoLink(c.empresa, false);
    expect(lista).toHaveLength(3);
    expect(lista.every((x) => x.precoCentavos === null)).toBe(true);
  });

  it("serviço sem profissional que o faça nem aparece no link, seja qual for o tipo de preço", async () => {
    const c = await cenaOrcamentos(a, s);
    const extra = await semearServicoOrc(a, c.empresa, { nome: "Escova", precoCentavos: 7000 });
    expect((await servicosDoLink(c.empresa, true)).find((x) => x.id === extra)).toBeUndefined();
    expect((await servicosDoLink(c.empresa, true)).map((x) => x.nome)).toEqual([
      "Corte",
      "Mechas",
      "Progressiva",
    ]);
  });

  it("o link não ganhou o desconto nem as regras: a lista tem só os campos de sempre", async () => {
    const c = await cenaOrcamentos(a, s);
    const lista = await servicosDoLink(c.empresa, true);
    for (const item of lista) {
      expect(Object.keys(item).sort()).toEqual(["duracaoMin", "id", "nome", "precoCentavos"]);
    }
  });
});
