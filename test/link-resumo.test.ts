import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar } from "../src/db/agenda.ts";
import { contarMarcacoesDoLinkHoje } from "../src/db/link-resumo.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, linkDe } from "./ajudantes/link-marcacao.ts";
import {
  aprovado,
  confirmarComPagamento,
  mundoPagamento,
  semearConfirmadoLink,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Contagem "marcações pelo link hoje" (fatia B1, PR A, correção 1, D4): uma reserva que ainda não
 * foi paga (proposto) ou que expirou sem pagamento (expirado) não é marcação feita; a confirmada
 * conta, e continua contando se for cancelada depois.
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

const DIA = diaDeHoje(5);

describe("D4. contagem do link hoje com reservas que não viraram marcação", () => {
  it("proposto e expirado não contam; confirmado conta, e cancelado depois continua contando", async () => {
    const m = await mundoPagamento(a);
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);

    // Aguardando pagamento: ainda não é marcação.
    await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1), checkout: true });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);

    // Reserva vencida e liberada sem pagamento: expirado, não conta.
    const vencid = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      checkout: true,
      ...vencida(),
    });
    expect(
      await criarPagamentos({ comEmpresa: a.comEmpresa }).liberar(m.empresa, vencid.agendamentoId),
    ).toBe("liberado");
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);

    // Confirmada pelo link: conta. Cancelada depois: continua contando (a marcação aconteceu).
    const confirmado = await semearConfirmadoLink(a, m, sp(DIA, "14:00"), fone(3));
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(1);
    expect(await cancelar(m.empresa, a.ator, confirmado.agendamentoId, null)).toBe("ok");
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(1);
  });
});

describe("B1 (PR F). o cancelado com cobrança e sem pagamento confirmou não conta como marcação", () => {
  it("desistência (com ou sem devolução depois) não conta; pago e cancelado pelo dono conta; cancelado sem cobrança conta", async () => {
    const m = await mundoPagamento(a);
    const link = linkDe(a, undefined, true);

    // Desistência: a reserva ainda não paga é cancelada pelo cliente, pelo link.
    const desiste = await semearReserva(a, m, {
      inicio: sp(DIA, "09:00"),
      telefone: fone(1),
      checkout: true,
    });
    expect(await link.cancelarPeloLink(m.empresa, desiste.token)).toBe("ok");
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);

    // Desistência, e o dinheiro chega depois: vira devolução, e continua não contando.
    const chegou = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(2),
      checkout: true,
    });
    expect(await link.cancelarPeloLink(m.empresa, chegou.token)).toBe("ok");
    expect(
      await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
        m.empresa,
        chegou.cobrancaId,
        aprovado(chegou.referencia, "3001"),
      ),
    ).toEqual({ efeito: "devolver", motivo: "reserva_cancelada" });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);

    // Pago e cancelado pelo dono: a marcação aconteceu, continua contando.
    const pago = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(3),
      checkout: true,
    });
    await confirmarComPagamento(a, m, pago);
    // O dono cancela um atendimento pago com um UPDATE do status (a função de cancelar recusa pago).
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
          pago.agendamentoId,
        ]),
      { atorId: a.ator },
    );
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(1);

    // Cancelado sem cobrança, depois de confirmado: conta.
    const semCobranca = await semearConfirmadoLink(a, m, sp(DIA, "14:00"), fone(4));
    expect(await cancelar(m.empresa, a.ator, semCobranca.agendamentoId, null)).toBe("ok");
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(2);
  });
});
