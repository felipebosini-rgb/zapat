import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { postarLogado } from "./ajudantes/acesso.ts";
import { textoVisivel } from "./ajudantes/financeiro-web.ts";
import { mensagensDe, orcamentoDoBanco } from "./ajudantes/orcamentos.ts";
import {
  type AmbienteOrcWeb,
  abrirAmbienteOrcWeb,
  type CenaOrcWeb,
  comoDonoDaA,
  fecharAmbienteOrcWeb,
  pedidoDeMechas,
  recomecarOrcWeb,
} from "./ajudantes/orcamentos-web.ts";

/**
 * DA23. Aprovar um orçamento com R$ 0 deixa de existir (decisão D7 do Felipe, 21/12): o módulo do
 * painel recusa antes da transação, a rota responde 400 com a mensagem e o banco tem a segunda trava
 * (CHECK `orcamentos_valor_valido_aprovado_positivo`, provado em `modo-dono-banco.test.ts`, DA9).
 */

let a: AmbienteOrcWeb;
let c: CenaOrcWeb;

beforeAll(async () => {
  a = await abrirAmbienteOrcWeb();
});
afterAll(async () => {
  await fecharAmbienteOrcWeb(a);
});
beforeEach(async () => {
  c = await recomecarOrcWeb(a);
});

const BASE = "/painel/orcamentos";
const MENSAGEM =
  "O valor precisa ser maior que zero. Se for de graça, combine com o cliente sem aprovar um valor.";

describe("DA23. orçamento de R$ 0", () => {
  it("o módulo do painel recusa 0, negativo e fração com dado_invalido, sem gravar nem avisar o cliente", async () => {
    const id = await pedidoDeMechas(a, c);
    const painel = a.orc.painel;
    for (const valorCentavos of [0, -1, 0.5, Number.NaN]) {
      expect(
        await painel.aprovarOrcamento(c.emp, id, c.contaDono, { valorCentavos, validadeDias: 7 }),
        String(valorCentavos),
      ).toEqual({ ok: false, motivo: "dado_invalido" });
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
    expect(
      await painel.aprovarOrcamento(c.emp, id, c.contaDono, { valorCentavos: 1, validadeDias: 7 }),
    ).toMatchObject({ ok: true });
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).valor_centavos).toBe(1);
  });

  it("a rota responde 400 com a mensagem para '0', '0,00' e 'R$ 0', e o orçamento continua esperando", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    for (const valor of ["0", "0,00", "0,0", "R$ 0", "R$ 0,00"]) {
      const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, { valor, validade: "7" });
      expect(r.statusCode, valor).toBe(400);
      expect(textoVisivel(r.body), valor).toContain(MENSAGEM);
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("R$ 0,01 passa: 303 e o valor de 1 centavo fica gravado", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, { valor: "0,01", validade: "1" });
    expect(r.statusCode).toBe(303);
    expect(await orcamentoDoBanco(a.w.db, c.emp, id)).toMatchObject({
      estado: "enviado",
      valor_centavos: 1,
    });
  });

  it("valor que não é número continua com a mensagem antiga, não com a do zero", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, { valor: "abc", validade: "7" });
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).not.toContain(MENSAGEM);
  });
});
