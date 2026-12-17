import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AVISO_AO_MODELO,
  AVISO_DA_ESTIMATIVA_SEM_MOEDA,
  aplicarGuardas,
  barradaSoPelaEstimativa,
} from "../src/secretaria/guardas-saida.ts";
import { entradaDasGuardas } from "../src/secretaria/laco.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { texto } from "./ajudantes/modelo-falso.ts";
import {
  apagarPasta,
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
} from "./ajudantes/orcamentos.ts";
import { montarLacoOrc } from "./ajudantes/orcamentos-cerebro.ts";
import { ctxDe, type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * OB-G18: o aviso ao modelo quando a barra veio só da estimativa sem moeda diz como escrever horário e
 * quantidade (o texto dos 4 avisos de sempre não muda); OB-G19: em conversa NÃO ligada a falha da
 * leitura das regras de preço cai na guarda de sempre (só tipo e código no log); ligada, fecha.
 */

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(4);
  s = secretariaDe(a);
  o = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(o);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const BASE = {
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
  orcamentosLigados: true,
} as const;

describe("OB-G18. o aviso da estimativa sem moeda", () => {
  it("barrada só pela estimativa: a dica vale; barrada por valor com moeda ou sem a entrada: não", () => {
    expect(barradaSoPelaEstimativa({ ...BASE, texto: "Costuma ficar uns 400" })).toBe(true);
    expect(barradaSoPelaEstimativa({ ...BASE, texto: "Costuma ficar R$ 400,00" })).toBe(false);
    expect(barradaSoPelaEstimativa({ ...BASE, texto: "Fica R$ 99,00, ou uns 400" })).toBe(false);
    expect(barradaSoPelaEstimativa({ ...BASE, texto: "O corte é R$ 50,00" })).toBe(false);
    const { orcamentosLigados: _, ...semEntrada } = BASE;
    expect(barradaSoPelaEstimativa({ ...semEntrada, texto: "Costuma ficar uns 400" })).toBe(false);
    expect(AVISO_DA_ESTIMATIVA_SEM_MOEDA).toContain("escreva com h (ex.: 14h)");
    expect(AVISO_DA_ESTIMATIVA_SEM_MOEDA).toContain("diga a unidade");
  });

  it("no laço, o aviso leva a dica só quando a barra veio da estimativa", async () => {
    const w = await montarLacoOrc(a, s, o, () => [
      texto("Costuma ficar uns 400"),
      texto("Posso ajudar com o corte, que é R$ 50,00?"),
    ]);
    const r = await w.enviar("quanto fica as mechas?");
    expect(r).toMatchObject({ situacao: "respondida" });
    const segundo = JSON.stringify(w.modelo.pedidos.at(-1));
    expect(segundo).toContain(AVISO_AO_MODELO.valor_fora_da_tabela);
    expect(segundo).toContain("escreva com h (ex.: 14h)");

    await limparTudo(a);
    const v = await montarLacoOrc(a, s, o, () => [
      texto("Fica R$ 44,00."),
      texto("O corte é R$ 50,00."),
    ]);
    await v.enviar("quanto fica o corte?");
    const outro = JSON.stringify(v.modelo.pedidos.at(-1));
    expect(outro).toContain(AVISO_AO_MODELO.valor_fora_da_tabela);
    expect(outro).not.toContain("escreva com h");
  });
});

describe("OB-G19. falha da leitura das regras de preço na entrada das guardas", () => {
  const quebrado = (): Orcamentos["sec"] =>
    Object.assign(Object.create(o.sec), {
      regrasDePreco: async () => {
        throw new Error("CANARIO-SEGREDO-123");
      },
    }) as Orcamentos["sec"];

  it("não ligada: cai na entrada de sempre e o log leva só tipo e código", async () => {
    const c = await cenaOrcamentos(a, s);
    const logs: Array<Record<string, string | number | boolean>> = [];
    const e = await entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: quebrado(),
      ligados: false,
      texto: "O corte é R$ 50,00",
      resumoDaProposta: null,
      log: {
        error: (campos) => void logs.push(campos),
        warn: () => undefined,
        info: () => undefined,
      },
    });
    const semModulo = await entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: undefined,
      ligados: false,
      texto: "O corte é R$ 50,00",
      resumoDaProposta: null,
    });
    expect(e).toEqual(semModulo);
    expect(e.orcamentosLigados).toBeUndefined();
    expect(logs).toEqual([{ tipo: "Error", codigo: "regras_de_preco" }]);
    expect(JSON.stringify(logs)).not.toContain("CANARIO");
    expect(aplicarGuardas(e).ok).toBe(aplicarGuardas(semModulo).ok);
  });

  it("ligada: a falha continua subindo (fecha)", async () => {
    const c = await cenaOrcamentos(a, s);
    await expect(
      entradaDasGuardas({
        ctx: ctxDe(c.conv),
        agenda: s.agenda,
        orcamentos: quebrado(),
        ligados: true,
        texto: "O corte é R$ 50,00",
        resumoDaProposta: null,
      }),
    ).rejects.toThrow("CANARIO");
  });

  it("no laço, conversa não ligada com a leitura quebrada entrega a resposta", async () => {
    const w = await montarLacoOrc(a, s, o, () => [texto("Oi, tudo bem?")], {
      regras: null,
      modulo: quebrado(),
    });
    expect(await w.enviar("oi")).toMatchObject({
      situacao: "respondida",
      respostas: ["Oi, tudo bem?"],
    });
    expect((await w.conversa()).orcamentosLigados).toBe(false);
    expect(JSON.stringify(w.logs)).not.toContain("CANARIO");
  });
});
