import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as ag from "../src/db/agenda.ts";
import { gradeDoDia } from "../src/db/link-publico.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import {
  fone,
  linkDe,
  permitirMarcar,
  semearAgendamentoDoLink,
} from "./ajudantes/link-marcacao.ts";
import { tudoDaResposta, urlGestao } from "./ajudantes/link-web.ts";
import {
  aprovado,
  cobrancaDoAgendamento,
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
import {
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Desistir da reserva pelo link (fatia B2a, PR F, etapa B2): a página de desistência, o POST, a
 * corrida com o pagamento, a reserva de outro cliente e os textos da gestão quando a reserva foi
 * desfeita. Banco de verdade e servidor HTTP em memória, com o pagamento falso ligado (como em
 * produção, para `/pagamento/:referencia` existir).
 */

let a: Ambiente;
let s: ServidorDeTeste;
const URL_BASE = "https://painel.teste";
const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });
const DIA = diaDeHoje(3);
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const link = () => linkDe(a, undefined, true);

beforeAll(async () => {
  a = await abrirAmbiente(16);
  s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento: pagamentoOnlineDeTeste(a, mpFalsoDeProducao(), logCapturado(), undefined, URL_BASE),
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

/** Mundo de serviço pago, com link ligado e a marcação liberada. */
async function mundoComLink(): Promise<Mundo & { readonly codigo: string }> {
  const m = await mundoPagamento(a);
  const codigo = await semearLink(a.dono, m.empresa);
  await permitirMarcar(a, m.empresa);
  return { ...m, codigo };
}

const gestaoDe = (m: { codigo: string }, r: Pick<Reserva, "token">): string =>
  urlGestao(m.codigo, r.token);

/** Devolução de um pagamento novo da cobrança (destino `devolver`), no estado pedido. */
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
         VALUES ($1, $2, 'reserva_cancelada', 8000)`,
        [m.empresa, pagamentoId],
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

describe("F. desistir da reserva (gestão, cancelar, corrida)", () => {
  it("F1: a gestão aguardando tem 'Desistir da reserva' com o link; a página de pagamento não tem", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    const gestao = await obter(s, gestaoDe(m, r));
    expect(gestao.statusCode).toBe(200);
    expect(gestao.body).toContain(
      `<a class="ax-botao linha" href="${gestaoDe(m, r)}/cancelar">Desistir da reserva</a>`,
    );
    const pagina = await obter(s, `/pagamento/${r.referencia}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).not.toContain("Desistir");
  });

  it("F2: GET com a frase e o formulário; POST 303; cancelado; horário livre; a gestão diz 'Reserva cancelada. Se você chegou a pagar...'", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });

    const pergunta = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(pergunta.statusCode).toBe(200);
    expect(pergunta.body).toContain("Desistir da reserva");
    expect(pergunta.body).toContain(
      "Desistir desta reserva? O horário é liberado na hora. Se você já pagou, o valor volta.",
    );
    expect(pergunta.body).toContain(`action="${gestaoDe(m, r)}/cancelar"`);
    expect(pergunta.body).toContain(">Desistir da reserva</button>");
    expect(pergunta.body).toContain("Voltar sem desistir");

    const post = await postarForm(s, `${gestaoDe(m, r)}/cancelar`, {});
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe(gestaoDe(m, r));
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");

    const grade = await gradeDoDia(m.empresa, {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      dia: DIA,
    });
    expect(grade.find((h) => h.rotulo === "10:00")?.livre).toBe(true);

    const gestao = await obter(s, gestaoDe(m, r));
    expect(gestao.body).toContain(
      "Reserva cancelada. Se você chegou a pagar, o valor será devolvido.",
    );
  });

  it("F3a: desistir antes de pagar: cancelado, pagamento a devolver (reserva_cancelada) e devolução de 8000", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(await link().cancelarPeloLink(m.empresa, r.token)).toBe("ok");
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "7101")),
    ).toEqual({
      efeito: "devolver",
      motivo: "reserva_cancelada",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ destino: "devolver", motivo: "reserva_cancelada" });
    const devolucoes = await donoQuery<{ motivo: string; valor_centavos: number }>(
      a,
      `SELECT d.motivo, d.valor_centavos FROM public.devolucoes d
        WHERE d.empresa_id = $1 AND d.pagamento_id = (
          SELECT p.id FROM public.pagamentos p WHERE p.empresa_id = $1 AND p.cobranca_id = $2)`,
      [m.empresa, r.cobrancaId],
      m.empresa,
    );
    expect(devolucoes).toEqual([{ motivo: "reserva_cancelada", valor_centavos: 8000 }]);
  });

  it("F3b: pagar antes de desistir: confirmado, pagamento confirmou; desistir responde pago_fale_com_a_empresa", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "7102")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await link().cancelarPeloLink(m.empresa, r.token)).toBe("pago_fale_com_a_empresa");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    const [p] = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(p).toMatchObject({ destino: "confirmou" });
  });

  it("F3c: 20 rodadas de desistir × pagar em paralelo: sempre um dos dois finais, nunca outro", async () => {
    const m = await mundoComLink();
    let cancelados = 0;
    let confirmados = 0;
    for (let k = 0; k < 20; k++) {
      const r = await semearReserva(a, m, {
        inicio: sp(diaDeHoje(3 + k), "10:00"),
        telefone: fone(100 + k),
      });
      const [desistiu, pagou] = await Promise.all([
        link().cancelarPeloLink(m.empresa, r.token),
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, `81${k}`)),
      ]);
      const status = await statusDoAgendamento(a, m.empresa, r.agendamentoId);
      const pagamentosDaRodada = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
      if (desistiu === "ok") {
        expect(status, `rodada ${k}`).toBe("cancelado");
        expect(pagamentosDaRodada[0]?.destino, `rodada ${k}`).toBe("devolver");
        cancelados += 1;
      } else {
        expect(desistiu, `rodada ${k}`).toBe("pago_fale_com_a_empresa");
        expect(pagou, `rodada ${k}`).toEqual({ efeito: "confirmado" });
        expect(status, `rodada ${k}`).toBe("confirmado");
        expect(pagamentosDaRodada[0]?.destino, `rodada ${k}`).toBe("confirmou");
        confirmados += 1;
      }
    }
    expect(cancelados + confirmados).toBe(20);
  });

  it("F5: desiste, outro telefone marca o mesmo horário, o primeiro paga: o segundo segue proposto com a cobrança dele", async () => {
    const m = await mundoComLink();
    const primeiro = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(await link().cancelarPeloLink(m.empresa, primeiro.token)).toBe("ok");
    const segundo = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(2) });
    expect(
      await pagamentos().resolver(
        m.empresa,
        primeiro.cobrancaId,
        aprovado(primeiro.referencia, "7201"),
      ),
    ).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    expect(await statusDoAgendamento(a, m.empresa, segundo.agendamentoId)).toBe("proposto");
    const cobrancaDoSegundo = await cobrancaDoAgendamento(a, m.empresa, segundo.agendamentoId);
    expect(cobrancaDoSegundo?.id).toBe(segundo.cobrancaId);
    expect(cobrancaDoSegundo?.estado).toBe("criando");
    const devolucoesDoPrimeiro = await donoQuery<{ motivo: string }>(
      a,
      `SELECT d.motivo FROM public.devolucoes d
        WHERE d.empresa_id = $1 AND d.pagamento_id = (
          SELECT p.id FROM public.pagamentos p WHERE p.empresa_id = $1 AND p.cobranca_id = $2)`,
      [m.empresa, primeiro.cobrancaId],
      m.empresa,
    );
    expect(devolucoesDoPrimeiro).toEqual([{ motivo: "reserva_cancelada" }]);
  });

  it("F6: reserva paga: GET do cancelar redireciona (303) e o POST recusa com 'já foi pago' (409)", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const pergunta = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(pergunta.statusCode).toBe(303);
    expect(pergunta.headers.location).toBe(gestaoDe(m, r));
    const post = await postarForm(s, `${gestaoDe(m, r)}/cancelar`, {});
    expect(post.statusCode).toBe(409);
    expect(post.body).toContain("já foi pago");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("F7: a reserva expira entre abrir e clicar: POST 409 'já foi cancelado ou remarcado'; segue expirado", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const aberta = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(aberta.statusCode).toBe(200);
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    // Expirada, a desistência não abre: o GET volta para a gestão.
    const depois = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(depois.statusCode).toBe(303);
    expect(depois.headers.location).toBe(gestaoDe(m, r));
    const post = await postarForm(s, `${gestaoDe(m, r)}/cancelar`, {});
    expect(post.statusCode).toBe(409);
    expect(post.body).toContain("já foi cancelado ou remarcado");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
  });

  it("F9: token de outra empresa e token malformado, GET e POST: 404 com o mesmo corpo", async () => {
    const m = await mundoComLink();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const outra = await semearEmpresa(a);
    const codigoOutra = await semearLink(a.dono, outra);
    await permitirMarcar(a, outra);

    const aberta = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(aberta.statusCode).toBe(200);
    const semReferencia = tudoDaResposta(
      await obter(s, `/agendar/${m.codigo}/horario/${"a".repeat(22)}/cancelar`),
    );
    const casos = [
      tudoDaResposta(await obter(s, `/agendar/${codigoOutra}/horario/${r.token}/cancelar`)),
      tudoDaResposta(await obter(s, `/agendar/${m.codigo}/horario/abc/cancelar`)),
      tudoDaResposta(
        await postarForm(s, `/agendar/${codigoOutra}/horario/${r.token}/cancelar`, {}),
      ),
      tudoDaResposta(await postarForm(s, `/agendar/${m.codigo}/horario/abc/cancelar`, {})),
    ];
    for (const caso of casos) {
      expect(caso).toBe(semReferencia);
    }
    // Nenhuma das tentativas mexeu na reserva.
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("proposto");
  });

  it("F21: os cancelados: a promessa só na desistência; com devolução pendente, feita ou falhou, 'Reserva cancelada.' sem a promessa", async () => {
    const m = await mundoComLink();

    // Desistência sem devolução: a promessa.
    const sem = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(await link().cancelarPeloLink(m.empresa, sem.token)).toBe("ok");
    const pagina1 = await obter(s, gestaoDe(m, sem));
    expect(pagina1.body).toContain(
      "Reserva cancelada. Se você chegou a pagar, o valor será devolvido.",
    );

    // Desistência com devolução em cada estado: sem a promessa.
    const casosDevolucao = [
      { estado: "pendente", hora: "11:00", telefone: fone(2) },
      { estado: "feita", hora: "14:00", telefone: fone(3) },
      { estado: "falhou", hora: "15:00", telefone: fone(4) },
    ] as const;
    for (const { estado, hora, telefone } of casosDevolucao) {
      const r = await semearReserva(a, m, { inicio: sp(DIA, hora), telefone });
      expect(await link().cancelarPeloLink(m.empresa, r.token)).toBe("ok");
      await devolucao(m, r, estado);
      const pagina = await obter(s, gestaoDe(m, r));
      expect(pagina.statusCode, estado).toBe(200);
      expect(pagina.body, estado).toContain("Reserva cancelada.");
      expect(pagina.body, estado).not.toContain("Se você chegou a pagar");
    }

    // Cancelado pelo cliente sem cobrança: o texto de sempre.
    const semCobranca = await semearAgendamentoDoLink(
      a,
      { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
      {
        inicio: sp(DIA, "16:00"),
        fim: sp(DIA, "16:30"),
        telefone: fone(5),
        status: "cancelado",
      },
    );
    const pagina2 = await obter(s, urlGestao(m.codigo, semCobranca.token));
    expect(pagina2.body).toContain("Este agendamento foi cancelado.");
    expect(pagina2.body).not.toContain("Reserva cancelada.");

    // Pago pelo caminho real e depois cancelado pelo dono: sem promessa (a devolução é da B3).
    const pago = await semearReserva(a, m, { inicio: sp(DIA, "17:00"), telefone: fone(6) });
    expect(
      await pagamentos().resolver(m.empresa, pago.cobrancaId, aprovado(pago.referencia, "7301")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await ag.cancelar(m.empresa, a.ator, pago.agendamentoId, null, { visto: "pago" })).toBe(
      "ok",
    );
    const pagina3 = await obter(s, gestaoDe(m, pago));
    expect(pagina3.body).toContain("Este agendamento foi cancelado.");
    expect(pagina3.body).not.toContain("Reserva cancelada");
    expect(pagina3.body).not.toContain("Se você chegou a pagar");
  });

  it("Prazo: reserva dentro da antecedência: desistir funciona (a antecedência vale só para o confirmado)", async () => {
    const m = await mundoComLink();
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET antecedencia_min = 4320 WHERE id = $1", [m.empresa]),
    );
    const r = await semearReserva(a, m, { inicio: sp(diaDeHoje(1), "10:00"), telefone: fone(1) });
    const pergunta = await obter(s, `${gestaoDe(m, r)}/cancelar`);
    expect(pergunta.statusCode).toBe(200);
    const post = await postarForm(s, `${gestaoDe(m, r)}/cancelar`, {});
    expect(post.statusCode).toBe(303);
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });
});
