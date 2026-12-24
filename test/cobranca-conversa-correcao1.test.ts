import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { criarSecretaria } from "../src/secretaria/canal.ts";
import { TEXTO_CONFERINDO_PAGAMENTO } from "../src/secretaria/cobranca.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import { MENSAGEM_FIXA } from "../src/secretaria/prompt.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  montarConversa,
  propostaDoPedido,
  reservaDoHorario,
  roteiroDaReserva,
} from "./ajudantes/cobranca-conversa.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { criarModeloFalso, ferramenta, texto, ultimoResultado } from "./ajudantes/modelo-falso.ts";
import {
  confirmarComPagamento,
  type Mundo,
  mundoPagamento,
  semearConfirmadoLink,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { secretariaDe, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * A conversa com serviço pago depois da correção 1 da C2 (B1, PR C2): o "sim" de cancelar só vale se o
 * cliente viu o resumo sem a linha do sistema; a reserva que espera pagamento tem o link na entrega, mesmo
 * quando a entrega anterior falhou; a guarda só liga para o que as reservas dizem; o link que o cliente
 * cola não vai ao modelo; sem cobrança, a secretária não consulta a proposta. Banco de verdade.
 */

let a: Ambiente;
const DIA = diaDeHoje(5);
const HORA = "15:00";

beforeAll(async () => {
  a = await abrirAmbiente(12);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Empresa com a conta do Mercado Pago ligada (a reserva grava a conexão real), e o pagamento falso. */
async function mundoLigado(): Promise<{ m: Mundo; mp: ReturnType<typeof mpFalsoDeProducao> }> {
  const base = await mundoPagamento(a, { conexao: false });
  const mp = mpFalsoDeProducao();
  const conexaoId = (await ligarComChave(a, mp, base.empresa)).conexaoId;
  return { m: { ...base, conexao: conexaoId }, mp };
}

/** O id da primeira reserva que `meus_agendamentos` (no pedido) traz. */
function idDaPrimeiraReserva(pedido: PedidoModelo): string {
  const lido = ultimoResultado(pedido) as { reservas?: { id: string }[] };
  return lido.reservas?.[0]?.id ?? "";
}

/** O endereço da página que a saída traz (o primeiro "https://"), ou "". */
function linkDe(saida: string | undefined): string {
  return /https:\/\/\S+/u.exec(saida ?? "")?.[0] ?? "";
}

/** O status da reserva no banco como a agenda o grava (`cancelado` depois de cancelar). */
async function statusDe(m: Mundo, n: string): Promise<string> {
  return (await reservaDoHorario(a, m, DIA, n))?.status ?? "";
}

describe("R5: o resumo mostrado é o que o cliente viu, sem a linha do link", () => {
  it("cancelamento nunca mostrado (a linha do link traz o mesmo dia e hora): 'ok' ao texto pronto não cancela", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("cancelar", { agendamento_id: idDaPrimeiraReserva(p) }),
      texto("Veja em https://x-y.com"),
      texto("Veja em https://x-y.com"),
      (p) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) }),
      texto("Pronto."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Acho que não vou poder, dá pra ver isso?");
    await c.enviar("ok");

    expect(await statusDe(m, HORA)).not.toBe("cancelado");
  });

  it("caso bom: 'Posso cancelar?' com a linha do link, e depois 'sim', cancela a reserva", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("cancelar", { agendamento_id: idDaPrimeiraReserva(p) }),
      (p) => texto(`Posso cancelar? ${ultimoResultado(p).resumo}`),
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) }),
      texto("Pronto, a reserva foi cancelada."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Quero cancelar.");
    await c.enviar("Sim, pode cancelar.");

    expect(await statusDe(m, HORA)).toBe("cancelado");
    expect(c.saidas.at(-1)).toBe("Pronto, a reserva foi cancelada.");
  });
});

describe("a linha do link sai na resposta que o cliente recebe, por leitura (não por lembrança do modelo)", () => {
  it("cancelada no mesmo turno: a resposta de cancelar não leva o link de uma reserva que já não espera pagamento", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("cancelar", { agendamento_id: idDaPrimeiraReserva(p) }),
      (p) => texto(`Posso cancelar? ${ultimoResultado(p).resumo}`),
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) }),
      texto("Pronto, a reserva foi cancelada."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Quero cancelar.");
    await c.enviar("Sim, pode cancelar.");

    expect(c.saidas.at(-1)).toBe("Pronto, a reserva foi cancelada.");
  });

  it("a entrega da reserva falha uma vez: na mensagem seguinte do cliente, o link sai sem depender do modelo", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    let gravacoes = 0;
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        ...turno2,
        texto("Oi! Seu horário das 15h está reservado e ainda espera o pagamento."),
        texto("Por nada!"),
      ],
      {
        envolver: {
          conversas: (b) => ({
            ...b,
            gravarMensagemSecretaria: async (v, t) => {
              gravacoes += 1;
              if (gravacoes === 2) {
                throw new Error("queda");
              }
              return b.gravarMensagemSecretaria(v, t);
            },
          }),
        },
      },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.").catch(() => undefined);
    await c.enviar("Oi? Deu certo?");

    const ultima = c.saidas.at(-1) ?? "";
    expect(ultima).toContain("ainda espera o pagamento");
    expect(linkDe(ultima)).not.toBe("");
    expect(ultima.split("https://").length - 1).toBe(1);

    // No turno seguinte o link já está no que foi gravado: não repete.
    await c.enviar("Obrigada.");
    expect(c.saidas.at(-1)).toBe("Por nada!");
  });

  it("reserva que já saiu com o link no turno: o texto da entrega não repete a linha", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [...turno1, ...turno2, texto("Certo, anotado.")]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Obrigada.");

    expect(c.saidas.at(-1)).toBe("Certo, anotado.");
  });
});

describe("guarda de reserva sem pagamento: o que as reservas dizem liga ou não a guarda", () => {
  it("vencida de mais de 24 h, com um atendimento pago no local depois: a resposta 'confirmado' sai", async () => {
    const { m, mp } = await mundoLigado();
    const criadaEm = new Date(Date.now() - 20 * 86400_000);
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(1),
      checkout: true,
      criadaEm,
      reservaAte: new Date(criadaEm.getTime() + 15 * 60_000),
    });
    await semearConfirmadoLink(a, m, sp(DIA, "16:00"), fone(1));
    const c = await montarConversa(a, m, [texto("Sim, seu horário está confirmado!")], {
      mp,
      ligar: false,
    });

    await c.enviar("Oi, meu horário está certo?");

    expect(c.modelo.restantes()).toBe(0);
    expect(c.saidas.at(-1)).toBe("Sim, seu horário está confirmado!");
  });

  it("duas reservas, a mais nova paga e a mais antiga aguardando: 'os dois horários estão confirmados' é barrado", async () => {
    const { m, mp } = await mundoLigado();
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(1),
      checkout: true,
      criadaEm: new Date(Date.now() - 60_000),
    });
    const paga = await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(1),
      checkout: true,
    });
    await confirmarComPagamento(a, m, paga);
    const frase = "Os dois pagamentos foram recebidos e os dois horários estão confirmados!";
    const c = await montarConversa(a, m, [texto(frase), texto(frase)], { mp, ligar: false });

    await c.enviar("Já paguei os dois.");

    expect(c.saidas.at(-1)?.startsWith(TEXTO_CONFERINDO_PAGAMENTO)).toBe(true);
  });
});

describe("chamar o dono no turno: o cliente é avisado com a mensagem fixa, não com o texto pronto", () => {
  it("dono chamado e segunda resposta barrada por pagamento: sai a mensagem fixa", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      ferramenta("chamar_dono", {
        motivo: "outro",
        resumo: "Cliente quer falar com o responsável.",
      }),
      texto("Pagamento confirmado!"),
      texto("Pagamento confirmado!"),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Já paguei e quero falar com o dono.");

    expect(c.saidas.at(-1)).toBe(MENSAGEM_FIXA.informal);
    expect(c.modelo.restantes()).toBe(0);
  });
});

describe("pague só por este link: a reserva anterior morta conta mesmo cancelada", () => {
  it("reserva cancelada sem pagamento e nova reserva: o texto diz que vale só este link", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const primeira = roteiroDaReserva(m, DIA, { hora: HORA });
    const segunda = roteiroDaReserva(m, DIA, { hora: "16:00" });
    const c = await montarConversa(a, m, [
      ...primeira.turno1,
      ...primeira.turno2,
      ferramenta("meus_agendamentos"),
      (p) => ferramenta("cancelar", { agendamento_id: idDaPrimeiraReserva(p) }),
      (p) => texto(`Posso cancelar? ${ultimoResultado(p).resumo}`),
      (p) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) }),
      texto("Cancelado."),
      ...segunda.turno1,
      ...segunda.turno2,
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Quero cancelar esse horário.");
    await c.enviar("Sim, pode cancelar.");
    await c.enviar("Quero marcar corte às 16h.");
    await c.enviar("Sim, pode confirmar.");

    expect(c.saidas.at(-1)).toContain("Pague só por este link.");
  });
});

describe("o link que o cliente cola não vai ao histórico do modelo", () => {
  it("o próprio link da reserva, colado pelo cliente: o modelo vê o rótulo, e a transcrição guarda o texto original", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [...turno1, ...turno2, texto("Certo, vou conferir.")]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const link = linkDe(c.saidas.at(-1));
    const r = await c.enviar(`Já paguei pelo ${link}, pode conferir?`);

    const pedido = c.modelo.pedidos.at(-1);
    const doHistorico = JSON.stringify(pedido?.mensagens ?? []);
    expect(doHistorico).not.toContain(link);
    expect(doHistorico).not.toContain("/pagamento/");
    expect(doHistorico).toContain("(link de pagamento)");
    const transcricao = await c.conversas.transcricao(
      m.empresa,
      (r as { conversaId: string }).conversaId,
    );
    expect(transcricao.some((x) => x.texto.includes(link))).toBe(true);
  });
});

describe("sem Mercado Pago ligado, a secretária não lê a proposta aberta", () => {
  it("sem cobrança, uma resposta que cita valor não consulta a proposta aberta", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const s = secretariaDe(a);
    let consultas = 0;
    const agenda: SecretariaAgenda = {
      ...s.agenda,
      propostaAberta: async (ctx) => {
        consultas += 1;
        return s.agenda.propostaAberta(ctx);
      },
    };
    const modelo = criarModeloFalso([texto("Sai por R$ 50,00."), texto("Sai por R$ 50,00.")]);
    const saidas: string[] = [];
    const secretaria = criarSecretaria({
      modelo,
      saida: {
        entregar: async (_c, t) => {
          saidas.push(t);
        },
      },
      config: (await import("../src/config.ts")).lerConfigSecretaria({}),
      conversas: s.conversas,
      agenda,
      configEmpresa: s.config,
      log: logCapturado(),
      situacao: async () => ({ atende: true }),
      relogio: () => Date.now(),
    });
    await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: "Atendemos de segunda a sábado.",
    });

    await secretaria.receber({
      empresaId: m.empresa,
      canal: "whatsapp",
      telefone: telefoneReal(2),
      texto: "Quanto custa?",
    });

    expect(consultas).toBe(0);
    expect(saidas.length).toBeGreaterThan(0);
  });
});

describe("criarSecretaria sem agenda injetada, com cobrança: a agenda da fábrica recebe a cobrança", () => {
  it("reserva de verdade pelo caminho da fábrica: a resposta traz o link e a reserva tem uma cobrança", async () => {
    const anterior = process.env.DATABASE_URL_APP;
    // A fábrica usa o pool padrão (DATABASE_URL_APP): aqui ele aponta para o banco de teste, nunca o real.
    process.env.DATABASE_URL_APP = process.env.DATABASE_URL_APP_TESTE;
    try {
      expect(process.env.DATABASE_URL_APP ?? "").toMatch(/_teste/u);
      const m = await mundoPagamento(a, { conexao: false });
      const mp = mpFalsoDeProducao();
      await ligarComChave(a, mp, m.empresa);
      const s = secretariaDe(a);
      const log = logCapturado();
      const cobranca = pagamentoOnlineDeTeste(
        a,
        mp,
        logCapturado(),
        undefined,
        undefined,
        "producao",
      );
      const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
      const modelo = criarModeloFalso([...turno1, ...turno2]);
      const saidas: string[] = [];
      const secretaria = criarSecretaria({
        modelo,
        saida: {
          entregar: async (_c, t) => {
            saidas.push(t);
          },
        },
        config: (await import("../src/config.ts")).lerConfigSecretaria({}),
        configEmpresa: s.config,
        log,
        situacao: async () => ({ atende: true }),
        relogio: () => Date.now(),
        cobranca: {
          ambiente: "producao",
          abrirPagamento: cobranca.abrirPagamento,
          adiantarConferencia: cobranca.adiantarConferencia,
          enderecoDaPagina: cobranca.enderecoDaPagina,
        },
      });
      await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
        nomeAtendente: "Ana",
        tom: "informal",
        informarPrecos: true,
        informacoesNegocio: "Atendemos de segunda a sábado.",
      });
      const telefone = telefoneReal(1);

      await secretaria.receber({
        empresaId: m.empresa,
        canal: "whatsapp",
        telefone,
        texto: "Quero marcar corte às 15h.",
      });
      await secretaria.receber({
        empresaId: m.empresa,
        canal: "whatsapp",
        telefone,
        texto: "Sim, pode confirmar.",
      });

      expect(saidas.at(-1)).toContain("https://");
      expect((await reservaDoHorario(a, m, DIA, HORA))?.cobrancas).toBe(1);
    } finally {
      if (anterior === undefined) {
        delete process.env.DATABASE_URL_APP;
      } else {
        process.env.DATABASE_URL_APP = anterior;
      }
    }
  });
});

describe("reserva que ficou abrindo: o turno seguinte a abre antes de o modelo ler, e o link sai (achado 4)", () => {
  it("abrindo sem checkout: a conversa abre o pagamento no começo do turno, e a resposta leva o link", async () => {
    const { m, mp } = await mundoLigado();
    await semearReserva(a, m, { inicio: sp(DIA, HORA), telefone: fone(1) });
    const c = await montarConversa(a, m, [texto("Certo, anotado.")], { mp, ligar: false });

    await c.enviar("Oi, tudo bem?");

    expect((await reservaDoHorario(a, m, DIA, HORA))?.estado).toBe("aguardando");
    expect(c.saidas.at(-1)).toContain("https://");
    expect(c.saidas.at(-1)).toContain("Para pagar Corte");
  });
});

describe("preço da reserva que espera pagamento: a guarda deixa o valor passar (achado 7, R5)", () => {
  it("reserva aguardando com preço informado: a resposta que cita o valor dela sai como o modelo escreveu", async () => {
    const { m, mp } = await mundoLigado();
    // A reserva custa R$ 80,00. Depois o serviço muda de preço: R$ 80,00 sai da tabela de preços da empresa,
    // e só a lista de valores que a reserva libera deixa a resposta passar.
    await semearReserva(a, m, { inicio: sp(DIA, HORA), telefone: fone(1), checkout: true });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.servicos SET preco_centavos = 12345 WHERE id = $1", [
          m.servicoPago,
        ]),
      { atorId: a.ator },
    );
    const c = await montarConversa(
      a,
      m,
      [texto("Sai por R$ 80,00, e o link de pagamento está acima.")],
      {
        mp,
        ligar: false,
      },
    );

    await c.enviar("Quanto custa o meu horário?");

    expect(c.saidas.at(-1)).toContain("Sai por R$ 80,00");
  });
});
