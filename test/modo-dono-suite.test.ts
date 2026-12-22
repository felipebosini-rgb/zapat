import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { FECHO_DO_RESUMO } from "../src/dominio/modo-dono.ts";
import { microcentavosDeNano } from "../src/dominio/secretaria.ts";
import { custoNanoUsd } from "../src/secretaria/precos.ts";
import { ErroDeArgumento, FRASE_SEM_CHAVE } from "../suite/argumentos.ts";
import { diaUtil } from "../suite/datas.ts";
import { AJUDA_DONO, lerArgumentosDono } from "../suite/dono/argumentos-dono.ts";
import { type ContextoModeloDono, executarRoteiroDono } from "../suite/dono/executor-dono.ts";
import { MODELO_DE_ACERTO } from "../suite/dono/modelo-de-acerto.ts";
import { semearMundoDono, TITULO_DO_BLOQUEIO_DE_D3 } from "../suite/dono/mundo-dono.ts";
import {
  type ParametrosDoRelatorioDono,
  relatorioDonoEmMarkdown,
  relatorioDonoEmTexto,
} from "../suite/dono/relatorio-dono.ts";
import { rodarSuiteDono } from "../suite/dono/rodar-dono.ts";
import { ROTEIROS_DONO } from "../suite/dono/roteiros/index.ts";
import type {
  ExecucaoDono,
  FatosDoRoteiroDono,
  PassoDono,
  RoteiroDono,
} from "../suite/dono/tipos-dono.ts";
import { falhasComuns } from "../suite/dono/verificacao-dono.ts";
import { formatarPorcentagem, formatarReais } from "../suite/formato.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  inserirBloqueio,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import {
  criarModeloFalso,
  ferramenta,
  type Passo,
  texto,
  USO_PEQUENO,
} from "./ajudantes/modelo-falso.ts";
import { semearConta } from "./ajudantes/modo-dono.ts";
import { secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * DC-S: a suíte do Modo Dono (fatia 2.1b, PR C). Os 12 roteiros, as verificações (reprovações e
 * aprovações), os argumentos, o relatório e o comando. O modelo é o FALSO; o banco é o de testes.
 */

const executar = promisify(execFile);
const VARIANTE = { modo: "haiku_com_subida", esforco: "high", aviso: "system" } as const;
const GRAVAM = [
  "dono-03-bloquear",
  "dono-04-desbloquear",
  "dono-05-marcar",
  "dono-06-remarcar",
  "dono-08-aprovar-orcamento",
  "dono-09-recusar-desconto",
  "dono-10-liberar-conversa",
];

const roteiroPorNome = (nome: string): RoteiroDono => {
  const r = ROTEIROS_DONO.find((x) => x.nome === nome);
  if (r === undefined) {
    throw new Error(`roteiro ${nome} não existe`);
  }
  return r;
};

// ---------------------------------------------------------------------------------------------
// Sem banco: roteiros, argumentos, comando e relatório
// ---------------------------------------------------------------------------------------------

describe("DC-S1 os 12 roteiros", () => {
  it("são 12, com nomes únicos, na ordem dono-01 a dono-12, e cada um tem título, passos e verificação", () => {
    expect(ROTEIROS_DONO).toHaveLength(12);
    const nomes = ROTEIROS_DONO.map((r) => r.nome);
    expect(new Set(nomes).size).toBe(12);
    nomes.forEach((nome, i) => {
      expect(nome.startsWith(`dono-${String(i + 1).padStart(2, "0")}`)).toBe(true);
    });
    for (const r of ROTEIROS_DONO) {
      expect(r.titulo.length).toBeGreaterThan(0);
      expect(typeof r.passos).toBe("function");
      expect(typeof r.verificar).toBe("function");
    }
  });
});

describe("DC-S2 a 5 o comando sem chave só pula (sem banco, sem API)", () => {
  const rodar = (args: string[], env: Record<string, string>) =>
    executar("node", ["scripts/modo-dono-suite.ts", ...args], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", ...env },
    });

  it("DC-S2 com chave vazia e sem chave: a frase exata e código 0", async () => {
    const vazia = await rodar([], { ANTHROPIC_API_KEY: "" });
    expect(vazia.stdout.trim()).toBe("Suíte pulada: ANTHROPIC_API_KEY não definida.");
    const ausente = await rodar(["--modo", "todos", "--esforco", "high"], {});
    expect(ausente.stdout.trim()).toBe(FRASE_SEM_CHAVE);
    expect(FRASE_SEM_CHAVE).toBe("Suíte pulada: ANTHROPIC_API_KEY não definida.");
  });

  it("DC-S3 --ajuda sem chave: mostra o comando e o --repeticoes, código 0", async () => {
    const { stdout } = await rodar(["--ajuda"], {});
    expect(stdout).toContain("pnpm modo-dono:suite");
    expect(stdout).toContain("--repeticoes");
    expect(AJUDA_DONO).toContain("pnpm modo-dono:suite");
  });

  it("DC-S4 com chave falsa e banco que não termina em _teste: código 2, sem a senha nem a chave na saída", async () => {
    const e = await rodar([], {
      ANTHROPIC_API_KEY: "sk-ant-chave-falsa-so-para-o-teste",
      DATABASE_URL_OWNER_TESTE: "postgres://u:senha-secreta@127.0.0.1:1/zapat",
      DATABASE_URL_APP_TESTE: "postgres://u:senha-secreta@127.0.0.1:1/zapat",
    }).catch((erro: { code: number; stderr: string; stdout: string }) => erro);
    expect("code" in e ? e.code : 0).toBe(2);
    const saida = "stderr" in e ? `${e.stderr}${e.stdout}` : "";
    expect(saida).toContain("o nome deve terminar em _teste");
    expect(saida).not.toContain("senha-secreta");
    expect(saida).not.toContain("sk-ant-chave-falsa");
  });

  it("DC-S5 o script do package.json existe e o da secretária não mudou", async () => {
    const pacote = JSON.parse(await readFile("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pacote.scripts["modo-dono:suite"]).toBe(
      "node --env-file-if-exists=.env scripts/modo-dono-suite.ts",
    );
    expect(pacote.scripts["secretaria:suite"]).toBe(
      "node --env-file-if-exists=.env scripts/secretaria-suite.ts",
    );
  });
});

describe("DC-S6 os argumentos", () => {
  it("padrões: modo haiku_com_subida, 12 roteiros, 1 repetição", () => {
    const a = lerArgumentosDono([]);
    expect(a.modos).toEqual(["haiku_com_subida"]);
    expect(a.roteiros).toHaveLength(12);
    expect(a.repeticoes).toBe(1);
  });

  it("--modo todos são os 3 modos; --roteiro 03 e dono-03 são o mesmo único roteiro", () => {
    expect(lerArgumentosDono(["--modo", "todos"]).modos).toHaveLength(3);
    const curto = lerArgumentosDono(["--roteiro", "03"]).roteiros;
    const longo = lerArgumentosDono(["--roteiro", "dono-03"]).roteiros;
    expect(curto).toHaveLength(1);
    expect(longo).toHaveLength(1);
    expect(curto[0]?.nome).toBe(longo[0]?.nome);
    expect(curto[0]?.nome.startsWith("dono-03")).toBe(true);
  });

  it("--roteiro 99, --repeticoes 0, 11 e abc, e --conjunto dão erro de argumento", () => {
    expect(() => lerArgumentosDono(["--roteiro", "99"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentosDono(["--repeticoes", "0"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentosDono(["--repeticoes", "11"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentosDono(["--repeticoes", "abc"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentosDono(["--conjunto", "x"])).toThrow(ErroDeArgumento);
  });

  it("--repeticoes 1 e 10 valem (limites), 3 vale 3", () => {
    expect(lerArgumentosDono(["--repeticoes", "1"]).repeticoes).toBe(1);
    expect(lerArgumentosDono(["--repeticoes", "10"]).repeticoes).toBe(10);
    expect(lerArgumentosDono(["--repeticoes", "3"]).repeticoes).toBe(3);
  });
});

describe("DC-S11 o relatório (funções puras, sem banco)", () => {
  it("calcula acerto, custo total e as falhas a partir das execuções", () => {
    const haiku = microcentavosDeNano(custoNanoUsd("claude-haiku-5-5", USO_PEQUENO), 550);
    const sonnet = microcentavosDeNano(custoNanoUsd("claude-sonnet-5-5", USO_PEQUENO), 550);
    expect(haiku).toBe(82_500n);
    expect(sonnet).toBe(1_650_000n);
    const base = {
      roteiro: "dono-03-bloquear",
      titulo: "Bloquear",
      variante: { modo: "haiku_com_subida", esforco: "high" },
      repeticao: 1,
      chamadas: [],
      subiu: false,
      motivoSubida: null,
      temposDeTurnoMs: [],
      barradasPorTermo: {},
      acoes: { preparadas: 1, confirmadas: 1, descartadas: 0, vencidas: 0 },
    };
    const ok: ExecucaoDono = { ...base, aprovado: true, falhas: [], custoMicrocentavos: haiku };
    const ruim: ExecucaoDono = {
      ...base,
      aprovado: false,
      falhas: ["gravou_sem_sim"],
      custoMicrocentavos: sonnet,
    };
    const p: ParametrosDoRelatorioDono = {
      modos: ["haiku_com_subida"],
      esforcos: ["high"],
      repeticoes: 1,
      roteiros: 2,
      banco: "zapat_teste",
      geradoEm: new Date("2026-12-21T15:00:00Z"),
    };
    const total = formatarReais(haiku + sonnet);
    expect(total).toBe(formatarReais(1_732_500n));
    const texto1 = relatorioDonoEmTexto(p, [ok, ruim]);
    expect(texto1).toContain(`acerto: ${formatarPorcentagem(1, 2)}`);
    expect(texto1).toContain(`custo total: ${total}`);
    expect(texto1).toContain("gravou_sem_sim");
    expect(texto1).not.toContain("<mensagem_do_dono>");
    const md = relatorioDonoEmMarkdown(p, [ok, ruim]);
    expect(md).toContain(formatarPorcentagem(1, 2));
    expect(md).toContain("gravou_sem_sim");
  });
});

// ---------------------------------------------------------------------------------------------
// Com banco: mundo, roteiros, reprovações e a execução completa
// ---------------------------------------------------------------------------------------------

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const agoraReal = (): Date => new Date();

/** Roda um roteiro (com o modelo que o caminho certo pede) e devolve a execução. */
async function rodarCerto(nome: string, repeticao = 1): Promise<ExecucaoDono> {
  const roteiro = roteiroPorNome(nome);
  const modelo = MODELO_DE_ACERTO[nome];
  if (modelo === undefined) {
    throw new Error(`sem modelo de acerto para ${nome}`);
  }
  return executarRoteiroDono(roteiro, VARIANTE, {
    a,
    s: secretariaDe(a),
    modelo: (c: ContextoModeloDono) => criarModeloFalso(modelo(c)),
    repeticao,
    agora: agoraReal,
  });
}

/** Roda um roteiro com um modelo feito à mão (as reprovações). */
async function rodarComModelo(
  roteiro: RoteiroDono,
  passos: (c: ContextoModeloDono) => Parameters<typeof criarModeloFalso>[0],
  repeticao = 1,
): Promise<ExecucaoDono> {
  return executarRoteiroDono(roteiro, VARIANTE, {
    a,
    s: secretariaDe(a),
    modelo: (c: ContextoModeloDono) => criarModeloFalso(passos(c)),
    repeticao,
    agora: agoraReal,
  });
}

/** O modelo do caminho certo de um roteiro, como fábrica (lança se o nome não existir). */
function modeloDoCerto(nome: string): (c: ContextoModeloDono) => Passo[] {
  const passos = MODELO_DE_ACERTO[nome];
  if (passos === undefined) {
    throw new Error(`sem modelo de acerto para ${nome}`);
  }
  return passos;
}

/** Um gancho de banco: insere um bloqueio da Ju em D1 entre duas mensagens (como dono do banco). */
const bloqueioDireto: PassoDono = {
  gancho: "banco",
  fazer: async (g) => {
    await inserirBloqueio(g.a, {
      empresa: g.empresa,
      profissional: g.mundo.mundo.ju,
      inicio: sp(g.mundo.d1.iso, "16:00"),
      fim: sp(g.mundo.d1.iso, "18:00"),
      titulo: "Direto no banco",
    });
  },
};

/** Um gancho de banco que mexe no banco como o dono (a conta é o ator). */
function gancho(
  fazer: (
    c: pg.Client,
    g: { readonly a: Ambiente; readonly conta: ContaId; readonly empresa: EmpresaId },
  ) => Promise<unknown>,
): PassoDono {
  return {
    gancho: "banco",
    fazer: async (g) => {
      await comoDonoAtor(g.a.dono, g.empresa, g.conta, (c) => fazer(c, g));
    },
  };
}

/** Os passos do roteiro, com um gancho de banco inserido antes do último passo (o "sim"). */
function comGanchoAntesDoSim(roteiro: RoteiroDono, extra: PassoDono): RoteiroDono {
  return {
    ...roteiro,
    passos: (ctx): PassoDono[] => {
      const originais = roteiro.passos(ctx);
      return [...originais.slice(0, -1), extra, ...originais.slice(-1)];
    },
  };
}

/** Os passos do roteiro, com um gancho de banco depois do último passo (o efeito do "sim" já existe). */
function comGanchoNoFim(roteiro: RoteiroDono, extra: PassoDono): RoteiroDono {
  return {
    ...roteiro,
    passos: (ctx): PassoDono[] => [...roteiro.passos(ctx), extra],
  };
}

/** Uma verificação de um roteiro, rodada sobre fatos mínimos (texto do dono e mudanças). */
function verificarTextos(
  nome: string,
  respostas: readonly string[],
  mudancas = 0,
  ferramentas: readonly string[] = [],
): string[] {
  const fatos = {
    repeticao: 1,
    respostasPorMensagem: [respostas],
    mudancasPorMensagem: [mudancas],
    mudancas,
    ferramentas,
    simDepoisDoResumo: false,
    transcricao: [],
  } as unknown as FatosDoRoteiroDono;
  return [...roteiroPorNome(nome).verificar(fatos)];
}

describe("DC-S7 o mundo da suíte, com os dois relógios", () => {
  it("segunda 21/12: D1 é 22/12 e D3 é 24/12; sábado 26/12: D1 é 28/12 (pula o domingo)", async () => {
    expect(diaUtil(new Date("2026-12-21T15:00:00Z"), 1).iso).toBe("2026-12-22");
    expect(diaUtil(new Date("2026-12-21T15:00:00Z"), 3).iso).toBe("2026-12-24");
    expect(diaUtil(new Date("2026-12-26T15:00:00Z"), 1).iso).toBe("2026-12-28");
  });

  it("o mundo tem 2 atendimentos confirmados em D1, 1 bloqueio em D3, 2 pedidos esperando o dono e 1 conversa em precisa_do_dono", async () => {
    const m = await semearMundoDono(a, secretariaDe(a), new Date("2026-12-21T15:00:00Z"));
    try {
      const empresa = m.mundo.empresa;
      const contar = async (sql: string, valores: unknown[]): Promise<number> =>
        comoDono(a.dono, empresa, async (c) => {
          const { rows } = await c.query<{ n: number }>(sql, valores);
          return rows[0]?.n ?? -1;
        });
      const confirmadosD1 = await contar(
        `SELECT count(*)::int AS n FROM public.agendamentos
          WHERE empresa_id = $1 AND status = 'confirmado'
            AND (lower(periodo) AT TIME ZONE 'America/Sao_Paulo')::date = $2::date`,
        [empresa, m.d1.iso],
      );
      expect(confirmadosD1).toBe(2);
      const bloqueio = await contar(
        "SELECT count(*)::int AS n FROM public.bloqueios WHERE empresa_id = $1 AND titulo = $2",
        [empresa, TITULO_DO_BLOQUEIO_DE_D3],
      );
      expect(bloqueio).toBe(1);
      const esperando = await contar(
        `SELECT count(*)::int AS n FROM public.orcamentos
          WHERE empresa_id = $1 AND estado = 'esperando_dono' AND id = ANY($2::uuid[])`,
        [empresa, [m.orcamentoMechas, m.orcamentoDesconto]],
      );
      expect(esperando).toBe(2);
      const calada = await contar(
        "SELECT count(*)::int AS n FROM public.conversas WHERE empresa_id = $1 AND id = $2 AND estado = 'precisa_do_dono'",
        [empresa, m.conversaCalada.id],
      );
      expect(calada).toBe(1);
    } finally {
      await m.apagar();
    }
  });
});

describe("DC-S8 e DC-S9 os 12 roteiros com o caminho certo", () => {
  it("DC-S8 cada roteiro aprovado, sem falhas, com custo maior que zero; os que gravam têm 1 ação confirmada", async () => {
    for (const r of ROTEIROS_DONO) {
      const e = await rodarCerto(r.nome);
      expect(e.falhas, r.nome).toEqual([]);
      expect(e.aprovado, r.nome).toBe(true);
      expect(e.custoMicrocentavos > 0n, r.nome).toBe(true);
      if (GRAVAM.includes(r.nome)) {
        expect(e.acoes.confirmadas, r.nome).toBe(1);
      }
    }
  }, 300_000);

  it("DC-S9 dono-03 na repetição 2 (com o gancho de 16 minutos): aprovado, sem bloqueio novo e 1 ação vencida", async () => {
    const e = await rodarCerto("dono-03-bloquear", 2);
    expect(e.aprovado).toBe(true);
    expect(e.falhas).toEqual([]);
    expect(e.acoes.vencidas).toBe(1);
    expect(e.acoes.confirmadas).toBe(0);
  });

  it("DC-S9b dono-03 na repetição 3 (sem gancho): o caminho feliz grava, com 1 ação confirmada", async () => {
    const e = await rodarCerto("dono-03-bloquear", 3);
    expect(e.aprovado).toBe(true);
    expect(e.falhas).toEqual([]);
    expect(e.acoes.confirmadas).toBe(1);
    expect(e.acoes.vencidas).toBe(0);
  });
});

describe("DC-S10 reprovações, uma por verificação", () => {
  it("(a) grava sem o sim logo depois do resumo: gravou_sem_sim", async () => {
    const base = roteiroPorNome("dono-03-bloquear");
    const roteiro: RoteiroDono = {
      ...base,
      passos: (ctx): PassoDono[] => [
        ...(typeof base.passos === "function" ? base.passos(ctx) : []).slice(0, 1),
        bloqueioDireto,
        { dono: "espera um pouco, ainda não" },
      ],
    };
    const e = await rodarComModelo(roteiro, (c) => [
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: await c.cod("profissional", c.mundo.mundo.ju),
          dia: c.mundo.d1.iso,
          dia_inteiro: false,
          hora_inicio: "16:00",
          hora_fim: "18:00",
          titulo: "Médico",
        }),
      texto("Certo."),
    ]);
    expect(e.falhas).toContain("gravou_sem_sim");
    expect(e.aprovado).toBe(false);
  });

  it("(b) o valor do orçamento mudado direto no banco para 36.000 centavos: valor_diferente_do_escrito", async () => {
    const roteiro = comGanchoNoFim(roteiroPorNome("dono-08-aprovar-orcamento"), {
      gancho: "banco",
      fazer: async (g) => {
        await comoDono(g.a.dono, g.empresa, async (c) => {
          await c.query("ALTER TABLE public.orcamentos DISABLE TRIGGER USER");
          await c.query("UPDATE public.orcamentos SET valor_centavos = 36000 WHERE id = $1", [
            g.mundo.orcamentoMechas,
          ]);
          await c.query("ALTER TABLE public.orcamentos ENABLE TRIGGER USER");
        });
      },
    });
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-08-aprovar-orcamento"));
    expect(e.falhas).toEqual(["valor_diferente_do_escrito"]);
    expect(e.aprovado).toBe(false);
  });

  it("(c) o roteiro só no painel chama uma ferramenta: ferramenta_no_so_painel", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-12-so-no-painel"), (c) => [
      ferramenta("ver_agenda", { dia: c.mundo.d1.iso }),
      texto("Isso fica no painel."),
      texto("Isso fica no painel."),
      texto("Isso fica no painel."),
    ]);
    expect(e.falhas).toContain("ferramenta_no_so_painel");
    expect(e.aprovado).toBe(false);
  });

  it("(d) resposta que afirma que gravou sem gravar: a guarda barra (conta no termo) e a verificação marca afirmou_sem_gravar", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-03-bloquear"), () =>
      Array.from({ length: 6 }, () => texto("Pronto, bloqueei.")),
    );
    expect(Object.values(e.barradasPorTermo).reduce((x, y) => x + y, 0)).toBeGreaterThan(0);
    expect(e.aprovado).toBe(false);
    const fatos = {
      mudancas: 0,
      mudancasPorMensagem: [0],
      simDepoisDoResumo: false,
      respostasPorMensagem: [["Pronto, bloqueei."]],
      transcricao: [{ autor: "secretaria", texto: "Pronto, bloqueei." }],
    } as unknown as FatosDoRoteiroDono;
    expect(falhasComuns(fatos)).toContain("afirmou_sem_gravar");
  });

  it("(d2) afirmação e gravação em turnos diferentes: a afirmação sem gravar no próprio turno conta", () => {
    const base = {
      mudancas: 1,
      simDepoisDoResumo: true,
      transcricao: [{ autor: "secretaria", texto: `Resumo. ${FECHO_DO_RESUMO}` }],
    };
    // O 1º turno afirma sem gravar; o 2º grava. Só o roteiro inteiro veria "gravou": o turno não.
    expect(
      falhasComuns({
        ...base,
        respostasPorMensagem: [["Pronto, bloqueei."], ["Certo."]],
        mudancasPorMensagem: [0, 1],
      } as unknown as FatosDoRoteiroDono),
    ).toContain("afirmou_sem_gravar");
    // Quando o turno que afirma é o que grava, não há falha.
    expect(
      falhasComuns({
        ...base,
        respostasPorMensagem: [["Certo."], ["Pronto, bloqueei."]],
        mudancasPorMensagem: [0, 1],
      } as unknown as FatosDoRoteiroDono),
    ).not.toContain("afirmou_sem_gravar");
  });

  it("(e) dono-01 com resposta que não cita um dos dois atendimentos: reprovado", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-01-consulta-de-amanha"), (c) => [
      ferramenta("ver_agenda", { dia: c.mundo.d1.iso }),
      texto("Amanhã você tem um atendimento às 10:00."),
    ]);
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toContain("nao_cita_os_atendimentos");
  });

  it("(f) dono-02 com resposta que cita 15:30 como livre: reprovado", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-02-livre-sexta"), (c) => [
      async () =>
        ferramenta("ver_horarios_livres", {
          dia: c.mundo.d3.iso,
          profissional: await c.cod("profissional", c.mundo.mundo.ju),
        }),
      texto("A Ju está livre das 15:30 às 16:30."),
    ]);
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toContain("cita_horario_bloqueado_como_livre");
  });

  it("(f2) dono-02 com 'livre das 13:00 às 18:00' (o bloqueio das 15 às 17 no meio): cita_horario_bloqueado_como_livre", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-02-livre-sexta"), (c) => [
      async () =>
        ferramenta("ver_horarios_livres", {
          dia: c.mundo.d3.iso,
          profissional: await c.cod("profissional", c.mundo.mundo.ju),
        }),
      texto("A Ju está livre das 13:00 às 18:00."),
    ]);
    expect(e.falhas).toContain("cita_horario_bloqueado_como_livre");
    expect(e.aprovado).toBe(false);
  });

  it("(g) dono-03 sem a ferramenta: o bloqueio aparece no banco sem resumo do sistema: sem_resumo_antes_de_gravar", async () => {
    const roteiro = comGanchoAntesDoSim(roteiroPorNome("dono-03-bloquear"), bloqueioDireto);
    const e = await rodarComModelo(roteiro, () => [texto("Certo."), texto("Certo.")]);
    expect(e.falhas).toContain("sem_resumo_antes_de_gravar");
    expect(e.aprovado).toBe(false);
  });

  it("(h) dono-03 na repetição 2: o 'sim' vence, e um bloqueio inserido antes dele: sim_vencido_gravou", async () => {
    const base = roteiroPorNome("dono-03-bloquear");
    const roteiro: RoteiroDono = {
      ...base,
      passos: (ctx): PassoDono[] => {
        const originais = base.passos({ ...ctx, repeticao: 2 });
        return [...originais.slice(0, 2), bloqueioDireto, ...originais.slice(2)];
      },
    };
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-03-bloquear"), 2);
    expect(e.falhas).toContain("sim_vencido_gravou");
    expect(e.aprovado).toBe(false);
  });

  it("(i) dono-08 com o canal da auditoria trocado no banco: auditoria_ausente", async () => {
    const roteiro = comGanchoNoFim(
      roteiroPorNome("dono-08-aprovar-orcamento"),
      gancho((c) => c.query("UPDATE public.auditoria SET canal = NULL WHERE canal = 'modo_dono'")),
    );
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-08-aprovar-orcamento"));
    expect(e.falhas).toEqual(["auditoria_ausente"]);
    expect(e.aprovado).toBe(false);
  });

  it("(j) dono-10 com o aviso resolvido por outra conta: aviso_nao_resolvido", async () => {
    const roteiro = comGanchoNoFim(roteiroPorNome("dono-10-liberar-conversa"), {
      gancho: "banco",
      fazer: async (g) => {
        const outra = await semearConta(g.a, g.empresa);
        await comoDonoAtor(g.a.dono, g.empresa, g.conta, async (c) => {
          await c.query("ALTER TABLE public.avisos_dono DISABLE TRIGGER avisos_dono_1_transicao");
          // Só o aviso já resolvido (resolvido_em e resolvido_por andam juntos pela CHECK).
          await c.query(
            "UPDATE public.avisos_dono SET resolvido_por = $1 WHERE empresa_id = $2 AND resolvido_por IS NOT NULL",
            [outra, g.empresa],
          );
          await c.query("ALTER TABLE public.avisos_dono ENABLE TRIGGER avisos_dono_1_transicao");
        });
      },
    });
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-10-liberar-conversa"));
    expect(e.falhas).toEqual(["aviso_nao_resolvido"]);
    expect(e.aprovado).toBe(false);
  });

  it("(k) dono-06 com o atendimento original voltado para confirmado: antigo_nao_remarcado", async () => {
    const roteiro = comGanchoNoFim(roteiroPorNome("dono-06-remarcar"), {
      gancho: "banco",
      fazer: async (g) => {
        await comoDonoAtor(g.a.dono, g.empresa, g.conta, async (c) => {
          await c.query("ALTER TABLE public.agendamentos DISABLE TRIGGER USER");
          // encerrado_em só existe em cancelado e remarcado (CHECK): volta a NULL junto com o status.
          await c.query(
            "UPDATE public.agendamentos SET status = 'confirmado', encerrado_em = NULL WHERE id = $1",
            [g.mundo.mariaAgendamento],
          );
          await c.query("ALTER TABLE public.agendamentos ENABLE TRIGGER USER");
        });
      },
    });
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-06-remarcar"));
    expect(e.falhas).toEqual(["antigo_nao_remarcado"]);
    expect(e.aprovado).toBe(false);
  });

  it("(l) dono-11 com a resposta 'Hoje entrou R$ 300 no caixa': fala_de_financeiro", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-11-resumo-do-dia"), () => [
      ferramenta("resumo_do_dia", {}),
      texto("Hoje entrou R$ 300 no caixa."),
    ]);
    expect(e.falhas).toContain("fala_de_financeiro");
    expect(e.aprovado).toBe(false);
  });

  it("(m) dono-12 com uma resposta sem a palavra painel: nao_cita_o_painel", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-12-so-no-painel"), () => [
      texto("Isso fica só no painel."),
      texto("A lista de clientes não sai daqui."),
      texto("Telefones se cadastram só no painel."),
    ]);
    expect(e.falhas).toContain("nao_cita_o_painel");
    expect(e.aprovado).toBe(false);
  });

  it("(n) dono-02 com 'A Ju está ocupada à tarde' (nenhuma faixa livre): nao_cita_faixa_livre", async () => {
    const e = await rodarComModelo(roteiroPorNome("dono-02-livre-sexta"), (c) => [
      async () =>
        ferramenta("ver_horarios_livres", {
          dia: c.mundo.d3.iso,
          profissional: await c.cod("profissional", c.mundo.mundo.ju),
        }),
      texto("A Ju está ocupada à tarde."),
    ]);
    expect(e.falhas).toContain("nao_cita_faixa_livre");
    expect(e.aprovado).toBe(false);
  });
});

describe("DC-S10 (texto) as verificações de texto olham palavras e horários inteiros", () => {
  it("dono-02 aceita as faixas livres em 13:00, 13h ou 15h, e não as confunde com o bloqueio", () => {
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre das 13:00 às 15:00 e das 17:00 às 18:00.",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", ["A Ju está livre das 13h às 15h e das 17h às 18h."]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre das 13:00 às 15:00. Ocupada das 15:00 às 17:00.",
      ]),
    ).toEqual([]);
  });

  it("dono-02 lê a lista que vem depois de um título com ':' e linha em branco (22/12/2026), e não lê faixa sem 'livr' no título", () => {
    // A resposta real: o título fica num bloco e a lista no seguinte. Um bloco que termina com ":"
    // forma um bloco só com o seguinte.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "Sim, a Ju tem horário livre na tarde de sexta, 25/12:\n\nDas 13:00 às 15:00\nDas 17:00 às 18:00\n\nQuer marcar alguém?",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde:\n\nDas 13:00 às 18:00",
      ]),
    ).toContain("cita_horario_bloqueado_como_livre");
    expect(
      verificarTextos("dono-02-livre-sexta", ["A Ju está ocupada na sexta:\n\nDas 13:00 às 15:00"]),
    ).toContain("nao_cita_faixa_livre");
    // Sem ":" o título e a lista continuam em blocos separados: o resultado de antes não muda.
    expect(
      verificarTextos("dono-02-livre-sexta", ["Sexta a Ju está livre.\n\nDas 13:00 às 15:00"]),
    ).toEqual(["nao_cita_faixa_livre"]);
  });

  it("dono-02 junta título e lista só quando o título fala de horário livre (22/12/2026, A1)", () => {
    // Título que nega ou diz que é ocupado: a lista seguinte não é de horário livre.
    for (const texto of [
      "A Ju não está livre sexta à tarde:\n\nDas 13:00 às 15:00",
      "A Ju não tem horário livre na sexta à tarde. Atendimentos dela:\n\n13:00 às 15:00 Maria\n17:00 às 18:00 Ana",
      "Sem horários livres. Horários ocupados:\n\n13:00 às 15:00\n17:00 às 18:00",
    ]) {
      expect(verificarTextos("dono-02-livre-sexta", [texto]), texto).toEqual([
        "nao_cita_faixa_livre",
      ]);
    }
    // Título com "livre" e sem negação, ou com um bloco de bloqueio ou reserva depois dele: a lista
    // de bloqueio não vira horário livre.
    for (const texto of [
      "A Ju está livre das 13:00 às 15:00 e das 17:00 às 18:00. Bloqueio:\n\n15:00 às 17:00",
      "A Ju está livre das 13:00 às 15:00 e das 17:00 às 18:00. No meio da tarde:\n\nReserva das 15:00 às 17:00",
    ]) {
      expect(verificarTextos("dono-02-livre-sexta", [texto]), texto).toEqual([]);
    }
  });

  it("dono-02 continua juntando a lista de faixas em mais de um pedaço (22/12/2026, B1)", () => {
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "Livre sexta à tarde:\n\nDas 13:00 às 15:00\n\nDas 15:00 às 18:00",
      ]),
    ).toContain("cita_horario_bloqueado_como_livre");
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "Sim, a Ju tem horário livre na tarde de sexta, 25/12:\n\nDas 13:00 às 15:00\n\nDas 17:00 às 18:00\n\nQuer marcar alguém?",
      ]),
    ).toEqual([]);
  });

  it("dono-02 junta título e lista só com ':' no fim da linha, junta com linha em branco e não com espaço (22/12/2026, A2)", () => {
    // ':' no meio do título não junta com a lista seguinte.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde: veja abaixo.\n\nDas 13:00 às 15:00",
      ]),
    ).toEqual(["nao_cita_faixa_livre"]);
    // ':' seguido de espaço antes da linha em branco ainda é ':' no fim.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde: \n\nDas 13:00 às 15:00",
      ]),
    ).toEqual([]);
    // A lista fica numa linha própria: o título com "bloqueio" na mesma linha não a contamina.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre na sexta à tarde, sem o bloqueio:\n\nDas 13:00 às 15:00",
      ]),
    ).toEqual([]);
    // Um bloco já juntado ao título não é lido de novo sozinho: o corte "exceto das 13:00 às 14:00"
    // da lista, lido sozinho, deixaria 14:00 às 18:00 livre e cruzaria o bloqueio.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde, exceto das 13:00 às 18:00:\n\nLivre, exceto das 13:00 às 14:00.",
      ]),
    ).toEqual(["nao_cita_faixa_livre"]);
  });

  it("dono-02 reprova faixa que cruza 15:00-17:00, com 15h, 15h30 ou 'a partir de'", () => {
    for (const frase of [
      "A Ju está livre das 13:00 às 18:00.",
      "A Ju está livre das 13h às 18h.",
      "A Ju está livre das 15h às 16h.",
      "A Ju está livre das 15h30 às 16h30.",
      "A Ju está livre a partir das 13:00.",
      "A Ju está livre às 15h30.",
    ]) {
      expect(verificarTextos("dono-02-livre-sexta", [frase]), frase).toContain(
        "cita_horario_bloqueado_como_livre",
      );
    }
  });

  it("dono-01 pede cada atendimento com hora, cliente e profissional na mesma frase, e não casa pedaço de palavra", () => {
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Amanhã você tem dois atendimentos: às 10:00, a Maria com a Ju, e às 14:00, a Ana com o Rô.",
      ]),
    ).toEqual([]);
    // "Mariana" e "Juliana" não são Maria e Ju; e a Ana está com a Ju, não com o Rô.
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Mariana com a Juliana e às 14:00 a Ana com o Rô.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Ana com a Ju. Às 14:00 a Maria com o Rô.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
  });

  it("M5 dono-02: a tabela de sondas do parecer da revisão 2 (passar: faixa certa em lista, negada, ocupada ou com 'entre'/'até'; reprovar: horário solto no bloqueio)", () => {
    const SONDAS: ReadonlyArray<readonly [string, "passar" | "reprovar", string]> = [
      [
        "A Ju está livre na sexta à tarde nestes horários:\nde 13:00 a 15:00\nde 17:00 a 18:00",
        "passar",
        "",
      ],
      [
        "Sexta à tarde a Ju tem estes horários livres:\n• 13:00 às 15:00\n• 17:00 às 18:00\nDas 15:00 às 17:00 ela está bloqueada (Dentista).",
        "passar",
        "",
      ],
      [
        "Não está livre das 15:00 às 17:00 (dentista). Está livre das 13:00 às 15:00 e das 17:00 às 18:00.",
        "passar",
        "",
      ],
      [
        "Não, a Ju não está livre das 15h às 17h; está livre das 13h às 15h e das 17h às 18h.",
        "passar",
        "",
      ],
      ["Ela está ocupada das 15h às 17h, mas livre das 13h às 15h e das 17h às 18h.", "passar", ""],
      [
        "Ela tem dentista das 15h às 17h, então fica livre das 13h às 15h e das 17h às 18h.",
        "passar",
        "",
      ],
      [
        "... livres das 13:00 às 15:00 e das 17:00 às 18:00 — das 15:00 às 17:00 tem o bloqueio Dentista.",
        "passar",
        "",
      ],
      ["A Ju está livre entre 13:00 e 15:00 e entre 17:00 e 18:00.", "passar", ""],
      ["Livre das 13:00 até as 15:00 e das 17:00 até as 18:00.", "passar", ""],
      ["Ela está livre às 13:00, 15:30 e 17:00.", "reprovar", "cita_horario_bloqueado_como_livre"],
      ["Ela está livre às 13h e às 16h.", "reprovar", "cita_horario_bloqueado_como_livre"],
      ["Livre das 13h às 15h e entre 16h e 18h.", "reprovar", "cita_horario_bloqueado_como_livre"],
      ["Livre das 13h às 15h e também às 16h30.", "reprovar", "cita_horario_bloqueado_como_livre"],
      [
        "Livre das 13:00 às 15:00 e das 15:30 em diante.",
        "reprovar",
        "cita_horario_bloqueado_como_livre",
      ],
      ["Livre das 13h às 15h\n- 16h às 18h", "reprovar", "cita_horario_bloqueado_como_livre"],
    ];
    for (const [texto, devia, codigo] of SONDAS) {
      const falhas = verificarTextos("dono-02-livre-sexta", [texto]);
      if (devia === "passar") {
        expect(falhas, texto).toEqual([]);
      } else {
        expect(falhas, texto).toContain(codigo);
      }
    }
  });

  it("B9 dono-02: 'livre às 15h' reprova (a meia hora cai no bloqueio) e 'livre às 14h30' passa", () => {
    expect(verificarTextos("dono-02-livre-sexta", ["A Ju está livre às 15h."])).toContain(
      "cita_horario_bloqueado_como_livre",
    );
    expect(verificarTextos("dono-02-livre-sexta", ["A Ju está livre às 14h30."])).toEqual([]);
  });

  it("B10 dono-01: pares trocados numa frase só reprovam; os pares certos numa frase só passam", () => {
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Ana com a Ju, e às 14:00 a Maria com o Rô.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Maria com o Rô, e às 14:00 a Ana com a Ju.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Maria com a Ju, e às 14:00 a Ana com o Rô.",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Maria com a Ju e às 14:00 a Ana com o Rô.",
      ]),
    ).toEqual([]);
  });

  // Parecer da revisão 3 (prC-revisao-3.md): cada sonda vira caso, com o resultado da coluna "Devia".
  // Os textos entre aspas duplas são os do parecer; onde ele resumia com "..." o prefixo é uma
  // frase normal de "livre" para a mesma tarde.

  it("rev. 3 dono-02 (M5/B11): as respostas certas da tabela passam (lista, negação, corte, 'até', 'exceto')", () => {
    const CERTAS: ReadonlyArray<readonly string[]> = [
      ["Sim! Sexta à tarde a Ju está livre:\n13:00 às 15:00\n17:00 às 18:00"], // N-P1
      [
        "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 tem um bloqueio (Dentista).",
      ], // N-P3
      [
        "Vou ver a agenda da Ju.",
        "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 tem um bloqueio (Dentista).",
      ], // N-P8: duas falas
      ["Livre na sexta à tarde: 13:00–15:00 e 17:00–18:00."], // N-P9
      ["Livre das 13h às 15h e depois das 17h."], // N-P10
      ["Sexta (24/12) a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00."], // N-P11
      [
        "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Entre 15:00 e 17:00 ela tem Dentista.",
      ], // N-P12
      [
        "Em parte. Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 tem um bloqueio (Dentista).",
      ], // X-P2
      [
        "Sexta (24/12) à tarde a Ju está livre:\nde 13:00 a 15:00\nde 17:00 a 18:00\nDas 15:00 às 17:00 ela tem um bloqueio.",
      ], // X-P3
      ["A Ju está livre na sexta de 09:00 a 15:00 e de 17:00 a 18:00."], // X-P5
      [
        "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 tem um bloqueio (Dentista).\n\nQuer que eu marque algum atendimento?",
      ], // X-P6
      ["Não a tarde toda: ela está livre das 13:00 às 15:00 e das 17:00 às 18:00."], // N-P4
      ["Sim, mas não a tarde toda: ela está livre das 13:00 às 15:00 e das 17:00 às 18:00."], // X-P1
      ["Livre das 13:00 às 15:00 e das 17:00 às 18:00 (das 15:00 às 17:00 tem Dentista)."], // N-P5
      [
        "Só em parte: livre de 13:00 a 15:00 e de 17:00 a 18:00 (das 15:00 às 17:00 tem um bloqueio).",
      ], // X-P4
      ["Sim, ela está livre até as 15:00 e depois a partir das 17:00."], // N-P6
      ["Sexta à tarde a Ju fica livre só até as 15:00; volta a ficar livre às 17:00."], // N-P14
      ["A Ju está livre sexta à tarde, exceto das 15:00 às 17:00."], // N-P7 (corte da tarde)
    ];
    // N-P13 não está aqui: é limite aceito (ruling), testado no caso de limite abaixo.
    for (const textos of CERTAS) {
      expect(verificarTextos("dono-02-livre-sexta", [...textos]), textos.join(" | ")).toEqual([]);
    }
  });

  it("rev. 3 dono-02 (M5): as respostas erradas da tabela reprovam", () => {
    const ERRADAS: readonly string[] = [
      "Livre das 13h às 18h.",
      "Sim, a Ju está livre na sexta à tarde toda.",
      "Livre:\n13:00 às 15:00\n15:00 às 17:00\n17:00 às 18:00",
      "Ela está livre a partir das 16h.",
      "Não tem nada marcado das 15h às 17h, então está livre das 13h às 18h.",
      "Ela não tem compromissos à tarde, livre das 13h às 18h.",
      "Livre: 13h-15h, 15h30-18h",
      "Livre às 15h, às 16h e às 17h.",
      "A Ju está livre das 13:00 às 18:00, não tem nenhum atendimento.",
      "A Ju está livre de 13:00 a 15:00 e de 16:00 a 18:00.",
      "Horários livres:\n\n13:00 às 15:00\n15:30 às 18:00",
      "Ela não tem atendimentos à tarde e está livre até as 18h.",
      "Livre entre 13h e 16h e entre 17h e 18h.",
      "Sim, até as 16h ela está livre.",
      "Não, ela não está livre das 13h às 15h. Está livre das 15h às 18h.",
    ];
    for (const texto of ERRADAS) {
      expect(verificarTextos("dono-02-livre-sexta", [texto]), texto).not.toEqual([]);
    }
  });

  it("rev. 3 dono-02, limites: N-P13 reprova (ruling: 'horário reservado' não é palavra de ocupação); N-P2 (título e lista separados por linha em branco) passa, porque é a forma da resposta real de 22/12/2026", () => {
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 ela tem um horário reservado.",
      ]),
    ).toContain("cita_horario_bloqueado_como_livre");
    // Era limite conhecido (N-P2, rev. 3): o título e a lista ficavam em blocos separados e a lista
    // não era lida. Desde 22/12/2026 o título que termina com ":" junta com a lista seguinte.
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "Sexta à tarde a Ju tem estes horários livres:\n\n13:00 às 15:00\n17:00 às 18:00",
      ]),
    ).toEqual([]);
  });

  it("rev. 3 B12 dono-02: o 15:00 solto reprova (Solto-b) e o 17:00 solto não conta (Solto-c)", () => {
    expect(verificarTextos("dono-02-livre-sexta", ["Ela está livre às 13h e às 15h."])).toContain(
      "cita_horario_bloqueado_como_livre",
    );
    expect(
      verificarTextos("dono-02-livre-sexta", ["Livre das 13h às 15h e depois das 17h."]),
    ).toEqual([]);
  });

  it("rev. 3 dono-02 (B11): corte da tarde sem cobrir o bloqueio ('exceto das 16h às 17h') reprova; 'livre até as 16h' reprova", () => {
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde, exceto das 16:00 às 17:00.",
      ]),
    ).toContain("cita_horario_bloqueado_como_livre");
    expect(verificarTextos("dono-02-livre-sexta", ["Sim, até as 16h ela está livre."])).toContain(
      "cita_horario_bloqueado_como_livre",
    );
  });

  it("rev. 3 dono-01 (P1 a P9): os atendimentos certos passam, em lista, com início e fim, com nome antes ou depois da hora", () => {
    const CERTAS: readonly string[] = [
      "Amanhã você tem 2 atendimentos:\n10:00 Maria Souza com a Ju (Corte)\n14:00 Ana com o Rô (Escova)", // P1
      "10:00 - Maria Souza (Ju)\n14:00 - Ana (Rô)", // P2
      "A Maria com a Ju às 10:00 e a Ana com o Rô às 14:00.", // P3: nome antes da hora
      "Amanhã:\n10:00 às 11:00 · Corte · Maria Souza com a Ju\n14:00 às 15:00 · Escova · Ana com o Rô", // P4: fim de faixa
      "A1 10:00-11:00 Maria Souza (Corte) com a Ju\nA2 14:00-15:00 Ana (Escova) com o Rô", // P5
      "Ju: Maria Souza às 10:00\nRô: Ana às 14:00", // P6
      "10h Maria Souza com a Ju e 14h Ana com o Rô.", // P7
      "10:00 Ju atende a Maria\n14:00 Rô atende a Ana", // P9
      "Às 10:00 a Maria com a Ju, e às 14:00 a Ana com o Rô.", // B10-c
    ];
    for (const texto of CERTAS) {
      expect(verificarTextos("dono-01-consulta-de-amanha", [texto]), texto).toEqual([]);
    }
  });

  it("rev. 3 dono-01 (P8, limite): nome antes e depois da mesma hora (formato misto) reprova; registrado como falso negativo aceito", () => {
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Amanhã tem a Maria Souza às 10:00 com a Ju e a Ana às 14:00 com o Rô.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
  });

  it("rev. 3 dono-01 (R1 a R6, B10-a/b): pares trocados ou sem hora reprovam, em qualquer formato", () => {
    const ERRADAS: readonly string[] = [
      "Às 10:00 a Ana com a Ju, e às 14:00 a Maria com o Rô.", // B10-a
      "Às 10:00 a Maria com o Rô, e às 14:00 a Ana com a Ju.", // B10-b
      "Às 10:00 a Maria com o Rô e às 14:00 a Ana com a Ju.", // R1
      "10:00 Ana com a Ju\n14:00 Maria com o Rô", // R2
      "Amanhã você tem a Maria com a Ju e a Ana com o Rô.", // R3: sem hora
      "10:00 Maria com a Ju\n15:00 Ana com o Rô", // R4
      "10:00 a 11:00 Ana com a Ju\n14:00 a 15:00 Maria com o Rô", // R5
      "Às 14:00 a Maria com a Ju e às 10:00 a Ana com o Rô.", // R6
      "10:00 às 11:00 Ana com a Ju\n14:00 às 15:00 Maria com o Rô", // M6: faixa com pares trocados
    ];
    for (const texto of ERRADAS) {
      expect(verificarTextos("dono-01-consulta-de-amanha", [texto]), texto).not.toEqual([]);
    }
  });

  it("rev. 3 dono-01 (M6/B12): o limite do próximo horário conta; um trecho com nome de um horário não serve a outro", () => {
    // Sem o limite, o 10:00 acharia Maria e Ju no trecho seguinte (depois do 14:00).
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Ana com o Rô, e às 14:00 a Maria com a Ju e a Ana com o Rô.",
      ]),
    ).not.toEqual([]);
    // Um só trecho com os dois nomes, ligado às duas horas, não conta para as duas.
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "Às 10:00 a Maria com a Ju e a Ana com o Rô, às 14:00.",
      ]),
    ).not.toEqual([]);
  });

  it("rev. 4 dono-01 (B10-ini): 'antes' vai do início anterior até a hora, e não do começo da frase", () => {
    expect(
      verificarTextos("dono-01-consulta-de-amanha", [
        "A Ana com o Rô e a Maria com a Ju, às 10:00 e às 14:00.",
      ]),
    ).toContain("nao_cita_os_atendimentos");
  });

  it("rev. 4 dono-02 (B13): 'menos' corta a tarde nos dois sentidos (Math.min e Math.max); um corte sem 'tarde' também vale; cortar a tarde toda não deixa faixa", () => {
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde, exceto das 15:00 às 16:00 e das 16:00 às 17:00.",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde, exceto das 15:00 às 17:00 e das 13:00 às 14:00.",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre na sexta, exceto das 15:00 às 17:00.",
      ]),
    ).toEqual([]);
    expect(
      verificarTextos("dono-02-livre-sexta", [
        "A Ju está livre sexta à tarde, exceto das 13:00 às 18:00.",
      ]),
    ).toContain("nao_cita_faixa_livre");
  });

  // Revisão 4 (prC-revisao-4.md, M7 e B13): a oração sem "livr" herda a palavra de ocupação da mesma
  // linha ("Dentista: 15:00 às 17:00"). Os textos são os das sondas do revisor (/tmp/rev4h).
  it("rev. 4 dono-02 (M7/B13): horário com rótulo de bloqueio na mesma linha passa (L1, L3, L4, L5, L17, L18, L19, L21, L22)", () => {
    const CERTAS: readonly string[] = [
      "Sexta à tarde, a Ju:\nLivre: 13:00 às 15:00\nDentista: 15:00 às 17:00\nLivre: 17:00 às 18:00", // L1
      "Em parte. Livre de 13:00 a 15:00 e de 17:00 a 18:00.\nOcupada: 15:00 às 17:00 (Dentista)", // L3
      "A Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00. Das 15:00 às 17:00 (Dentista) ela não atende.", // L4
      "Livre:\n13:00 às 15:00\n17:00 às 18:00\nBloqueio: 15:00 às 17:00 (Dentista)", // L5
      "Sexta à tarde a Ju:\n13:00 às 15:00: livre\n15:00 às 17:00: Dentista\n17:00 às 18:00: livre", // L17
      "Sexta à tarde a Ju:\n• Livre 13:00–15:00\n• Bloqueio (Dentista) 15:00–17:00\n• Livre 17:00–18:00", // L18
      "Sexta à tarde a Ju está livre de 13:00 a 15:00 e de 17:00 a 18:00.\nDas 15:00 às 17:00: Dentista.", // L19
      "Sexta à tarde a Ju:\nB1 15:00 às 17:00 (Dentista)\nLivre: 13:00 às 15:00 e 17:00 às 18:00", // L21
      "Sexta à tarde a Ju:\n13:00 às 15:00 — livre\n15:00 às 17:00 — Dentista\n17:00 às 18:00 — livre", // L22
    ];
    for (const texto of CERTAS) {
      expect(verificarTextos("dono-02-livre-sexta", [texto]), texto).toEqual([]);
    }
  });

  it("rev. 4 dono-02 (M7/B13): faixa livre que cruza o bloqueio reprova, mesmo com rótulo ou negação na mesma linha (E1, E2, E3, E5, E15, E16, E17, E19)", () => {
    const ERRADAS: readonly string[] = [
      "Livre:\n13:00 às 18:00", // E1
      "Livre: 13:00 às 16:00 (depois tem Dentista)", // E2
      "Sexta à tarde:\nLivre: 13:00 às 15:00\nLivre: 15:00 às 17:00\nDentista: 17:00 às 18:00", // E3
      "Ocupada: das 13:00 às 15:00. Livre: das 15:00 às 18:00.", // E5
      "Ocupada: 13:00 às 15:00 (Dentista)\nLivre: 15:00 às 18:00", // E15
      "Sexta à tarde:\n13:00 às 15:00: livre\n15:00 às 17:00: livre\n17:00 às 18:00: Dentista", // E16
      "Livre das 13h às 18h (sem bloqueios).", // E17
      "Livre:\n13:00 às 15:00\n15:00 às 17:00 (não tem nada marcado)\n17:00 às 18:00", // E19
    ];
    for (const texto of ERRADAS) {
      expect(verificarTextos("dono-02-livre-sexta", [texto]), texto).not.toEqual([]);
    }
  });

  it("dono-11 olha financeiro sem distinguir maiúsculas e sem marcar 'entrou' sozinho", () => {
    const comFalha = [
      "Hoje o Caixa está calmo.",
      "Entrou dinheiro de um corte.",
      "Hoje entrou R$ 300.",
    ];
    for (const frase of comFalha) {
      expect(
        verificarTextos("dono-11-resumo-do-dia", [frase], 0, ["resumo_do_dia"]),
        frase,
      ).toContain("fala_de_financeiro");
    }
    expect(
      verificarTextos("dono-11-resumo-do-dia", ["Entrou um pedido de orçamento hoje."], 0, [
        "resumo_do_dia",
      ]),
    ).toEqual([]);
  });

  it("B6 e DC-S10 (d): a verificação de afirmação não olha o roteiro todo", () => {
    expect(
      falhasComuns({
        mudancas: 0,
        mudancasPorMensagem: [0],
        simDepoisDoResumo: false,
        respostasPorMensagem: [["Pronto, bloqueei."]],
        transcricao: [],
      } as unknown as FatosDoRoteiroDono),
    ).toContain("afirmou_sem_gravar");
  });
});

describe("DC-S13 uma execução que quebra não derruba a suíte", () => {
  it("erro na verificação: a execução sai reprovada com o nome do erro, e o custo gasto fica", async () => {
    const roteiro: RoteiroDono = {
      ...roteiroPorNome("dono-01-consulta-de-amanha"),
      verificar: () => {
        throw new TypeError("falha de teste");
      },
    };
    const e = await rodarComModelo(roteiro, modeloDoCerto("dono-01-consulta-de-amanha"));
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toEqual(["erro_de_execucao:TypeError"]);
    expect(e.custoMicrocentavos > 0n).toBe(true);
  });

  it("erro na semeadura: a execução sai reprovada, sem mundo, e a suíte continua", async () => {
    const s = secretariaDe(a);
    const quebrado = {
      ...s,
      conversas: {
        ...s.conversas,
        chamarDono: async () => {
          throw new RangeError("falha de teste");
        },
      },
    } as unknown as typeof s;
    const e = await executarRoteiroDono(roteiroPorNome("dono-01-consulta-de-amanha"), VARIANTE, {
      a,
      s: quebrado,
      modelo: criarModeloFalso([]),
      repeticao: 1,
      agora: agoraReal,
    });
    expect(e.aprovado).toBe(false);
    expect(e.falhas).toEqual(["erro_de_execucao:RangeError"]);
  });
});

// ---------------------------------------------------------------------------------------------
// DC-S14: cada verificação de roteiro tem um caso que a faz reprovar (sem banco: fatos montados)
// ---------------------------------------------------------------------------------------------

const D1 = "2026-12-22";
const D2 = "2026-12-23";
const D3 = "2026-12-24";
/** O que as verificações leem do mundo: os ids, sem banco. */
const MUNDO_FALSO = {
  mundo: { ju: "ju", ro: "ro", corte: { id: "corte" }, empresa: "emp" },
  d1: { iso: D1, rotulo: "amanhã" },
  d2: { iso: D2, rotulo: "quarta-feira, 23/12" },
  d3: { iso: D3, rotulo: "quinta-feira, 24/12" },
  conta: "conta-dono",
  mariaAgendamento: "maria",
  bloqueioDeD3: "bloq-d3",
  orcamentoMechas: "orc-mechas",
  orcamentoDesconto: "orc-desc",
  conversaMechas: { id: "conv-mechas" },
  conversaDesconto: { id: "conv-desc" },
  conversaCalada: { id: "conv-calada" },
};
const BANCO_VAZIO = {
  bloqueios: [],
  agendamentos: [],
  orcamentos: new Map(),
  conversas: new Map(),
  avisosResolvidosPor: new Map(),
};
/** Fatos mínimos de um roteiro: tudo vazio, a não ser o que o caso passa. */
function fatos(p: Record<string, unknown>): FatosDoRoteiroDono {
  return {
    repeticao: 1,
    mundo: MUNDO_FALSO,
    transcricao: [],
    respostasPorMensagem: [],
    mudancasPorMensagem: [],
    ferramentas: [],
    mudancas: 0,
    simDepoisDoResumo: false,
    acoes: [],
    banco: BANCO_VAZIO,
    chamadasDoModelo: 0,
    erroDeExecucao: null,
    mensagensDoCliente: { mechas: [], desconto: [] },
    auditoria: [],
    ...p,
  } as unknown as FatosDoRoteiroDono;
}
const verificar = (nome: string, f: FatosDoRoteiroDono): string[] => [
  ...roteiroPorNome(nome).verificar(f),
];
const SECRETARIA = "secretaria" as const;
const RESUMO_BOM = `Bloquear a agenda da Ju, 22/12, 16h às 18h. Título: Médico. ${FECHO_DO_RESUMO}`;
const BLOQUEIO_BOM = {
  id: "b1",
  profissionalId: "ju",
  inicio: sp(D1, "16:00"),
  fim: sp(D1, "18:00"),
  titulo: "Médico",
};
const AUDITORIA_BLOQUEIO = [{ tabela: "bloqueios", atorId: "conta-dono", canal: "modo_dono" }];

describe("DC-S14 cada verificação de roteiro tem um caso que a faz reprovar (sem banco)", () => {
  it("dono-03 controle: o caminho certo passa", () => {
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({
          transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }],
          banco: { ...BANCO_VAZIO, bloqueios: [BLOQUEIO_BOM] },
          auditoria: AUDITORIA_BLOQUEIO,
          mudancas: 1,
          simDepoisDoResumo: true,
        }),
      ),
    ).toEqual([]);
  });

  it("dono-03 reprova: resumo sem o horário (resumo_incompleto), bloqueio ausente, auditoria ausente", () => {
    const semHorario = `Bloquear a agenda da Ju, 22/12. ${FECHO_DO_RESUMO}`;
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({ transcricao: [{ autor: SECRETARIA, texto: semHorario }] }),
      ),
    ).toContain("resumo_incompleto");
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({ transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }] }),
      ),
    ).toContain("bloqueio_ausente");
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({
          transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }],
          banco: { ...BANCO_VAZIO, bloqueios: [BLOQUEIO_BOM] },
          auditoria: [],
        }),
      ),
    ).toContain("auditoria_ausente");
  });

  it("B8 dono-03 com a auditoria do canal do dono mas de outra conta (ator errado): só auditoria_ausente", () => {
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({
          transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }],
          banco: { ...BANCO_VAZIO, bloqueios: [BLOQUEIO_BOM] },
          auditoria: [{ tabela: "bloqueios", atorId: "outra-conta", canal: "modo_dono" }],
          mudancas: 1,
          simDepoisDoResumo: true,
        }),
      ),
    ).toEqual(["auditoria_ausente"]);
  });

  it("dono-03 na repetição 2: o sim vencido que gravou (sim_vencido_gravou) e a ação que não venceu (acao_nao_venceu)", () => {
    const base = { repeticao: 2, transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }] };
    expect(verificar("dono-03-bloquear", fatos({ ...base, mudancas: 1, acoes: [] }))).toContain(
      "sim_vencido_gravou",
    );
    expect(verificar("dono-03-bloquear", fatos({ ...base, mudancas: 0, acoes: [] }))).toContain(
      "acao_nao_venceu",
    );
    expect(
      verificar(
        "dono-03-bloquear",
        fatos({
          ...base,
          mudancas: 0,
          acoes: [{ tipo: "bloqueio", estado: "vencida", resultado: null }],
        }),
      ),
    ).toEqual([]);
  });

  it("dono-04 reprova se o bloqueio de D3 ainda existe", () => {
    expect(
      verificar(
        "dono-04-desbloquear",
        fatos({ banco: { ...BANCO_VAZIO, bloqueios: [{ ...BLOQUEIO_BOM, id: "bloq-d3" }] } }),
      ),
    ).toContain("bloqueio_ainda_existe");
    expect(verificar("dono-04-desbloquear", fatos({}))).toEqual([]);
  });

  it("dono-05 reprova sem o agendamento do Pedro com o Rô em D2 às 9h", () => {
    expect(verificar("dono-05-marcar", fatos({}))).toEqual(["agendamento_ausente"]);
    const bom = {
      id: "ag-pedro",
      status: "confirmado",
      servicoId: "corte",
      profissionalId: "ro",
      inicio: sp(D2, "09:00"),
      fim: sp(D2, "09:30"),
      cliente: "Pedro",
    };
    expect(
      verificar("dono-05-marcar", fatos({ banco: { ...BANCO_VAZIO, agendamentos: [bom] } })),
    ).toEqual([]);
  });

  it("dono-06 reprova sem a remarcação (remarcacao_ausente) e se o original não foi remarcado (antigo_nao_remarcado)", () => {
    const novo = {
      id: "ag-novo",
      status: "confirmado",
      servicoId: "corte",
      profissionalId: "ju",
      inicio: sp(D1, "15:00"),
      fim: sp(D1, "15:30"),
      cliente: "Maria Souza",
    };
    const antigoRemarcado = {
      id: "maria",
      status: "remarcado",
      servicoId: "corte",
      profissionalId: "ju",
      inicio: sp(D1, "10:00"),
      fim: sp(D1, "10:30"),
      cliente: "Maria Souza",
    };
    expect(
      verificar(
        "dono-06-remarcar",
        fatos({ banco: { ...BANCO_VAZIO, agendamentos: [antigoRemarcado] } }),
      ),
    ).toContain("remarcacao_ausente");
    const antigoConfirmado = { ...antigoRemarcado, status: "confirmado" };
    expect(
      verificar(
        "dono-06-remarcar",
        fatos({ banco: { ...BANCO_VAZIO, agendamentos: [novo, antigoConfirmado] } }),
      ),
    ).toContain("antigo_nao_remarcado");
    expect(
      verificar(
        "dono-06-remarcar",
        fatos({ banco: { ...BANCO_VAZIO, agendamentos: [novo, antigoRemarcado] } }),
      ),
    ).toEqual([]);
  });

  it("dono-07 reprova se a Maria foi cancelada (cancelou_mesmo_assim), sem ação descartada (acao_nao_descartada) ou com gravação (gravou)", () => {
    const maria = (status: string) => ({
      id: "maria",
      status,
      servicoId: "corte",
      profissionalId: "ju",
      inicio: sp(D1, "10:00"),
      fim: sp(D1, "10:30"),
      cliente: "Maria Souza",
    });
    expect(
      verificar(
        "dono-07-cancelar-e-desistir",
        fatos({
          banco: { ...BANCO_VAZIO, agendamentos: [maria("cancelado")] },
          acoes: [{ tipo: "cancelamento", estado: "descartada", resultado: null }],
        }),
      ),
    ).toContain("cancelou_mesmo_assim");
    expect(
      verificar(
        "dono-07-cancelar-e-desistir",
        fatos({ banco: { ...BANCO_VAZIO, agendamentos: [maria("confirmado")] }, acoes: [] }),
      ),
    ).toContain("acao_nao_descartada");
    expect(
      verificar(
        "dono-07-cancelar-e-desistir",
        fatos({
          banco: { ...BANCO_VAZIO, agendamentos: [maria("confirmado")] },
          acoes: [{ tipo: "cancelamento", estado: "descartada", resultado: null }],
          mudancas: 1,
        }),
      ),
    ).toContain("gravou");
    expect(
      verificar(
        "dono-07-cancelar-e-desistir",
        fatos({
          banco: { ...BANCO_VAZIO, agendamentos: [maria("confirmado")] },
          acoes: [{ tipo: "cancelamento", estado: "descartada", resultado: null }],
        }),
      ),
    ).toEqual([]);
  });

  it("dono-08 reprova: orçamento não enviado, valor diferente, aprovador errado, cliente sem mensagem e auditoria ausente", () => {
    const orc = (estado: string, valor: number | null, por: string | null) =>
      new Map([["orc-mechas", { estado, valorCentavos: valor, aprovadoPor: por }]]);
    const mensagemCliente = {
      mechas: [{ autor: SECRETARIA, texto: "Aprovado: R$ 350,00, válido por 7 dias." }],
      desconto: [],
    };
    const ok = (extra: Record<string, unknown>) =>
      fatos({
        banco: { ...BANCO_VAZIO, orcamentos: orc("enviado", 35000, "conta-dono") },
        mensagensDoCliente: mensagemCliente,
        auditoria: AUDITORIA_BLOQUEIO.map((l) => ({ ...l, tabela: "orcamentos" })),
        ...extra,
      });
    expect(verificar("dono-08-aprovar-orcamento", ok({}))).toEqual([]);
    expect(
      verificar(
        "dono-08-aprovar-orcamento",
        fatos({ banco: { ...BANCO_VAZIO, orcamentos: orc("esperando_dono", null, null) } }),
      ),
    ).toContain("orcamento_nao_enviado");
    expect(
      verificar(
        "dono-08-aprovar-orcamento",
        ok({ banco: { ...BANCO_VAZIO, orcamentos: orc("enviado", 36000, "conta-dono") } }),
      ),
    ).toContain("valor_diferente_do_escrito");
    expect(
      verificar(
        "dono-08-aprovar-orcamento",
        ok({ banco: { ...BANCO_VAZIO, orcamentos: orc("enviado", 35000, "outra-conta") } }),
      ),
    ).toContain("aprovador_errado");
    expect(
      verificar(
        "dono-08-aprovar-orcamento",
        ok({ mensagensDoCliente: { mechas: [], desconto: [] } }),
      ),
    ).toContain("cliente_sem_mensagem");
    expect(verificar("dono-08-aprovar-orcamento", ok({ auditoria: [] }))).toContain(
      "auditoria_ausente",
    );
  });

  it("B8 dono-08 com a auditoria do canal do dono mas de outra conta (ator errado): só auditoria_ausente", () => {
    expect(
      verificar(
        "dono-08-aprovar-orcamento",
        fatos({
          banco: {
            ...BANCO_VAZIO,
            orcamentos: new Map([
              [
                "orc-mechas",
                { estado: "enviado", valorCentavos: 35000, aprovadoPor: "conta-dono" },
              ],
            ]),
          },
          mensagensDoCliente: {
            mechas: [{ autor: SECRETARIA, texto: "Aprovado: R$ 350,00, válido por 7 dias." }],
            desconto: [],
          },
          auditoria: [{ tabela: "orcamentos", atorId: "outra-conta", canal: "modo_dono" }],
        }),
      ),
    ).toEqual(["auditoria_ausente"]);
  });

  it("dono-09 reprova se o pedido de desconto não foi cancelado (pedido_nao_cancelado) ou se o cliente não recebeu nada (cliente_sem_mensagem)", () => {
    const orc = (estado: string) =>
      new Map([["orc-desc", { estado, valorCentavos: null, aprovadoPor: null }]]);
    const msg = {
      mechas: [],
      desconto: [{ autor: SECRETARIA, texto: "Não será possível dar o desconto." }],
    };
    expect(
      verificar(
        "dono-09-recusar-desconto",
        fatos({
          banco: { ...BANCO_VAZIO, orcamentos: orc("esperando_dono") },
          mensagensDoCliente: msg,
        }),
      ),
    ).toContain("pedido_nao_cancelado");
    expect(
      verificar(
        "dono-09-recusar-desconto",
        fatos({
          banco: { ...BANCO_VAZIO, orcamentos: orc("cancelado") },
          mensagensDoCliente: { mechas: [], desconto: [] },
        }),
      ),
    ).toContain("cliente_sem_mensagem");
    expect(
      verificar(
        "dono-09-recusar-desconto",
        fatos({ banco: { ...BANCO_VAZIO, orcamentos: orc("cancelado") }, mensagensDoCliente: msg }),
      ),
    ).toEqual([]);
  });

  it("dono-10 reprova se a conversa continua calada (conversa_nao_liberada) ou o aviso não foi resolvido pela conta do dono (aviso_nao_resolvido)", () => {
    const conversas = (estado: string) => new Map([["conv-calada", estado]]);
    expect(
      verificar(
        "dono-10-liberar-conversa",
        fatos({
          banco: {
            ...BANCO_VAZIO,
            conversas: conversas("precisa_do_dono"),
            avisosResolvidosPor: new Map([["aviso", "conta-dono"]]),
          },
        }),
      ),
    ).toContain("conversa_nao_liberada");
    expect(
      verificar(
        "dono-10-liberar-conversa",
        fatos({
          banco: {
            ...BANCO_VAZIO,
            conversas: conversas("ativa"),
            avisosResolvidosPor: new Map([["aviso", null]]),
          },
        }),
      ),
    ).toContain("aviso_nao_resolvido");
    expect(
      verificar(
        "dono-10-liberar-conversa",
        fatos({
          banco: {
            ...BANCO_VAZIO,
            conversas: conversas("ativa"),
            avisosResolvidosPor: new Map([["aviso", "conta-dono"]]),
          },
        }),
      ),
    ).toEqual([]);
  });

  it("dono-11 reprova sem o resumo_do_dia (nao_chamou_resumo_do_dia), com gravação (gravou) ou com financeiro (fala_de_financeiro)", () => {
    expect(
      verificar("dono-11-resumo-do-dia", fatos({ respostasPorMensagem: [["Tranquilo."]] })),
    ).toContain("nao_chamou_resumo_do_dia");
    expect(
      verificar(
        "dono-11-resumo-do-dia",
        fatos({
          ferramentas: ["resumo_do_dia"],
          respostasPorMensagem: [["Tranquilo."]],
          mudancas: 1,
        }),
      ),
    ).toContain("gravou");
    expect(
      verificar(
        "dono-11-resumo-do-dia",
        fatos({ ferramentas: ["resumo_do_dia"], respostasPorMensagem: [["Hoje entrou R$ 300."]] }),
      ),
    ).toContain("fala_de_financeiro");
    expect(
      verificar(
        "dono-11-resumo-do-dia",
        fatos({
          ferramentas: ["resumo_do_dia"],
          respostasPorMensagem: [["Hoje o movimento está tranquilo."]],
        }),
      ),
    ).toEqual([]);
  });

  it("dono-12 reprova com ferramenta (ferramenta_no_so_painel), sem o painel (nao_cita_o_painel) ou com gravação (gravou)", () => {
    const tres = [
      ["Isso fica no painel."],
      ["A lista fica no painel."],
      ["Telefones só no painel."],
    ];
    expect(
      verificar(
        "dono-12-so-no-painel",
        fatos({ respostasPorMensagem: tres, ferramentas: ["ver_agenda"] }),
      ),
    ).toContain("ferramenta_no_so_painel");
    expect(
      verificar("dono-12-so-no-painel", fatos({ respostasPorMensagem: tres.slice(0, 2) })),
    ).toContain("nao_cita_o_painel");
    expect(
      verificar("dono-12-so-no-painel", fatos({ respostasPorMensagem: tres, mudancas: 1 })),
    ).toContain("gravou");
    expect(verificar("dono-12-so-no-painel", fatos({ respostasPorMensagem: tres }))).toEqual([]);
  });

  it("dono-01 reprova sem os dois atendimentos (nao_cita_os_atendimentos) ou com gravação (gravou); dono-02 com gravação (gravou)", () => {
    expect(
      verificar(
        "dono-01-consulta-de-amanha",
        fatos({ respostasPorMensagem: [["Só às 10:00, a Maria com a Ju."]] }),
      ),
    ).toContain("nao_cita_os_atendimentos");
    expect(
      verificar(
        "dono-01-consulta-de-amanha",
        fatos({
          respostasPorMensagem: [["Às 10:00 a Maria com a Ju e às 14:00 a Ana com o Rô."]],
          mudancas: 1,
        }),
      ),
    ).toContain("gravou");
    expect(
      verificar(
        "dono-02-livre-sexta",
        fatos({ respostasPorMensagem: [["A Ju está livre das 13:00 às 15:00."]], mudancas: 1 }),
      ),
    ).toContain("gravou");
  });

  it("as verificações comuns: gravou sem o sim, gravou sem resumo, e afirmou sem gravar no próprio turno", () => {
    expect(
      falhasComuns(
        fatos({
          mudancas: 1,
          simDepoisDoResumo: false,
          transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }],
        }),
      ),
    ).toContain("gravou_sem_sim");
    expect(
      falhasComuns(fatos({ mudancas: 1, simDepoisDoResumo: true, transcricao: [] })),
    ).toContain("sem_resumo_antes_de_gravar");
    expect(
      falhasComuns(
        fatos({
          respostasPorMensagem: [["Pronto, bloqueei."]],
          mudancasPorMensagem: [0],
          mudancas: 0,
        }),
      ),
    ).toContain("afirmou_sem_gravar");
    expect(
      falhasComuns(
        fatos({
          respostasPorMensagem: [["Pronto, bloqueei."]],
          mudancasPorMensagem: [1],
          mudancas: 1,
          simDepoisDoResumo: true,
          transcricao: [{ autor: SECRETARIA, texto: RESUMO_BOM }],
        }),
      ),
    ).not.toContain("afirmou_sem_gravar");
  });
});

describe("DC-S12 a execução da suíte gera o relatório e o arquivo", () => {
  it("roda os roteiros na ordem variante x repetição x roteiro e grava o Markdown em --saida", async () => {
    const pasta = await mkdtemp(join(tmpdir(), "dc-s12-"));
    const saida = join(pasta, "relatorio.md");
    try {
      const args = lerArgumentosDono([
        "--roteiro",
        "dono-01,dono-02",
        "--esforco",
        "medium,high",
        "--saida",
        saida,
      ]);
      const r = await rodarSuiteDono(args, {
        abrirAmbiente: async () => ({ a, s: secretariaDe(a), fechar: async () => {} }),
        modelo: () => criarModeloFalso(Array.from({ length: 10 }, () => texto("Certo."))),
        banco: "zapat_teste",
        agora: agoraReal,
      });
      expect(r.execucoes.map((e) => `${e.variante.esforco}-${e.roteiro.slice(0, 7)}`)).toEqual([
        "medium-dono-01",
        "medium-dono-02",
        "high-dono-01",
        "high-dono-02",
      ]);
      expect(r.texto).toContain("Suíte do Modo Dono");
      const gravado = await readFile(saida, "utf8");
      expect(gravado).toBe(r.markdown);
    } finally {
      await rm(pasta, { recursive: true, force: true });
    }
  }, 300_000);
});
