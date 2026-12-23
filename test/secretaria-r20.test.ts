import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SecretariaConversas } from "../src/db/secretaria-conversas.ts";
import { TEXTO_NAO_RESPONDIDA_DESLIGADA } from "../src/secretaria/laco.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import {
  type MundoDoLaco,
  montarMundoDoLaco,
  type OpcoesMundoDoLaco,
  proporEm,
  resultadosDoPedido,
} from "./ajudantes/laco.ts";
import { ligacaoDe, ligarSecretaria } from "./ajudantes/ligar.ts";
import { agendamentosDe, type MundoLink } from "./ajudantes/link-marcacao.ts";
import { erroDoModelo, ferramenta, type Passo, texto } from "./ajudantes/modelo-falso.ts";
import {
  apagarPasta,
  aprovarComoDono,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  orcamentosDoBanco,
} from "./ajudantes/orcamentos.ts";
import { montarLacoOrc, pedidoDeMechas } from "./ajudantes/orcamentos-cerebro.ts";
import {
  contar,
  mundoSecretaria,
  propostasDe,
  type Secretaria,
  secretariaDe,
  telefoneReal,
} from "./ajudantes/secretaria.ts";

/**
 * R20 no laço, com o modelo falso. No canal whatsapp, desligada ou sem o mínimo a secretária não
 * grava, não responde e não chama o modelo. No simulador, nada disso vale.
 */

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const TEL = telefoneReal(1);
const AMANHA = () => diaDeHoje(3);

/**
 * Monta o mundo e o laço. Ligada por padrão (a empresa de teste já nasce com o mínimo); `ligada:
 * false` deixa a secretária desligada desde o início.
 */
async function montar(
  roteiro: (m: MundoLink) => readonly Passo[],
  o: OpcoesMundoDoLaco & { readonly ligada?: boolean } = {},
): Promise<MundoDoLaco> {
  const { ligada = true, ...resto } = o;
  const m = resto.mundo ?? (await mundoSecretaria(a));
  const w = await montarMundoDoLaco(a, s, roteiro(m), { ...resto, mundo: m });
  if (ligada) {
    await ligarSecretaria(a, m.empresa);
  }
  return w;
}

/**
 * Como `montar`, mas com alguns métodos de conversas trocados (para cair num ponto do turno). A
 * secretária fica ligada, como em `montar`.
 */
async function montarComConversas(
  roteiro: (m: MundoLink) => readonly Passo[],
  trocas: Partial<SecretariaConversas>,
): Promise<MundoDoLaco> {
  const m = await mundoSecretaria(a);
  const w = await montarMundoDoLaco(
    a,
    { ...s, conversas: { ...s.conversas, ...trocas } },
    roteiro(m),
    {
      mundo: m,
    },
  );
  await ligarSecretaria(a, m.empresa);
  return w;
}

/** Quantas vezes o texto neutro aparece nos pedidos feitos ao modelo. */
const vezesNeutro = (pedidos: readonly { readonly mensagens: readonly unknown[] }[]): number =>
  JSON.stringify(pedidos.map((p) => p.mensagens)).split(TEXTO_NAO_RESPONDIDA_DESLIGADA).length - 1;

/** Uma mensagem do WhatsApp (o telefone de teste do canal real). */
const dizerNoWa = (w: MundoDoLaco, t: string) => w.enviar(t, { canal: "whatsapp", telefone: TEL });

/** Abre (ou acha) a conversa do WhatsApp e devolve o id, para gravar mensagens no meio do turno. */
async function conversaWa(w: MundoDoLaco): Promise<string> {
  const c = await s.conversas.abrirOuAcharConversa({
    empresaId: w.m.empresa,
    canal: "whatsapp",
    telefone: TEL,
    modeloInicial: w.config.modeloPadrao,
    contextoEmpresa: "x",
    versaoPrompt: "x",
  });
  if (!c.ok) {
    throw new Error("conversa do WhatsApp não aberta");
  }
  return c.conversa.id;
}

const desligar = (w: MundoDoLaco) => ligacaoDe(a).desligar(w.m.empresa, a.ator);

/** Passo que pede `confirmar_agendamento` com o id da proposta mais recente do banco. */
const confirmarUltima =
  (m: MundoLink): Passo =>
  async () => {
    const propostas = await propostasDe(a, m.empresa);
    return ferramenta("confirmar_agendamento", { proposta_id: propostas.at(-1)?.id ?? "" });
  };

const propor =
  (m: MundoLink, hora = "10:00"): Passo =>
  () =>
    ferramenta("propor_agendamento", proporEm(m, AMANHA(), hora));

const pendentesDoCliente = (w: MundoDoLaco) =>
  contar(a, w.m.empresa, "mensagens", "autor = 'cliente' AND processada_em IS NULL");

describe("R20: desligada ou sem o mínimo no WhatsApp", () => {
  it("desligada: nao_ligada, sem pedido ao modelo, sem conversa, sem mensagem e sem entrega", async () => {
    const w = await montar(() => [texto("não deve sair")], { ligada: false });
    const r = await dizerNoWa(w, "oi, tem horário?");
    expect(r).toEqual({ situacao: "recusada", motivo: "nao_ligada" });
    expect(w.modelo.pedidos).toHaveLength(0);
    expect(await contar(a, w.m.empresa, "conversas")).toBe(0);
    expect(await contar(a, w.m.empresa, "mensagens")).toBe(0);
    expect(w.saidas).toEqual([]);
  });

  it("ligada e completa: responde", async () => {
    const w = await montar(() => [texto("Oi, tudo bem?")]);
    const r = await dizerNoWa(w, "oi");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Oi, tudo bem?"] });
    expect(w.saidas).toHaveLength(1);
  });

  it("ligada, mas o único serviço foi desativado: nao_ligada", async () => {
    const w = await montar(() => [texto("não deve sair")]);
    await comoDonoAtor(a.dono, w.m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [w.m.empresa]),
    );
    const r = await dizerNoWa(w, "oi");
    expect(r).toEqual({ situacao: "recusada", motivo: "nao_ligada" });
    expect(w.modelo.pedidos).toHaveLength(0);
    expect(w.saidas).toEqual([]);
  });

  it("desligada entre dois turnos do mesmo recebimento: o segundo turno não chama o modelo e nada fica pendente", async () => {
    let w!: MundoDoLaco;
    let conversaId = "";
    w = await montar(
      (m) => [
        async () => {
          // A mensagem "segunda" chega durante o primeiro turno: o laço de dentro teria um segundo turno.
          await s.conversas.gravarMensagemCliente(m.empresa, conversaId, "segunda");
          return texto("Resposta 1");
        },
        texto("não deve sair"),
      ],
      {
        // Desliga logo depois de entregar a primeira resposta: a mensagem "segunda" já está pendente.
        entregar: async () => {
          await desligar(w);
        },
      },
    );
    conversaId = await conversaWa(w);
    const r = await dizerNoWa(w, "primeira");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Resposta 1"] });
    expect(w.modelo.pedidos).toHaveLength(1);
    expect(w.saidas.map((x) => x.texto)).toEqual(["Resposta 1"]);
    expect(await pendentesDoCliente(w)).toBe(0);
    const papeis = (await s.conversas.lerHistorico(w.m.empresa, conversaId)).map((h) => h.papel);
    expect(papeis).toEqual(["user", "assistant"]);
  });

  it("desligada no fim do turno: a resposta barrada não entra no histórico do modelo", async () => {
    const w = await montar(() => [
      async () => {
        await desligar(w);
        return texto("resposta barrada");
      },
      texto("Resposta depois"),
    ]);
    await dizerNoWa(w, "primeira");
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "segunda");
    const pedidoDepois = w.modelo.pedidos[1];
    expect(JSON.stringify(pedidoDepois?.mensagens)).not.toContain("resposta barrada");
    expect(w.saidas.map((x) => x.texto)).toEqual(["Resposta depois"]);
  });

  it("desligada enquanto o modelo responde texto: nenhuma mensagem sai", async () => {
    const w = await montar(() => [
      async () => {
        await desligar(w);
        return texto("não deve sair");
      },
    ]);
    await dizerNoWa(w, "oi");
    expect(w.modelo.pedidos).toHaveLength(1);
    expect(w.saidas).toEqual([]);
    expect(await pendentesDoCliente(w)).toBe(0);
  });

  it("desligada entre a resposta do modelo e propor_agendamento: nenhuma proposta, nenhuma entrega", async () => {
    const w = await montar((m) => [
      async () => {
        await desligar(w);
        return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
      },
      texto("não deve sair"),
    ]);
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    expect(w.modelo.pedidos).toHaveLength(1);
    expect(await propostasDe(a, w.m.empresa)).toEqual([]);
    expect(w.saidas).toEqual([]);
  });

  it("desligada durante a ferramenta: a ferramenta que já começou termina, e o pedido seguinte não sai", async () => {
    let consultas = 0;
    const w = await montar((m) => [propor(m), texto("não deve sair")], {
      // Consultas da situação numa mensagem: (1) na entrada, (2) no começo do turno, (3) antes do
      // pedido, (4) antes da ferramenta. A partir da (5), a ferramenta já rodou: está desligada.
      situacao: async () => {
        consultas += 1;
        return { atende: consultas <= 4 };
      },
    });
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    expect(await propostasDe(a, w.m.empresa)).toHaveLength(1);
    expect(w.modelo.pedidos).toHaveLength(1);
    expect(w.saidas).toEqual([]);
  });

  it("o modelo falha (requisicao_invalida) com a secretária desligada no pedido: o dono não é chamado e nenhuma mensagem fixa sai", async () => {
    const w = await montar(() => [
      async () => {
        await desligar(w);
        return erroDoModelo("requisicao_invalida", 400);
      },
    ]);
    await dizerNoWa(w, "oi");
    expect(w.modelo.pedidos).toHaveLength(1);
    expect(await contar(a, w.m.empresa, "avisos_dono")).toBe(0);
    expect(w.saidas).toEqual([]);
  });

  it("desligada depois de confirmar o horário: o agendamento fica gravado e a confirmação sai", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Posso confirmar?"),
      confirmarUltima(m),
      async () => {
        await desligar(w);
        return texto("Marcado, até amanhã.");
      },
    ]);
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    await dizerNoWa(w, "sim, pode marcar");
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
    expect(w.saidas).toHaveLength(2);
    expect(w.saidas[0]?.texto).toContain("Posso confirmar?");
    expect(w.saidas[1]?.texto).toBe("Marcado, até amanhã.");
  });

  it("confirma, desliga, e o modelo pede outra ferramenta que grava: a segunda não roda e o texto final sai", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Posso confirmar?"),
      confirmarUltima(m),
      async () => {
        await desligar(w);
        return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "11:00"));
      },
      texto("Pronto, o seu horário das 10h está marcado."),
    ]);
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    await dizerNoWa(w, "sim, pode marcar");
    expect(await propostasDe(a, w.m.empresa)).toHaveLength(1);
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
    expect(w.saidas.at(-1)?.texto).toBe("Pronto, o seu horário das 10h está marcado.");
  });

  it("confirma, e a leitura da situação falha na ferramenta seguinte: não lança e o texto final sai", async () => {
    let falhar = false;
    const situacao = async () => {
      if (falhar) {
        throw new Error("banco indisponível");
      }
      return { atende: true };
    };
    const w = await montar(
      (m) => [
        propor(m),
        texto("Posso confirmar?"),
        confirmarUltima(m),
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "11:00"));
        },
        texto("Marcado, até amanhã."),
      ],
      { situacao },
    );
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    const r = await dizerNoWa(w, "sim, pode marcar");
    expect(r.situacao).toBe("respondida");
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
    expect(w.saidas.at(-1)?.texto).toBe("Marcado, até amanhã.");
  });

  it("outra mensagem que chega durante o turno parado também fica processada, sem resposta", async () => {
    let conversaId = "";
    const w = await montar((m) => [
      async () => {
        await desligar(w);
        await s.conversas.gravarMensagemCliente(m.empresa, conversaId, "mais uma coisa");
        return texto("não deve sair");
      },
    ]);
    conversaId = await conversaWa(w);
    await dizerNoWa(w, "oi");
    expect(w.saidas).toEqual([]);
    expect(await pendentesDoCliente(w)).toBe(0);
  });

  it("ligar depois: a mensagem nova é respondida e o pedido traz só ela como pendente", async () => {
    let conversaId = "";
    const w = await montar(
      (m) => [
        async () => {
          await desligar(w);
          await s.conversas.gravarMensagemCliente(m.empresa, conversaId, "antiga");
          return texto("não deve sair");
        },
        texto("Resposta nova"),
      ],
      { ligada: true },
    );
    conversaId = await conversaWa(w);
    await dizerNoWa(w, "primeira");
    await ligarSecretaria(a, w.m.empresa);
    const r = await dizerNoWa(w, "nova");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Resposta nova"] });
    const ultimo = JSON.stringify(w.modelo.pedidos[1]?.mensagens.at(-1)?.blocos ?? []);
    expect(ultimo).toContain("nova");
    expect(ultimo).not.toContain("antiga");
  });

  it("ligar depois de uma mensagem sem resposta: o pedido traz um aviso neutro entre a antiga e a nova", async () => {
    const w = await montar(() => [
      async () => {
        await desligar(w);
        return texto("não deve sair");
      },
      texto("Resposta nova"),
    ]);
    await dizerNoWa(w, "antiga");
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "nova");
    const pedido = w.modelo.pedidos[1];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual(["user", "assistant", "user"]);
    expect(pedido?.mensagens[1]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
    expect(JSON.stringify(pedido?.mensagens.at(-1))).toContain("nova");
  });

  it("ligar depois de uma ferramenta interrompida: o aviso neutro fecha o histórico antes da mensagem nova", async () => {
    const w = await montar((m) => [
      async () => {
        await desligar(w);
        return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
      },
      texto("Resposta nova"),
    ]);
    await dizerNoWa(w, "antiga");
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "nova");
    const pedido = w.modelo.pedidos[1];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(pedido?.mensagens[3]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
  });

  it("confirmar_agendamento recusado e a secretária desligada depois: nada é entregue", async () => {
    const w = await montar((m) => [
      propor(m),
      ferramenta("confirmar_agendamento", { proposta_id: randomUUID() }),
      async () => {
        await desligar(w);
        return texto("não deve sair");
      },
    ]);
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    expect(w.modelo.pedidos).toHaveLength(3);
    expect(w.saidas).toEqual([]);
  });

  it("ferramenta interrompida: o resultado vai ao histórico com is_error true e nada é executado", async () => {
    const w = await montar((m) => [
      async () => {
        await desligar(w);
        return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
      },
    ]);
    await dizerNoWa(w, "quero um corte amanhã às 10h");
    expect(await propostasDe(a, w.m.empresa)).toEqual([]);
    const historico = await s.conversas.lerHistorico(w.m.empresa, await conversaWa(w));
    const resultados = historico
      .flatMap((h) => h.blocos as Array<Record<string, unknown>>)
      .filter((b) => b.type === "tool_result");
    expect(resultados).toEqual([
      {
        type: "tool_result",
        tool_use_id: expect.any(String),
        content: '{"erro":"interrompido"}',
        is_error: true,
      },
    ]);
  });

  it("pendente de uma falha no meio do turno não é respondida depois de desligar e ligar; a mensagem nova é a única", async () => {
    let falhar = false;
    const w = await montar(
      (m) => [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta nova"),
      ],
      {
        situacao: async (empresa) => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return ligacaoDe(a).lerSituacao(empresa);
        },
      },
    );
    await expect(dizerNoWa(w, "primeira")).rejects.toThrow("banco indisponível");
    expect(await pendentesDoCliente(w)).toBe(1);
    falhar = false;
    await desligar(w);
    expect(await dizerNoWa(w, "segunda")).toEqual({ situacao: "recusada", motivo: "nao_ligada" });
    await ligarSecretaria(a, w.m.empresa);
    expect(await pendentesDoCliente(w)).toBe(0);
    const r = await dizerNoWa(w, "nova");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Resposta nova"] });
    const ultimo = JSON.stringify(w.modelo.pedidos[1]?.mensagens.at(-1)?.blocos ?? []);
    expect(ultimo).toContain("nova");
    expect(ultimo).not.toContain("primeira");
  });

  it("erro antes da chamada ao modelo, desligar, ligar, mensagem nova: o pedido inteiro leva a antiga, o texto neutro e a nova", async () => {
    let consultas = 0;
    const w = await montar(() => [texto("Resposta nova")], {
      // Consultas numa mensagem: (1) na entrada, (2) no começo do turno, (3) antes do pedido ao modelo.
      situacao: async (empresa) => {
        consultas += 1;
        if (consultas === 3) {
          throw new Error("banco indisponível");
        }
        return ligacaoDe(a).lerSituacao(empresa);
      },
    });
    await expect(dizerNoWa(w, "antiga")).rejects.toThrow("banco indisponível");
    expect(w.modelo.pedidos).toHaveLength(0);
    expect(await pendentesDoCliente(w)).toBe(1);
    await desligar(w);
    await ligarSecretaria(a, w.m.empresa);
    expect(await dizerNoWa(w, "nova")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta nova"],
    });
    const pedido = w.modelo.pedidos[0];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual(["user", "assistant", "user"]);
    expect(pedido?.mensagens[1]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
    expect(JSON.stringify(pedido?.mensagens[0])).toContain("antiga");
    expect(JSON.stringify(pedido?.mensagens[2])).toContain("nova");
    expect(JSON.stringify(pedido?.mensagens[2])).not.toContain("antiga");
  });

  it("erro com ferramenta em aberto, desligar, ligar, mensagem nova: tool_use, tool_result interrompido, texto neutro e a nova", async () => {
    let falhar = false;
    const w = await montar(
      (m) => [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta nova"),
      ],
      {
        situacao: async (empresa) => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return ligacaoDe(a).lerSituacao(empresa);
        },
      },
    );
    await expect(dizerNoWa(w, "antiga")).rejects.toThrow("banco indisponível");
    falhar = false;
    await desligar(w);
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "nova");
    const pedido = w.modelo.pedidos[1];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.stringify(pedido?.mensagens[1])).toContain('"tool_use"');
    expect(pedido?.mensagens[2]?.blocos).toEqual([
      {
        type: "tool_result",
        tool_use_id: expect.any(String),
        content: '{"erro":"interrompido"}',
        is_error: true,
      },
    ]);
    expect(pedido?.mensagens[3]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
    expect(JSON.stringify(pedido?.mensagens[4])).toContain("nova");
    expect(JSON.stringify(pedido?.mensagens[4])).not.toContain("tool_result");
  });

  it("S1: B chega no turno de A, o modelo falha e o dono é chamado, o dono libera, chega C: nenhum texto neutro", async () => {
    let conversaId = "";
    const w = await montar(() => [
      async () => {
        await s.conversas.gravarMensagemCliente(w.m.empresa, conversaId, "segunda");
        return erroDoModelo("requisicao_invalida", 400);
      },
      texto("Resposta terceira"),
    ]);
    conversaId = await conversaWa(w);
    await dizerNoWa(w, "primeira");
    expect(await contar(a, w.m.empresa, "avisos_dono")).toBe(1);
    expect(await s.conversas.liberarConversa(w.m.empresa, conversaId, a.ator)).toBe(true);
    expect(await dizerNoWa(w, "terceira")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta terceira"],
    });
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(vezesNeutro(w.modelo.pedidos)).toBe(0);
  });

  it("S2: B chega no turno de A, A é respondida, o turno de B cai, chega C: nenhum texto neutro; B e C no último bloco", async () => {
    let conversaId = "";
    let registros = 0;
    const w = await montarComConversas(
      () => [
        async () => {
          await s.conversas.gravarMensagemCliente(w.m.empresa, conversaId, "segunda");
          return texto("Resposta primeira");
        },
        texto("não deve sair"),
        texto("Resposta terceira"),
      ],
      {
        registrarChamada: (vez, chamada, alerta) => {
          registros += 1;
          if (registros === 2) {
            throw new Error("banco indisponível");
          }
          return s.conversas.registrarChamada(vez, chamada, alerta);
        },
      },
    );
    conversaId = await conversaWa(w);
    await expect(dizerNoWa(w, "primeira")).rejects.toThrow("banco indisponível");
    expect(await dizerNoWa(w, "terceira")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta terceira"],
    });
    expect(w.modelo.pedidos).toHaveLength(3);
    expect(vezesNeutro(w.modelo.pedidos)).toBe(0);
    const ultimo = JSON.stringify(w.modelo.pedidos[2]?.mensagens.at(-1));
    expect(ultimo).toContain("segunda");
    expect(ultimo).toContain("terceira");
  });

  it("S3: queda em A, desliga, liga; C cai por erro; chega D: exatamente um texto neutro, logo depois de A; C e D no último bloco", async () => {
    let falhar = true;
    const w = await montarComConversas(
      () => [texto("não deve sair"), texto("não deve sair"), texto("Resposta quarta")],
      {
        registrarChamada: (vez, chamada, alerta) => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return s.conversas.registrarChamada(vez, chamada, alerta);
        },
      },
    );
    await expect(dizerNoWa(w, "primeira")).rejects.toThrow("banco indisponível");
    await desligar(w);
    await ligarSecretaria(a, w.m.empresa);
    await expect(dizerNoWa(w, "segunda")).rejects.toThrow("banco indisponível");
    falhar = false;
    expect(await dizerNoWa(w, "quarta")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta quarta"],
    });
    // A linha da tentativa que caiu (C) fica no histórico; o pedido seguinte traz as pendentes (C e D) no
    // último bloco. O aviso neutro entra só uma vez, depois de A.
    const pedido = w.modelo.pedidos[2];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual(["user", "assistant", "user", "user"]);
    expect(pedido?.mensagens[1]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
    const ultimo = JSON.stringify(pedido?.mensagens.at(-1));
    expect(ultimo).toContain("segunda");
    expect(ultimo).toContain("quarta");
    // No último pedido (o histórico completo) o aviso aparece uma vez só.
    expect(vezesNeutro(w.modelo.pedidos.slice(-1))).toBe(1);
  });

  it("S4: B chega no turno de A, A é respondida, o turno de B cai; desliga, liga; chega C: exatamente um texto neutro, depois de B e antes de C", async () => {
    let conversaId = "";
    let registros = 0;
    const w = await montarComConversas(
      () => [
        async () => {
          await s.conversas.gravarMensagemCliente(w.m.empresa, conversaId, "segunda");
          return texto("Resposta primeira");
        },
        texto("não deve sair"),
        texto("Resposta terceira"),
      ],
      {
        registrarChamada: (vez, chamada, alerta) => {
          registros += 1;
          if (registros === 2) {
            throw new Error("banco indisponível");
          }
          return s.conversas.registrarChamada(vez, chamada, alerta);
        },
      },
    );
    conversaId = await conversaWa(w);
    await expect(dizerNoWa(w, "primeira")).rejects.toThrow("banco indisponível");
    await desligar(w);
    await ligarSecretaria(a, w.m.empresa);
    expect(await dizerNoWa(w, "terceira")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta terceira"],
    });
    const pedido = w.modelo.pedidos[2];
    expect(pedido?.mensagens.map((x) => x.papel)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(JSON.stringify(pedido?.mensagens[2])).toContain("segunda");
    expect(pedido?.mensagens[3]?.blocos).toEqual([
      { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
    ]);
    expect(JSON.stringify(pedido?.mensagens[4])).toContain("terceira");
    // No último pedido (o histórico completo) o aviso aparece uma vez só.
    expect(vezesNeutro(w.modelo.pedidos.slice(-1))).toBe(1);
  });

  it("erro no turno sem desligar, e mensagem nova: nenhum texto neutro no pedido seguinte; as pendentes seguem juntas", async () => {
    let falhar = false;
    const w = await montar(
      (m) => [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta nova"),
      ],
      {
        situacao: async (empresa) => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return ligacaoDe(a).lerSituacao(empresa);
        },
      },
    );
    const conversa = await conversaWa(w);
    await expect(dizerNoWa(w, "primeira")).rejects.toThrow("banco indisponível");
    falhar = false;
    await s.conversas.gravarMensagemCliente(w.m.empresa, conversa, "segunda");
    expect(await pendentesDoCliente(w)).toBe(2);
    expect(await dizerNoWa(w, "terceira")).toMatchObject({ situacao: "respondida" });
    expect(JSON.stringify(w.modelo.pedidos.map((p) => p.mensagens))).not.toContain(
      TEXTO_NAO_RESPONDIDA_DESLIGADA,
    );
    const ultimo = JSON.stringify(w.modelo.pedidos[1]?.mensagens.at(-1));
    expect(ultimo).toContain("primeira");
    expect(ultimo).toContain("segunda");
    expect(ultimo).toContain("terceira");
    expect(await pendentesDoCliente(w)).toBe(0);
  });

  it("erro no turno com resposta anterior da secretária, sem desligar: nenhum texto neutro no pedido seguinte", async () => {
    let falhar = false;
    const w = await montar(
      (m) => [
        texto("Resposta 1"),
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta 3"),
      ],
      {
        situacao: async (empresa) => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return ligacaoDe(a).lerSituacao(empresa);
        },
      },
    );
    expect(await dizerNoWa(w, "primeira")).toMatchObject({ situacao: "respondida" });
    await expect(dizerNoWa(w, "segunda")).rejects.toThrow("banco indisponível");
    falhar = false;
    expect(await dizerNoWa(w, "terceira")).toMatchObject({
      situacao: "respondida",
      respostas: ["Resposta 3"],
    });
    expect(JSON.stringify(w.modelo.pedidos.map((p) => p.mensagens))).not.toContain(
      TEXTO_NAO_RESPONDIDA_DESLIGADA,
    );
  });

  it("o mesmo erro com ferramenta em aberto no simulador: nenhum texto neutro no pedido seguinte", async () => {
    let falhar = false;
    const m = await mundoSecretaria(a);
    // A ferramenta roda e o resultado não chega a ser gravado: o turno cai com a ferramenta em aberto.
    const conversasComFalha: SecretariaConversas = {
      ...s.conversas,
      anexarHistorico: (vez, papel, blocos) => {
        if (falhar && papel === "user") {
          throw new Error("banco indisponível");
        }
        return s.conversas.anexarHistorico(vez, papel, blocos);
      },
    };
    const w = await montarMundoDoLaco(
      a,
      { ...s, conversas: conversasComFalha },
      [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta nova"),
      ],
      { mundo: m },
    );
    await expect(w.enviar("antiga")).rejects.toThrow("banco indisponível");
    falhar = false;
    await w.enviar("nova");
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(JSON.stringify(w.modelo.pedidos.map((p) => p.mensagens))).not.toContain(
      TEXTO_NAO_RESPONDIDA_DESLIGADA,
    );
  });

  it("simulador: mensagem anterior tirada da fila sem resposta não ganha texto neutro (a regra é só do WhatsApp)", async () => {
    let falhar = false;
    const m = await mundoSecretaria(a);
    const conversasComFalha: SecretariaConversas = {
      ...s.conversas,
      anexarHistorico: (vez, papel, blocos) => {
        if (falhar && papel === "user") {
          throw new Error("banco indisponível");
        }
        return s.conversas.anexarHistorico(vez, papel, blocos);
      },
    };
    const w = await montarMundoDoLaco(
      a,
      { ...s, conversas: conversasComFalha },
      [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta nova"),
      ],
      { mundo: m },
    );
    await expect(w.enviar("antiga")).rejects.toThrow("banco indisponível");
    falhar = false;
    // Simula o que `ligar` faz no WhatsApp: a mensagem sai da fila sem resposta.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.mensagens SET processada_em = now() WHERE autor = 'cliente'"),
    );
    await w.enviar("nova");
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(JSON.stringify(w.modelo.pedidos[1]?.mensagens)).not.toContain(
      TEXTO_NAO_RESPONDIDA_DESLIGADA,
    );
  });

  it("leitura com erro em receber: lança e não abre conversa", async () => {
    const w = await montar(() => [texto("não deve sair")], {
      situacao: async () => {
        throw new Error("banco indisponível");
      },
    });
    await expect(dizerNoWa(w, "oi")).rejects.toThrow("banco indisponível");
    expect(await contar(a, w.m.empresa, "conversas")).toBe(0);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("leitura com erro no meio do turno: lança, a mensagem segue pendente e a tentativa seguinte responde", async () => {
    let falhar = false;
    const w = await montar(
      (m) => [
        () => {
          falhar = true;
          return ferramenta("propor_agendamento", proporEm(m, AMANHA(), "10:00"));
        },
        texto("Resposta depois"),
      ],
      {
        situacao: async () => {
          if (falhar) {
            throw new Error("banco indisponível");
          }
          return { atende: true };
        },
      },
    );
    await expect(dizerNoWa(w, "quero um corte amanhã às 10h")).rejects.toThrow(
      "banco indisponível",
    );
    expect(await propostasDe(a, w.m.empresa)).toEqual([]);
    expect(await pendentesDoCliente(w)).toBe(1);
    falhar = false;
    const r = await dizerNoWa(w, "pode ser?");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Resposta depois"] });
    expect(await pendentesDoCliente(w)).toBe(0);
  });

  it("simulador desligada, com nome: responde e a situação nunca é lida", async () => {
    let leituras = 0;
    const w = await montar(() => [texto("Oi, sou a Ana.")], {
      ligada: false,
      situacao: async () => {
        leituras += 1;
        return { atende: false };
      },
    });
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Oi, sou a Ana."] });
    expect(leituras).toBe(0);
  });
});

describe("R20: o aceite de um orçamento grava compromisso (sai mesmo com a secretária desligada)", () => {
  let o: Orcamentos;
  beforeAll(async () => {
    o = await orcamentosDe(a);
  });
  afterAll(async () => {
    await apagarPasta(o);
  });

  it("aceite gravado, secretária desligada antes do texto final: o texto final sai", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      async () => {
        await desligar(w);
        return texto("Fechado! Quer ver os horários?");
      },
    ]);
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    await dizerNoWa(w, "sim");
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("aceito");
    expect(w.saidas.at(-1)?.texto).toBe("Fechado! Quer ver os horários?");
  });

  it("recusado, secretária desligada antes do texto final: o texto final não sai", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "recusado" }),
      async () => {
        await desligar(w);
        return texto("Fechado! Quer ver os horários?");
      },
    ]);
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await o.painel.aprovarOrcamento(w.m.empresa, id, w.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    expect(await dizerNoWa(w, "não quero")).toMatchObject({ situacao: "respondida" });
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("recusado");
    expect(w.saidas.map((x) => x.texto)).not.toContain("Fechado! Quer ver os horários?");
  });

  it("aceite recusado pela ferramenta (sem o valor mostrado), secretária desligada: o texto final não sai", async () => {
    let id = "";
    const w = await montarLacoOrc(a, s, o, (m) => [
      ferramenta("pedir_orcamento", pedidoDeMechas(m.mechas)),
      texto("Anotei! O responsável vai passar o valor por aqui."),
      async () => ferramenta("responder_orcamento", { orcamento_id: id, resposta: "aceito" }),
      async () => {
        await desligar(w);
        return texto("Fechado! Quer ver os horários?");
      },
    ]);
    await ligarSecretaria(a, w.m.empresa);
    await dizerNoWa(w, "quero mechas");
    id = (await orcamentosDoBanco(a, w.m.empresa))[0]?.id ?? "";
    await aprovarComoDono(a, w.m.empresa, id, w.conta, { valor: 35_000 });
    await dizerNoWa(w, "aceito");
    expect(resultadosDoPedido(w.modelo.pedidos[3] as never)[0]?.conteudo.erro).toBe(
      "sem_confirmacao_do_cliente",
    );
    expect((await orcamentoDoBanco(a, w.m.empresa, id)).estado).toBe("enviado");
    expect(w.saidas.map((x) => x.texto)).not.toContain("Fechado! Quer ver os horários?");
  });
});
