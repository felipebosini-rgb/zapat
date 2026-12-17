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
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
} from "./ajudantes/orcamentos.ts";
import {
  ambienteDeFerramentas,
  type MontagemFerramentas,
  pedidoDeMechas,
} from "./ajudantes/orcamentos-cerebro.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Orientação da recusa do aceite (fatia 2.1a, PR B, 2ª revisão).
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

const horario = (hora = "10:00") => sp(diaDeHoje(3), hora).toISOString();

const _propor = (t: MontagemFerramentas, servico: string, profissional: string, hora = "10:00") =>
  executarFerramenta(t.amb, "propor_agendamento", {
    servico_id: servico,
    profissional_id: profissional,
    inicio: horario(hora),
    nome_cliente: "Maria da Silva",
  });

describe("OB-C3. orientação de sem_confirmacao_do_cliente no aceite", () => {
  it("manda mostrar o valor de novo e perguntar se o cliente aceita", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    t.aceitePermitido = false;
    const pedido = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
    const id = String(json(pedido).orcamento_id);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(json(r).erro).toBe("sem_confirmacao_do_cliente");
    const orientacao = String(json(r).orientacao).toLowerCase();
    expect(orientacao).toMatch(/mostre o valor (do orçamento )?(ao cliente )?de novo/);
    expect(orientacao).toContain("pergunte ao cliente se aceita");
    expect(orientacao).toContain("aceita");
  });
});
