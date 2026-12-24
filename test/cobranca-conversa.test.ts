import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarSecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { criarSecretariaOrcamentos } from "../src/db/secretaria-orcamentos.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import { formatarReais } from "../src/dominio/dinheiro.ts";
import {
  diaPorExtenso,
  MARCA_DO_LINK,
  TEXTO_CONFERINDO_PAGAMENTO,
} from "../src/secretaria/cobranca.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import { MENSAGEM_FIXA } from "../src/secretaria/prompt.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";
import {
  montarConversa,
  propostaDoPedido,
  reservaDoHorario,
  roteiroDaReserva,
} from "./ajudantes/cobranca-conversa.ts";
import { fone } from "./ajudantes/link-marcacao.ts";
import { ferramenta, type Passo, texto, ultimoResultado } from "./ajudantes/modelo-falso.ts";
import { semearServicoOrc } from "./ajudantes/orcamentos.ts";
import {
  cobrarOnline,
  expirarPeloPagamento,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  semearConfirmadoLink,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import { ligarComChave, mpFalsoDeProducao } from "./ajudantes/pagamento-online.ts";
import {
  abrirConversa,
  ctxDe,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";

/**
 * A conversa com serviço pago (B1, PR C2, etapas 2 e 2b): o "sim" reserva e entrega o link sem uma
 * chamada a mais ao modelo; o link é sempre o da página da reserva no banco; sem cobrança o serviço
 * pago segue recusado; a segunda afirmação de pagamento sem pagamento recebido sai com o texto
 * pronto. Modelo falso, banco de verdade e Mercado Pago falso.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const DIA = diaDeHoje(5);
const HORA = "15:00";
const NOME = "Maria da Silva";

/** O id do agendamento que a resposta de `meus_agendamentos` (no pedido) traz primeiro. */
function idDaPrimeiraReserva(pedido: PedidoModelo): string {
  const lido = ultimoResultado(pedido) as { reservas?: { id: string }[] };
  return lido.reservas?.[0]?.id ?? "";
}

/** O endereço que a saída traz (o primeiro "https://" do texto), ou "" se não há. */
function linkDe(saida: string): string {
  return /https:\/\/\S+/u.exec(saida)?.[0] ?? "";
}

describe("serviço pago na conversa com cobrança", () => {
  it("o sim reserva, entrega o texto com o link sem chamar o modelo de novo, e o link é o da página da reserva", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [...turno1, ...turno2]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");

    // Turno 1: a proposta e o texto (2 chamadas). Turno 2: só a confirmação (1 chamada); depois, nada.
    expect(c.modelo.pedidos.length).toBe(3);
    expect(c.modelo.restantes()).toBe(0);
    const ultimo = c.saidas.at(-1) ?? "";
    expect(ultimo).toMatch(
      /^Reservei para você até \d{2}:\d{2}: Corte, .+ às 15:00\. O horário só fica confirmado depois do pagamento de R\$ 80,00: https:\/\/painel\.teste\.exemplo\/pagamento\/[A-Za-z0-9_-]{22}$/u,
    );
    expect(ultimo.split("https://").length - 1).toBe(1);
  });

  it("sem cobrança na conversa, o serviço pago segue recusado (exige_pagamento) e nenhum link é mandado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(
      a,
      m,
      [turno1[0] as Passo, texto("Não consigo marcar esse serviço por aqui.")],
      { comCobranca: false },
    );

    await c.enviar("Quero marcar corte às 15h.");

    expect(c.modelo.restantes()).toBe(0);
    const resultado = ultimoResultado(c.modelo.pedidos[1] as PedidoModelo);
    expect(resultado).toMatchObject({ erro: "exige_pagamento" });
    expect(c.saidas.join("\n")).not.toContain("https://");
  });

  it("segunda afirmação de pagamento com a reserva ainda sem pagamento: o texto pronto sai, a conversa segue ativa e o dono não é chamado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      texto("Seu pagamento foi confirmado!"),
      texto("Pix recebido, obrigada!"),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Já paguei.");

    expect(c.modelo.restantes()).toBe(0);
    // O texto pronto e, como a reserva ainda espera pagamento, a linha com o link (decisão A.2).
    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(c.saidas.at(-1)).toBe(
      `${TEXTO_CONFERINDO_PAGAMENTO}\n\nPara pagar Corte, ${diaPorExtenso(DIA)} às ${HORA}, até ${r?.rotulo}: https://painel.teste.exemplo/pagamento/${r?.referencia}`,
    );
    expect(c.saidas.join("\n")).not.toContain("Seu pagamento foi confirmado!");
    // O histórico do modelo, no turno seguinte ao link, tem a marca e nunca o endereço.
    const historico = JSON.stringify(c.modelo.pedidos[3]?.mensagens ?? []);
    expect(historico).toContain("(link enviado pelo sistema)");
    expect(historico).not.toContain("https://");
  });

  it("a 1ª barrada por pagamento e a 2ª por valor: a 2ª decide, e o dono é chamado (a mensagem fixa sai)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      texto("Seu pagamento foi confirmado!"),
      texto("Fica R$ 999,00 pelo serviço."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Já paguei.");

    expect(c.modelo.restantes()).toBe(0);
    expect(c.saidas.at(-1)).toBe(MENSAGEM_FIXA.informal);
  });
});

describe("C2 na conversa completa (PG60b, PG64b, C2-1, C2-5, C2-7, C2-8, C2-10, C2-11, C2-13)", () => {
  it("PG60b: o texto entregue é igual ao montado à mão, com a referência do banco; 3 chamadas ao modelo, agendamento proposto e exatamente 1 cobrança aguardando de 8000", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [...turno1, ...turno2]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");

    expect(c.modelo.pedidos.length).toBe(3);
    expect(c.modelo.restantes()).toBe(0);
    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(r).toMatchObject({
      status: "proposto",
      cobrancas: 1,
      estado: "aguardando",
      valorCentavos: 8000,
    });
    // À mão: o texto de `textoDaReserva`, com o rótulo e a referência lidos do banco.
    const aMao = `Reservei para você até ${r?.rotulo}: Corte, ${diaPorExtenso(DIA)} às ${HORA}. O horário só fica confirmado depois do pagamento de R$ 80,00: https://painel.teste.exemplo/pagamento/${r?.referencia}`;
    expect(c.saidas.at(-1)).toBe(aMao);
    // Nenhum "confirmado" fora do texto da reserva: o turno 1 é só a proposta.
    expect(c.saidas.slice(0, -1).join("\n")).not.toMatch(/confirmad/u);
    expect(c.saidas.at(-1)?.match(/confirmad/gu)?.length).toBe(1);
    expect(c.saidas.length).toBe(2);
  });

  it("PG64b: 'Já paguei' sem pagar: segue proposto, a conferência é adiantada 1 vez, e o link vem no fim da resposta", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const adiantados: string[] = [];
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        ...turno2,
        ferramenta("meus_agendamentos"),
        texto("Estou conferindo o pagamento. A página do link mostra a situação."),
      ],
      {
        envolver: {
          cobranca: (base) => ({
            ...base,
            adiantarConferencia: async (empresa, cobrancaId) => {
              adiantados.push(cobrancaId);
              return base.adiantarConferencia(empresa, cobrancaId);
            },
          }),
        },
      },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Já paguei.");

    expect(c.modelo.restantes()).toBe(0);
    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(r?.status).toBe("proposto");
    expect(adiantados).toEqual([r?.cobrancaId]);
    expect(c.saidas.at(-1)).toBe(
      `Estou conferindo o pagamento. A página do link mostra a situação.\n\nPara pagar Corte, ${diaPorExtenso(DIA)} às ${HORA}, até ${r?.rotulo}: https://painel.teste.exemplo/pagamento/${r?.referencia}`,
    );
  });

  it("C2-1: o link do 'sim', do 'sim' repetido e do 'mande de novo' é, byte a byte, o da referência gravada no banco", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      // "Sim" de novo, com a proposta já executada: a confirmação repetida devolve a mesma reserva.
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(pedido) }),
      ferramenta("meus_agendamentos"),
      texto("Aqui está o link."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const doSim = c.saidas.at(-1) ?? "";
    await c.enviar("Sim.");
    const doSimDeNovo = c.saidas.at(-1) ?? "";
    await c.enviar("Me manda o link de novo.");
    const doMandeDeNovo = c.saidas.at(-1) ?? "";

    const r = await reservaDoHorario(a, m, DIA, HORA);
    const esperado = `https://painel.teste.exemplo/pagamento/${r?.referencia}`;
    expect(r?.cobrancas).toBe(1);
    expect(linkDe(doSim)).toBe(esperado);
    expect(linkDe(doSimDeNovo)).toBe(esperado);
    expect(linkDe(doMandeDeNovo)).toBe(esperado);
    expect(doMandeDeNovo.endsWith(esperado)).toBe(true);
  });

  it("C2-5: canal simulador com conta de produção: texto de teste, nenhum checkout e nenhuma chamada ao provedor; no turno seguinte a marca do histórico está lá", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [...turno1, ...turno2, texto("Certo, anotado.")], {
      canal: "simulador",
    });

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Obrigada.");

    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(r).toMatchObject({ status: "proposto", estado: "criando", cobrancas: 1 });
    expect(c.saidas.at(-2)).toBe(
      `Reservei para você até ${r?.rotulo}: Corte, ${diaPorExtenso(DIA)} às ${HORA}. O horário só fica confirmado depois do pagamento de R$ 80,00. Este é um teste: nenhuma cobrança foi aberta.`,
    );
    expect(c.saidas.join("\n")).not.toContain("https://");
    expect(c.mp.controle.checkouts.length).toBe(0);
    expect(c.mp.controle.chamadas.criarCheckout).toBe(0);
    // O turno seguinte recebe o histórico com a marca no lugar do link (a conversa de teste não tem endereço).
    const marcas = c.modelo.pedidos[3]?.mensagens
      .filter((msg) => msg.papel === "assistant")
      .flatMap((msg) => msg.blocos.map((b) => String(b.text ?? "")));
    expect(
      marcas?.some((t) =>
        t.endsWith(`Este é um teste: nenhuma cobrança foi aberta. ${MARCA_DO_LINK}`),
      ),
    ).toBe(true);
    expect(c.modelo.restantes()).toBe(0);
  });

  it("C2-7: duas reservas aguardando: cada linha leva o serviço, o dia, a hora e o link certos; a segunda reserva não leva 'Pague só'", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await cobrarOnline(a, m.empresa, m.servicoLivre);
    const primeira = roteiroDaReserva(m, DIA, { hora: "15:00" });
    const segunda = roteiroDaReserva(m, DIA, {
      hora: "17:00",
      servico: m.servicoLivre,
      nome: NOME,
    });
    const c = await montarConversa(a, m, [
      ...primeira.turno1,
      ...primeira.turno2,
      ...segunda.turno1,
      ...segunda.turno2,
      ferramenta("meus_agendamentos"),
      texto("Aqui estão os links."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const textoDaPrimeira = c.saidas.at(-1) ?? "";
    await c.enviar("Quero marcar barba às 17h.");
    await c.enviar("Sim, pode confirmar.");
    const textoDaSegunda = c.saidas.at(-1) ?? "";
    await c.enviar("Quais são os links?");

    const corte = await reservaDoHorario(a, m, DIA, "15:00");
    const barba = await reservaDoHorario(a, m, DIA, "17:00");
    expect(textoDaSegunda).not.toContain("Pague só por este link.");
    expect(textoDaPrimeira).not.toContain("Pague só por este link.");
    expect(textoDaSegunda).toContain(
      `Reservei para você até ${barba?.rotulo}: Barba, ${diaPorExtenso(DIA)} às 17:00.`,
    );
    const ultima = c.saidas.at(-1) ?? "";
    expect(ultima).toContain(
      `Para pagar Corte, ${diaPorExtenso(DIA)} às 15:00, até ${corte?.rotulo}: https://painel.teste.exemplo/pagamento/${corte?.referencia}`,
    );
    expect(ultima).toContain(
      `Para pagar Barba, ${diaPorExtenso(DIA)} às 17:00, até ${barba?.rotulo}: https://painel.teste.exemplo/pagamento/${barba?.referencia}`,
    );
    expect(ultima.split("\n").filter((l) => l.startsWith("Para pagar")).length).toBe(2);
    expect(c.modelo.restantes()).toBe(0);
  });

  it("C2-7 (com uma vencida): a reserva nova leva 'Pague só por este link.' quando outra reserva do cliente venceu sem pagamento", async () => {
    const base = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    const m: Mundo = { ...base, conexao: conexaoId };
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(1),
      checkout: true,
      criadaEm: new Date(Date.now() - 60 * 60_000),
      reservaAte: new Date(Date.now() - 45 * 60_000),
    });
    const c = await montarConversa(a, m, [...turno1, ...turno2], { mp, ligar: false });

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");

    expect(c.saidas.at(-1)).toMatch(/\nPague só por este link\.$/u);
    expect(c.saidas.at(-1)).toMatch(
      /^Reservei para você até .*: https:\/\/painel\.teste\.exemplo\/pagamento\/[A-Za-z0-9_-]{22}\nPague só por este link\.$/u,
    );
  });

  it("C2-8: preços desligados: o resumo não tem valor, o texto da reserva tem, e a frase do modelo com o valor é barrada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    let resumo = "";
    const c = await montarConversa(
      a,
      m,
      [
        ferramenta("propor_agendamento", {
          servico_id: m.servicoPago,
          profissional_id: m.profissional,
          inicio: sp(DIA, HORA).toISOString(),
          nome_cliente: NOME,
        }),
        // Tenta citar o valor de um serviço que não mostra preço: a guarda barra.
        (pedido) => {
          resumo = String(ultimoResultado(pedido).resumo);
          return texto(`Fica R$ 80,00. Posso confirmar? ${resumo}`);
        },
        // Segunda tentativa, sem valor: passa.
        texto(`Posso confirmar? ${resumo}`),
        (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(pedido) }),
      ],
      { informarPrecos: false },
    );

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");

    expect(resumo).not.toContain("R$");
    expect(resumo).toContain("pago ao reservar");
    expect(c.saidas.join("\n")).not.toContain("Fica R$ 80,00.");
    expect(c.saidas[0]).not.toContain("R$");
    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(c.saidas.at(-1)).toBe(
      `Reservei para você até ${r?.rotulo}: Corte, ${diaPorExtenso(DIA)} às ${HORA}. O horário só fica confirmado depois do pagamento de R$ 80,00: https://painel.teste.exemplo/pagamento/${r?.referencia}`,
    );
    expect(c.modelo.restantes()).toBe(0);
  });

  it("C2-10: 'desisti': meus_agendamentos, cancelar, e o 'sim' ao cancelamento deixa a reserva cancelada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    let resumoDoCancelamento = "";
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      ferramenta("meus_agendamentos"),
      (pedido) => ferramenta("cancelar", { agendamento_id: idDaPrimeiraReserva(pedido) }),
      (pedido) => {
        resumoDoCancelamento = String(ultimoResultado(pedido).resumo);
        return texto(`Posso cancelar? ${resumoDoCancelamento}`);
      },
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoPedido(pedido) }),
      texto("Pronto, a reserva foi cancelada."),
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    await c.enviar("Desisti, não vou mais.");
    await c.enviar("Sim, pode cancelar.");

    expect(c.modelo.restantes()).toBe(0);
    expect(resumoDoCancelamento).toContain("Cancelar Corte");
    const confirmou = ultimoResultado(c.modelo.pedidos[7] as PedidoModelo);
    expect(confirmou).toMatchObject({ ok: true, tipo: "cancelar" });
    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(r?.status).toBe("cancelado");
    expect(c.saidas.at(-1)).toBe("Pronto, a reserva foi cancelada.");
  });

  it("C2-11: sem cobrança, o serviço pago segue recusado e meus_agendamentos é o de hoje: só 'agendamentos', sem reservas nem orientação", async () => {
    const base = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    const { conexaoId } = await ligarComChave(a, mp, base.empresa);
    const m: Mundo = { ...base, conexao: conexaoId };
    const { turno1 } = roteiroDaReserva(m, DIA, { hora: HORA });
    await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(1), checkout: true });
    await semearConfirmadoLink(a, m, sp(DIA, "17:00"), fone(1));
    const c = await montarConversa(
      a,
      m,
      [
        turno1[0] as Passo,
        texto("Não consigo marcar esse serviço por aqui."),
        ferramenta("meus_agendamentos"),
        texto("Esses são seus agendamentos."),
      ],
      { comCobranca: false, mp, ligar: false },
    );

    await c.enviar("Quero marcar corte às 15h.");
    expect(ultimoResultado(c.modelo.pedidos[1] as PedidoModelo)).toMatchObject({
      erro: "exige_pagamento",
    });
    await c.enviar("Quais são meus agendamentos?");

    const lido = ultimoResultado(c.modelo.pedidos[3] as PedidoModelo);
    expect(Object.keys(lido)).toEqual(["agendamentos"]);
    const lista = lido.agendamentos as Record<string, unknown>[];
    expect(lista.length).toBe(1);
    expect(Object.keys(lista[0] ?? {}).sort()).toEqual(
      ["dia", "hora", "id", "pode_alterar", "profissional", "servico"].sort(),
    );
    expect(c.modelo.restantes()).toBe(0);
  });

  it("C2-13: o 'sim' a um resumo que o modelo escreveu sem 'pago ao reservar': o rodapé completa o resumo e o 'sim' confirma", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ferramenta("propor_agendamento", {
        servico_id: m.servicoPago,
        profissional_id: m.profissional,
        inicio: sp(DIA, HORA).toISOString(),
        nome_cliente: NOME,
      }),
      // O modelo escreve a pergunta sem o resumo: a guarda acrescenta o rodapé com o resumo da proposta.
      texto("Posso confirmar?"),
      ...turno2,
    ]);

    await c.enviar("Quero marcar corte às 15h.");
    expect(c.saidas[0]).toContain("\n\nResumo: ");
    expect(c.saidas[0]).toContain("pago ao reservar");
    await c.enviar("Sim, pode confirmar.");

    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(r?.status).toBe("proposto");
    expect(c.saidas.at(-1)).toContain(`https://painel.teste.exemplo/pagamento/${r?.referencia}`);
  });

  it("C2-13 (transcrição antiga, sem o rodapé): o 'sim' a uma proposta cujo texto mostrado não diz 'pago ao reservar' é recusado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa);
    const s = secretariaDe(a);
    const agendaComCobranca = criarSecretariaAgenda({
      comEmpresa: a.comEmpresa,
      cofre: obterCofre(),
      cobranca: { ambiente: "producao" },
    });
    const conversa = await abrirConversa(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
    });
    // A proposta foi feita e mostrada antes da regra do rodapé: o texto guardado não traz "pago ao reservar".
    const pedido = await s.conversas.gravarMensagemCliente(
      m.empresa,
      conversa.id,
      "Quero marcar corte às 15h.",
    );
    if (!pedido.ok) {
      throw new Error("mensagem do cliente recusada");
    }
    const vez = await vezDe(s, conversa);
    await s.conversas.marcarProcessadas(vez, [pedido.id]);
    const proposta = await agendaComCobranca.proporMarcacao(
      ctxDe(conversa),
      vez,
      {
        servicoId: m.servicoPago,
        profissionalId: m.profissional,
        inicio: sp(DIA, HORA),
        nomeCliente: NOME,
      },
      pedido.seq,
    );
    if (!proposta.ok) {
      throw new Error(`proposta recusada: ${proposta.motivo}`);
    }
    await s.conversas.anexarHistorico(vez, "user", [
      {
        type: "tool_result",
        tool_use_id: "toolu_antigo",
        content: JSON.stringify({ proposta_id: proposta.propostaId, resumo: proposta.resumo }),
      },
    ]);
    await s.conversas.gravarMensagemSecretaria(
      vez,
      `Posso confirmar? Corte, ${diaPorExtenso(DIA)} às 15:00.`,
    );
    await s.conversas.soltarVez(vez);

    const c = await montarConversa(
      a,
      m,
      [
        ferramenta("confirmar_agendamento", { proposta_id: proposta.propostaId }),
        texto("Mostre o resumo e peça um sim."),
      ],
      { mp, ligar: false },
    );
    await c.enviar("Sim, pode confirmar.");

    expect(ultimoResultado(c.modelo.pedidos[1] as PedidoModelo)).toMatchObject({
      erro: "sem_confirmacao_do_cliente",
    });
    expect(await reservaDoHorario(a, m, DIA, HORA)).toBeNull();
    expect(c.saidas.join("\n")).not.toContain("https://");
    expect(c.modelo.restantes()).toBe(0);
  });
});

/**
 * Mutante 3 (etapa 2b): cada situação que espera pagamento, como a última reserva, liga a guarda da
 * segunda afirmação de pagamento. Retirar uma delas da lista de `completarGuardas` faz a afirmação
 * passar e o teste falha.
 */
/** Empresa com a conta do Mercado Pago ligada de verdade (a reserva grava a conexão real). */
async function mundoLigado(): Promise<{ m: Mundo; mp: ReturnType<typeof mpFalsoDeProducao> }> {
  const base = await mundoPagamento(a, { conexao: false });
  const mp = mpFalsoDeProducao();
  const conexaoId = (await ligarComChave(a, mp, base.empresa)).conexaoId;
  return { m: { ...base, conexao: conexaoId }, mp };
}

describe("guarda de pagamento afirmado: cada situação de reserva que espera pagamento", () => {
  type Preparo = (m: Mundo) => Promise<void>;
  const DEVOLVIDA: Preparo = async (m) => {
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, HORA),
      telefone: telefoneReal(1),
      ...vencida(),
    });
    await a.comEmpresa(
      m.empresa,
      async (tx) => {
        const pagamentoId = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "devolver",
          situacao: "approved",
        });
        await tx.query(
          `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
           VALUES ($1, $2, 'horario_ocupado', $3)`,
          [m.empresa, pagamentoId, 8000],
        );
      },
      { atorId: ATOR_PAGAMENTO },
    );
    await expirarPeloPagamento(a, m, r.agendamentoId);
  };
  const casos: ReadonlyArray<{
    situacao: string;
    canal: "whatsapp" | "simulador";
    telefone: string;
    preparo: Preparo;
  }> = [
    {
      situacao: "aguardando",
      canal: "whatsapp",
      telefone: telefoneReal(1),
      preparo: async (m) => {
        await semearReserva(a, m, {
          inicio: sp(DIA, HORA),
          telefone: telefoneReal(1),
          checkout: true,
        });
      },
    },
    {
      situacao: "abrindo",
      canal: "whatsapp",
      telefone: telefoneReal(1),
      preparo: async (m) => {
        await semearReserva(a, m, { inicio: sp(DIA, HORA), telefone: telefoneReal(1) });
      },
    },
    {
      situacao: "vencida",
      canal: "whatsapp",
      telefone: telefoneReal(1),
      preparo: async (m) => {
        await semearReserva(a, m, {
          inicio: sp(DIA, HORA),
          telefone: telefoneReal(1),
          ...vencida(),
        });
      },
    },
    { situacao: "devolvida", canal: "whatsapp", telefone: telefoneReal(1), preparo: DEVOLVIDA },
  ];

  it("situação teste (conversa de teste com conta de produção, reserva confirmada pelo sim): 'pagamento confirmado' dito duas vezes sai como conferência", async () => {
    const { m, mp } = await mundoLigado();
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(
      a,
      m,
      [
        ...turno1,
        ...turno2,
        texto("Seu pagamento foi confirmado!"),
        texto("Seu pagamento foi confirmado!"),
      ],
      { ligar: false, mp, canal: "simulador", telefone: telefoneTeste(1) },
    );
    await c.enviar("Quero marcar corte às 15h.", telefoneTeste(1));
    await c.enviar("Sim, pode confirmar.", telefoneTeste(1));
    await c.enviar("Já paguei.", telefoneTeste(1));
    expect(c.modelo.restantes()).toBe(0);
    expect(c.saidas.at(-1)?.startsWith(TEXTO_CONFERINDO_PAGAMENTO)).toBe(true);
  });

  for (const caso of casos) {
    it(`situação ${caso.situacao}: 'pagamento confirmado' dito duas vezes sai como conferência do pagamento`, async () => {
      const { m, mp } = await mundoLigado();
      await caso.preparo(m);
      const c = await montarConversa(
        a,
        m,
        [texto("Seu pagamento foi confirmado!"), texto("Seu pagamento foi confirmado!")],
        { ligar: false, mp, canal: caso.canal, telefone: caso.telefone },
      );
      await c.enviar("Já paguei.", caso.telefone);
      expect(c.modelo.restantes()).toBe(0);
      expect(c.saidas).toHaveLength(1);
      expect(c.saidas[0]?.startsWith(TEXTO_CONFERINDO_PAGAMENTO)).toBe(true);
    });
  }
});

/**
 * Mutante 7 (etapa 2b): a reserva vencida também tem a conferência do pagamento adiantada quando o
 * cliente pede os agendamentos (`reservasComPagamento`). Sem isso, o pagamento que chegou atrasado não
 * é conferido.
 */
describe("meus_agendamentos adianta a conferência da reserva vencida", () => {
  it("reserva vencida com checkout: a conferência da cobrança é adiantada", async () => {
    const { m, mp } = await mundoLigado();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, HORA),
      telefone: telefoneReal(1),
      checkout: true,
      ...vencida(),
    });
    const adiantados: string[] = [];
    const c = await montarConversa(
      a,
      m,
      [ferramenta("meus_agendamentos", {}), texto("Sua reserva venceu.")],
      {
        ligar: false,
        mp,
        envolver: {
          cobranca: (base) => ({
            ...base,
            adiantarConferencia: async (...args) => {
              adiantados.push(String(args[1]));
              return base.adiantarConferencia(...args);
            },
          }),
        },
      },
    );
    await c.enviar("Como está minha reserva?");
    expect(c.modelo.restantes()).toBe(0);
    expect(adiantados).toContain(r.cobrancaId);
  });
});

/**
 * Mutante 9 (etapa 2b): o valor que a proposta aberta disse só é liberado à guarda sem o "a partir
 * de" (um mínimo nunca vira valor certo). Sem o filtro, "Fica R$ 70,00." sai como se fosse o valor.
 */
describe("valoresDaProposta: o 'a partir de' da proposta não libera o valor como certo", () => {
  it("resposta que cita o mínimo da proposta 'a partir de', sem a expressão, é barrada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const mp = mpFalsoDeProducao();
    await ligarComChave(a, mp, m.empresa);
    const aPartir = await semearServicoOrc(a, m.empresa, {
      nome: "Mechas",
      precoCentavos: 7000,
      tipoPreco: "a_partir_de",
    });
    const profissional = await semearProfissional(a, m.empresa, {
      nome: "Ana",
      servicos: [aPartir],
    });
    const c = await montarConversa(
      a,
      m,
      [
        ferramenta("propor_agendamento", {
          servico_id: aPartir,
          profissional_id: profissional,
          inicio: sp(DIA, HORA).toISOString(),
          nome_cliente: "Maria da Silva",
        }),
        (pedido) => texto(`Posso confirmar? ${ultimoResultado(pedido).resumo}`),
        texto(`Fica ${formatarReais(7000)}.`),
        texto(`Fica ${formatarReais(7000)}.`),
      ],
      {
        ligar: false,
        mp,
        orcamentos: criarSecretariaOrcamentos({
          comEmpresa: a.comEmpresa,
          cofre: obterCofre(),
          armazenamento: null,
        }),
      },
    );
    await c.enviar("Quero mechas às 15h.");
    await c.enviar("Então fica R$ 70,00?");
    expect(c.saidas).not.toContain(`Fica ${formatarReais(7000)}.`);
  });
});
