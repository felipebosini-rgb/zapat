import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import {
  montarConversa,
  propostaDoPedido,
  reservaDoHorario,
  roteiroDaReserva,
} from "./ajudantes/cobranca-conversa.ts";
import { ferramenta, ferramentas, texto, ultimoResultado } from "./ajudantes/modelo-falso.ts";
import { type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";

/**
 * A conversa com serviço pago depois da correção 2 da C2 (B1, PR C2): a entrega relê as reservas que
 * esperam pagamento, então a reserva cancelada ou paga no próprio turno não leva link; e a linha de
 * uma reserva antiga sai uma vez por turno, mesmo com duas saídas. Banco de verdade.
 */

let a: Ambiente;
const DIA = diaDeHoje(5);

beforeAll(async () => {
  a = await abrirAmbiente(12);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** O endereço da página que a saída traz (o primeiro "https://"), ou "". */
function linkDe(saida: string | undefined): string {
  return /https:\/\/\S+/u.exec(saida ?? "")?.[0] ?? "";
}

/** O status da reserva no banco como a agenda o grava (`cancelado` depois de cancelar). */
async function statusDe(m: Mundo, hora: string): Promise<string> {
  return (await reservaDoHorario(a, m, DIA, hora))?.status ?? "";
}

describe("correção 2, achado 1: a entrega relê as reservas e só o que segue aguardando sai", () => {
  it("reserva cujo link nunca saiu, 'desisti' sem leitura e depois 'sim': o turno do cancelamento não leva o link dela", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: "15:00" });
    let gravacoes = 0;
    let semLeitura = false;
    let idDaReserva = "";
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        ...turno2,
        () => ferramenta("cancelar", { agendamento_id: idDaReserva }),
        (p) => texto(`Posso cancelar? ${ultimoResultado(p).resumo}`),
        (p) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(p) }),
        texto("Pronto, a reserva foi cancelada."),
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
          // Sem a leitura das reservas no começo do turno, a pendência não entra: a resposta sai sem link.
          cobranca: (b) => ({
            ...b,
            enderecoDaPagina: (referencia) => {
              // A rotulagem do link colado ("") fica fora da leitura: só a referência da reserva falha.
              if (semLeitura && referencia !== "") {
                throw new Error("leitura");
              }
              return b.enderecoDaPagina(referencia);
            },
          }),
        },
      },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.").catch(() => undefined);
    idDaReserva = (await reservaDoHorario(a, m, DIA, "15:00"))?.agendamentoId ?? "";
    expect(idDaReserva).not.toBe("");

    semLeitura = true;
    await c.enviar("Desisti da reserva.");
    semLeitura = false;
    expect(c.saidas.at(-1)).toContain("Posso cancelar?");

    await c.enviar("Sim, pode cancelar.");

    expect(c.saidas.at(-1)).toBe("Pronto, a reserva foi cancelada.");
    expect(linkDe(c.saidas.at(-1))).toBe("");
    expect(await statusDe(m, "15:00")).toBe("cancelado");
  });
});

describe("correção 2, achado 2: a linha de uma reserva antiga sai uma vez por turno", () => {
  it("reserva antiga pendente de link e, no mesmo turno, nova reserva com o dono chamado: a linha da antiga sai uma vez só", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const primeira = roteiroDaReserva(m, DIA, { hora: "15:00" });
    const segunda = roteiroDaReserva(m, DIA, { hora: "16:00" });
    let gravacoes = 0;
    let semLeitura = false;
    const gravados: string[] = [];
    const c = await montarConversa(
      a,
      m,
      [
        ...primeira.turno1,
        ...primeira.turno2,
        ...segunda.turno1,
        // Uma resposta só: confirma a nova reserva e chama o dono. Duas saídas: o texto pronto da reserva e a fixa.
        (p) =>
          ferramentas([
            { nome: "confirmar_agendamento", entrada: { proposta_id: propostaDoPedido(p) } },
            {
              nome: "chamar_dono",
              entrada: { motivo: "outro", resumo: "Cliente quer as duas reservas." },
            },
          ]),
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
              gravados.push(t);
              return b.gravarMensagemSecretaria(v, t);
            },
          }),
          cobranca: (b) => ({
            ...b,
            enderecoDaPagina: (referencia) => {
              // A rotulagem do link colado ("") fica fora da leitura: só a referência da reserva falha.
              if (semLeitura && referencia !== "") {
                throw new Error("leitura");
              }
              return b.enderecoDaPagina(referencia);
            },
          }),
        },
      },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.").catch(() => undefined);
    const referencia = (await reservaDoHorario(a, m, DIA, "15:00"))?.referencia ?? "";
    const enderecoDaAntiga = c.cobranca?.enderecoDaPagina(referencia) ?? "";
    expect(enderecoDaAntiga).not.toBe("");

    // Turno da nova proposta: a leitura falha, então a antiga ainda não tem a linha gravada.
    semLeitura = true;
    await c.enviar("Quero marcar corte às 16h.");
    semLeitura = false;

    // Neste turno a nova reserva é criada e o dono é chamado: duas saídas, e a linha da antiga é uma só.
    const antes = gravados.length;
    await c.enviar("Sim, pode confirmar.");
    const saidasDoTurno = gravados.slice(antes);

    expect(saidasDoTurno.length).toBeGreaterThanOrEqual(2);
    expect(saidasDoTurno.filter((t) => t.includes(enderecoDaAntiga))).toHaveLength(1);
  });
});
