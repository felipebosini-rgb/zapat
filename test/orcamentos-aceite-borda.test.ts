import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { resultadosDoPedido } from "./ajudantes/laco.ts";
import { ferramenta, texto } from "./ajudantes/modelo-falso.ts";
import {
  apagarPasta,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
} from "./ajudantes/orcamentos.ts";
import { montarLacoOrc, pedidoDeMechas } from "./ajudantes/orcamentos-cerebro.ts";
import { lerComoDono, type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * Borda da tolerância de 30 s (fatia 2.1a, PR B, 2ª revisão): a mensagem da secretária com o valor só
 * vale como "valor mostrado" se foi gravada no máximo 30 s antes de `enviado_em`.
 */

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(4);
  s = secretariaDe(a);
  o = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(o);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

describe("OB-A4. a mensagem do valor e o envio: tolerância de 30 s", () => {
  it.each([
    ["20 s antes do envio (dentro da tolerância)", 20, "aceito"],
    ["31 s antes do envio (fora da tolerância)", 31, "sem_confirmacao_do_cliente"],
  ])("mensagem com o valor %s", async (_nome, segundos, esperado) => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto("Certo."),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    const aprov = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    expect(aprov.ok).toBe(true);
    const conversa = await w.conversa();
    // Recua a hora da mensagem do valor: ela passa a ter sido gravada `segundos` antes do envio.
    await lerComoDono(
      a,
      w.m.empresa,
      `UPDATE public.mensagens m
          SET criado_em = o.enviado_em - make_interval(secs => $3::int)
         FROM public.orcamentos o
        WHERE o.id = $1 AND m.conversa_id = $2 AND m.autor = 'secretaria'
          AND m.seq = (SELECT max(seq) FROM public.mensagens WHERE conversa_id = $2)`,
      [id, conversa.id, segundos],
    );
    await w.enviar("sim");
    const resultado = resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo;
    if (esperado === "aceito") {
      expect(resultado).toMatchObject({ ok: true, resposta: "aceito" });
      expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("aceito");
    } else {
      expect(resultado?.erro).toBe(esperado);
      expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
    }
  });
});
