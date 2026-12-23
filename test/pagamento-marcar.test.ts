import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { type CriarCheckout, criarAbrirPagamento } from "../src/pagamento/checkout.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  agendamentosDe,
  clientesDe,
  fone,
  type LinkDeTeste,
  linkDe,
  semearAgendamentoDoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
  donoQuery,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Marcar um serviço pago pelo link (fatia B1, PR A, etapa 2a): recusas sem conexão, o limite de dois
 * futuros por telefone, o preço que a reserva copia, o remarcar pago, o duplo clique, a gestão em
 * cada estado, cancelar e remarcar em cada status, e o pedido de endereço (checkout) com as falhas.
 * Banco de verdade, sem rede: o checkout é um falso injetado.
 */

// Como nos testes de concorrência da marcação: o pool do ambiente precisa de conexões de verdade.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
let linkCobra: LinkDeTeste;
let linkSemCobrar: LinkDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  linkCobra = linkDe(a, undefined, true);
  linkSemCobrar = linkDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });

/** Marca o serviço pago pelo link (com a cobrança ligada). */
const marcarPago = (
  m: Mundo,
  hora: string,
  telefone: string,
  token = tokenNovo(),
  dia = diaDeHoje(3),
) =>
  linkCobra.marcarPeloLink(
    m.empresa,
    {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: sp(dia, hora),
      nome: "Maria da Silva",
      telefone,
    },
    token,
  );

/** O agendamento (e a cobrança) que um teste acabou de criar. */
async function primeiroAgendamento(m: Mundo) {
  const [ag] = await agendamentosDe(a, m.empresa);
  if (ag === undefined) {
    throw new Error("sem agendamento");
  }
  const cobranca = await cobrancaDoAgendamento(a, m.empresa, ag.id);
  if (cobranca === null) {
    throw new Error("sem cobrança");
  }
  return { ag, cobranca };
}

const URL_CHECKOUT = "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-teste";

describe("PG10. dez clientes no mesmo horário pago", () => {
  it("1 proposto, 9 recusas e 1 cobrança", async () => {
    const m = await mundoPagamento(a);
    const rs = await Promise.all(
      Array.from({ length: 10 }, (_, i) => marcarPago(m, "10:00", fone(i + 1))),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok)).toHaveLength(9);
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(1);
    expect(ags[0]?.status).toBe("proposto");
    const cobrancas = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.cobrancas",
      [],
      m.empresa,
    );
    expect(cobrancas[0]?.n).toBe(1);
  });
});

describe("PG25. serviço pago sem conta ligada, ou com a opção desligada", () => {
  const recusaSem = async (estado?: "encerrando" | "sem_acesso" | "desligada") => {
    const m = await mundoPagamento(a, { conexao: false });
    if (estado !== undefined) {
      await ligarConexao(a, m.empresa, { estado });
    }
    expect(await marcarPago(m, "10:00", fone(1))).toEqual({ ok: false });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(0);
    expect(await clientesDe(a, m.empresa)).toHaveLength(0);
  };

  it("sem nenhuma conexão: recusa e nada fica gravado (nem cliente)", () => recusaSem());
  it("conexão 'encerrando': recusa e nada fica gravado", () => recusaSem("encerrando"));
  it("conexão 'sem_acesso': recusa e nada fica gravado", () => recusaSem("sem_acesso"));
  it("conexão 'desligada': recusa e nada fica gravado", () => recusaSem("desligada"));

  it("com conta ligada, mas a opção desligada (cobrancaDisponivel falso): recusa, 0 clientes novos", async () => {
    const m = await mundoPagamento(a);
    const r = await linkSemCobrar.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(r).toEqual({ ok: false });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(0);
    expect(await clientesDe(a, m.empresa)).toHaveLength(0);
  });

  it("serviço que não cobra online segue marcando como hoje, sem pagamento", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const r = await linkSemCobrar.marcarPeloLink(
      m.empresa,
      {
        servicoId: m.servicoLivre,
        profissionalId: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: "Maria da Silva",
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(r).toMatchObject({ ok: true, repetido: false, pagamento: null });
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });
});

describe("PG26. limite de dois futuros por telefone, contando proposto e confirmado", () => {
  it("2 propostos do mesmo telefone: a 3ª tentativa é recusada", async () => {
    const m = await mundoPagamento(a);
    expect((await marcarPago(m, "10:00", fone(1))).ok).toBe(true);
    expect((await marcarPago(m, "11:00", fone(1))).ok).toBe(true);
    expect(await marcarPago(m, "14:00", fone(1))).toEqual({ ok: false });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(2);
  });

  it("1 proposto + 1 confirmado do mesmo telefone: a 3ª tentativa é recusada", async () => {
    const m = await mundoPagamento(a);
    await semearConfirmadoLink(a, m, sp(diaDeHoje(3), "15:00"), fone(1));
    expect((await marcarPago(m, "10:00", fone(1))).ok).toBe(true);
    expect(await marcarPago(m, "16:00", fone(1))).toEqual({ ok: false });
  });
});

describe("PG27. preço e duração do serviço mudam com a reserva aberta", () => {
  it("cobrança e agendamento seguem o copiado (8000, 30 min); o pagamento de 8000 confirma", async () => {
    const m = await mundoPagamento(a);
    expect((await marcarPago(m, "10:00", fone(1))).ok).toBe(true);
    const { ag, cobranca } = await primeiroAgendamento(m);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET preco_centavos = 9000, duracao_min = 45 WHERE id = $1", [
        m.servicoPago,
      ]),
    );
    const { ag: depois, cobranca: cobrancaDepois } = await primeiroAgendamento(m);
    expect(depois.preco_centavos).toBe(8000);
    expect(depois.fim.getTime() - depois.inicio.getTime()).toBe(30 * 60_000);
    expect(cobrancaDepois?.valor_centavos).toBe(8000);
    expect(cobranca.id).toBe(cobrancaDepois?.id);
    const efeito = await pagamentos().resolver(
      m.empresa,
      cobranca.id,
      aprovado(cobranca.referencia, "27001", 8000),
    );
    expect(efeito).toEqual({ efeito: "confirmado" });
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("confirmado");
  });
});

describe("PG28. remarcar um pago duas vezes", () => {
  it("a cobrança é achada pela cadeia: nenhuma cobrança nova, pago verdadeiro, cancelar responde 'pago'", async () => {
    const m = await mundoPagamento(a);
    const t1 = tokenNovo();
    const t2 = tokenNovo();
    const t3 = tokenNovo();
    const dia = diaDeHoje(3);
    expect((await marcarPago(m, "10:00", fone(1), t1, dia)).ok).toBe(true);
    const { ag, cobranca } = await primeiroAgendamento(m);
    const confirmou = await pagamentos().resolver(
      m.empresa,
      cobranca.id,
      aprovado(cobranca.referencia, "28001"),
    );
    expect(confirmou).toEqual({ efeito: "confirmado" });

    const r1 = await linkCobra.remarcarPeloLink(
      m.empresa,
      t1,
      { profissionalId: m.profissional, inicio: sp(dia, "14:00") },
      t2,
    );
    expect(r1).toEqual({ ok: true, token: t2, repetido: false });
    const r2 = await linkCobra.remarcarPeloLink(
      m.empresa,
      t2,
      { profissionalId: m.profissional, inicio: sp(dia, "15:00") },
      t3,
    );
    expect(r2).toEqual({ ok: true, token: t3, repetido: false });

    const cobrancas = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.cobrancas",
      [],
      m.empresa,
    );
    expect(cobrancas[0]?.n).toBe(1);
    const gestao = await linkCobra.gestaoPorToken(m.empresa, t3, true);
    expect(gestao).toMatchObject({ estado: "ativo", pago: true, devolucao: null });
    expect(await linkCobra.cancelarPeloLink(m.empresa, t3)).toBe("pago_fale_com_a_empresa");
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("remarcado");
  });
});

describe("PG38. duplo clique com o mesmo token (número padrão de tentativas)", () => {
  it("1 reserva; checkout que dá certo na 1ª tentativa: 1 chamada ao MP nos dois cliques", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    const rs = await Promise.all([
      marcarPago(m, "10:00", fone(1), token),
      marcarPago(m, "10:00", fone(1), token),
    ]);
    const primeiro = rs.find((r) => r.ok && !r.repetido);
    const segundo = rs.find((r) => r.ok && r.repetido);
    expect(primeiro).toMatchObject({ ok: true, token, repetido: false });
    expect(segundo).toMatchObject({ ok: true, token, repetido: true });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    const { ag, cobranca } = await primeiroAgendamento(m);
    expect(segundo?.ok && segundo.pagamento?.cobrancaId).toBe(cobranca.id);

    // Só quem inseriu chama o checkout (contrato de checkout.ts), com o padrão de tentativas.
    let chamadas = 0;
    const criar: CriarCheckout = async () => {
      chamadas += 1;
      return { id: "pref-pg38", url: URL_CHECKOUT };
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: true, url: URL_CHECKOUT });
    expect(chamadas).toBe(1);

    // O duplo clique só lê a gestão: a reserva já tem endereço e a chamada não se repete.
    expect((await linkCobra.gestaoPorToken(m.empresa, token, true))?.checkoutUrl).toBe(
      URL_CHECKOUT,
    );
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("proposto");
    expect(chamadas).toBe(1);
  });

  it("checkout que falha nas duas tentativas: 2 chamadas com a mesma chave; os dois cliques leem 'expirado'", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    const rs = await Promise.all([
      marcarPago(m, "10:00", fone(1), token),
      marcarPago(m, "10:00", fone(1), token),
    ]);
    const primeiro = rs.find((r) => r.ok && !r.repetido);
    expect(primeiro).toMatchObject({ ok: true, token, repetido: false });
    const { ag, cobranca } = await primeiroAgendamento(m);

    const chaves: string[] = [];
    const criar: CriarCheckout = async (dados) => {
      chaves.push(dados.chaveIdempotencia);
      throw new Error("mercado pago fora");
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: false });
    expect(chaves).toEqual([cobranca.id, cobranca.id]);

    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("expirado");
    expect((await cobrancaDoAgendamento(a, m.empresa, ag.id))?.estado).toBe("encerrada");
    // Os dois lados (o que inseriu e o duplo clique) leem o mesmo fim.
    expect((await linkCobra.gestaoPorToken(m.empresa, token, true))?.estado).toBe("expirado");
  });
});

describe("gestaoPorToken, campos novos por estado", () => {
  it("aguardando_pagamento: reservaAte no fuso da empresa; checkoutUrl só depois do endereço", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    const { cobranca } = await primeiroAgendamento(m);
    const esperado = await donoQuery<{ t: string }>(
      a,
      `SELECT to_char(reserva_ate AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI') AS t
         FROM public.cobrancas WHERE id = $1`,
      [cobranca.id],
      m.empresa,
    );
    const antes = await linkCobra.gestaoPorToken(m.empresa, token, true);
    expect(antes).toMatchObject({
      estado: "aguardando_pagamento",
      checkoutUrl: null,
      pago: false,
      devolucao: null,
    });
    expect(antes?.reservaAte).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(antes?.reservaAte).toBe(esperado[0]?.t);

    expect(
      await pagamentos().gravarCheckout(m.empresa, cobranca.id, {
        id: "pref-teste",
        url: URL_CHECKOUT,
      }),
    ).toBe(true);
    const depois = await linkCobra.gestaoPorToken(m.empresa, token, true);
    expect(depois?.checkoutUrl).toBe(URL_CHECKOUT);
    expect(depois?.estado).toBe("aguardando_pagamento");
  });

  it("expirado: reservaAte e checkoutUrl nulos", async () => {
    const m = await mundoPagamento(a);
    const r: Reserva = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    expect(await linkCobra.gestaoPorToken(m.empresa, r.token, true)).toMatchObject({
      estado: "expirado",
      reservaAte: null,
      checkoutUrl: null,
      pago: false,
    });
  });

  it("pago: estado do horário, pago verdadeiro; uma segunda cobrança aparece como devolução pendente", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    const { cobranca } = await primeiroAgendamento(m);
    await pagamentos().resolver(m.empresa, cobranca.id, aprovado(cobranca.referencia, "300001"));
    expect(await linkCobra.gestaoPorToken(m.empresa, token, true)).toMatchObject({
      estado: "ativo",
      pago: true,
      devolucao: null,
      reservaAte: null,
      checkoutUrl: null,
    });
    // Pagou duas vezes: o segundo pagamento é devolvido (pagamento_repetido) e aparece na gestão.
    const repetido = await pagamentos().resolver(
      m.empresa,
      cobranca.id,
      aprovado(cobranca.referencia, "300002"),
    );
    expect(repetido).toEqual({ efeito: "devolver", motivo: "pagamento_repetido" });
    expect(await linkCobra.gestaoPorToken(m.empresa, token, true)).toMatchObject({
      pago: true,
      devolucao: "pendente",
    });
  });
});

describe("cancelar pelo link em cada status", () => {
  it("proposto: vira cancelado sem olhar a antecedência; a cobrança não é tocada", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    const { ag, cobranca } = await primeiroAgendamento(m);
    expect(await linkCobra.cancelarPeloLink(m.empresa, token)).toBe("ok");
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("cancelado");
    expect((await cobrancaDoAgendamento(a, m.empresa, ag.id))?.estado).toBe(cobranca.estado);
  });

  it("confirmado e pago: 'pago_fale_com_a_empresa' (antes de olhar o prazo)", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    const { ag, cobranca } = await primeiroAgendamento(m);
    await pagamentos().resolver(m.empresa, cobranca.id, aprovado(cobranca.referencia, "400001"));
    expect(await linkCobra.cancelarPeloLink(m.empresa, token)).toBe("pago_fale_com_a_empresa");
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("confirmado");
  });

  it("confirmado e não pago (serviço que não cobra): cancela pela regra de hoje", async () => {
    const m = await mundoPagamento(a);
    const reg = await semearAgendamentoDoLink(
      a,
      { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
      { inicio: sp(diaDeHoje(3), "10:00"), fim: sp(diaDeHoje(3), "10:30"), telefone: fone(1) },
    );
    expect(await linkSemCobrar.cancelarPeloLink(m.empresa, reg.token)).toBe("ok");
  });

  it("expirado: 'ja_alterado'", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    await pagamentos().liberar(m.empresa, r.agendamentoId);
    expect(await linkCobra.cancelarPeloLink(m.empresa, r.token)).toBe("ja_alterado");
  });

  it("cancelado: 'ja_alterado' na segunda vez", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    expect(await linkCobra.cancelarPeloLink(m.empresa, token)).toBe("ok");
    expect(await linkCobra.cancelarPeloLink(m.empresa, token)).toBe("ja_alterado");
  });
});

describe("remarcar pelo link em cada status", () => {
  it("proposto: recusa com 'aguardando_pagamento'", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    expect(
      await linkCobra.remarcarPeloLink(
        m.empresa,
        token,
        { profissionalId: m.profissional, inicio: sp(diaDeHoje(3), "14:00") },
        tokenNovo(),
      ),
    ).toEqual({ ok: false, motivo: "aguardando_pagamento" });
  });

  it("expirado: 'ja_alterado'", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(3), "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    await pagamentos().liberar(m.empresa, r.agendamentoId);
    expect(
      await linkCobra.remarcarPeloLink(
        m.empresa,
        r.token,
        { profissionalId: m.profissional, inicio: sp(diaDeHoje(3), "14:00") },
        tokenNovo(),
      ),
    ).toEqual({ ok: false, motivo: "ja_alterado" });
  });

  it("cancelado: 'ja_alterado'", async () => {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    expect(await linkCobra.cancelarPeloLink(m.empresa, token)).toBe("ok");
    expect(
      await linkCobra.remarcarPeloLink(
        m.empresa,
        token,
        { profissionalId: m.profissional, inicio: sp(diaDeHoje(3), "14:00") },
        tokenNovo(),
      ),
    ).toEqual({ ok: false, motivo: "ja_alterado" });
  });
});

describe("pedido de endereço (checkout) com as falhas", () => {
  /** Uma reserva paga recém-criada (cobrança `criando`). */
  async function reservaCriando() {
    const m = await mundoPagamento(a);
    const token = tokenNovo();
    expect((await marcarPago(m, "10:00", fone(1), token)).ok).toBe(true);
    const { ag, cobranca } = await primeiroAgendamento(m);
    return { m, token, ag, cobranca };
  }

  it("sucesso: a cobrança fica 'aguardando', com o endereço e a conferência em 1 minuto", async () => {
    const { m, ag, cobranca } = await reservaCriando();
    const chaves: string[] = [];
    const criar: CriarCheckout = async (dados) => {
      chaves.push(dados.chaveIdempotencia);
      return { id: "pref-ok", url: URL_CHECKOUT };
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: true, url: URL_CHECKOUT });
    expect(chaves).toEqual([cobranca.id]);
    const depois = await cobrancaDoAgendamento(a, m.empresa, ag.id);
    expect(depois?.estado).toBe("aguardando");
    expect(depois?.checkout_url).toBe(URL_CHECKOUT);
    const conferencia = await donoQuery<{ ok: boolean }>(
      a,
      "SELECT (conferir_em - criado_em) = interval '1 minute' AS ok FROM public.cobrancas WHERE id = $1",
      [cobranca.id],
      m.empresa,
    );
    expect(conferencia[0]?.ok).toBe(true);
  });

  it("a 1ª tentativa falha e a 2ª dá certo, com a mesma chave", async () => {
    const { m, cobranca } = await reservaCriando();
    const chaves: string[] = [];
    let n = 0;
    const criar: CriarCheckout = async (dados) => {
      chaves.push(dados.chaveIdempotencia);
      n += 1;
      if (n === 1) {
        throw new Error("falha de rede");
      }
      return { id: "pref-2", url: URL_CHECKOUT };
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: true, url: URL_CHECKOUT });
    expect(chaves).toEqual([cobranca.id, cobranca.id]);
  });

  it("as duas tentativas falham: desiste, o horário sai e a cobrança encerra", async () => {
    const { m, ag, cobranca } = await reservaCriando();
    let n = 0;
    const criar: CriarCheckout = async () => {
      n += 1;
      throw new Error("mercado pago fora, com dado do cliente no texto");
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: false });
    expect(n).toBe(2);
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("expirado");
    expect((await cobrancaDoAgendamento(a, m.empresa, ag.id))?.estado).toBe("encerrada");
  });

  it("estoura o prazo total mesmo se criarCheckout ignorar o sinal: desiste e cancela o sinal", async () => {
    const { m, ag, cobranca } = await reservaCriando();
    let sinal: AbortSignal | undefined;
    const criar: CriarCheckout = (_dados, s) => {
      sinal = s;
      return new Promise(() => {});
    };
    const abrir = criarAbrirPagamento({
      pagamentos: pagamentos(),
      criarCheckout: criar,
      prazoMs: 300,
    });
    const inicio = Date.now();
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: false });
    expect(Date.now() - inicio).toBeLessThan(5_000);
    expect(sinal?.aborted).toBe(true);
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("expirado");
    expect((await cobrancaDoAgendamento(a, m.empresa, ag.id))?.estado).toBe("encerrada");
  });

  it("cancelado no meio: o endereço chega tarde, não é gravado, e a cobrança encerra", async () => {
    const { m, token, ag, cobranca } = await reservaCriando();
    const criar: CriarCheckout = async () => {
      await linkCobra.cancelarPeloLink(m.empresa, token);
      return { id: "pref-tarde", url: URL_CHECKOUT };
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: false });
    expect(await statusDoAgendamento(a, m.empresa, ag.id)).toBe("cancelado");
    const depois = await cobrancaDoAgendamento(a, m.empresa, ag.id);
    expect(depois?.estado).toBe("encerrada");
    expect(depois?.checkout_url).toBeNull();
  });

  it("dados ausentes (cobrança que já não está 'criando'): não chama o checkout e não mexe em nada", async () => {
    const { m, ag, cobranca } = await reservaCriando();
    await pagamentos().gravarCheckout(m.empresa, cobranca.id, {
      id: "pref-antes",
      url: URL_CHECKOUT,
    });
    let chamou = false;
    const criar: CriarCheckout = async () => {
      chamou = true;
      return { id: "x", url: URL_CHECKOUT };
    };
    const abrir = criarAbrirPagamento({ pagamentos: pagamentos(), criarCheckout: criar });
    expect(await abrir(m.empresa, cobranca.id)).toEqual({ ok: false });
    expect(chamou).toBe(false);
    expect((await cobrancaDoAgendamento(a, m.empresa, ag.id))?.estado).toBe("aguardando");
  });
});

describe("reserva de 15 minutos, contada a partir da criação da cobrança", () => {
  it("pela marcação paga: a reserva vence 15 min depois de criada (900 s, sem passar de 901 s)", async () => {
    const m = await mundoPagamento(a);
    const r = await marcarPago(m, "10:00", fone(1));
    expect(r.ok).toBe(true);
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag).toBeDefined();
    const linhas = await donoQuery<{ s: number }>(
      a,
      `SELECT EXTRACT(EPOCH FROM (reserva_ate - criado_em))::float8 AS s
         FROM public.cobrancas WHERE agendamento_id = $1`,
      [ag?.id ?? ""],
      m.empresa,
    );
    const s = linhas[0]?.s ?? -1;
    expect(s).toBeGreaterThanOrEqual(900);
    expect(s).toBeLessThan(901);
  });
});
