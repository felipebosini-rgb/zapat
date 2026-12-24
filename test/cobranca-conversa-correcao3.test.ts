import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { montarConversa, roteiroDaReserva } from "./ajudantes/cobranca-conversa.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { ferramenta, texto } from "./ajudantes/modelo-falso.ts";
import {
  expirarPeloPagamento,
  type Mundo,
  mundoPagamento,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import { ligarComChave, mpFalsoDeProducao } from "./ajudantes/pagamento-online.ts";

/**
 * A conversa com serviço pago depois da correção 3 da C2 (B1, PR C2): a linha "Para pagar" só sai para
 * reserva que espera pagamento (achado C, com a reserva vencida e com a releitura que falha), e "Pague só
 * por este link." só sai quando nenhuma outra reserva do cliente espera pagamento (sugestão 2). Banco de
 * verdade, modelo falso e Mercado Pago falso.
 */

let a: Ambiente;
const DIA = diaDeHoje(5);
const HORA = "15:00";

beforeAll(async () => {
  a = await abrirAmbiente(4);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

async function mundoLigado(): Promise<{
  m: Mundo;
  mp: ReturnType<typeof mpFalsoDeProducao>;
}> {
  const base = await mundoPagamento(a, { conexao: false });
  const mp = mpFalsoDeProducao();
  const conexaoId = (await ligarComChave(a, mp, base.empresa)).conexaoId;
  return { m: { ...base, conexao: conexaoId }, mp };
}

describe("correção 3 da C2, achado C: a linha do link só sai para reserva que espera pagamento", () => {
  it("reserva vencida, 'Me manda o link?' com meus_agendamentos no turno: a vencida não leva a linha 'Para pagar'", async () => {
    const { m, mp } = await mundoLigado();
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    const c = await montarConversa(
      a,
      m,
      [ferramenta("meus_agendamentos"), texto("Aqui estão os seus dados.")],
      { mp, ligar: false },
    );

    await c.enviar("Me manda o link?");

    expect(c.saidas.at(-1)).toBe("Aqui estão os seus dados.");
    expect(c.saidas.at(-1)).not.toContain("Para pagar");
  });

  it("a releitura das reservas que falha: a resposta sai sem a linha e o erro vai ao log", async () => {
    const { m, mp } = await mundoLigado();
    await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(1), checkout: true });
    const c = await montarConversa(a, m, [texto("Aqui está o seu horário.")], { mp, ligar: false });
    // Leituras de `reservasDoCliente` neste turno: 1 o começo (pendentes), 2 as guardas (preço), 3 a
    // entrega (a linha do link). Só a 3ª falha.
    const lida = c.agenda.reservasDoCliente.bind(c.agenda);
    let leituras = 0;
    c.agenda.reservasDoCliente = async (ctx) => {
      leituras += 1;
      if (leituras === 3) {
        throw new Error("falha simulada na releitura");
      }
      return lida(ctx);
    };

    await c.enviar("Oi, tudo bem?");

    expect(leituras).toBeGreaterThanOrEqual(3);
    expect(c.saidas.at(-1)).toBe("Aqui está o seu horário.");
    expect(
      c.log.linhas.some(
        (l) =>
          l.campos.codigo === "reservas_falhou" &&
          l.msg === "leitura das reservas para o link falhou",
      ),
    ).toBe(true);
  });
});

describe("correção 3 da C2, sugestão 2: 'Pague só por este link.' só sai sem outra reserva aguardando", () => {
  it("reserva nova com uma vencida e outra aguardando: o texto da reserva não leva 'Pague só por este link.'", async () => {
    const { m, mp } = await mundoLigado();
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const morta = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(1),
      checkout: true,
      ...vencida(),
    });
    // Expirada pelo pagamento: sai da conta das que esperam (o limite de duas), e segue morta (vencida).
    await expirarPeloPagamento(a, m, morta.agendamentoId);
    await semearReserva(a, m, { inicio: sp(DIA, "17:00"), telefone: fone(1), checkout: true });
    const c = await montarConversa(a, m, [...turno1, ...turno2], { mp, ligar: false });

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");

    expect(c.saidas.at(-1)).toContain("Reservei para você até");
    expect(c.saidas.at(-1)).not.toContain("Pague só por este link.");
  });
});
