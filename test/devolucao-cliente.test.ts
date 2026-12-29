import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { MotivoDevolucao, SituacaoMp } from "../src/dominio/pagamento.ts";
import { criarLimiteIp, type LimiteIp } from "../src/web/limite-ip.ts";
import {
  MOTIVOS_DEVOLUCAO,
  TEXTO_DA_DEVOLUCAO,
  textoDaDevolucao,
} from "../src/web/textos-devolucao.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { fone, linkDe, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import { urlGestao } from "./ajudantes/link-web.ts";
import {
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * O que o cliente lê sobre uma devolução (B1, PR F): a contestação no cartão aparece nas duas
 * páginas do cliente (a gestão do link e a página de pagamento), com o texto próprio e o aviso de
 * alerta. Os textos são escritos aqui, à mão, para que uma troca de palavra na tabela apareça.
 */

const TEXTO_CONTESTADO =
  "Este pagamento foi contestado no cartão. O Mercado Pago está tratando do valor.";
const TEXTO_FEITA = "O valor pago foi devolvido.";

describe("B1. textoDaDevolucao: contestada tem texto próprio, para todo motivo", () => {
  it.each(Object.keys(TEXTO_DA_DEVOLUCAO) as MotivoDevolucao[])(
    "motivo %s: contestada sai o texto do cartão",
    (motivo) => {
      expect(textoDaDevolucao(motivo, "contestada")).toBe(TEXTO_CONTESTADO);
    },
  );

  it.each(["pendente", "feita", "falhou"] as const)(
    "as outras situações (%s) saem a tabela de sempre",
    (situacao) => {
      for (const motivo of Object.keys(TEXTO_DA_DEVOLUCAO) as MotivoDevolucao[]) {
        expect(textoDaDevolucao(motivo, situacao)).toBe(TEXTO_DA_DEVOLUCAO[motivo][situacao]);
      }
    },
  );

  it("a frase dos motivos da agenda não mudou", () => {
    expect(MOTIVOS_DEVOLUCAO).toEqual({
      horario_ocupado: "o horário não estava mais livre quando o pagamento chegou",
      pagamento_repetido: "o cliente pagou mais de uma vez",
      reserva_cancelada: "a reserva já estava cancelada quando o pagamento chegou",
      valor_diferente: "o valor pago foi diferente do cobrado",
      orcamento_usado: "o desconto já tinha sido usado em outra reserva",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// As duas páginas, com o banco real.
// ---------------------------------------------------------------------------------------------

let a: Ambiente;
let servidores: ServidorDeTeste[] = [];

const DIA = diaDeHoje(3);
const SEM_LIMITE = (): LimiteIp => criarLimiteIp({ maximo: 1_000_000 });

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});
afterEach(async () => {
  for (const s of servidores) {
    await s.fechar();
  }
  servidores = [];
});

async function montar(): Promise<ServidorDeTeste> {
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento: null,
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
    limitePaginaPagamento: SEM_LIMITE(),
  });
  servidores.push(s);
  return s;
}

/** Uma devolução num pagamento novo da cobrança: nasce `approved` (o gatilho exige) e a situação chega depois. */
async function devolucaoNaCobranca(
  m: Mundo,
  cobrancaId: string,
  o: {
    motivo: MotivoDevolucao;
    estado: "pendente" | "feita" | "falhou";
    situacao: SituacaoMp;
    /** O `erro` que o laço grava na última falha (ex.: `contestado`). */
    erro?: string;
  },
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, m.empresa, cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      if (o.situacao !== "approved") {
        await tx.query("UPDATE public.pagamentos SET situacao = $2 WHERE id = $1", [
          pagamentoId,
          o.situacao,
        ]);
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
      if (o.erro !== undefined) {
        await tx.query(
          "UPDATE public.devolucoes SET erro = $2 WHERE empresa_id = $1 AND pagamento_id = $3",
          [m.empresa, o.erro, pagamentoId],
        );
      }
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Uma reserva desistida pelo link (cancelada), com a devolução que chega depois. */
async function desistidaComDevolucao(
  m: Mundo,
  telefone: string,
  o: {
    motivo: MotivoDevolucao;
    estado: "pendente" | "feita" | "falhou";
    situacao: SituacaoMp;
    erro?: string;
  },
): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(DIA, "10:00"),
    telefone,
    checkout: true,
  });
  expect(await linkDe(a, undefined, true).cancelarPeloLink(m.empresa, r.token)).toBe("ok");
  await devolucaoNaCobranca(m, r.cobrancaId, o);
  return r;
}

describe("B1. a página de pagamento mostra a contestação e a devolução feita", () => {
  it("contestada: o texto do cartão no aviso de alerta", async () => {
    const m = await mundoPagamento(a);
    const r = await desistidaComDevolucao(m, fone(1), {
      motivo: "reserva_cancelada",
      estado: "pendente",
      situacao: "charged_back",
    });
    const resposta = await obter(await montar(), `/pagamento/${r.referencia}`);
    expect(resposta.statusCode).toBe(200);
    expect(resposta.body).toContain(TEXTO_CONTESTADO);
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
    expect(resposta.body).not.toContain(TEXTO_FEITA);
  });

  it("feita (estornada): o texto de devolvido no aviso de confirmação", async () => {
    const m = await mundoPagamento(a);
    const r = await desistidaComDevolucao(m, fone(2), {
      motivo: "reserva_cancelada",
      estado: "pendente",
      situacao: "refunded",
    });
    const resposta = await obter(await montar(), `/pagamento/${r.referencia}`);
    expect(resposta.body).toContain(TEXTO_FEITA);
    expect(resposta.body).toContain('class="ax-aviso ok" role="status"');
    expect(resposta.body).not.toContain(TEXTO_CONTESTADO);
  });
});

describe("PR F, correção 2. contestação que só o laço viu, nas páginas do cliente", () => {
  it("S1 na página de pagamento: devolução falhou com o pagamento charged_back: a contestação, sem 'Não conseguimos devolver'", async () => {
    const m = await mundoPagamento(a);
    const r = await desistidaComDevolucao(m, fone(5), {
      motivo: "reserva_cancelada",
      estado: "falhou",
      situacao: "charged_back",
      erro: "contestado",
    });
    const resposta = await obter(await montar(), `/pagamento/${r.referencia}`);
    expect(resposta.body).toContain(TEXTO_CONTESTADO);
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
    expect(resposta.body).not.toContain("Não conseguimos devolver");
  });

  it("S1 na gestão: devolução pendente com o pagamento charged_back: a contestação, nunca 'Em andamento'", async () => {
    const m = await mundoPagamento(a);
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const r = await desistidaComDevolucao(m, fone(6), {
      motivo: "reserva_cancelada",
      estado: "pendente",
      situacao: "charged_back",
      erro: "contestado",
    });
    const resposta = await obter(await montar(), urlGestao(codigo, r.token));
    expect(resposta.body).toContain(TEXTO_CONTESTADO);
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
    expect(resposta.body).not.toContain("Em andamento");
  });

  it("contestação encerrada: pagamento approved de novo com a falha gravada como contestado: a frase de falha, sem o texto do cartão", async () => {
    const m = await mundoPagamento(a);
    const r = await desistidaComDevolucao(m, fone(8), {
      motivo: "reserva_cancelada",
      estado: "falhou",
      situacao: "approved",
      erro: "contestado",
    });
    const resposta = await obter(await montar(), `/pagamento/${r.referencia}`);
    expect(resposta.body).toContain(
      "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    );
    expect(resposta.body).not.toContain(TEXTO_CONTESTADO);
  });

  it("falhou sem contestação na gestão: aviso de erro com role alert, nunca o de confirmação", async () => {
    const m = await mundoPagamento(a);
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const r = await desistidaComDevolucao(m, fone(7), {
      motivo: "horario_ocupado",
      estado: "falhou",
      situacao: "approved",
    });
    const resposta = await obter(await montar(), urlGestao(codigo, r.token));
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
    expect(resposta.body).toContain(
      "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    );
    expect(resposta.body).not.toContain('class="ax-aviso ok" role="status"');
  });
});

describe("B1. a gestão do link mostra a contestação e a devolução feita", () => {
  it("contestada na gestão: o texto do cartão no aviso de alerta", async () => {
    const m = await mundoPagamento(a);
    // O link vem antes da reserva: a gestão só vale para tokens criados depois do início do link.
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const r = await desistidaComDevolucao(m, fone(3), {
      motivo: "horario_ocupado",
      estado: "falhou",
      situacao: "in_mediation",
    });
    const resposta = await obter(await montar(), urlGestao(codigo, r.token));
    expect(resposta.statusCode).toBe(200);
    // Desistência com devolução: o texto da página cancelada é "Reserva cancelada." e não promete
    // devolução (o aviso de alerta já trata do valor).
    expect(resposta.body).toContain("Reserva cancelada.");
    expect(resposta.body).not.toContain("Se você chegou a pagar");
    expect(resposta.body).toContain(TEXTO_CONTESTADO);
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
  });

  it("feita na gestão: o texto de devolvido no aviso de confirmação", async () => {
    const m = await mundoPagamento(a);
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const r = await desistidaComDevolucao(m, fone(4), {
      motivo: "reserva_cancelada",
      estado: "pendente",
      situacao: "refunded",
    });
    const resposta = await obter(await montar(), urlGestao(codigo, r.token));
    expect(resposta.body).toContain(TEXTO_FEITA);
    expect(resposta.body).toContain('class="ax-aviso ok" role="status"');
    expect(resposta.body).not.toContain(TEXTO_CONTESTADO);
  });
});
