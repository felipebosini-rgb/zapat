import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { contextoDonoDe } from "../src/db/modo-dono-conversas.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { TEXTO_ACAO_VENCIDA, type TipoReferencia } from "../src/dominio/modo-dono.ts";
import { diaUtil } from "../suite/datas.ts";
import { postarLogado } from "./ajudantes/acesso.ts";
import { sp } from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { ferramenta } from "./ajudantes/modelo-falso.ts";
import { auditoriaComCanal, envelhecerAcao, modoDonoDe } from "./ajudantes/modo-dono.ts";
import {
  type AmbienteDonoWeb,
  abrirAmbienteDonoWeb,
  fecharAmbienteDonoWeb,
  limparAmbienteDonoWeb,
} from "./ajudantes/modo-dono-web.ts";
import {
  abrirConversaOrc,
  type MundoOrc,
  mensagensDe,
  mundoOrcamentos,
  semearPedido,
} from "./ajudantes/orcamentos.ts";
import {
  avisosDe,
  CONTEXTO_TESTE,
  definirCota,
  MODELO_HAIKU,
  telefoneTeste,
  VERSAO_PROMPT_TESTE,
} from "./ajudantes/secretaria.ts";
import {
  EMAIL_DONO_A,
  entrarComo,
  entrarComoAdminAtuando,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import { obter } from "./ajudantes/web.ts";

/**
 * DC-E, o "pronto quando" da fatia 2.1b, pela tela e pelo banco: o dono escreve, o modelo falso
 * propõe a ação, o dono diz "sim" (ou não) e o banco muda do jeito certo. Só o modelo falso.
 */

const URL_DONO = "/painel/secretaria/dono";
const CONFIG_OK_DC_E = {
  nomeAtendente: "Ana",
  tom: "informal" as const,
  informarPrecos: true,
  informacoesNegocio: "Atendemos de segunda a sábado.",
};
const URL_MENSAGEM = "/painel/secretaria/dono/mensagem";

let w: AmbienteDonoWeb;
let mundo: MundoWeb;
let orc: MundoOrc;
let conversaCliente: Awaited<ReturnType<typeof abrirConversaOrc>>;
let orcId: string;

beforeAll(async () => {
  w = await abrirAmbienteDonoWeb();
});
afterAll(async () => {
  await fecharAmbienteDonoWeb(w);
});
beforeEach(async () => {
  await limparAmbienteDonoWeb(w);
  mundo = await montarMundoWeb(w);
  const salvou = await w.s.config.salvarConfigSecretaria(mundo.empA, w.db.ator, CONFIG_OK_DC_E);
  expect(salvou.ok).toBe(true);
  orc = await mundoOrcamentos(w.db, mundo.m);
  conversaCliente = await abrirConversaOrc(w.s, mundo.empA, { telefone: telefoneTeste(902) });
  orcId = await semearPedido(w.db, mundo.empA, conversaCliente, {
    servicoId: orc.mechas,
    tipoPreco: "sob_orcamento",
    precoTabela: 123_400,
    descricao: "Quero mechas",
  });
});

/** Código curto de uma referência, registrado na conversa do dono de `conta` (como o laço faz). */
async function codDo(conta: ContaId, tipo: TipoReferencia, id: string): Promise<string> {
  const modos = modoDonoDe(w.db);
  const aberta = await modos.conversas.abrirOuAcharConversaDono({
    empresaId: mundo.empA,
    contaId: conta,
    canal: "simulador",
    modeloInicial: MODELO_HAIKU,
    contextoEmpresa: CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
  });
  if (!aberta.ok) {
    throw new Error(`abertura recusada: ${aberta.motivo}`);
  }
  const r = await modos.acoes.registrarCodigos(contextoDonoDe(aberta.conversa), tipo, [id]);
  if (!r.ok) {
    throw new Error(`códigos recusados: ${r.motivo}`);
  }
  return r.codigos.get(id) ?? "";
}

async function sql<T extends Record<string, unknown>>(
  empresa: EmpresaId,
  consulta: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const { rows } = await c.query<T>(consulta, valores);
    return rows;
  });
}

describe("DC-E ponta a ponta (tela + laço + banco)", () => {
  it("DC-E1 aprovar o orçamento: resumo com 350,00, nada muda antes do sim; o sim envia 35000 centavos ao cliente", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([
      async () =>
        ferramenta("preparar_aprovacao", {
          orcamento: await codDo(mundo.contaDonoA, "orcamento", orcId),
          valor_escrito_pelo_dono: "350",
          validade_dias: 7,
        }),
    ]);
    const antes = await postarLogado(dono, URL_MENSAGEM, {
      texto: "Aprova o orçamento das mechas por 350, vale 7 dias",
    });
    expect(antes.statusCode).toBe(303);
    const g1 = await obter(dono, URL_DONO);
    expect(g1.body).toMatch(/350,00/);
    const estadoAntes = await sql<{ estado: string }>(
      mundo.empA,
      "SELECT estado FROM public.orcamentos WHERE id = $1",
      [orcId],
    );
    expect(estadoAntes[0]?.estado).toBe("esperando_dono");

    // O "sim" não chama o modelo: o número de pedidos fica igual (e é 1, o da proposta).
    const pedidosAntesDoSim = w.modelo().pedidos.length;
    expect(pedidosAntesDoSim).toBe(1);
    const sim = await postarLogado(dono, URL_MENSAGEM, { texto: "sim" });
    expect(sim.statusCode).toBe(303);
    const depois = await sql<{
      estado: string;
      valor_centavos: number;
      aprovado_por: string;
    }>(
      mundo.empA,
      "SELECT estado, valor_centavos, aprovado_por FROM public.orcamentos WHERE id = $1",
      [orcId],
    );
    expect(depois[0]).toMatchObject({
      estado: "enviado",
      valor_centavos: 35_000,
      aprovado_por: mundo.contaDonoA,
    });
    const msgs = await mensagensDe(w.db, mundo.empA, conversaCliente.id);
    expect(msgs.some((m) => m.autor === "secretaria" && m.texto.includes("350"))).toBe(true);
    const aud = await auditoriaComCanal(w.db, mundo.empA, "orcamentos");
    expect(aud.some((l) => l.ator_id === mundo.contaDonoA && l.canal === "modo_dono")).toBe(true);
    expect(w.modelo().pedidos).toHaveLength(pedidosAntesDoSim);
  });

  it("DC-E2 bloquear: o sim grava 14:00-16:00, a agenda do dia mostra o bloqueio e a auditoria leva conta e canal", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const dia = diaUtil(new Date(), 1).iso;
    w.usar([
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: await codDo(mundo.contaDonoA, "profissional", mundo.m.profissional),
          dia,
          dia_inteiro: false,
          hora_inicio: "14:00",
          hora_fim: "16:00",
          titulo: "Médico",
        }),
    ]);
    await postarLogado(dono, URL_MENSAGEM, {
      texto: "Bloqueia amanhã das 14 às 16 pra Ju, vou ao médico",
    });
    w.usar([]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "sim" });
    const linhas = await sql<{ titulo: string; inicio: Date; fim: Date }>(
      mundo.empA,
      "SELECT titulo, lower(periodo) AS inicio, upper(periodo) AS fim FROM public.bloqueios WHERE titulo = 'Médico'",
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.inicio.getTime()).toBe(sp(dia, "14:00").getTime());
    expect(linhas[0]?.fim.getTime()).toBe(sp(dia, "16:00").getTime());
    const agenda = await obter(dono, `/painel/agenda?data=${dia}`);
    expect(agenda.body).toContain("Médico");
    const aud = await auditoriaComCanal(w.db, mundo.empA, "bloqueios");
    expect(aud.some((l) => l.ator_id === mundo.contaDonoA && l.canal === "modo_dono")).toBe(true);
  });

  it("DC-E3 'não, deixa' não grava nada e a ação fica descartada", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const dia = diaUtil(new Date(), 1).iso;
    w.usar([
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: await codDo(mundo.contaDonoA, "profissional", mundo.m.profissional),
          dia,
          dia_inteiro: false,
          hora_inicio: "14:00",
          hora_fim: "16:00",
          titulo: "Médico",
        }),
    ]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "Bloqueia amanhã das 14 às 16" });
    w.usar([]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "não, deixa" });
    const bloq = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.bloqueios WHERE titulo = 'Médico'",
    );
    expect(bloq[0]?.n).toBe(0);
    const acoes = await sql<{ estado: string }>(
      mundo.empA,
      "SELECT estado FROM public.acoes_dono WHERE conta_id = $1 ORDER BY id DESC LIMIT 1",
      [mundo.contaDonoA],
    );
    expect(acoes[0]?.estado).toBe("descartada");
  });

  it("DC-E4 o sim depois de 16 minutos não grava e mostra o texto de ação vencida; com 14 minutos grava", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const dia = diaUtil(new Date(), 1).iso;
    const preparo = (): void => {
      w.usar([
        async () =>
          ferramenta("preparar_bloqueio", {
            profissional: await codDo(mundo.contaDonoA, "profissional", mundo.m.profissional),
            dia,
            dia_inteiro: false,
            hora_inicio: "14:00",
            hora_fim: "16:00",
            titulo: "Médico",
          }),
      ]);
    };
    const acaoDaConta = async (): Promise<string> => {
      const r = await sql<{ id: string }>(
        mundo.empA,
        "SELECT id FROM public.acoes_dono WHERE conta_id = $1 ORDER BY id DESC LIMIT 1",
        [mundo.contaDonoA],
      );
      return r[0]?.id ?? "";
    };

    preparo();
    await postarLogado(dono, URL_MENSAGEM, { texto: "Bloqueia amanhã das 14 às 16" });
    await envelhecerAcao(w.db, mundo.empA, mundo.contaDonoA, await acaoDaConta(), 16);
    w.usar([]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "sim" });
    const semGravar = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.bloqueios WHERE titulo = 'Médico'",
    );
    expect(semGravar[0]?.n).toBe(0);
    const g = await obter(dono, URL_DONO);
    expect(g.body).toContain(TEXTO_ACAO_VENCIDA);

    // Segunda ação, com 14 minutos: o sim grava.
    preparo();
    await postarLogado(dono, URL_MENSAGEM, { texto: "Bloqueia amanhã das 14 às 16 de novo" });
    await envelhecerAcao(w.db, mundo.empA, mundo.contaDonoA, await acaoDaConta(), 14);
    w.usar([]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "sim" });
    const comGravar = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.bloqueios WHERE titulo = 'Médico'",
    );
    expect(comGravar[0]?.n).toBe(1);
  });

  it("DC-E5 o administrador atuando grava o bloqueio como ele mesmo (auditoria com a conta dele)", async () => {
    const adm = await entrarComoAdminAtuando(w, mundo.empA);
    const dia = diaUtil(new Date(), 1).iso;
    w.usar([
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: await codDo(adm.contaId, "profissional", mundo.m.profissional),
          dia,
          dia_inteiro: false,
          hora_inicio: "14:00",
          hora_fim: "16:00",
          titulo: "Médico",
        }),
    ]);
    await postarLogado(adm.s, URL_MENSAGEM, { texto: "Bloqueia amanhã das 14 às 16" });
    w.usar([]);
    await postarLogado(adm.s, URL_MENSAGEM, { texto: "sim" });
    const bloq = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.bloqueios WHERE titulo = 'Médico'",
    );
    expect(bloq[0]?.n).toBe(1);
    const aud = await auditoriaComCanal(w.db, mundo.empA, "bloqueios");
    expect(aud.some((l) => l.ator_id === adm.contaId && l.canal === "modo_dono")).toBe(true);
  });

  it("DC-E6 com cota de 1 conversa, a conversa do dono não entra na cota, nas conversas de teste nem nos avisos de cota", async () => {
    await definirCota(w.db, mundo.empA, 1);
    const antesUso = await w.s.conversas.usoDoMes(mundo.empA);
    const antesTeste = await w.s.conversas.conversasDeTeste(mundo.empA, 20);
    // Controle: a cota está em 1, e a conversa do cliente (do simulador, no beforeEach) aparece nas
    // conversas de teste. A cota só conta conversas de fora do teste (conta_na_cota = NOT teste), então
    // o que prova que a conversa do dono fica fora é: a tabela `conversas` não muda e a cota não sobe.
    expect(antesUso?.cota).toBe(1);
    expect(antesTeste.length).toBeGreaterThanOrEqual(1);
    const antesConversas = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.conversas",
    );

    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([
      async () =>
        ferramenta("preparar_aprovacao", {
          orcamento: await codDo(mundo.contaDonoA, "orcamento", orcId),
          valor_escrito_pelo_dono: "350",
          validade_dias: 7,
        }),
    ]);
    await postarLogado(dono, URL_MENSAGEM, {
      texto: "Aprova o orçamento das mechas por 350, vale 7 dias",
    });
    w.usar([]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "sim" });

    const depoisConversas = await sql<{ n: number }>(
      mundo.empA,
      "SELECT count(*)::int AS n FROM public.conversas",
    );
    expect(depoisConversas[0]?.n).toBe(antesConversas[0]?.n);
    const depoisUso = await w.s.conversas.usoDoMes(mundo.empA);
    expect(depoisUso?.conversasNaCota).toBe(antesUso?.conversasNaCota);
    expect(depoisUso?.excedentes).toBe(antesUso?.excedentes);
    expect(depoisUso?.conversasDeTeste).toBe(antesUso?.conversasDeTeste);
    const depoisTeste = await w.s.conversas.conversasDeTeste(mundo.empA, 20);
    expect(depoisTeste.length).toBe(antesTeste.length);
    expect(await avisosDe(w.db, mundo.empA)).toEqual([]);
    // E a aprovação de fato aconteceu (senão o teste não diz nada sobre a cota).
    const estado = await sql<{ estado: string }>(
      mundo.empA,
      "SELECT estado FROM public.orcamentos WHERE id = $1",
      [orcId],
    );
    expect(estado[0]?.estado).toBe("enviado");
  });
});
