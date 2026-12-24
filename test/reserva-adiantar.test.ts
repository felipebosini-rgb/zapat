import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarConferencias } from "../src/db/conferencias.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarSecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * O "já paguei" (`adiantar`) e o endereço que a conversa de teste nunca chega a abrir (fatia B1, PR C,
 * C1 etapa 2). Banco de verdade. A conferência só se adianta uma vez por minuto, e só em cobrança
 * `aguardando` de uma empresa; a conversa de teste com conta de produção não abre checkout.
 */

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const conferencias = () => criarConferencias({ comEmpresa: a.comEmpresa });
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Faz a cobrança parecer parada há 61 s (o trigger de `atualizado_em` fica desligado só nesta transação). */
async function pararHa61s(m: Mundo, cobrancaId: string): Promise<void> {
  await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.cobrancas DISABLE TRIGGER cobrancas_2_atualizado_em");
    await c.query(
      "UPDATE public.cobrancas SET atualizado_em = clock_timestamp() - interval '61 seconds' WHERE id = $1",
      [cobrancaId],
    );
    await c.query("ALTER TABLE public.cobrancas ENABLE TRIGGER cobrancas_2_atualizado_em");
  });
}

describe("PG64a. 'já paguei' com cobrança aguardando", () => {
  it("só adianta depois de 60 s parada, e uma vez por minuto", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    // Logo depois de criar o endereço, a 1ª conferência já é a do minuto 1: nada a adiantar.
    expect(await conferencias().adiantar(m.empresa, r.cobrancaId)).toBe(false);

    await pararHa61s(m, r.cobrancaId);
    expect(await conferencias().adiantar(m.empresa, r.cobrancaId)).toBe(true);
    const depois = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(depois?.conferir_em).not.toBeNull();
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
    // Logo em seguida, de novo: falso.
    expect(await conferencias().adiantar(m.empresa, r.cobrancaId)).toBe(false);
  });
});

describe("C1-14. 'já paguei' que não adianta nada", () => {
  it("criando, paga e encerrada, e a cobrança de outra empresa: falso, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const outra = await mundoPagamento(a);

    const criando = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await pararHa61s(m, criando.cobrancaId);
    expect(await conferencias().adiantar(m.empresa, criando.cobrancaId)).toBe(false);
    expect(
      (await cobrancaDoAgendamento(a, m.empresa, criando.agendamentoId))?.conferir_em,
    ).toBeNull();

    const paga = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      checkout: true,
    });
    // O pagamento aprovado pelo caminho normal (o resolver): a cobrança vai a `paga`.
    expect(
      await pagamentos().resolver(m.empresa, paga.cobrancaId, aprovado(paga.referencia, "900001")),
    ).toEqual({ efeito: "confirmado" });
    expect((await cobrancaDoAgendamento(a, m.empresa, paga.agendamentoId))?.estado).toBe("paga");
    await pararHa61s(m, paga.cobrancaId);
    expect(await conferencias().adiantar(m.empresa, paga.cobrancaId)).toBe(false);

    const aguardando = await semearReserva(a, outra, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(3),
      checkout: true,
    });
    await pararHa61s(outra, aguardando.cobrancaId);
    expect(await conferencias().adiantar(m.empresa, aguardando.cobrancaId)).toBe(false);
    expect(await conferencias().adiantar(outra.empresa, aguardando.cobrancaId)).toBe(true);
  });
});

describe("C1-12 e C1-13. conversa de teste: a conta de produção nunca abre checkout", () => {
  /** Uma secretária que cobra pela conta do ambiente pedido. */
  function secretariaComConta(ambiente: "producao" | "teste"): Secretaria {
    return {
      ...s,
      agenda: criarSecretariaAgenda({
        comEmpresa: a.comEmpresa,
        cofre: obterCofre(),
        cobranca: { ambiente },
      }),
    };
  }

  async function reservaDeTeste(
    m: Mundo,
    canal: "simulador" | "whatsapp",
    ambiente: "producao" | "teste",
  ) {
    const sComConta = secretariaComConta(ambiente);
    const c = await abrirConversa(s, m.empresa, {
      canal,
      telefone: canal === "simulador" ? telefoneTeste(1) : telefoneReal(1),
    });
    const p = await sComConta.agenda.proporMarcacao(
      ctxDe(c),
      await vezDe(sComConta, c),
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, "10:00"),
        nomeCliente: "Teste",
      },
      1,
    );
    if (!p.ok) {
      throw new Error(`proposta recusada: ${p.motivo}`);
    }
    const r = await sComConta.agenda.confirmarProposta(
      ctxDe(c),
      await vezDe(sComConta, c),
      p.propostaId,
    );
    if (!r.ok) {
      throw new Error(`confirmação recusada: ${r.motivo}`);
    }
    return { agendamentoId: r.agendamentoId, situacao: r.pagamento?.situacao };
  }

  it("simulador com conta de produção: teste, sem checkout, adiantar falso", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaDeTeste(m, "simulador", "producao");
    expect(r.situacao).toBe("teste");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(cobranca?.estado).toBe("criando");
    const id = cobranca?.id ?? "";
    expect(await pagamentos().dadosDoCheckout(m.empresa, id)).toBeNull();
    await pararHa61s(m, id);
    expect(await conferencias().adiantar(m.empresa, id)).toBe(false);
  });

  it("simulador com conta de teste: abre o checkout normalmente", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await ligarConexao(a, m.empresa, { ambiente: "teste" });
    const r = await reservaDeTeste(m, "simulador", "teste");
    expect(r.situacao).toBe("abrindo");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    const dados = await pagamentos().dadosDoCheckout(m.empresa, cobranca?.id ?? "");
    expect(dados).not.toBeNull();
    expect(dados?.valorCentavos).toBe(8000);
  });

  it("whatsapp com conta de produção: abre o checkout (a barreira é só para conversa de teste)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaDeTeste(m, "whatsapp", "producao");
    expect(r.situacao).toBe("abrindo");
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, r.agendamentoId);
    expect(await pagamentos().dadosDoCheckout(m.empresa, cobranca?.id ?? "")).not.toBeNull();
  });
});
