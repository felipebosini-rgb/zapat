import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  aplicarGuardas,
  citaValorNaoConferivel,
  type EntradaGuardas,
  valoresCitados,
} from "../src/secretaria/guardas-saida.ts";
import { entradaDasGuardas } from "../src/secretaria/laco.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import {
  apagarPasta,
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
} from "./ajudantes/orcamentos.ts";
import { ctxDe, type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * OB-G16: com orçamentos ligados, a estimativa SEM "R$" nem "reais" também é valor em dinheiro (R18):
 * "uns 400", "ficou em 400", "BRL 400", "fica quatrocentos". Sem essa entrada a guarda é a de sempre.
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

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
  precosMinimosCentavos: [18_000],
  valoresLiberadosCentavos: [35_000],
  percentuaisLiberados: [10],
};

const motivoDe = (texto: string, ligados = true): string => {
  const r = aplicarGuardas({ ...BASE, texto, ...(ligados ? { orcamentosLigados: true } : {}) });
  return r.ok ? "ok" : r.motivo;
};

describe("OB-G16. estimativa sem moeda, com orçamentos ligados", () => {
  it.each([
    "Mechas costuma ficar uns 400",
    "Deve ficar em torno de 400",
    "Ficou em 400 o orçamento",
    "O orçamento seria de 400",
    "Geralmente é 400",
    "fica quatrocentos",
    "BRL 400",
    "Fica por volta de 400",
    "Sai aproximadamente 400",
    "Costuma sair uns 400 mais ou menos",
    "A média é de 400",
    "Normalmente é de 400",
    "Seria trinta e cinco",
    "Deve ficar em torno de quatrocentos",
    "Costuma ficar uns 1.200",
  ])("barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("valor_fora_da_tabela");
  });

  it.each([
    "Posso marcar às 14h",
    "Posso marcar às 14:30",
    "Fica para dia 20",
    "Ficou marcado para dia 20",
    "Ficou marcado às 14h",
    "Dura uns 40 minutos",
    "A sessão costuma durar uns 40 minutos",
    "Fica pronto em uns 40 minutos",
    "Seria bom chegar uns 10 minutinhos antes",
    "Cabem 2 pessoas",
    "Ficam 2 pessoas na sala",
    "Fica uma pessoa por vez",
    "Dura 1 hora",
    "Fica em torno de 2 horas",
    "Em torno de 40 minutos",
    "Costuma levar cerca de 3 horas",
    "Geralmente atendemos às 9h",
    "Geralmente é às 9h",
    "Atendemos em torno de 20 pessoas por dia",
    "Fica em 3x sem juros",
    "O horário seria de 10:00 às 12:00",
    "Seria às dez horas",
    "Fica dez minutos",
    "Fica uma delícia",
    "Ficou uma hora",
    "Costuma ficar duas horas",
    "Seriam dois profissionais",
    "O corte fica R$ 50,00",
    "O orçamento ficou em R$ 350,00",
    "Seria 350 reais",
    "Ficou em 350",
  ])("não barra horário, data, quantidade nem duração: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });

  it("sem a entrada nova, a guarda é a de sempre", () => {
    for (const t of ["Mechas costuma ficar uns 400", "fica quatrocentos", "BRL 400"]) {
      expect(motivoDe(t, false)).toBe("ok");
    }
    expect(valoresCitados("Costuma ficar uns 400")).toEqual([]);
    expect(valoresCitados("Costuma ficar uns 400", true)).toEqual([40_000]);
    expect(citaValorNaoConferivel("fica quatrocentos")).toBe(false);
    expect(citaValorNaoConferivel("fica quatrocentos", true)).toBe(true);
  });

  it("com preços desligados, a estimativa também é barrada", () => {
    const r = aplicarGuardas({
      ...BASE,
      informarPrecos: false,
      texto: "Costuma ficar uns 400",
      orcamentosLigados: true,
    });
    expect(r).toEqual({ ok: false, motivo: "valor_com_precos_desligados" });
  });
});

describe("OB-G16. o laço liga a entrada só em conversa com orçamentos ligados", () => {
  const montar = async (ligados: boolean) => {
    const c = await cenaOrcamentos(a, s);
    return entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: o.sec,
      ligados,
      texto: "Mechas costuma ficar uns 400",
      resumoDaProposta: null,
    });
  };

  it("ligada: a entrada leva a marca e o texto é barrado", async () => {
    const e = await montar(true);
    expect(e.orcamentosLigados).toBe(true);
    expect(aplicarGuardas(e)).toEqual({ ok: false, motivo: "valor_fora_da_tabela" });
  });

  it("desligada: sem a marca, o comportamento de hoje", async () => {
    const e = await montar(false);
    expect(e.orcamentosLigados).toBeUndefined();
    expect(aplicarGuardas(e).ok).toBe(true);
  });
});
