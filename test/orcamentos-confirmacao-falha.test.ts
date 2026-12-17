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
import { agendamentosDe } from "./ajudantes/link-marcacao.ts";
import {
  apagarPasta,
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
} from "./ajudantes/orcamentos.ts";
import { ambienteDeFerramentas, type MontagemFerramentas } from "./ajudantes/orcamentos-cerebro.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Falha ao conferir o "sob orçamento" na confirmação (fatia 2.1a, PR B, 2ª revisão).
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

const propor = (t: MontagemFerramentas, servico: string, profissional: string, hora = "10:00") =>
  executarFerramenta(t.amb, "propor_agendamento", {
    servico_id: servico,
    profissional_id: profissional,
    inicio: horario(hora),
    nome_cliente: "Maria da Silva",
  });

describe("OB-C2. falha ao conferir o 'sob orçamento' na confirmação", () => {
  it("a leitura de propostaSobOrcamentoSemAceite falha: erro_interno, nada agendado, proposta aberta", async () => {
    const c = await cenaOrcamentos(a, s);
    const quebrado = {
      ...o.sec,
      propostaSobOrcamentoSemAceite: async () => {
        throw new Error("falha simulada");
      },
    } as unknown as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { modulo: quebrado });
    const p = await propor(t, c.corte, c.profissional);
    expect(p.erro).toBe(false);
    const propostaId = String(json(p).proposta_id);
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: propostaId });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("erro_interno");
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
    expect((await s.agenda.propostaAberta(t.amb.ctx))?.id).toBe(propostaId);
  });
});
