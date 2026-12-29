import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { agendamentosDe, fone, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import { camposMarcar, postarMarcar, urlGestao } from "./ajudantes/link-web.ts";
import {
  aprovado,
  confirmarComPagamento,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * A tela do cliente (página de gestão do link), o painel do dono e o cancelamento pelo dono, com a
 * cobrança na reserva (fatia B1, PR A, etapa 2b). Banco de verdade e o servidor HTTP em memória;
 * o pagamento chega pelo `criarPagamentos` (o MP fica de fora, como nos outros testes de pagamento).
 */

let a: Ambiente;
let s: ServidorDeTeste;

const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
  });
});
afterAll(async () => {
  await s.fechar();
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  s.logs.linhas.length = 0;
  s.cookies.definir("x", "y");
});

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const DIA = diaDeHoje(3);
const NOME_CLIENTE = "Maria da Silva";

/** Mundo de serviço pago, com link ligado e a conta do MP ligada. */
async function mundoComLink(): Promise<Mundo & { readonly codigo: string }> {
  const m = await mundoPagamento(a);
  const codigo = await semearLink(a.dono, m.empresa);
  await permitirMarcar(a, m.empresa);
  return { ...m, codigo };
}

/** A URL de gestão da reserva (o caminho que o cliente guarda). */
const gestaoDe = (m: { codigo: string }, r: Pick<Reserva, "token">): string =>
  urlGestao(m.codigo, r.token);

/** O horário da reserva como a página mostra: HH:MM no fuso da empresa. */
async function horaDaReserva(m: Mundo, cobrancaId: string): Promise<string> {
  const linhas = await donoQuery<{ hm: string }>(
    a,
    `SELECT to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hm
       FROM public.cobrancas c JOIN public.empresas e ON e.id = c.empresa_id
      WHERE c.id = $1`,
    [cobrancaId],
    m.empresa,
  );
  return linhas[0]?.hm ?? "";
}

/** Uma reserva expirada (vencida e liberada), com ou sem endereço de pagamento. */
async function reservaExpirada(m: Mundo, nome = NOME_CLIENTE, hora = "10:00"): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(DIA, hora),
    telefone: fone(9),
    nome,
    ...vencida(),
  });
  expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  return r;
}

/** Uma reserva com devolução de um pagamento (o estado da devolução é o pedido). */
async function devolucao(
  m: Mundo,
  r: Reserva,
  estado: "pendente" | "feita" | "falhou",
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      await tx.query(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, 'horario_ocupado', 8000)`,
        [m.empresa, pagamentoId],
      );
      if (estado !== "pendente") {
        await tx.query(
          "UPDATE public.devolucoes SET estado = $2 WHERE empresa_id = $1 AND pagamento_id = $3",
          [m.empresa, estado, pagamentoId],
        );
      }
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Põe o endereço de pagamento da cobrança (como o laço faria depois do MP), com o valor dado. */
async function gravarEndereco(m: Mundo, cobrancaId: string, url: string): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query(
        `UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3
          WHERE id = $1`,
        [cobrancaId, `pref-${randomBytes(6).toString("hex")}`, url],
      ),
    { atorId: ATOR_PAGAMENTO },
  );
}

describe("a tela do cliente, por estado (§1)", () => {
  it("aguardando com endereço: reserva até HH:MM, Pagar, Horário reservado; sem nome nem telefone", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    const hora = await horaDaReserva(m, r.cobrancaId);
    expect(hora).toMatch(/^\d{2}:\d{2}$/);
    expect(pagina.body).toContain(
      `Seu horário está reservado até ${hora}. Ele só fica confirmado depois do pagamento.`,
    );
    expect(pagina.body).toContain(
      `<a class="ax-botao" href="${r.checkoutUrl}" rel="noreferrer">Pagar</a>`,
    );
    expect(pagina.body).toContain("Horário reservado.");
    expect(pagina.body).toContain("Guarde este link");
    expect(pagina.body).toContain("Já pagou? Atualize esta página em instantes.");
    expect(pagina.body).not.toContain("Agendamento confirmado.");
    // O cliente vê o próprio agendamento, sem nome nem telefone de ninguém.
    expect(pagina.body).not.toContain(NOME_CLIENTE);
    expect(pagina.body).not.toContain(fone(1));
  });

  it("aguardando sem endereço: 'Estamos abrindo o pagamento' e link para a própria página, sem Pagar", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain(
      'Estamos abrindo o pagamento. <a href="' +
        gestaoDe(m, r) +
        '">Atualize esta página em instantes.</a>',
    );
    expect(pagina.body).not.toContain(">Pagar</a>");
    expect(pagina.body).not.toContain(NOME_CLIENTE);
  });

  it("expirado: o prazo passou e o horário foi liberado; link para escolher outro horário", async () => {
    const m = await mundoComLink();
    const r = await reservaExpirada(m);
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("O prazo para pagar passou e o horário foi liberado.");
    expect(pagina.body).toContain(`href="/agendar/${m.codigo}"`);
    expect(pagina.body).toContain("escolha outro horário");
    expect(pagina.body).not.toContain(">Pagar</a>");
  });

  it("ativo e pago: 'Pagamento confirmado.', Remarcar, e no lugar de Cancelar a frase para falar com a empresa", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Pagamento confirmado.");
    expect(pagina.body).toContain(`href="${gestaoDe(m, r)}/remarcar"`);
    expect(pagina.body).toContain("Para cancelar, fale com o estabelecimento.");
    expect(pagina.body).not.toContain(`href="${gestaoDe(m, r)}/cancelar"`);
  });

  it("só leitura e pago: 'Pagamento confirmado.' e nenhum botão de mudança", async () => {
    const m = await mundoComLink();
    // Antecedência de 3 dias: o horário de daqui a 2 dias já passou do prazo de mudança.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET antecedencia_min = 4320 WHERE id = $1", [m.empresa]),
    );
    const r = await semearReserva(a, m, {
      inicio: sp(diaDeHoje(2), "10:00"),
      fim: sp(diaDeHoje(2), "10:30"),
      telefone: fone(1),
    });
    await confirmarComPagamento(a, m, r);
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Pagamento confirmado.");
    expect(pagina.body).toContain("O prazo para mudar por aqui já passou.");
    expect(pagina.body).not.toContain("/remarcar");
    expect(pagina.body).not.toContain("/cancelar");
  });

  it("?confirmado=1 numa reserva que ainda aguarda pagamento não mostra 'confirmado'", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const pagina = await obter(s, `${gestaoDe(m, r)}?confirmado=1`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).not.toContain("Agendamento confirmado.");
    expect(pagina.body).toContain("Horário reservado.");
  });

  it("devolução pendente, feita e falhou: cada aviso aparece na reserva expirada", async () => {
    const m = await mundoComLink();
    const pendente = await reservaExpirada(m, "Pedro", "10:00");
    await devolucao(m, pendente, "pendente");
    const p1 = await obter(s, gestaoDe(m, pendente));
    expect(p1.body).toContain(
      "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
    );

    const feita = await reservaExpirada(m, "Lia", "14:00");
    await devolucao(m, feita, "feita");
    const p2 = await obter(s, gestaoDe(m, feita));
    expect(p2.body).toContain("O valor pago foi devolvido.");
    expect(p2.body).not.toContain("O valor será devolvido.");

    const falhou = await reservaExpirada(m, "Rui", "15:00");
    await devolucao(m, falhou, "falhou");
    const p3 = await obter(s, gestaoDe(m, falhou));
    expect(p3.body).toContain(
      "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    );
  });

  it("endereço com aspas não quebra o HTML nem vira outra coisa; http:// nem entra no banco", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await gravarEndereco(m, r.cobrancaId, 'https://www.mercadopago.com.br/x?"><b>');
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).not.toContain("<b>");
    expect(pagina.body).toContain("&quot;&gt;&lt;b&gt;");
    expect(pagina.body).toContain(">Pagar</a>");

    await expect(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query("UPDATE public.cobrancas SET checkout_url = $2 WHERE id = $1", [
            r.cobrancaId,
            "http://www.mercadopago.com.br/x",
          ]),
        { atorId: ATOR_PAGAMENTO },
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("cancelar pago e remarcar aguardando ou expirado redirecionam para a gestão; cancelar aguardando abre a desistência", async () => {
    const m = await mundoComLink();
    const pago = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, pago);
    const aguarda = await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(2) });
    const expirada = await reservaExpirada(m, "Lia", "16:00");

    const cancelarPago = await obter(s, `${gestaoDe(m, pago)}/cancelar`);
    expect(cancelarPago.statusCode).toBe(303);
    expect(cancelarPago.headers.location).toBe(gestaoDe(m, pago));
    // Reserva que aguarda pagamento: a desistência abre (§11.2), não redireciona.
    const desiste = await obter(s, `${gestaoDe(m, aguarda)}/cancelar`);
    expect(desiste.statusCode).toBe(200);
    expect(desiste.body).toContain("Desistir da reserva");
    for (const r of [aguarda, expirada]) {
      const g = await obter(s, `${gestaoDe(m, r)}/remarcar`);
      expect(g.statusCode).toBe(303);
      expect(g.headers.location).toBe(gestaoDe(m, r));
    }
    // O POST de cancelar de pago recusa e diz o que fazer (quem devolve é a empresa).
    const post = await postarForm(s, `${gestaoDe(m, pago)}/cancelar`, {});
    expect(post.statusCode).toBe(409);
    expect(post.body).toContain(
      "Este atendimento já foi pago. Para cancelar, fale com o estabelecimento.",
    );
    expect(await statusDoAgendamento(a, m.empresa, pago.agendamentoId)).toBe("confirmado");
  });

  it("marcar serviço pago com a aplicação padrão (cobrança desligada): recusa neutra e nada gravado", async () => {
    const m = await mundoComLink();
    const inicio = sp(DIA, "10:00");
    const r = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(
        { servico: m.servicoPago, profissional: m.profissional },
        DIA,
        inicio,
        gerarCodigoLink(),
        { nome: NOME_CLIENTE },
      ),
    );
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Não foi possível confirmar este horário.");
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(0);
  });
});

describe("o painel do dono (§3)", () => {
  /** Uma conta de dono da empresa, logada num navegador novo. */
  async function donoLogado(m: Mundo, email = "dono@a.test") {
    await contaComSenha(a.dono, {
      email,
      empresaId: m.empresa,
      papel: "dono",
      nome: "Dona Ju",
    });
    const navegador = novoNavegador(s);
    await entrarComSucesso(navegador, email);
    return navegador;
  }

  it("horário proposto futuro: selo 'Aguardando pagamento' e só o botão de cancelar (remarcar não)", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const dono = await donoLogado(m);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Aguardando pagamento");
    expect(pagina.body).toContain(`href="/painel/agenda/${r.agendamentoId}/cancelar"`);
    expect(pagina.body).toContain("Cancelar horário");
    expect(pagina.body).not.toContain(`/painel/agenda/${r.agendamentoId}/remarcar`);
    expect(pagina.body).not.toContain("Remarcar</a>");
  });

  it("histórico de reserva paga: reservado pelo cliente, depois pagamento confirmado pelo pagamento online", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const dono = await donoLogado(m);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Horário reservado, aguardando pagamento em");
    expect(pagina.body).toContain("pelo cliente, no link.");
    expect(pagina.body).toContain("Pagamento confirmado em");
    expect(pagina.body).toContain("pelo pagamento online.");
    expect(pagina.body).toContain("Confirmado");
  });

  it("histórico de reserva expirada: reserva liberada sem pagamento pelo pagamento online; selo 'Não pago'", async () => {
    const m = await mundoComLink();
    const r = await reservaExpirada(m);
    const dono = await donoLogado(m);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Reserva liberada sem pagamento em");
    expect(pagina.body).toContain("pelo pagamento online.");
    expect(pagina.body).toContain("Não pago");
    expect(pagina.body).not.toContain("/cancelar");
  });

  it("agenda do dia: o proposto aparece; o expirado nunca, nem com 'cancelados' marcado", async () => {
    const m = await mundoComLink();
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await reservaExpirada(m, "Pedro Expirado", "11:00");
    const dono = await donoLogado(m);
    const padrao = await obter(dono, `/painel/agenda?data=${DIA}`);
    expect(padrao.statusCode).toBe(200);
    expect(padrao.body).toContain(NOME_CLIENTE);
    expect(padrao.body).toContain("Aguardando pagamento");
    expect(padrao.body).not.toContain("Pedro Expirado");
    const com = await obter(dono, `/painel/agenda?data=${DIA}&cancelados=1`);
    expect(com.body).toContain(NOME_CLIENTE);
    expect(com.body).not.toContain("Pedro Expirado");
  });

  it("o dono cancela o proposto; o pagamento que chega depois é devolvido (reserva_cancelada)", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const dono = await donoLogado(m);
    const cancelou = await postarLogado(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      motivo: "",
      visto: "aguardando_pagamento",
    });
    expect(cancelou.statusCode).toBe(303);
    expect(cancelou.headers.location).toBe(`/painel/agenda/${r.agendamentoId}?ok=cancelado`);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");

    const efeito = await pagamentos().resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, "7001"),
    );
    expect(efeito).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ destino: "devolver", motivo: "reserva_cancelada" });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
  });
});

describe("D2. o aviso da devolução diz o motivo do pagamento, não o estado do horário", () => {
  /** Uma devolução do motivo pedido, de um pagamento que vai a devolver, no estado pedido. */
  async function devolucaoComMotivo(
    m: Mundo,
    r: Reserva,
    motivo: "horario_ocupado" | "reserva_cancelada" | "pagamento_repetido" | "valor_diferente",
    estado: "pendente" | "feita" | "falhou",
  ): Promise<void> {
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          situacao: "approved",
          valorCentavos: 8000,
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, $3, 8000)`,
          [m.empresa, pagamentoId, motivo],
        );
        if (estado !== "pendente") {
          await tx.query("UPDATE public.devolucoes SET estado = $2 WHERE pagamento_id = $1", [
            pagamentoId,
            estado,
          ]);
        }
      },
      { atorId: ATOR_PAGAMENTO },
    );
  }

  it("horário confirmado e pagamento repetido: 'Pagamento confirmado.' e o aviso do pagamento a mais, sem o do horário", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, m, r);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "9101")),
    ).toEqual({ efeito: "devolver", motivo: "pagamento_repetido" });
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.body).toContain("Pagamento confirmado.");
    expect(pagina.body).toContain("Recebemos um pagamento a mais. Ele será devolvido.");
    expect(pagina.body).not.toContain("o horário não pôde ser mantido");
  });

  it("valor diferente, na reserva expirada: o aviso de cada estado diz o valor, não o horário", async () => {
    const m = await mundoComLink();
    const pendente = await reservaExpirada(m, "Ana", "10:00");
    await devolucaoComMotivo(m, pendente, "valor_diferente", "pendente");
    expect((await obter(s, gestaoDe(m, pendente))).body).toContain(
      "O valor pago é diferente do valor cobrado e será devolvido.",
    );

    const feita = await reservaExpirada(m, "Bia", "11:00");
    await devolucaoComMotivo(m, feita, "valor_diferente", "feita");
    const p2 = await obter(s, gestaoDe(m, feita));
    expect(p2.body).toContain("O pagamento de valor diferente foi devolvido.");
    expect(p2.body).not.toContain("não pôde ser mantido");

    const falhou = await reservaExpirada(m, "Caio", "15:00");
    await devolucaoComMotivo(m, falhou, "valor_diferente", "falhou");
    expect((await obter(s, gestaoDe(m, falhou))).body).toContain(
      "Não conseguimos devolver o pagamento de valor diferente ainda. Fale com o estabelecimento.",
    );
  });

  it("duas devoluções da mesma cobrança, uma falhou e outra feita: o aviso é o da falhou (o motivo dela)", async () => {
    const m = await mundoComLink();
    const r = await reservaExpirada(m, "Dora", "10:00");
    // A falhou é a mais antiga. A feita, mais recente, tem outro motivo: não pode aparecer.
    await devolucaoComMotivo(m, r, "valor_diferente", "falhou");
    await devolucaoComMotivo(m, r, "pagamento_repetido", "feita");
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.body).toContain(
      "Não conseguimos devolver o pagamento de valor diferente ainda. Fale com o estabelecimento.",
    );
    expect(pagina.body).not.toContain("O pagamento feito a mais foi devolvido.");
    expect(pagina.body).not.toContain("Recebemos um pagamento a mais");
  });

  it("duas devoluções pendentes da mesma cobrança: vale o motivo da mais recente (empate de estado)", async () => {
    const m = await mundoComLink();
    const r = await reservaExpirada(m, "Eva", "10:00");
    // Em transações separadas, para o criado_em de cada uma sair diferente.
    await devolucaoComMotivo(m, r, "horario_ocupado", "pendente");
    await devolucaoComMotivo(m, r, "valor_diferente", "pendente");
    const pagina = await obter(s, gestaoDe(m, r));
    expect(pagina.body).toContain("O valor pago é diferente do valor cobrado e será devolvido.");
    expect(pagina.body).not.toContain(
      "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
    );
  });

  // Os textos por extenso: cada motivo nos três estados da devolução. `reserva_cancelada` diz o
  // mesmo que `horario_ocupado`, porque para o cliente o efeito é o mesmo (o horário não ficou).
  const TEXTOS: ReadonlyArray<{
    readonly motivo:
      | "horario_ocupado"
      | "reserva_cancelada"
      | "pagamento_repetido"
      | "valor_diferente";
    readonly pendente: string;
    readonly feita: string;
    readonly falhou: string;
  }> = [
    {
      motivo: "horario_ocupado",
      pendente:
        "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
      feita: "O valor pago foi devolvido.",
      falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    },
    {
      motivo: "reserva_cancelada",
      pendente:
        "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
      feita: "O valor pago foi devolvido.",
      falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    },
    {
      motivo: "pagamento_repetido",
      pendente: "Recebemos um pagamento a mais. Ele será devolvido.",
      feita: "O pagamento feito a mais foi devolvido.",
      falhou:
        "Não conseguimos devolver o pagamento feito a mais ainda. Fale com o estabelecimento.",
    },
    {
      motivo: "valor_diferente",
      pendente: "O valor pago é diferente do valor cobrado e será devolvido.",
      feita: "O pagamento de valor diferente foi devolvido.",
      falhou:
        "Não conseguimos devolver o pagamento de valor diferente ainda. Fale com o estabelecimento.",
    },
  ];
  const HORAS_DA_TABELA = [
    "09:00",
    "09:30",
    "10:00",
    "10:30",
    "11:00",
    "11:30",
    "13:00",
    "13:30",
    "14:00",
    "14:30",
    "15:00",
    "15:30",
  ];

  it("tabela de 4 motivos × 3 estados: o texto exato de cada aviso na reserva expirada", async () => {
    const m = await mundoComLink();
    let caso = 0;
    for (const linha of TEXTOS) {
      for (const estado of ["pendente", "feita", "falhou"] as const) {
        const r = await reservaExpirada(m, `Cliente ${caso}`, HORAS_DA_TABELA[caso]);
        await devolucaoComMotivo(m, r, linha.motivo, estado);
        const pagina = await obter(s, gestaoDe(m, r));
        expect(pagina.body, `${linha.motivo} / ${estado}`).toContain(linha[estado]);
        caso += 1;
      }
    }
    expect(caso).toBe(12);
  });
});
