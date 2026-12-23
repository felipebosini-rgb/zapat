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
import { fone } from "./ajudantes/link-marcacao.ts";
import {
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
