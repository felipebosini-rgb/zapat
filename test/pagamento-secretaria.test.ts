import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarCobrancaNaTransacao } from "../src/db/cobrancas.ts";
import type { Conversa } from "../src/db/secretaria-conversas.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import {
  type AmbienteFerramentasDono,
  executarFerramentaDono,
} from "../src/modo-dono/ferramentas-dono.ts";
import {
  type AmbienteFerramentas,
  executarFerramenta,
  type ResultadoFerramenta,
} from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { abrirConversaDono, type CenaDono, cenaDono, vezDono } from "./ajudantes/modo-dono.ts";
import {
  cobrarOnline,
  confirmarComPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  semearReserva,
  statusDoAgendamento,
} from "./ajudantes/pagamento.ts";
import {
  abrirConversa,
  clienteDoTelefone,
  contar,
  ctxDe,
  propostasDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * A secretária e o cancelamento de atendimento pago, o serviço que passa a cobrar, o limite de
 * futuros e o Modo Dono com a reserva ainda sem pagamento (fatia B1, PR A, etapa 2b). Banco de
 * verdade; a conversa é a do WhatsApp (`telefoneReal`), e o pagamento chega pelos helpers.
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

const DIA = diaDeHoje(3);
const NOME = "Maria da Silva";
const SEQ = 1;

/** Uma conversa do WhatsApp do cliente de número `n` (o mesmo telefone da reserva dele). */
const conversaDe = (m: Mundo, n: number): Promise<Conversa> =>
  abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(n) });

/** Propõe marcar pela secretária (a vez do turno da conversa). */
async function proporMarcar(m: Mundo, c: Conversa, servicoId: string, hora: string) {
  return s.agenda.proporMarcacao(
    ctxDe(c),
    await vezDe(s, c),
    { servicoId, profissionalId: m.profissional, inicio: sp(DIA, hora), nomeCliente: NOME },
    SEQ,
  );
}

/** Propõe e confirma marcar; devolve o id do agendamento novo (falha se algo for recusado). */
async function marcarAgora(
  m: Mundo,
  c: Conversa,
  servicoId: string,
  hora: string,
): Promise<string> {
  const p = await proporMarcar(m, c, servicoId, hora);
  if (!p.ok) {
    throw new Error(`proposta recusada: ${p.motivo}`);
  }
  const conf = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), p.propostaId);
  if (!conf.ok) {
    throw new Error(`confirmação recusada: ${conf.motivo}`);
  }
  return conf.agendamentoId;
}

/**
 * Um agendamento de origem "secretaria" que está `proposto` (e a cobrança dele), como ficaria se
 * a secretária tivesse marcado antes de o serviço passar a cobrar. Só o banco: é a semente.
 */
async function semearPropostoDaSecretaria(m: Mundo, inicio: Date, telefone: string): Promise<void> {
  const clienteId = await clienteDoTelefone(a, m.empresa, telefone);
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $4::timestamptz + interval '30 minutes',
                                       '[)'),
                 'proposto', $5, 8000, 'secretaria', $6)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          m.servicoPago,
          inicio,
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
          clienteId,
        ],
      );
      await criarCobrancaNaTransacao(tx, {
        empresaId: m.empresa,
        agendamentoId: rows[0]?.id ?? "",
        conexaoId: m.conexao,
        valorCentavos: 8000,
      });
    },
    { atorId: ATOR_SECRETARIA },
  );
}

// ---------------------------------------------------------------------------------------------
// As ferramentas da secretária (o laço), montadas como em secretaria-ferramentas.test.ts
// ---------------------------------------------------------------------------------------------

async function ambienteDeConversa(c: Conversa): Promise<AmbienteFerramentas> {
  const vez = await s.conversas.pegarVez(c.empresaId, c.id);
  if (vez === null) {
    throw new Error("sem a vez");
  }
  return {
    ctx: ctxDe(c),
    vez,
    agenda: s.agenda,
    conversas: s.conversas,
    log: { error: () => undefined },
    conferirConfirmacao: async () => true,
    pedirReforco: async () => "subiu",
    turno: { chamouDono: false, resumoDaProposta: null },
  };
}

const json = (r: ResultadoFerramenta): Record<string, unknown> =>
  JSON.parse(r.conteudo) as Record<string, unknown>;

// ---------------------------------------------------------------------------------------------

describe("PG36. cancelar atendimento pago pela secretária", () => {
  it("propor o cancelamento de um pago: 'pago_fale_com_a_empresa' antes de olhar o prazo; nada gravado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const c = await conversaDe(m, 1);
    const res = await s.agenda.proporCancelamento(
      ctxDe(c),
      await vezDe(s, c),
      r.agendamentoId,
      SEQ,
    );
    expect(res).toEqual({ ok: false, motivo: "pago_fale_com_a_empresa" });
    expect(await propostasDe(a, m.empresa)).toHaveLength(0);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("também depois de uma e de duas remarcações: a cadeia inteira continua paga", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const c = await conversaDe(m, 1);
    let atual = r.agendamentoId;
    for (const hora of ["11:00", "14:00"]) {
      const p = await s.agenda.proporRemarcacao(
        ctxDe(c),
        await vezDe(s, c),
        atual,
        { inicio: sp(DIA, hora) },
        SEQ,
      );
      expect(p.ok).toBe(true);
      if (!p.ok) {
        throw new Error("sem proposta");
      }
      const conf = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), p.propostaId);
      expect(conf).toMatchObject({ ok: true, tipo: "remarcar" });
      if (conf.ok) {
        atual = conf.agendamentoId;
      }
      expect(await s.agenda.proporCancelamento(ctxDe(c), await vezDe(s, c), atual, SEQ)).toEqual({
        ok: false,
        motivo: "pago_fale_com_a_empresa",
      });
    }
    expect(await statusDoAgendamento(a, m.empresa, atual)).toBe("confirmado");
  });

  it("horário que não é pago (serviço sem cobrança) cancela como hoje, na proposta e na confirmação", async () => {
    const m = await mundoPagamento(a, { semCobrar: true });
    const c = await conversaDe(m, 1);
    const id = await marcarAgora(m, c, m.servicoLivre, "10:00");
    const p = await s.agenda.proporCancelamento(ctxDe(c), await vezDe(s, c), id, SEQ);
    expect(p.ok).toBe(true);
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    const conf = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), p.propostaId);
    expect(conf).toMatchObject({ ok: true, tipo: "cancelar" });
    expect(await statusDoAgendamento(a, m.empresa, id)).toBe("cancelado");
  });
});

describe("serviço que passou a cobrar online", () => {
  it("propor marcar de serviço pago: 'exige_pagamento', sem proposta, mesmo para quem tem cadastro", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    expect(await proporMarcar(m, c, m.servicoPago, "10:00")).toEqual({
      ok: false,
      motivo: "exige_pagamento",
    });
    expect(await propostasDe(a, m.empresa)).toHaveLength(0);
  });

  it("confirmar depois de o serviço passar a cobrar: 'exige_pagamento', proposta indisponível, sem cliente novo nem agendamento", async () => {
    const m = await mundoPagamento(a, { semCobrar: true });
    const c = await conversaDe(m, 1);
    const p = await proporMarcar(m, c, m.servicoPago, "10:00");
    expect(p.ok).toBe(true);
    if (!p.ok) {
      throw new Error("sem proposta");
    }
    await cobrarOnline(a, m.empresa, m.servicoPago);
    const clientesAntes = await contar(a, m.empresa, "clientes");
    const agendamentosAntes = await contar(a, m.empresa, "agendamentos");

    const conf = await s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), p.propostaId);
    expect(conf).toEqual({ ok: false, motivo: "exige_pagamento" });
    const [proposta] = await propostasDe(a, m.empresa);
    expect(proposta?.estado).toBe("indisponivel");
    expect(await contar(a, m.empresa, "clientes")).toBe(clientesAntes);
    expect(await contar(a, m.empresa, "agendamentos")).toBe(agendamentosAntes);
  });
});

describe("textos das recusas na ferramenta", () => {
  it("propor um pago e cancelar um pago: os códigos e os textos certos", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const c = await conversaDe(m, 1);
    const amb = await ambienteDeConversa(c);

    const proposta = await executarFerramenta(amb, "propor_agendamento", {
      servico_id: m.servicoPago,
      profissional_id: m.profissional,
      inicio: sp(DIA, "14:00").toISOString(),
      nome_cliente: NOME,
    });
    expect(proposta.erro).toBe(true);
    expect(json(proposta)).toEqual({
      erro: "exige_pagamento",
      orientacao:
        "Este serviço é pago ao reservar e ainda não dá para marcar por aqui: use chamar_dono.",
    });

    const cancelamento = await executarFerramenta(amb, "cancelar", {
      agendamento_id: r.agendamentoId,
    });
    expect(cancelamento.erro).toBe(true);
    expect(json(cancelamento)).toEqual({
      erro: "pago_fale_com_a_empresa",
      orientacao:
        "Este atendimento já foi pago: não cancele. Use chamar_dono para o responsável combinar o cancelamento com o cliente.",
    });
  });
});

describe("o limite de futuros conta o proposto", () => {
  it("três confirmados e um proposto da secretária: a próxima proposta recusa por limite; sem o proposto, passa", async () => {
    const m = await mundoPagamento(a);
    const c = await conversaDe(m, 1);
    for (const hora of ["14:00", "15:00", "16:00"]) {
      await marcarAgora(m, c, m.servicoLivre, hora);
    }
    const sem = await proporMarcar(m, c, m.servicoLivre, "11:00");
    expect(sem.ok).toBe(true);

    await semearPropostoDaSecretaria(m, sp(DIA, "10:00"), fone(1));
    expect(await proporMarcar(m, c, m.servicoLivre, "11:00")).toEqual({
      ok: false,
      motivo: "limite_agendamentos",
    });
  });
});

describe("Modo Dono: a reserva ainda sem pagamento na agenda", () => {
  let c: CenaDono;

  beforeEach(async () => {
    c = await cenaDono(a);
  });

  it("ver_agenda marca só a proposta com 'aguardando_pagamento'; cancelar a proposta continua recusado", async () => {
    await cobrarOnline(a, c.empresa, c.corte);
    const conexao = await ligarConexao(a, c.empresa);
    const m: Mundo = {
      empresa: c.empresa,
      servicoPago: c.corte,
      servicoLivre: c.corte,
      profissional: c.profissional,
      conexao,
    };
    const dia = diaDeHoje(12);
    await semearReserva(a, m, { inicio: sp(dia, "10:00"), telefone: fone(1), nome: NOME });
    const paga = await semearReserva(a, m, {
      inicio: sp(dia, "11:00"),
      telefone: fone(2),
      nome: "Ana Paga",
    });
    await confirmarComPagamento(a, m, paga);

    const vez = await vezDono(c, await abrirConversaDono(c));
    const amb: AmbienteFerramentasDono = {
      ctx: { empresaId: vez.empresaId, contaId: vez.contaId, conversaDonoId: vez.conversaDonoId },
      vez,
      acoes: c.m.acoes,
      mensagensDoDono: [],
      log: { error: () => undefined },
      pedirReforco: async () => "nao_disponivel",
      turno: { preparou: false, resumo: null },
    };
    const agenda = await executarFerramentaDono(amb, "ver_agenda", { dia });
    expect(agenda.erro).toBe(false);
    const itens = JSON.parse(agenda.conteudo).itens as Array<Record<string, unknown>>;
    const proposto = itens.find((i) => i.cliente === NOME);
    const confirmado = itens.find((i) => i.cliente === "Ana Paga");
    expect(proposto).toMatchObject({ tipo: "atendimento", aguardando_pagamento: true });
    expect(proposto).not.toHaveProperty("aguardandoPagamento");
    expect(confirmado).toBeDefined();
    expect(confirmado).not.toHaveProperty("aguardando_pagamento");
    expect(confirmado).not.toHaveProperty("aguardandoPagamento");

    // A reserva não está decidida: aguarda o pagamento. Cancelar e remarcar dizem isso (D5).
    const cancela = await executarFerramentaDono(amb, "preparar_cancelamento", {
      agendamento: String(proposto?.codigo),
    });
    expect(cancela.erro).toBe(true);
    expect(JSON.parse(cancela.conteudo)).toMatchObject({ erro: "aguardando_pagamento" });
    const remarca = await executarFerramentaDono(amb, "preparar_remarcacao", {
      agendamento: String(proposto?.codigo),
      dia,
      hora: "15:00",
    });
    expect(remarca.erro).toBe(true);
    expect(JSON.parse(remarca.conteudo)).toMatchObject({ erro: "aguardando_pagamento" });
  });
});
