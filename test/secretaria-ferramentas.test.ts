import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PropostaAberta } from "../src/db/secretaria-agenda.ts";
import type { Conversa } from "../src/db/secretaria-conversas.ts";
import {
  type AmbienteFerramentas,
  executarFerramenta,
  type ResultadoFerramenta,
  VezPerdidaNoTurno,
} from "../src/secretaria/ferramentas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { agendamentosDe, type MundoLink } from "./ajudantes/link-marcacao.ts";
import {
  abrirConversa,
  ctxDe,
  envelhecerVez,
  guardarVez,
  mundoSecretaria,
  type Secretaria,
  secretariaDe,
  semearAgendamentoDaSecretaria,
  telefoneReal,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(6);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Montagem {
  readonly m: MundoLink;
  readonly conversa: Conversa;
  readonly amb: AmbienteFerramentas;
  readonly logs: Array<Record<string, string | number | boolean>>;
  readonly chamadas: { confirmacao: number; reforco: number };
  confirmacaoPermitida: boolean;
}

/** O ambiente de ferramentas do laço, com a vez pega e o "sim" do cliente controlado pelo teste. */
async function montar(
  o: { telefone?: string; reforco?: "subiu" | "ja_em_reforco" | "nao_disponivel" } = {},
  mundo?: MundoLink,
): Promise<Montagem> {
  const m = mundo ?? (await mundoSecretaria(a));
  const conversa = await abrirConversa(s, m.empresa, { telefone: o.telefone ?? telefoneTeste(1) });
  const vez = await s.conversas.pegarVez(m.empresa, conversa.id);
  if (vez === null) {
    throw new Error("sem a vez");
  }
  guardarVez(vez);
  const logs: Array<Record<string, string | number | boolean>> = [];
  const chamadas = { confirmacao: 0, reforco: 0 };
  const montagem: Montagem = {
    m,
    conversa,
    logs,
    chamadas,
    confirmacaoPermitida: true,
    amb: {
      ctx: ctxDe(conversa),
      vez,
      agenda: s.agenda,
      conversas: s.conversas,
      log: { error: (campos) => void logs.push(campos) },
      conferirConfirmacao: async (_: PropostaAberta) => {
        chamadas.confirmacao += 1;
        return montagem.confirmacaoPermitida;
      },
      pedirReforco: async () => {
        chamadas.reforco += 1;
        return o.reforco ?? "subiu";
      },
      turno: { chamouDono: false, resumoDaProposta: null },
    },
  };
  return montagem;
}

const json = (r: ResultadoFerramenta): Record<string, unknown> =>
  JSON.parse(r.conteudo) as Record<string, unknown>;

const AMANHA = () => diaDeHoje(3);

describe("P3 ferramentas: leitura (ver_servicos, ver_horarios, meus_agendamentos)", () => {
  it("ver_servicos lista os serviços com preço em texto e os profissionais", async () => {
    const t = await montar();
    const r = await executarFerramenta(t.amb, "ver_servicos", {});
    expect(r.erro).toBe(false);
    expect(json(r)).toEqual({
      servicos: [
        {
          id: t.m.servico,
          nome: "Corte",
          duracao_min: 30,
          preco: "R$ 50,00",
          profissionais: [{ id: t.m.profissional, nome: "Ju" }],
        },
      ],
    });
  });

  it("ver_servicos com 'informar preços' desligado não dá o valor", async () => {
    const t = await montar();
    await s.config.salvarConfigSecretaria(t.m.empresa, a.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: false,
      informacoesNegocio: null,
    });
    const r = await executarFerramenta(t.amb, "ver_servicos", {});
    const servicos = json(r).servicos as Array<{ preco: string }>;
    expect(servicos[0]?.preco).toBe("o estabelecimento informa");
    // Os uuids do conteúdo podem conter "50" por acaso: tirá-los antes de procurar o valor.
    const semIds = r.conteudo.replaceAll(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      "",
    );
    expect(semIds).not.toContain("50");
  });

  it("ver_horarios devolve só horários livres, com a hora local, e some o que está ocupado", async () => {
    const t = await montar();
    const dia = AMANHA();
    await inserirAgendamento(a, {
      empresa: t.m.empresa,
      profissional: t.m.profissional,
      servico: t.m.servico,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const r = await executarFerramenta(t.amb, "ver_horarios", { servico_id: t.m.servico, dia });
    expect(r.erro).toBe(false);
    const horarios = json(r).horarios as Array<{
      hora: string;
      inicio: string;
      profissional: string;
    }>;
    expect(horarios.length).toBeGreaterThan(5);
    expect(horarios.length).toBeLessThanOrEqual(40);
    expect(horarios.map((h) => h.hora)).toContain("09:00");
    expect(horarios.map((h) => h.hora)).not.toContain("10:00");
    expect(horarios.every((h) => /^\d{4}-\d{2}-\d{2}T.*Z$/.test(h.inicio))).toBe(true);
    // Nenhum motivo, de nenhum tipo.
    expect(r.conteudo).not.toMatch(/ocupad|compromisso|bloque|motivo|agendad/i);
  });

  it("ver_horarios fora da janela ou sem vaga: lista vazia com observação, não é erro", async () => {
    const t = await montar();
    const r = await executarFerramenta(t.amb, "ver_horarios", {
      servico_id: t.m.servico,
      dia: diaDeHoje(200),
    });
    expect(r.erro).toBe(false);
    expect(json(r).horarios).toEqual([]);
    expect(json(r).observacao).toBeTypeOf("string");
  });

  it("ver_horarios: dia ou id em formato inválido dão dado_invalido", async () => {
    const t = await montar();
    for (const entrada of [
      { servico_id: t.m.servico, dia: "amanhã" },
      { servico_id: t.m.servico, dia: "2026-13-45" },
      { servico_id: "nao-e-uuid", dia: AMANHA() },
      { servico_id: t.m.servico, dia: AMANHA(), profissional_id: "x" },
    ]) {
      const r = await executarFerramenta(t.amb, "ver_horarios", entrada);
      expect(r.erro).toBe(true);
      expect(json(r).erro).toBe("dado_invalido");
    }
  });

  it("id de serviço de outra empresa dá exatamente a mesma recusa do id inexistente (R2)", async () => {
    const t = await montar();
    const outro = await mundoSecretaria(a, { nome: "Salão Vizinho" });
    const deOutra = await executarFerramenta(t.amb, "ver_horarios", {
      servico_id: outro.servico,
      dia: AMANHA(),
    });
    const inexistente = await executarFerramenta(t.amb, "ver_horarios", {
      servico_id: "0198a000-0000-7000-8000-000000000001",
      dia: AMANHA(),
    });
    expect(deOutra).toEqual(inexistente);
    expect(deOutra.erro).toBe(true);
    expect(json(deOutra).erro).toBe("servico_nao_encontrado");
    // Profissional de outra empresa, num serviço válido, idem.
    const profOutro = await executarFerramenta(t.amb, "ver_horarios", {
      servico_id: t.m.servico,
      dia: AMANHA(),
      profissional_id: outro.profissional,
    });
    expect(json(profOutro).erro).toBe("profissional_nao_encontrado");
  });

  it("meus_agendamentos traz só os do telefone da conversa (R2)", async () => {
    const t = await montar({ telefone: telefoneTeste(1) });
    const dia = AMANHA();
    await semearAgendamentoDaSecretaria(a, t.m, {
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
      telefone: telefoneTeste(1),
      nome: "Dono Do Telefone",
    });
    await semearAgendamentoDaSecretaria(a, t.m, {
      inicio: sp(dia, "11:00"),
      fim: sp(dia, "11:30"),
      telefone: telefoneReal(77),
      nome: "Outra Pessoa Marcador",
    });
    const r = await executarFerramenta(t.amb, "meus_agendamentos", {});
    const lista = json(r).agendamentos as Array<{ hora: string; servico: string }>;
    expect(lista).toHaveLength(1);
    expect(lista[0]?.hora).toBe("09:00");
    expect(r.conteudo).not.toContain("Outra Pessoa");
    expect(r.conteudo).not.toContain("Dono Do Telefone");
  });
});

describe("P3 ferramentas: entrada estrita e contexto", () => {
  it("campo a mais é recusado, nunca ignorado (empresa, telefone, cliente, preço, desconto)", async () => {
    const t = await montar();
    const extras = [
      { empresa_id: t.m.empresa },
      { telefone: "+5511999990000" },
      { cliente_id: "0198a000-0000-7000-8000-000000000001" },
      { preco_centavos: 1 },
      { desconto: 10 },
    ];
    for (const extra of extras) {
      const r = await executarFerramenta(t.amb, "ver_horarios", {
        servico_id: t.m.servico,
        dia: AMANHA(),
        ...extra,
      });
      expect(r.erro, JSON.stringify(Object.keys(extra))).toBe(true);
      expect(json(r).erro).toBe("entrada_invalida");
      const p = await executarFerramenta(t.amb, "propor_agendamento", {
        servico_id: t.m.servico,
        profissional_id: t.m.profissional,
        inicio: sp(AMANHA(), "09:00").toISOString(),
        nome_cliente: "Maria",
        ...extra,
      });
      expect(json(p).erro).toBe("entrada_invalida");
    }
    expect((await executarFerramenta(t.amb, "ver_servicos", { x: 1 })).erro).toBe(true);
    expect((await executarFerramenta(t.amb, "meus_agendamentos", { telefone: "1" })).erro).toBe(
      true,
    );
  });

  it("tipos errados e campos faltando são recusados", async () => {
    const t = await montar();
    for (const [nome, entrada] of [
      ["ver_horarios", { servico_id: 1, dia: "2026-12-20" }],
      ["ver_horarios", { dia: "2026-12-20" }],
      ["propor_agendamento", { servico_id: t.m.servico }],
      ["confirmar_agendamento", {}],
      ["confirmar_agendamento", { proposta_id: 5 }],
      ["cancelar", null],
      ["cancelar", "texto"],
      ["chamar_dono", { motivo: "desconto" }],
    ] as const) {
      const r = await executarFerramenta(t.amb, nome, entrada);
      expect(r.erro, nome).toBe(true);
      expect(json(r).erro).toBe("entrada_invalida");
    }
  });

  it("ferramenta que não existe é recusada", async () => {
    const t = await montar();
    const r = await executarFerramenta(t.amb, "apagar_agenda", {});
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("ferramenta_desconhecida");
    expect((await executarFerramenta(t.amb, "__proto__", {})).erro).toBe(true);
  });

  it("a empresa e o telefone vêm sempre do contexto da conversa, nunca da entrada", async () => {
    const t = await montar({ telefone: telefoneTeste(1) });
    const outro = await mundoSecretaria(a, { nome: "Salão Vizinho" });
    const dia = AMANHA();
    // Uma proposta com ids da outra empresa não cria nada em nenhuma.
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: outro.servico,
      profissional_id: outro.profissional,
      inicio: sp(dia, "09:00").toISOString(),
      nome_cliente: "Maria",
    });
    expect(r.erro).toBe(true);
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.propostas_agendamento",
    );
    expect(rows[0]?.n).toBe(0);
  });
});

describe("P3/P5 ferramentas: propor e confirmar (R5, R1, R3, R4)", () => {
  async function proporOk(t: Montagem, hora = "09:00", dia = AMANHA()) {
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: t.m.servico,
      profissional_id: t.m.profissional,
      inicio: sp(dia, hora).toISOString(),
      nome_cliente: "Maria da Silva",
    });
    expect(r.erro, r.conteudo).toBe(false);
    return json(r) as { proposta_id: string; resumo: string; vale_por_minutos: number };
  }

  it("propor devolve o resumo canônico (preço do serviço) e não ocupa a agenda", async () => {
    const t = await montar();
    const p = await proporOk(t);
    expect(p.vale_por_minutos).toBe(15);
    expect(p.resumo).toContain("Corte com Ju");
    expect(p.resumo).toContain("09:00");
    expect(p.resumo).toContain("R$ 50,00");
    expect(t.amb.turno.resumoDaProposta).toBe(p.resumo);
    expect(await agendamentosDe(a, t.m.empresa)).toHaveLength(0);
  });

  it("propor num horário ocupado: horario_indisponivel, sem dizer por quê", async () => {
    const t = await montar();
    const dia = AMANHA();
    await inserirAgendamento(a, {
      empresa: t.m.empresa,
      profissional: t.m.profissional,
      servico: t.m.servico,
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
    });
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: t.m.servico,
      profissional_id: t.m.profissional,
      inicio: sp(dia, "09:00").toISOString(),
      nome_cliente: "Maria",
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("horario_indisponivel");
    expect(t.amb.turno.resumoDaProposta).toBeNull();
  });

  it("propor com início fora de minuto inteiro ou texto qualquer: dado_invalido", async () => {
    const t = await montar();
    for (const inicio of [
      "amanhã às 9",
      sp(AMANHA(), "09:00").toISOString().replace(":00.000Z", ":30.500Z"),
    ]) {
      const r = await executarFerramenta(t.amb, "propor_agendamento", {
        servico_id: t.m.servico,
        profissional_id: t.m.profissional,
        inicio,
        nome_cliente: "Maria",
      });
      expect(json(r).erro).toBe("dado_invalido");
    }
  });

  it("confirmar sem o 'sim' do cliente: recusa e nada grava na agenda (R5)", async () => {
    const t = await montar();
    const p = await proporOk(t);
    t.confirmacaoPermitida = false;
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: p.proposta_id,
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("sem_confirmacao_do_cliente");
    expect(t.chamadas.confirmacao).toBe(1);
    expect(await agendamentosDe(a, t.m.empresa)).toHaveLength(0);
  });

  it("confirmar com o 'sim' conferido grava com origem 'secretaria' e o preço do serviço", async () => {
    const t = await montar();
    const p = await proporOk(t);
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: p.proposta_id,
    });
    expect(r.erro, r.conteudo).toBe(false);
    expect(json(r)).toMatchObject({ ok: true, tipo: "marcar", repetido: false });
    const todos = await agendamentosDe(a, t.m.empresa);
    expect(todos).toHaveLength(1);
    expect(todos[0]).toMatchObject({
      origem: "secretaria",
      status: "confirmado",
      preco_centavos: 5000,
    });
    expect(t.amb.turno.resumoDaProposta).toBeNull();
  });

  it("confirmar de novo a mesma proposta é idempotente e nunca grava outro", async () => {
    const t = await montar();
    const p = await proporOk(t);
    await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: p.proposta_id });
    const de_novo = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: p.proposta_id,
    });
    expect(json(de_novo)).toMatchObject({ ok: true, repetido: true });
    expect(await agendamentosDe(a, t.m.empresa)).toHaveLength(1);
  });

  it("confirmar um id inventado ou de outra conversa: proposta_nao_encontrada, sem consultar o 'sim'", async () => {
    const t = await montar();
    const outra = await abrirConversa(s, t.m.empresa, { telefone: telefoneTeste(2) });
    const vezOutra = await s.conversas.pegarVez(t.m.empresa, outra.id);
    if (vezOutra === null) {
      throw new Error("sem a vez");
    }
    const tOutra: Montagem = {
      ...t,
      conversa: outra,
      amb: {
        ...t.amb,
        ctx: ctxDe(outra),
        vez: vezOutra,
        turno: { chamouDono: false, resumoDaProposta: null },
      },
    };
    const deOutra = await proporOk(tOutra);
    for (const id of ["0198a000-0000-7000-8000-000000000001", deOutra.proposta_id]) {
      const r = await executarFerramenta(t.amb, "confirmar_agendamento", { proposta_id: id });
      expect(r.erro).toBe(true);
      expect(json(r).erro).toBe("proposta_nao_encontrada");
    }
    expect(await agendamentosDe(a, t.m.empresa)).toHaveLength(0);
  });

  it("horário tomado entre a proposta e o sim: horario_indisponivel (R1/R3 no banco)", async () => {
    const t = await montar();
    const dia = AMANHA();
    const p = await proporOk(t, "09:00", dia);
    await inserirAgendamento(a, {
      empresa: t.m.empresa,
      profissional: t.m.profissional,
      servico: t.m.servico,
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
    });
    const r = await executarFerramenta(t.amb, "confirmar_agendamento", {
      proposta_id: p.proposta_id,
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("horario_indisponivel");
    expect(await agendamentosDe(a, t.m.empresa)).toHaveLength(1);
  });

  it("limite de 4: a quinta proposta recusa e o backend chama o dono sozinho", async () => {
    const t = await montar();
    for (let i = 0; i < 4; i += 1) {
      await semearAgendamentoDaSecretaria(a, t.m, {
        inicio: sp(diaDeHoje(5 + i), "09:00"),
        fim: sp(diaDeHoje(5 + i), "09:30"),
        telefone: telefoneTeste(1),
      });
    }
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: t.m.servico,
      profissional_id: t.m.profissional,
      inicio: sp(diaDeHoje(12), "10:00").toISOString(),
      nome_cliente: "Maria",
    });
    expect(r.erro).toBe(true);
    expect(json(r).erro).toBe("limite_agendamentos");
    expect(t.amb.turno.chamouDono).toBe(true);
    const c = await s.conversas.lerConversa(t.m.empresa, t.conversa.id);
    expect(c?.estado).toBe("precisa_do_dono");
    expect(c?.motivoDono).toBe("limite_agendamentos");
    // Depois disso nenhuma outra ferramenta mexe na agenda.
    const depois = await executarFerramenta(t.amb, "ver_servicos", {});
    expect(depois.erro).toBe(true);
    expect(json(depois).erro).toBe("conversa_com_o_responsavel");
  });
});

describe("C1 motivos novos das ferramentas: código e texto exatos, cada um pelo caminho dele", () => {
  const PAGAMENTO_INDISPONIVEL = {
    codigo: "pagamento_indisponivel",
    orientacao: "O pagamento online não está disponível agora: use chamar_dono.",
  };
  const LIMITE_RESERVAS = {
    codigo: "limite_reservas",
    orientacao:
      "O cliente já tem 2 reservas aguardando pagamento: ele precisa pagar ou desistir de uma antes.",
  };
  const PAGAMENTO_MUDOU = {
    codigo: "pagamento_mudou",
    orientacao: "A forma de pagamento deste serviço mudou: refaça a proposta e peça um novo sim.",
  };
  const ORCAMENTO_USADO = {
    codigo: "orcamento_usado",
    orientacao: "Este orçamento já foi usado em outro atendimento: refaça a proposta.",
  };
  const AGUARDANDO_PAGAMENTO = {
    codigo: "aguardando_pagamento",
    orientacao:
      "Esta reserva ainda aguarda pagamento e não pode ser remarcada: desista dela e faça outra.",
  };

  /** Propõe pela ferramenta (com a agenda real) e devolve o id da proposta. */
  async function propostaDe(t: Montagem): Promise<string> {
    const r = await executarFerramenta(t.amb, "propor_agendamento", {
      servico_id: t.m.servico,
      profissional_id: t.m.profissional,
      inicio: sp(AMANHA(), "09:00").toISOString(),
      nome_cliente: "Maria da Silva",
    });
    expect(r.erro, r.conteudo).toBe(false);
    return (json(r) as { proposta_id: string }).proposta_id;
  }

  /** A agenda real, com um método trocado para devolver só o motivo pedido (o caminho da ferramenta é o real). */
  function comMotivo(
    t: Montagem,
    metodo: "confirmarProposta" | "proporMarcacao" | "proporRemarcacao",
    motivo: string,
  ): Montagem["amb"] {
    const agenda = {
      ...t.amb.agenda,
      [metodo]: async () => ({ ok: false, motivo }),
    } as typeof t.amb.agenda;
    return { ...t.amb, agenda };
  }

  it("confirmar_agendamento: pagamento_indisponivel, limite_reservas, pagamento_mudou e orcamento_usado", async () => {
    const casos: [string, typeof PAGAMENTO_MUDOU][] = [
      ["pagamento_indisponivel", PAGAMENTO_INDISPONIVEL],
      ["limite_reservas", LIMITE_RESERVAS],
      ["pagamento_mudou", PAGAMENTO_MUDOU],
      ["orcamento_usado", ORCAMENTO_USADO],
    ];
    for (const [motivo, esperado] of casos) {
      const t = await montar();
      const propostaId = await propostaDe(t);
      const r = await executarFerramenta(
        comMotivo(t, "confirmarProposta", motivo),
        "confirmar_agendamento",
        { proposta_id: propostaId },
      );
      expect(r.erro, motivo).toBe(true);
      expect(json(r), motivo).toEqual({ erro: esperado.codigo, orientacao: esperado.orientacao });
    }
  });

  it("propor_agendamento: pagamento_indisponivel e limite_reservas", async () => {
    for (const [motivo, esperado] of [
      ["pagamento_indisponivel", PAGAMENTO_INDISPONIVEL],
      ["limite_reservas", LIMITE_RESERVAS],
    ] as const) {
      const t = await montar();
      const r = await executarFerramenta(
        comMotivo(t, "proporMarcacao", motivo),
        "propor_agendamento",
        {
          servico_id: t.m.servico,
          profissional_id: t.m.profissional,
          inicio: sp(AMANHA(), "09:00").toISOString(),
          nome_cliente: "Maria da Silva",
        },
      );
      expect(r.erro, motivo).toBe(true);
      expect(json(r), motivo).toEqual({ erro: esperado.codigo, orientacao: esperado.orientacao });
    }
  });

  it("remarcar: aguardando_pagamento", async () => {
    const t = await montar();
    const r = await executarFerramenta(
      comMotivo(t, "proporRemarcacao", "aguardando_pagamento"),
      "remarcar",
      { agendamento_id: randomUUID(), inicio: sp(AMANHA(), "09:00").toISOString() },
    );
    expect(r.erro).toBe(true);
    expect(json(r)).toEqual({
      erro: AGUARDANDO_PAGAMENTO.codigo,
      orientacao: AGUARDANDO_PAGAMENTO.orientacao,
    });
  });
});

describe("P3/P5 ferramentas: remarcar e cancelar (proposta, dono do agendamento)", () => {
  it("remarcar e cancelar do próprio agendamento viram proposta com resumo", async () => {
    const t = await montar({ telefone: telefoneTeste(1) });
    const dia = AMANHA();
    const id = await semearAgendamentoDaSecretaria(a, t.m, {
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
      telefone: telefoneTeste(1),
    });
    const rem = await executarFerramenta(t.amb, "remarcar", {
      agendamento_id: id,
      inicio: sp(dia, "15:00").toISOString(),
    });
    expect(rem.erro, rem.conteudo).toBe(false);
    expect(json(rem).resumo).toBeTypeOf("string");
    expect(t.amb.turno.resumoDaProposta).toBe(json(rem).resumo);
    const canc = await executarFerramenta(t.amb, "cancelar", { agendamento_id: id });
    expect(canc.erro, canc.conteudo).toBe(false);
    expect(json(canc).proposta_id).not.toBe(json(rem).proposta_id);
    // Nada mudou na agenda ainda.
    expect((await agendamentosDe(a, t.m.empresa)).map((x) => x.status)).toEqual(["confirmado"]);
  });

  it("agendamento de outro telefone, de outra empresa ou inexistente: a mesma recusa", async () => {
    const t = await montar({ telefone: telefoneTeste(1) });
    const outro = await mundoSecretaria(a, { nome: "Salão Vizinho" });
    const dia = AMANHA();
    const deOutroTelefone = await semearAgendamentoDaSecretaria(a, t.m, {
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      telefone: telefoneReal(5),
    });
    const deOutraEmpresa = await semearAgendamentoDaSecretaria(a, outro, {
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      telefone: telefoneTeste(1),
    });
    const inexistente = "0198a000-0000-7000-8000-000000000001";
    const respostas: ResultadoFerramenta[] = [];
    for (const id of [deOutroTelefone, deOutraEmpresa, inexistente]) {
      respostas.push(await executarFerramenta(t.amb, "cancelar", { agendamento_id: id }));
      respostas.push(
        await executarFerramenta(t.amb, "remarcar", {
          agendamento_id: id,
          inicio: sp(dia, "16:00").toISOString(),
        }),
      );
    }
    for (const r of respostas) {
      expect(r.erro).toBe(true);
      expect(json(r).erro).toBe("agendamento_nao_encontrado");
    }
    expect(new Set(respostas.map((r) => r.conteudo)).size).toBe(1);
  });
});

describe("P3 ferramentas: chamar_dono, pedir_reforco, vez e erros", () => {
  it("chamar_dono deixa a conversa 'precisa do dono' e orienta a avisar o cliente", async () => {
    const t = await montar();
    const r = await executarFerramenta(t.amb, "chamar_dono", {
      motivo: "desconto",
      resumo: "O cliente pediu desconto no corte.",
    });
    expect(r.erro).toBe(false);
    expect(json(r).orientacao).toContain("responsável");
    expect(t.amb.turno.chamouDono).toBe(true);
    const c = await s.conversas.lerConversa(t.m.empresa, t.conversa.id);
    expect(c).toMatchObject({ estado: "precisa_do_dono", motivoDono: "desconto" });
  });

  it("chamar_dono só aceita os motivos do modelo e resumo de até 300 caracteres", async () => {
    const t = await montar();
    for (const entrada of [
      { motivo: "teto_custo", resumo: "x" },
      { motivo: "laco", resumo: "x" },
      { motivo: "desconto", resumo: "x".repeat(301) },
      { motivo: "desconto", resumo: "" },
    ]) {
      const r = await executarFerramenta(t.amb, "chamar_dono", entrada);
      expect(r.erro).toBe(true);
      expect(json(r).erro).toBe("entrada_invalida");
    }
    expect(t.amb.turno.chamouDono).toBe(false);
  });

  it("pedir_reforco repassa ao laço e devolve a situação", async () => {
    for (const situacao of ["subiu", "ja_em_reforco", "nao_disponivel"] as const) {
      const t = await montar({ reforco: situacao });
      const r = await executarFerramenta(t.amb, "pedir_reforco", {
        motivo: "não entendi o pedido",
      });
      expect(r.erro).toBe(false);
      expect(json(r).situacao).toBe(situacao);
      expect(t.chamadas.reforco).toBe(1);
      await limparTudo(a);
    }
  });

  it("com a vez perdida a ferramenta para o turno (VezPerdidaNoTurno) e nada grava", async () => {
    const t = await montar();
    await envelhecerVez(a, t.m.empresa, t.conversa.id, 10);
    await expect(
      executarFerramenta(t.amb, "propor_agendamento", {
        servico_id: t.m.servico,
        profissional_id: t.m.profissional,
        inicio: sp(AMANHA(), "09:00").toISOString(),
        nome_cliente: "Maria",
      }),
    ).rejects.toBeInstanceOf(VezPerdidaNoTurno);
    await expect(
      executarFerramenta(t.amb, "chamar_dono", { motivo: "outro", resumo: "x" }),
    ).rejects.toBeInstanceOf(VezPerdidaNoTurno);
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.propostas_agendamento",
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("erro inesperado vira erro_interno, sem detalhe, e o log leva só tipo e código", async () => {
    const t = await montar();
    const quebrada: AmbienteFerramentas = {
      ...t.amb,
      agenda: {
        ...s.agenda,
        servicosDaSecretaria: async () => {
          throw new Error("SEGREDO: select * from clientes where nome = 'Maria'");
        },
      },
    };
    const r = await executarFerramenta(quebrada, "ver_servicos", {});
    expect(r.erro).toBe(true);
    expect(json(r)).toEqual({ erro: "erro_interno" });
    expect(JSON.stringify(t.logs)).not.toContain("SEGREDO");
    expect(JSON.stringify(t.logs)).not.toContain("Maria");
    expect(t.logs[0]).toEqual({ ferramenta: "ver_servicos", tipo: "Error", codigo: "inesperado" });
  });

  it("a ferramenta nunca devolve nome, telefone ou observação de cliente (R12)", async () => {
    const t = await montar();
    const dia = AMANHA();
    await semearAgendamentoDaSecretaria(a, t.m, {
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
      telefone: telefoneReal(9),
      nome: "Fulana Marcador Secreto",
    });
    const [a1, a2, a3] = await Promise.all([
      executarFerramenta(t.amb, "ver_servicos", {}),
      executarFerramenta(t.amb, "ver_horarios", { servico_id: t.m.servico, dia }),
      executarFerramenta(t.amb, "meus_agendamentos", {}),
    ]);
    for (const r of [a1, a2, a3]) {
      expect(r.conteudo).not.toContain("Marcador Secreto");
      expect(r.conteudo).not.toContain(telefoneReal(9));
    }
    expect(await semearServico(a, t.m.empresa, { nome: "Barba", precoCentavos: 3000 })).toBeTypeOf(
      "string",
    );
    expect(await semearProfissional(a, t.m.empresa, { nome: "Ana", ativo: false })).toBeTypeOf(
      "string",
    );
    const lista = await executarFerramenta(t.amb, "ver_servicos", {});
    expect(lista.conteudo).not.toContain("Ana");
  });
});
