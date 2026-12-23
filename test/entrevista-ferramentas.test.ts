import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModoDonoAcoes } from "../src/db/modo-dono-acoes.ts";
import type { VezDono } from "../src/db/modo-dono-conversas.ts";
import { FECHO_DO_RESUMO } from "../src/dominio/modo-dono.ts";
import {
  type AmbienteFerramentasDono,
  DEFINICOES_FERRAMENTAS_PREPARACAO,
  executarFerramentaDono,
} from "../src/modo-dono/ferramentas-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaDono,
  type CenaDono,
  cenaDono,
  lerComoConta,
  vezDono,
} from "./ajudantes/modo-dono.ts";

/**
 * Configuração guiada, etapa 1 (PR C): as 5 ferramentas novas sobre o banco de verdade (prefixo EF).
 * Cada caso normal vai até o "sim" (`executarAcao`) e confere as linhas no banco. As regras puras
 * estão em `entrevista-conversa-pura.test.ts` (EP).
 */

interface Saida {
  readonly erro: boolean;
  readonly json: Record<string, unknown>;
}

interface Turno {
  readonly mensagens: readonly string[];
  /** As mensagens que valem para o preço de `preparar_servicos_iniciais` (a janela). */
  readonly janela?: readonly string[];
  readonly preparacao?: boolean;
}

function ambienteDe(
  v: VezDono,
  acoes: ModoDonoAcoes,
  logs: unknown[],
  turno: Turno,
): AmbienteFerramentasDono {
  return {
    ctx: { empresaId: v.empresaId, contaId: v.contaId, conversaDonoId: v.conversaDonoId },
    vez: v,
    acoes,
    mensagensDoDono: turno.mensagens,
    ...(turno.janela !== undefined ? { mensagensDaJanela: turno.janela } : {}),
    ...(turno.preparacao !== undefined ? { preparacao: turno.preparacao } : {}),
    log: {
      error: (campos, msg) => {
        logs.push({ campos: { ...campos }, msg });
      },
    },
    pedirReforco: async () => "nao_disponivel",
    turno: { preparou: false, resumo: null },
  };
}

describe("EF configuração guiada: ferramentas com banco", () => {
  let a: Ambiente;
  let c: CenaDono;
  let amb: AmbienteFerramentasDono;
  const logs: unknown[] = [];

  beforeAll(async () => {
    a = await abrirAmbiente(13);
  });
  afterAll(async () => {
    await fecharAmbiente(a);
  });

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

  /** Cada chamada é um turno novo (o `turno` zerado), com as mensagens dadas. */
  async function rodar(nome: string, entrada: unknown, turno: Turno): Promise<Saida> {
    const alvo = ambienteDe(amb.vez, amb.acoes, logs, turno);
    const r = await executarFerramentaDono(alvo, nome, entrada);
    return { erro: r.erro, json: JSON.parse(r.conteudo) as Record<string, unknown> };
  }

  const turno = (...mensagens: string[]): Turno => ({ mensagens });

  async function acoesAbertas(): Promise<number> {
    const linhas = await consulta<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'aberta'",
      [c.empresa],
    );
    return linhas[0]?.n ?? 0;
  }

  /** O "sim": confirma a ação aberta e devolve o resultado da execução. */
  async function sim(): Promise<{ ok: boolean; estado?: string }> {
    const abertas = await consulta<{ id: string }>(
      "SELECT id FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'aberta'",
      [c.empresa],
    );
    expect(abertas).toHaveLength(1);
    const exec = await amb.acoes.executarAcao(amb.ctx, abertas[0]?.id ?? "");
    return exec as { ok: boolean; estado?: string };
  }

  beforeEach(async () => {
    await limparTudo(a);
    logs.length = 0;
    c = await cenaDono(a);
    const vez = await vezDono(c, await abrirConversaDono(c));
    amb = ambienteDe(vez, c.m.acoes, logs, turno()) as AmbienteFerramentasDono;
    // Empresa de partida: nenhum serviço nem profissional ativo, nomes livres, secretária desligada.
    await ajustar(
      "UPDATE public.servicos SET ativo = false, nome = nome || ' (antigo)' WHERE empresa_id = $1",
      [c.empresa],
    );
    await ajustar(
      "UPDATE public.profissionais SET ativo = false, nome = nome || ' (antigo)' WHERE empresa_id = $1",
      [c.empresa],
    );
    await ajustar(
      "UPDATE public.regras_orcamento SET desconto_maximo_pct = 10, limite_dono_centavos = NULL WHERE empresa_id = $1",
      [c.empresa],
    );
    await ajustar("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [c.empresa]);
    await ajustar(
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, 6, '09:00', '12:00'), ($1, 6, '13:00', '18:00')",
      [c.empresa],
    );
    await ajustar(
      "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
      [c.empresa],
    );
    await ajustar(
      "UPDATE public.secretaria_config SET nome_atendente = 'Bia', tom = 'informal', informar_precos = true, informacoes_negocio = NULL, ligada = false WHERE empresa_id = $1",
      [c.empresa],
    );
  });

  // -------------------------------------------------------------------------------------------
  // ver_configuracao
  // -------------------------------------------------------------------------------------------

  describe("ver_configuracao", () => {
    it("servicos: perguntas só quando há; profissional com 'faz' só dos serviços ativos", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      const barba = await semearServico(a, c.empresa, {
        nome: "Barba",
        precoCentavos: 3200,
        ativo: false,
      });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte, barba] });
      await ajustar(
        "UPDATE public.servicos SET perguntas_orcamento = ARRAY['Qual é a marca?'] WHERE id = $1",
        [corte],
      );
      const r = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
      const servicos = r.json.servicos as Array<Record<string, unknown>>;
      const cortoDaLista = servicos.find((s) => s.nome === "Corte");
      const barbaDaLista = servicos.find((s) => s.nome === "Barba");
      expect(cortoDaLista?.perguntas_do_orcamento).toEqual(["Qual é a marca?"]);
      expect(barbaDaLista).not.toHaveProperty("perguntas_do_orcamento");
      const profissionais = r.json.profissionais as Array<{
        codigo: string;
        nome: string;
        faz: string[];
      }>;
      expect(profissionais).toHaveLength(1);
      expect(profissionais[0]?.faz).toEqual([cortoDaLista?.codigo]);
    });

    it("atendente: ligada e, sem o mínimo, o que falta", async () => {
      const r = await rodar("ver_configuracao", { assunto: "atendente" }, turno());
      expect(r.json.ligada).toBe(false);
      expect(String(r.json.falta_para_ligar)).toContain("falta um serviço ativo");
    });
  });

  // -------------------------------------------------------------------------------------------
  // preparar_servicos_iniciais
  // -------------------------------------------------------------------------------------------

  describe("preparar_equipe: o limite de 100 vínculos conta os serviços desativados", () => {
    /**
     * Ju vinculada a `desativados` serviços que já estão desligados (eles contam no limite e não
     * aparecem no resumo), e `ativos` serviços ativos que ainda não são dela (o resumo fica pequeno).
     */
    async function vincularJu(desativados: number, ativos: number): Promise<void> {
      const ids: string[] = [];
      for (let i = 1; i <= desativados; i += 1) {
        ids.push(await semearServico(a, c.empresa, { nome: `Antigo ${i}`, precoCentavos: 1000 }));
      }
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: ids });
      await ajustar("UPDATE public.servicos SET ativo = false WHERE id = ANY($1::uuid[])", [ids]);
      for (let i = 1; i <= ativos; i += 1) {
        await semearServico(a, c.empresa, { nome: `Novo ${i}`, precoCentavos: 1000 });
      }
    }
    async function equipeDaJu(): Promise<Saida> {
      // A Ju existente vai pelo código P (como `ver_configuracao` a mostra).
      const cfg = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
      const profissionais = cfg.json.profissionais as Array<{ nome: string; codigo: string }>;
      const codigoJu = profissionais.find((p) => p.nome === "Ju")?.codigo ?? "";
      expect(codigoJu).not.toBe("");
      return rodar(
        "preparar_equipe",
        { pessoas: [{ profissional: codigoJu, faz_tudo: true, servicos: [] }] },
        turno(),
      );
    }

    it("EF-C4a 99 desativados vinculados e 2 ativos (101 no total) passam do limite e recusam, mesmo com o resumo pequeno", async () => {
      await vincularJu(99, 2);
      const r = await equipeDaJu();
      expect(r.erro).toBe(true);
      expect(r.json.erro).toBe("resumo_grande");
      expect(await acoesAbertas()).toBe(0);
    }, 120_000);

    it("EF-C4b 99 desativados vinculados e 1 ativo (100 no total) estão no limite e passam", async () => {
      await vincularJu(99, 1);
      const r = await equipeDaJu();
      expect(r.erro).toBe(false);
      expect(await acoesAbertas()).toBe(1);
    }, 120_000);
  });

  describe("preparar_servicos_iniciais", () => {
    const MSG = "corte 50, barba 35, os dois 75. faço sobrancelha tb, 15, uns 10 min";
    const tabela = [
      { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
      { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
      { nome: "Corte com barba", duracao_min: 60, tipo: "fixo", valor_escrito_pelo_dono: "75" },
      { nome: "Sobrancelha", duracao_min: 10, tipo: "fixo", valor_escrito_pelo_dono: "15" },
    ];

    it("caso normal: a tabela da entrevista, o resumo com (sugestão) só nos três primeiros, e o sim grava os preços", async () => {
      const ju = await semearProfissional(a, c.empresa, { nome: "Ju" });
      expect(ju).toBeTruthy();
      const r = await rodar(
        "preparar_servicos_iniciais",
        { servicos: tabela, profissionais: [] },
        { mensagens: [MSG], janela: [MSG], preparacao: true },
      );
      expect(r.erro).toBe(false);
      expect(r.json.preparado).toBe(true);
      const resumo = String(r.json.resumo);
      expect(resumo).toContain("Corte: 30 min (sugestão), R$ 50,00.");
      expect(resumo).toContain("Barba: 30 min (sugestão), R$ 35,00.");
      expect(resumo).toContain("Corte com barba: 60 min (sugestão), R$ 75,00.");
      expect(resumo).toContain("Sobrancelha: 10 min, R$ 15,00.");
      expect(await acoesAbertas()).toBe(1);
      const exec = await sim();
      expect(exec).toMatchObject({ ok: true, estado: "confirmada" });
      const gravados = await consulta<{
        nome: string;
        preco_centavos: number;
        duracao_min: number;
      }>(
        "SELECT nome, preco_centavos, duracao_min FROM public.servicos WHERE empresa_id = $1 AND ativo ORDER BY nome",
        [c.empresa],
      );
      expect(gravados.map((g) => [g.nome, g.preco_centavos])).toEqual([
        ["Barba", 3500],
        ["Corte", 5000],
        ["Corte com barba", 7500],
        ["Sobrancelha", 1500],
      ]);
    });

    it("'corte 50' e '40 minutos': 40 min sem (sugestão)", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 40, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        {
          mensagens: ["corte 50", "40 minutos"],
          janela: ["corte 50", "40 minutos"],
          preparacao: true,
        },
      );
      expect(String(r.json.resumo)).toContain("Corte: 40 min, R$ 50,00.");
    });

    it("EF-J1 o preço só na janela (uma mensagem anterior), a duração no turno: aceita 50 e 40 min", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 40, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["40 minutos"], janela: ["corte 50", "40 minutos"], preparacao: true },
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain("Corte: 40 min, R$ 50,00.");
    });

    it("EF-J2 a duração só na janela, o preço no turno: '40 min' sem (sugestão)", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 40, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["50"], janela: ["corte 40 minutos", "50"], preparacao: true },
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain("Corte: 40 min, R$ 50,00.");
      expect(String(r.json.resumo)).not.toContain("(sugestão)");
    });

    it("preço por extenso recusa, com 'No serviço Corte: ' na frente", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte cinquenta"], janela: ["corte cinquenta"], preparacao: true },
      );
      expect(r.erro).toBe(true);
      expect(r.json.erro).toBe("valor_nao_escrito");
      expect(String(r.json.orientacao).startsWith("No serviço Corte: ")).toBe(true);
      expect(await acoesAbertas()).toBe(0);
    });

    it("'barba 30 min' com preço 30: recusa, porque 30 é tempo", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "30" },
          ],
          profissionais: [],
        },
        { mensagens: ["barba 30 min"], janela: ["barba 30 min"], preparacao: true },
      );
      expect(r.erro).toBe(true);
      expect(String(r.json.orientacao).startsWith("No serviço Barba: ")).toBe(true);
      expect(await acoesAbertas()).toBe(0);
    });

    it("'barba 30' com preço 30: 3000 e '30 min (sugestão)'", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "30" },
          ],
          profissionais: [],
        },
        { mensagens: ["barba 30"], janela: ["barba 30"], preparacao: true },
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain("Barba: 30 min (sugestão), R$ 30,00.");
    });

    it("um preço que a mensagem não tem: recusa citando o serviço certo, 0 ações", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
            { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "36" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50, barba 35"], janela: ["corte 50, barba 35"], preparacao: true },
      );
      expect(r.erro).toBe(true);
      expect(String(r.json.orientacao).startsWith("No serviço Barba: ")).toBe(true);
      expect(await acoesAbertas()).toBe(0);
    });

    it("serviço que já existe ativo, e serviço desativado com o mesmo nome: recusas próprias", async () => {
      await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      const igual = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(igual.json.erro).toBe("nome_repetido");
      await semearServico(a, c.empresa, { nome: "Barba", precoCentavos: 3200, ativo: false });
      const desativado = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
          ],
          profissionais: [],
        },
        { mensagens: ["barba 35"], janela: ["barba 35"], preparacao: true },
      );
      expect(desativado.json.erro).toBe("servico_desativado_existe");
      expect(await acoesAbertas()).toBe(0);
    });

    it("o mesmo nome duas vezes na lista: nome_repetido, 0 ações", async () => {
      const r = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
            { nome: "corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(r.json.erro).toBe("nome_repetido");
      expect(await acoesAbertas()).toBe(0);
    });

    it("quem faz: um profissional ativo faz sozinho; nenhum fica sem equipe; dois sem lista pedem; dois com lista usam a lista", async () => {
      const um = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(um.json.erro).toBeUndefined();
      await semearProfissional(a, c.empresa, { nome: "Ju" });
      const comUm = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(String(comUm.json.resumo)).toContain("Quem faz: Ju.");
      await semearProfissional(a, c.empresa, { nome: "Bia" });
      const dois = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(dois.json.erro).toBe("falta_profissional");
      const codigoJu = await codigoDeNome("Ju");
      const comLista = await rodar(
        "preparar_servicos_iniciais",
        {
          servicos: [
            { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
          ],
          profissionais: [codigoJu],
        },
        { mensagens: ["corte 50"], janela: ["corte 50"], preparacao: true },
      );
      expect(String(comLista.json.resumo)).toContain("Quem faz: Ju.");
    });

    async function codigoDeNome(nome: string): Promise<string> {
      const r = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
      const profissionais = r.json.profissionais as Array<{ codigo: string; nome: string }>;
      return profissionais.find((p) => p.nome === nome)?.codigo ?? "";
    }

    it("limite: 10 serviços passam; 11 são recusados pelo esquema", async () => {
      const dez = Array.from({ length: 10 }, (_, i) => ({
        nome: `Serviço ${i + 1}`,
        duracao_min: 30,
        tipo: "sob_orcamento",
      }));
      const ok = await rodar(
        "preparar_servicos_iniciais",
        { servicos: dez, profissionais: [] },
        { mensagens: [], preparacao: true },
      );
      expect(ok.erro).toBe(false);
      const onze = [...dez, { nome: "Serviço 11", duracao_min: 30, tipo: "sob_orcamento" }];
      const nao = await rodar(
        "preparar_servicos_iniciais",
        { servicos: onze, profissionais: [] },
        { mensagens: [], preparacao: true },
      );
      expect(nao.json.erro).toBe("entrada_invalida");
    });
  });

  // -------------------------------------------------------------------------------------------
  // preparar_semana
  // -------------------------------------------------------------------------------------------

  describe("preparar_semana", () => {
    it("seg a sex 9 às 19 e sáb 9 às 14: um resumo com 7 linhas, 6 dias abertos e domingo como estava", async () => {
      const r = await rodar(
        "preparar_semana",
        {
          grupos: [
            {
              dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
              intervalos: [{ inicio: "09:00", fim: "19:00" }],
            },
            { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "14:00" }] },
          ],
        },
        { mensagens: ["seg a sex 9 às 19, sáb 9 às 14"], preparacao: true },
      );
      expect(r.erro).toBe(false);
      const linhas = String(r.json.resumo).replace(FECHO_DO_RESUMO, "").trim().split("\n");
      expect(linhas).toHaveLength(8);
      expect(linhas.slice(1)).toEqual([
        "Segunda-feira: 09:00 às 19:00.",
        "Terça-feira: 09:00 às 19:00.",
        "Quarta-feira: 09:00 às 19:00.",
        "Quinta-feira: 09:00 às 19:00.",
        "Sexta-feira: 09:00 às 19:00.",
        "Sábado: 09:00 às 14:00.",
        "Domingo: fechado.",
      ]);
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const dias = await consulta<{ dia_semana: number; n: number }>(
        "SELECT dia_semana, count(*)::int AS n FROM public.horarios_funcionamento WHERE empresa_id = $1 GROUP BY dia_semana ORDER BY dia_semana",
        [c.empresa],
      );
      expect(dias.map((d) => d.dia_semana)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    it("sábado em dois grupos: dia_repetido, 0 ações", async () => {
      const r = await rodar(
        "preparar_semana",
        {
          grupos: [
            { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "12:00" }] },
            { dias: ["sabado"], intervalos: [{ inicio: "13:00", fim: "14:00" }] },
          ],
        },
        { mensagens: ["sábado"], preparacao: true },
      );
      expect(r.json.erro).toBe("dia_repetido");
      expect(await acoesAbertas()).toBe(0);
    });

    it("intervalos: sobreposição, início igual ao fim e hora fora do formato são horario_invalido; encostar (12 e 12) passa", async () => {
      const invalidos: Array<[string, Array<{ inicio: string; fim: string }>]> = [
        [
          "sobreposição",
          [
            { inicio: "09:00", fim: "12:00" },
            { inicio: "11:00", fim: "14:00" },
          ],
        ],
        ["início igual ao fim", [{ inicio: "09:00", fim: "09:00" }]],
        ["fim 25:00", [{ inicio: "09:00", fim: "25:00" }]],
      ];
      for (const [, intervalos] of invalidos) {
        const r = await rodar(
          "preparar_semana",
          { grupos: [{ dias: ["segunda"], intervalos }] },
          { mensagens: [], preparacao: true },
        );
        expect(r.json.erro).toBe("horario_invalido");
      }
      expect(await acoesAbertas()).toBe(0);
      const encostados = await rodar(
        "preparar_semana",
        {
          grupos: [
            {
              dias: ["segunda"],
              intervalos: [
                { inicio: "09:00", fim: "12:00" },
                { inicio: "12:00", fim: "14:00" },
              ],
            },
          ],
        },
        { mensagens: [], preparacao: true },
      );
      expect(encostados.json.erro).not.toBe("horario_invalido");
    });

    it("um grupo com os 7 dias da semana passa a validação", async () => {
      const todos = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
      const r = await rodar(
        "preparar_semana",
        { grupos: [{ dias: todos, intervalos: [{ inicio: "09:00", fim: "12:00" }] }] },
        { mensagens: [], preparacao: true },
      );
      expect(r.json.erro).not.toBe("entrada_invalida");
      expect(r.json.erro).not.toBe("horario_invalido");
    });

    it("limite: 7 grupos passam; 8 são recusados pelo esquema", async () => {
      const dias = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
      const sete = dias.map((d) => ({
        dias: [d],
        intervalos: [] as Array<{ inicio: string; fim: string }>,
      }));
      const ok = await rodar(
        "preparar_semana",
        { grupos: sete },
        { mensagens: [], preparacao: true },
      );
      expect(ok.json.erro).not.toBe("entrada_invalida");
      const oito = [...sete, { dias: ["domingo"], intervalos: [] }];
      const nao = await rodar(
        "preparar_semana",
        { grupos: oito },
        { mensagens: [], preparacao: true },
      );
      expect(nao.json.erro).toBe("entrada_invalida");
    });

    it("conjuntos: preparar_semana fora da preparação e preparar_horario dentro são ferramenta_desconhecida", async () => {
      const fora = await rodar(
        "preparar_semana",
        { grupos: [{ dias: ["sabado"], intervalos: [] }] },
        { mensagens: ["sábado"], preparacao: false },
      );
      expect(fora.json.erro).toBe("ferramenta_desconhecida");
      const dentro = await rodar(
        "preparar_horario",
        { dias: ["sabado"], intervalos: [], toda_semana: true },
        { mensagens: ["todo sábado"], preparacao: true },
      );
      expect(dentro.json.erro).toBe("ferramenta_desconhecida");
      expect(DEFINICOES_FERRAMENTAS_PREPARACAO.map((d) => d.name)).toContain("preparar_semana");
    });
  });

  // -------------------------------------------------------------------------------------------
  // preparar_ligacao
  // -------------------------------------------------------------------------------------------

  describe("seqDaUltimaConfirmada (a sequência da janela do preço)", () => {
    const corte = [{ nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" }];
    const barba = [{ nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" }];
    const preparar = (servicos: unknown[], msg: string) =>
      rodar(
        "preparar_servicos_iniciais",
        { servicos, profissionais: [] },
        { mensagens: [msg], janela: [msg], preparacao: true },
      );
    const maiorSeqConfirmado = async (): Promise<number> => {
      const linhas = await consulta<{ seq: number }>(
        "SELECT COALESCE(MAX(seq_resumo), 0)::int AS seq FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'confirmada'",
        [c.empresa],
      );
      return linhas[0]?.seq ?? 0;
    };

    it("sem ação dá 0; aberta não conta; confirmada conta; outra conversa não conta", async () => {
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(0);
      expect((await preparar(corte, "corte 50")).erro).toBe(false);
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(0);
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const seq = await maiorSeqConfirmado();
      expect(seq).toBeGreaterThan(0);
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(seq);
      // Outra conversa da mesma conta (um id que não tem ação nenhuma): não conta.
      const ctxOutra = {
        empresaId: amb.ctx.empresaId,
        contaId: amb.ctx.contaId,
        conversaDonoId: "00000000-0000-4000-8000-0000000000aa",
      };
      expect(await amb.acoes.seqDaUltimaConfirmada(ctxOutra)).toBe(0);
    });

    it("EF-S3 descartada e falhada não avançam a marca: só a confirmada conta", async () => {
      expect((await preparar(corte, "corte 50")).erro).toBe(false);
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const marca = await amb.acoes.seqDaUltimaConfirmada(amb.ctx);
      expect(marca).toBeGreaterThan(0);

      // Uma ação aberta e descartada, depois de uma confirmada: a marca não anda.
      expect((await preparar(barba, "barba 35")).erro).toBe(false);
      const abertas = await consulta<{ id: string }>(
        "SELECT id FROM public.acoes_dono WHERE empresa_id = $1 AND estado = 'aberta'",
        [c.empresa],
      );
      expect(abertas).toHaveLength(1);
      expect(await amb.acoes.descartarAcao(amb.ctx, abertas[0]?.id ?? "")).toBe(true);
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(marca);

      // Uma ação que falha ao gravar (o nome aparece antes do sim): fica 'falhou', e a marca não anda.
      const escova = [
        { nome: "Escova", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "25" },
      ];
      expect((await preparar(escova, "escova 25")).erro).toBe(false);
      await semearServico(a, c.empresa, { nome: "Escova", precoCentavos: 2500 });
      const falhou = await sim();
      expect(falhou).toMatchObject({ ok: true, estado: "falhou" });
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(marca);
      expect(await maiorSeqConfirmado()).toBe(marca);
    });

    it("duas confirmadas: vale a maior sequência entre elas", async () => {
      expect((await preparar(corte, "corte 50")).erro).toBe(false);
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      expect((await preparar(barba, "barba 35")).erro).toBe(false);
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const maior = await maiorSeqConfirmado();
      expect(maior).toBeGreaterThan(0);
      expect(await amb.acoes.seqDaUltimaConfirmada(amb.ctx)).toBe(maior);
    });
  });

  describe("preparar_ligacao", () => {
    it("ligar sem o mínimo: recusa com as faltas; depois de ter o mínimo, o sim liga", async () => {
      const semMinimo = await rodar(
        "preparar_ligacao",
        { ligar: true },
        turno("liga a secretária"),
      );
      expect(semMinimo.json.erro).toBe("minimo_incompleto");
      expect(String(semMinimo.json.orientacao)).toContain("falta um serviço ativo");
      expect(await acoesAbertas()).toBe(0);

      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte] });
      const r = await rodar("preparar_ligacao", { ligar: true }, turno("liga a secretária"));
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain(
        "Vou começar a responder os seus clientes. Posso ligar?",
      );
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const liga = await consulta<{ ligada: boolean }>(
        "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
        [c.empresa],
      );
      expect(liga[0]?.ligada).toBe(true);
    });

    it("EF-L4 desligar com ela ligada: o resumo exato, o sim grava desligada; já desligada, a recusa exata", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte] });
      await ajustar("UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1", [
        c.empresa,
      ]);
      const r = await rodar("preparar_ligacao", { ligar: false }, turno("desliga a secretária"));
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain(
        "Vou parar de responder os seus clientes. O que chegar enquanto eu estiver desligada não será respondido por mim, nem depois.",
      );
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const liga = await consulta<{ ligada: boolean }>(
        "SELECT ligada FROM public.secretaria_config WHERE empresa_id = $1",
        [c.empresa],
      );
      expect(liga[0]?.ligada).toBe(false);

      const ja = await rodar("preparar_ligacao", { ligar: false }, turno("desliga"));
      expect(ja.json.erro).toBe("nada_muda");
      expect(String(ja.json.orientacao)).toBe(
        "Diga ao dono, com estas palavras: Eu já estou desligada. Nada muda.",
      );
      expect(await acoesAbertas()).toBe(0);
    });

    it("ligada já: nada muda; desligar com ela ligada é ação", async () => {
      // O banco só deixa ligar com o mínimo completo (a trava é do banco, até para o dono).
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte] });
      await ajustar("UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1", [
        c.empresa,
      ]);
      const ja = await rodar("preparar_ligacao", { ligar: true }, turno("liga"));
      expect(ja.json.erro).toBe("nada_muda");
      const desliga = await rodar("preparar_ligacao", { ligar: false }, turno("desliga"));
      expect(desliga.erro).toBe(false);
    });

    it("EF-L5 ligada e parada (o único serviço foi desativado depois de ligar): ligar diz que está parada e o que falta; com o mínimo, nada muda", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte] });
      await ajustar("UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1", [
        c.empresa,
      ]);
      await ajustar("UPDATE public.servicos SET ativo = false WHERE empresa_id = $1", [c.empresa]);

      const parada = await rodar("preparar_ligacao", { ligar: true }, turno("liga"));
      // Correção 4 (achado 1): código próprio, para a fila avisar o pedido sem resumo.
      expect(parada.json.erro).toBe("ligada_parada");
      expect(parada.json.orientacao).toBe(
        "Diga ao dono, com estas palavras: Eu estou ligada, mas parada: falta um serviço ativo e um profissional que faça um serviço ativo.",
      );
      expect(await acoesAbertas()).toBe(0);

      await ajustar("UPDATE public.servicos SET ativo = true WHERE empresa_id = $1", [c.empresa]);
      const ja = await rodar("preparar_ligacao", { ligar: true }, turno("liga"));
      expect(ja.json.orientacao).toBe(
        "Diga ao dono, com estas palavras: Eu já estou ligada. Nada muda.",
      );
    });
  });

  // -------------------------------------------------------------------------------------------
  // preparar_equipe
  // -------------------------------------------------------------------------------------------

  describe("preparar_servico_novo: o preço vem do turno, nunca da janela", () => {
    it("EF-J3 o preço só na janela: recusa por valor não escrito; com o preço no turno, aceita", async () => {
      await semearProfissional(a, c.empresa, { nome: "Ju" });
      const entrada = {
        nome: "Barba",
        duracao_min: 30,
        tipo: "fixo",
        valor_escrito_pelo_dono: "50",
        profissionais: [],
      };
      const soJanela = await rodar("preparar_servico_novo", entrada, {
        mensagens: ["barba 30 min"],
        janela: ["barba 50", "barba 30 min"],
      });
      expect(soJanela.erro).toBe(true);
      expect(soJanela.json.erro).toBe("valor_nao_escrito");
      expect(await acoesAbertas()).toBe(0);

      const noTurno = await rodar("preparar_servico_novo", entrada, {
        mensagens: ["barba 50 reais, 30 min"],
        janela: ["barba 50 reais, 30 min"],
      });
      expect(noTurno.erro).toBe(false);
      expect(await acoesAbertas()).toBe(1);
    });
  });

  describe("preparar_preco: o valor tem de estar no turno, a janela não vale aqui", () => {
    it("EF-P1 60 só numa mensagem anterior (a janela): recusa por valor não escrito; com o 60 no turno, aceita", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju", servicos: [corte] });
      const cfg = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
      const servicos = cfg.json.servicos as Array<{ nome: string; codigo: string }>;
      const codigo = servicos.find((x) => x.nome === "Corte")?.codigo ?? "";
      expect(codigo).not.toBe("");
      const itens = [{ servico: codigo, valor_escrito_pelo_dono: "60", tipo: "fixo" }];

      const semNoTurno = await rodar(
        "preparar_preco",
        { itens },
        {
          mensagens: ["pode ser"],
          janela: ["corte 60"],
        },
      );
      expect(semNoTurno.erro).toBe(true);
      expect(semNoTurno.json.erro).toBe("valor_nao_escrito");
      expect(await acoesAbertas()).toBe(0);

      const comNoTurno = await rodar(
        "preparar_preco",
        { itens },
        { mensagens: ["muda o corte para 60"] },
      );
      expect(comNoTurno.erro).toBe(false);
    });
  });

  describe("preparar_equipe", () => {
    it("pessoa nova com faz_tudo: o sim cadastra a profissional com todos os serviços ativos", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      const barba = await semearServico(a, c.empresa, { nome: "Barba", precoCentavos: 3200 });
      const r = await rodar(
        "preparar_equipe",
        { pessoas: [{ nome: "Ju", faz_tudo: true, servicos: [] }] },
        turno("a Ju faz tudo"),
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain("Ju (novo): Barba, Corte.");
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const vinculos = await consulta<{ servico_id: string }>(
        "SELECT ps.servico_id FROM public.profissionais_servicos ps JOIN public.profissionais p ON p.id = ps.profissional_id WHERE p.empresa_id = $1 AND p.nome = 'Ju' ORDER BY ps.servico_id",
        [c.empresa],
      );
      expect(vinculos.map((v) => v.servico_id).sort()).toEqual([corte, barba].sort());
    });

    it("pessoa que já está e troca de serviço: o vínculo com serviço desativado continua depois do sim", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      const barba = await semearServico(a, c.empresa, { nome: "Barba", precoCentavos: 3200 });
      const desativado = await semearServico(a, c.empresa, {
        nome: "Depilação",
        precoCentavos: 2000,
        ativo: false,
      });
      const bia = await semearProfissional(a, c.empresa, {
        nome: "Bia",
        servicos: [corte, desativado],
      });
      expect(bia).toBeTruthy();
      const codigoBia = await (async () => {
        const r = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
        const ps = r.json.profissionais as Array<{ codigo: string; nome: string }>;
        return ps.find((p) => p.nome === "Bia")?.codigo ?? "";
      })();
      const codigoBarba = await (async () => {
        const r = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
        const ss = r.json.servicos as Array<{ codigo: string; nome: string }>;
        return ss.find((s) => s.nome === "Barba")?.codigo ?? "";
      })();
      const r = await rodar(
        "preparar_equipe",
        { pessoas: [{ profissional: codigoBia, faz_tudo: false, servicos: [codigoBarba] }] },
        turno("a Bia agora faz barba"),
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain("Bia: antes Corte, agora Barba.");
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const restam = await consulta<{ servico_id: string }>(
        "SELECT servico_id FROM public.profissionais_servicos WHERE profissional_id = $1 AND empresa_id = $2 ORDER BY servico_id",
        [bia, c.empresa],
      );
      expect(restam.map((v) => v.servico_id).sort()).toEqual([barba, desativado].sort());
    });

    it("recusas: nome repetido, código que não existe, mesma pessoa duas vezes, sem serviço ativo e falta de serviços", async () => {
      await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      await semearProfissional(a, c.empresa, { nome: "Ju" });
      const repetido = await rodar(
        "preparar_equipe",
        { pessoas: [{ nome: "Ju", faz_tudo: true, servicos: [] }] },
        turno("Ju"),
      );
      expect(repetido.json.erro).toBe("nome_repetido");
      const codigoErrado = await rodar(
        "preparar_equipe",
        { pessoas: [{ profissional: "P99", faz_tudo: true, servicos: [] }] },
        turno("x"),
      );
      expect(codigoErrado.json.erro).toBe("codigo_desconhecido");
      const duas = await rodar(
        "preparar_equipe",
        {
          pessoas: [
            { nome: "Lia", faz_tudo: true, servicos: [] },
            { nome: "lia", faz_tudo: true, servicos: [] },
          ],
        },
        turno("Lia"),
      );
      expect(duas.json.erro).toBe("pessoa_repetida");
      const semLista = await rodar(
        "preparar_equipe",
        { pessoas: [{ nome: "Rui", faz_tudo: false, servicos: [] }] },
        turno("Rui"),
      );
      expect(semLista.json.erro).toBe("falta_servico");
      expect(await acoesAbertas()).toBe(0);
    });

    it("pessoa desativada com o mesmo nome e sem serviço ativo na empresa", async () => {
      await semearProfissional(a, c.empresa, { nome: "Caro", ativo: false });
      const desativada = await rodar(
        "preparar_equipe",
        { pessoas: [{ nome: "Caro", faz_tudo: true, servicos: [] }] },
        turno("Caro"),
      );
      expect(desativada.json.erro).toBe("pessoa_desativada");
      const semServico = await rodar(
        "preparar_equipe",
        { pessoas: [{ nome: "Nova", faz_tudo: true, servicos: [] }] },
        turno("Nova"),
      );
      expect(semServico.json.erro).toBe("sem_servico_ativo");
    });

    it("limite: 10 pessoas passam; 11 são recusadas pelo esquema", async () => {
      await semearServico(a, c.empresa, { nome: "Corte", precoCentavos: 5000 });
      const dez = Array.from({ length: 10 }, (_, i) => ({
        nome: `Pessoa ${i + 1}`,
        faz_tudo: true,
        servicos: [],
      }));
      const ok = await rodar("preparar_equipe", { pessoas: dez }, turno("dez"));
      expect(ok.erro).toBe(false);
      const onze = [...dez, { nome: "Pessoa 11", faz_tudo: true, servicos: [] }];
      const nao = await rodar("preparar_equipe", { pessoas: onze }, turno("onze"));
      expect(nao.json.erro).toBe("entrada_invalida");
    });
  });

  // -------------------------------------------------------------------------------------------
  // preparar_perguntas_orcamento
  // -------------------------------------------------------------------------------------------

  describe("preparar_perguntas_orcamento", () => {
    it("caso normal: o sim grava as perguntas do serviço", async () => {
      const corte = await semearServico(a, c.empresa, { nome: "Revisão", precoCentavos: 0 });
      const r = await rodar(
        "preparar_perguntas_orcamento",
        {
          servicos: [await codigoDeServico("Revisão")],
          perguntas: ["Qual é a marca?", "Qual é a quilometragem"],
        },
        turno("Qual é a marca? e a quilometragem"),
      );
      expect(r.erro).toBe(false);
      expect(String(r.json.resumo)).toContain(
        "Antes do orçamento de Revisão, vou perguntar:\nQual é a marca?\nQual é a quilometragem.",
      );
      expect(await sim()).toMatchObject({ ok: true, estado: "confirmada" });
      const gravadas = await consulta<{ perguntas_orcamento: string[] }>(
        "SELECT perguntas_orcamento FROM public.servicos WHERE id = $1",
        [corte],
      );
      expect(gravadas[0]?.perguntas_orcamento).toEqual([
        "Qual é a marca?",
        "Qual é a quilometragem",
      ]);
    });

    it("lista vazia tira as perguntas; pergunta com preço não entra", async () => {
      await semearServico(a, c.empresa, { nome: "Revisão", precoCentavos: 0 });
      const comValor = await rodar(
        "preparar_perguntas_orcamento",
        { servicos: [await codigoDeServico("Revisão")], perguntas: ["Pode pagar 50 reais?"] },
        turno("Pode pagar 50 reais?"),
      );
      expect(comValor.json.erro).toBe("texto_com_valor");
      const vazia = await rodar(
        "preparar_perguntas_orcamento",
        { servicos: [await codigoDeServico("Revisão")], perguntas: [] },
        turno("sem perguntas"),
      );
      expect(vazia.json.erro).toBe("nada_muda");
    });

    it("limite: 5 perguntas passam; 6 são recusadas como texto inválido; 10 serviços passam, 11 não", async () => {
      await semearServico(a, c.empresa, { nome: "Revisão", precoCentavos: 0 });
      const codigo = await codigoDeServico("Revisão");
      const cinco = ["P1?", "P2?", "P3?", "P4?", "P5?"];
      const ok = await rodar(
        "preparar_perguntas_orcamento",
        { servicos: [codigo], perguntas: cinco },
        turno("x"),
      );
      expect(ok.erro).toBe(false);
      const seis = [...cinco, "P6?"];
      const nao = await rodar(
        "preparar_perguntas_orcamento",
        { servicos: [codigo], perguntas: seis },
        turno("x"),
      );
      expect(nao.json.erro).toBe("texto_invalido");
      const onze = Array.from({ length: 11 }, () => codigo);
      const muitos = await rodar(
        "preparar_perguntas_orcamento",
        { servicos: onze, perguntas: [] },
        turno("x"),
      );
      expect(muitos.json.erro).toBe("entrada_invalida");
    });

    async function codigoDeServico(nome: string): Promise<string> {
      const r = await rodar("ver_configuracao", { assunto: "servicos" }, turno());
      const ss = r.json.servicos as Array<{ codigo: string; nome: string }>;
      return ss.find((s) => s.nome === nome)?.codigo ?? "";
    }
  });
});
