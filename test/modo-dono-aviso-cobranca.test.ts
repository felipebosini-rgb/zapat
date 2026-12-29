import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import { alterarServico } from "../src/db/configuracao.ts";
import type { EntradaMudanca, ServicoDaConfiguracao } from "../src/db/modo-dono-acoes.ts";
import type { VezDono } from "../src/db/modo-dono-conversas.ts";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import { FECHO_DO_RESUMO, textoDaFalha } from "../src/dominio/modo-dono.ts";
import type { TipoPreco } from "../src/dominio/orcamentos.ts";
import { podeCobrarAoReservar } from "../src/dominio/orcamentos.ts";
import {
  type AmbienteFerramentasDono,
  executarFerramentaDono,
} from "../src/modo-dono/ferramentas-dono.ts";
import { type LinhaDePreco, montarPreco } from "../src/modo-dono/mudancas-conversa.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  cifradoDeTeste,
  comoDonoAtor,
  decifradoDeTeste,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
  semearServico,
} from "./ajudantes/agenda.ts";
import { ferramentas } from "./ajudantes/modelo-falso.ts";
import {
  abrirConversaDono,
  type CenaDono,
  cenaDono,
  lerComoConta,
  type MundoLacoDono,
  montarLacoDono,
  vezDono,
} from "./ajudantes/modo-dono.ts";
import { ligarConexao } from "./ajudantes/pagamento.ts";

/**
 * PR G, etapa 2 (briefing b2a-prG-etapa2-aviso-cobranca.md): o resumo do "sim" avisa que mudar a forma
 * do preço por mensagem desliga a cobrança ao reservar, e o "sim" confere esse aviso antes de gravar.
 * Os casos G2 a G12 do briefing. "Cobra" = `cobrar_online` com 8000 fixo.
 */

const AVISO_UM =
  "Corte deixa de cobrar ao reservar e passa a ser pago no local, porque só serviço de preço fixo cobra ao reservar.";
const AVISO_DOIS =
  "Corte e Barba deixam de cobrar ao reservar e passam a ser pagos no local, porque só serviço de preço fixo cobra ao reservar.";
const FRASE_DA_EPOCA = "Quem já marcou mantém o preço da época.";

function servicoDeTeste(
  nome: string,
  o: {
    readonly id: string;
    readonly preco: number;
    readonly tipo: TipoPreco;
    readonly cobra?: boolean;
  },
): ServicoDaConfiguracao {
  return {
    id: o.id,
    codigo: `S-${nome}`,
    nome,
    duracaoMin: 30,
    precoCentavos: o.preco,
    tipoPreco: o.tipo,
    ativo: true,
    descontoMaximoPct: null,
    perguntasDoOrcamento: [],
    ...(o.cobra === true ? { cobrarOnline: true as const } : {}),
  };
}

function entradaDe(linhas: readonly LinhaDePreco[]): EntradaMudanca {
  const r = montarPreco(linhas, null);
  if (r.tipo !== "mudanca") {
    throw new Error("o teste esperava mudança, veio nada_muda");
  }
  return r.entrada;
}

// ---------------------------------------------------------------------------------------------
// G10: a conta, num lugar só
// ---------------------------------------------------------------------------------------------

describe("G10 podeCobrarAoReservar", () => {
  it.each<[TipoPreco, number, boolean]>([
    ["fixo", 1, true],
    ["fixo", 0, false],
    ["a_partir_de", 8000, false],
    ["sob_orcamento", 8000, false],
  ])("%s com %i centavos → %s", (tipo, centavos, esperado) => {
    expect(podeCobrarAoReservar(tipo, centavos)).toBe(esperado);
  });
});

// ---------------------------------------------------------------------------------------------
// G2 (texto), G3, G4 e G2f: o resumo de `montarPreco`, puro
// ---------------------------------------------------------------------------------------------

describe("aviso no resumo (puro)", () => {
  const CORTE = randomUUID();
  const BARBA = randomUUID();

  it("G2a: Corte cobra e vira a partir de sem valor novo: a frase do aviso é a última antes do fecho", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    const e = entradaDe([{ servico: corte, precoCentavos: 8000, tipoPreco: "a_partir_de" }]);
    expect(e.resumo).toBe(
      `Mudar o preço de Corte de R$ 80,00 para a partir de R$ 80,00. ${FRASE_DA_EPOCA} ${AVISO_UM}`,
    );
    expect(e.cobrancasAvisadas).toEqual([CORTE]);
  });

  it("G2b: Corte cobra e vira sob orçamento: o aviso também", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    const e = entradaDe([{ servico: corte, precoCentavos: 8000, tipoPreco: "sob_orcamento" }]);
    expect(e.resumo).toBe(
      `Mudar o preço de Corte de R$ 80,00 para sob orçamento. ${FRASE_DA_EPOCA} ${AVISO_UM}`,
    );
    expect(e.cobrancasAvisadas).toEqual([CORTE]);
  });

  it("G2d: Corte e Barba cobram e viram a partir de na mesma chamada: frase no plural", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    const barba = servicoDeTeste("Barba", { id: BARBA, preco: 5000, tipo: "fixo", cobra: true });
    const e = entradaDe([
      { servico: corte, precoCentavos: 8000, tipoPreco: "a_partir_de" },
      { servico: barba, precoCentavos: 5000, tipoPreco: "a_partir_de" },
    ]);
    expect(e.resumo).toBe(
      `Mudar 2 preços: Corte de R$ 80,00 para a partir de R$ 80,00; Barba de R$ 50,00 para a partir de R$ 50,00. ${FRASE_DA_EPOCA} ${AVISO_DOIS}`,
    );
    expect(e.cobrancasAvisadas).toEqual([CORTE, BARBA]);
  });

  it("G2e: Corte cobra e vira a partir de; Barba não cobra e muda para 6000: frase só com Corte, e a lista só com ele", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    const barba = servicoDeTeste("Barba", { id: BARBA, preco: 5000, tipo: "fixo" });
    const e = entradaDe([
      { servico: corte, precoCentavos: 8000, tipoPreco: "a_partir_de" },
      { servico: barba, precoCentavos: 6000, tipoPreco: "fixo" },
    ]);
    expect(e.resumo).toBe(
      `Mudar 2 preços: Corte de R$ 80,00 para a partir de R$ 80,00; Barba de R$ 50,00 para R$ 60,00. ${FRASE_DA_EPOCA} ${AVISO_UM}`,
    );
    expect(e.cobrancasAvisadas).toEqual([CORTE]);
  });

  it("G2f: o aviso de D45 (informações citam o preço antigo) vem antes; o da cobrança é a última frase", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    const r = montarPreco(
      [{ servico: corte, precoCentavos: 8000, tipoPreco: "a_partir_de" }],
      "Corte por R$ 80,00 no salão.",
    );
    expect(r.tipo).toBe("mudanca");
    if (r.tipo !== "mudanca") {
      return;
    }
    const d45 =
      "O texto de informações ainda cita R$ 80,00 e não muda com este sim; ajuste esse texto no painel.";
    expect(r.entrada.resumo).toBe(
      `Mudar o preço de Corte de R$ 80,00 para a partir de R$ 80,00. ${FRASE_DA_EPOCA} ${d45} ${AVISO_UM}`,
    );
  });

  it("G3: fixo 9000 e fixo 1 centavo continuam cobrando: resumo sem a frase e entrada sem a chave", () => {
    const corte = servicoDeTeste("Corte", { id: CORTE, preco: 8000, tipo: "fixo", cobra: true });
    for (const preco of [9000, 1]) {
      const r = montarPreco([{ servico: corte, precoCentavos: preco, tipoPreco: "fixo" }], null);
      expect(r.tipo).toBe("mudanca");
      if (r.tipo !== "mudanca") {
        return;
      }
      expect(r.entrada.resumo).not.toContain("cobrar ao reservar");
      expect(r.entrada).not.toHaveProperty("cobrancasAvisadas");
    }
  });

  it("G4: serviço que não cobra vira a partir de: a mesma entrada de hoje, sem a chave cobrancasAvisadas", () => {
    const barba = servicoDeTeste("Barba", { id: BARBA, preco: 5000, tipo: "fixo" });
    const r = montarPreco(
      [{ servico: barba, precoCentavos: 5000, tipoPreco: "a_partir_de" }],
      null,
    );
    expect(r).toEqual({
      tipo: "mudanca",
      entrada: {
        tipo: "mudar_preco",
        itens: [
          {
            alvo: "servico",
            id: BARBA,
            nome: "Barba",
            antes: { tipoPreco: "fixo" },
            depois: { tipoPreco: "a_partir_de" },
          },
        ],
        resumo: `Mudar o preço de Barba de R$ 50,00 para a partir de R$ 50,00. ${FRASE_DA_EPOCA}`,
        rotulo: "Barba: a partir de R$ 50,00",
      },
    });
    if (r.tipo === "mudanca") {
      expect(r.entrada).not.toHaveProperty("cobrancasAvisadas");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Com banco: preparar_preco, o "sim" e a conferência
// ---------------------------------------------------------------------------------------------

interface Saida {
  readonly erro: boolean;
  readonly json: Record<string, unknown>;
}

function ambienteDe(v: VezDono, acoes: AmbienteFerramentasDono["acoes"]): AmbienteFerramentasDono {
  return {
    ctx: { empresaId: v.empresaId, contaId: v.contaId, conversaDonoId: v.conversaDonoId },
    vez: v,
    acoes,
    mensagensDoDono: [],
    log: {
      error: () => undefined,
    },
    pedirReforco: async () => "nao_disponivel",
    turno: { preparou: false, resumo: null },
  };
}

describe("com banco: o aviso, o sim e a conferência", () => {
  let a: Ambiente;
  let c: CenaDono;
  let amb: AmbienteFerramentasDono;

  beforeAll(async () => {
    a = await abrirAmbiente();
  });
  afterAll(async () => {
    await fecharAmbiente(a);
  });

  /** Ajusta o estado do mundo como o dono teria deixado (como dono, com FORCE RLS). */
  async function ajustar(sql: string, valores: unknown[] = []): Promise<void> {
    await comoDonoAtor(a.dono, c.empresa, c.conta, async (q) => {
      await q.query(sql, valores);
    });
  }

  async function consulta<T extends Record<string, unknown>>(
    sql: string,
    valores: unknown[] = [],
  ): Promise<T[]> {
    return lerComoConta<T>(a, c.empresa, c.conta, sql, valores);
  }

  /** Cada chamada começa um turno novo, com as mensagens do dono que valem para o preço. */
  async function rodar(
    nome: string,
    entrada: unknown,
    mensagens: readonly string[] = [],
  ): Promise<Saida> {
    const alvo = {
      ...amb,
      mensagensDoDono: mensagens,
      turno: { preparou: false, resumo: null },
    };
    const r = await executarFerramentaDono(alvo, nome, entrada);
    return { erro: r.erro, json: JSON.parse(r.conteudo) as Record<string, unknown> };
  }

  async function codigoDe(nomeDoServico: string): Promise<string> {
    const saida = await rodar("ver_configuracao", { assunto: "servicos" });
    const servicos = saida.json.servicos as Array<{ codigo: string; nome: string }>;
    return servicos.find((s) => s.nome === nomeDoServico)?.codigo ?? "";
  }

  async function acoesAbertas(): Promise<Array<{ tipo: string; estado: string }>> {
    return consulta<{ tipo: string; estado: string }>(
      "SELECT tipo, estado FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'aberta'",
      [c.empresa],
    );
  }

  /** A ação aberta (só pode haver uma) e o "sim" dela. */
  async function idDaAcaoAberta(): Promise<string> {
    const abertas = await consulta<{ id: string }>(
      "SELECT id FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'aberta'",
      [c.empresa],
    );
    expect(abertas).toHaveLength(1);
    return abertas[0]?.id ?? "";
  }

  async function sim(): Promise<Awaited<ReturnType<typeof amb.acoes.executarAcao>>> {
    return amb.acoes.executarAcao(amb.ctx, await idDaAcaoAberta());
  }

  async function estadoDoServico(
    id: string,
  ): Promise<{ preco: number; tipo: string; cobra: boolean }> {
    const linhas = await consulta<{
      preco_centavos: number;
      tipo_preco: string;
      cobrar_online: boolean;
    }>("SELECT preco_centavos, tipo_preco, cobrar_online FROM public.servicos WHERE id = $1", [id]);
    const l = linhas[0];
    return {
      preco: Number(l?.preco_centavos),
      tipo: String(l?.tipo_preco),
      cobra: l?.cobrar_online === true,
    };
  }

  const estadoDoCorte = (): Promise<{ preco: number; tipo: string; cobra: boolean }> =>
    estadoDoServico(c.servico);

  /** Semeia a Barba (preço fixo) e, se `cobra`, liga a cobrança dela. Devolve o id. */
  async function semearBarba(cobra: boolean, preco = 5000): Promise<string> {
    const id = await semearServico(a, c.empresa, { nome: "Barba", precoCentavos: preco });
    if (cobra) {
      await ajustar("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [id]);
    }
    return id;
  }

  /** Os dados (decifrados) da ação, como a ação os guardou. */
  async function dadosDaAcao(acaoId: string): Promise<Record<string, unknown>> {
    const linhas = await consulta<{ dados: Buffer }>(
      "SELECT dados FROM public.acoes_dono WHERE id = $1",
      [acaoId],
    );
    const bruto = linhas[0]?.dados;
    expect(bruto).toBeDefined();
    return JSON.parse(decifradoDeTeste(c.empresa, "acoes_dono.dados", bruto as Buffer)) as Record<
      string,
      unknown
    >;
  }

  /** Regrava os dados da ação (molde `reescreverDados` de `modo-dono-cancelar-pago`). */
  async function reescreverDados(acaoId: string, dados: Record<string, unknown>): Promise<void> {
    const json = JSON.stringify(dados);
    await comoDonoAtor(a.dono, c.empresa, c.conta, async (q) => {
      await q.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
      await q.query("UPDATE public.acoes_dono SET dados = $2 WHERE id = $1", [
        acaoId,
        cifradoDeTeste(c.empresa, "acoes_dono.dados", json),
      ]);
      await q.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
    });
  }

  /**
   * `aplicar` direto, sem a rota da ação (como `pagamento-preco`): uma ação de mudança de preço nasce
   * e vai a executando. `cobrancasAvisadas` ausente = a chamada sem a lista (só o Modo Dono manda).
   */
  async function aplicarDireto(
    itens: Parameters<ReturnType<typeof criarMudancasConfig>["aplicar"]>[1]["itens"],
    cobrancasAvisadas?: readonly string[],
  ) {
    const acaoId = await comoDonoAtor(a.dono, c.empresa, c.conta, async (q) => {
      // Como `pagamento-preco`: nasce aberta e passa a executando (o gatilho não aceita nascer executando).
      const { rows } = await q.query<{ id: string }>(
        `INSERT INTO public.acoes_dono
           (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
         VALUES ($1, $2, $3, 'mudar_preco', $4, $5,
                 (SELECT COALESCE(MAX(seq_resumo), 0) + 1 FROM public.acoes_dono WHERE conversa_dono_id = $2))
         RETURNING id`,
        [
          c.empresa,
          amb.ctx.conversaDonoId,
          c.conta,
          cifradoDeTeste(c.empresa, "acoes_dono.dados", "{}"),
          cifradoDeTeste(c.empresa, "acoes_dono.resumo", "Mudar o preço do Corte."),
        ],
      );
      const id = String(rows[0]?.id);
      await q.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
      return id;
    });
    return comCanalDeAuditoria("modo_dono", () =>
      a.comEmpresa(
        c.empresa,
        (tx) =>
          criarMudancasConfig({ comEmpresa: a.comEmpresa }).aplicar(tx, {
            empresaId: c.empresa,
            contaId: c.conta,
            acaoId,
            tipo: "mudar_preco",
            itens,
            resumo: "Mudar o preço do Corte.",
            ...(cobrancasAvisadas !== undefined ? { cobrancasAvisadas } : {}),
          }),
        { atorId: c.conta },
      ),
    );
  }

  beforeEach(async () => {
    await limparTudo(a);
    c = await cenaDono(a);
    const vez = await vezDono(c, await abrirConversaDono(c));
    amb = ambienteDe(vez, c.m.acoes);
    await ajustar(
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [c.empresa],
    );
    await ajustar(
      "UPDATE public.secretaria_config SET nome_atendente = 'Bia', tom = 'informal', informar_precos = true, informacoes_negocio = NULL WHERE empresa_id = $1",
      [c.empresa],
    );
    // Corte: R$ 80,00 fixo, cobrando ao reservar.
    await ajustar(
      "UPDATE public.servicos SET preco_centavos = 8000, tipo_preco = 'fixo', cobrar_online = true WHERE id = $1",
      [c.servico],
    );
  });

  it("G2a: Corte cobra e vira a partir de sem valor novo; o resumo avisa; o sim desliga e grava uma linha com dinheiro", async () => {
    const cod = await codigoDe("Corte");
    const r = await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    expect(r.json.preparado).toBe(true);
    expect(String(r.json.resumo)).toBe(
      `Mudar o preço de Corte de R$ 80,00 para a partir de R$ 80,00. ${FRASE_DA_EPOCA} ${AVISO_UM} ${FECHO_DO_RESUMO}`,
    );
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
    const exec = await sim();
    expect(exec).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "a_partir_de", cobra: false });
    const linhas = await consulta<{ dinheiro: boolean }>(
      "SELECT dinheiro FROM public.mudancas_config WHERE empresa_id = $1",
      [c.empresa],
    );
    expect(linhas).toEqual([{ dinheiro: true }]);
  });

  it("G2b: Corte cobra e vira sob orçamento: o aviso no resumo; o sim desliga", async () => {
    const cod = await codigoDe("Corte");
    const r = await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "sob_orcamento" }] }, [
      "corte agora é sob orçamento",
    ]);
    expect(String(r.json.resumo)).toContain(AVISO_UM);
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "sob_orcamento", cobra: false });
  });

  it('G2c: "Corte agora é 0" é recusado com preco_zero; nenhuma ação aberta; a cobrança segue', async () => {
    const cod = await codigoDe("Corte");
    const r = await rodar(
      "preparar_preco",
      { itens: [{ servico: cod, valor_escrito_pelo_dono: "0", tipo: "manter" }] },
      ["corte agora é 0"],
    );
    expect(r.json.erro).toBe("preco_zero");
    expect(await acoesAbertas()).toEqual([]);
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
  });

  it("G2d: Corte e Barba cobram e viram a partir de na mesma chamada: frase no plural; os dois desligam", async () => {
    await semearBarba(true, 5000);
    const codCorte = await codigoDe("Corte");
    const codBarba = await codigoDe("Barba");
    const r = await rodar(
      "preparar_preco",
      {
        itens: [
          { servico: codCorte, tipo: "a_partir_de" },
          { servico: codBarba, tipo: "a_partir_de" },
        ],
      },
      ["corte e barba a partir de"],
    );
    expect(String(r.json.resumo)).toContain(
      `Mudar 2 preços: Corte de R$ 80,00 para a partir de R$ 80,00; Barba de R$ 50,00 para a partir de R$ 50,00. ${FRASE_DA_EPOCA} ${AVISO_DOIS}`,
    );
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect((await estadoDoCorte()).cobra).toBe(false);
    const barba = (
      await consulta<{ id: string }>(
        "SELECT id FROM public.servicos WHERE empresa_id = $1 AND nome = 'Barba'",
        [c.empresa],
      )
    )[0];
    expect((await estadoDoServico(barba?.id ?? "")).cobra).toBe(false);
  });

  it("G2e: Corte cobra e vira a partir de; Barba não cobra e vai a 6000: o resumo fala só do Corte; o sim grava as duas", async () => {
    const barbaId = await semearBarba(false, 5000);
    const codCorte = await codigoDe("Corte");
    const codBarba = await codigoDe("Barba");
    const r = await rodar(
      "preparar_preco",
      {
        itens: [
          { servico: codCorte, tipo: "a_partir_de" },
          { servico: codBarba, valor_escrito_pelo_dono: "60", tipo: "manter" },
        ],
      },
      ["corte a partir de; barba 60"],
    );
    expect(String(r.json.resumo)).toContain(
      `Mudar 2 preços: Corte de R$ 80,00 para a partir de R$ 80,00; Barba de R$ 50,00 para R$ 60,00. ${FRASE_DA_EPOCA} ${AVISO_UM}`,
    );
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoServico(barbaId)).toEqual({ preco: 6000, tipo: "fixo", cobra: false });
    expect((await estadoDoCorte()).cobra).toBe(false);
  });

  it("G2f: com as informações do negócio citando R$ 80,00, o aviso de D45 vem antes e o da cobrança fecha o resumo", async () => {
    await ajustar(
      "UPDATE public.secretaria_config SET informacoes_negocio = 'Corte por R$ 80,00 no salão.' WHERE empresa_id = $1",
      [c.empresa],
    );
    const cod = await codigoDe("Corte");
    const r = await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    const resumo = String(r.json.resumo);
    const d45 =
      "O texto de informações ainda cita R$ 80,00 e não muda com este sim; ajuste esse texto no painel.";
    expect(resumo.indexOf(d45)).toBeGreaterThan(-1);
    expect(resumo.indexOf(d45)).toBeLessThan(resumo.indexOf(AVISO_UM));
    expect(resumo.endsWith(`${AVISO_UM} ${FECHO_DO_RESUMO}`)).toBe(true);
  });

  it("G3: 9000 fixo e depois 1 centavo: o resumo não cita a cobrança, segue cobrando, e a ação não guarda a lista", async () => {
    const cod = await codigoDe("Corte");
    const noventa = await rodar(
      "preparar_preco",
      { itens: [{ servico: cod, valor_escrito_pelo_dono: "90", tipo: "manter" }] },
      ["corte 90"],
    );
    expect(String(noventa.json.resumo)).not.toContain("cobrar ao reservar");
    const idNoventa = await idDaAcaoAberta();
    expect(await dadosDaAcao(idNoventa)).not.toHaveProperty("cobrancasAvisadas");
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 9000, tipo: "fixo", cobra: true });

    const centavo = await rodar(
      "preparar_preco",
      { itens: [{ servico: cod, valor_escrito_pelo_dono: "0,01", tipo: "manter" }] },
      ["corte 0,01"],
    );
    expect(String(centavo.json.resumo)).not.toContain("cobrar ao reservar");
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 1, tipo: "fixo", cobra: true });
  });

  it("G5: sem cobrar no preparo; a cobrança é ligada antes do sim: ja_alterado, e nada muda", async () => {
    await ajustar("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [c.servico]);
    const cod = await codigoDe("Corte");
    const r = await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    expect(String(r.json.resumo)).not.toContain("cobrar ao reservar");
    await ajustar("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [c.servico]);
    const exec = await sim();
    expect(exec).toMatchObject({
      ok: true,
      estado: "falhou",
      resultado: "ja_alterado",
      texto: textoDaFalha("ja_alterado", "mudar_preco"),
    });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
    const mudancas = await consulta<{ id: string }>(
      "SELECT id FROM public.mudancas_config WHERE empresa_id = $1",
      [c.empresa],
    );
    expect(mudancas).toEqual([]);
    const avisos = await consulta<{ id: string }>(
      "SELECT id FROM public.avisos_email WHERE empresa_id = $1",
      [c.empresa],
    );
    expect(avisos).toEqual([]);
  });

  it("G5b: depois do G5, o dono repete o pedido: o resumo avisa; o sim grava e desliga", async () => {
    await ajustar("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [c.servico]);
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    await ajustar("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [c.servico]);
    expect(await sim()).toMatchObject({ resultado: "ja_alterado" });

    const de_novo = await rodar(
      "preparar_preco",
      { itens: [{ servico: cod, tipo: "a_partir_de" }] },
      ["corte vira a partir de"],
    );
    expect(String(de_novo.json.resumo)).toContain(AVISO_UM);
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "a_partir_de", cobra: false });
  });

  it("G6: o resumo avisou; a cobrança é desligada no painel; o sim grava sem erro", async () => {
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    await ajustar("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [c.servico]);
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "a_partir_de", cobra: false });
  });

  it("G7: a ação regravada sem a chave cobrancasAvisadas: ja_alterado, e nada muda", async () => {
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    const acaoId = await idDaAcaoAberta();
    const dados = await dadosDaAcao(acaoId);
    expect(dados.cobrancasAvisadas).toEqual([c.servico]);
    const semChave: Record<string, unknown> = { ...dados };
    delete semChave.cobrancasAvisadas;
    await reescreverDados(acaoId, semChave);
    expect(await sim()).toMatchObject({ resultado: "ja_alterado" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
  });

  it.each<[string, unknown]>([
    ["texto no lugar da lista", "x"],
    ["lista de número", [1]],
    ["uuid inválido", ["não-uuid"]],
  ])("G7b: cobrancasAvisadas com %s é dado_invalido; nada muda", async (_nome, valor) => {
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    const acaoId = await idDaAcaoAberta();
    await reescreverDados(acaoId, { ...(await dadosDaAcao(acaoId)), cobrancasAvisadas: valor });
    expect(await sim()).toMatchObject({ ok: true, estado: "falhou", resultado: "dado_invalido" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
  });

  it("G7b: cobrancasAvisadas com o id do Corte e um não-uuid é dado_invalido; nada muda", async () => {
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    const acaoId = await idDaAcaoAberta();
    await reescreverDados(acaoId, {
      ...(await dadosDaAcao(acaoId)),
      cobrancasAvisadas: [c.servico, "não-uuid"],
    });
    expect(await sim()).toMatchObject({ ok: true, estado: "falhou", resultado: "dado_invalido" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
  });

  it("G7c: dois serviços cobram e a lista só tem um: ja_alterado, e nenhum dos dois muda", async () => {
    const barbaId = await semearBarba(true, 5000);
    const codCorte = await codigoDe("Corte");
    const codBarba = await codigoDe("Barba");
    await rodar(
      "preparar_preco",
      {
        itens: [
          { servico: codCorte, tipo: "a_partir_de" },
          { servico: codBarba, tipo: "a_partir_de" },
        ],
      },
      ["corte e barba a partir de"],
    );
    const acaoId = await idDaAcaoAberta();
    await reescreverDados(acaoId, {
      ...(await dadosDaAcao(acaoId)),
      cobrancasAvisadas: [c.servico],
    });
    expect(await sim()).toMatchObject({ resultado: "ja_alterado" });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
    expect(await estadoDoServico(barbaId)).toEqual({ preco: 5000, tipo: "fixo", cobra: true });
  });

  it("G8: aplicar chamado sem cobrancasAvisadas (como em pagamento-preco) grava e desliga, como hoje", async () => {
    const r = await aplicarDireto([
      {
        alvo: "servico",
        id: c.servico,
        nome: "Corte",
        antes: { tipoPreco: "fixo" },
        depois: { tipoPreco: "a_partir_de" },
      },
    ]);
    expect(r).toMatchObject({ ok: true });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "a_partir_de", cobra: false });
  });

  it("G9: desfazer pelo painel depois do G2a volta a 8000 fixo, cobrando", async () => {
    const cod = await codigoDe("Corte");
    await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
    const mudanca = (
      await consulta<{ id: string }>(
        "SELECT id FROM public.mudancas_config WHERE empresa_id = $1 ORDER BY criado_em DESC LIMIT 1",
        [c.empresa],
      )
    )[0];
    const desfeito = await criarMudancasConfig({ comEmpresa: a.comEmpresa }).desfazer(
      c.empresa,
      c.conta,
      mudanca?.id ?? "",
    );
    expect(desfeito).toMatchObject({ ok: true });
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
  });

  it("G11: ver_configuracao dos serviços com Corte cobrando não mostra cobrarOnline nem cobrar_online", async () => {
    const r = await rodar("ver_configuracao", { assunto: "servicos" });
    const texto = JSON.stringify(r.json);
    expect(texto).toContain("Corte");
    expect(texto).not.toContain("cobrarOnline");
    expect(texto).not.toContain("cobrar_online");
  });

  it("G12: a fila do laço: dois pedidos no mesmo turno (horário de sábado e forma do Corte); a cobrança ligada entre a mensagem e o 1º sim faz o 2º resumo, montado depois, trazer o aviso; o 2º sim grava e desliga", async () => {
    const pedidos = async (m: MundoLacoDono) =>
      ferramentas([
        {
          nome: "preparar_horario",
          entrada: {
            dias: ["sabado"],
            intervalos: [{ inicio: "09:00", fim: "14:00" }],
            toda_semana: true,
          },
        },
        {
          nome: "preparar_preco",
          entrada: {
            itens: [{ servico: await m.cod("servico", m.c.servico), tipo: "a_partir_de" }],
          },
        },
      ]);
    const w = await montarLacoDono(a, (m) => [() => pedidos(m)], { esperaDoResumoDaFilaMs: 0 });
    const lerCorte = async () => {
      const linhas = await comoDonoAtor(a.dono, w.c.empresa, w.c.conta, async (q) => {
        const { rows } = await q.query<{
          preco_centavos: number;
          tipo_preco: string;
          cobrar_online: boolean;
        }>("SELECT preco_centavos, tipo_preco, cobrar_online FROM public.servicos WHERE id = $1", [
          w.c.servico,
        ]);
        return rows;
      });
      const l = linhas[0];
      return {
        preco: Number(l?.preco_centavos),
        tipo: String(l?.tipo_preco),
        cobra: l?.cobrar_online === true,
      };
    };

    const pedido = await w.enviar("corte a partir de 50 e todo sábado fecho às 14h");
    expect(pedido.situacao).toBe("respondida");
    // O horário é o 1º pedido e o Corte o 2º: o resumo do 2º só é montado depois do 1º "sim". A cobrança
    // liga depois do resumo do 1º pedido e antes do 1º "sim", então o 2º resumo já sai com o aviso.
    await comoDonoAtor(a.dono, w.c.empresa, w.c.conta, (q) =>
      q.query("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [w.c.servico]),
    );
    const precoDoCorte = (await lerCorte()).preco;
    expect((await lerCorte()).cobra).toBe(true);

    const primeiro = await w.enviar("sim");
    const respostasDoPrimeiro = primeiro.situacao === "respondida" ? primeiro.respostas : [];
    expect(respostasDoPrimeiro.some((t) => t.includes(AVISO_UM))).toBe(true);

    await w.enviar("sim");
    expect(await lerCorte()).toEqual({ preco: precoDoCorte, tipo: "a_partir_de", cobra: false });
  });

  // Corrida entre o painel e o "sim": a trava da linha do serviço decide quem vai primeiro (R17).
  it("G13a: o painel liga a cobrança do Corte numa transação aberta; o sim espera; ja_alterado, e nada muda", async () => {
    await ajustar("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [c.servico]);
    const cod = await codigoDe("Corte");
    const r = await rodar("preparar_preco", { itens: [{ servico: cod, tipo: "a_partir_de" }] }, [
      "corte vira a partir de",
    ]);
    expect(String(r.json.resumo)).not.toContain("cobrar ao reservar");
    const painel = await abrirTransacaoApp(c.empresa, c.conta);
    try {
      await painel.query("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
        c.servico,
      ]);
      const exec = sim();
      exec.catch(() => undefined);
      await esperarBloqueioPor(a.dono, await pidDe(painel));
      await painel.query("COMMIT");
      expect(await exec).toMatchObject({
        ok: true,
        estado: "falhou",
        resultado: "ja_alterado",
        texto: textoDaFalha("ja_alterado", "mudar_preco"),
      });
    } finally {
      await painel.query("ROLLBACK").catch(() => undefined);
      await painel.end();
    }
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "fixo", cobra: true });
    expect(
      await consulta("SELECT id FROM public.mudancas_config WHERE empresa_id = $1", [c.empresa]),
    ).toEqual([]);
    expect(
      await consulta("SELECT id FROM public.avisos_email WHERE empresa_id = $1", [c.empresa]),
    ).toEqual([]);
  });

  // A ligação da cobrança espera a troca de preço do painel e lê o tipo já trocado.
  it("G13b: o painel põe o Corte a partir de numa transação aberta; ligar a cobrança espera; preco_nao_fixo, sem cobrar", async () => {
    await ajustar("UPDATE public.servicos SET cobrar_online = false WHERE id = $1", [c.servico]);
    await ligarConexao(a, c.empresa, { ambiente: "producao" });
    const painel = await abrirTransacaoApp(c.empresa, c.conta);
    try {
      await painel.query("UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1", [
        c.servico,
      ]);
      const ligar = alterarServico(
        c.empresa,
        c.conta,
        c.servico,
        { nome: "Corte", descricao: null, duracaoMin: 30, precoCentavos: 8000 },
        { cobrar: true, ambiente: "producao" },
      );
      ligar.catch(() => undefined);
      await esperarBloqueioPor(a.dono, await pidDe(painel));
      await painel.query("COMMIT");
      expect(await ligar).toBe("preco_nao_fixo");
    } finally {
      await painel.query("ROLLBACK").catch(() => undefined);
      await painel.end();
    }
    expect(await estadoDoCorte()).toEqual({ preco: 8000, tipo: "a_partir_de", cobra: false });
  });
});

describe("G14. quem chama aplicar (sem banco)", () => {
  const SRC = fileURLToPath(new URL("../src", import.meta.url));

  function arquivosTs(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const caminho = join(dir, e.name);
      if (e.isDirectory()) {
        return arquivosTs(caminho);
      }
      return e.name.endsWith(".ts") ? [caminho] : [];
    });
  }

  it("G14. novo chamador de aplicar: se levar preço de serviço, passe cobrancasAvisadas, senão a cobrança desliga sem aviso", () => {
    const mensagem =
      "novo chamador de aplicar: se levar preço de serviço, passe cobrancasAvisadas, senão a cobrança desliga sem aviso";
    // Fora da definição em mudancas-config.ts, só código (não comentário) pode citar `aplicar`.
    const chamadas: { arquivo: string; trecho: string }[] = [];
    for (const caminho of arquivosTs(SRC)) {
      if (caminho.endsWith(join("db", "mudancas-config.ts"))) {
        continue;
      }
      const linhas = readFileSync(caminho, "utf8").split("\n");
      for (const [i, linha] of linhas.entries()) {
        const t = linha.trim();
        const comentario = t.startsWith("//") || t.startsWith("*") || t.startsWith("/*");
        if (!comentario && /\baplicar\b/.test(linha)) {
          const resto = linhas.slice(i).join("\n");
          chamadas.push({
            arquivo: caminho.slice(SRC.length + 1),
            trecho: resto.slice(0, resto.indexOf("});")),
          });
        }
      }
    }
    expect(
      chamadas.map((x) => x.arquivo),
      mensagem,
    ).toEqual(["db/modo-dono-acoes.ts", "db/modo-dono-acoes.ts"]);
    expect(chamadas.map((x) => x.trecho.includes("mudancas.aplicar("))).toEqual([true, true]);
    expect(
      chamadas.map((x) => x.trecho.includes("cobrancasAvisadas")),
      mensagem,
    ).toEqual([false, true]);
  });
});
