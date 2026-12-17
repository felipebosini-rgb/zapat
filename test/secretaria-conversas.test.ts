import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DadosConfigSecretaria, ErroSecretariaConfig } from "../src/db/secretaria-config.ts";
import { ErroSecretaria } from "../src/db/secretaria-conversas.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { microcentavosDeNano } from "../src/dominio/secretaria.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  decifradoDeTeste,
  diaDeHoje,
  erroDe,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { auditoriaDe } from "./ajudantes/link-marcacao.ts";
import {
  abrirConversa,
  avisosDe,
  contar,
  definirCota,
  deslocarJanela,
  envelhecerVez,
  guardarVez,
  inserirConversaDireta,
  lerComoDono,
  MODELO_HAIKU,
  MODELO_SONNET,
  mundoSecretaria,
  proporOk,
  type Secretaria,
  secretariaDe,
  telefoneReal,
  telefoneTeste,
  VERSAO_PROMPT_TESTE,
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

/** Primeiro instante do mês corrente no fuso (pelo relógio do banco). */
async function inicioDoMes(fuso: string, deslocamentoMeses = 0): Promise<Date> {
  const { rows } = await a.dono.query<{ ini: Date }>(
    `SELECT (date_trunc('month', clock_timestamp() AT TIME ZONE $1) + make_interval(months => $2::int))
              AT TIME ZONE $1 AS ini`,
    [fuso, deslocamentoMeses],
  );
  const ini = rows[0]?.ini;
  if (ini === undefined) {
    throw new Error("sem início do mês");
  }
  return ini;
}

const minutos = (d: Date, n: number): Date => new Date(d.getTime() + n * 60_000);

async function vezDe(empresa: EmpresaId, conversaId: string) {
  const vez = await s.conversas.pegarVez(empresa, conversaId);
  if (vez === null) {
    throw new Error("sem a vez");
  }
  // As gravações da agenda (marcarPelaSecretaria etc.) usam a mesma vez.
  guardarVez(vez);
  return vez;
}

const CHAMADA = {
  modelo: MODELO_HAIKU,
  esforco: "medium",
  motivo: "padrao",
  motivoSubida: null,
  uso: { entrada: 1000, saida: 200, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
  custoNanoUsd: 1_234_567n,
  cambioCentavosPorDolar: 550,
  stopReason: "end_turn",
  erro: null,
  duracaoMs: 800,
} as const;

// ---------------------------------------------------------------------------------------------
// S12. cota do plano (R11)
// ---------------------------------------------------------------------------------------------

describe("S12. cota de conversas do mês (R11)", () => {
  it("conversa de teste (simulador) nunca conta: sem excedente e sem aviso, mesmo com cota 1", async () => {
    const m = await mundoSecretaria(a);
    await definirCota(a, m.empresa, 1);
    for (let i = 1; i <= 5; i++) {
      const c = await abrirConversa(s, m.empresa, { telefone: telefoneTeste(i) });
      expect(c.teste).toBe(true);
      expect(c.contaNaCota).toBe(false);
      expect(c.excedente).toBe(false);
    }
    expect(await avisosDe(a, m.empresa)).toHaveLength(0);
    const uso = await s.conversas.usoDoMes(m.empresa);
    expect(uso).toMatchObject({ cota: 1, conversasNaCota: 0, excedentes: 0, conversasDeTeste: 5 });
  });

  it("avisos de 80% e 100% saem uma vez cada; a conversa 11 de cota 10 é excedente e segue atendendo", async () => {
    const m = await mundoSecretaria(a);
    await definirCota(a, m.empresa, 10);
    const conversas = [];
    for (let i = 1; i <= 7; i++) {
      conversas.push(
        await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(i) }),
      );
    }
    expect(await avisosDe(a, m.empresa)).toHaveLength(0);
    conversas.push(
      await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(8) }),
    );
    expect((await avisosDe(a, m.empresa)).map((v) => v.tipo)).toEqual(["cota_80"]);
    conversas.push(
      await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(9) }),
    );
    expect(await avisosDe(a, m.empresa)).toHaveLength(1);
    conversas.push(
      await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(10) }),
    );
    expect((await avisosDe(a, m.empresa)).map((v) => v.tipo).sort()).toEqual([
      "cota_100",
      "cota_80",
    ]);
    // As 10 primeiras cabem na cota.
    expect(conversas.every((c) => !c.excedente)).toBe(true);
    const onze = await abrirConversa(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(11),
    });
    const doze = await abrirConversa(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(12),
    });
    expect(onze.excedente).toBe(true);
    expect(doze.excedente).toBe(true);
    // Ainda atende: a conversa excedente recebe e responde mensagens normalmente.
    expect((await s.conversas.gravarMensagemCliente(m.empresa, onze.id, "oi")).ok).toBe(true);
    // Sem avisos repetidos.
    expect(await avisosDe(a, m.empresa)).toHaveLength(2);
    const uso = await s.conversas.usoDoMes(m.empresa);
    expect(uso).toMatchObject({
      cota: 10,
      conversasNaCota: 12,
      excedentes: 2,
      conversasDeTeste: 0,
    });
    // O aviso é do mês (primeiro dia, no fuso da empresa) e não leva dado pessoal.
    for (const v of await avisosDe(a, m.empresa)) {
      expect(v.referencia_mes).toBe(uso?.mes);
      expect(v.conversa_id).toBeNull();
      expect(v.resumo).toBeNull();
    }
  });

  it("reabrir a conversa do mesmo telefone dentro da janela não conta de novo", async () => {
    const m = await mundoSecretaria(a);
    await definirCota(a, m.empresa, 2);
    const c1 = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const c2 = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    expect(c2.id).toBe(c1.id);
    expect((await s.conversas.usoDoMes(m.empresa))?.conversasNaCota).toBe(1);
    // Passada a janela de 24 horas, o mesmo telefone abre outra conversa, que conta.
    await deslocarJanela(a, m.empresa, c1.id, 25);
    const c3 = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    expect(c3.id).not.toBe(c1.id);
    expect((await s.conversas.usoDoMes(m.empresa))?.conversasNaCota).toBe(2);
    expect((await avisosDe(a, m.empresa)).map((v) => v.tipo).sort()).toEqual([
      "cota_100",
      "cota_80",
    ]);
  });

  it("sem cota definida (null): nenhuma conversa é excedente e nenhum aviso é criado", async () => {
    const m = await mundoSecretaria(a);
    await definirCota(a, m.empresa, null);
    for (let i = 1; i <= 15; i++) {
      const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(i) });
      expect(c.excedente).toBe(false);
    }
    expect(await avisosDe(a, m.empresa)).toHaveLength(0);
    expect((await s.conversas.usoDoMes(m.empresa))?.cota).toBeNull();
  });

  it("a cota é por empresa: o consumo de uma não aciona avisos nem excedente na outra", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    await definirCota(a, A.empresa, 2);
    await definirCota(a, B.empresa, 2);
    for (let i = 1; i <= 3; i++) {
      await abrirConversa(s, A.empresa, { canal: "whatsapp", telefone: telefoneReal(i) });
    }
    await abrirConversa(s, B.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    expect((await s.conversas.usoDoMes(A.empresa))?.excedentes).toBe(1);
    expect((await s.conversas.usoDoMes(B.empresa))?.excedentes).toBe(0);
    expect((await avisosDe(a, A.empresa)).length).toBe(2);
    expect(await avisosDe(a, B.empresa)).toHaveLength(0);
  });

  it("a virada do mês vale no fuso da empresa: o mês anterior não conta; um minuto depois da virada, conta", async () => {
    for (const fuso of ["America/Sao_Paulo", "Pacific/Auckland", "Pacific/Pago_Pago"]) {
      await limparTudo(a);
      const m = await mundoSecretaria(a, { fuso });
      await definirCota(a, m.empresa, 3);
      const ini = await inicioDoMes(fuso);
      // Três conversas no último minuto do mês anterior: não contam neste mês.
      for (let i = 1; i <= 3; i++) {
        await inserirConversaDireta(a, m.empresa, {
          telefone: telefoneReal(i),
          canal: "whatsapp",
          abertaEm: minutos(ini, -1),
        });
      }
      await inserirConversaDireta(a, m.empresa, {
        telefone: telefoneReal(4),
        canal: "whatsapp",
        abertaEm: minutos(ini, 1),
      });
      expect((await s.conversas.usoDoMes(m.empresa))?.conversasNaCota, fuso).toBe(1);
      const nova = await abrirConversa(s, m.empresa, {
        canal: "whatsapp",
        telefone: telefoneReal(5),
      });
      expect(nova.excedente, fuso).toBe(false);
      // Duas no mês (4 e 5), cota 3: 80% (2*100 >= 3*80 = 240? não: 200 < 240) ainda não avisou.
      expect(await avisosDe(a, m.empresa), fuso).toHaveLength(0);
      await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(6) });
      expect((await avisosDe(a, m.empresa)).map((v) => v.tipo).sort(), fuso).toEqual([
        "cota_100",
        "cota_80",
      ]);
      expect((await s.conversas.usoDoMes(m.empresa))?.conversasNaCota, fuso).toBe(3);
    }
  });

  it("o aviso é um por mês: o do mês anterior não impede o deste mês", async () => {
    const m = await mundoSecretaria(a);
    await definirCota(a, m.empresa, 1);
    const anterior = await inicioDoMes("America/Sao_Paulo", -1);
    await lerComoDono(
      a,
      m.empresa,
      "INSERT INTO public.avisos_dono (empresa_id, tipo, referencia_mes) VALUES ($1, 'cota_100', $2::timestamptz AT TIME ZONE 'America/Sao_Paulo')",
      [m.empresa, anterior],
    );
    await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: telefoneReal(1) });
    const avisos = await avisosDe(a, m.empresa);
    expect(avisos.map((v) => v.tipo).sort()).toEqual(["cota_100", "cota_100", "cota_80"]);
    expect(new Set(avisos.map((v) => `${v.tipo}:${v.referencia_mes}`)).size).toBe(3);
    // Direto no banco: o segundo aviso do mesmo tipo e mês é recusado (índice único).
    const mes = (await s.conversas.usoDoMes(m.empresa))?.mes;
    const e = await erroDe(
      lerComoDono(
        a,
        m.empresa,
        "INSERT INTO public.avisos_dono (empresa_id, tipo, referencia_mes) VALUES ($1, 'cota_100', $2::date)",
        [m.empresa, mes],
      ),
    );
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("avisos_dono_cota_mes_idx");
  });
});

// ---------------------------------------------------------------------------------------------
// S13. conversas, mensagens, vez do turno, histórico, chamar o dono
// ---------------------------------------------------------------------------------------------

describe("S13. conversa: abertura, janela de 24 horas e prefixo de teste", () => {
  it("abre, acha a mesma dentro da janela e separa por canal; a janela tem exatamente 24 horas", async () => {
    const m = await mundoSecretaria(a);
    const c1 = await abrirConversa(s, m.empresa, {
      telefone: telefoneTeste(1),
      iniciadaPor: a.ator,
    });
    expect(c1).toMatchObject({
      canal: "simulador",
      teste: true,
      contaNaCota: false,
      estado: "ativa",
      excedente: false,
      modeloAtual: MODELO_HAIKU,
      versaoPrompt: VERSAO_PROMPT_TESTE,
      mensagensCliente: 0,
      custoNanoUsd: 0n,
      desfecho: null,
      clienteId: null,
      iniciadaPor: a.ator,
    });
    expect(c1.janelaFim.getTime() - c1.abertaEm.getTime()).toBe(24 * 3_600_000);
    const r = await s.conversas.abrirOuAcharConversa({
      empresaId: m.empresa,
      canal: "simulador",
      telefone: telefoneTeste(1),
      modeloInicial: MODELO_SONNET,
      contextoEmpresa: "outro contexto",
      versaoPrompt: "v2",
    });
    expect(r).toMatchObject({ ok: true, criada: false });
    if (r.ok) {
      expect(r.conversa.id).toBe(c1.id);
      expect(r.conversa.modeloAtual).toBe(MODELO_HAIKU);
      expect(r.conversa.contextoEmpresa).toBe(c1.contextoEmpresa);
    }
    const outra = await abrirConversa(s, m.empresa, { telefone: telefoneTeste(2) });
    expect(outra.id).not.toBe(c1.id);
    // O telefone e o índice ficam cifrados no banco; o índice é o mesmo da camada de clientes.
    const [linha] = await lerComoDono<{ telefone: Buffer; telefone_indice: Buffer }>(
      a,
      m.empresa,
      "SELECT telefone, telefone_indice FROM public.conversas WHERE id = $1",
      [c1.id],
    );
    expect(
      decifradoDeTeste(m.empresa, "conversas.telefone", linha?.telefone ?? Buffer.alloc(0)),
    ).toBe(telefoneTeste(1));
    expect(linha?.telefone_indice.equals(c1.telefoneIndice)).toBe(true);
  });

  it("a janela é de 24 horas: passada, o mesmo telefone abre outra conversa (e a antiga continua gravada)", async () => {
    const m = await mundoSecretaria(a);
    const c1 = await abrirConversa(s, m.empresa);
    await deslocarJanela(a, m.empresa, c1.id, 23);
    expect((await abrirConversa(s, m.empresa)).id).toBe(c1.id);
    await deslocarJanela(a, m.empresa, c1.id, 2);
    const c2 = await abrirConversa(s, m.empresa);
    expect(c2.id).not.toBe(c1.id);
    expect(await contar(a, m.empresa, "conversas")).toBe(2);
  });

  it("telefone de teste só no simulador e telefone real só no WhatsApp", async () => {
    const m = await mundoSecretaria(a);
    const base = {
      empresaId: m.empresa,
      modeloInicial: MODELO_HAIKU,
      contextoEmpresa: "c",
      versaoPrompt: "v",
    } as const;
    for (const entrada of [
      { canal: "simulador", telefone: telefoneReal(1) },
      { canal: "whatsapp", telefone: telefoneTeste(1) },
      { canal: "simulador", telefone: "+5511999999999" },
      { canal: "sms", telefone: telefoneReal(1) },
      { canal: "whatsapp", telefone: "abc" },
      { canal: "whatsapp", telefone: "" },
    ] as const) {
      const r = await s.conversas.abrirOuAcharConversa({
        ...base,
        canal: entrada.canal as "simulador" | "whatsapp",
        telefone: entrada.telefone,
      });
      expect(r, JSON.stringify(entrada)).toEqual({ ok: false, motivo: "dado_invalido" });
    }
    for (const contextoEmpresa of ["", "   ", "x".repeat(12_001)]) {
      const r = await s.conversas.abrirOuAcharConversa({
        ...base,
        canal: "whatsapp",
        telefone: telefoneReal(1),
        contextoEmpresa,
      });
      expect(r.ok).toBe(false);
    }
    expect(await contar(a, m.empresa, "conversas")).toBe(0);
  });

  it("empresa inativa ou inexistente não abre conversa", async () => {
    const m = await mundoSecretaria(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [m.empresa]),
    );
    const r = await s.conversas.abrirOuAcharConversa({
      empresaId: m.empresa,
      canal: "whatsapp",
      telefone: telefoneReal(1),
      modeloInicial: MODELO_HAIKU,
      contextoEmpresa: "c",
      versaoPrompt: "v",
    });
    expect(r).toEqual({ ok: false, motivo: "empresa_inativa" });
    const semEmpresa = await s.conversas.abrirOuAcharConversa({
      empresaId: "0198d3a0-0000-7000-8000-00000000abcd" as EmpresaId,
      canal: "whatsapp",
      telefone: telefoneReal(1),
      modeloInicial: MODELO_HAIKU,
      contextoEmpresa: "c",
      versaoPrompt: "v",
    });
    expect(semEmpresa).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await contar(a, m.empresa, "conversas")).toBe(0);
  });

  it("lerConversa devolve só a conversa da empresa; de outra empresa ou id ruim, null", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const c = await abrirConversa(s, A.empresa);
    expect((await s.conversas.lerConversa(A.empresa, c.id))?.id).toBe(c.id);
    expect(await s.conversas.lerConversa(B.empresa, c.id)).toBeNull();
    expect(await s.conversas.lerConversa(A.empresa, "nao-e-uuid")).toBeNull();
  });
});

describe("S13. mensagens: sequência, id externo, pendentes e transcrição", () => {
  it("o seq é 1, 2, 3 (cliente e secretária na mesma fila) e a transcrição volta o texto original", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const m1 = await s.conversas.gravarMensagemCliente(
      m.empresa,
      c.id,
      "Oi, quero marcar um corte",
    );
    const m2 = await s.conversas.gravarMensagemCliente(m.empresa, c.id, "  amanhã às 15h  ");
    expect([m1, m2].map((x) => (x.ok ? x.seq : 0))).toEqual([1, 2]);
    const vez = await vezDe(m.empresa, c.id);
    const resp = await s.conversas.gravarMensagemSecretaria(vez, "Claro! Qual o seu nome? ☺");
    expect(resp.seq).toBe(3);
    const t = await s.conversas.transcricao(m.empresa, c.id);
    expect(t.map((x) => [x.seq, x.autor, x.texto])).toEqual([
      [1, "cliente", "Oi, quero marcar um corte"],
      [2, "cliente", "amanhã às 15h"],
      [3, "secretaria", "Claro! Qual o seu nome? ☺"],
    ]);
    expect(await s.conversas.ultimasSeqs(m.empresa, c.id)).toEqual({ cliente: 2, secretaria: 3 });
    expect(await s.conversas.ultimasSeqs(m.empresa, "ruim")).toEqual({ cliente: 0, secretaria: 0 });
  });

  it("id externo repetido (R6) devolve 'duplicada', não grava e não queima o seq; em outra empresa é livre", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const ca = await abrirConversa(s, A.empresa);
    const cb = await abrirConversa(s, B.empresa);
    const um = await s.conversas.gravarMensagemCliente(A.empresa, ca.id, "oi", "wamid.AAA");
    expect(um).toMatchObject({ ok: true, seq: 1 });
    expect(
      await s.conversas.gravarMensagemCliente(A.empresa, ca.id, "oi de novo", "wamid.AAA"),
    ).toEqual({
      ok: false,
      motivo: "duplicada",
    });
    const dois = await s.conversas.gravarMensagemCliente(A.empresa, ca.id, "outra", "wamid.BBB");
    expect(dois).toMatchObject({ ok: true, seq: 2 });
    expect(await contar(a, A.empresa, "mensagens")).toBe(2);
    expect(
      await s.conversas.gravarMensagemCliente(B.empresa, cb.id, "oi", "wamid.AAA"),
    ).toMatchObject({
      ok: true,
      seq: 1,
    });
  });

  it("recusa texto vazio, grande demais (4.001) e conversa de outra empresa; aceita 4.000 caracteres", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const c = await abrirConversa(s, A.empresa);
    for (const texto of ["", "   ", "x".repeat(4001), "a\u0000b"]) {
      expect(
        await s.conversas.gravarMensagemCliente(A.empresa, c.id, texto),
        JSON.stringify(texto.length),
      ).toEqual({
        ok: false,
        motivo: "dado_invalido",
      });
    }
    expect(await s.conversas.gravarMensagemCliente(B.empresa, c.id, "oi")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(await s.conversas.gravarMensagemCliente(A.empresa, "ruim", "oi")).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    const grande = await s.conversas.gravarMensagemCliente(A.empresa, c.id, "ã".repeat(4000));
    expect(grande.ok).toBe(true);
    expect(await contar(a, B.empresa, "mensagens")).toBe(0);
    expect(await contar(a, A.empresa, "mensagens")).toBe(1);
  });

  it("pendentes: só as do cliente ainda não tratadas, em ordem; marcar duas vezes não repete", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const ids: string[] = [];
    for (const texto of ["um", "dois", "três"]) {
      const r = await s.conversas.gravarMensagemCliente(m.empresa, c.id, texto);
      if (r.ok) {
        ids.push(r.id);
      }
    }
    const vez = await vezDe(m.empresa, c.id);
    await s.conversas.gravarMensagemSecretaria(vez, "resposta");
    expect((await s.conversas.pendentesDoCliente(m.empresa, c.id)).map((p) => p.texto)).toEqual([
      "um",
      "dois",
      "três",
    ]);
    expect(await s.conversas.marcarProcessadas(vez, [ids[0] ?? "", ids[1] ?? ""])).toBe(2);
    expect(await s.conversas.marcarProcessadas(vez, [ids[0] ?? ""])).toBe(0);
    expect(
      (await s.conversas.pendentesDoCliente(m.empresa, c.id)).map((p) => [p.seq, p.texto]),
    ).toEqual([[3, "três"]]);
    await expect(s.conversas.marcarProcessadas(vez, ["ruim"])).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    // Direto no banco: a mensagem tratada não volta a ser pendente.
    const e = await erroDe(
      lerComoDono(a, m.empresa, "UPDATE public.mensagens SET processada_em = now() WHERE id = $1", [
        ids[0],
      ]),
    );
    expect(e.message).toBe("mensagem_ja_tratada");
  });

  it("mensagens do simulador de hoje: só do cliente e só de conversas de teste", async () => {
    const m = await mundoSecretaria(a);
    const teste = await abrirConversa(s, m.empresa);
    const real = await abrirConversa(s, m.empresa, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
    });
    await s.conversas.gravarMensagemCliente(m.empresa, teste.id, "a");
    await s.conversas.gravarMensagemCliente(m.empresa, teste.id, "b");
    await s.conversas.gravarMensagemCliente(m.empresa, real.id, "c");
    const vez = await vezDe(m.empresa, teste.id);
    await s.conversas.gravarMensagemSecretaria(vez, "d");
    expect(await s.conversas.mensagensDeTesteHoje(m.empresa)).toBe(2);
    expect((await s.conversas.conversasDeTeste(m.empresa)).map((c) => c.id)).toEqual([teste.id]);
  });
});

describe("S13. vez do turno (lease de 3 minutos)", () => {
  it("só um pega a vez; soltar libera; vez vencida (3 min) é tomada e a antiga perde a escrita", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const v1 = await vezDe(m.empresa, c.id);
    expect(await s.conversas.pegarVez(m.empresa, c.id)).toBeNull();
    await envelhecerVez(a, m.empresa, c.id, 2);
    expect(await s.conversas.pegarVez(m.empresa, c.id)).toBeNull();
    expect(await s.conversas.gravarMensagemSecretaria(v1, "ainda valho")).toMatchObject({ seq: 1 });
    await envelhecerVez(a, m.empresa, c.id, 2);
    const v2 = await vezDe(m.empresa, c.id);
    expect(v2.turnoId).not.toBe(v1.turnoId);
    await expect(s.conversas.gravarMensagemSecretaria(v1, "perdi")).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    expect(await s.conversas.soltarVez(v1)).toBe(false);
    expect(await s.conversas.pegarVez(m.empresa, c.id)).toBeNull();
    expect(await s.conversas.soltarVez(v2)).toBe(true);
    expect(await s.conversas.soltarVez(v2)).toBe(false);
    const v3 = await vezDe(m.empresa, c.id);
    expect(v3.turnoId).not.toBe(v2.turnoId);
    expect(await contar(a, m.empresa, "mensagens")).toBe(1);
  });

  it("sem a vez (vencida ou de outro turno) toda escrita do turno é recusada com 'vez_perdida' e nada é gravado", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    await envelhecerVez(a, m.empresa, c.id, 4);
    const escritas: Array<[string, () => Promise<unknown>]> = [
      ["mensagem", () => s.conversas.gravarMensagemSecretaria(vez, "oi")],
      ["histórico", () => s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }])],
      ["chamada", () => s.conversas.registrarChamada(vez, CHAMADA)],
      ["subir modelo", () => s.conversas.subirModelo(vez, MODELO_SONNET, "pedir_reforco")],
      ["contadores", () => s.conversas.atualizarContadores(vez, { maisMensagensCliente: 1 })],
      ["chamar o dono", () => s.conversas.chamarDono(vez, { motivo: "desconto", resumo: "x" })],
      ["marcar processadas", () => s.conversas.marcarProcessadas(vez, [])],
    ];
    for (const [nome, escrever] of escritas) {
      await expect(escrever(), nome).rejects.toBeInstanceOf(ErroSecretaria);
      await expect(escrever(), nome).rejects.toMatchObject({ codigo: "vez_perdida" });
    }
    for (const tabela of ["mensagens", "historico_modelo", "chamadas_modelo", "avisos_dono"]) {
      expect(await contar(a, m.empresa, tabela), tabela).toBe(0);
    }
    const conv = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conv).toMatchObject({ estado: "ativa", modeloAtual: MODELO_HAIKU, mensagensCliente: 0 });
    // A vez de outra empresa ou de outra conversa também não vale.
    const B = await mundoSecretaria(a, { nome: "B" });
    await expect(
      s.conversas.gravarMensagemSecretaria({ ...vez, empresaId: B.empresa }, "oi"),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
  });
});

describe("S13. histórico do modelo", () => {
  it("vai e volta idêntico (inclusive unicode e blocos de ferramenta), com seq 1, 2, 3 e cifrado no banco", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    const b1 = [{ type: "text", text: "Quero cortar o cabelo, João D'Ávila 💈" }];
    const b2 = [
      { type: "text", text: "Vou ver os horários." },
      { type: "tool_use", id: "toolu_01", name: "ver_horarios", input: { dia: "2027-01-05" } },
    ];
    const b3 = [
      {
        type: "tool_result",
        tool_use_id: "toolu_01",
        content: [{ type: "text", text: "09:00 10:00" }],
      },
    ];
    expect(await s.conversas.anexarHistorico(vez, "user", b1)).toEqual({ seq: 1 });
    expect(await s.conversas.anexarHistorico(vez, "assistant", b2)).toEqual({ seq: 2 });
    expect(await s.conversas.anexarHistorico(vez, "user", b3)).toEqual({ seq: 3 });
    expect(await s.conversas.lerHistorico(m.empresa, c.id)).toEqual([
      { seq: 1, papel: "user", blocos: b1 },
      { seq: 2, papel: "assistant", blocos: b2 },
      { seq: 3, papel: "user", blocos: b3 },
    ]);
    const brutos = await lerComoDono<{ blocos: Buffer }>(
      a,
      m.empresa,
      "SELECT blocos FROM public.historico_modelo",
    );
    for (const b of brutos) {
      expect(b.blocos[0]).toBe(1);
      expect(b.blocos.includes(Buffer.from("João"))).toBe(false);
      expect(b.blocos.includes(Buffer.from("ver_horarios"))).toBe(false);
    }
  });

  it("recusa blocos vazios, papel inválido e acima de 256 KB; aceita perto do limite; só cresce", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    await expect(s.conversas.anexarHistorico(vez, "user", [])).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
    await expect(
      s.conversas.anexarHistorico(vez, "system" as "user", [{ type: "text", text: "x" }]),
    ).rejects.toMatchObject({ codigo: "dado_invalido" });
    await expect(
      s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "x".repeat(262_144) }]),
    ).rejects.toMatchObject({ codigo: "dado_invalido" });
    expect(
      await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "x".repeat(250_000) }]),
    ).toEqual({
      seq: 1,
    });
    const alterar = await erroDe(
      a.comEmpresa(
        m.empresa,
        (tx) => tx.query("UPDATE public.historico_modelo SET papel = 'assistant'"),
        {
          atorId: ATOR_SECRETARIA,
        },
      ),
    );
    expect(alterar.code).toBe("42501");
    const apagar = await erroDe(
      a.comEmpresa(m.empresa, (tx) => tx.query("DELETE FROM public.historico_modelo"), {
        atorId: ATOR_SECRETARIA,
      }),
    );
    expect(apagar.code).toBe("42501");
  });
});

describe("S13. chamar o dono e liberar a conversa", () => {
  it("chama uma vez (idempotente), grava o aviso com resumo cifrado e muda o estado da conversa", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    const r1 = await s.conversas.chamarDono(vez, {
      motivo: "desconto",
      resumo: "A Maria quer desconto de 20% no corte",
    });
    expect(r1).toMatchObject({ ok: true, jaChamado: false });
    const r2 = await s.conversas.chamarDono(vez, { motivo: "reclamacao" });
    expect(r2).toEqual({ ok: true, avisoId: null, jaChamado: true });
    const conv = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conv).toMatchObject({
      estado: "precisa_do_dono",
      motivoDono: "desconto",
      desfecho: "chamou_dono",
    });
    const avisos = await avisosDe(a, m.empresa);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({
      tipo: "precisa_do_dono",
      conversa_id: c.id,
      motivo: "desconto",
    });
    expect(
      decifradoDeTeste(m.empresa, "avisos_dono.resumo", avisos[0]?.resumo ?? Buffer.alloc(0)),
    ).toBe("A Maria quer desconto de 20% no corte");
    expect(avisos[0]?.resumo?.includes(Buffer.from("Maria"))).toBe(false);
    // O aviso tem auditoria com o ator da secretária, e o resumo na auditoria é só bytes cifrados.
    const aud = await auditoriaDe(a, m.empresa, "avisos_dono");
    expect(aud.map((x) => [x.acao, x.ator_id])).toEqual([["inserir", ATOR_SECRETARIA]]);
    expect(JSON.stringify(aud)).not.toContain("Maria");
  });

  it("recusa motivo fora da lista e resumo grande demais", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    expect(await s.conversas.chamarDono(vez, { motivo: "tedio" as "desconto" })).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect(
      await s.conversas.chamarDono(vez, { motivo: "desconto", resumo: "x".repeat(501) }),
    ).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });
    expect((await s.conversas.lerConversa(m.empresa, c.id))?.estado).toBe("ativa");
    expect(await contar(a, m.empresa, "avisos_dono")).toBe(0);
  });

  it("o dono libera: a conversa volta a ativa, o aviso fecha com quem liberou; a secretária não se libera", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    await s.conversas.chamarDono(vez, { motivo: "outro", resumo: "dúvida sobre alergia" });
    for (const ator of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO]) {
      await expect(s.conversas.liberarConversa(m.empresa, c.id, ator)).rejects.toMatchObject({
        codigo: "dado_invalido",
      });
    }
    expect((await s.conversas.lerConversa(m.empresa, c.id))?.estado).toBe("precisa_do_dono");
    expect(await s.conversas.liberarConversa(m.empresa, c.id, a.ator)).toBe(true);
    expect(await s.conversas.liberarConversa(m.empresa, c.id, a.ator)).toBe(false);
    const conv = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conv).toMatchObject({ estado: "ativa", motivoDono: null, desfecho: "chamou_dono" });
    const [aviso] = await avisosDe(a, m.empresa);
    expect(aviso?.resolvido_por).toBe(a.ator);
    expect(aviso?.resolvido_em).not.toBeNull();
    // Depois de liberada, pode chamar o dono de novo (novo aviso).
    const v2 = await vezDe(m.empresa, c.id).catch(() => null);
    expect(v2).toBeNull(); // a vez continua com o turno anterior
    await s.conversas.soltarVez(vez);
    const v3 = await vezDe(m.empresa, c.id);
    expect(await s.conversas.chamarDono(v3, { motivo: "reclamacao" })).toMatchObject({
      ok: true,
      jaChamado: false,
    });
    expect(await contar(a, m.empresa, "avisos_dono", "tipo = 'precisa_do_dono'")).toBe(2);
    // Resolver o aviso é irreversível e o aviso resolvido não se altera (nem pelo dono do banco).
    const e = await erroDe(
      comoDonoAtor(a.dono, m.empresa, a.ator, (cl) =>
        cl.query(
          "UPDATE public.avisos_dono SET resolvido_em = now(), resolvido_por = $1 WHERE id = $2",
          [a.ator, aviso?.id],
        ),
      ),
    );
    expect(e.message).toBe("aviso_ja_resolvido");
  });
});

// ---------------------------------------------------------------------------------------------
// S14. chamadas ao modelo e custo
// ---------------------------------------------------------------------------------------------

describe("S14. chamadas ao modelo e custo em inteiros", () => {
  it("microcentavos = teto(nano * câmbio / 1000), em BigInt", () => {
    expect(microcentavosDeNano(0n, 550)).toBe(0n);
    expect(microcentavosDeNano(1n, 550)).toBe(1n);
    expect(microcentavosDeNano(1000n, 550)).toBe(550n);
    expect(microcentavosDeNano(1001n, 550)).toBe(551n);
    expect(microcentavosDeNano(1_234_567n, 550)).toBe(679_012n);
    expect(microcentavosDeNano(9_007_199_254_740_993n, 1)).toBe(9_007_199_254_741n);
    expect(microcentavosDeNano(10n ** 18n, 999)).toBe(999n * 10n ** 15n);
    expect(() => microcentavosDeNano(-1n, 550)).toThrow(RangeError);
    expect(() => microcentavosDeNano(1n, 0)).toThrow(RangeError);
    expect(() => microcentavosDeNano(1n, 5.5)).toThrow(RangeError);
  });

  it("a chamada soma na conversa; custo da conversa = soma das chamadas = uso do mês; alerta cruza uma vez", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    const t1 = await s.conversas.registrarChamada(vez, CHAMADA, 700_000n);
    expect(t1).toEqual({
      custoNanoUsd: 1_234_567n,
      custoMicrocentavos: 679_012n,
      alertaCruzado: false,
    });
    const t2 = await s.conversas.registrarChamada(
      vez,
      { ...CHAMADA, custoNanoUsd: 5n, cambioCentavosPorDolar: 600, motivo: "reforco" },
      700_000n,
    );
    expect(t2).toEqual({
      custoNanoUsd: 1_234_572n,
      custoMicrocentavos: 679_015n,
      alertaCruzado: false,
    });
    const t3 = await s.conversas.registrarChamada(
      vez,
      { ...CHAMADA, custoNanoUsd: 100_000n },
      700_000n,
    );
    expect(t3.alertaCruzado).toBe(true);
    expect(t3.custoMicrocentavos).toBe(679_015n + 55_000n);
    const t4 = await s.conversas.registrarChamada(vez, CHAMADA, 700_000n);
    expect(t4.alertaCruzado).toBe(false);
    const custo = await s.conversas.custoDaConversa(m.empresa, c.id);
    expect(custo?.chamadas).toHaveLength(4);
    const somaNano = custo?.chamadas.reduce((x, y) => x + y.custoNanoUsd, 0n);
    const somaMicro = custo?.chamadas.reduce((x, y) => x + y.custoMicrocentavos, 0n);
    expect(somaNano).toBe(custo?.custoNanoUsd);
    expect(somaMicro).toBe(custo?.custoMicrocentavos);
    expect(custo?.chamadas.map((x) => x.cambioCentavosPorDolar)).toEqual([550, 600, 550, 550]);
    expect(custo?.chamadas[1]).toMatchObject({ motivo: "reforco", custoMicrocentavos: 3n });
    const uso = await s.conversas.usoDoMes(m.empresa);
    expect(uso).toMatchObject({
      chamadas: 4,
      custoNanoUsd: somaNano,
      custoMicrocentavos: somaMicro,
    });
    const conv = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conv?.alertaCustoEm).not.toBeNull();
  });

  it("valores acima de 2^53 voltam exatos (bigint, sem perda de precisão)", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    const grande = 9_007_199_254_740_993n;
    const t = await s.conversas.registrarChamada(vez, { ...CHAMADA, custoNanoUsd: grande });
    expect(t.custoNanoUsd).toBe(grande);
    expect(t.custoMicrocentavos).toBe(microcentavosDeNano(grande, 550));
    expect((await s.conversas.lerConversa(m.empresa, c.id))?.custoNanoUsd).toBe(grande);
  });

  it("recusa dado inválido antes de gravar (negativo, câmbio zero, esforço, motivo e erro fora do formato)", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    const ruins = [
      { ...CHAMADA, custoNanoUsd: -1n },
      { ...CHAMADA, cambioCentavosPorDolar: 0 },
      { ...CHAMADA, cambioCentavosPorDolar: 5.5 },
      { ...CHAMADA, esforco: "max" },
      { ...CHAMADA, motivo: "outro" },
      { ...CHAMADA, erro: "Erro com Espaço" },
      { ...CHAMADA, erro: "x".repeat(41) },
      { ...CHAMADA, uso: { ...CHAMADA.uso, saida: -1 } },
      { ...CHAMADA, uso: { ...CHAMADA.uso, entrada: 1.5 } },
      { ...CHAMADA, modelo: "" },
      { ...CHAMADA, duracaoMs: -1 },
      { ...CHAMADA, motivoSubida: "tedio" },
    ] as const;
    for (const ruim of ruins) {
      await expect(
        s.conversas.registrarChamada(vez, ruim as unknown as typeof CHAMADA),
        JSON.stringify(ruim, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
      ).rejects.toMatchObject({ codigo: "dado_invalido" });
    }
    expect(await contar(a, m.empresa, "chamadas_modelo")).toBe(0);
    expect((await s.conversas.lerConversa(m.empresa, c.id))?.custoNanoUsd).toBe(0n);
  });

  it("o banco só deixa o custo crescer, o modelo mudar uma vez e a chamada só ser inserida", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    await s.conversas.registrarChamada(vez, CHAMADA, 1n);
    await s.conversas.atualizarContadores(vez, { maisMensagensCliente: 3 });
    const direto = (sql: string) =>
      erroDe(a.comEmpresa(m.empresa, (tx) => tx.query(sql, [c.id]), { atorId: ATOR_SECRETARIA }));
    expect(
      (await direto("UPDATE public.conversas SET custo_nano_usd = 0 WHERE id = $1")).message,
    ).toBe("custo_so_cresce");
    expect(
      (await direto("UPDATE public.conversas SET custo_microcentavos = 1 WHERE id = $1")).message,
    ).toBe("custo_so_cresce");
    expect(
      (await direto("UPDATE public.conversas SET mensagens_cliente = 2 WHERE id = $1")).message,
    ).toBe("mensagens_so_crescem");
    expect(
      (await direto("UPDATE public.conversas SET alerta_custo_em = now() WHERE id = $1")).message,
    ).toBe("alerta_so_uma_vez");
    expect(
      (await direto("UPDATE public.conversas SET modelo_atual = 'outro' WHERE id = $1")).message,
    ).toBe("modelo_so_sobe_uma_vez");
    for (const sql of [
      "UPDATE public.chamadas_modelo SET custo_nano_usd = 0 WHERE conversa_id = $1",
      "DELETE FROM public.chamadas_modelo WHERE conversa_id = $1",
    ]) {
      expect((await direto(sql)).code, sql).toBe("42501");
    }
    expect(await contar(a, m.empresa, "chamadas_modelo")).toBe(1);
  });

  it("subir o modelo acontece uma vez (a segunda tentativa não faz nada); contadores só crescem", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa);
    const vez = await vezDe(m.empresa, c.id);
    expect(await s.conversas.subirModelo(vez, MODELO_SONNET, "pedir_reforco")).toBe(true);
    expect(await s.conversas.subirModelo(vez, "claude-opus-5", "erro_modelo")).toBe(false);
    const conv = await s.conversas.lerConversa(m.empresa, c.id);
    expect(conv).toMatchObject({ modeloAtual: MODELO_SONNET, motivoSubida: "pedir_reforco" });
    expect(conv?.subiuEm).not.toBeNull();
    await expect(s.conversas.subirModelo(vez, "x", "tedio" as "erro_modelo")).rejects.toMatchObject(
      {
        codigo: "dado_invalido",
      },
    );
    await s.conversas.atualizarContadores(vez, {
      maisMensagensCliente: 2,
      recusasSeguidas: 1,
      trocasSemResolver: 3,
    });
    await s.conversas.atualizarContadores(vez, {
      maisMensagensCliente: 1,
      maisTrocasSemResolver: 1,
    });
    expect(await s.conversas.lerConversa(m.empresa, c.id)).toMatchObject({
      mensagensCliente: 3,
      recusasSeguidas: 1,
      trocasSemResolver: 4,
    });
    await expect(
      s.conversas.atualizarContadores(vez, { maisMensagensCliente: -1 }),
    ).rejects.toMatchObject({
      codigo: "dado_invalido",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// S11. cifra dos campos novos e dado adulterado
// ---------------------------------------------------------------------------------------------

describe("S11. cifra: nenhum dado pessoal em claro nas tabelas novas; dado adulterado é 'dado_ilegivel'", () => {
  const SEGREDOS = [
    "Maria da Silva Sauro",
    "11987650001",
    "quero marcar corte com a Ju",
    "desconto de vinte",
  ];

  it("varredura: telefone, mensagens, histórico, aviso e nome da proposta só existem como bytea cifrado", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: "11987650001" });
    await s.conversas.gravarMensagemCliente(m.empresa, c.id, "quero marcar corte com a Ju");
    const vez = await vezDe(m.empresa, c.id);
    await s.conversas.gravarMensagemSecretaria(vez, "Maria da Silva Sauro, qual horário?");
    await s.conversas.anexarHistorico(vez, "user", [
      { type: "text", text: "quero marcar corte com a Ju" },
    ]);
    const { propostaId } = await proporOk(s, m, c, diaDeHoje(3), "10:00", {
      nome: "Maria da Silva Sauro",
    });
    await s.conversas.chamarDono(vez, {
      motivo: "desconto",
      resumo: "desconto de vinte por cento",
    });
    expect(propostaId).toBeTruthy();
    const colunas = await lerComoDono<{ tabela: string; coluna: string; tipo: string }>(
      a,
      m.empresa,
      `SELECT table_name AS tabela, column_name AS coluna, data_type AS tipo
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('conversas','mensagens','historico_modelo','propostas_agendamento','chamadas_modelo','avisos_dono','secretaria_config')`,
    );
    let varridas = 0;
    for (const { tabela, coluna, tipo } of colunas) {
      if (tipo === "bytea") {
        const rows = await lerComoDono<{ v: Buffer }>(
          a,
          m.empresa,
          `SELECT "${coluna}" AS v FROM public.${tabela} WHERE "${coluna}" IS NOT NULL`,
        );
        for (const r of rows) {
          if (coluna.endsWith("_indice")) {
            expect(r.v.length, `${tabela}.${coluna}`).toBe(32);
          } else {
            expect([...r.v].slice(0, 1), `${tabela}.${coluna}`).toEqual([1]);
          }
          for (const segredo of SEGREDOS) {
            expect(r.v.includes(Buffer.from(segredo)), `${tabela}.${coluna}`).toBe(false);
          }
          varridas += 1;
        }
      } else if (tipo === "text" || tipo.startsWith("character")) {
        const rows = await lerComoDono<{ v: string }>(
          a,
          m.empresa,
          `SELECT "${coluna}"::text AS v FROM public.${tabela} WHERE "${coluna}" IS NOT NULL`,
        );
        for (const r of rows) {
          for (const segredo of SEGREDOS) {
            expect(r.v.includes(segredo), `${tabela}.${coluna}`).toBe(false);
          }
        }
      }
    }
    expect(varridas).toBeGreaterThanOrEqual(6);
    // Nem a auditoria, nem a proposta: o resumo e o nome saem só cifrados.
    const aud = await lerComoDono<{ n: number }>(
      a,
      m.empresa,
      `SELECT count(*)::int AS n FROM public.auditoria
        WHERE antes::text ~ 'Maria da Silva Sauro|11987650001|desconto de vinte'
           OR depois::text ~ 'Maria da Silva Sauro|11987650001|desconto de vinte'`,
    );
    expect(aud[0]?.n).toBe(0);
  });

  it("byte adulterado ou bytes copiados de outro campo: a leitura falha com 'dado_ilegivel'", async () => {
    const m = await mundoSecretaria(a);
    const c = await abrirConversa(s, m.empresa, { canal: "whatsapp", telefone: "11987650001" });
    const m1 = await s.conversas.gravarMensagemCliente(m.empresa, c.id, "oi");
    expect(m1.ok).toBe(true);
    const vez = await vezDe(m.empresa, c.id);
    await s.conversas.anexarHistorico(vez, "user", [{ type: "text", text: "oi" }]);
    await s.conversas.gravarMensagemCliente(m.empresa, c.id, "segunda");
    // 1. Byte do meio trocado.
    await lerComoDono(
      a,
      m.empresa,
      `UPDATE public.historico_modelo
          SET blocos = set_byte(blocos, 20, get_byte(blocos, 20) # 255) WHERE seq = 1`,
    );
    await expect(s.conversas.lerHistorico(m.empresa, c.id)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    // 2. Bytes de outro campo (o telefone cifrado da conversa) no lugar do texto da mensagem.
    await lerComoDono(
      a,
      m.empresa,
      `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto)
       SELECT empresa_id, id, 99, 'cliente', telefone FROM public.conversas WHERE id = $1`,
      [c.id],
    );
    await expect(s.conversas.transcricao(m.empresa, c.id)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    await expect(s.conversas.pendentesDoCliente(m.empresa, c.id)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    // 3. O erro não vaza texto: a mensagem é o código fixo.
    const e = await s.conversas.transcricao(m.empresa, c.id).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroSecretaria);
    expect((e as Error).message).toBe("dado_ilegivel");
  });

  it("dado cifrado de outra empresa (outra chave) também é ilegível", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    const ca = await abrirConversa(s, A.empresa);
    const cb = await abrirConversa(s, B.empresa);
    await s.conversas.gravarMensagemCliente(A.empresa, ca.id, "segredo de A");
    // Copia o texto cifrado de A para uma mensagem de B (como dono do banco).
    const [linhaA] = await lerComoDono<{ texto: Buffer }>(
      a,
      A.empresa,
      "SELECT texto FROM public.mensagens",
    );
    await lerComoDono(
      a,
      B.empresa,
      "INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto) VALUES ($1, $2, 1, 'cliente', $3)",
      [B.empresa, cb.id, linhaA?.texto],
    );
    await expect(s.conversas.transcricao(B.empresa, cb.id)).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// S15. configuração da secretária
// ---------------------------------------------------------------------------------------------

describe("S15. configuração da secretária", () => {
  const DADOS: DadosConfigSecretaria = {
    nomeAtendente: "Duda",
    tom: "informal",
    informarPrecos: true,
    informacoesNegocio: "Estacionamento ao lado. Aceitamos Pix.",
  };

  it("sem configuração: padrões (versão 0). Salvar cria a versão 1; salvar igual não muda nada", async () => {
    const m = await mundoSecretaria(a);
    expect(await s.config.lerConfigSecretaria(m.empresa)).toEqual({
      nomeAtendente: null,
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
      versao: 0,
    });
    const r1 = await s.config.salvarConfigSecretaria(m.empresa, a.ator, DADOS);
    expect(r1).toMatchObject({ ok: true, alterada: true, config: { ...DADOS, versao: 1 } });
    const r2 = await s.config.salvarConfigSecretaria(m.empresa, a.ator, DADOS);
    expect(r2).toMatchObject({ ok: true, alterada: false, config: { versao: 1 } });
    const r3 = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
      ...DADOS,
      tom: "formal",
    });
    expect(r3).toMatchObject({ ok: true, alterada: true, config: { tom: "formal", versao: 2 } });
    expect(await s.config.lerConfigSecretaria(m.empresa)).toMatchObject({
      tom: "formal",
      versao: 2,
    });
  });

  it("a auditoria guarda quem mudou e o antes e o depois; salvar igual não audita", async () => {
    const m = await mundoSecretaria(a);
    await s.config.salvarConfigSecretaria(m.empresa, a.ator, DADOS);
    await s.config.salvarConfigSecretaria(m.empresa, a.ator, DADOS);
    await s.config.salvarConfigSecretaria(m.empresa, a.ator, { ...DADOS, informarPrecos: false });
    const aud = await auditoriaDe(a, m.empresa, "secretaria_config");
    expect(aud.map((x) => [x.acao, x.ator_id])).toEqual([
      ["inserir", a.ator],
      ["alterar", a.ator],
    ]);
    expect(aud[1]?.antes).toMatchObject({ informar_precos: true, versao: 1 });
    expect(aud[1]?.depois).toMatchObject({ informar_precos: false, versao: 2 });
  });

  it("valida nome (letras, espaço, apóstrofo e hífen; até 40), tom, preços e texto (até 4.000)", async () => {
    const m = await mundoSecretaria(a);
    const ruins: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ nomeAtendente: "Ana3" }, "nome_atendente"],
      [{ nomeAtendente: "A".repeat(41) }, "nome_atendente"],
      [{ nomeAtendente: "<b>Ana</b>" }, "nome_atendente"],
      [{ nomeAtendente: "Ana\nMaria" }, "nome_atendente"],
      [{ tom: "gritado" }, "tom"],
      [{ informarPrecos: "sim" }, "informar_precos"],
      [{ informacoesNegocio: "x".repeat(4001) }, "informacoes_negocio"],
      [{ informacoesNegocio: "a\u0000b" }, "informacoes_negocio"],
    ];
    for (const [mudanca, campo] of ruins) {
      const r = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
        ...DADOS,
        ...mudanca,
      } as unknown as DadosConfigSecretaria);
      expect(r, JSON.stringify(mudanca)).toEqual({ ok: false, campo });
    }
    expect(await contar(a, m.empresa, "secretaria_config")).toBe(0);
    for (const nome of ["José Maria D'Ávila-Silva", "A".repeat(40), "  Duda  "]) {
      const r = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
        ...DADOS,
        nomeAtendente: nome,
      });
      expect(r.ok, nome).toBe(true);
    }
    const vazio = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
      ...DADOS,
      nomeAtendente: "  ",
      informacoesNegocio: "",
    });
    expect(vazio).toMatchObject({
      ok: true,
      config: { nomeAtendente: null, informacoesNegocio: null },
    });
    const cheio = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
      ...DADOS,
      informacoesNegocio: "ç".repeat(4000),
    });
    expect(cheio.ok).toBe(true);
  });

  it("os atores de sistema (secretária e link) não configuram: erro fixo e nada gravado", async () => {
    const m = await mundoSecretaria(a);
    for (const ator of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO]) {
      await expect(s.config.salvarConfigSecretaria(m.empresa, ator, DADOS)).rejects.toBeInstanceOf(
        ErroSecretariaConfig,
      );
      await expect(s.config.salvarConfigSecretaria(m.empresa, ator, DADOS)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
    }
    expect(await contar(a, m.empresa, "secretaria_config")).toBe(0);
  });

  it("a configuração é de uma empresa só", async () => {
    const A = await mundoSecretaria(a, { nome: "A" });
    const B = await mundoSecretaria(a, { nome: "B" });
    await s.config.salvarConfigSecretaria(A.empresa, a.ator, DADOS);
    expect((await s.config.lerConfigSecretaria(B.empresa)).versao).toBe(0);
    expect((await s.config.lerConfigSecretaria(A.empresa)).nomeAtendente).toBe("Duda");
    expect(parseContaId(a.ator)).toBe(a.ator);
  });
});
