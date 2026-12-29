import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contextoDonoDe, type VezDono } from "../src/db/modo-dono-conversas.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import type { ContextoDono } from "../src/dominio/modo-dono.ts";
import type { PagamentoRecebido } from "../src/dominio/pagamento.ts";
import {
  type AmbienteFerramentasDono,
  DEFINICOES_FERRAMENTAS_DONO,
  executarFerramentaDono,
} from "../src/modo-dono/ferramentas-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  inserirBloqueio,
  limparTudo,
  prepararCifra,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { type ModoDono, modoDonoDe, preparoOk, semearConta } from "./ajudantes/modo-dono.ts";
import {
  aprovado,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import { CONTEXTO_TESTE, MODELO_HAIKU, VERSAO_PROMPT_TESTE } from "./ajudantes/secretaria.ts";

/**
 * A agenda por mensagem mostra quem pagou (B2a, PR G, etapa 1): `pago` só no pago do Mercado Pago,
 * `pagamento` com o texto do selo nas outras situações, e nenhum valor, número nem referência
 * (R19: o financeiro é do painel). Banco de verdade e ferramenta de verdade.
 */

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const hora = (h: string) => sp(DIA, h);

type Item = Record<string, unknown>;

/** Um dono da empresa, com a conversa aberta e a vez do turno pegada (molde de modo-dono-cancelar-pago). */
interface Dono {
  readonly m: Mundo;
  readonly modo: ModoDono;
  readonly ctx: ContextoDono;
  readonly vez: VezDono;
}

async function donoDe(m: Mundo): Promise<Dono> {
  await prepararCifra(m.empresa);
  const conta = await semearConta(a, m.empresa);
  const modo = modoDonoDe(a);
  const r = await modo.conversas.abrirOuAcharConversaDono({
    empresaId: m.empresa,
    contaId: conta,
    canal: "simulador",
    modeloInicial: MODELO_HAIKU,
    contextoEmpresa: CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
  });
  if (!r.ok) {
    throw new Error(`abertura recusada: ${r.motivo}`);
  }
  const ctx = contextoDonoDe(r.conversa);
  const vez = await modo.conversas.pegarVez(ctx);
  if (vez === null) {
    throw new Error("a vez do turno já estava com outro");
  }
  return { m, modo, ctx, vez };
}

async function codigoDo(d: Dono, agendamentoId: string): Promise<string> {
  const r = await d.modo.acoes.registrarCodigos(d.ctx, "agendamento", [agendamentoId]);
  if (!r.ok) {
    throw new Error(`códigos recusados: ${r.motivo}`);
  }
  return r.codigos.get(agendamentoId) ?? "";
}

function ambiente(d: Dono): AmbienteFerramentasDono {
  return {
    ctx: d.ctx,
    vez: d.vez,
    acoes: d.modo.acoes,
    mensagensDoDono: [],
    log: { error: () => undefined },
    pedirReforco: async () => "nao_disponivel",
    turno: { preparou: false, resumo: null },
  };
}

/** `ver_agenda` como o modelo recebe: os itens e o texto inteiro da saída. */
async function agendaDo(d: Dono, dia: string): Promise<{ itens: Item[]; texto: string }> {
  const r = await executarFerramentaDono(ambiente(d), "ver_agenda", { dia });
  expect(r.erro).toBe(false);
  return { itens: (JSON.parse(r.conteudo) as { itens: Item[] }).itens, texto: r.conteudo };
}

/** `resumo_do_dia` como o modelo recebe: os próximos e o texto inteiro da saída. */
async function resumoDe(d: Dono, dia: string): Promise<{ proximos: Item[]; texto: string }> {
  const r = await executarFerramentaDono(ambiente(d), "resumo_do_dia", { dia });
  expect(r.erro).toBe(false);
  return {
    proximos: (JSON.parse(r.conteudo) as { proximos: Item[] }).proximos,
    texto: r.conteudo,
  };
}

const porHora = (itens: Item[], h: string): Item | undefined => itens.find((i) => i.hora === h);

/** Quantas consultas do cliente citam `public.cobrancas` enquanto `fazer` roda (espião, como na PR E). */
async function consultasDeCobrancas(fazer: () => Promise<unknown>): Promise<number> {
  const espiao = vi.spyOn(pg.Client.prototype, "query");
  try {
    await fazer();
    return espiao.mock.calls.filter((c) => String(c[0]).includes("public.cobrancas")).length;
  } finally {
    espiao.mockRestore();
  }
}

/** Pagamento aprovado pelo caminho real (`resolver`). Com o mesmo número do MP, `extra` troca a situação. */
async function pagar(m: Mundo, r: Reserva, mp: string, extra: Partial<PagamentoRecebido> = {}) {
  return criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
    m.empresa,
    r.cobrancaId,
    aprovado(r.referencia, mp, 8000, extra),
  );
}

interface Pago {
  readonly hora: string;
  readonly telefone: string;
  readonly mp: string;
  readonly nome: string;
  readonly dia?: string;
  readonly extra?: Partial<PagamentoRecebido>;
}

/** Reserva paga do `Corte` (R$ 80,00) no horário dado; `extra` muda a situação depois de confirmada. */
async function reservaPaga(m: Mundo, p: Pago): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(p.dia ?? DIA, p.hora),
    telefone: p.telefone,
    checkout: true,
    nome: p.nome,
  });
  expect(await pagar(m, r, p.mp)).toEqual({ efeito: "confirmado" });
  if (p.extra !== undefined) {
    await pagar(m, r, p.mp, p.extra);
  }
  return r;
}

describe("G1. a agenda do dia: pago, confirmado sem cobrança e proposto", () => {
  it("G1. pago só no pago; o sem cobrança sem campo de pagamento; o proposto com aguardando_pagamento", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    await reservaPaga(m, { hora: "10:00", telefone: fone(1), mp: "7701", nome: "Maria" });
    await semearConfirmadoLink(a, m, hora("14:00"), fone(2));
    await semearReserva(a, m, { inicio: hora("15:00"), telefone: fone(3), nome: "Paula" });
    const { itens } = await agendaDo(d, DIA);
    expect(itens).toHaveLength(3);

    expect(porHora(itens, "10:00")).toMatchObject({ cliente: "Maria", pago: true });
    expect(porHora(itens, "10:00")).not.toHaveProperty("pagamento");
    expect(porHora(itens, "10:00")).not.toHaveProperty("aguardando_pagamento");

    const semCobranca = porHora(itens, "14:00");
    expect(semCobranca).toBeDefined();
    expect(semCobranca).not.toHaveProperty("pago");
    expect(semCobranca).not.toHaveProperty("pagamento");
    expect(semCobranca).not.toHaveProperty("aguardando_pagamento");

    expect(porHora(itens, "15:00")).toMatchObject({ cliente: "Paula", aguardando_pagamento: true });
    expect(porHora(itens, "15:00")).not.toHaveProperty("pago");
    expect(porHora(itens, "15:00")).not.toHaveProperty("pagamento");
    expect(porHora(itens, "15:00")).not.toHaveProperty("aguardandoPagamento");
  });
});

describe("G1b. a situação depois de confirmado: o texto do selo, sem pago", () => {
  const casos: [string, Partial<PagamentoRecebido>, string][] = [
    ["refunded com 8000", { situacao: "refunded", devolvidoCentavos: 8000 }, "Pago e devolvido"],
    ["devolvido 3000 de 8000", { devolvidoCentavos: 3000 }, "Pago, devolvido em parte"],
    ["devolvido 7999 de 8000", { devolvidoCentavos: 7999 }, "Pago, devolvido em parte"],
    ["charged_back", { situacao: "charged_back" }, "Pagamento contestado"],
    ["in_mediation", { situacao: "in_mediation" }, "Pagamento contestado"],
  ];

  for (const [nome, extra, texto] of casos) {
    it(`G1b. ${nome}: pagamento = "${texto}", sem pago`, async () => {
      const m = await mundoPagamento(a);
      const d = await donoDe(m);
      await reservaPaga(m, { hora: "10:00", telefone: fone(1), mp: "7701", nome: "Maria", extra });
      const { itens } = await agendaDo(d, DIA);
      expect(porHora(itens, "10:00")).toMatchObject({ cliente: "Maria", pagamento: texto });
      expect(porHora(itens, "10:00")).not.toHaveProperty("pago");
    });
  }
});

describe("G1c a G1f. o pagamento na agenda sem valor nem referência", () => {
  it("G1c. devolvido 8000 com situacao approved: pagamento = Pago e devolvido, sem pago", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    await reservaPaga(m, {
      hora: "10:00",
      telefone: fone(1),
      mp: "7701",
      nome: "Maria",
      extra: { devolvidoCentavos: 8000 },
    });
    const { itens } = await agendaDo(d, DIA);
    expect(porHora(itens, "10:00")).toMatchObject({ pagamento: "Pago e devolvido" });
    expect(porHora(itens, "10:00")).not.toHaveProperty("pago");
  });

  it("G1d. pago e remarcado pelo Modo Dono para outra hora: o novo tem pago; o antigo não aparece", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    const r = await reservaPaga(m, { hora: "10:00", telefone: fone(1), mp: "7701", nome: "Maria" });
    const p = preparoOk(
      await d.modo.acoes.prepararRemarcacao(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
        dia: DIA,
        hora: "11:00",
      }),
    );
    expect(await d.modo.acoes.executarAcao(d.ctx, p.acaoId)).toMatchObject({
      ok: true,
      estado: "confirmada",
    });
    const { itens } = await agendaDo(d, DIA);
    expect(itens.filter((i) => i.cliente === "Maria")).toHaveLength(1);
    expect(porHora(itens, "10:00")).toBeUndefined();
    expect(porHora(itens, "11:00")).toMatchObject({ cliente: "Maria", pago: true });
  });

  it("G1e. resumo_do_dia: os próximos trazem os mesmos campos; nenhuma chave aguardandoPagamento no texto", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    await reservaPaga(m, { hora: "10:00", telefone: fone(1), mp: "7701", nome: "Maria" });
    await semearConfirmadoLink(a, m, hora("14:00"), fone(2));
    await semearReserva(a, m, { inicio: hora("15:00"), telefone: fone(3), nome: "Paula" });
    const { proximos, texto } = await resumoDe(d, DIA);
    expect(porHora(proximos, "10:00")).toMatchObject({ cliente: "Maria", pago: true });
    expect(porHora(proximos, "14:00")).not.toHaveProperty("pago");
    expect(porHora(proximos, "14:00")).not.toHaveProperty("pagamento");
    expect(porHora(proximos, "15:00")).toMatchObject({
      cliente: "Paula",
      aguardando_pagamento: true,
    });
    expect(texto).not.toContain("aguardandoPagamento");
  });

  it("G1f. a saída de ver_agenda não traz R$, valor, número do MP nem referência da cobrança", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    const devolvida = await reservaPaga(m, {
      hora: "10:00",
      telefone: fone(1),
      mp: "7701",
      nome: "Maria",
      extra: { situacao: "refunded", devolvidoCentavos: 8000 },
    });
    const emParte = await reservaPaga(m, {
      hora: "11:00",
      telefone: fone(2),
      mp: "7702",
      nome: "Ana",
      extra: { devolvidoCentavos: 3000 },
    });
    const { itens, texto } = await agendaDo(d, DIA);
    expect(itens).toHaveLength(2);
    expect(texto).not.toMatch(/R\$|8000|3000|7701|7702/);
    expect(texto).not.toContain(devolvida.referencia);
    expect(texto).not.toContain(emParte.referencia);
  });
});

describe("G1g a G1j. isolamento, dias sem atendimento, consultas e chaves", () => {
  it("G1g. outra empresa com pagamento: a agenda da empresa A não mostra campo de pagamento", async () => {
    const mB = await mundoPagamento(a);
    await reservaPaga(mB, { hora: "10:00", telefone: fone(1), mp: "7701", nome: "Maria" });
    const mA = await mundoPagamento(a);
    const dA = await donoDe(mA);
    await semearConfirmadoLink(a, mA, hora("14:00"), fone(2));
    const { itens, texto } = await agendaDo(dA, DIA);
    expect(itens).toHaveLength(1);
    expect(porHora(itens, "14:00")).toBeDefined();
    for (const campo of ["pago", "pagamento", "aguardando_pagamento"]) {
      expect(itens[0]).not.toHaveProperty(campo);
    }
    expect(texto).not.toContain("Maria");
  });

  it("G1h. dia só com bloqueio: o bloqueio sem campos de pagamento; dia vazio: lista vazia, sem erro", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: hora("16:00"),
      fim: hora("16:30"),
      titulo: "Dentista",
    });
    const comBloqueio = await agendaDo(d, DIA);
    expect(comBloqueio.itens).toHaveLength(1);
    expect(comBloqueio.itens[0]).toMatchObject({ tipo: "bloqueio", titulo: "Dentista" });
    for (const campo of ["pago", "pagamento", "aguardando_pagamento"]) {
      expect(comBloqueio.itens[0]).not.toHaveProperty(campo);
    }
    const vazio = await agendaDo(d, diaDeHoje(9));
    expect(vazio.itens).toEqual([]);
  });

  it("G1i. uma consulta de cobranças por leitura do dia, com 1 atendimento e com 5", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    const dia1 = diaDeHoje(6);
    const dia5 = diaDeHoje(7);
    await reservaPaga(m, {
      dia: dia1,
      hora: "10:00",
      telefone: fone(1),
      mp: "7701",
      nome: "Maria",
    });
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00"];
    for (const [i, h] of horas.entries()) {
      await reservaPaga(m, {
        dia: dia5,
        hora: h,
        telefone: fone(10 + i),
        mp: String(7800 + i),
        nome: `Cliente ${i}`,
      });
    }
    const umAtendimento = await consultasDeCobrancas(() => agendaDo(d, dia1));
    const cincoAtendimentos = await consultasDeCobrancas(() => agendaDo(d, dia5));
    expect(umAtendimento).toBe(1);
    expect(cincoAtendimentos).toBe(1);
    // A consulta só conta: o pagamento tem de chegar aos 5 itens do dia.
    const { itens: cinco } = await agendaDo(d, dia5);
    expect(cinco.map((i) => i.pago)).toEqual([true, true, true, true, true]);
  });

  it("G1i2. cinco pagos e o do meio contestado: só ele fica sem pago e com Pagamento contestado", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    const horas = ["09:00", "10:00", "11:00", "14:00", "15:00"];
    for (const [i, h] of horas.entries()) {
      await reservaPaga(m, {
        hora: h,
        telefone: fone(20 + i),
        mp: String(7900 + i),
        nome: `Cliente ${i}`,
        ...(h === "11:00" ? { extra: { situacao: "charged_back" as const } } : {}),
      });
    }
    const { itens } = await agendaDo(d, DIA);
    expect(itens).toHaveLength(5);
    for (const h of ["09:00", "10:00", "14:00", "15:00"]) {
      expect(porHora(itens, h)).toMatchObject({ pago: true });
    }
    expect(porHora(itens, "11:00")).toMatchObject({
      cliente: "Cliente 2",
      pagamento: "Pagamento contestado",
    });
    expect(porHora(itens, "11:00")).not.toHaveProperty("pago");
  });

  it("G1j. atendimento sem cobrança: exatamente as chaves de hoje", async () => {
    const m = await mundoPagamento(a);
    const d = await donoDe(m);
    await semearConfirmadoLink(a, m, hora("10:00"), fone(1));
    const { itens } = await agendaDo(d, DIA);
    expect(itens).toHaveLength(1);
    const chaves = [
      "tipo",
      "codigo",
      "hora",
      "horaFim",
      "profissional",
      "servico",
      "cliente",
      "origem",
      "titulo",
    ];
    expect(Object.keys(itens[0] ?? {}).sort()).toEqual([...chaves].sort());
  });
});

// Sem banco: o que o modelo lê sobre o pagamento nas definições das ferramentas (um teste de
// texto, para a frase não sair sem que nada acuse).
describe("G1k e G1l. as descrições que o modelo lê sobre pagamento (sem banco)", () => {
  const descricao = (nome: string): string =>
    DEFINICOES_FERRAMENTAS_DONO.find((d) => d.name === nome)?.description ?? "";

  it("G1k. ver_agenda explica pago, aguardando_pagamento, o texto do pagamento e o que não é pago", () => {
    const texto = descricao("ver_agenda");
    for (const trecho of [
      "pago true = o cliente já pagou pelo Mercado Pago",
      "aguardando_pagamento = reserva que ainda espera o pagamento",
      "NÃO é pago: diga o texto dele",
      "devolvido em parte",
      "não houve pagamento pelo Mercado Pago",
      "não diga que o cliente não pagou",
    ]) {
      expect(texto).toContain(trecho);
    }
    expect(texto).toContain(
      "Sem nenhum desses campos, não houve pagamento pelo Mercado Pago. O que foi recebido no local fica em Financeiro, no painel: não diga que o cliente não pagou.",
    );
  });

  it("G1l. resumo_do_dia manda os próximos com os mesmos campos de pagamento de ver_agenda", () => {
    expect(descricao("resumo_do_dia")).toContain(
      "Os próximos trazem os mesmos campos de pagamento de ver_agenda.",
    );
  });
});
