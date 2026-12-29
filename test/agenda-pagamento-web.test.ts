import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar } from "../src/db/agenda.ts";
import type { Transacao } from "../src/db/com-empresa.ts";
import { remarcarPeloLink } from "../src/db/link-marcacao.ts";
import { criarMpConexoes } from "../src/db/mp-conexoes.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { MOTIVO_CANCELAMENTO_MAX } from "../src/dominio/agenda.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { PagamentoRecebido } from "../src/dominio/pagamento.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
  SENHA_BOA,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  limparTudo,
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { agendamentosDe, fone, permitirMarcar, validaDesdeDe } from "./ajudantes/link-marcacao.ts";
import { marcarPelaTela, oculto, urlMarcar } from "./ajudantes/link-web.ts";
import { cofreDeTeste } from "./ajudantes/mercado-pago-banco.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
  confirmarComPagamento,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  cabecalhosDoAviso,
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { devolucaoNaReserva } from "./ajudantes/pagina-pagamento.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

/**
 * Selo do pagamento na agenda e aviso antes de cancelar, pela web (B2a, PR E, etapa 2). Banco de
 * verdade e servidor HTTP em memória. E1 é a ponta a ponta: a conta ligada pela tela, o serviço
 * marcado como "Paga ao reservar", a marcação pelo link, o pagamento no MP falso e o aviso assinado.
 */

let a: Ambiente;
const DIA = diaDeHoje(3);
const URL_BASE = "https://painel.teste";
const NOME = "Maria da Silva";
const SEGREDO = "segredo-de-teste";
const MSG_ALTERADO =
  "Este horário já foi alterado por outra pessoa. Veja como ele está agora e tente de novo.";
const ABERTOS: ServidorDeTeste[] = [];

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});
afterEach(async () => {
  for (const s of ABERTOS.splice(0)) {
    await s.fechar();
  }
});

interface Montagem {
  readonly s: ServidorDeTeste;
  readonly mp: MercadoPagoFalso;
  readonly escolha: ReturnType<typeof falsoComEscolha>;
  readonly pagamento: PagamentoOnline | null;
}

/** Um servidor com pagamento (ou sem) e o MP falso de produção, como a conta das empresas de teste. */
async function montar(o: { semPagamento?: boolean } = {}): Promise<Montagem> {
  const mp = mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const pagamento =
    o.semPagamento === true
      ? null
      : pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado(), undefined, URL_BASE);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  ABERTOS.push(s);
  return { s, mp, escolha, pagamento };
}

/** Uma conta com o papel dado, logada num navegador novo do mesmo servidor. */
async function logado(
  s: ServidorDeTeste,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email,
    papel,
    ...(empresa === undefined ? {} : { empresaId: empresa }),
    nome: email,
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return navegador;
}

/** Data e hora como a tela mostra o prazo da reserva ("DD/MM/AAAA às HH:MM", fuso da empresa). */
async function prazoDaReserva(m: Mundo, cobrancaId: string): Promise<string> {
  const linhas = await donoQuery<{ dh: string }>(
    a,
    `SELECT to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'DD/MM/YYYY') || ' às ' ||
            to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'HH24:MI') AS dh
       FROM public.cobrancas c JOIN public.empresas e ON e.id = c.empresa_id
      WHERE c.id = $1`,
    [cobrancaId],
    m.empresa,
  );
  return linhas[0]?.dh ?? "";
}

/**
 * Um pagamento confirmado com a situação e o devolvido dados (o que o MP informaria depois). O banco
 * só deixa confirmar com `approved` sem devolução; a situação muda depois, numa atualização do pagamento.
 */
async function confirmarCom(
  m: Mundo,
  r: Reserva,
  o: { situacao: string; devolvidoCentavos?: number; mpPagamento: string },
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
        destino: "confirmou",
        mpPagamento: o.mpPagamento,
        valorCentavos: 8000,
      });
      // Confirmar exige pagamento aprovado; depois o MP muda a situação (o que o banco permite).
      await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
        r.agendamentoId,
      ]);
      await tx.query(
        "UPDATE public.pagamentos SET situacao = $2, devolvido_centavos = $3 WHERE id = $1",
        [pagamentoId, o.situacao, o.devolvidoCentavos ?? 0],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Cancela pelo painel como o dono faria (POST com o `visto` dado). */
async function cancelarPeloPainel(
  s: ServidorDeTeste,
  id: string,
  visto: string,
  motivo = "",
): Promise<Awaited<ReturnType<typeof postarLogado>>> {
  return postarLogado(s, `/painel/agenda/${id}/cancelar`, { motivo, visto });
}

/** Uma reserva por hora, com o endereço do checkout já gravado (como o laço deixaria). */
async function reservaAs(m: Mundo, hora: string): Promise<Reserva> {
  return semearReserva(a, m, { inicio: sp(DIA, hora), telefone: fone(1), checkout: true });
}

describe("E1. ponta a ponta, tudo pela tela", () => {
  it("conta ligada pela tela, serviço 'Paga ao reservar', marcação pelo link, pagamento no falso e aviso: agenda e detalhe com o selo", async () => {
    const m = await mundoPagamento(a, { conexao: false, semCobrar: true });
    const t = await montar();
    t.mp.controle.definirConta("222", { nome: "Maria Souza", email: "maria@exemplo.com.br" });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    // A conta: pede a ligação, a volta do MP guarda a conta, a senha liga.
    const pagina = await obter(dono, "/painel/pagamento");
    const ligar = await postarForm(dono, "/painel/pagamento/ligar", {
      _csrf: extrairCsrf(pagina.body),
    });
    const link = /<a class="ax-botao" href="([^"]+)" rel="noreferrer">/.exec(ligar.body)?.[1];
    const estado = new URL((link ?? "").replace(/&amp;/g, "&")).searchParams.get("state") ?? "";
    const volta = await obter(
      dono,
      `/painel/pagamento/volta?code=${t.escolha.codigoDe("222")}&state=${estado}`,
    );
    expect(volta.statusCode).toBe(303);
    const tela = await obter(dono, "/painel/pagamento");
    const confirmou = await postarLogado(dono, "/painel/pagamento/confirmar", {
      pedido: /name="pedido" value="([^"]+)"/.exec(tela.body)?.[1] ?? "",
      senha: SENHA_BOA,
    });
    expect(confirmou.headers.location).toBe("/painel/pagamento?ok=ligada");

    // O Corte passa a "Paga ao reservar" a R$ 80,00 (o preço da cobrança de 8000 centavos).
    const servico = await postarLogado(dono, `/painel/servicos/${m.servicoPago}`, {
      nome: "Corte",
      duracao: "30",
      preco: "80,00",
      pagamento: "reserva",
    });
    expect(servico.statusCode).toBe(303);

    // O cliente reserva pelo link e paga no MP falso; o aviso chega assinado.
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const { resposta } = await marcarPelaTela(
      t.s,
      { codigo, servico: m.servicoPago, profissional: m.profissional },
      DIA,
      sp(DIA, "10:00"),
      { nome: NOME, whatsapp: fone(1) },
    );
    expect(resposta.statusCode).toBe(303);
    const [agendamentoId] = (await agendamentosDe(a, m.empresa)).map((l) => l.id);
    expect(agendamentoId).toBeDefined();
    const id = agendamentoId ?? "";
    const cobranca = await cobrancaDoAgendamento(a, m.empresa, id);
    if (cobranca === null) {
      throw new Error("sem cobrança");
    }
    const mpPagamento = t.mp.controle.pagar(cobranca.referencia);
    const aviso = await t.s.app.inject({
      method: "POST",
      url: `/avisos/mercado-pago/${cobranca.referencia}?type=payment&data.id=${mpPagamento}`,
      headers: cabecalhosDoAviso(mpPagamento, { segredo: SEGREDO }),
    });
    expect(aviso.statusCode).toBe(200);
    await t.pagamento?.laco.rodadaRede();

    const lista = await obter(dono, `/painel/agenda?data=${DIA}`);
    expect(lista.body).toContain('<span class="ax-selo ok">Pago pelo Mercado Pago</span>');
    const detalhe = await obter(dono, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("Pago pelo Mercado Pago");
    expect(detalhe.body).toMatch(
      /<dt>Pagamento<\/dt><dd>R\$ 80,00 em \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}\. Número do pagamento no Mercado Pago: \d+\.<\/dd>/,
    );
    expect(detalhe.body).toContain(`Número do pagamento no Mercado Pago: ${mpPagamento}.`);
  });
});

describe("E1b. a reserva que ainda espera pagamento", () => {
  it("prazo no futuro: 'Aguardando o cliente pagar até'; vencido e ainda não liberado: 'O prazo para pagar terminou'; nenhum selo a mais", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);

    const futuro = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const prazoFuturo = await prazoDaReserva(m, futuro.cobrancaId);
    const comFuturo = await obter(dono, `/painel/agenda/${futuro.agendamentoId}`);
    expect(comFuturo.body).toContain(
      `<dt>Pagamento</dt><dd>Aguardando o cliente pagar até ${prazoFuturo}.</dd>`,
    );
    expect(comFuturo.body).toContain("Aguardando pagamento");
    expect(comFuturo.body).not.toContain("O prazo para pagar terminou");
    expect(comFuturo.body).not.toContain("Pago pelo Mercado Pago");

    const passado = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      ...vencida(),
    });
    const prazoPassado = await prazoDaReserva(m, passado.cobrancaId);
    const comPassado = await obter(dono, `/painel/agenda/${passado.agendamentoId}`);
    expect(comPassado.body).toContain(
      `<dt>Pagamento</dt><dd>O prazo para pagar terminou em ${prazoPassado}. O horário é liberado sozinho em alguns minutos.</dd>`,
    );
    expect(comPassado.body).not.toContain("Aguardando o cliente pagar");
    expect(comPassado.body).not.toContain("Pago pelo Mercado Pago");
  });
});

describe("E3w. pago e remarcado", () => {
  it("a nova mostra o selo de pago; a antiga diz que o pagamento acompanhou a remarcação, sem selo de pago", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const nova = await remarcarPeloLink(
      m.empresa,
      r.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "11:00") },
      gerarCodigoLink(),
      await validaDesdeDe(a, m.empresa),
    );
    expect(nova?.ok).toBe(true);
    const [novo] = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.agendamentos WHERE remarcado_de_id = $1",
      [r.agendamentoId],
      m.empresa,
    );
    await devolucaoNaReserva(a, m, r, { motivo: "horario_ocupado", estado: "feita" });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);

    const pedido = await obter(dono, `/painel/agenda/${novo?.id ?? ""}`);
    expect(pedido.body).toContain("<dt>Devolução</dt>");
    expect(pedido.body).toContain("Pago pelo Mercado Pago");
    const antiga = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(antiga.body).toContain("O pagamento acompanhou a remarcação.");
    expect(antiga.body).not.toContain("Pago pelo Mercado Pago");
    expect(antiga.body).not.toContain("<dt>Devolução</dt>");
    const agenda = await obter(dono, `/painel/agenda?data=${DIA}&cancelados=1`);
    expect(agenda.body.split("Pago pelo Mercado Pago")).toHaveLength(2);
    expect(agenda.body).toContain("Remarcado");
  });
});

describe("E4 a E7. pago e cancelado, devoluções e estornos", () => {
  it("E4. pago e cancelado: 'Cancelado' e 'Pago pelo Mercado Pago', com a frase da devolução combinada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const cancelou = await cancelarPeloPainel(dono, r.agendamentoId, "pago");
    expect(cancelou.statusCode).toBe(303);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain("Cancelado");
    expect(pagina.body).toContain("Pago pelo Mercado Pago");
    expect(pagina.body).toContain(
      "Cancelado depois de pago. A devolução é combinada com o cliente: o sistema ainda não devolve sozinho.",
    );
    expect(pagina.body).toContain('<span class="ax-selo ok">Pago pelo Mercado Pago</span>');
    // Cancelado não é "confirmado": a página de cancelar não oferece o botão "mesmo pago".
    const depois = await obter(dono, `/painel/agenda/${r.agendamentoId}/cancelar`);
    expect(depois.body).toContain(">Sim, cancelar o horário</button>");
    expect(depois.body).not.toContain("mesmo pago");
  });

  it("E5w. cancelada com devolução pendente, feita e falhou: o selo e a linha de cada uma", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const casos = [
      {
        hora: "10:00",
        estado: "pendente" as const,
        classe: "ax-selo alerta",
        selo: "Devolução em andamento",
        linha:
          "Em andamento: R$ 80,00. Motivo: o horário não estava mais livre quando o pagamento chegou.",
      },
      {
        hora: "11:00",
        estado: "feita" as const,
        classe: "ax-selo",
        selo: "Valor devolvido",
        linha:
          "Devolvido ao cliente: R$ 80,00. Motivo: o horário não estava mais livre quando o pagamento chegou.",
      },
      {
        hora: "14:00",
        estado: "falhou" as const,
        classe: "ax-selo erro",
        selo: "Devolução falhou",
        linha:
          "Não foi possível devolver R$ 80,00. Motivo da devolução: o horário não estava mais livre quando o pagamento chegou.",
      },
    ];
    for (const caso of casos) {
      const r = await semearReserva(a, m, { inicio: sp(DIA, caso.hora), telefone: fone(1) });
      expect(
        (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
      ).toBe(303);
      await devolucaoNaReserva(a, m, r, { motivo: "horario_ocupado", estado: caso.estado });
      const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
      expect(pagina.body).toContain(`<span class="${caso.classe}">${caso.selo}</span>`);
      expect(pagina.body).toContain(`<dt>Devolução</dt><dd>${caso.linha}`);
    }
  });

  it("E5x. devolução falhou: o dono vê o atalho; o administrador atuando lê a frase; ambiente sem pagamento, nada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const com = await montar();
    const dono = await logado(com.s, "dono@a.test", "dono", m.empresa);
    await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento");
    await devolucaoNaReserva(a, m, r, { motivo: "valor_diferente", estado: "falhou" });
    const doDono = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(doDono.body).toContain('<a href="/painel/pagamento">Abrir Pagamento</a>');
    expect(doDono.body).not.toContain("O dono pode ver a conta em Pagamento.");

    const admin = await logado(com.s, "adm@ax.test", "admin_axiordos");
    expect((await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode).toBe(
      303,
    );
    const doAdmin = await obter(admin, `/painel/agenda/${r.agendamentoId}`);
    expect(doAdmin.body).toContain("O dono pode ver a conta em Pagamento.");
    expect(doAdmin.body).not.toContain("Abrir Pagamento");

    const semPagamento = await montar({ semPagamento: true });
    const sem = await logado(semPagamento.s, "dono@c.test", "dono", m.empresa);
    const semAtalho = await obter(sem, `/painel/agenda/${r.agendamentoId}`);
    expect(semAtalho.body).toContain("Não foi possível devolver R$ 80,00.");
    expect(semAtalho.body).not.toContain("Abrir Pagamento");
    expect(semAtalho.body).not.toContain("O dono pode ver a conta em Pagamento.");
  });

  it("E5m. cada um dos cinco motivos sai com o seu texto na devolução feita", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const motivos = [
      ["horario_ocupado", "o horário não estava mais livre quando o pagamento chegou"],
      ["pagamento_repetido", "o cliente pagou mais de uma vez"],
      ["reserva_cancelada", "a reserva já estava cancelada quando o pagamento chegou"],
      ["valor_diferente", "o valor pago foi diferente do cobrado"],
      ["orcamento_usado", "o desconto já tinha sido usado em outra reserva"],
    ] as const;
    const horas = ["10:00", "11:00", "14:00", "15:00", "16:00"];
    for (const [i, [motivo, texto]] of motivos.entries()) {
      const r = await semearReserva(a, m, {
        inicio: sp(DIA, horas[i] ?? "10:00"),
        telefone: fone(1),
      });
      await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento");
      await devolucaoNaReserva(a, m, r, { motivo, estado: "feita" });
      const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
      expect(pagina.body).toContain(`Devolvido ao cliente: R$ 80,00. Motivo: ${texto}.</dd>`);
    }
  });

  it("E6w. pago com segundo pagamento devolvido: selo de pago e a linha de devolução com o motivo", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    await devolucaoNaReserva(a, m, r, { motivo: "pagamento_repetido", estado: "feita" });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain("Pago pelo Mercado Pago");
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>Devolvido ao cliente: R$ 80,00. Motivo: o cliente pagou mais de uma vez.</dd>",
    );
  });

  it("E7w. estornado, devolvido em parte e contestado, com e sem cancelamento: os textos exatos", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const estorno = await reservaAs(m, "10:00");
    await confirmarCom(m, estorno, { situacao: "refunded", mpPagamento: "9001" });
    const emParte = await reservaAs(m, "11:00");
    await confirmarCom(m, emParte, {
      situacao: "approved",
      devolvidoCentavos: 3000,
      mpPagamento: "9002",
    });
    const contestado = await reservaAs(m, "14:00");
    await confirmarCom(m, contestado, { situacao: "charged_back", mpPagamento: "9003" });

    const antes = {
      estorno: await obter(dono, `/painel/agenda/${estorno.agendamentoId}`),
      emParte: await obter(dono, `/painel/agenda/${emParte.agendamentoId}`),
      contestado: await obter(dono, `/painel/agenda/${contestado.agendamentoId}`),
    };
    expect(antes.estorno.body).toContain(
      "<dt>Pagamento</dt><dd>Pago: R$ 80,00. Devolvido: R$ 80,00. Número do pagamento no Mercado Pago: 9001.</dd>",
    );
    expect(antes.emParte.body).toContain(
      "<dt>Pagamento</dt><dd>Pago: R$ 80,00. Devolvido: R$ 30,00. Ficou com a empresa: R$ 50,00. Número do pagamento no Mercado Pago: 9002.</dd>",
    );
    expect(antes.contestado.body).toContain(
      "<dt>Pagamento</dt><dd>R$ 80,00. O cliente contestou no cartão. Veja no Mercado Pago. Número do pagamento no Mercado Pago: 9003.</dd>",
    );

    expect(antes.estorno.body).toContain('<span class="ax-selo">Pago e devolvido</span>');
    expect(antes.emParte.body).toContain(
      '<span class="ax-selo alerta">Pago, devolvido em parte</span>',
    );
    expect(antes.contestado.body).toContain(
      '<span class="ax-selo alerta">Pagamento contestado</span>',
    );

    for (const r of [estorno, emParte, contestado]) {
      expect((await cancelarPeloPainel(dono, r.agendamentoId, "pago")).statusCode).toBe(303);
    }
    const depois = {
      estorno: await obter(dono, `/painel/agenda/${estorno.agendamentoId}`),
      emParte: await obter(dono, `/painel/agenda/${emParte.agendamentoId}`),
      contestado: await obter(dono, `/painel/agenda/${contestado.agendamentoId}`),
    };
    expect(depois.estorno.body).not.toContain("o sistema ainda não devolve sozinho");
    expect(depois.emParte.body).toContain(
      "Ficou com a empresa: R$ 50,00. Número do pagamento no Mercado Pago: 9002. Cancelado depois de pago. O que falta devolver é combinado com o cliente: o sistema ainda não devolve sozinho.",
    );
    expect(depois.contestado.body).not.toContain("o sistema ainda não devolve sozinho");
  });
});

describe("E8. serviço pago no local", () => {
  it("a célula da situação é a de hoje; sem linhas de pagamento no detalhe", async () => {
    const m = await mundoPagamento(a);
    const id = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servicoLivre,
      inicio: sp(DIA, "15:00"),
      fim: sp(DIA, "15:30"),
      cliente: NOME,
    });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const lista = await obter(dono, `/painel/agenda?data=${DIA}`);
    expect(lista.body).toContain('<td><span class="ax-selo ok">Confirmado</span></td>');
    const detalhe = await obter(dono, `/painel/agenda/${id}`);
    expect(detalhe.body).not.toContain("<dt>Pagamento</dt>");
    expect(detalhe.body).not.toContain("<dt>Devolução</dt>");
  });
});

describe("E12w a E14w. cancelar com a situação que a pessoa viu", () => {
  it("E12w. o cliente paga com a página aberta: 409, a página nova traz o pago; o segundo POST cancela", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const aberta = await obter(dono, `/painel/agenda/${r.agendamentoId}/cancelar`);
    expect(aberta.body).toContain('name="visto" value="aguardando_pagamento"');

    await confirmarComPagamento(a, m, r);
    const primeiro = await postarForm(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      _csrf: extrairCsrf(aberta.body),
      visto: oculto(aberta.body, "visto"),
      motivo: "Cliente desistiu",
    });
    expect(primeiro.statusCode).toBe(409);
    expect(primeiro.body).toContain("O cliente acabou de pagar. O horário não foi cancelado.");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(primeiro.body).toContain('name="visto" value="pago"');
    expect(primeiro.body).toContain("Este atendimento já foi pago pelo Mercado Pago");
    expect(primeiro.body).toContain("Sim, cancelar mesmo pago");
    expect(primeiro.body).toContain("Cliente desistiu");

    const segundo = await postarForm(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      _csrf: extrairCsrf(primeiro.body),
      visto: oculto(primeiro.body, "visto"),
      motivo: "Cliente desistiu",
    });
    expect(segundo.statusCode).toBe(303);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });

  it("E14w. aguardando, ninguém pagou: cancela (303)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const cancelou = await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento");
    expect(cancelou.statusCode).toBe(303);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });

  it("E16w. 'visto' ausente, vazio ou fora dos três textos: 400 e nada gravado; 'pago' sobre confirmado comum: 409", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const ausente = await postarLogado(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      motivo: "",
    });
    const vazio = await cancelarPeloPainel(dono, r.agendamentoId, "");
    const x = await cancelarPeloPainel(dono, r.agendamentoId, "x");
    for (const resposta of [ausente, vazio, x]) {
      expect(resposta.statusCode).toBe(400);
      expect(resposta.body).toContain("Confira a situação do horário abaixo e confirme de novo.");
    }
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");

    const comum = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servicoLivre,
      inicio: sp(DIA, "15:00"),
      fim: sp(DIA, "15:30"),
      cliente: NOME,
    });
    const pagoSobreComum = await cancelarPeloPainel(dono, comum, "pago");
    expect(pagoSobreComum.statusCode).toBe(409);
    expect(pagoSobreComum.body).toContain("A situação deste horário mudou. Confira de novo.");
    expect(await statusDoAgendamento(a, m.empresa, comum)).toBe("confirmado");
  });
});

describe("E22w. quem não pode cancelar", () => {
  it("funcionário 403; dono de outra empresa 404; administrador atuando cancela o pago com o 'visto' certo (303)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await confirmarComPagamento(a, m, r);
    const s = await montar();
    const funcionario = await logado(s.s, "func@a.test", "funcionario", m.empresa);
    expect(
      (await obter(funcionario, `/painel/agenda/${r.agendamentoId}/cancelar`)).statusCode,
    ).toBe(403);
    expect((await cancelarPeloPainel(funcionario, r.agendamentoId, "pago")).statusCode).toBe(403);

    const outra = await semearEmpresa(a, { nome: "Salão do Bairro" });
    const donoB = await logado(s.s, "dono@b.test", "dono", outra);
    expect((await obter(donoB, `/painel/agenda/${r.agendamentoId}/cancelar`)).statusCode).toBe(404);
    expect((await cancelarPeloPainel(donoB, r.agendamentoId, "pago")).statusCode).toBe(404);

    const admin = await logado(s.s, "adm@ax.test", "admin_axiordos");
    expect((await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode).toBe(
      303,
    );
    expect((await cancelarPeloPainel(admin, r.agendamentoId, "pago")).statusCode).toBe(303);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });
});

describe("E23w a E26w. a página de cancelar diz o que já foi pago", () => {
  it("pago, estornado, em parte e contestado: texto exato, 'combine a devolução' só no primeiro, o botão 'mesmo pago' só no primeiro", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pago = await reservaAs(m, "10:00");
    await confirmarComPagamento(a, m, pago);
    const estorno = await reservaAs(m, "11:00");
    await confirmarCom(m, estorno, { situacao: "refunded", mpPagamento: "9101" });
    const emParte = await reservaAs(m, "14:00");
    await confirmarCom(m, emParte, {
      situacao: "approved",
      devolvidoCentavos: 3000,
      mpPagamento: "9102",
    });
    const contestado = await reservaAs(m, "15:00");
    await confirmarCom(m, contestado, { situacao: "charged_back", mpPagamento: "9103" });

    const casos = [
      {
        r: pago,
        texto:
          "Este atendimento já foi pago pelo Mercado Pago (R$ 80,00). Cancelar não devolve o dinheiro: combine a devolução com o cliente.",
        botao: "Sim, cancelar mesmo pago",
      },
      {
        r: estorno,
        texto:
          "Este atendimento foi pago pelo Mercado Pago e o valor (R$ 80,00) já foi devolvido. Cancelar não mexe em dinheiro.",
        botao: "Sim, cancelar o horário",
      },
      {
        r: emParte,
        texto:
          "Foram pagos R$ 80,00 e R$ 30,00 já foram devolvidos. Cancelar não devolve os R$ 50,00 restantes: combine com o cliente.",
        botao: "Sim, cancelar o horário",
      },
      {
        r: contestado,
        texto:
          "O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Cancelar não muda a contestação.",
        botao: "Sim, cancelar o horário",
      },
    ];
    for (const caso of casos) {
      const pagina = await obter(dono, `/painel/agenda/${caso.r.agendamentoId}/cancelar`);
      expect(pagina.statusCode).toBe(200);
      expect(pagina.body).toContain(`<div class="ax-aviso" role="note">${caso.texto}</div>`);
      expect(pagina.body).toContain('<input type="hidden" name="visto" value="pago">');
      expect(pagina.body).toContain(`>${caso.botao}</button>`);
    }
    const so = await obter(dono, `/painel/agenda/${estorno.agendamentoId}/cancelar`);
    expect(so.body).not.toContain("combine a devolução");
    expect(so.body).not.toContain("mesmo pago");
  });
});

describe("E28w. a página aberta e outra pessoa cancela", () => {
  it("o POST da página velha dá 409 com a mensagem de hoje, sem aviso de pagamento", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const aberta = await obter(dono, `/painel/agenda/${r.agendamentoId}/cancelar`);

    const outra = await cancelar(m.empresa, a.ator, r.agendamentoId, "outra pessoa", {
      visto: "aguardando_pagamento",
    });
    expect(outra).toBe("ok");
    const velho = await postarForm(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      _csrf: extrairCsrf(aberta.body),
      visto: oculto(aberta.body, "visto"),
      motivo: "",
    });
    expect(velho.statusCode).toBe(409);
    expect(velho.body).toContain(MSG_ALTERADO);
    expect(velho.body).not.toContain("Cancelar não devolve o dinheiro");
    expect(velho.body).not.toContain("já foi pago");
  });
});

describe("E29. motivo longo demais num pago", () => {
  it("400; o motivo volta na página; 'visto' continua 'pago'; nada gravado", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await confirmarComPagamento(a, m, r);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const longo = "x".repeat(MOTIVO_CANCELAMENTO_MAX + 1);
    const resposta = await cancelarPeloPainel(dono, r.agendamentoId, "pago", longo);
    expect(resposta.statusCode).toBe(400);
    expect(resposta.body).toContain(`Use no máximo ${MOTIVO_CANCELAMENTO_MAX} letras.`);
    expect(resposta.body).toContain(longo);
    expect(resposta.body).toContain('<input type="hidden" name="visto" value="pago">');
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    expect(oculto(resposta.body, "visto")).toBe("pago");
  });
});

/**
 * Pagamento que o `resolver` recebe como o MP informaria (o caminho real, sem gravar direto no banco).
 * `valorCentavos` é o valor que o MP informa (8000 se não der).
 */
async function resolverComMp(
  m: Mundo,
  r: Reserva,
  mp: string,
  o: Partial<PagamentoRecebido> & { valorCentavos?: number } = {},
): Promise<void> {
  const { valorCentavos = 8000, ...extra } = o;
  await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
    m.empresa,
    r.cobrancaId,
    aprovado(r.referencia, mp, valorCentavos, extra),
  );
}

/** A devolução que falhou (o estado gravado em `devolucoes`), como a PR D deixa. */
async function devolucoesFalharam(m: Mundo): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.devolucoes SET estado = 'falhou' WHERE empresa_id = $1", [m.empresa]),
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Espera até haver `n` operações presas numa trava (ordem forçada, sem corrida). */
async function esperarFila(n: number): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted",
    );
    if ((rows[0]?.n ?? 0) >= n) {
      return;
    }
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error(`a fila não chegou a ${n} operações presas numa trava`);
}

describe("E33w. devolução que o MP já fez ou contestou, pela tela", () => {
  it("E33a. cancelado, pago depois, falhou e o MP informa refunded: 'Valor devolvido', linha feita, sem atalho", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await resolverComMp(m, r, "77");
    await devolucoesFalharam(m);
    await resolverComMp(m, r, "77", { situacao: "refunded", devolvidoCentavos: 8000 });
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo">Valor devolvido</span>');
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>Devolvido ao cliente: R$ 80,00. Motivo: a reserva já estava cancelada quando o pagamento chegou.</dd>",
    );
    expect(pagina.body).not.toContain("Devolução falhou");
    expect(pagina.body).not.toContain("Abrir Pagamento");
  });

  it("E33c. cancelado, falhou e o MP informa charged_back: 'Pagamento contestado', linha da contestação, sem atalho", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await resolverComMp(m, r, "77");
    await devolucoesFalharam(m);
    await resolverComMp(m, r, "77", { situacao: "charged_back" });
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Pagamento contestado</span>');
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>R$ 80,00. O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora.</dd>",
    );
    expect(pagina.body).not.toContain("Abrir Pagamento");
    expect(pagina.body).not.toContain("Não foi possível devolver");
  });

  it("E33f. cancelado, falhou e o MP informa 3000 devolvidos: 'Devolução falhou', com 'já foram devolvidos' e o atalho", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await resolverComMp(m, r, "77");
    await devolucoesFalharam(m);
    await resolverComMp(m, r, "77", { devolvidoCentavos: 3000 });
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo erro">Devolução falhou</span>');
    expect(pagina.body).toContain(
      '<dt>Devolução</dt><dd>Não foi possível devolver R$ 80,00. Motivo da devolução: a reserva já estava cancelada quando o pagamento chegou. R$ 30,00 já foram devolvidos. <a href="/painel/pagamento">Abrir Pagamento</a></dd>',
    );
  });

  it("E33i. pago, com o segundo pagamento devolvido (falhou, refunded): selo de pago e a linha 'Devolvido ao cliente'", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await resolverComMp(m, r, "76");
    await resolverComMp(m, r, "77");
    await devolucoesFalharam(m);
    await resolverComMp(m, r, "77", { situacao: "refunded", devolvidoCentavos: 8000 });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo ok">Pago pelo Mercado Pago</span>');
    expect(pagina.body).toContain("<dt>Devolução</dt><dd>Devolvido ao cliente: R$ 80,00. Motivo: ");
    expect(pagina.body).not.toContain("Devolução falhou");
  });

  it("E39. cancelado, devolução pendente e o MP informa 3000 devolvidos: 'Em andamento' com 'já foram devolvidos', sem atalho no parágrafo", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await resolverComMp(m, r, "77");
    await resolverComMp(m, r, "77", { devolvidoCentavos: 3000 });
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>Em andamento: R$ 80,00. Motivo: a reserva já estava cancelada quando o pagamento chegou. R$ 30,00 já foram devolvidos.</dd>",
    );
    expect(pagina.body).not.toContain("Abrir Pagamento");
  });

  it("E40. cancelado, pago de 5000 numa cobrança de 8000, devolução falhou e o MP contesta: 'R$ 50,00' e a contestação", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await resolverComMp(m, r, "77", { valorCentavos: 5000 });
    await devolucoesFalharam(m);
    await resolverComMp(m, r, "77", { valorCentavos: 5000, situacao: "charged_back" });
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>R$ 50,00. O cliente contestou este pagamento no cartão.",
    );
    expect(pagina.body).not.toContain("R$ 80,00. O cliente contestou");
  });
});

describe("E34 (achado 3). o pagamento entra entre a leitura do POST e a trava", () => {
  it("o POST espera a trava; o pago que entra antes dela dá 409 com visto 'pago', o aviso e o motivo digitado", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);

    let pronta!: () => void;
    const preso = new Promise<void>((x) => {
      pronta = x;
    });
    let soltar!: () => void;
    const porta = new Promise<void>((x) => {
      soltar = x;
    });
    // O pagamento segura a linha e o COMMIT; só solta depois que o POST já está na trava.
    const pagamentoEntra = a.comEmpresa(
      m.empresa,
      async (tx: Transacao) => {
        await tx.query("SELECT 1 FROM public.agendamentos WHERE id = $1 FOR UPDATE", [
          r.agendamentoId,
        ]);
        await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "confirmou",
          valorCentavos: 8000,
        });
        await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
          r.agendamentoId,
        ]);
        pronta();
        await porta;
      },
      { atorId: ATOR_PAGAMENTO },
    );
    await preso;
    const post = postarLogado(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
      motivo: "Cliente desistiu",
      visto: "aguardando_pagamento",
    });
    await esperarFila(1);
    soltar();
    await pagamentoEntra;
    const resposta = await post;

    expect(resposta.statusCode).toBe(409);
    expect(resposta.body).toContain("O cliente acabou de pagar. O horário não foi cancelado.");
    expect(oculto(resposta.body, "visto")).toBe("pago");
    expect(resposta.body).toContain("Este atendimento já foi pago pelo Mercado Pago (R$ 80,00).");
    expect(resposta.body).toContain("Cliente desistiu");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });
});

describe("E36 (achado 5). valores, datas, avisos e motivos que a tela mostra", () => {
  it("E36a. pago de 5000 numa cobrança de 8000, devolvido: 'Em andamento: R$ 50,00' com o motivo do valor", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await resolverComMp(m, r, "77", { valorCentavos: 5000 });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>Em andamento: R$ 50,00. Motivo: o valor pago foi diferente do cobrado.</dd>",
    );
  });

  it("E36b. a data do pagamento é a que o MP informou: 01/12/2026 às 10:05 (fuso de São Paulo)", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await resolverComMp(m, r, "77", { aprovadoEm: new Date("2026-12-01T13:05:00Z") });
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain(
      "<dt>Pagamento</dt><dd>R$ 80,00 em 01/12/2026 às 10:05. Número do pagamento no Mercado Pago: 77.</dd>",
    );
  });

  it("E36c. página de cancelar de um proposto traz o aviso de que a reserva espera o pagamento", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}/cancelar`);
    expect(pagina.body).toContain(
      "Esta reserva ainda espera o pagamento. Se o cliente pagar depois, o valor volta para ele sozinho.",
    );
  });

  it("E36d. 'visto' fora dos três textos: o 400 traz o motivo digitado", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const resposta = await cancelarPeloPainel(dono, r.agendamentoId, "x", "Motivo digitado antes");
    expect(resposta.statusCode).toBe(400);
    expect(resposta.body).toContain("Motivo digitado antes");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("E36e. 'situacao_mudou' (pago visto sobre confirmado comum): o 409 traz o motivo digitado", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const comum = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servicoLivre,
      inicio: sp(DIA, "15:00"),
      fim: sp(DIA, "15:30"),
      cliente: NOME,
    });
    const resposta = await cancelarPeloPainel(dono, comum, "pago", "Motivo digitado depois");
    expect(resposta.statusCode).toBe(409);
    expect(resposta.body).toContain("A situação deste horário mudou. Confira de novo.");
    expect(resposta.body).toContain("Motivo digitado depois");
    expect(await statusDoAgendamento(a, m.empresa, comum)).toBe("confirmado");
  });
});

describe("detalhe com mais de um pagamento e o CSS do selo", () => {
  it("um pagamento que confirmou e dois devolvidos: duas linhas de Devolução, cada uma com o motivo", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    await resolverComMp(m, r, "76");
    await resolverComMp(m, r, "77");
    await resolverComMp(m, r, "78");
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.devolucoes SET estado = 'feita' WHERE empresa_id = $1", [
          m.empresa,
        ]),
      { atorId: ATOR_PAGAMENTO },
    );
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo ok">Pago pelo Mercado Pago</span>');
    expect(pagina.body.split("<dt>Devolução</dt>").length - 1).toBe(2);
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>Devolvido ao cliente: R$ 80,00. Motivo: o cliente pagou mais de uma vez.</dd>",
    );
  });

  it("E37. a folha do painel deixa o selo quebrar a linha na tabela (celular), depois da regra do selo", () => {
    const css = readFileSync(new URL("../src/web/estatico/moldura.css", import.meta.url), "utf8");
    const regra = css.indexOf(".ax-tabela .ax-selo{white-space:normal}");
    expect(regra).toBeGreaterThan(-1);
    expect(regra).toBeGreaterThan(css.indexOf(".ax-selo.vazado"));
  });
});

describe("selo de expirado: 'Não pago a tempo' quando o pagamento chegou depois do prazo (B2a, PR F, etapa A2)", () => {
  it("expirada e paga tarde: 'Não pago a tempo' no detalhe; expirada sem pagamento: 'Não pago', sem 'a tempo'", async () => {
    const m = await mundoPagamento(a);
    // A reserva vencida (o prazo já passou) é a que o banco deixa expirar.
    const tarde = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    const semPagar = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      ...vencida(),
    });
    for (const r of [tarde, semPagar]) {
      await a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query("UPDATE public.agendamentos SET status = 'expirado' WHERE id = $1", [
            r.agendamentoId,
          ]),
        { atorId: ATOR_PAGAMENTO },
      );
    }
    // O pagamento chega depois do prazo, com o horário já ocupado: vira devolução pendente. (Com o
    // horário livre, o `resolver` confirma a reserva em vez de devolver.)
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamentoId = await inserirPagamento(tx, m.empresa, tarde.cobrancaId, {
          destino: "devolver",
          situacao: "approved",
          valorCentavos: 8000,
        });
        await tx.query(
          "INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos) VALUES ($1, $2, 'horario_ocupado', 8000)",
          [m.empresa, pagamentoId],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );

    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    const comPagamento = await obter(dono, `/painel/agenda/${tarde.agendamentoId}`);
    expect(comPagamento.body).toContain('<span class="ax-selo">Não pago a tempo</span>');
    expect(comPagamento.body).not.toContain('<span class="ax-selo">Não pago</span>');

    const sem = await obter(dono, `/painel/agenda/${semPagar.agendamentoId}`);
    expect(sem.body).toContain('<span class="ax-selo">Não pago</span>');
    expect(sem.body).not.toContain("Não pago a tempo");
  });
});

/**
 * A contestação como o laço a grava: o pagamento fica `charged_back` e a falha leva o código
 * `contestado` (a última tentativa).
 */
async function marcarContestado(m: Mundo, r: Reserva): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      await tx.query(
        "UPDATE public.pagamentos SET situacao = 'charged_back' WHERE empresa_id = $1 AND cobranca_id = $2",
        [m.empresa, r.cobrancaId],
      );
      await tx.query(
        `UPDATE public.devolucoes SET erro = 'contestado'
          WHERE empresa_id = $1
            AND pagamento_id IN (SELECT id FROM public.pagamentos WHERE cobranca_id = $2)`,
        [m.empresa, r.cobrancaId],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

describe("PR F, correção 2. contestação que só o laço viu, pela agenda", () => {
  it("S1. cancelado, devolução falhou e pagamento contestado (charged_back): 'Pagamento contestado', sem 'falhou'", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await devolucaoNaReserva(a, m, r, { motivo: "reserva_cancelada", estado: "falhou" });
    await marcarContestado(m, r);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Pagamento contestado</span>');
    expect(pagina.body).toContain(
      "<dt>Devolução</dt><dd>R$ 80,00. O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora.</dd>",
    );
    expect(pagina.body).not.toContain("Devolução falhou");
    expect(pagina.body).not.toContain("Não foi possível devolver");
    expect(pagina.body).not.toContain("Abrir Pagamento");
  });

  it("S1b. a mesma contestação (pagamento charged_back) com a devolução ainda pendente: 'Pagamento contestado', nunca 'em andamento'", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await devolucaoNaReserva(a, m, r, { motivo: "reserva_cancelada", estado: "pendente" });
    await marcarContestado(m, r);
    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Pagamento contestado</span>');
    expect(pagina.body).not.toContain("Devolução em andamento");
    expect(pagina.body).not.toContain("Em andamento:");
  });
});

/** Estado da conta do MP que recebe o pagamento, gravado como a tela e o laço o leriam. */
const CONTAS_DA_DEVOLUCAO: readonly {
  readonly nome: string;
  readonly estado: string;
  readonly problema: string | null;
  readonly parada: boolean;
}[] = [
  { nome: "ligada, sem problema", estado: "ligada", problema: null, parada: false },
  { nome: "sem acesso", estado: "sem_acesso", problema: null, parada: true },
  { nome: "desligada", estado: "desligada", problema: null, parada: true },
  {
    nome: "ligada com problema sem acesso",
    estado: "ligada",
    problema: "sem_acesso",
    parada: true,
  },
];

describe("PR F, etapa 2. conta parada: selo e linha, dono e administrador", () => {
  for (const c of CONTAS_DA_DEVOLUCAO) {
    it(`conta ${c.nome}: a devolução pendente diz ${c.parada ? "Parada" : "Em andamento"}, dono e administrador`, async () => {
      const m = await mundoPagamento(a);
      const r = await reservaAs(m, "10:00");
      const s = await montar();
      const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
      expect(
        (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
      ).toBe(303);
      await devolucaoNaReserva(a, m, r, { motivo: "reserva_cancelada", estado: "pendente" });
      await comoDonoAtor(a.dono, m.empresa, a.ator, (cl) =>
        cl.query(
          "UPDATE public.mp_conexoes SET estado = $3, problema = $4 WHERE empresa_id = $1 AND id = $2",
          [m.empresa, m.conexao, c.estado, c.problema],
        ),
      );
      const motivo = "a reserva já estava cancelada quando o pagamento chegou";

      const doDono = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
      const admin = await logado(s.s, "adm@ax.test", "admin_axiordos");
      expect(
        (await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode,
      ).toBe(303);
      const doAdmin = await obter(admin, `/painel/agenda/${r.agendamentoId}`);

      if (c.parada) {
        expect(doDono.body).toContain('<span class="ax-selo alerta">Devolução parada</span>');
        expect(doDono.body).toContain(
          `<dt>Devolução</dt><dd>Parada: R$ 80,00. Motivo: ${motivo}. A conta do Mercado Pago que recebeu este pagamento está sem acesso ou desligada. <a href="/painel/pagamento">Abrir Pagamento</a></dd>`,
        );
        expect(doAdmin.body).toContain('<span class="ax-selo alerta">Devolução parada</span>');
        expect(doAdmin.body).toContain(
          `<dt>Devolução</dt><dd>Parada: R$ 80,00. Motivo: ${motivo}. A conta do Mercado Pago que recebeu este pagamento está sem acesso ou desligada. O dono pode ver a conta em Pagamento.</dd>`,
        );
        expect(doDono.body).not.toContain("Em andamento");
        expect(doAdmin.body).not.toContain("Em andamento");
      } else {
        expect(doDono.body).toContain('<span class="ax-selo alerta">Devolução em andamento</span>');
        expect(doDono.body).toContain(
          `<dt>Devolução</dt><dd>Em andamento: R$ 80,00. Motivo: ${motivo}.</dd>`,
        );
        expect(doAdmin.body).toContain(
          `<dt>Devolução</dt><dd>Em andamento: R$ 80,00. Motivo: ${motivo}.</dd>`,
        );
        expect(doDono.body).not.toContain("Parada");
        expect(doAdmin.body).not.toContain("Parada");
      }
    });
  }
});

describe("PR F, correção 2. a conta que recebeu contra outra conta da empresa (junção com a conta)", () => {
  /** A reserva cancelada com a devolução pendente, na conta que recebeu, e o dono logado. */
  async function reservaComDevolucao() {
    const m = await mundoPagamento(a);
    const r = await reservaAs(m, "10:00");
    const s = await montar();
    const dono = await logado(s.s, "dono@a.test", "dono", m.empresa);
    expect(
      (await cancelarPeloPainel(dono, r.agendamentoId, "aguardando_pagamento")).statusCode,
    ).toBe(303);
    await devolucaoNaReserva(a, m, r, { motivo: "reserva_cancelada", estado: "pendente" });
    return { m, r, dono };
  }
  const MOTIVO = "a reserva já estava cancelada quando o pagamento chegou";

  it("conta antiga (a que recebeu) sem acesso e conta nova ligada: 'Devolução parada', linha 'Parada' e uma linha 'Devolução'", async () => {
    const { m, r, dono } = await reservaComDevolucao();
    // A conta nova é ligada e a antiga vira `encerrando`; a antiga perde o acesso.
    await ligarComChave(a, mpFalsoDeProducao(), m.empresa, "1110000031");
    await comoDonoAtor(a.dono, m.empresa, a.ator, (cl) =>
      cl.query(
        "UPDATE public.mp_conexoes SET problema = 'sem_acesso' WHERE empresa_id = $1 AND id = $2",
        [m.empresa, m.conexao],
      ),
    );

    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Devolução parada</span>');
    expect(pagina.body).toContain(
      `<dt>Devolução</dt><dd>Parada: R$ 80,00. Motivo: ${MOTIVO}. A conta do Mercado Pago que recebeu este pagamento está sem acesso ou desligada. <a href="/painel/pagamento">Abrir Pagamento</a></dd>`,
    );
    expect(pagina.body.split("<dt>Devolução</dt>").length - 1).toBe(1);
    expect(pagina.body).not.toContain("Em andamento");
  });

  it("o inverso: conta que recebeu boa (encerrando, sem problema) e outra conta da empresa desligada: 'Devolução em andamento', uma linha", async () => {
    const { m, r, dono } = await reservaComDevolucao();
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa, "1110000032");
    await criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: cofreDeTeste(a) }).desligar(
      m.empresa,
      a.ator,
    );

    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Devolução em andamento</span>');
    expect(pagina.body).toContain(
      `<dt>Devolução</dt><dd>Em andamento: R$ 80,00. Motivo: ${MOTIVO}.</dd>`,
    );
    expect(pagina.body.split("<dt>Devolução</dt>").length - 1).toBe(1);
    expect(pagina.body).not.toContain("Parada");
  });

  it("linha 'Parada' com R$ 30,00 já devolvidos: traz 'R$ 30,00 já foram devolvidos.'", async () => {
    const { m, r, dono } = await reservaComDevolucao();
    await comoDonoAtor(a.dono, m.empresa, a.ator, (cl) =>
      cl.query(
        "UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE empresa_id = $1 AND id = $2",
        [m.empresa, m.conexao],
      ),
    );
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.pagamentos SET devolvido_centavos = 3000 WHERE empresa_id = $1 AND cobranca_id = $2",
          [m.empresa, r.cobrancaId],
        ),
      { atorId: ATOR_PAGAMENTO },
    );

    const pagina = await obter(dono, `/painel/agenda/${r.agendamentoId}`);
    expect(pagina.body).toContain('<span class="ax-selo alerta">Devolução parada</span>');
    expect(pagina.body).toContain("Parada: R$ 80,00.");
    expect(pagina.body).toContain("R$ 30,00 já foram devolvidos.");
  });
});

describe("PR F, correção 2. a página de confirmar: a lista de dados e a frase seguinte", () => {
  it("serviço que não cobra: '</dl>' seguido na linha de baixo de '<p class=\"pn-links\">', sem linha em branco", async () => {
    const m = await mundoPagamento(a);
    const s = await montar();
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const pagina = (servico: string) =>
      urlMarcar({ codigo, servico, profissional: m.profissional }, DIA, sp(DIA, "10:00"));

    const semCobrar = await obter(s.s, pagina(m.servicoLivre));
    expect(semCobrar.body).toContain('</dl>\n<p class="pn-links">');
    expect(semCobrar.body).not.toContain("</dl>\n\n");

    const cobra = await obter(s.s, pagina(m.servicoPago));
    expect(cobra.body).toContain('</dl><p class="ax-nota">Este serviço é pago ao reservar.');
  });
});
