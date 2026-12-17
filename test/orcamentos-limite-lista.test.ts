import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executarFerramenta, type ResultadoFerramenta } from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  apagarPasta,
  aprovarComoDono,
  type CenaOrc,
  cenaOrcamentos,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  semearPedido,
} from "./ajudantes/orcamentos.ts";
import {
  ambienteDeFerramentas,
  type MontagemFerramentas,
  pedidoDeMechas,
} from "./ajudantes/orcamentos-cerebro.ts";
import { ctxDe, type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * OB-X: `orcamentosDoCliente` mostra os 20 mais recentes, mas o aceite e a regra do "sob orçamento"
 * não podem perder um orçamento por excesso de pedidos do mesmo telefone (fatia 2.1a, PR B).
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

const json = (r: ResultadoFerramenta): Record<string, unknown> =>
  JSON.parse(r.conteudo) as Record<string, unknown>;

/** 21 pedidos mais novos, só para empurrar o que veio antes para fora dos 20 da lista. */
async function encherDePedidos(c: CenaOrc, quantos = 21): Promise<void> {
  for (let i = 0; i < quantos; i += 1) {
    await semearPedido(a, c.empresa, c.conv, {
      servicoId: c.progressiva,
      tipoPreco: "a_partir_de",
    });
  }
}

async function mechasPedido(t: MontagemFerramentas, c: CenaOrc): Promise<string> {
  const pedido = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
  if (pedido.erro) {
    throw new Error(`pedido recusado: ${pedido.conteudo}`);
  }
  return String(json(pedido).orcamento_id);
}

describe("OB-X. mais de 20 orçamentos do mesmo telefone", () => {
  it("a lista continua mostrando só os 20 mais recentes", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const id = await mechasPedido(t, c);
    await encherDePedidos(c);
    const lista = await o.sec.orcamentosDoCliente(ctxDe(c.conv));
    expect(lista).toHaveLength(20);
    expect(lista.some((x) => x.id === id)).toBe(false);
  });

  it("o aceite acha o orçamento enviado mesmo fora dos 20 mais recentes", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const id = await mechasPedido(t, c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    await encherDePedidos(c);
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(r.erro).toBe(false);
    expect(json(r)).toMatchObject({ ok: true, resposta: "aceito" });
    expect(t.conferidos.map((x) => x.id)).toEqual([id]);
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("aceito");
  });

  it("o aceito fora dos 20 mais recentes ainda libera marcar o serviço sob orçamento", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const id = await mechasPedido(t, c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    expect(
      (
        await executarFerramenta(t.amb, "responder_orcamento", {
          orcamento_id: id,
          resposta: "aceito",
        })
      ).erro,
    ).toBe(false);
    await encherDePedidos(c);
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: c.mechas,
      profissional_id: c.profissionalOrc,
      inicio: sp(diaDeHoje(3), "10:00").toISOString(),
      nome_cliente: "Maria da Silva",
    });
    expect(r.erro).toBe(false);
    expect(String(json(r).resumo)).toContain("R$ 350,00");
  });

  it("o filtro vale no banco: por id, por serviço, por estado e sem uso", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const id = await mechasPedido(t, c);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    await encherDePedidos(c);
    const ctx = ctxDe(c.conv);
    expect((await o.sec.orcamentosDoCliente(ctx, { id })).map((x) => x.id)).toEqual([id]);
    expect(
      (await o.sec.orcamentosDoCliente(ctx, { servicoId: c.mechas, estado: "enviado" })).map(
        (x) => x.id,
      ),
    ).toEqual([id]);
    expect(await o.sec.orcamentosDoCliente(ctx, { servicoId: c.mechas, estado: "aceito" })).toEqual(
      [],
    );
    expect(
      (await o.sec.orcamentosDoCliente(ctx, { servicoId: c.mechas, naoUsado: true })).map(
        (x) => x.id,
      ),
    ).toEqual([id]);
    // Id que não é uuid não casa com nada.
    expect(await o.sec.orcamentosDoCliente(ctx, { id: "x'; DROP TABLE orcamentos; --" })).toEqual(
      [],
    );
  });
});
