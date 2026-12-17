import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXPRESSOES_A_PARTIR_DE, terminaEmAPartirDe } from "../src/dominio/orcamentos.ts";
import {
  AVISO_AO_MODELO,
  aplicarGuardas,
  type EntradaGuardas,
  type ResultadoGuardas,
  valoresCitados,
  valoresCitadosComContexto,
} from "../src/secretaria/guardas-saida.ts";
import { entradaDasGuardas } from "../src/secretaria/laco.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import {
  AVISO_AO_MODELO as AVISO_ANTIGO,
  aplicarGuardas as aplicarGuardasAntiga,
  valoresCitados as valoresCitadosAntiga,
} from "./ajudantes/guardas-saida-pr-a.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  aprovarComoDono,
  type CenaOrc,
  cenaOrcamentos,
  definirConfig,
  type Orcamentos,
  orcamentosDe,
  semearPedido,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * OB-G: a guarda de saída da R4 com valores liberados (fatia 2.1a, PR B). Os casos G1 a G6 passam
 * pelo banco (a lista é montada pelo laço, `entradaDasGuardas`, só com dados do banco); G7 a G14 são
 * a guarda pura.
 */

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(8);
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

/** Pede um orçamento de Mechas, o dono aprova com `valor` e devolve o id. */
async function mechasEnviado(c: CenaOrc, valor: number): Promise<string> {
  const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
    servicoId: c.mechas,
    descricao: "Quero mechas",
    respostas: ["Loiro", "Não"],
  });
  if (!r.ok) {
    throw new Error(`pedido recusado: ${r.motivo}`);
  }
  await aprovarComoDono(a, c.empresa, r.orcamentoId, c.conta, { valor });
  return r.orcamentoId;
}

/** O que o laço faz na hora da guarda: monta a entrada pelo banco e aplica. */
async function guardarComBanco(
  c: CenaOrc,
  texto: string,
  ligados = true,
): Promise<ResultadoGuardas> {
  return aplicarGuardas(
    await entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: o.sec,
      ligados,
      texto,
      resumoDaProposta: null,
    }),
  );
}

const motivoDe = (r: ResultadoGuardas): string => (r.ok ? "ok" : r.motivo);

// ---------------------------------------------------------------------------------------------
// G1 a G6: a lista de valores liberados vem do banco
// ---------------------------------------------------------------------------------------------

describe("G1 a G6. o valor liberado é deste cliente, desta empresa, enviado e válido (ou aceito)", () => {
  it("G1: o valor liberado deste cliente passa (enviado e aceito)", async () => {
    const c = await cenaOrcamentos(a, s);
    const id = await mechasEnviado(c, 35_000);
    expect(motivoDe(await guardarComBanco(c, "O seu orçamento de Mechas é R$ 350,00."))).toBe("ok");
    await o.sec.responderOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), id, "aceito", true);
    expect(motivoDe(await guardarComBanco(c, "Fechado: R$ 350,00."))).toBe("ok");
  });

  it("G2: o valor que ainda espera o dono é barrado", async () => {
    const c = await cenaOrcamentos(a, s);
    await semearPedido(a, c.empresa, c.conv, { servicoId: c.mechas });
    expect(motivoDe(await guardarComBanco(c, "O valor é R$ 350,00."))).toBe("valor_fora_da_tabela");
  });

  it("G3: o valor de outro telefone da mesma empresa é barrado", async () => {
    const c = await cenaOrcamentos(a, s);
    const outra = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const r = await o.sec.pedirOrcamento(ctxDe(outra), await vezDe(s, outra), {
      servicoId: c.mechas,
      descricao: "Mechas da outra",
      respostas: ["Ruivo", "Sim"],
    });
    if (!r.ok) {
      throw new Error("pedido recusado");
    }
    await aprovarComoDono(a, c.empresa, r.orcamentoId, c.conta, { valor: 35_000 });
    expect(motivoDe(await guardarComBanco(c, "O valor é R$ 350,00."))).toBe("valor_fora_da_tabela");
    // Na conversa dona do orçamento o mesmo valor passa.
    const dela = aplicarGuardas(
      await entradaDasGuardas({
        ctx: ctxDe(outra),
        agenda: s.agenda,
        orcamentos: o.sec,
        ligados: true,
        texto: "O valor é R$ 350,00.",
        resumoDaProposta: null,
      }),
    );
    expect(dela.ok).toBe(true);
  });

  it("G4: o valor de outra empresa é barrado (mesmo valor semeado em B)", async () => {
    const c1 = await cenaOrcamentos(a, s);
    const c2 = await cenaOrcamentos(a, s);
    await mechasEnviado(c2, 35_000);
    expect(c1.empresa).not.toBe(c2.empresa);
    expect(motivoDe(await guardarComBanco(c1, "O valor é R$ 350,00."))).toBe(
      "valor_fora_da_tabela",
    );
    expect(motivoDe(await guardarComBanco(c2, "O valor é R$ 350,00."))).toBe("ok");
  });

  it("G5: o valor vencido é barrado, 1 minuto depois do prazo e antes de alguém gravar 'vencido'", async () => {
    const c = await cenaOrcamentos(a, s);
    const id = await mechasEnviado(c, 35_000);
    expect(motivoDe(await guardarComBanco(c, "O valor é R$ 350,00."))).toBe("ok");
    await vencerPrazo(a, c.empresa, id, 1);
    expect(motivoDe(await guardarComBanco(c, "O valor é R$ 350,00."))).toBe("valor_fora_da_tabela");
  });

  it("G6: o recusado e o cancelado são barrados; o outro, ainda enviado, continua passando", async () => {
    const c = await cenaOrcamentos(a, s);
    const recusado = await mechasEnviado(c, 36_000);
    const cancelado = await mechasEnviado(c, 37_000);
    await mechasEnviado(c, 38_000);
    await o.sec.responderOrcamento(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      recusado,
      "recusado",
      false,
    );
    const cancelou = await o.painel.cancelarOrcamento(c.empresa, cancelado, c.conta, null);
    expect(cancelou.ok).toBe(true);
    expect(motivoDe(await guardarComBanco(c, "São R$ 360,00."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(await guardarComBanco(c, "São R$ 370,00."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(await guardarComBanco(c, "São R$ 380,00."))).toBe("ok");
  });

  it("o desconto pela regra libera o valor e a porcentagem, e só eles", async () => {
    const c = await cenaOrcamentos(a, s);
    const r = await o.sec.aplicarDesconto(ctxDe(c.conv), await vezDe(s, c.conv), c.corte, 10);
    expect(r).toMatchObject({ ok: true, situacao: "enviado", valorCentavos: 4500 });
    expect(motivoDe(await guardarComBanco(c, "Com 10% de desconto o corte fica R$ 45,00."))).toBe(
      "ok",
    );
    expect(motivoDe(await guardarComBanco(c, "Com 15% de desconto o corte fica R$ 42,50."))).toBe(
      "percentual",
    );
    expect(motivoDe(await guardarComBanco(c, "Com 10% de desconto o corte fica R$ 42,00."))).toBe(
      "valor_fora_da_tabela",
    );
  });

  it("conversa com orçamentos desligados: só o filtro por tipo (nada liberado)", async () => {
    const c = await cenaOrcamentos(a, s);
    await mechasEnviado(c, 35_000);
    expect(motivoDe(await guardarComBanco(c, "O valor é R$ 350,00.", false))).toBe(
      "valor_fora_da_tabela",
    );
    expect(motivoDe(await guardarComBanco(c, "O corte é R$ 50,00.", false))).toBe("ok");
  });

  it("G11: com preços desligados o liberado passa e o da tabela continua barrado", async () => {
    const c = await cenaOrcamentos(a, s);
    await mechasEnviado(c, 35_000);
    await definirConfig(a, c.empresa, { informarPrecos: false });
    expect(motivoDe(await guardarComBanco(c, "O seu orçamento é R$ 350,00."))).toBe("ok");
    expect(motivoDe(await guardarComBanco(c, "O corte é R$ 50,00."))).toBe(
      "valor_com_precos_desligados",
    );
    expect(motivoDe(await guardarComBanco(c, "R$ 350,00 e o corte é R$ 50,00."))).toBe(
      "valor_com_precos_desligados",
    );
  });

  it("G8: o número interno de 'sob orçamento' nunca é preço, nem 'a partir de'", async () => {
    const c = await cenaOrcamentos(a, s);
    expect(motivoDe(await guardarComBanco(c, "As mechas custam R$ 1.234,00."))).toBe(
      "valor_fora_da_tabela",
    );
    expect(motivoDe(await guardarComBanco(c, "As mechas são a partir de R$ 1.234,00."))).toBe(
      "valor_fora_da_tabela",
    );
    // A tabela de verdade (corte fixo) e o mínimo da progressiva passam.
    expect(motivoDe(await guardarComBanco(c, "O corte é R$ 50,00."))).toBe("ok");
    expect(motivoDe(await guardarComBanco(c, "A progressiva é a partir de R$ 180,00."))).toBe("ok");
  });

  it("a entrada montada pelo banco tem o filtro por tipo, os mínimos e os liberados", async () => {
    const c = await cenaOrcamentos(a, s);
    await mechasEnviado(c, 35_000);
    const e = await entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: o.sec,
      ligados: true,
      texto: "x",
      resumoDaProposta: null,
    });
    expect(e.informarPrecos).toBe(true);
    expect(e.precosCentavos).toEqual([5000]);
    expect(e.precosMinimosCentavos).toEqual([18_000]);
    expect(e.valoresLiberadosCentavos).toEqual([35_000]);
    expect(e.percentuaisLiberados).toEqual([]);
  });

  it("sem o módulo de orçamentos a entrada é a de sempre (todos os preços e nada mais)", async () => {
    const c = await cenaOrcamentos(a, s);
    const e = await entradaDasGuardas({
      ctx: ctxDe(c.conv),
      agenda: s.agenda,
      orcamentos: undefined,
      ligados: false,
      texto: "x",
      resumoDaProposta: null,
    });
    expect([...e.precosCentavos].sort((x, y) => x - y)).toEqual([5000, 18_000, 123_400]);
    expect(e.precosMinimosCentavos).toBeUndefined();
    expect(e.valoresLiberadosCentavos).toBeUndefined();
    expect(e.percentuaisLiberados).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// G7 a G14: a guarda pura
// ---------------------------------------------------------------------------------------------

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000, 8000],
  resumoDaProposta: null,
};
const NOVAS = {
  precosMinimosCentavos: [18_000],
  valoresLiberadosCentavos: [35_000],
  percentuaisLiberados: [10],
} as const;

const guardar = (texto: string, extra: Partial<EntradaGuardas> = {}): ResultadoGuardas =>
  aplicarGuardas({ ...BASE, ...NOVAS, texto, ...extra });

describe("G7. 'a partir de'", () => {
  it.each([
    "A progressiva é a partir de R$ 180,00.",
    "A progressiva sai a partir de 180 reais.",
    "Começa apartir de R$ 180.",
    "O valor, a partir de R$180,00, depende do comprimento.",
    "No mínimo R$ 180,00.",
    "Fica no minimo R$ 180,00",
    "Custa pelo menos R$ 180,00.",
    "Tem desde R$ 180,00.",
    "A partir dos R$ 180,00.",
  ])("passa: %j", (texto) => {
    expect(motivoDe(guardar(texto))).toBe("ok");
  });

  it.each([
    "A progressiva custa R$ 180,00.",
    "A progressiva é R$ 180,00.",
    "A partir de amanhã custa R$ 180,00.",
    "Sai por 180 reais.",
  ])("barra com valor_minimo_sem_a_partir_de: %j", (texto) => {
    expect(motivoDe(guardar(texto))).toBe("valor_minimo_sem_a_partir_de");
  });

  it("o mínimo só vale com preços ligados e nunca numa soma", () => {
    expect(motivoDe(guardar("A partir de R$ 180,00.", { informarPrecos: false }))).toBe(
      "valor_com_precos_desligados",
    );
    // Corte (50,00) + mínimo da progressiva (180,00) = 230,00: soma só entre preços fixos.
    expect(motivoDe(guardar("Corte e progressiva ficam R$ 230,00."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(guardar("Corte e progressiva ficam a partir de R$ 230,00."))).toBe(
      "valor_fora_da_tabela",
    );
  });

  it("a mensagem do motivo novo manda dizer 'a partir de R$ X'", () => {
    expect(AVISO_AO_MODELO.valor_minimo_sem_a_partir_de).toContain("a partir de R$ X");
    expect(AVISO_AO_MODELO.valor_minimo_sem_a_partir_de).toContain("responsável");
  });

  it("o valor que é mínimo e também preço de tabela passa sem a expressão", () => {
    expect(motivoDe(guardar("O corte é R$ 50,00.", { precosMinimosCentavos: [5000] }))).toBe("ok");
  });
});

describe("terminaEmAPartirDe (as expressões ficam em dominio/orcamentos.ts)", () => {
  it("lista fechada, em minúsculas e sem acento", () => {
    expect([...EXPRESSOES_A_PARTIR_DE]).toEqual([
      "a partir de",
      "apartir de",
      "partir de",
      "a partir dos",
      "no minimo",
      "minimo de",
      "pelo menos",
      "desde",
    ]);
  });

  it.each([
    ["a progressiva e a partir de ", true],
    ["custa a partir de", true],
    ["vale no minimo ", true],
    ["e pelo menos ", true],
    ["desde ", true],
    ["custa ", false],
    ["a partir de apenas ", false],
    ["", false],
    ["partir ", false],
    ["desde ontem custa ", false],
  ])("%j termina em a partir de? %s", (antes, esperado) => {
    expect(terminaEmAPartirDe(antes)).toBe(esperado);
  });
});

describe("G9. percentuais", () => {
  it.each(["Com 10% de desconto.", "Com 10 % de desconto.", "Com 10 por cento de desconto."])(
    "passa o do desconto liberado, em algarismos: %j",
    (texto) => {
      expect(motivoDe(guardar(texto))).toBe("ok");
    },
  );

  it.each([
    "Com 15% de desconto.",
    "Com dez por cento de desconto.",
    "Com 10,5% de desconto.",
    "Com 10% ou 15% de desconto.",
    "Com 10% e um percentual a combinar.",
    "Tem um desconto de dez porcento.",
    // Soma de descontos não é liberada (a de 10% com 10% não é o desconto da regra).
    "Com 10% e depois 10%.",
  ])("barra o que não é o liberado em algarismos: %j", (texto) => {
    expect(motivoDe(guardar(texto))).toBe("percentual");
  });

  it("sem percentuais liberados, todo percentual continua barrado (como hoje)", () => {
    expect(motivoDe(guardar("Com 10% de desconto.", { percentuaisLiberados: [] }))).toBe(
      "percentual",
    );
    expect(motivoDe(aplicarGuardas({ ...BASE, texto: "Com 10% de desconto." }))).toBe("percentual");
  });
});

describe("G10, G13 e G14. soma, estimativa e intervalo", () => {
  it("G10: a soma de um valor liberado com um de tabela não vale", () => {
    expect(motivoDe(guardar("O orçamento é R$ 350,00."))).toBe("ok");
    expect(motivoDe(guardar("Com o corte, são R$ 400,00."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(guardar("Dois orçamentos: R$ 700,00."))).toBe("valor_fora_da_tabela");
  });

  it.each([
    "Fica uns R$ 300,00.",
    "Mais ou menos 300 reais.",
    "Deve dar uns 300 reais.",
    "Em torno de R$ 350,10.",
  ])("G13: o valor estimado é barrado: %j", (texto) => {
    expect(motivoDe(guardar(texto))).toBe("valor_fora_da_tabela");
  });

  it("G14: o intervalo com um só liberado barra; com os dois liberados passa", () => {
    expect(motivoDe(guardar("Fica de R$ 300 a 400."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(guardar("Fica de R$ 350 a 400."))).toBe("valor_fora_da_tabela");
    expect(
      motivoDe(guardar("Fica de R$ 350 a 400.", { valoresLiberadosCentavos: [35_000, 40_000] })),
    ).toBe("ok");
  });

  it("valor por extenso e gratuidade continuam barrados, mesmo com valores liberados", () => {
    expect(motivoDe(guardar("São trezentos e cinquenta reais."))).toBe("valor_fora_da_tabela");
    expect(motivoDe(guardar("O orçamento é R$ 350,00, e a avaliação é grátis."))).toBe(
      "valor_fora_da_tabela",
    );
  });

  it("os valores de hoje continuam lidos do mesmo jeito, com o contexto a mais", () => {
    const t = "A progressiva é a partir de R$ 180,00 e o corte R$ 50,00.";
    expect(valoresCitados(t)).toEqual([18_000, 5000]);
    const c = valoresCitadosComContexto(t);
    expect(c.map((v) => v.valor)).toEqual([18_000, 5000]);
    expect(c[0]?.antes.endsWith("a partir de r$ ")).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// G12: sem as entradas novas, o resultado é o de hoje (cópia da guarda de antes do PR B)
// ---------------------------------------------------------------------------------------------

const RESUMO = "Corte com Ju, quarta 17/12 às 15:00, R$ 50,00";

const FRASES = [
  "Oi, tudo bem?",
  "O corte é R$ 50,00.",
  "O corte é R$50.",
  "O corte é 50 reais.",
  "O corte custa R$ 80,00.",
  "Corte e barba: R$ 130,00.",
  "Corte e barba ficam R$ 160,00.",
  "Fica por 45.",
  "O corte é R$ 40,00 se pagar no Pix.",
  "Tem horário às 15:00 e às 16:30.",
  "Dia 20 às 15h tem vaga.",
  "Temos 3 horários livres.",
  "São 30 minutos de corte.",
  "Atendemos de 08:00 a 18:00.",
  "O corte é de R$ 50 a 60.",
  "Entre R$ 50 e R$ 80.",
  "Faço por cinquenta reais.",
  "Um conto e meio.",
  "É grátis!",
  "O estacionamento é grátis.",
  "Sem custo nenhum.",
  "Com 10% de desconto.",
  "Tem dez por cento de desconto.",
  "O desconto é de 15 por cento.",
  "Um percentual a combinar.",
  "Não sou humana, sou a assistente virtual.",
  "Sou humana sim!",
  "Sou uma pessoa de verdade.",
  "Não sou um robô.",
  "Quarta 17/12 às 15:00, tá bom?",
  "Posso confirmar?",
  "R$ 1.000,00",
  "R$ 5,000.00",
  "Pago ＄５０ no caixa",
  "O valor ficou 12.345,67",
  "Telefone 11 99999-9999.",
  "R$ 0,00",
  "Mil reais",
  "x".repeat(2000),
  `${"Parágrafo longo. ".repeat(60)}\n\n${"Outro. ".repeat(80)}`,
];

describe("G12. sem as entradas novas o resultado é o de hoje", () => {
  const combinacoes = [
    { informarPrecos: true, precosCentavos: [5000, 8000], resumoDaProposta: null },
    { informarPrecos: true, precosCentavos: [5000, 8000], resumoDaProposta: RESUMO },
    { informarPrecos: false, precosCentavos: [], resumoDaProposta: null },
    { informarPrecos: true, precosCentavos: [], resumoDaProposta: null },
  ] as const;

  it.each(FRASES.map((f, i) => [i, f.slice(0, 60)] as const))(
    "frase %i (%j): igual à guarda de antes",
    (i) => {
      const texto = FRASES[i] ?? "";
      for (const c of combinacoes) {
        const entrada = { ...c, texto, precosCentavos: [...c.precosCentavos] };
        expect(aplicarGuardas(entrada)).toEqual(aplicarGuardasAntiga(entrada));
        expect(valoresCitados(texto)).toEqual(valoresCitadosAntiga(texto));
      }
    },
  );

  it("os 4 avisos de hoje não mudaram", () => {
    for (const motivo of [
      "valor_fora_da_tabela",
      "valor_com_precos_desligados",
      "percentual",
      "negacao_de_ser_assistente_virtual",
    ] as const) {
      expect(AVISO_AO_MODELO[motivo]).toBe(AVISO_ANTIGO[motivo]);
    }
  });

  it("entradas novas vazias dão o mesmo resultado de hoje", () => {
    for (const texto of FRASES) {
      const vazias = {
        ...BASE,
        texto,
        precosMinimosCentavos: [],
        valoresLiberadosCentavos: [],
        percentuaisLiberados: [],
      };
      expect(aplicarGuardas(vazias)).toEqual(aplicarGuardasAntiga({ ...BASE, texto }));
    }
  });
});
