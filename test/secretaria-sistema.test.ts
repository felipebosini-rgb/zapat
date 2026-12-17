import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { AVISO_AO_MODELO } from "../src/secretaria/guardas-saida.ts";
import type { MensagemModelo, PedidoModelo } from "../src/secretaria/modelo.ts";
import { criarModeloAnthropic, montarPedidoAnthropic } from "../src/secretaria/modelo-anthropic.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { criarFetchFalso, mensagemDaApi } from "./ajudantes/fetch-anthropic.ts";
import { type MundoDoLaco, montarMundoDoLaco } from "./ajudantes/laco.ts";
import { ferramenta, type Passo, texto, violacaoDeSystem } from "./ajudantes/modelo-falso.ts";
import {
  abrirConversa,
  mundoSecretaria,
  type Secretaria,
  secretariaDe,
  vezDe,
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

const MENSAGEM_FIXA_INFORMAL =
  "Vou chamar o responsável para continuar com você, tá? Ele te responde por aqui em breve.";

async function montar(
  roteiro: readonly Passo[],
  o: Parameters<typeof montarMundoDoLaco>[3] = {},
): Promise<MundoDoLaco> {
  return montarMundoDoLaco(a, s, roteiro, { ...o, mundo: await mundoSecretaria(a) });
}

const papeis = (mensagens: readonly MensagemModelo[]): string[] => mensagens.map((m) => m.papel);
const textoDe = (m: MensagemModelo | undefined): string => String(m?.blocos[0]?.text);

// ---------------------------------------------------------------------------------------------
// Banco: o CHECK do papel
// ---------------------------------------------------------------------------------------------

describe("SIS1 banco: o histórico aceita o papel system", () => {
  const cifrado = Buffer.concat([Buffer.from([1]), Buffer.alloc(49, 5)]);

  async function inserirPapel(empresa: string, conversa: string, seq: number, papel: string) {
    return comoDonoAtor(a.dono, empresa as never, ATOR_SECRETARIA, (c) =>
      c.query(
        `INSERT INTO public.historico_modelo (empresa_id, conversa_id, seq, papel, blocos)
         VALUES ($1, $2, $3, $4, $5)`,
        [empresa, conversa, seq, papel, cifrado],
      ),
    );
  }

  it("o CHECK aceita user, assistant e system e recusa qualquer outro valor", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    await inserirPapel(m.empresa, conv.id, 1, "user");
    await inserirPapel(m.empresa, conv.id, 2, "assistant");
    await inserirPapel(m.empresa, conv.id, 3, "system");
    for (const [i, invalido] of ["tool", "SYSTEM", "", "developer"].entries()) {
      const e = await erroDe(inserirPapel(m.empresa, conv.id, 10 + i, invalido));
      expect([e.code, e.constraint], invalido).toEqual(["23514", "historico_modelo_papel_valido"]);
    }
  });

  it("a camada TS grava e lê o papel system, e recusa papel desconhecido sem gravar", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const vez = await vezDe(s, conv);
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }]);
    await s.conversas.anexarHistorico(vez, "system", [{ type: "text", text: "aviso" }]);
    await expect(
      s.conversas.anexarHistorico(vez, "tool" as "user", [{ type: "text", text: "x" }]),
    ).rejects.toMatchObject({ codigo: "dado_invalido" });
    expect(await s.conversas.lerHistorico(m.empresa, conv.id)).toEqual([
      { seq: 1, papel: "user", blocos: [{ type: "text", text: "oi" }] },
      { seq: 2, papel: "system", blocos: [{ type: "text", text: "aviso" }] },
    ]);
  });

  it("o histórico continua só crescendo: sem UPDATE nem DELETE para o app, e a linha system não muda", async () => {
    const m = await mundoSecretaria(a);
    const conv = await abrirConversa(s, m.empresa);
    const vez = await vezDe(s, conv);
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }]);
    await s.conversas.anexarHistorico(vez, "system", [{ type: "text", text: "aviso" }]);
    const { rows } = await a.dono.query<{ c: string; p: boolean }>(
      `SELECT privilege_type AS c, true AS p FROM information_schema.role_table_grants
        WHERE grantee = 'zapat_app' AND table_schema = 'public' AND table_name = 'historico_modelo'
        ORDER BY privilege_type`,
    );
    expect(rows.map((r) => r.c)).toEqual(["INSERT", "SELECT"]);
    const alterar = await erroDe(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query("UPDATE public.historico_modelo SET papel = 'user' WHERE papel = 'system'"),
        { atorId: ATOR_SECRETARIA },
      ),
    );
    expect(alterar.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------------------------
// As regras da API conferidas pelo modelo falso
// ---------------------------------------------------------------------------------------------

describe("SIS2 posição válida da mensagem de sistema (regras da API)", () => {
  const u = (t = "oi"): MensagemModelo => ({ papel: "user", blocos: [{ type: "text", text: t }] });
  const as = (t = "ola"): MensagemModelo => ({
    papel: "assistant",
    blocos: [{ type: "text", text: t }],
  });
  const sy = (t = "aviso"): MensagemModelo => ({
    papel: "system",
    blocos: [{ type: "text", text: t }],
  });

  it("aceita system depois de user, no fim ou seguida de assistant", () => {
    expect(violacaoDeSystem([u(), sy()])).toBeNull();
    expect(violacaoDeSystem([u(), sy(), as()])).toBeNull();
    expect(violacaoDeSystem([u(), as(), u(), sy(), as(), u()])).toBeNull();
    expect(violacaoDeSystem([u(), as()])).toBeNull();
  });

  it("recusa system no início, depois de assistant, seguida de user ou com conteúdo que não é texto", () => {
    expect(violacaoDeSystem([sy(), u()])).not.toBeNull();
    expect(violacaoDeSystem([u(), as(), sy()])).not.toBeNull();
    expect(violacaoDeSystem([u(), sy(), u()])).not.toBeNull();
    expect(violacaoDeSystem([u(), sy(), sy()])).not.toBeNull();
    expect(
      violacaoDeSystem([u(), { papel: "system", blocos: [{ type: "tool_use", id: "x" }] }]),
    ).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// O laço
// ---------------------------------------------------------------------------------------------

describe("SIS3 laço: o aviso das guardas é uma mensagem de sistema (padrão)", () => {
  it("barrada: a chamada seguinte recebe [..., user, system], sem a resposta barrada", async () => {
    const w = await montar([
      texto("O corte sai por R$ 40,00 hoje."),
      texto("O corte custa R$ 50,00."),
    ]);
    const r = await w.enviar("quanto é o corte?");
    expect(r).toMatchObject({ respostas: ["O corte custa R$ 50,00."] });
    expect(w.modelo.pedidos).toHaveLength(2);
    const segunda = w.modelo.pedidos[1]?.mensagens ?? [];
    expect(papeis(segunda)).toEqual(["user", "system"]);
    expect(JSON.stringify(segunda)).not.toContain("40,00");
    // O texto é o aviso, sem o prefixo do PR B.
    expect(textoDe(segunda.at(-1))).toMatch(/valor em dinheiro/u);
    expect(textoDe(segunda.at(-1))).not.toContain("[aviso do sistema]");
    expect(segunda.at(-1)?.blocos).toEqual([
      { type: "text", text: AVISO_AO_MODELO.valor_fora_da_tabela },
    ]);
  });

  it("a posição é válida (o modelo falso recusaria como a API) e o aviso volta em toda chamada seguinte", async () => {
    const w = await montar([
      texto("Faço 10% de desconto."),
      ferramenta("ver_servicos"),
      texto("O preço é o da tabela: R$ 50,00."),
    ]);
    const r = await w.enviar("tem desconto?");
    expect(r).toMatchObject({ respostas: ["O preço é o da tabela: R$ 50,00."] });
    for (const p of w.modelo.pedidos) {
      expect(violacaoDeSystem(p.mensagens)).toBeNull();
    }
    expect(papeis(w.modelo.pedidos[2]?.mensagens ?? [])).toEqual([
      "user",
      "system",
      "assistant",
      "user",
    ]);
  });

  it("o histórico gravado só cresce: user, system e a resposta corrigida, sem a barrada", async () => {
    const w = await montar([texto("Por R$ 40,00."), texto("Custa R$ 50,00.")]);
    await w.enviar("quanto é o corte?");
    const conversa = await w.conversa();
    const h = await s.conversas.lerHistorico(w.m.empresa, conversa.id);
    expect(h.map((x) => x.papel)).toEqual(["user", "system", "assistant"]);
    expect(JSON.stringify(h)).not.toContain("40,00");
    expect(h[2]?.blocos).toEqual([{ type: "text", text: "Custa R$ 50,00." }]);
    // O que a chamada 2 recebeu é exatamente o que ficou gravado antes da resposta.
    expect(
      w.modelo.pedidos[1]?.mensagens.map((m) => ({ papel: m.papel, blocos: m.blocos })),
    ).toEqual(h.slice(0, 2).map((x) => ({ papel: x.papel, blocos: x.blocos })));
  });

  it("barrada duas vezes chama o dono, o cliente recebe a mensagem fixa e o histórico fecha com ela", async () => {
    const w = await montar([texto("Por R$ 40,00."), texto("Faço por R$ 45,00.")]);
    const r = await w.enviar("quanto é o corte?");
    expect(r).toMatchObject({ situacao: "respondida", respostas: [MENSAGEM_FIXA_INFORMAL] });
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(papeis(w.modelo.pedidos[1]?.mensagens ?? [])).toEqual(["user", "system"]);
    const conversa = await w.conversa();
    expect(conversa.estado).toBe("precisa_do_dono");
    expect(conversa.motivoDono).toBe("nao_sei_responder");
    const h = await s.conversas.lerHistorico(w.m.empresa, conversa.id);
    expect(h.map((x) => x.papel)).toEqual(["user", "system", "assistant"]);
    expect(h[2]?.blocos).toEqual([{ type: "text", text: MENSAGEM_FIXA_INFORMAL }]);
    expect(JSON.stringify(h)).not.toContain("45,00");
  });

  it("depois de o dono liberar, a próxima mensagem não deixa system seguida de user", async () => {
    const w = await montar([
      texto("Por R$ 40,00."),
      texto("Faço por R$ 45,00."),
      texto("O corte custa R$ 50,00."),
    ]);
    await w.enviar("quanto é o corte?");
    const conversa = await w.conversa();
    expect(await s.conversas.liberarConversa(w.m.empresa, conversa.id, a.ator)).toBe(true);
    const r = await w.enviar("e agora?");
    expect(r).toMatchObject({ respostas: ["O corte custa R$ 50,00."] });
    const terceira = w.modelo.pedidos[2]?.mensagens ?? [];
    expect(violacaoDeSystem(terceira)).toBeNull();
    expect(papeis(terceira)).toEqual(["user", "system", "assistant", "user"]);
  });

  it("aviso que ficou por último (turno interrompido) é fechado antes da mensagem nova", async () => {
    const w = await montar([texto("Oi!"), texto("Pronto.")]);
    await w.enviar("bom dia");
    const conversa = await w.conversa();
    // Simula um turno que acabou depois de gravar o aviso (processo caiu na segunda tentativa).
    const vez = await s.conversas.pegarVez(w.m.empresa, conversa.id);
    if (vez === null) {
      throw new Error("sem vez");
    }
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "pergunta" }]);
    await s.conversas.anexarHistorico(vez, "system", [{ type: "text", text: "aviso" }]);
    await s.conversas.soltarVez(vez);
    await w.enviar("alô?");
    const segunda = w.modelo.pedidos[1]?.mensagens ?? [];
    expect(violacaoDeSystem(segunda)).toBeNull();
    expect(papeis(segunda).slice(-4)).toEqual(["user", "system", "assistant", "user"]);
  });

  it("sem barrada, cada chamada começa exatamente com a anterior (só cresce)", async () => {
    const w = await montar([ferramenta("ver_servicos"), ferramenta("ver_servicos"), texto("Oi!")]);
    await w.enviar("oi");
    const [p0, p1, p2] = w.modelo.pedidos;
    for (const [antes, depois] of [
      [p0, p1],
      [p1, p2],
    ] as const) {
      const a0 = antes?.mensagens ?? [];
      expect(JSON.stringify((depois?.mensagens ?? []).slice(0, a0.length))).toBe(
        JSON.stringify(a0),
      );
      expect(depois?.mensagens.length).toBeGreaterThan(a0.length);
    }
    expect(w.modelo.pedidos.some((p) => papeis(p.mensagens).includes("system"))).toBe(false);
  });

  it("com barrada, a chamada seguinte começa com a anterior e só acrescenta o aviso", async () => {
    const w = await montar([texto("Por R$ 40,00."), texto("Custa R$ 50,00.")]);
    await w.enviar("quanto é o corte?");
    const [p0, p1] = w.modelo.pedidos;
    const antes = p0?.mensagens ?? [];
    expect(JSON.stringify((p1?.mensagens ?? []).slice(0, antes.length))).toBe(
      JSON.stringify(antes),
    );
    expect(papeis((p1?.mensagens ?? []).slice(antes.length))).toEqual(["system"]);
  });
});

describe("SIS4 laço: o aviso como user (comparação da suíte)", () => {
  it("avisoDasGuardas 'user' mantém o comportamento do PR B", async () => {
    const w = await montar([texto("Por R$ 40,00 hoje."), texto("Custa R$ 50,00.")], {
      avisoDasGuardas: "user",
    });
    await w.enviar("quanto é o corte?");
    const segunda = w.modelo.pedidos[1]?.mensagens ?? [];
    expect(papeis(segunda)).toEqual(["user", "assistant", "user"]);
    expect(textoDe(segunda.at(-1))).toMatch(/^\[aviso do sistema\] .*valor em dinheiro/u);
    expect(JSON.stringify(segunda[1])).toContain("40,00");
  });
});

// ---------------------------------------------------------------------------------------------
// O adaptador
// ---------------------------------------------------------------------------------------------

describe("SIS5 adaptador: o corpo leva role system", () => {
  const pedido: PedidoModelo = {
    modelo: "claude-haiku-5-5",
    sistema: [{ texto: "FIXA", cache: true }],
    ferramentas: [],
    mensagens: [
      { papel: "user", blocos: [{ type: "text", text: "quanto é?" }] },
      { papel: "system", blocos: [{ type: "text", text: "Reescreva a resposta." }] },
    ],
    esforco: "medium",
    maxTokens: 4096,
  };

  it("montarPedidoAnthropic manda {role: 'system', content: <texto>} e deixa as demais como estão", () => {
    const { corpo } = montarPedidoAnthropic(pedido);
    expect(corpo.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "quanto é?" }] },
      { role: "system", content: "Reescreva a resposta." },
    ]);
    expect(JSON.stringify(corpo.messages)).not.toContain("clear_at");
  });

  it("o corpo enviado pelo fetch falso leva role system, sem beta para isso", async () => {
    const f = criarFetchFalso([{ status: 200, corpo: mensagemDaApi() }]);
    const modelo = criarModeloAnthropic({
      chave: "sk-ant-teste-123456",
      fetch: f.fetch,
      maxRetries: 0,
    });
    await modelo.responder({ ...pedido, modelo: "claude-haiku-5-5" });
    const enviado = f.pedidos[0]?.corpo as { messages: Array<{ role: string; content: unknown }> };
    expect(enviado.messages.map((m) => m.role)).toEqual(["user", "system"]);
    expect(enviado.messages[1]?.content).toBe("Reescreva a resposta.");
    // Haiku sem raciocínio descartável: nenhum cabeçalho beta é preciso por causa do system.
    expect(f.pedidos[0]?.cabecalhos["anthropic-beta"]).toBeUndefined();
  });

  it("junta só os blocos de texto do aviso (a API só aceita texto)", () => {
    const { corpo } = montarPedidoAnthropic({
      ...pedido,
      mensagens: [
        { papel: "user", blocos: [{ type: "text", text: "oi" }] },
        {
          papel: "system",
          blocos: [
            { type: "text", text: "um" },
            { type: "text", text: "dois" },
          ],
        },
      ],
    });
    expect(corpo.messages?.[1]).toEqual({ role: "system", content: "um\ndois" });
  });
});
