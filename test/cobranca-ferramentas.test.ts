import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ReservaDoCliente, SecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import type { SecretariaConversas, Vez } from "../src/db/secretaria-conversas.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { SituacaoDaReserva } from "../src/dominio/pagamento.ts";
import type { ContextoConversa } from "../src/dominio/secretaria.ts";
import type { CobrancaDaConversa } from "../src/secretaria/cobranca.ts";
import { type AmbienteFerramentas, executarFerramenta } from "../src/secretaria/ferramentas.ts";

/**
 * Ferramentas da cobrança na conversa (B1, PR C2, etapa 2): a reserva que o turno abre, o texto do
 * link, a releitura quando a abertura falha, a volta de cada situação e `meus_agendamentos`. Sem banco:
 * a agenda, as conversas e a cobrança são falsas, e cada teste diz o que o banco devolveria.
 */

const EMPRESA = "0195e0a0-0000-7000-8000-00000000000e" as EmpresaId;
const PROPOSTA = randomUUID();
const SERVICO = randomUUID();
const PROFISSIONAL = randomUUID();

/** Uma reserva do cliente: os campos que a secretária lê (sem endereço nem nome). */
function reserva(situacao: SituacaoDaReserva, o: Partial<ReservaDoCliente> = {}): ReservaDoCliente {
  return {
    agendamentoId: randomUUID(),
    situacao,
    cobrancaId: randomUUID(),
    referencia: "ref-SECRETA-0001",
    valorCentavos: 8000,
    reservaAte: new Date("2027-02-12T13:20:00.000Z"),
    reservaRotulo: "10:20",
    servicoNome: "Corte",
    dia: "2027-02-13",
    hora: "10:00",
    devolucao: null,
    ...o,
  };
}

interface AgendaFalsa {
  confirmarProposta?: SecretariaAgenda["confirmarProposta"];
  reservasDoCliente?: () => Promise<ReservaDoCliente[]>;
  agendamentosDoCliente?: () => Promise<[]>;
  propostaAberta?: () => Promise<null>;
  proporMarcacao?: SecretariaAgenda["proporMarcacao"];
}

interface Montagem {
  amb: AmbienteFerramentas;
  donos: unknown[];
  erros: Array<Record<string, string | number | boolean>>;
}

function montar(o: { agenda?: AgendaFalsa; cobranca?: CobrancaDaConversa }): Montagem {
  const donos: unknown[] = [];
  const erros: Array<Record<string, string | number | boolean>> = [];
  const ctx: ContextoConversa = {
    empresaId: EMPRESA,
    conversaId: "conversa-1",
    telefoneIndice: Buffer.alloc(32),
    clienteId: null,
  };
  const vez: Vez = { empresaId: EMPRESA, conversaId: "conversa-1", turnoId: "turno-1" };
  const conversas = {
    ultimasSeqs: async () => ({ cliente: 1, secretaria: 0 }),
    chamarDono: async (_vez: Vez, dados: unknown) => {
      donos.push(dados);
      return { ok: true };
    },
  } as unknown as SecretariaConversas;
  const agenda = {
    propostaAberta: async () => null,
    agendamentosDoCliente: async () => [],
    ...o.agenda,
  } as unknown as SecretariaAgenda;
  const amb: AmbienteFerramentas = {
    ctx,
    vez,
    agenda,
    conversas,
    log: { error: (campos) => void erros.push(campos) },
    conferirConfirmacao: async () => true,
    pedirReforco: async () => "nao_disponivel",
    turno: { chamouDono: false, resumoDaProposta: null },
    ...(o.cobranca === undefined ? {} : { cobranca: o.cobranca }),
  };
  return { amb, donos, erros };
}

interface CobrancaFalsa extends CobrancaDaConversa {
  abertas: string[];
  adiantadas: string[];
}

function cobrancaFalsa(
  abrir: () => Promise<{ ok: true; url: string } | { ok: false }> = async () => ({
    ok: true,
    url: "https://pagamento.exemplo/checkout",
  }),
): CobrancaFalsa {
  const abertas: string[] = [];
  const adiantadas: string[] = [];
  return {
    ambiente: "teste",
    abertas,
    adiantadas,
    abrirPagamento: async (_empresa, cobrancaId) => {
      abertas.push(cobrancaId);
      return abrir();
    },
    adiantarConferencia: async (_empresa, cobrancaId) => {
      adiantadas.push(cobrancaId);
      return false;
    },
    enderecoDaPagina: (referencia) => `https://painel.exemplo/pagamento/${referencia}`,
  };
}

const ENTRADA_CONFIRMAR = { proposta_id: PROPOSTA };

/** Uma confirmação ok com a reserva paga (a agenda devolve `pagamento`). */
function confirmacaoComReserva(pagamento: ReservaDoCliente): AgendaFalsa {
  return {
    confirmarProposta: async () => ({
      ok: true,
      repetido: false,
      tipo: "marcar",
      agendamentoId: pagamento.agendamentoId,
      resumo: "Corte, sábado 13/02 às 10:00.",
      pagamento,
    }),
  };
}

describe("confirmar_agendamento com serviço pago: a reserva e o texto do link", () => {
  it("reserva aguardando: o horário fica reservado, o turno guarda a reserva e o resultado não traz endereço, referência nem cobrança", async () => {
    const r = reserva("aguardando");
    const cobranca = cobrancaFalsa();
    const { amb } = montar({ agenda: confirmacaoComReserva(r), cobranca });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(false);
    const lido = JSON.parse(res.conteudo) as Record<string, unknown>;
    expect(lido.situacao).toBe("aguardando_pagamento");
    expect(amb.turno.reserva?.pagamento.cobrancaId).toBe(r.cobrancaId);
    expect(cobranca.abertas).toEqual([]);
    expect(res.conteudo).not.toContain("ref-SECRETA-0001");
    expect(res.conteudo).not.toContain(r.cobrancaId);
    expect(res.conteudo).not.toContain("https");
  });

  it("abrindo com a abertura ok: abre a cobrança uma vez e a reserva fica aberta", async () => {
    const r = reserva("abrindo");
    const cobranca = cobrancaFalsa();
    const { amb } = montar({ agenda: confirmacaoComReserva(r), cobranca });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(false);
    expect(cobranca.abertas).toEqual([r.cobrancaId]);
    expect(amb.turno.reserva).not.toBeNull();
  });

  it("abertura recusada, mas a releitura acha a mesma cobrança aguardando (outro caminho abriu): reserva aberta, o dono não é chamado", async () => {
    const r = reserva("abrindo");
    const cobranca = cobrancaFalsa(async () => ({ ok: false }));
    let leituras = 0;
    const { amb, donos } = montar({
      agenda: {
        ...confirmacaoComReserva(r),
        reservasDoCliente: async () => {
          leituras += 1;
          return [reserva("aguardando", { cobrancaId: r.cobrancaId })];
        },
      },
      cobranca,
    });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(false);
    expect(leituras).toBe(1);
    expect(amb.turno.reserva).not.toBeNull();
    expect(donos).toEqual([]);
  });

  it("abertura recusada e a releitura não acha aguardando: o dono é chamado e a recusa é pagamento_indisponivel", async () => {
    const r = reserva("abrindo");
    const cobranca = cobrancaFalsa(async () => ({ ok: false }));
    const { amb, donos } = montar({
      agenda: { ...confirmacaoComReserva(r), reservasDoCliente: async () => [] },
      cobranca,
    });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(true);
    expect(JSON.parse(res.conteudo)).toMatchObject({ erro: "pagamento_indisponivel" });
    expect(donos).toEqual([{ motivo: "outro", resumo: expect.any(String) }]);
    expect(amb.turno.reserva).toBeFalsy();
  });

  it("abertura que lança exceção e releitura que falha: é a mesma falha, o dono é chamado", async () => {
    const r = reserva("abrindo");
    const cobranca = cobrancaFalsa(async () => {
      throw new Error("provedor fora");
    });
    const { amb, donos, erros } = montar({
      agenda: {
        ...confirmacaoComReserva(r),
        reservasDoCliente: async () => {
          throw new Error("banco fora");
        },
      },
      cobranca,
    });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(JSON.parse(res.conteudo)).toMatchObject({ erro: "pagamento_indisponivel" });
    expect(donos.length).toBe(1);
    expect(erros.map((e) => e.codigo)).toEqual(["abertura_falhou", "releitura_falhou"]);
  });

  it("reserva paga sem cobrança na conversa: erro_interno, com o código no log", async () => {
    const r = reserva("aguardando");
    const { amb, erros } = montar({ agenda: confirmacaoComReserva(r) });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(JSON.parse(res.conteudo)).toEqual({ erro: "erro_interno" });
    expect(erros).toEqual([expect.objectContaining({ codigo: "reserva_sem_cobranca" })]);
    expect(amb.turno.reserva).toBeFalsy();
  });

  it.each([
    ["confirmada", "confirmada"],
    ["paga_e_cancelada", "paga_e_cancelada"],
    ["vencida", "vencida"],
    ["cancelada", "cancelada"],
    ["devolvida", "devolvida"],
  ] as const)(
    "situação %s volta ao modelo com a situação e nenhuma reserva para o link",
    async (situacao, esperada) => {
      const r = reserva(
        situacao,
        situacao === "devolvida"
          ? { devolucao: { motivo: "horario_ocupado", estado: "feita" } }
          : {},
      );
      const { amb } = montar({ agenda: confirmacaoComReserva(r), cobranca: cobrancaFalsa() });

      const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

      expect(res.erro).toBe(false);
      expect(JSON.parse(res.conteudo)).toMatchObject({ situacao: esperada });
      expect(amb.turno.reserva).toBeFalsy();
    },
  );

  it("devolvida com devolução feita: o texto da devolução vai junto", async () => {
    const r = reserva("devolvida", { devolucao: { motivo: "horario_ocupado", estado: "feita" } });
    const { amb } = montar({ agenda: confirmacaoComReserva(r), cobranca: cobrancaFalsa() });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(JSON.parse(res.conteudo)).toMatchObject({ devolucao: "O valor pago foi devolvido." });
  });

  it.each([
    ["pendente", "O valor pago está sendo devolvido."],
    ["falhou", "Não conseguimos devolver o valor ainda: use chamar_dono."],
  ] as const)(
    "devolvida com devolução %s: o texto certo vai para o modelo (não o de devolvido)",
    async (estado, texto) => {
      const r = reserva("devolvida", { devolucao: { motivo: "horario_ocupado", estado } });
      const { amb } = montar({ agenda: confirmacaoComReserva(r), cobranca: cobrancaFalsa() });

      const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

      expect(JSON.parse(res.conteudo)).toMatchObject({ devolucao: texto });
    },
  );

  it("confirmação sem pagamento marca o turno: a guarda passa a conferir o que foi confirmado", async () => {
    const { amb } = montar({
      agenda: {
        confirmarProposta: async () => ({
          ok: true,
          repetido: false,
          tipo: "marcar",
          agendamentoId: randomUUID(),
          resumo: "Corte, sábado 13/02 às 10:00.",
        }),
      },
    });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(false);
    expect(amb.turno.confirmouSemPagamento).toBe(true);
  });

  it("depois da reserva no turno, outra ferramenta recusa com reserva_enviada, e chamar_dono ainda vale", async () => {
    const r = reserva("aguardando");
    const { amb, donos } = montar({ agenda: confirmacaoComReserva(r), cobranca: cobrancaFalsa() });
    await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    const outra = await executarFerramenta(amb, "ver_servicos", {});
    expect(outra.erro).toBe(true);
    expect(JSON.parse(outra.conteudo)).toMatchObject({ erro: "reserva_enviada" });

    const dono = await executarFerramenta(amb, "chamar_dono", {
      motivo: "pedido_do_cliente",
      resumo: "Cliente quer falar com a dona.",
    });
    expect(dono.erro).toBe(false);
    expect(donos.length).toBe(1);
  });
});

describe("propor_agendamento com serviço pago ao reservar", () => {
  it("o resumo diz que o serviço é pago ao reservar e não promete outra forma de pagar", async () => {
    const { amb } = montar({
      agenda: {
        proporMarcacao: async () => ({
          ok: true,
          propostaId: PROPOSTA,
          resumo: "Corte, sábado 13/02 às 10:00, pago ao reservar.",
          pagaAoReservar: true,
        }),
      },
    });

    const res = await executarFerramenta(amb, "propor_agendamento", {
      servico_id: SERVICO,
      profissional_id: PROFISSIONAL,
      inicio: "2027-02-13T13:00:00.000Z",
      nome_cliente: "Maria",
    });

    expect(res.erro).toBe(false);
    expect(JSON.parse(res.conteudo).proximo_passo).toContain("pago ao reservar");
  });
});

describe("meus_agendamentos: as reservas aparecem só com cobrança", () => {
  it("sem cobrança, a resposta é a de sempre: sem a chave reservas", async () => {
    const { amb } = montar({ agenda: { reservasDoCliente: async () => [reserva("aguardando")] } });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).toEqual({ agendamentos: [] });
    expect(amb.turno.mostrarLinhas).toBeUndefined();
  });

  it("com cobrança: situações traduzidas, o até só nas que seguram o horário, sem endereço; a conferência é adiantada", async () => {
    const aguardando = reserva("aguardando", { servicoNome: "Corte" });
    const vencida = reserva("vencida", { servicoNome: "Barba", reservaRotulo: "11:00" });
    const cobranca = cobrancaFalsa();
    const { amb } = montar({
      agenda: { reservasDoCliente: async () => [aguardando, vencida] },
      cobranca,
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    const lido = JSON.parse(res.conteudo) as {
      reservas: Array<Record<string, unknown>>;
      orientacao?: string;
    };
    expect(lido.reservas).toEqual([
      expect.objectContaining({
        id: aguardando.agendamentoId,
        situacao: "aguardando_pagamento",
        reservado_ate: "10:20",
      }),
      expect.objectContaining({ id: vencida.agendamentoId, situacao: "prazo_acabou" }),
    ]);
    expect(lido.reservas[1]).not.toHaveProperty("reservado_ate");
    expect(lido.orientacao).toContain("Reserva paga aparece em agendamentos");
    expect(res.conteudo).not.toContain("ref-SECRETA-0001");
    expect(res.conteudo).not.toContain("https");
    expect(cobranca.adiantadas).toEqual([aguardando.cobrancaId, vencida.cobrancaId]);
    expect(amb.turno.mostrarLinhas).toBe(true);
  });

  it("reserva abrindo: abre o pagamento e relê a lista uma vez", async () => {
    const abrindo = reserva("abrindo");
    const aberta = reserva("aguardando", {
      cobrancaId: abrindo.cobrancaId,
      agendamentoId: abrindo.agendamentoId,
    });
    let leituras = 0;
    const cobranca = cobrancaFalsa();
    const { amb } = montar({
      agenda: {
        // A primeira leitura acha a reserva ainda abrindo; a releitura, depois de abrir, acha aguardando.
        reservasDoCliente: async () => {
          leituras += 1;
          return leituras === 1 ? [abrindo] : [aberta];
        },
      },
      cobranca,
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(cobranca.abertas).toEqual([abrindo.cobrancaId]);
    expect(leituras).toBe(2);
    expect(cobranca.adiantadas).toEqual([abrindo.cobrancaId]);
    expect(JSON.parse(res.conteudo).reservas[0]).toMatchObject({
      situacao: "aguardando_pagamento",
    });
  });

  it("sem reserva, não há orientação nem reservas na resposta", async () => {
    const { amb } = montar({
      agenda: { reservasDoCliente: async () => [] },
      cobranca: cobrancaFalsa(),
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).toEqual({ agendamentos: [], reservas: [] });
  });
});

describe("correção 1: o 'sim' só confirma horário quando é marcar ou remarcar (achado 8)", () => {
  it("cancelar confirmado sem pagamento não diz que o horário está confirmado: a flag do turno fica desligada", async () => {
    const { amb } = montar({
      agenda: {
        confirmarProposta: async () => ({
          ok: true,
          repetido: false,
          tipo: "cancelar",
          agendamentoId: randomUUID(),
          resumo: "Corte, sábado 13/02 às 10:00.",
        }),
      },
    });

    const res = await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(res.erro).toBe(false);
    expect(amb.turno.confirmouSemPagamento).toBeUndefined();
  });

  it("remarcar confirmado sem pagamento marca a flag: a guarda confere o horário novo", async () => {
    const { amb } = montar({
      agenda: {
        confirmarProposta: async () => ({
          ok: true,
          repetido: false,
          tipo: "remarcar",
          agendamentoId: randomUUID(),
          resumo: "Corte, sábado 13/02 às 10:00.",
        }),
      },
    });

    await executarFerramenta(amb, "confirmar_agendamento", ENTRADA_CONFIRMAR);

    expect(amb.turno.confirmouSemPagamento).toBe(true);
  });
});

describe("correção 1: meus_agendamentos avisa quando a abertura da reserva falha (achado 17)", () => {
  /** A lista na primeira leitura é a de `primeira`; na segunda (depois de abrir), a de `depois`. */
  function listasEm(
    primeira: ReservaDoCliente[],
    depois: ReservaDoCliente[],
  ): () => Promise<ReservaDoCliente[]> {
    let leitura = 0;
    return async () => {
      leitura += 1;
      return leitura === 1 ? primeira : depois;
    };
  }

  it("a reserva abrindo some depois de abrir: o resultado leva o aviso para pedir desculpas", async () => {
    const abrindo = reserva("abrindo");
    const { amb } = montar({
      agenda: { reservasDoCliente: listasEm([abrindo], []) },
      cobranca: cobrancaFalsa(),
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).toMatchObject({
      aviso:
        "O pagamento online de uma reserva falhou e ela foi desfeita; nada foi cobrado. Peça desculpas e ofereça uma nova proposta.",
    });
  });

  it("a abertura falha (sem erro) e a reserva continua abrindo: também há aviso", async () => {
    const abrindo = reserva("abrindo");
    const { amb } = montar({
      agenda: { reservasDoCliente: listasEm([abrindo], [abrindo]) },
      cobranca: cobrancaFalsa(async () => ({ ok: false })),
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).toHaveProperty("aviso");
  });

  it("a abertura lança erro e a reserva sumiu: há aviso; o erro só vai ao log, sem texto", async () => {
    const abrindo = reserva("abrindo");
    const { amb, erros } = montar({
      agenda: { reservasDoCliente: listasEm([abrindo], []) },
      cobranca: cobrancaFalsa(async () => {
        throw new Error("mp fora do ar");
      }),
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).toHaveProperty("aviso");
    expect(erros.some((e) => e.codigo === "abertura_falhou")).toBe(true);
    expect(JSON.stringify(erros)).not.toContain("mp fora do ar");
  });

  it("a abertura deu certo (a reserva virou aguardando): sem aviso", async () => {
    const abrindo = reserva("abrindo");
    const aguardando = reserva("aguardando", { cobrancaId: abrindo.cobrancaId });
    const { amb } = montar({
      agenda: { reservasDoCliente: listasEm([abrindo], [aguardando]) },
      cobranca: cobrancaFalsa(),
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(JSON.parse(res.conteudo)).not.toHaveProperty("aviso");
  });

  it("sem reserva abrindo, nenhuma abertura é tentada e não há aviso", async () => {
    const cobranca = cobrancaFalsa();
    const { amb } = montar({
      agenda: { reservasDoCliente: async () => [reserva("aguardando")] },
      cobranca,
    });

    const res = await executarFerramenta(amb, "meus_agendamentos", {});

    expect(cobranca.abertas).toEqual([]);
    expect(JSON.parse(res.conteudo)).not.toHaveProperty("aviso");
  });
});
