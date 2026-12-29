import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerReservasNaTransacao } from "../src/db/cobrancas.ts";
import { servicosPagosDoLink } from "../src/db/link-publico.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPaginaPagamento } from "../src/db/pagina-pagamento.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { MotivoDevolucao, SituacaoMp } from "../src/dominio/pagamento.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, linkDe, semearAgendamentoDoLink, tokenNovo } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  confirmarComPagamento,
  inserirPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import { executorDe } from "./ajudantes/pagamento-online.ts";

/**
 * Leituras do link para a PR F (B1): o "reserva desfeita" da gestão, a devolução que o cliente vê
 * (com contestação), a leitura da secretária e os serviços que cobram ao reservar. Banco real.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(3);
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const link = () => linkDe(a, undefined, true);

/** Uma devolução num pagamento novo da cobrança (destino `devolver`), como o laço a grava. */
interface OpcoesDevolucao {
  readonly motivo: MotivoDevolucao;
  readonly estado: "pendente" | "feita" | "falhou";
  readonly situacao: SituacaoMp;
  readonly devolvidoCentavos?: number;
}

async function devolucaoNaCobranca(
  m: Mundo,
  cobrancaId: string,
  o: OpcoesDevolucao,
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      // Nasce `approved` (o gatilho recusa outra coisa); a situação do MP chega depois, por UPDATE.
      const pagamentoId = await inserirPagamento(tx, m.empresa, cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      if (o.situacao !== "approved" || (o.devolvidoCentavos ?? 0) > 0) {
        await tx.query(
          "UPDATE public.pagamentos SET situacao = $2, devolvido_centavos = $3 WHERE id = $1",
          [pagamentoId, o.situacao, o.devolvidoCentavos ?? 0],
        );
      }
      await tx.query(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, $3, 8000)`,
        [m.empresa, pagamentoId, o.motivo],
      );
      if (o.estado !== "pendente") {
        await tx.query(
          "UPDATE public.devolucoes SET estado = $2 WHERE empresa_id = $1 AND pagamento_id = $3",
          [m.empresa, o.estado, pagamentoId],
        );
      }
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** O dono cancela um atendimento do link (a situação `cancelado` que a gestão lê). */
async function cancelarComoDono(m: Mundo, agendamentoId: string): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
        agendamentoId,
      ]),
    { atorId: a.ator },
  );
}

/** A gestão do link para o token, com os campos que esta PR lê. */
async function gestao(m: Mundo, token: string) {
  return link().gestaoPorToken(m.empresa, token, true);
}

describe("F21. reservaDesfeita: o cancelado com cobrança e sem pagamento confirmou", () => {
  it("desistência, com ou sem devolução depois, é desfeita; aguardando, confirmado e expirado não", async () => {
    const m = await mundoPagamento(a);

    // Aguardando pagamento: não é desistência.
    const aguardando = await semearReserva(a, m, {
      inicio: sp(DIA, "09:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await gestao(m, aguardando.token)).toMatchObject({ reservaDesfeita: false });

    // Desistência pelo link: cancelado, com cobrança, sem pagamento confirmou.
    const desiste = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(2),
      checkout: true,
    });
    expect(await link().cancelarPeloLink(m.empresa, desiste.token)).toBe("ok");
    expect(await gestao(m, desiste.token)).toMatchObject({
      reservaDesfeita: true,
      devolucao: null,
    });

    // A mesma desistência, com o dinheiro chegando depois: continua desfeita, com a devolução.
    const chegou = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(3),
      checkout: true,
    });
    expect(await link().cancelarPeloLink(m.empresa, chegou.token)).toBe("ok");
    await pagamentos().resolver(m.empresa, chegou.cobrancaId, aprovado(chegou.referencia, "4101"));
    expect(await gestao(m, chegou.token)).toMatchObject({
      reservaDesfeita: true,
      devolucao: "pendente",
      devolucaoMotivo: "reserva_cancelada",
    });

    // Confirmado e expirado: não são desistência.
    const confirmado = await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(4),
      checkout: true,
    });
    await confirmarComPagamento(a, m, confirmado);
    expect(await gestao(m, confirmado.token)).toMatchObject({ reservaDesfeita: false });

    const expirou = await semearReserva(a, m, {
      inicio: sp(DIA, "16:00"),
      telefone: fone(5),
      checkout: true,
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, expirou.agendamentoId)).toBe("liberado");
    expect(await gestao(m, expirou.token)).toMatchObject({ reservaDesfeita: false });
  });

  it("cancelado sem cobrança é false; pago e cancelado pelo dono é false", async () => {
    const m = await mundoPagamento(a);

    // Serviço que não cobra: não há cobrança para desfazer.
    const token = tokenNovo();
    await semearAgendamentoDoLink(
      a,
      { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
      {
        inicio: sp(DIA, "09:00"),
        fim: sp(DIA, "09:30"),
        telefone: fone(6),
        token,
        status: "cancelado",
      },
    );
    expect(await gestao(m, token)).toMatchObject({ reservaDesfeita: false, pago: false });

    // Pago e depois cancelado pelo dono: a marcação aconteceu, não é desistência.
    const pago = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(7),
      checkout: true,
    });
    await confirmarComPagamento(a, m, pago);
    await cancelarComoDono(m, pago.agendamentoId);
    expect(await gestao(m, pago.token)).toMatchObject({ reservaDesfeita: false });
  });

  it("pago, remarcado e depois cancelado pelo dono é false (a cadeia tem pagamento confirmado)", async () => {
    const m = await mundoPagamento(a);
    const t1 = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(8),
      checkout: true,
    });
    await confirmarComPagamento(a, m, t1);
    const t2 = tokenNovo();
    const remarcou = await link().remarcarPeloLink(
      m.empresa,
      t1.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "14:00") },
      t2,
    );
    expect(remarcou).toMatchObject({ ok: true, token: t2 });
    // O atual da cadeia é a remarcação: o dono a cancela.
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE remarcado_de_id = $1", [
          t1.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    expect(await gestao(m, t2)).toMatchObject({ reservaDesfeita: false, pago: false });
  });
});

describe("B1. a devolução que o cliente vê: contestada e as situações do MP", () => {
  it("devolução por situação do MP: falhou, feita (estornada ou devolvida toda) e contestada (charged_back e in_mediation)", async () => {
    const casos: Array<{
      nome: string;
      o: OpcoesDevolucao;
      esperado: "falhou" | "feita" | "contestada" | "pendente";
    }> = [
      {
        nome: "approved com estado falhou",
        o: { motivo: "horario_ocupado", estado: "falhou", situacao: "approved" },
        esperado: "falhou",
      },
      {
        nome: "refunded",
        o: { motivo: "horario_ocupado", estado: "pendente", situacao: "refunded" },
        esperado: "feita",
      },
      {
        nome: "devolvido todo",
        o: {
          motivo: "horario_ocupado",
          estado: "falhou",
          situacao: "approved",
          devolvidoCentavos: 8000,
        },
        esperado: "feita",
      },
      {
        nome: "charged_back",
        o: { motivo: "valor_diferente", estado: "falhou", situacao: "charged_back" },
        esperado: "contestada",
      },
      {
        nome: "in_mediation",
        o: { motivo: "valor_diferente", estado: "falhou", situacao: "in_mediation" },
        esperado: "contestada",
      },
      {
        nome: "charged_back com estado pendente",
        o: { motivo: "pagamento_repetido", estado: "pendente", situacao: "charged_back" },
        esperado: "contestada",
      },
    ];
    for (const caso of casos) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const r = await semearReserva(a, m, {
        inicio: sp(DIA, "10:00"),
        telefone: fone(1),
        checkout: true,
      });
      await devolucaoNaCobranca(m, r.cobrancaId, caso.o);
      const lida = await gestao(m, r.token);
      expect(lida?.devolucao, caso.nome).toBe(caso.esperado);
      const pagina = await criarPaginaPagamento({
        comEmpresa: a.comEmpresa,
        executor: executorDe(a),
      }).ler(r.referencia);
      expect(pagina?.devolucao?.estado, caso.nome).toBe(caso.esperado);
    }
  });

  it("duas devoluções: contestada ganha de falhou e leva o motivo dela; falhou ganha de feita", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(2),
      checkout: true,
    });
    await devolucaoNaCobranca(m, r.cobrancaId, {
      motivo: "pagamento_repetido",
      estado: "falhou",
      situacao: "approved",
    });
    await devolucaoNaCobranca(m, r.cobrancaId, {
      motivo: "horario_ocupado",
      estado: "pendente",
      situacao: "charged_back",
    });
    expect(await gestao(m, r.token)).toMatchObject({
      devolucao: "contestada",
      devolucaoMotivo: "horario_ocupado",
    });

    await limparTudo(a);
    const n = await mundoPagamento(a);
    const s = await semearReserva(a, n, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(3),
      checkout: true,
    });
    await devolucaoNaCobranca(n, s.cobrancaId, {
      motivo: "valor_diferente",
      estado: "pendente",
      situacao: "refunded",
    });
    await devolucaoNaCobranca(n, s.cobrancaId, {
      motivo: "pagamento_repetido",
      estado: "falhou",
      situacao: "approved",
    });
    expect(await gestao(n, s.token)).toMatchObject({
      devolucao: "falhou",
      devolucaoMotivo: "pagamento_repetido",
    });
  });
});

describe("B1. a secretária continua lendo contestada como falhou", () => {
  it("contestada vira falhou com devolucaoContestada; refunded vira feita, sem contestação", async () => {
    const m = await mundoPagamento(a);
    const contestada: Reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    await cancelarComoDono(m, contestada.agendamentoId);
    await devolucaoNaCobranca(m, contestada.cobrancaId, {
      motivo: "horario_ocupado",
      estado: "pendente",
      situacao: "charged_back",
    });
    const lidaContestada = await a.comEmpresa(m.empresa, (tx) =>
      lerReservasNaTransacao(tx, m.empresa, { cobrancaId: contestada.cobrancaId }),
    );
    expect(lidaContestada[0]?.devolucao).toEqual({ motivo: "horario_ocupado", estado: "falhou" });
    expect(lidaContestada[0]?.devolucaoContestada).toBe(true);
    expect(lidaContestada[0]?.fatos.devolucao).toEqual({
      motivo: "horario_ocupado",
      estado: "falhou",
    });

    const feita = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      checkout: true,
    });
    await cancelarComoDono(m, feita.agendamentoId);
    await devolucaoNaCobranca(m, feita.cobrancaId, {
      motivo: "reserva_cancelada",
      estado: "pendente",
      situacao: "refunded",
    });
    const lidaFeita = await a.comEmpresa(m.empresa, (tx) =>
      lerReservasNaTransacao(tx, m.empresa, { cobrancaId: feita.cobrancaId }),
    );
    expect(lidaFeita[0]?.devolucao).toEqual({ motivo: "reserva_cancelada", estado: "feita" });
    expect(lidaFeita[0]?.devolucaoContestada).toBe(false);
  });
});

describe("PR F, etapa 1. a contestação vista pelo laço: a secretária segue lendo falhou", () => {
  it("pagamento charged_back com a falha 'contestado': a secretária lê falhou e contestada; a gestão lê contestada", async () => {
    const m = await mundoPagamento(a);
    const r: Reserva = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(3),
      checkout: true,
    });
    await cancelarComoDono(m, r.agendamentoId);
    await devolucaoNaCobranca(m, r.cobrancaId, {
      motivo: "horario_ocupado",
      estado: "falhou",
      situacao: "charged_back",
    });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET erro = 'contestado' WHERE empresa_id = $1", [
          m.empresa,
        ]),
      { atorId: ATOR_PAGAMENTO },
    );
    const lida = await a.comEmpresa(m.empresa, (tx) =>
      lerReservasNaTransacao(tx, m.empresa, { cobrancaId: r.cobrancaId }),
    );
    expect(lida[0]?.devolucao).toEqual({ motivo: "horario_ocupado", estado: "falhou" });
    expect(lida[0]?.devolucaoContestada).toBe(true);
    expect(lida[0]?.fatos.devolucao).toEqual({ motivo: "horario_ocupado", estado: "falhou" });
  });
});

describe("B1. servicosPagosDoLink: o valor e se a conta do ambiente está ligada", () => {
  it("conta ligada do ambiente: valor e disponível; o serviço que não cobra fica fora", async () => {
    const m = await mundoPagamento(a);
    const mapa = await servicosPagosDoLink(m.empresa, "producao");
    expect(mapa.get(m.servicoPago)).toEqual({ valorCentavos: 8000, disponivel: true });
    expect(mapa.has(m.servicoLivre)).toBe(false);
    expect([...mapa.keys()]).toEqual([m.servicoPago]);
    expect(Object.keys(mapa.get(m.servicoPago) ?? {}).sort()).toEqual([
      "disponivel",
      "valorCentavos",
    ]);
  });

  it("conta ligada de outro ambiente: disponível falso", async () => {
    const m = await mundoPagamento(a);
    expect((await servicosPagosDoLink(m.empresa, "teste")).get(m.servicoPago)?.disponivel).toBe(
      false,
    );
  });

  it.each(["sem_acesso", "encerrando", "desligada"] as const)(
    "conta %s: disponível falso",
    async (estado) => {
      const m = await mundoPagamento(a, { conexao: false });
      await ligarConexao(a, m.empresa, { estado, ambiente: "producao" });
      expect((await servicosPagosDoLink(m.empresa, "producao")).get(m.servicoPago)).toEqual({
        valorCentavos: 8000,
        disponivel: false,
      });
    },
  );

  it("sem conta nenhuma: disponível falso", async () => {
    const semConta = await mundoPagamento(a, { conexao: false });
    expect(
      (await servicosPagosDoLink(semConta.empresa, "producao")).get(semConta.servicoPago),
    ).toEqual({
      valorCentavos: 8000,
      disponivel: false,
    });
  });

  it("serviço inativo ou sem profissional ativo fica fora; outra empresa também", async () => {
    const m = await mundoPagamento(a);
    const outra = await mundoPagamento(a);
    await a.comEmpresa(
      m.empresa,
      (tx) => tx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [m.servicoPago]),
      { atorId: a.ator },
    );
    expect((await servicosPagosDoLink(m.empresa, "producao")).has(m.servicoPago)).toBe(false);

    await limparTudo(a);
    const sem = await mundoPagamento(a);
    await a.comEmpresa(
      sem.empresa,
      (tx) =>
        tx.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [sem.profissional]),
      { atorId: a.ator },
    );
    expect((await servicosPagosDoLink(sem.empresa, "producao")).size).toBe(0);

    expect((await servicosPagosDoLink(m.empresa, "producao")).has(outra.servicoPago)).toBe(false);
  });
});
