import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroSecretaria } from "../src/db/secretaria-conversas.ts";
import { criarSecretaria, criarSecretariaDoAmbiente } from "../src/secretaria/canal.ts";
import { MODELO_HAIKU, MODELO_SONNET } from "../src/secretaria/precos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  type MundoDoLaco,
  montarMundoDoLaco,
  type OpcoesMundoDoLaco,
  resultadosDoPedido,
} from "./ajudantes/laco.ts";
import { ligarSecretaria } from "./ajudantes/ligar.ts";
import { agendamentosDe, type MundoLink } from "./ajudantes/link-marcacao.ts";
import {
  cortadaPorTamanho,
  criarModeloFalso,
  erroDoModelo,
  ferramenta,
  ferramentas,
  type Passo,
  recusa,
  texto,
  USO_PEQUENO,
} from "./ajudantes/modelo-falso.ts";
import {
  avisosDe,
  envelhecerVez,
  mundoSecretaria,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";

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

async function montar(
  roteiro: (m: MundoLink) => readonly Passo[],
  o: OpcoesMundoDoLaco = {},
): Promise<MundoDoLaco> {
  const m = o.mundo ?? (await mundoSecretaria(a));
  const w = await montarMundoDoLaco(a, s, roteiro(m), { ...o, mundo: m });
  // R20: no WhatsApp a secretária só responde ligada e com o mínimo; a empresa de teste já nasce assim.
  await ligarSecretaria(a, m.empresa);
  return w;
}

const FIXA_INFORMAL =
  "Vou chamar o responsável para continuar com você, tá? Ele te responde por aqui em breve.";

const modelosDosPedidos = (w: MundoDoLaco) => w.modelo.pedidos.map((p) => p.modelo);

async function chamadasDe(w: MundoDoLaco) {
  const conversa = await w.conversa();
  const custo = await s.conversas.custoDaConversa(w.m.empresa, conversa.id);
  return custo?.chamadas ?? [];
}

// ---------------------------------------------------------------------------------------------
// P8: subida de modelo
// ---------------------------------------------------------------------------------------------

describe("P8 subida (M2, M5): cada gatilho sobe o Haiku para o Sonnet", () => {
  it("sem gatilho nenhum, a conversa fica no Haiku", async () => {
    const w = await montar(() => [
      texto("Olá!"),
      texto("Abrimos às 9h."),
      texto("Fechamos às 18h."),
    ]);
    await w.enviar("oi");
    await w.enviar("que horas abrem?");
    await w.enviar("e fecham?");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_HAIKU, MODELO_HAIKU]);
    const conversa = await w.conversa();
    expect(conversa).toMatchObject({
      modeloAtual: MODELO_HAIKU,
      subiuEm: null,
      motivoSubida: null,
    });
  });

  it("duas recusas seguidas das ferramentas: o terceiro passo já vai ao Sonnet", async () => {
    const w = await montar(() => [
      ferramenta("cancelar", { agendamento_id: "019a0000-0000-7000-8000-000000000001" }),
      ferramenta("cancelar", { agendamento_id: "019a0000-0000-7000-8000-000000000002" }),
      texto("Não achei esse agendamento."),
    ]);
    await w.enviar("quero cancelar");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_HAIKU, MODELO_SONNET]);
    const conversa = await w.conversa();
    expect(conversa).toMatchObject({
      modeloAtual: MODELO_SONNET,
      motivoSubida: "recusas_seguidas",
      recusasSeguidas: 2,
    });
    expect(conversa.subiuEm).not.toBeNull();
  });

  it("uma ferramenta que dá certo zera as recusas seguidas", async () => {
    const w = await montar(() => [
      ferramenta("cancelar", { agendamento_id: "019a0000-0000-7000-8000-000000000001" }),
      ferramenta("ver_servicos"),
      ferramenta("cancelar", { agendamento_id: "019a0000-0000-7000-8000-000000000002" }),
      texto("Não achei."),
    ]);
    await w.enviar("quero cancelar");
    expect(new Set(modelosDosPedidos(w))).toEqual(new Set([MODELO_HAIKU]));
    expect((await w.conversa()).recusasSeguidas).toBe(1);
  });

  it("a mesma ferramenta com a mesma entrada no mesmo turno", async () => {
    const w = await montar(() => [
      ferramenta("ver_servicos"),
      ferramenta("ver_servicos"),
      texto("Temos o Corte."),
    ]);
    await w.enviar("quais serviços?");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_HAIKU, MODELO_SONNET]);
    expect((await w.conversa()).motivoSubida).toBe("ferramenta_repetida");
  });

  it("a mesma ferramenta com entrada diferente não sobe (a chave é o JSON canônico)", async () => {
    const w = await montar((m) => [
      ferramenta("ver_horarios", { servico_id: m.servico, dia: diaDeHoje(3) }),
      ferramenta("ver_horarios", { dia: diaDeHoje(4), servico_id: m.servico }),
      texto("Temos horários."),
    ]);
    await w.enviar("horários?");
    expect(new Set(modelosDosPedidos(w))).toEqual(new Set([MODELO_HAIKU]));
  });

  it("8 trocas sem resolver: a oitava mensagem já abre no Sonnet", async () => {
    const w = await montar(() => [texto("Olá!"), texto("Pois não?")]);
    await w.enviar("oi");
    const conversa = await w.conversa();
    const vez = await s.conversas.pegarVez(w.m.empresa, conversa.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    await s.conversas.atualizarContadores(vez, { trocasSemResolver: 7 });
    await s.conversas.soltarVez(vez);
    await w.enviar("hum");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_SONNET]);
    expect((await w.conversa()).motivoSubida).toBe("trocas_sem_resolver");
  });

  it("cliente repetiu a mensagem: sobe antes da primeira chamada", async () => {
    const w = await montar(() => [texto("Olá!"), texto("Vou verificar.")]);
    await w.enviar("quero marcar um corte amanhã de manhã");
    await w.enviar("quero marcar um corte amanhã de manhã");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_SONNET]);
    expect((await w.conversa()).motivoSubida).toBe("cliente_repetiu");
  });

  it("cliente irritado: sobe antes da primeira chamada", async () => {
    const w = await montar(() => [texto("Sinto muito, vou ajudar.")]);
    await w.enviar("Isso é um ABSURDO, ninguém me responde direito!!!");
    expect(modelosDosPedidos(w)).toEqual([MODELO_SONNET]);
    expect((await w.conversa()).motivoSubida).toBe("cliente_irritado");
  });

  it("pedir_reforco: sobe, e o histórico inteiro com os blocos do Haiku chega ao Sonnet sem mudança", async () => {
    const w = await montar(() => [
      ferramenta("pedir_reforco", { motivo: "pedido confuso" }, { raciocinio: true }),
      texto("Vou ajudar com isso."),
    ]);
    await w.enviar("não sei bem o que quero, talvez um corte ou outra coisa");
    expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_SONNET]);
    const [haiku, sonnet] = w.modelo.pedidos;
    expect(JSON.stringify(sonnet?.mensagens.slice(0, haiku?.mensagens.length))).toBe(
      JSON.stringify(haiku?.mensagens),
    );
    const assistente = sonnet?.mensagens.find((m) => m.papel === "assistant");
    expect(assistente?.blocos[0]?.type).toBe("thinking");
    expect(resultadosDoPedido(sonnet as never)[0]?.conteudo).toMatchObject({ situacao: "subiu" });
    expect((await w.conversa()).motivoSubida).toBe("pedir_reforco");
  });

  it("sobe uma vez e não desce: as mensagens seguintes e os novos gatilhos ficam no Sonnet", async () => {
    const w = await montar(() => [texto("Sinto muito."), texto("Claro."), texto("Entendi.")]);
    await w.enviar("Que PÉSSIMO atendimento, um absurdo!!!");
    const primeira = await w.conversa();
    await w.enviar("ok, e então?");
    // Um segundo gatilho (repetição) depois de subir não troca nada.
    await w.enviar("ok, e então?");
    expect(modelosDosPedidos(w)).toEqual([MODELO_SONNET, MODELO_SONNET, MODELO_SONNET]);
    const depois = await w.conversa();
    expect(depois.modeloAtual).toBe(MODELO_SONNET);
    expect(depois.subiuEm?.getTime()).toBe(primeira.subiuEm?.getTime());
    expect(depois.motivoSubida).toBe("cliente_irritado");
  });

  it("registra o motivo da subida só na primeira chamada depois dela (M9)", async () => {
    const w = await montar(() => [texto("Sinto muito."), texto("Claro.")]);
    await w.enviar("Que PÉSSIMO, um absurdo!!!");
    await w.enviar("e agora?");
    const chamadas = await chamadasDe(w);
    expect(chamadas.map((c) => [c.modelo, c.motivo, c.motivoSubida])).toEqual([
      [MODELO_SONNET, "reforco", "cliente_irritado"],
      [MODELO_SONNET, "reforco", null],
    ]);
  });
});

describe("P8 estratégias", () => {
  it("so_haiku ignora os gatilhos e o pedir_reforco não está disponível", async () => {
    const w = await montar(
      () => [ferramenta("pedir_reforco", { motivo: "dúvida" }), texto("Posso ajudar.")],
      { env: { SECRETARIA_ESTRATEGIA: "so_haiku" } },
    );
    await w.enviar("Isso é um ABSURDO!!! Já falei, já falei!!!");
    expect(new Set(modelosDosPedidos(w))).toEqual(new Set([MODELO_HAIKU]));
    expect(resultadosDoPedido(w.modelo.pedidos[1] as never)[0]?.conteudo).toMatchObject({
      situacao: "nao_disponivel",
    });
    expect(await w.conversa()).toMatchObject({ modeloAtual: MODELO_HAIKU, subiuEm: null });
  });

  it("so_sonnet começa no Sonnet, com o esforço do reforço, sem registrar subida", async () => {
    const w = await montar(() => [texto("Olá!")], { env: { SECRETARIA_ESTRATEGIA: "so_sonnet" } });
    await w.enviar("oi");
    expect(w.modelo.pedidos[0]).toMatchObject({
      modelo: MODELO_SONNET,
      esforco: w.config.esforcoReforco,
    });
    expect(await w.conversa()).toMatchObject({
      modeloAtual: MODELO_SONNET,
      subiuEm: null,
      motivoSubida: null,
    });
    expect((await chamadasDe(w))[0]).toMatchObject({ motivo: "reforco", motivoSubida: null });
  });
});

// ---------------------------------------------------------------------------------------------
// P9: M7, erro e recusa do modelo
// ---------------------------------------------------------------------------------------------

describe("P9 M7: erro e recusa do modelo", () => {
  it.each([
    ["erro de indisponibilidade", () => erroDoModelo("indisponivel", 529), "indisponivel"],
    ["limite de taxa", () => erroDoModelo("limite_taxa", 429), "limite_taxa"],
    ["tempo esgotado", () => erroDoModelo("tempo_esgotado"), "tempo_esgotado"],
    ["recusa do modelo", () => recusa(), "recusa_do_modelo"],
    ["max_tokens", () => cortadaPorTamanho(), "max_tokens"],
    ["resposta vazia", () => texto(""), "resposta_invalida"],
  ] as const)(
    "%s no Haiku: refaz uma vez no Sonnet e a conversa fica no Sonnet",
    async (_n, falha, codigo) => {
      const w = await montar(() => [falha(), texto("Pronto, aqui estou.")]);
      const r = await w.enviar("oi");
      expect(r).toMatchObject({ situacao: "respondida", respostas: ["Pronto, aqui estou."] });
      expect(modelosDosPedidos(w)).toEqual([MODELO_HAIKU, MODELO_SONNET]);
      // A resposta que falhou nunca entra no histórico.
      const conversa = await w.conversa();
      const historico = await s.conversas.lerHistorico(w.m.empresa, conversa.id);
      expect(historico.map((h) => h.papel)).toEqual(["user", "assistant"]);
      expect(conversa).toMatchObject({ modeloAtual: MODELO_SONNET, motivoSubida: "erro_modelo" });
      const chamadas = await chamadasDe(w);
      expect(chamadas.map((c) => [c.modelo, c.motivo, c.erro, c.motivoSubida])).toEqual([
        [MODELO_HAIKU, "padrao", codigo, null],
        [MODELO_SONNET, "erro_haiku", null, "erro_modelo"],
      ]);
    },
  );

  it("o Sonnet também falhou: chama o dono, mensagem fixa, e nunca há laço de tentativas", async () => {
    const w = await montar(() => [
      erroDoModelo("indisponivel", 529),
      erroDoModelo("indisponivel", 529),
      texto("nunca"),
    ]);
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ situacao: "respondida", respostas: [FIXA_INFORMAL] });
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(w.modelo.restantes()).toBe(1);
    expect(await w.conversa()).toMatchObject({
      estado: "precisa_do_dono",
      motivoDono: "erro_modelo",
    });
    expect(await avisosDe(a, w.m.empresa)).toHaveLength(1);
  });

  it("conversa que já estava no Sonnet e falha: dono direto, sem segunda tentativa", async () => {
    const w = await montar(() => [erroDoModelo("limite_taxa", 429), texto("nunca")], {
      env: { SECRETARIA_ESTRATEGIA: "so_sonnet" },
    });
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ respostas: [FIXA_INFORMAL] });
    expect(w.modelo.pedidos).toHaveLength(1);
    expect((await w.conversa()).motivoDono).toBe("erro_modelo");
  });

  it("falha no Sonnet depois da subida por gatilho: dono direto", async () => {
    const w = await montar(() => [erroDoModelo("indisponivel", 529)]);
    const r = await w.enviar("Que PÉSSIMO, um absurdo!!!");
    expect(r).toMatchObject({ respostas: [FIXA_INFORMAL] });
    expect(modelosDosPedidos(w)).toEqual([MODELO_SONNET]);
  });

  it.each(["autenticacao", "requisicao_invalida"] as const)(
    "%s não sobe (o Sonnet falharia igual): dono direto e log de erro com o código",
    async (codigo) => {
      const w = await montar(() => [erroDoModelo(codigo, codigo === "autenticacao" ? 401 : 400)]);
      const r = await w.enviar("oi");
      expect(r).toMatchObject({ respostas: [FIXA_INFORMAL] });
      expect(w.modelo.pedidos).toHaveLength(1);
      const conversa = await w.conversa();
      expect(conversa).toMatchObject({
        modeloAtual: MODELO_HAIKU,
        subiuEm: null,
        motivoDono: "erro_modelo",
      });
      const erros = w.logs.filter((l) => l.nivel === "error");
      expect(erros.map((l) => l.campos.codigo)).toEqual([codigo]);
    },
  );

  it("so_haiku: o erro do Haiku vai direto ao dono, sem subir", async () => {
    const w = await montar(() => [erroDoModelo("indisponivel", 529), texto("nunca")], {
      env: { SECRETARIA_ESTRATEGIA: "so_haiku" },
    });
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ respostas: [FIXA_INFORMAL] });
    expect(w.modelo.pedidos).toHaveLength(1);
    expect((await w.conversa()).modeloAtual).toBe(MODELO_HAIKU);
  });

  it("a mensagem fixa respeita o tom formal", async () => {
    const w = await montar(() => [erroDoModelo("autenticacao", 401)], { tom: "formal" });
    const r = await w.enviar("oi");
    expect(r).toMatchObject({
      respostas: [
        "Vou chamar o responsável para dar continuidade ao seu atendimento. Ele responderá por aqui em breve.",
      ],
    });
  });
});

// ---------------------------------------------------------------------------------------------
// P10 e P11: custo (M8) e registro (M9)
// ---------------------------------------------------------------------------------------------

const TETO_BAIXO = { SECRETARIA_TETO_CENTAVOS: "2", SECRETARIA_ALERTA_CENTAVOS: "1" };

describe("P10 M8: teto e alerta", () => {
  it("no teto não chama o modelo: chama o dono, mensagem fixa, e fica calada depois", async () => {
    const w = await montar(
      () => [
        ferramenta("ver_servicos", {}, { uso: { ...USO_PEQUENO, entrada: 100_000 } }),
        texto("nunca"),
      ],
      { env: TETO_BAIXO },
    );
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ respostas: [FIXA_INFORMAL] });
    expect(w.modelo.pedidos).toHaveLength(1);
    const conversa = await w.conversa();
    expect(conversa).toMatchObject({ estado: "precisa_do_dono", motivoDono: "teto_custo" });
    expect(conversa.custoMicrocentavos).toBeGreaterThanOrEqual(w.config.tetoMicrocentavos);
    // Depois disso, calada: nenhuma chamada nova.
    expect(await w.enviar("alô?")).toMatchObject({ situacao: "calada" });
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("o teto não toca a cota do plano: a empresa não é cobrada pelo custo interno", async () => {
    const w = await montar(
      () => [ferramenta("ver_servicos", {}, { uso: { ...USO_PEQUENO, entrada: 100_000 } })],
      { env: TETO_BAIXO },
    );
    await w.enviar("oi", { canal: "whatsapp", telefone: telefoneReal(1) });
    const uso = await s.conversas.usoDoMes(w.m.empresa);
    expect(uso).toMatchObject({ conversasNaCota: 1, excedentes: 0, chamadas: 1 });
    const avisos = await avisosDe(a, w.m.empresa);
    expect(avisos.map((x) => x.tipo)).toEqual(["precisa_do_dono"]);
  });

  it("o alerta é marcado uma vez só, com log de aviso sem texto", async () => {
    const w = await montar(
      () => [
        ferramenta("ver_servicos", {}, { uso: { ...USO_PEQUENO, entrada: 20_000 } }),
        texto("Temos o Corte."),
      ],
      { env: TETO_BAIXO },
    );
    await w.enviar("quais serviços?");
    const conversa = await w.conversa();
    expect(conversa.alertaCustoEm).not.toBeNull();
    expect(conversa.estado).toBe("ativa");
    const alertas = w.logs.filter((l) => l.msg === "conversa cruzou o alerta de custo");
    expect(alertas).toHaveLength(1);
    expect(Object.keys(alertas[0]?.campos ?? {}).sort()).toEqual(["conversaId", "empresaId"]);
  });
});

describe("P11 M9: uma linha por chamada", () => {
  it("grava modelo, esforço, tokens, custo em nano-dólar e microcentavos, câmbio, parada e duração", async () => {
    let w: MundoDoLaco | undefined;
    w = await montar(() => [
      () => {
        if (w !== undefined) {
          w.relogio.ms += 1234;
        }
        return ferramenta("ver_servicos", {}, { uso: { ...USO_PEQUENO } });
      },
      texto("Temos o Corte.", {
        uso: {
          entrada: 500,
          saida: 50,
          cacheLeitura: 2000,
          cacheEscrita5m: 100,
          cacheEscrita1h: 0,
        },
      }),
    ]);
    await w.enviar("quais serviços?");
    const chamadas = await chamadasDe(w);
    expect(chamadas).toHaveLength(2);
    // Haiku: 1000 entrada x100 + 100 saída x500 = 150.000 nano-dólar; x550/1000 arredondado para cima.
    expect(chamadas[0]).toMatchObject({
      modelo: MODELO_HAIKU,
      esforco: w.config.esforcoPadrao,
      motivo: "padrao",
      motivoSubida: null,
      tokensEntrada: 1000,
      tokensSaida: 100,
      tokensCacheLeitura: 0,
      custoNanoUsd: 150_000n,
      custoMicrocentavos: 82_500n,
      cambioCentavosPorDolar: 550,
      stopReason: "tool_use",
      erro: null,
      duracaoMs: 1234,
    });
    // 500x100 + 50x500 + 2000x10 + 100x125 = 50.000 + 25.000 + 20.000 + 12.500 = 107.500.
    expect(chamadas[1]).toMatchObject({
      tokensCacheLeitura: 2000,
      tokensCacheEscrita5m: 100,
      custoNanoUsd: 107_500n,
      custoMicrocentavos: 59_125n,
      stopReason: "end_turn",
    });
    const conversa = await w.conversa();
    expect(conversa.custoNanoUsd).toBe(257_500n);
    expect(conversa.custoMicrocentavos).toBe(
      chamadas.reduce((t, c) => t + c.custoMicrocentavos, 0n),
    );
  });

  it("a duração da chamada vem do relógio injetado", async () => {
    let w: MundoDoLaco | undefined;
    w = await montar(() => [
      () => {
        if (w !== undefined) {
          w.relogio.ms += 1234;
        }
        return texto("Olá!");
      },
    ]);
    await w.enviar("oi");
    expect((await chamadasDe(w))[0]?.duracaoMs).toBe(1234);
  });

  it("as tentativas descartadas pela troca no servidor são cobradas à parte", async () => {
    const w = await montar(() => [
      texto("Olá!", {
        tentativasDescartadas: [{ modelo: MODELO_HAIKU, uso: { ...USO_PEQUENO } }],
      }),
    ]);
    await w.enviar("oi");
    // Resposta (Haiku, 150.000) + tentativa descartada (Haiku, 150.000).
    expect((await chamadasDe(w))[0]?.custoNanoUsd).toBe(300_000n);
  });

  it("uma chamada que falhou também vira linha (custo zero) com o código do erro", async () => {
    const w = await montar(() => [erroDoModelo("indisponivel", 529), texto("Olá!")]);
    await w.enviar("oi");
    const chamadas = await chamadasDe(w);
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]).toMatchObject({ erro: "indisponivel", custoNanoUsd: 0n, stopReason: null });
  });

  it("chamar_dono grava o desfecho chamou_dono e o resto da conversa fica calado", async () => {
    const w = await montar(() => [
      ferramenta("chamar_dono", { motivo: "desconto", resumo: "O cliente pede desconto." }),
      texto("O responsável vai continuar por aqui, em breve."),
    ]);
    const r = await w.enviar("tem desconto?");
    expect(r).toMatchObject({ respostas: ["O responsável vai continuar por aqui, em breve."] });
    expect(await w.conversa()).toMatchObject({
      desfecho: "chamou_dono",
      estado: "precisa_do_dono",
      motivoDono: "desconto",
    });
    expect(await avisosDe(a, w.m.empresa)).toHaveLength(1);
  });

  it("a vez que acabou no meio da chamada: o custo entra por fora do turno e nada é entregue", async () => {
    let conversaId = "";
    const w = await montar((m) => [
      async () => {
        const c = await s.conversas.abrirOuAcharConversa({
          empresaId: m.empresa,
          canal: "simulador",
          telefone: telefoneTeste(1),
          modeloInicial: MODELO_HAIKU,
          contextoEmpresa: "x",
          versaoPrompt: "x",
        });
        conversaId = c.ok ? c.conversa.id : "";
        // A vez vence e outro processo a pega, enquanto o modelo ainda pensa.
        await envelhecerVez(a, m.empresa, conversaId, 5);
        const outro = await s.conversas.pegarVez(m.empresa, conversaId);
        expect(outro).not.toBeNull();
        return texto("resposta atrasada");
      },
    ]);
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ situacao: "respondida", respostas: [] });
    expect(w.saidas).toEqual([]);
    const conversa = await w.conversa();
    expect(conversa.custoNanoUsd).toBe(150_000n);
    const transcricao = await s.conversas.transcricao(w.m.empresa, conversaId);
    expect(transcricao.map((x) => x.autor)).toEqual(["cliente"]);
    expect(await chamadasDe(w)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// P12: concorrência
// ---------------------------------------------------------------------------------------------

describe("P12 concorrência", () => {
  it("a mensagem que chega com o turno em andamento recebe na_fila e vira o turno seguinte", async () => {
    let liberar: () => void = () => undefined;
    const portao = new Promise<void>((resolve) => {
      liberar = resolve;
    });
    const w = await montar(() => [
      async () => {
        await portao;
        return texto("Resposta 1");
      },
      texto("Resposta 2"),
    ]);
    const primeira = w.enviar("primeira");
    while (w.modelo.pedidos.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const segunda = await w.enviar("segunda");
    expect(segunda).toMatchObject({ situacao: "na_fila" });
    liberar();
    const r = await primeira;
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Resposta 1", "Resposta 2"] });
    expect(w.modelo.pedidos).toHaveLength(2);
    const conversa = await w.conversa();
    expect(await s.conversas.pendentesDoCliente(w.m.empresa, conversa.id)).toEqual([]);
  });

  it("duas requisições ao mesmo tempo: toda mensagem é respondida e nenhuma fica pendente", async () => {
    const w = await montar(() => [texto("r1"), texto("r2"), texto("r3"), texto("r4")]);
    const [x, y] = await Promise.all([w.enviar("um"), w.enviar("dois")]);
    const situacoes = [x.situacao, y.situacao].sort();
    expect(situacoes.every((u) => u === "respondida" || u === "na_fila")).toBe(true);
    expect(situacoes).toContain("respondida");
    const conversa = await w.conversa();
    expect(await s.conversas.pendentesDoCliente(w.m.empresa, conversa.id)).toEqual([]);
    expect(conversa.mensagensCliente).toBe(2);
    const transcricao = await s.conversas.transcricao(w.m.empresa, conversa.id);
    const clientes = transcricao.filter((t) => t.autor === "cliente");
    const respostas = transcricao.filter((t) => t.autor === "secretaria");
    expect(clientes).toHaveLength(2);
    expect(respostas.length).toBe(w.modelo.pedidos.length);
    expect(respostas.length).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------------------------
// P14: R8
// ---------------------------------------------------------------------------------------------

describe("P14 R8: precisa do dono", () => {
  it("depois de chamar_dono, a conversa fica calada e liberar volta a responder", async () => {
    const w = await montar(() => [
      ferramenta("chamar_dono", {
        motivo: "reclamacao",
        resumo: "O cliente reclamou do atendimento.",
      }),
      texto("O responsável vai continuar por aqui."),
      texto("Voltei! Em que posso ajudar?"),
    ]);
    await w.enviar("quero reclamar");
    const calada = await w.enviar("alô? tem alguém aí?");
    expect(calada).toMatchObject({ situacao: "calada" });
    expect(w.modelo.pedidos).toHaveLength(2);
    // A mensagem do cliente fica gravada, sem resposta.
    const conversa = await w.conversa();
    const transcricao = await s.conversas.transcricao(w.m.empresa, conversa.id);
    expect(transcricao.map((t) => t.autor)).toEqual(["cliente", "secretaria", "cliente"]);

    expect(await s.conversas.liberarConversa(w.m.empresa, conversa.id, a.ator)).toBe(true);
    const r = await w.enviar("pronto, voltei");
    expect(r).toMatchObject({
      situacao: "respondida",
      respostas: ["Voltei! Em que posso ajudar?"],
    });
    // O histórico do modelo continua o mesmo: só cresce.
    const [antes, depois] = [w.modelo.pedidos[1], w.modelo.pedidos[2]];
    expect(JSON.stringify(depois?.mensagens.slice(0, antes?.mensagens.length))).toBe(
      JSON.stringify(antes?.mensagens),
    );
  });

  it("depois de chamar_dono no mesmo turno, as outras ferramentas recusam e nada é gravado", async () => {
    const w = await montar((m) => [
      ferramentas([
        { nome: "chamar_dono", entrada: { motivo: "desconto", resumo: "Pediu desconto." } },
        {
          nome: "propor_agendamento",
          entrada: {
            servico_id: m.servico,
            profissional_id: m.profissional,
            inicio: sp(diaDeHoje(3), "10:00").toISOString(),
            nome_cliente: "Maria",
          },
        },
      ]),
      texto("O responsável continua com você."),
    ]);
    await w.enviar("quero marcar com desconto");
    const resultados = resultadosDoPedido(w.modelo.pedidos[1] as never);
    expect(resultados[0]?.erro).toBe(false);
    expect(resultados[1]).toMatchObject({
      erro: true,
      conteudo: { erro: "conversa_com_o_responsavel" },
    });
    expect(await agendamentosDe(a, w.m.empresa)).toEqual([]);
  });

  it("calada também para a conversa que o sistema mandou ao dono (teto, laço, erro)", async () => {
    const w = await montar(() => [erroDoModelo("autenticacao", 401)]);
    await w.enviar("oi");
    expect(await w.enviar("alô?")).toMatchObject({ situacao: "calada" });
    expect(w.modelo.pedidos).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Porta de canal
// ---------------------------------------------------------------------------------------------

describe("canal: o que a porta recusa", () => {
  it("telefone fora do prefixo do simulador, telefone inválido e texto inválido", async () => {
    const w = await montar(() => [texto("nunca")]);
    for (const extra of [
      { telefone: telefoneReal(1) },
      { telefone: "123" },
      { texto: "" },
      { texto: "a".repeat(4001) },
    ]) {
      expect(await w.enviar("oi", extra)).toEqual({
        situacao: "recusada",
        motivo: "dado_invalido",
      });
    }
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("empresa inativa ou inexistente: desligada", async () => {
    const w = await montar(() => [texto("nunca")]);
    await comoDonoAtor(a.dono, w.m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [w.m.empresa]),
    );
    expect(await w.enviar("oi")).toEqual({ situacao: "recusada", motivo: "desligada" });
    const inexistente = await w.enviar("oi", {
      empresaId: "019a0000-0000-7000-8000-000000000000" as never,
    });
    expect(inexistente).toEqual({ situacao: "recusada", motivo: "desligada" });
  });

  it("sem nome de atendente configurado: nao_configurada", async () => {
    const m = await mundoSecretaria(a);
    const modelo = criarModeloFalso([texto("nunca")]);
    const secretaria = criarSecretaria({
      modelo,
      saida: { entregar: async () => undefined },
      config: (await montarMundoDoLaco(a, s, [], { mundo: m })).config,
      conversas: s.conversas,
      agenda: s.agenda,
      configEmpresa: {
        ...s.config,
        lerConfigSecretaria: async () => ({
          nomeAtendente: null,
          tom: "informal",
          informarPrecos: true,
          informacoesNegocio: null,
          versao: 0,
        }),
      },
    });
    const r = await secretaria.receber({
      empresaId: m.empresa,
      canal: "simulador",
      telefone: telefoneTeste(1),
      texto: "oi",
    });
    expect(r).toEqual({ situacao: "recusada", motivo: "nao_configurada" });
    expect(modelo.pedidos).toHaveLength(0);
  });

  it("limite diário do simulador", async () => {
    const w = await montar(() => [texto("a"), texto("b")], {
      env: { SECRETARIA_SIMULADOR_POR_DIA: "2" },
    });
    expect((await w.enviar("um")).situacao).toBe("respondida");
    expect((await w.enviar("dois")).situacao).toBe("respondida");
    expect(await w.enviar("três")).toEqual({ situacao: "recusada", motivo: "limite_simulador" });
    expect(w.modelo.pedidos).toHaveLength(2);
  });

  it("id externo repetido (R6) não gera outra resposta", async () => {
    const w = await montar(() => [texto("Olá!"), texto("nunca")]);
    const primeira = await w.enviar("oi", {
      canal: "whatsapp",
      telefone: telefoneReal(1),
      idExterno: "wamid.1",
    });
    expect(primeira.situacao).toBe("respondida");
    const repetida = await w.enviar("oi", {
      canal: "whatsapp",
      telefone: telefoneReal(1),
      idExterno: "wamid.1",
    });
    expect(repetida).toEqual({ situacao: "recusada", motivo: "duplicada" });
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("falha da saída (envio) não derruba o turno: a mensagem já está gravada", async () => {
    const w = await montar(() => [texto("Olá!")], {
      entregar: async () => {
        throw new Error("rede caiu: SEGREDO-DA-REDE");
      },
    });
    const r = await w.enviar("oi");
    expect(r).toMatchObject({ situacao: "respondida", respostas: ["Olá!"] });
    const conversa = await w.conversa();
    const transcricao = await s.conversas.transcricao(w.m.empresa, conversa.id);
    expect(transcricao.map((t) => t.autor)).toEqual(["cliente", "secretaria"]);
    expect(JSON.stringify(w.logs)).not.toContain("SEGREDO-DA-REDE");
  });
});

// ---------------------------------------------------------------------------------------------
// P15: fronteira e log
// ---------------------------------------------------------------------------------------------

const raiz = new URL("../", import.meta.url).pathname;

function arquivosTs(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    return statSync(caminho).isDirectory()
      ? arquivosTs(caminho)
      : caminho.endsWith(".ts")
        ? [caminho]
        : [];
  });
}

describe("P15 fronteira: o SDK e o adaptador real", () => {
  it("só modelo-anthropic.ts importa o SDK da Anthropic", () => {
    const importam = arquivosTs(join(raiz, "src")).filter((f) =>
      /(?:from|import\s*\(|require\s*\()\s*["']@anthropic-ai\/sdk/u.test(readFileSync(f, "utf8")),
    );
    expect(importam.map((f) => relative(raiz, f))).toEqual(["src/secretaria/modelo-anthropic.ts"]);
  });

  it("nenhum outro módulo da secretária importa o adaptador, só a montagem do ambiente", () => {
    const importam = arquivosTs(join(raiz, "src")).filter((f) =>
      /from\s+["'][^"']*modelo-anthropic/u.test(readFileSync(f, "utf8")),
    );
    expect(importam.map((f) => relative(raiz, f))).toEqual(["src/secretaria/canal.ts"]);
  });

  it("sem chave da API a secretária do ambiente é nula e a fábrica do adaptador nunca é chamada", () => {
    let fabricas = 0;
    const fabrica = () => {
      fabricas += 1;
      return criarModeloFalso([]);
    };
    const saida = { entregar: async () => undefined };
    for (const env of [{}, { ANTHROPIC_API_KEY: "" }, { ANTHROPIC_API_KEY: "   " }]) {
      expect(criarSecretariaDoAmbiente({ env, saida, fabricaDoModelo: fabrica })).toBeNull();
    }
    // O ambiente dos testes (vitest.config.ts) já vem sem chave.
    expect(criarSecretariaDoAmbiente({ saida, fabricaDoModelo: fabrica })).toBeNull();
    expect(fabricas).toBe(0);
  });

  it("com chave, a fábrica recebe a chave uma vez e a secretária é montada", () => {
    const recebidas: string[] = [];
    const secretaria = criarSecretariaDoAmbiente({
      env: { ANTHROPIC_API_KEY: "sk-ant-chave-de-teste" },
      saida: { entregar: async () => undefined },
      fabricaDoModelo: ({ chave }) => {
        recebidas.push(chave);
        return criarModeloFalso([]);
      },
    });
    expect(secretaria).not.toBeNull();
    expect(recebidas).toEqual(["sk-ant-chave-de-teste"]);
  });

  it("configuração inválida do ambiente falha alto, sem montar o adaptador", () => {
    let fabricas = 0;
    expect(() =>
      criarSecretariaDoAmbiente({
        env: { ANTHROPIC_API_KEY: "sk-ant-x", SECRETARIA_ESTRATEGIA: "inventada" },
        saida: { entregar: async () => undefined },
        fabricaDoModelo: () => {
          fabricas += 1;
          return criarModeloFalso([]);
        },
      }),
    ).toThrow();
    expect(fabricas).toBe(0);
  });
});

describe("P15 log: nenhum texto de conversa, entrada de ferramenta ou bloco do modelo", () => {
  const CANARIOS = [
    "CANARIO-CLIENTE-123",
    "CANARIO-NOME-456",
    "CANARIO-MODELO-789",
    "CANARIO-PENSAMENTO-000",
  ];

  it("em todos os caminhos (barrada, recusa de ferramenta, erro do modelo) o log leva só ids e códigos", async () => {
    const w = await montar((m) => [
      // Erro do modelo no Haiku (log de aviso) e depois o Sonnet segue.
      erroDoModelo("indisponivel", 529),
      // Uma ferramenta com entrada que falha e carrega canário.
      ferramenta("propor_agendamento", {
        servico_id: m.servico,
        profissional_id: m.profissional,
        inicio: "CANARIO-NOME-456",
        nome_cliente: "CANARIO-NOME-456",
      }),
      // Resposta barrada, com canário no texto do modelo.
      texto("Custa R$ 99,00. CANARIO-MODELO-789"),
      texto("O corte custa R$ 50,00."),
    ]);
    const r = await w.enviar("meu segredo é CANARIO-CLIENTE-123");
    expect(r.situacao).toBe("respondida");
    expect(w.logs.length).toBeGreaterThan(0);
    const log = JSON.stringify(w.logs);
    for (const c of CANARIOS) {
      expect(log, c).not.toContain(c);
    }
    const permitidas = new Set([
      "empresaId",
      "conversaId",
      "modelo",
      "codigo",
      "tipo",
      "motivo",
      "tentativa",
      "ferramenta",
    ]);
    for (const linha of w.logs) {
      for (const [chave, valor] of Object.entries(linha.campos)) {
        expect(permitidas.has(chave), chave).toBe(true);
        expect(["string", "number", "boolean"]).toContain(typeof valor);
      }
    }
  });

  it("a falha de ferramenta registra só tipo e código (nunca a mensagem do erro)", async () => {
    const m = await mundoSecretaria(a);
    let falhas = 0;
    const quebrada = {
      ...s.agenda,
      servicosDaSecretaria: async (ctx: Parameters<typeof s.agenda.servicosDaSecretaria>[0]) => {
        // Só a primeira consulta (a da ferramenta) falha; a das guardas funciona.
        if (falhas === 0) {
          falhas += 1;
          throw new ErroSecretaria("erro_interno", {
            cause: new Error("CANARIO-CLIENTE-123 detalhe interno"),
          });
        }
        return s.agenda.servicosDaSecretaria(ctx);
      },
    };
    const w = await montarMundoDoLaco(
      a,
      s,
      [ferramenta("ver_servicos"), texto("Não consegui consultar.")],
      {
        mundo: m,
      },
    );
    const secretaria = criarSecretaria({
      modelo: w.modelo,
      saida: { entregar: async () => undefined },
      config: w.config,
      conversas: s.conversas,
      agenda: quebrada,
      configEmpresa: s.config,
      log: {
        info: (campos, msg) => void w.logs.push({ nivel: "info", campos, msg }),
        warn: (campos, msg) => void w.logs.push({ nivel: "warn", campos, msg }),
        error: (campos, msg) => void w.logs.push({ nivel: "error", campos, msg }),
      },
    });
    await secretaria.receber({
      empresaId: m.empresa,
      canal: "simulador",
      telefone: telefoneTeste(1),
      texto: "quais serviços?",
    });
    const erros = w.logs.filter((l) => l.msg === "ferramenta falhou");
    expect(erros).toHaveLength(1);
    expect(erros[0]?.campos).toMatchObject({
      ferramenta: "ver_servicos",
      codigo: "erro_interno",
      tipo: "ErroSecretaria",
    });
    expect(JSON.stringify(w.logs)).not.toContain("CANARIO");
  });
});
