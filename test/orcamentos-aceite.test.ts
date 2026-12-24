import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { resultadosDoPedido } from "./ajudantes/laco.ts";
import { ferramenta, ferramentas, texto } from "./ajudantes/modelo-falso.ts";
import {
  apagarPasta,
  aprovarComoDono,
  mensagensDe,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
  semearPedido,
} from "./ajudantes/orcamentos.ts";
import { montarLacoOrc, pedidoDeMechas } from "./ajudantes/orcamentos-cerebro.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * OB-A: o aceite de um orçamento é tão forte quanto a confirmação de um horário (R5, fatia 2.1a, PR B).
 * Vale: a secretária MOSTROU o valor nesta conversa depois do envio, as mensagens tratadas agora são as
 * primeiras do cliente depois dela, são um "sim" claro, e um "sim" aceita um orçamento só.
 */

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(8);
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

const SEM_VALOR = "Antes de fechar, preciso que você veja o valor.";

describe("OB-A1. o valor precisa ter sido mostrado ao cliente", () => {
  it("orçamento enviado mas não entregue (ninguém mostrou o valor) + 'aceito' na primeira mensagem: sem_confirmacao_do_cliente", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto(SEM_VALOR),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    // Aprovado direto no banco, sem a mensagem do valor na conversa.
    await aprovarComoDono(a, w.m.empresa, id, w.conta, { valor: 35_000 });
    await w.enviar("aceito");
    expect(resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo.erro).toBe(
      "sem_confirmacao_do_cliente",
    );
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });

  it("o valor foi entregue pelo painel e o cliente diz 'sim': aceita (caminho feliz)", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto("Aceite registrado! Quer ver os horários?"),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    const aprov = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    expect(aprov.ok).toBe(true);
    const conversa = await w.conversa();
    // A mensagem do valor foi gravada na conversa, com o valor em reais.
    expect((await mensagensDe(a, w.m.empresa, conversa.id)).at(-1)?.texto).toContain("R$ 350,00");
    await w.enviar("sim");
    expect(resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo).toMatchObject({
      ok: true,
      resposta: "aceito",
    });
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("aceito");
  });

  it("o cliente falou outra coisa depois do valor e só então disse 'aceito': não vale (não é a primeira resposta)", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      texto("O orçamento vale pelo prazo que o responsável informou."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto(SEM_VALOR),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    await w.enviar("vale por quanto tempo?");
    await w.enviar("aceito");
    expect(resultadosDoPedido(w.modelo.pedidos[4] as never)[0]?.conteudo.erro).toBe(
      "sem_confirmacao_do_cliente",
    );
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });

  it("o valor só apareceu no texto do link de uma reserva: o 'aceito' não vale", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      texto(
        "Reservei para você até 18:00: Corte, terça 29/12 às 15:00. O horário só fica confirmado depois do pagamento de R$ 350,00: (link)",
      ),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto(SEM_VALOR),
    ]);
    await w.enviar("quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await aprovarComoDono(a, w.m.empresa, id, w.conta, { valor: 35_000 });
    await w.enviar("e o corte?");
    const conversa = await w.conversa();
    expect((await mensagensDe(a, w.m.empresa, conversa.id)).at(-1)?.texto).toContain("R$ 350,00");
    await w.enviar("aceito");
    expect(resultadosDoPedido(w.modelo.pedidos[4] as never)[0]?.conteudo.erro).toBe(
      "sem_confirmacao_do_cliente",
    );
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });
});

describe("OB-A2. um 'sim' aceita no máximo um orçamento por turno", () => {
  it("dois orçamentos enviados e um só 'aceito': um aceito, o outro continua enviado", async () => {
    let ids: string[] = [];
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei as mechas!"),
      ferramenta("pedir_orcamento", {
        servico_id: m.progressiva,
        descricao: "Quero progressiva",
        respostas: ["Longo"],
      }),
      texto("Anotei a progressiva!"),
      async () =>
        ferramentas(
          ids.map((id) => ({
            nome: "responder_orcamento",
            entrada: { orcamento_id: id, resposta: "aceito" },
          })),
        ),
      texto("Registrei um aceite. Qual dos dois você quer fechar primeiro?"),
    ]);
    await w.enviar("quero mechas");
    await w.enviar("e uma progressiva");
    ids = (await orcamentosDoBanco(a, w.m.empresa)).map((x) => x.id);
    expect(ids).toHaveLength(2);
    const valores = [35_000, 25_000];
    for (const [i, id] of ids.entries()) {
      const r = await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
        valorCentavos: valores[i] ?? 0,
        validadeDias: 7,
      });
      expect(r.ok).toBe(true);
    }
    await w.enviar("aceito");
    const resultados = resultadosDoPedido(w.modelo.pedidos[5] as never);
    expect(resultados).toHaveLength(2);
    expect(resultados.filter((r) => r.conteudo.ok === true)).toHaveLength(1);
    expect(resultados.filter((r) => r.conteudo.erro === "sem_confirmacao_do_cliente")).toHaveLength(
      1,
    );
    const noBanco = await orcamentosDoBanco(a, w.m.empresa);
    expect(noBanco.filter((x) => x.estado === "aceito")).toHaveLength(1);
    expect(noBanco.filter((x) => x.estado === "enviado")).toHaveLength(1);
  });
});

describe("OB-A3. o 'sim' a uma proposta de horário não aceita orçamento", () => {
  it.each([
    ["o valor do orçamento não aparece em mensagem nenhuma", 35_000],
    ["o valor do orçamento é o mesmo do resumo da proposta (R$ 50,00)", 5000],
  ])("%s", async (_nome, valor) => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("propor_agendamento", {
        servico_id: m.corte,
        profissional_id: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00").toISOString(),
        nome_cliente: "Maria da Silva",
      }),
      texto("Posso confirmar?"),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      texto(SEM_VALOR),
    ]);
    await w.enviar("quero marcar um corte");
    const conversa = await w.conversa();
    const proposta = (await mensagensDe(a, w.m.empresa, conversa.id)).at(-1);
    expect(proposta?.texto).toContain("R$ 50,00");
    // Um orçamento de Mechas enviado depois (sem entrega) e o "sim" que era da proposta.
    id = await semearPedido(a, w.m.empresa, conversa, { servicoId: w.mundo.mechas });
    await aprovarComoDono(a, w.m.empresa, id, w.conta, { valor });
    await w.enviar("sim");
    expect(resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo.erro).toBe(
      "sem_confirmacao_do_cliente",
    );
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
  });
});
