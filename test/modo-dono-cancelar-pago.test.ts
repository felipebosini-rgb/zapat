import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rotuloDaHora, rotuloDoDia } from "../src/db/modo-dono-acoes.ts";
import { contextoDonoDe, type VezDono } from "../src/db/modo-dono-conversas.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { type ContextoDono, FECHO_DO_RESUMO, textoDaFalha } from "../src/dominio/modo-dono.ts";
import type { PagamentoRecebido } from "../src/dominio/pagamento.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { type ModoDono, modoDonoDe, preparoOk, semearConta } from "./ajudantes/modo-dono.ts";
import {
  aprovado,
  donoQuery,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import { CONTEXTO_TESTE, MODELO_HAIKU, VERSAO_PROMPT_TESTE } from "./ajudantes/secretaria.ts";

/**
 * Cancelar pelo Modo Dono com a situação vista (B2a, PR E, etapa 3): o aviso do pagamento no resumo,
 * o `visto` gravado na ação e a comparação na hora de executar. Banco de verdade, conexões de verdade.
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
const quandoDe = (h: string) => `${rotuloDoDia(DIA)}, ${rotuloDaHora(h)}`;

// Os textos exatos do aviso (`avisoAoCancelar`), com o valor de `Corte` (R$ 80,00).
const PAGO =
  "Este atendimento já foi pago pelo Mercado Pago (R$ 80,00). Cancelar não devolve o dinheiro: combine a devolução com o cliente.";
const DEVOLVIDO =
  "Este atendimento foi pago pelo Mercado Pago e o valor (R$ 80,00) já foi devolvido. Cancelar não mexe em dinheiro.";
const DEVOLVIDO_EM_PARTE =
  "Foram pagos R$ 80,00 e R$ 30,00 já foram devolvidos. Cancelar não devolve os R$ 50,00 restantes: combine com o cliente.";
const CONTESTADO =
  "O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Cancelar não muda a contestação.";

/** Um dono da empresa, com a conversa aberta e a vez do turno pegada. */
interface Dono {
  readonly m: Mundo;
  readonly conta: ContaId;
  readonly modo: ModoDono;
  readonly ctx: ContextoDono;
  readonly vez: VezDono;
}

/** Conta do dono e conversa do Modo Dono na empresa do `Mundo` (os ajudantes de `modo-dono.ts`). */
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
  return { m, conta, modo, ctx, vez };
}

/** O código curto (A1, A2...) do atendimento, registrado pela conversa do dono. */
async function codigoDo(d: Dono, agendamentoId: string): Promise<string> {
  const r = await d.modo.acoes.registrarCodigos(d.ctx, "agendamento", [agendamentoId]);
  if (!r.ok) {
    throw new Error(`códigos recusados: ${r.motivo}`);
  }
  return r.codigos.get(agendamentoId) ?? "";
}

/** Pagamento aprovado pelo caminho real (resolver). Com `extra`, o mesmo número do MP muda a situação. */
async function pagar(m: Mundo, r: Reserva, extra: Partial<PagamentoRecebido> = {}) {
  return criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
    m.empresa,
    r.cobrancaId,
    aprovado(r.referencia, "7701", 8000, extra),
  );
}

/** Reserva paga do `Corte` (R$ 80,00); `extra` muda a situação do pagamento depois de confirmado. */
async function atendimentoPago(
  m: Mundo,
  extra?: Partial<PagamentoRecebido>,
  nome = "Maria",
): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: hora("10:00"),
    telefone: fone(1),
    checkout: true,
    nome,
  });
  expect(await pagar(m, r)).toEqual({ efeito: "confirmado" });
  if (extra !== undefined) {
    await pagar(m, r, extra);
  }
  return r;
}

/** Foto do que o cancelamento não pode mexer: os pagamentos da cobrança e a quantidade de devoluções. */
async function fotoDoDinheiro(m: Mundo, r: Reserva) {
  const devolucoes = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM public.devolucoes WHERE empresa_id = $1",
    [m.empresa],
    m.empresa,
  );
  return {
    pagamentos: await pagamentosDaCobranca(a, m.empresa, r.cobrancaId),
    devolucoes: devolucoes[0]?.n ?? 0,
  };
}

/**
 * Troca os dados cifrados de uma ação como dono (o gatilho de transição sai só dentro desta
 * transação, como em `envelhecerAcao`). Serve para simular uma ação preparada antes da versão nova.
 */
async function reescreverDados(d: Dono, acaoId: string, dados: Record<string, unknown>) {
  const json = JSON.stringify(dados);
  await comoDonoAtor(a.dono, d.m.empresa, d.conta, async (c) => {
    await c.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
    await c.query("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [
      acaoId,
      cifradoDeTeste(d.m.empresa, "acoes_dono.dados", json),
    ]);
    await c.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
  });
}

describe("E20. pago: o aviso no resumo, o cancelamento e o dinheiro intacto", () => {
  it("E20. pago de R$ 80,00: resumo com o texto exato; cancelado; pagamento segue confirmado; nenhuma devolução", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(d.m);
    const antes = await fotoDoDinheiro(d.m, r);
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
      }),
    );
    expect(
      p.resumo.startsWith(`Cancelar o atendimento de Maria (Corte), ${quandoDe("10:00")}. `),
    ).toBe(true);
    expect(p.resumo).toContain(` ${PAGO} ${FECHO_DO_RESUMO}`);
    expect(p.resumo.endsWith(FECHO_DO_RESUMO)).toBe(true);
    expect(await d.modo.acoes.executarAcao(d.ctx, p.acaoId)).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
      alvoId: r.agendamentoId,
    });
    expect(await statusDoAgendamento(a, d.m.empresa, r.agendamentoId)).toBe("cancelado");
    expect(await fotoDoDinheiro(d.m, r)).toEqual(antes);
    expect(antes.pagamentos[0]?.destino).toBe("confirmou");
    expect(antes.devolucoes).toBe(0);
  });

  it("E20b. com motivo: atendimento, Motivo, aviso e fecho nessa ordem", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(d.m);
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
        motivo: "Cliente pediu",
      }),
    );
    expect(p.resumo).toBe(
      `Cancelar o atendimento de Maria (Corte), ${quandoDe("10:00")}. Motivo: Cliente pediu. ${PAGO} ${FECHO_DO_RESUMO}`,
    );
  });

  it('E21. preparado com visto "confirmado" e pago depois: não cancela; situacao_mudou; nada muda', async () => {
    const d = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(d.m);
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
      }),
    );
    // A ação de um atendimento já pago leva visto "pago". Para simular a leitura de antes do
    // pagamento (visto "confirmado"), o dado cifrado é regravado como dono; o pagamento já está lá.
    await reescreverDados(d, p.acaoId, {
      tipo: "cancelar",
      agendamentoId: r.agendamentoId,
      motivo: null,
      rotulo: "Maria, Corte",
      visto: "confirmado",
    });
    expect(await d.modo.acoes.executarAcao(d.ctx, p.acaoId)).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "situacao_mudou",
      alvoId: null,
      texto: textoDaFalha("situacao_mudou"),
    });
    expect(textoDaFalha("situacao_mudou")).toBe(
      "Não deu: a situação desse horário mudou; veja a agenda de novo. Nada foi gravado.",
    );
    expect(await statusDoAgendamento(a, d.m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("E21b. dados sem o campo visto: atendimento comum cancela; atendimento pago dá situacao_mudou", async () => {
    const comum = await donoDe(await mundoPagamento(a));
    const livre = await semearConfirmadoLink(a, comum.m, hora("15:00"), fone(2));
    const pc = preparoOk(
      await comum.modo.acoes.prepararCancelamento(comum.vez, {
        agendamento: await codigoDo(comum, livre.agendamentoId),
      }),
    );
    await reescreverDados(comum, pc.acaoId, {
      tipo: "cancelar",
      agendamentoId: livre.agendamentoId,
      motivo: null,
      rotulo: "Cliente Confirmado, Barba",
    });
    expect(await comum.modo.acoes.executarAcao(comum.ctx, pc.acaoId)).toMatchObject({
      ok: true,
      estado: "confirmada",
      resultado: "ok",
    });
    expect(await statusDoAgendamento(a, comum.m.empresa, livre.agendamentoId)).toBe("cancelado");

    const pago = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(pago.m);
    const pp = preparoOk(
      await pago.modo.acoes.prepararCancelamento(pago.vez, {
        agendamento: await codigoDo(pago, r.agendamentoId),
      }),
    );
    await reescreverDados(pago, pp.acaoId, {
      tipo: "cancelar",
      agendamentoId: r.agendamentoId,
      motivo: null,
      rotulo: "Maria, Corte",
    });
    expect(await pago.modo.acoes.executarAcao(pago.ctx, pp.acaoId)).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "situacao_mudou",
    });
    expect(await statusDoAgendamento(a, pago.m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("E21c. visto fora dos três textos: não cancela, como os outros dados inválidos", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(d.m);
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
      }),
    );
    await reescreverDados(d, p.acaoId, {
      tipo: "cancelar",
      agendamentoId: r.agendamentoId,
      motivo: null,
      rotulo: "Maria, Corte",
      visto: "x",
    });
    expect(await d.modo.acoes.executarAcao(d.ctx, p.acaoId)).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "dado_invalido",
      alvoId: null,
      texto: textoDaFalha("dado_invalido"),
    });
    expect(await statusDoAgendamento(a, d.m.empresa, r.agendamentoId)).toBe("confirmado");
  });
});

describe("E23m a E27m. os outros avisos do pagamento", () => {
  const casos: [string, Partial<PagamentoRecebido>, string, boolean][] = [
    ["pago", {}, PAGO, true],
    ["refunded", { situacao: "refunded", devolvidoCentavos: 8000 }, DEVOLVIDO, false],
    ["3000 de 8000", { devolvidoCentavos: 3000 }, DEVOLVIDO_EM_PARTE, false],
    ["charged_back", { situacao: "charged_back" }, CONTESTADO, false],
  ];

  for (const [nome, extra, aviso, combina] of casos) {
    it(`E23m-E26m. ${nome}: o texto exato; "combine a devolução" só no pago`, async () => {
      const d = await donoDe(await mundoPagamento(a));
      const r = await atendimentoPago(d.m, Object.keys(extra).length === 0 ? undefined : extra);
      const p = preparoOk(
        await d.modo.acoes.prepararCancelamento(d.vez, {
          agendamento: await codigoDo(d, r.agendamentoId),
        }),
      );
      expect(p.resumo).toContain(` ${aviso} ${FECHO_DO_RESUMO}`);
      expect(p.resumo.includes("combine a devolução")).toBe(combina);
    });
  }

  it("E27m. executar nos três últimos: cancelado; pagamentos e devoluções não mudam", async () => {
    const casos: Partial<PagamentoRecebido>[] = [
      { situacao: "refunded", devolvidoCentavos: 8000 },
      { devolvidoCentavos: 3000 },
      { situacao: "charged_back" },
    ];
    for (const extra of casos) {
      const d = await donoDe(await mundoPagamento(a));
      const r = await atendimentoPago(d.m, extra);
      const antes = await fotoDoDinheiro(d.m, r);
      const p = preparoOk(
        await d.modo.acoes.prepararCancelamento(d.vez, {
          agendamento: await codigoDo(d, r.agendamentoId),
        }),
      );
      expect(await d.modo.acoes.executarAcao(d.ctx, p.acaoId), JSON.stringify(extra)).toMatchObject(
        {
          ok: true,
          estado: "confirmada",
        },
      );
      expect(await statusDoAgendamento(a, d.m.empresa, r.agendamentoId)).toBe("cancelado");
      expect(await fotoDoDinheiro(d.m, r)).toEqual(antes);
    }
  });
});

describe("E8m, E30, E31 e E32. casos de borda", () => {
  it("E8m. serviço que não cobra: resumo igual ao de hoje, sem aviso", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const livre = await semearConfirmadoLink(a, d.m, hora("15:00"), fone(2));
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, livre.agendamentoId),
      }),
    );
    expect(p.resumo).toBe(
      `Cancelar o atendimento de Cliente Confirmado (Barba), ${quandoDe("15:00")}. ${FECHO_DO_RESUMO}`,
    );
  });

  it("E30. reserva proposto: aguardando_pagamento ao preparar, como hoje", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const r = await semearReserva(a, d.m, {
      inicio: hora("10:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
      }),
    ).toEqual({ ok: false, motivo: "aguardando_pagamento" });
  });

  it("E31. pago com motivo de 500 letras e nome de 199 letras: prepara sem dado_invalido", async () => {
    const d = await donoDe(await mundoPagamento(a));
    const nome = "Ana ".repeat(50).trim();
    const r = await atendimentoPago(d.m, undefined, nome);
    const motivo = "m".repeat(500);
    const p = preparoOk(
      await d.modo.acoes.prepararCancelamento(d.vez, {
        agendamento: await codigoDo(d, r.agendamentoId),
        motivo,
      }),
    );
    expect(p.resumo).toContain(`Motivo: ${motivo}. ${PAGO} ${FECHO_DO_RESUMO}`);
  });

  it("E32. dono da empresa B com atendimento da A pago: recusa; nada muda na A", async () => {
    const dA = await donoDe(await mundoPagamento(a));
    const r = await atendimentoPago(dA.m);
    const codigoA = await codigoDo(dA, r.agendamentoId);
    const antes = await fotoDoDinheiro(dA.m, r);
    const dB = await donoDe(await mundoPagamento(a));
    const recusa = await dB.modo.acoes.prepararCancelamento(dB.vez, { agendamento: codigoA });
    expect(recusa).toMatchObject({ ok: false });
    expect(await dB.modo.acoes.acaoDaConversa(dB.ctx)).toBeNull();
    expect(await statusDoAgendamento(a, dA.m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(await fotoDoDinheiro(dA.m, r)).toEqual(antes);
  });
});
