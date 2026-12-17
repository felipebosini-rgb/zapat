import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { executarFerramenta, type ResultadoFerramenta } from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";
import { agendamentosDe } from "./ajudantes/link-marcacao.ts";
import {
  apagarPasta,
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
  semearServicoOrc,
} from "./ajudantes/orcamentos.ts";
import { ambienteDeFerramentas, type MontagemFerramentas } from "./ajudantes/orcamentos-cerebro.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Contrato "desligado igual a hoje" e bordas da regra do "sob orçamento" (fatia 2.1a, PR B, 2ª revisão).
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

describe("OB-C1. conversa NÃO ligada com o módulo presente: o caminho de sempre", () => {
  it("serviço inativo: o mesmo código que sem o módulo (a agenda recusa), não servico_nao_encontrado", async () => {
    const c = await cenaOrcamentos(a, s);
    const inativo = await semearServicoOrc(a, c.empresa, { nome: "Antigo", ativo: false });
    const prof = await semearProfissional(a, c.empresa, { nome: "Lia", servicos: [inativo] });
    const comModulo = await ambienteDeFerramentas(s, o, c, { ligados: false });
    const semModulo = await ambienteDeFerramentas(s, o, c, { semModulo: true });
    const r = await propor(comModulo, inativo, prof);
    const igual = await propor(semModulo, inativo, prof);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("horario_indisponivel");
    expect(json(igual).erro).toBe("horario_indisponivel");
  });

  it("serviço inativo com orçamentos LIGADOS: fecha com servico_nao_encontrado", async () => {
    const c = await cenaOrcamentos(a, s);
    const inativo = await semearServicoOrc(a, c.empresa, { nome: "Antigo", ativo: false });
    const prof = await semearProfissional(a, c.empresa, { nome: "Lia", servicos: [inativo] });
    const t = await ambienteDeFerramentas(s, o, c, { ligados: true });
    expect(json(await propor(t, inativo, prof)).erro).toBe("servico_nao_encontrado");
  });

  it("falha ao ler as regras: a marcação que passava continua passando, sem erro_interno", async () => {
    const c = await cenaOrcamentos(a, s);
    const quebrado = {
      ...o.sec,
      regrasDePreco: async () => {
        throw new Error("falha simulada");
      },
    } as unknown as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { ligados: false, modulo: quebrado });
    const r = await propor(t, c.corte, c.profissional);
    expect(r.erro).toBe(false);
    expect(json(r).proposta_id).toBeTypeOf("string");
    // O log leva só o tipo do erro, nunca a mensagem.
    expect(t.logs).toEqual([
      { ferramenta: "propor_agendamento", tipo: "Error", codigo: "regras_de_preco" },
    ]);
  });

  it("falha ao ler as regras sem a regra: a confirmação ainda reconfere o 'sob orçamento'", async () => {
    const c = await cenaOrcamentos(a, s);
    const quebrado = {
      ...o.sec,
      regrasDePreco: async () => {
        throw new Error("falha simulada");
      },
    } as unknown as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { ligados: false, modulo: quebrado });
    const p = await propor(t, c.mechas, c.profissionalOrc);
    expect(p.erro).toBe(false);
    const conf = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: json(p).proposta_id,
    });
    expect(json(conf).erro).toBe("precisa_orcamento_aceito");
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("serviço sob orçamento numa conversa não ligada continua indo ao responsável", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c, { ligados: false });
    expect(json(await propor(t, c.mechas, c.profissionalOrc)).erro).toBe("servico_sob_orcamento");
  });
});
