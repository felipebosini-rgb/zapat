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
  abrirConversaOrc,
  apagarPasta,
  aprovarComoDono,
  type CenaOrc,
  cenaOrcamentos,
  type Orcamentos,
  orcamentosDe,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  ambienteDeFerramentas,
  type MontagemFerramentas,
  pedidoDeMechas,
} from "./ajudantes/orcamentos-cerebro.ts";
import {
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * Regra "sob orçamento exige aceite" (fatia 2.1a, PR B): numa conversa de orçamentos ligados,
 * `propor_agendamento` de um serviço "sob orçamento" só passa com um orçamento ACEITO do mesmo
 * telefone e do mesmo serviço, ainda não usado. Os testes desta regra ficam num arquivo só, para
 * saírem junto com o commit dela se o responsável decidir diferente.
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

const horario = () => sp(diaDeHoje(3), "10:00").toISOString();

const propor = (t: MontagemFerramentas, servico: string, profissional: string) =>
  executarFerramenta(t.amb, "propor_agendamento", {
    servico_id: servico,
    profissional_id: profissional,
    inicio: horario(),
    nome_cliente: "Maria da Silva",
  });

/** Pede Mechas, o dono aprova e (se `aceitar`) o cliente aceita. Devolve o id do orçamento. */
async function orcamentoDeMechas(
  t: MontagemFerramentas,
  c: CenaOrc,
  fim: "esperando" | "enviado" | "aceito" | "recusado" | "vencido" | "cancelado",
): Promise<string> {
  const pedido = await executarFerramenta(t.amb, "pedir_orcamento", pedidoDeMechas(c.mechas));
  const id = String(json(pedido).orcamento_id);
  if (pedido.erro) {
    throw new Error(`pedido recusado: ${pedido.conteudo}`);
  }
  if (fim === "esperando") {
    return id;
  }
  await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 35_000 });
  if (fim === "vencido") {
    await vencerPrazo(a, c.empresa, id);
  } else if (fim !== "enviado") {
    const r = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: fim === "cancelado" ? "aceito" : fim,
    });
    if (r.erro) {
      throw new Error(`resposta recusada: ${r.conteudo}`);
    }
  }
  if (fim === "cancelado") {
    // O cliente aceitou e o dono cancelou depois: o aceite deixou de valer.
    const cancelou = await o.painel.cancelarOrcamento(c.empresa, id, c.conta, "Erro no valor");
    if (!cancelou.ok) {
      throw new Error("cancelamento recusado");
    }
  }
  return id;
}

describe("OB-S1. serviço sob orçamento sem orçamento aceito", () => {
  it("sem nenhum orçamento: recusa com precisa_orcamento_aceito e a orientação, sem proposta", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("precisa_orcamento_aceito");
    expect(String(json(r).orientacao)).toContain("pedir_orcamento");
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
  });

  it.each(["esperando", "enviado", "recusado", "vencido", "cancelado"] as const)(
    "orçamento só %s: continua recusando",
    async (fim) => {
      const c = await cenaOrcamentos(a, s);
      const t = await ambienteDeFerramentas(s, o, c);
      await orcamentoDeMechas(t, c, fim);
      const r = await propor(t, c.mechas, c.profissionalOrc);
      expect(json(r).erro).toBe("precisa_orcamento_aceito");
      expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
    },
  );

  it("o serviço vem do banco: um id de Mechas escrito pelo modelo não escapa da regra", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: c.mechas.toUpperCase(),
      profissional_id: c.profissionalOrc,
      inicio: horario(),
      nome_cliente: "Maria",
    });
    // Maiúsculas ou não, o mesmo uuid: a regra vale (ou o id é recusado como inválido), nunca marca.
    expect(["precisa_orcamento_aceito", "dado_invalido"]).toContain(json(r).erro);
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
  });
});

describe("OB-S2. com orçamento aceito", () => {
  it("aceito, do mesmo telefone e serviço, ainda não usado: a proposta sai", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    await orcamentoDeMechas(t, c, "aceito");
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(r.erro).toBe(false);
    expect(json(r).proposta_id).toEqual(expect.any(String));
    expect(String(json(r).resumo)).toContain("R$ 350,00");
  });

  it("depois que um agendamento confirmado usou o aceite, o mesmo aceite não vale de novo", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    await orcamentoDeMechas(t, c, "aceito");
    const p = await propor(t, c.mechas, c.profissionalOrc);
    expect(p.erro).toBe(false);
    const conf = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: json(p).proposta_id,
    });
    expect(conf.erro).toBe(false);
    const de_novo = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: c.mechas,
      profissional_id: c.profissionalOrc,
      inicio: sp(diaDeHoje(4), "10:00").toISOString(),
      nome_cliente: "Maria da Silva",
    });
    expect(json(de_novo).erro).toBe("precisa_orcamento_aceito");
  });

  it("aceito de outro telefone não vale", async () => {
    const c = await cenaOrcamentos(a, s);
    const outraConv = await abrirConversaOrc(s, c.empresa, { telefone: telefoneTeste(2) });
    const dele = await ambienteDeFerramentas(s, o, { ...c, conv: outraConv });
    await orcamentoDeMechas(dele, c, "aceito");
    const meu = await ambienteDeFerramentas(s, o, c);
    const r = await propor(meu, c.mechas, c.profissionalOrc);
    expect(json(r).erro).toBe("precisa_orcamento_aceito");
    // O dono do orçamento aceito segue podendo marcar.
    expect((await propor(dele, c.mechas, c.profissionalOrc)).erro).toBe(false);
  });

  it("aceito de outro serviço (pedido sem serviço) não vale para Mechas", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    // Orçamento aceito para outro serviço: Progressiva ("a partir de") pelo pedido do cliente.
    const pedido = await executarFerramenta(t.amb, "pedir_orcamento", {
      servico_id: c.progressiva,
      descricao: "Quero progressiva",
      respostas: ["Longo"],
    });
    expect(pedido.erro).toBe(false);
    const id = String(json(pedido).orcamento_id);
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 25_000 });
    const ac = await executarFerramenta(t.amb, "responder_orcamento", {
      orcamento_id: id,
      resposta: "aceito",
    });
    expect(ac.erro).toBe(false);
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(json(r).erro).toBe("precisa_orcamento_aceito");
  });
});

describe("OB-S3. o que não muda", () => {
  it("serviço fixo continua marcando sem orçamento", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const r = await propor(t, c.corte, c.profissional);
    expect(r.erro).toBe(false);
  });

  it("serviço 'a partir de' continua marcando sem orçamento", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const r = await propor(t, c.progressiva, c.profissionalOrc);
    expect(r.erro).toBe(false);
  });

  it("conversa sem orçamentos ligados: o tipo vem do banco, Mechas (sob orçamento) não marca e vai ao responsável", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c, { ligados: false });
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("servico_sob_orcamento");
    expect(String(json(r).orientacao)).toContain("chamar_dono");
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
    // Os outros tipos seguem como antes na mesma conversa.
    expect((await propor(t, c.corte, c.profissional)).erro).toBe(false);
  });

  it("sem o módulo de orçamentos no ambiente: a regra não atua", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c, { semModulo: true });
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(json(r).erro).not.toBe("precisa_orcamento_aceito");
  });

  it("falha ao ler o orçamento: não marca (fecha) e devolve erro_interno, como nos outros caminhos", async () => {
    const c = await cenaOrcamentos(a, s);
    const quebrado = {
      ...o.sec,
      regrasDePreco: o.sec.regrasDePreco.bind(o.sec),
      orcamentosDoCliente: async () => {
        throw new Error("falha simulada");
      },
    } as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { modulo: quebrado });
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("erro_interno");
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
  });
});

describe("OB-S4. a regra fecha quando não consegue ler o tipo do serviço", () => {
  it("serviço que não está na lista de regras (leitura vazia): recusa, sem proposta", async () => {
    const c = await cenaOrcamentos(a, s);
    const vazio = {
      ...o.sec,
      regrasDePreco: async () => [],
      orcamentosDoCliente: o.sec.orcamentosDoCliente.bind(o.sec),
    } as unknown as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { modulo: vazio });
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("servico_nao_encontrado");
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
  });

  it("serviço que não existe na lista (id de outra empresa ou inventado): recusa", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const r = await propor(t, "0198a3f0-0000-7000-8000-000000000001", c.profissionalOrc);
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("servico_nao_encontrado");
  });

  it("falha ao ler as regras: não marca e devolve erro_interno", async () => {
    const c = await cenaOrcamentos(a, s);
    const quebrado = {
      ...o.sec,
      regrasDePreco: async () => {
        throw new Error("falha simulada");
      },
    } as unknown as Orcamentos["sec"];
    const t = await ambienteDeFerramentas(s, o, c, { modulo: quebrado });
    const r = await propor(t, c.mechas, c.profissionalOrc);
    expect(json(r).erro).toBe("erro_interno");
    expect(await s.agenda.propostaAberta(t.amb.ctx)).toBeNull();
  });
});

describe("OB-S5. corrida: proposta de serviço sob orçamento sem orçamento aceito ligado", () => {
  /** Uma proposta aberta de Mechas feita direto na agenda (como se tivesse nascido sem aceite). */
  async function propostaSemAceite(c: CenaOrc): Promise<string> {
    const r = await s.agenda.proporMarcacao(
      ctxDe(c.conv),
      await vezDe(s, c.conv),
      {
        servicoId: c.mechas,
        profissionalId: c.profissionalOrc,
        inicio: sp(diaDeHoje(3), "10:00"),
        nomeCliente: "Maria da Silva",
      },
      1,
    );
    if (!r.ok) {
      throw new Error(`proposta recusada: ${r.motivo}`);
    }
    return r.propostaId;
  }

  it("confirmar_agendamento recusa e nada é agendado", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const propostaId = await propostaSemAceite(c);
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: propostaId });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("precisa_orcamento_aceito");
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
    // A proposta segue aberta (nada a desfez): o aceite não existia, o horário não foi tomado.
    expect((await s.agenda.propostaAberta(t.amb.ctx))?.id).toBe(propostaId);
  });

  it("vale também numa conversa sem orçamentos ligados (o tipo vem do banco)", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c, { ligados: false });
    const propostaId = await propostaSemAceite(c);
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: propostaId });
    expect(json(r).erro).toBe("precisa_orcamento_aceito");
    expect(await agendamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("proposta de serviço fixo e proposta com orçamento aceito ligado confirmam normalmente", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c);
    const fixa = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: c.corte,
      profissional_id: c.profissional,
      inicio: sp(diaDeHoje(3), "11:00").toISOString(),
      nome_cliente: "Maria da Silva",
    });
    expect(
      (
        await executarFerramenta(t.amb, "confirmar_agendamento", {
          proposta_id: json(fixa).proposta_id,
        })
      ).erro,
    ).toBe(false);
    await orcamentoDeMechas(t, c, "aceito");
    const p = await propor(t, c.mechas, c.profissionalOrc);
    expect(p.erro).toBe(false);
    const conf = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: json(p).proposta_id,
    });
    expect(conf.erro).toBe(false);
  });

  it("sem o módulo de orçamentos no ambiente: a confirmação é a de sempre", async () => {
    const c = await cenaOrcamentos(a, s);
    const t = await ambienteDeFerramentas(s, o, c, { semModulo: true });
    const propostaId = await propostaSemAceite(c);
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: propostaId });
    expect(json(r).erro).not.toBe("precisa_orcamento_aceito");
  });
});
