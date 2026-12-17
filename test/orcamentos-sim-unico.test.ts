import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { resultadosDoPedido } from "./ajudantes/laco.ts";
import { ferramenta, texto } from "./ajudantes/modelo-falso.ts";
import {
  apagarPasta,
  mensagensDe,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
} from "./ajudantes/orcamentos.ts";
import { montarLacoOrc, pedidoDeMechas } from "./ajudantes/orcamentos-cerebro.ts";
import { propostasDe, type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * OB-S: um "sim" só se gasta uma vez por turno (fatia 2.1a, PR B, 2ª revisão). Ou confirma o horário,
 * ou aceita o orçamento; e, se a secretária entregou o valor de um orçamento DEPOIS da mensagem da
 * proposta, o "sim" é ambíguo e não confirma o horário.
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

const VALOR = { valorCentavos: 35_000, validadeDias: 7 };
const erroDe = (w: { modelo: { pedidos: unknown[] } }, i: number): unknown =>
  resultadosDoPedido(w.modelo.pedidos[i] as never)[0]?.conteudo.erro;

describe("OB-S1. valor entregue depois da proposta: o 'sim' é ambíguo", () => {
  it("proposta mostrada, painel entrega o valor, cliente diz 'sim': nada é confirmado nem aceito", async () => {
    let id = "";
    let propostaId = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      ferramenta("propor_agendamento", {
        servico_id: m.corte,
        profissional_id: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00").toISOString(),
        nome_cliente: "Maria da Silva",
      }),
      texto("Posso confirmar?"),
      async () => ferramenta("confirmar_agendamento", { proposta_id: propostaId }),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto("Só para ter certeza: o horário do corte ou o valor das mechas?"),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await w.enviar("e quero marcar um corte");
    propostaId = (await propostasDe(a, w.m.empresa))[0]?.id ?? "";
    const aprov = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, VALOR);
    expect(aprov.ok).toBe(true);
    const conversa = await w.conversa();
    expect((await mensagensDe(a, w.m.empresa, conversa.id)).at(-1)?.texto).toContain("R$ 350,00");
    await w.enviar("sim");
    // O resultado da ferramenta chamada no passo N volta no pedido N + 1.
    expect(erroDe(w, 5)).toBe("sem_confirmacao_do_cliente");
    expect(erroDe(w, 6)).toBe("sem_confirmacao_do_cliente");
    expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });
});

describe("OB-S2. o 'sim' é gasto uma vez por turno, nas duas ordens", () => {
  it("confirmou o horário: o mesmo 'sim' não aceita o orçamento (valor entregue ANTES da proposta)", async () => {
    let id = "";
    let propostaId = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      ferramenta("propor_agendamento", {
        servico_id: m.corte,
        profissional_id: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00").toISOString(),
        nome_cliente: "Maria da Silva",
      }),
      // O dono aprova enquanto a secretária monta a proposta: a entrega vem antes da mensagem dela.
      async () => {
        const r = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, VALOR);
        expect(r.ok).toBe(true);
        return texto("Posso confirmar?");
      },
      async () => ferramenta("confirmar_agendamento", { proposta_id: propostaId }),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto("Corte confirmado! Quando quiser, me diga se aceita o valor das mechas."),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await w.enviar("e quero marcar um corte");
    propostaId = (await propostasDe(a, w.m.empresa))[0]?.id ?? "";
    await w.enviar("sim");
    expect(resultadosDoPedido(w.modelo.pedidos[5] as never)[0]?.conteudo).toMatchObject({
      ok: true,
    });
    expect(erroDe(w, 6)).toBe("sem_confirmacao_do_cliente");
    expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual(["confirmada"]);
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });

  it("aceitou o orçamento: o mesmo 'sim' não confirma um horário proposto depois", async () => {
    let id = "";
    let propostaId = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      ferramenta("propor_agendamento", {
        servico_id: m.corte,
        profissional_id: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00").toISOString(),
        nome_cliente: "Maria da Silva",
      }),
      async () => {
        propostaId = (await propostasDe(a, w.m.empresa))[0]?.id ?? "";
        return ferramenta("confirmar_agendamento", { proposta_id: propostaId });
      },
      texto("Aceite registrado. Posso confirmar o corte?"),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    const aprov = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, VALOR);
    expect(aprov.ok).toBe(true);
    await w.enviar("sim");
    expect(resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo).toMatchObject({
      ok: true,
      resposta: "aceito",
    });
    expect(erroDe(w, 5)).toBe("sem_confirmacao_do_cliente");
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("aceito");
    expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
  });
});
