import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroModoDono } from "../src/dominio/modo-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  ctxDono,
  deslocarJanelaDono,
  lerComoConta,
  type MundoDono,
  mundoDono,
  semearConta,
  telefonePessoal,
} from "./ajudantes/modo-dono.ts";
import {
  CONTEXTO_TESTE,
  MODELO_HAIKU,
  MODELO_SONNET,
  VERSAO_PROMPT_TESTE,
} from "./ajudantes/secretaria.ts";

/** Fatia 2.1b, conversas do dono: DA10 a DA14. */

let a: Ambiente;
let w: MundoDono;
let b: MundoDono;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  w = await mundoDono(a, { nome: "Salão A" });
  b = await mundoDono(a, { nome: "Salão B" });
});

const CHAMADA = {
  modelo: MODELO_HAIKU,
  esforco: "low",
  motivo: "padrao",
  motivoSubida: null,
  uso: { entrada: 1000, saida: 200, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
  custoNanoUsd: 1001n,
  cambioCentavosPorDolar: 500,
  stopReason: "end_turn",
  erro: null,
  duracaoMs: 800,
} as const;

// ---------------------------------------------------------------------------------------------
// DA10. abrir
// ---------------------------------------------------------------------------------------------

describe("DA10. abrir ou achar a conversa do dono", () => {
  it("abre uma vez e acha a mesma na janela de 24 horas; o contexto fica congelado", async () => {
    const c1 = await abrirConversaDono(w, { contexto: "Primeiro contexto" });
    const r2 = await w.m.conversas.abrirOuAcharConversaDono({
      empresaId: w.empresa,
      contaId: w.conta,
      canal: "simulador",
      modeloInicial: MODELO_SONNET,
      contextoEmpresa: "Contexto novo",
      versaoPrompt: "v2",
    });
    expect(r2).toMatchObject({ ok: true, criada: false });
    if (!r2.ok) {
      throw new Error("esperava ok");
    }
    expect(r2.conversa.id).toBe(c1.id);
    expect(r2.conversa.contextoEmpresa).toBe("Primeiro contexto");
    expect(r2.conversa.modeloAtual).toBe(MODELO_HAIKU);
    expect(c1.janelaFim.getTime() - c1.abertaEm.getTime()).toBe(24 * 3_600_000);
  });

  it("duas primeiras mensagens simultâneas dão uma conversa só", async () => {
    const abrir = () =>
      w.m.conversas.abrirOuAcharConversaDono({
        empresaId: w.empresa,
        contaId: w.conta,
        canal: "simulador",
        modeloInicial: MODELO_HAIKU,
        contextoEmpresa: CONTEXTO_TESTE,
        versaoPrompt: VERSAO_PROMPT_TESTE,
      });
    const rs = await Promise.all(Array.from({ length: 6 }, abrir));
    const ok = rs.flatMap((r) => (r.ok ? [r] : []));
    expect(ok).toHaveLength(6);
    expect(new Set(ok.map((r) => r.conversa.id)).size).toBe(1);
    expect(ok.filter((r) => r.criada)).toHaveLength(1);
    const n = await lerComoConta(
      a,
      w.empresa,
      w.conta,
      "SELECT count(*)::int AS n FROM public.conversas_dono",
    );
    expect(n[0]?.n).toBe(1);
  });

  it("depois das 24 horas abre outra conversa, com o histórico novo", async () => {
    const velha = await abrirConversaDono(w);
    await deslocarJanelaDono(a, w.empresa, w.conta, velha.id, 25);
    const nova = await abrirConversaDono(w);
    expect(nova.id).not.toBe(velha.id);
  });

  it("o simulador e o WhatsApp são conversas separadas da mesma pessoa", async () => {
    const sim = await abrirConversaDono(w, { canal: "simulador" });
    const zap = await abrirConversaDono(w, { canal: "whatsapp", telefone: telefonePessoal(1) });
    expect(zap.id).not.toBe(sim.id);
    expect(zap.telefoneIndice).toHaveLength(32);
    expect(sim.telefoneIndice).toBeNull();
  });

  it("o dono abre em qualquer canal, o administrador só no simulador, funcionário e dono de outra empresa nunca", async () => {
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    await abrirConversaDono(w, { conta: admin, canal: "simulador" });
    const tentar = (conta: typeof admin, canal: "simulador" | "whatsapp") =>
      abrirConversaDono(w, { conta, canal, telefone: telefonePessoal(2) });
    await expect(tentar(admin, "whatsapp")).rejects.toThrow("sem_permissao");
    const funcionario = await semearConta(a, w.empresa, { papel: "funcionario" });
    await expect(tentar(funcionario, "simulador")).rejects.toThrow("sem_permissao");
    await expect(tentar(funcionario, "whatsapp")).rejects.toThrow("sem_permissao");
    await expect(tentar(b.conta, "simulador")).rejects.toThrow("sem_permissao");
    const inativa = await semearConta(a, w.empresa, { ativo: false });
    await expect(tentar(inativa, "simulador")).rejects.toThrow("sem_permissao");
  });

  it("dados inválidos: telefone no simulador, WhatsApp sem telefone, texto vazio, modelo vazio", async () => {
    const base = {
      empresaId: w.empresa,
      contaId: w.conta,
      modeloInicial: MODELO_HAIKU,
      contextoEmpresa: CONTEXTO_TESTE,
      versaoPrompt: VERSAO_PROMPT_TESTE,
    };
    const { conversas } = w.m;
    expect(
      await conversas.abrirOuAcharConversaDono({
        ...base,
        canal: "simulador",
        telefoneIndice: Buffer.alloc(32),
      }),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await conversas.abrirOuAcharConversaDono({ ...base, canal: "whatsapp" })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(
      await conversas.abrirOuAcharConversaDono({
        ...base,
        canal: "whatsapp",
        telefoneIndice: Buffer.alloc(5),
      }),
    ).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(
      await conversas.abrirOuAcharConversaDono({
        ...base,
        canal: "simulador",
        contextoEmpresa: "  ",
      }),
    ).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(
      await conversas.abrirOuAcharConversaDono({ ...base, canal: "simulador", modeloInicial: "" }),
    ).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await conversas.abrirOuAcharConversaDono({ ...base, canal: "outro" as never })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
  });

  it("a conversa do dono nunca toca a tabela das conversas dos clientes (R11): não conta na cota", async () => {
    await abrirConversaDono(w);
    await abrirConversaDono(w, { canal: "whatsapp" });
    const n = await lerComoConta(
      a,
      w.empresa,
      w.conta,
      "SELECT count(*)::int AS n FROM public.conversas",
    );
    expect(n[0]?.n).toBe(0);
  });

  it("lerConversaDono não enxerga conversa de outra empresa nem id inválido", async () => {
    const c = await abrirConversaDono(w);
    expect(await w.m.conversas.lerConversaDono(w.empresa, c.id)).toMatchObject({ id: c.id });
    expect(await b.m.conversas.lerConversaDono(b.empresa, c.id)).toBeNull();
    expect(await w.m.conversas.lerConversaDono(w.empresa, "não é uuid")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// DA11. vez do turno
// ---------------------------------------------------------------------------------------------

describe("DA11. a vez do turno (3 minutos)", () => {
  it("só um processo ganha a vez; soltar devolve; solta só a sua", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const vez = await w.m.conversas.pegarVez(ctx);
    expect(vez).not.toBeNull();
    expect(await w.m.conversas.pegarVez(ctx)).toBeNull();
    if (vez === null) {
      return;
    }
    expect(await w.m.conversas.soltarVez({ ...vez, turnoId: crypto.randomUUID() })).toBe(false);
    expect(await w.m.conversas.soltarVez(vez)).toBe(true);
    expect(await w.m.conversas.soltarVez(vez)).toBe(false);
    expect(await w.m.conversas.pegarVez(ctx)).not.toBeNull();
  });

  it("em disputa simultânea, exatamente um ganha", async () => {
    const c = await abrirConversaDono(w);
    const rs = await Promise.all(
      Array.from({ length: 6 }, () => w.m.conversas.pegarVez(ctxDono(c))),
    );
    expect(rs.filter((r) => r !== null)).toHaveLength(1);
  });

  it("a vez expira em 3 minutos: depois disso outro a toma e o antigo perde (vez_perdida)", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const velha = await w.m.conversas.pegarVez(ctx);
    if (velha === null) {
      throw new Error("sem vez");
    }
    await comoDonoAtor(a.dono, w.empresa, w.conta, (cl) =>
      cl.query(
        "UPDATE public.conversas_dono SET turno_desde = turno_desde - interval '4 minutes' WHERE id = $1",
        [c.id],
      ),
    );
    await expect(w.m.conversas.gravarMensagemSecretaria(velha, "oi")).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    const nova = await w.m.conversas.pegarVez(ctx);
    expect(nova).not.toBeNull();
    expect(nova?.turnoId).not.toBe(velha.turnoId);
  });

  it("sem a vez nada é gravado: mensagem da secretária, histórico, chamada, teto, modelo e contadores", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.soltarVez(vez);
    const m = w.m.conversas;
    const perdida = { codigo: "vez_perdida" };
    await expect(m.gravarMensagemSecretaria(vez, "oi")).rejects.toMatchObject(perdida);
    await expect(
      m.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }]),
    ).rejects.toMatchObject(perdida);
    await expect(m.registrarChamada(vez, CHAMADA)).rejects.toMatchObject(perdida);
    await expect(m.marcarTeto(vez)).rejects.toMatchObject(perdida);
    await expect(m.subirModelo(vez, MODELO_SONNET, "pedir_reforco")).rejects.toMatchObject(perdida);
    await expect(m.atualizarContadores(vez, { maisMensagensDono: 1 })).rejects.toMatchObject(
      perdida,
    );
    await expect(m.marcarProcessadas(vez, [])).rejects.toMatchObject(perdida);
  });

  it("a vez é da pessoa da conversa: outra conta não a pega", async () => {
    const c = await abrirConversaDono(w);
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    expect(await w.m.conversas.pegarVez({ ...ctxDono(c), contaId: admin })).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// DA12. mensagens, pendentes e histórico
// ---------------------------------------------------------------------------------------------

describe("DA12. mensagens, pendentes e histórico", () => {
  it("o seq não tem buraco nem repetição, mesmo com gravações simultâneas", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const rs = await Promise.all(
      Array.from({ length: 12 }, (_, i) => w.m.conversas.gravarMensagemDono(ctx, `mensagem ${i}`)),
    );
    const seqs = rs.flatMap((r) => (r.ok ? [r.seq] : [])).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it("o id externo repetido é duplicada (R6) e a mensagem não se perde nem se duplica", async () => {
    const c = await abrirConversaDono(w, { canal: "whatsapp" });
    const ctx = ctxDono(c);
    expect(await w.m.conversas.gravarMensagemDono(ctx, "oi", "wamid.1")).toMatchObject({
      ok: true,
      seq: 1,
    });
    expect(await w.m.conversas.gravarMensagemDono(ctx, "oi", "wamid.1")).toEqual({
      ok: false,
      motivo: "duplicada",
    });
    expect(await w.m.conversas.gravarMensagemDono(ctx, "outra", "wamid.2")).toMatchObject({
      ok: true,
      seq: 2,
    });
    expect((await w.m.conversas.estruturaDasMensagens(ctx)).map((m) => m.seq)).toEqual([1, 2]);
  });

  it("dado inválido: texto vazio, grande demais, conversa de outra pessoa ou de outra empresa", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const r = w.m.conversas;
    expect(await r.gravarMensagemDono(ctx, "   ")).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await r.gravarMensagemDono(ctx, "x".repeat(4001))).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await r.gravarMensagemDono(ctx, "x".repeat(4000))).toMatchObject({ ok: true });
    const admin = await semearConta(a, w.empresa, { papel: "admin_axiordos" });
    expect(await r.gravarMensagemDono({ ...ctx, contaId: admin }, "oi")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(
      await b.m.conversas.gravarMensagemDono(
        { ...ctx, empresaId: b.empresa, contaId: b.conta },
        "oi",
      ),
    ).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
  });

  it("com a janela vencida a mensagem é recusada como encerrada", async () => {
    const c = await abrirConversaDono(w);
    await deslocarJanelaDono(a, w.empresa, w.conta, c.id, 25);
    expect(await w.m.conversas.gravarMensagemDono(ctxDono(c), "oi")).toEqual({
      ok: false,
      motivo: "encerrada",
    });
  });

  it("pendentes em ordem; marcar tratadas só com a vez e uma vez; a estrutura mostra autor e tratadas", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const m1 = await w.m.conversas.gravarMensagemDono(ctx, "primeira");
    const m2 = await w.m.conversas.gravarMensagemDono(ctx, "segunda");
    if (!m1.ok || !m2.ok) {
      throw new Error("mensagens");
    }
    expect((await w.m.conversas.pendentesDoDono(ctx)).map((m) => m.texto)).toEqual([
      "primeira",
      "segunda",
    ]);
    const vez = await w.m.conversas.pegarVez(ctx);
    if (vez === null) {
      throw new Error("sem vez");
    }
    expect(await w.m.conversas.marcarProcessadas(vez, [m1.id])).toBe(1);
    expect(await w.m.conversas.marcarProcessadas(vez, [m1.id])).toBe(0);
    const resposta = await w.m.conversas.gravarMensagemSecretaria(vez, "resposta");
    expect(resposta.seq).toBe(3);
    expect((await w.m.conversas.pendentesDoDono(ctx)).map((m) => m.texto)).toEqual(["segunda"]);
    expect(await w.m.conversas.estruturaDasMensagens(ctx)).toMatchObject([
      { seq: 1, autor: "dono", processada: true },
      { seq: 2, autor: "dono", processada: false },
      { seq: 3, autor: "secretaria", processada: false },
    ]);
    expect((await w.m.conversas.transcricao(ctx)).map((m) => [m.autor, m.texto])).toEqual([
      ["dono", "primeira"],
      ["dono", "segunda"],
      ["secretaria", "resposta"],
    ]);
  });

  it("o histórico só cresce, na ordem, com os blocos exatamente como foram anexados", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    const vez = await w.m.conversas.pegarVez(ctx);
    if (vez === null) {
      throw new Error("sem vez");
    }
    const blocos = [{ type: "text", text: "Qual a minha agenda de sexta?" }];
    const usos = [{ type: "tool_use", id: "t1", name: "ver_agenda", input: { dia: "2027-01-08" } }];
    expect(await w.m.conversas.anexarHistorico(vez, "user", blocos)).toEqual({ seq: 1 });
    expect(await w.m.conversas.anexarHistorico(vez, "assistant", usos)).toEqual({ seq: 2 });
    expect(await w.m.conversas.lerHistorico(ctx)).toEqual([
      { seq: 1, papel: "user", blocos },
      { seq: 2, papel: "assistant", blocos: usos },
    ]);
    await expect(w.m.conversas.anexarHistorico(vez, "user", [])).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    await expect(w.m.conversas.anexarHistorico(vez, "tool" as never, blocos)).rejects.toMatchObject(
      {
        codigo: "dado_invalido",
      },
    );
  });
});

// ---------------------------------------------------------------------------------------------
// DA13. custo, alerta, teto e modelo (R13)
// ---------------------------------------------------------------------------------------------

describe("DA13. custo em inteiros, alerta e teto", () => {
  it("soma o custo em nano-dólar e microcentavos, arredondando para cima, e lista as chamadas", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    const t1 = await w.m.conversas.registrarChamada(vez, CHAMADA);
    expect(t1).toEqual({ custoNanoUsd: 1001n, custoMicrocentavos: 501n, alertaCruzado: false });
    const t2 = await w.m.conversas.registrarChamada(vez, CHAMADA);
    expect(t2).toMatchObject({ custoNanoUsd: 2002n, custoMicrocentavos: 1002n });
    const custo = await w.m.conversas.custoDaConversaDono(w.empresa, c.id);
    expect(custo).toMatchObject({ custoNanoUsd: 2002n, custoMicrocentavos: 1002n });
    expect(custo?.chamadas).toHaveLength(2);
    const lida = await w.m.conversas.lerConversaDono(w.empresa, c.id);
    expect(typeof lida?.custoNanoUsd).toBe("bigint");
    expect(lida?.custoMicrocentavos).toBe(1002n);
  });

  it("o alerta cruza uma vez só", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    expect((await w.m.conversas.registrarChamada(vez, CHAMADA, 1000n)).alertaCruzado).toBe(false);
    expect((await w.m.conversas.registrarChamada(vez, CHAMADA, 1000n)).alertaCruzado).toBe(true);
    expect((await w.m.conversas.registrarChamada(vez, CHAMADA, 1000n)).alertaCruzado).toBe(false);
    expect((await w.m.conversas.lerConversaDono(w.empresa, c.id))?.alertaCustoEm).toBeInstanceOf(
      Date,
    );
  });

  it("a chamada tardia soma o custo mesmo sem a vez, sem alerta e sem texto", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.soltarVez(vez);
    const t = await w.m.conversas.registrarChamadaTardia(vez, CHAMADA);
    expect(t).toEqual({ custoNanoUsd: 1001n, custoMicrocentavos: 501n, alertaCruzado: false });
  });

  it("chamada inválida é recusada (custo negativo, câmbio zero, erro com texto livre)", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    const r = w.m.conversas;
    await expect(r.registrarChamada(vez, { ...CHAMADA, custoNanoUsd: -1n })).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    await expect(
      r.registrarChamada(vez, { ...CHAMADA, cambioCentavosPorDolar: 0 }),
    ).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    await expect(
      r.registrarChamada(vez, { ...CHAMADA, erro: "Erro: a chave sk-123 falhou" }),
    ).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    await expect(
      r.registrarChamada(vez, { ...CHAMADA, uso: { ...CHAMADA.uso, entrada: 1.5 } }),
    ).rejects.toMatchObject({ codigo: "dado_invalido" });
  });

  it("o teto é marcado uma vez", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    expect(await w.m.conversas.marcarTeto(vez)).toBe(true);
    expect(await w.m.conversas.marcarTeto(vez)).toBe(false);
    expect((await w.m.conversas.lerConversaDono(w.empresa, c.id))?.tetoEm).toBeInstanceOf(Date);
  });

  it("o modelo sobe uma vez e não desce; o mesmo modelo não conta como subida", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    expect(await w.m.conversas.subirModelo(vez, MODELO_HAIKU, "pedir_reforco")).toBe(false);
    expect(await w.m.conversas.subirModelo(vez, MODELO_SONNET, "pedir_reforco")).toBe(true);
    expect(await w.m.conversas.subirModelo(vez, "outro-modelo", "erro_modelo")).toBe(false);
    expect(await w.m.conversas.lerConversaDono(w.empresa, c.id)).toMatchObject({
      modeloAtual: MODELO_SONNET,
      motivoSubida: "pedir_reforco",
    });
    await expect(
      w.m.conversas.subirModelo(vez, "x", "motivo_inventado" as never),
    ).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
  });

  it("os contadores somam e substituem como a secretária, com inteiros", async () => {
    const c = await abrirConversaDono(w);
    const vez = await w.m.conversas.pegarVez(ctxDono(c));
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.atualizarContadores(vez, {
      maisMensagensDono: 2,
      recusasSeguidas: 3,
      trocasSemResolver: 1,
    });
    await w.m.conversas.atualizarContadores(vez, {
      maisMensagensDono: 1,
      maisTrocasSemResolver: 2,
    });
    expect(await w.m.conversas.lerConversaDono(w.empresa, c.id)).toMatchObject({
      mensagensDono: 3,
      recusasSeguidas: 3,
      trocasSemResolver: 3,
    });
    await expect(
      w.m.conversas.atualizarContadores(vez, { maisMensagensDono: -1 }),
    ).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// DA14. cifra e limite diário
// ---------------------------------------------------------------------------------------------

describe("DA14. cifra e mensagens do dia", () => {
  it("o texto da mensagem e os blocos do histórico ficam cifrados no banco", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    await w.m.conversas.gravarMensagemDono(ctx, "bloqueia a agenda da Maria Silva na sexta");
    const vez = await w.m.conversas.pegarVez(ctx);
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.anexarHistorico(vez, "user", [
      { type: "text", text: "Maria Silva na sexta" },
    ]);
    const msg = await lerComoConta<{ texto: Buffer }>(
      a,
      w.empresa,
      w.conta,
      "SELECT texto FROM public.mensagens_dono",
    );
    const hist = await lerComoConta<{ blocos: Buffer }>(
      a,
      w.empresa,
      w.conta,
      "SELECT blocos FROM public.historico_dono",
    );
    for (const bruto of [msg[0]?.texto, hist[0]?.blocos]) {
      expect(bruto?.[0]).toBe(1);
      expect(bruto?.toString("utf8")).not.toContain("Maria");
      expect(bruto?.toString("latin1")).not.toContain("sexta");
    }
  });

  it("decifrar com a chave de outra empresa dá dado_ilegivel, e nunca devolve texto torto", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    await w.m.conversas.gravarMensagemDono(ctx, "mensagem verdadeira");
    const vez = await w.m.conversas.pegarVez(ctx);
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "verdade" }]);
    const outra = cifradoDeTeste(b.empresa, "mensagens_dono.texto", "texto cifrado pela empresa B");
    const outraBlocos = cifradoDeTeste(
      b.empresa,
      "historico_dono.blocos",
      '[{"type":"text","text":"B"}]',
    );
    await comoDonoAtor(a.dono, w.empresa, w.conta, async (cl) => {
      await cl.query("UPDATE public.mensagens_dono SET texto = $1", [outra]);
      await cl.query("UPDATE public.historico_dono SET blocos = $1", [outraBlocos]);
    });
    await expect(w.m.conversas.pendentesDoDono(ctx)).rejects.toBeInstanceOf(ErroModoDono);
    await expect(w.m.conversas.pendentesDoDono(ctx)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    await expect(w.m.conversas.transcricao(ctx)).rejects.toMatchObject({ codigo: "dado_ilegivel" });
    await expect(w.m.conversas.lerHistorico(ctx)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
  });

  it("mensagensDoDonoHoje conta só as mensagens do dono nas conversas do simulador da empresa", async () => {
    const sim = await abrirConversaDono(w, { canal: "simulador" });
    const zap = await abrirConversaDono(w, { canal: "whatsapp" });
    const outra = await abrirConversaDono(b, { canal: "simulador" });
    for (const [c, m] of [
      [sim, w],
      [sim, w],
      [zap, w],
      [outra, b],
    ] as const) {
      await m.m.conversas.gravarMensagemDono(ctxDono(c), "oi");
    }
    const vez = await w.m.conversas.pegarVez(ctxDono(sim));
    if (vez === null) {
      throw new Error("sem vez");
    }
    await w.m.conversas.gravarMensagemSecretaria(vez, "resposta (não conta)");
    expect(await w.m.conversas.mensagensDoDonoHoje(w.empresa)).toBe(2);
    expect(await b.m.conversas.mensagensDoDonoHoje(b.empresa)).toBe(1);
  });

  it("nenhum erro leva o texto da conversa", async () => {
    const c = await abrirConversaDono(w);
    const ctx = ctxDono(c);
    await w.m.conversas.gravarMensagemDono(ctx, "segredo do dono");
    await comoDonoAtor(a.dono, w.empresa, w.conta, (cl) =>
      cl.query("UPDATE public.mensagens_dono SET texto = $1", [
        cifradoDeTeste(b.empresa, "mensagens_dono.texto", "outro segredo"),
      ]),
    );
    const erro = await w.m.conversas.pendentesDoDono(ctx).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(erro).toBeInstanceOf(ErroModoDono);
    expect(String(erro?.message)).not.toContain("segredo");
    expect(JSON.stringify(erro)).not.toContain("segredo");
  });
});
