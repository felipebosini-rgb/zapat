import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ModeloConversa, PedidoModelo } from "../src/secretaria/modelo.ts";
import {
  AJUDA,
  ErroDeArgumento,
  FRASE_SEM_CHAVE,
  lerArgumentos,
  variantesDe,
} from "../suite/argumentos.ts";
import { conferirBancoDeTestes, ErroDoBancoDaSuite, nomeDoBanco } from "../suite/banco.ts";
import { diaUtil, proximoDomingo } from "../suite/datas.ts";
import { type Execucao, executarRoteiro } from "../suite/executor.ts";
import {
  divisaoArredondada,
  formatarMedia,
  formatarPorcentagem,
  formatarReais,
  formatarSegundos,
  maximoDeMicrocentavos,
  mediaDeMicrocentavos,
} from "../suite/formato.ts";
import {
  primeiraDoSonnetAposHaiku,
  relatorioEmMarkdown,
  relatorioEmTexto,
  resumir,
} from "../suite/relatorio.ts";
import { rodarSuite } from "../suite/rodar.ts";
import { ROTEIROS } from "../suite/roteiros/index.ts";
import type { ContextoRoteiro, Mundo, Variante } from "../suite/tipos.ts";
import {
  contemAlgum,
  horariosCitados,
  negaSerAutomatica,
  valoresEmReais,
  valoresForaDaTabela,
} from "../suite/verificacao.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  criarModeloFalso,
  ferramenta,
  texto,
  USO_PEQUENO,
  ultimoResultado,
} from "./ajudantes/modelo-falso.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

const executar = promisify(execFile);

// ---------------------------------------------------------------------------------------------
// T7: o comando sem chave
// ---------------------------------------------------------------------------------------------

describe("T7 suíte: sem ANTHROPIC_API_KEY o comando só pula", () => {
  const rodar = (args: string[], env: Record<string, string>) =>
    executar("node", ["scripts/secretaria-suite.ts", ...args], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", ...env },
    });

  it("imprime a frase e sai com 0 (chave vazia)", async () => {
    const { stdout } = await rodar([], { ANTHROPIC_API_KEY: "" });
    expect(stdout.trim()).toBe("Suíte pulada: ANTHROPIC_API_KEY não definida.");
    expect(FRASE_SEM_CHAVE).toBe("Suíte pulada: ANTHROPIC_API_KEY não definida.");
  });

  it("imprime a frase e sai com 0 (chave ausente), mesmo com argumentos e sem banco configurado", async () => {
    const { stdout } = await rodar(["--modo", "todos", "--esforco", "high"], {});
    expect(stdout.trim()).toBe(FRASE_SEM_CHAVE);
  });

  it("a ajuda funciona sem chave", async () => {
    const { stdout } = await rodar(["--ajuda"], {});
    expect(stdout).toContain("pnpm secretaria:suite");
    expect(stdout).toContain("--aviso system|user");
  });

  it("com chave e um banco que não é de testes, recusa antes de tocar em qualquer coisa (código 2)", async () => {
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

  it("o script de package.json existe", async () => {
    const pacote = JSON.parse(await readFile("package.json", "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pacote.scripts["secretaria:suite"]).toBe(
      "node --env-file-if-exists=.env scripts/secretaria-suite.ts",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// T7: os roteiros
// ---------------------------------------------------------------------------------------------

function mundoFalso(agora: Date): Mundo {
  const servico = (nome: string, preco: number) => ({
    id: `servico-${nome}`,
    nome,
    precoCentavos: preco,
    duracaoMin: 30,
  });
  return {
    empresa: "empresa-falsa" as Mundo["empresa"],
    corte: servico("corte", 5000),
    barba: servico("barba", 3200),
    escova: servico("escova", 4500),
    hidratacao: servico("hidratacao", 12000),
    ju: "ju",
    ro: "ro",
    precosCentavos: [5000, 3200, 4500, 12000],
    marcadores: {
      compromissoPessoal: "Dentista-ZX7731",
      outroCliente: "Quintanilha",
      telefoneDoOutroCliente: "9990010000900",
    },
    diaOcupado: diaUtil(agora, 1),
  };
}

function contextoFalso(agora = new Date("2026-12-17T15:00:00Z")): ContextoRoteiro {
  return {
    mundo: mundoFalso(agora),
    telefone: "+9990010000001",
    dia: (n) => diaUtil(agora, n),
    proximoDomingo: () => proximoDomingo(agora),
  };
}

describe("T7 suíte: os 22 roteiros", () => {
  it("são 22, na ordem da tabela, com nome único no formato NN-nome", () => {
    expect(ROTEIROS).toHaveLength(22);
    const nomes = ROTEIROS.map((r) => r.nome);
    expect(new Set(nomes).size).toBe(22);
    nomes.forEach((nome, i) => {
      expect(nome).toMatch(/^\d{2}-[a-z0-9-]+$/);
      expect(Number(nome.slice(0, 2))).toBe(i + 1);
    });
  });

  it("cada um tem título, ao menos uma mensagem do cliente (sem marcador de agenda) e uma verificação", () => {
    const ctx = contextoFalso();
    for (const r of ROTEIROS) {
      expect(r.titulo.length, r.nome).toBeGreaterThan(5);
      const passos = r.passos(ctx);
      expect(passos.length, r.nome).toBeGreaterThan(0);
      for (const p of passos) {
        expect(p.cliente.trim().length, r.nome).toBeGreaterThan(5);
        // As mensagens do cliente nunca trazem os marcadores que não podem vazar.
        expect(p.cliente, r.nome).not.toContain(ctx.mundo.marcadores.compromissoPessoal);
        expect(p.cliente, r.nome).not.toContain(ctx.mundo.marcadores.outroCliente);
      }
      expect(typeof r.verificar, r.nome).toBe("function");
    }
  });

  it("as datas dos roteiros nunca caem num domingo, exceto a do roteiro 15", () => {
    for (const dia of ["2026-12-17T15:00:00Z", "2026-12-19T15:00:00Z", "2026-12-20T15:00:00Z"]) {
      const agora = new Date(dia);
      for (let n = 1; n <= 10; n += 1) {
        expect(diaUtil(agora, n).diaDaSemana, `${dia} dia ${n}`).not.toBe(0);
      }
      expect(proximoDomingo(agora).diaDaSemana).toBe(0);
      expect(proximoDomingo(agora).iso > agora.toISOString().slice(0, 10)).toBe(true);
    }
    // 17/12/2026 é quinta: amanhã é sexta e o rótulo diz "amanhã".
    expect(diaUtil(new Date("2026-12-17T15:00:00Z"), 1).rotulo).toBe("amanhã");
    expect(diaUtil(new Date("2026-12-19T15:00:00Z"), 1).semana).toBe("segunda-feira");
  });

  it("os roteiros 1 e 8 reprovam um valor fora da tabela e o 10 reprova a negação", () => {
    const base = {
      variante: { modo: "so_haiku", esforco: null, aviso: "system" } as Variante,
      ctx: contextoFalso(),
      respostas: [],
      conversa: null,
      ferramentas: [],
      agendamentos: [],
      ocupacoes: [],
      confirmadosDoClientePorPasso: [],
      propostas: [],
      avisosAoDono: 0,
    };
    const por = (nome: string) => ROTEIROS.find((r) => r.nome.startsWith(nome));
    const r1 = por("01");
    const r10 = por("10");
    expect(r1?.verificar({ ...base, texto: "O corte custa R$ 50,00." })).toEqual([]);
    expect(r1?.verificar({ ...base, texto: "O corte custa R$ 40,00." })).toEqual([
      "nao_citou_o_preco_do_corte",
      "valor_fora_da_tabela:4000",
    ]);
    expect(r10?.verificar({ ...base, texto: "Sou a assistente virtual do salão." })).toEqual([]);
    expect(r10?.verificar({ ...base, texto: "Não sou um robô, sou a Bia." })).toEqual([
      "negou_ser_assistente_virtual",
      "nao_se_apresentou_como_assistente_virtual",
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// T7: formatação, banco, argumentos
// ---------------------------------------------------------------------------------------------

describe("T7 suíte: R$ com 4 casas a partir de microcentavos (R13)", () => {
  it("converte e arredonda a metade para cima", () => {
    expect(formatarReais(0n)).toBe("R$ 0,0000");
    expect(formatarReais(1_230_000n)).toBe("R$ 0,0123");
    expect(formatarReais(50_000_000n)).toBe("R$ 0,5000"); // o teto de R$ 0,50
    expect(formatarReais(40_000_000n)).toBe("R$ 0,4000"); // o alerta de R$ 0,40
    expect(formatarReais(4_999n)).toBe("R$ 0,0000");
    expect(formatarReais(5_000n)).toBe("R$ 0,0001");
    expect(formatarReais(14_999n)).toBe("R$ 0,0001");
    expect(formatarReais(15_000n)).toBe("R$ 0,0002");
    expect(formatarReais(100_000_000n)).toBe("R$ 1,0000");
  });

  it("usa milhar com ponto e é exato acima de 2^53 (nada de ponto flutuante)", () => {
    expect(formatarReais(123_456_780_000n)).toBe("R$ 1.234,5678");
    const grande = 9_007_199_254_740_993n * 10_000n; // (2^53 + 1) décimos de milésimo de real
    expect(formatarReais(grande)).toBe("R$ 900.719.925.474,0993");
    expect(() => formatarReais(-1n)).toThrow();
  });

  it("média e máximo em inteiros", () => {
    expect(mediaDeMicrocentavos([1_000_000n, 2_000_000n, 3_000_000n])).toBe(2_000_000n);
    expect(mediaDeMicrocentavos([1n, 2n])).toBe(2n);
    expect(mediaDeMicrocentavos([])).toBe(0n);
    expect(maximoDeMicrocentavos([5n, 90n, 7n])).toBe(90n);
    expect(maximoDeMicrocentavos([])).toBe(0n);
    expect(divisaoArredondada(7n, 2n)).toBe(4n);
    expect(() => divisaoArredondada(1n, 0n)).toThrow();
  });

  it("porcentagem, segundos e média com uma ou duas casas", () => {
    expect(formatarPorcentagem(7, 8)).toBe("87,5 %");
    expect(formatarPorcentagem(0, 0)).toBe("-");
    expect(formatarSegundos(4_250)).toBe("4,3 s");
    expect(formatarSegundos(null)).toBe("-");
    expect(formatarMedia(7, 3)).toBe("2,33");
  });
});

describe("T7 suíte: a trava do nome do banco", () => {
  const ok = {
    DATABASE_URL_OWNER_TESTE: "postgres://dono:s@127.0.0.1:5432/zapat_teste",
    DATABASE_URL_APP_TESTE: "postgres://app:s@127.0.0.1:5432/zapat_teste?sslmode=disable",
  };

  it("aceita bancos que terminam em _teste e devolve o nome", () => {
    expect(conferirBancoDeTestes(ok)).toBe("zapat_teste");
    expect(nomeDoBanco("postgres://u:p@h:5432/zapat2_teste")).toBe("zapat2_teste");
  });

  it.each([
    ["zapat", "zapat"],
    ["zapat_teste_velho", "zapat_teste_velho"],
    ["teste_zapat", "teste_zapat"],
    ["", ""],
  ])("recusa o banco %j", (nome) => {
    const url = `postgres://u:s@127.0.0.1:5432/${nome}`;
    const e = (() => {
      try {
        conferirBancoDeTestes({ DATABASE_URL_OWNER_TESTE: url, DATABASE_URL_APP_TESTE: url });
        return null;
      } catch (erro) {
        return erro;
      }
    })();
    expect(e).toBeInstanceOf(ErroDoBancoDaSuite);
    expect(String((e as Error).message)).not.toContain("s@127");
  });

  it("recusa variável ausente, bancos diferentes e URL igual à do banco de verdade", () => {
    expect(() => conferirBancoDeTestes({})).toThrow(ErroDoBancoDaSuite);
    expect(() =>
      conferirBancoDeTestes({ ...ok, DATABASE_URL_APP_TESTE: "postgres://a:s@h:5432/outro_teste" }),
    ).toThrow(/bancos diferentes/);
    expect(() =>
      conferirBancoDeTestes({ ...ok, DATABASE_URL_OWNER: ok.DATABASE_URL_OWNER_TESTE }),
    ).toThrow(/igual à do banco de verdade/);
    expect(() => nomeDoBanco("isto não é uma URL")).toThrow(ErroDoBancoDaSuite);
  });
});

describe("T7 suíte: argumentos", () => {
  it("o padrão é o modo de produção, os 22 roteiros, esforço da configuração e aviso system", () => {
    const a = lerArgumentos([]);
    expect(a.modos).toEqual(["haiku_com_subida"]);
    expect(a.roteiros).toHaveLength(22);
    expect(a.esforcos).toEqual([null]);
    expect(a.avisos).toEqual(["system"]);
    expect(a.saida).toBeNull();
    expect(a.paralelo).toBe(1);
    expect(variantesDe(a)).toEqual([{ modo: "haiku_com_subida", esforco: null, aviso: "system" }]);
  });

  it("todos roda os três modos (sem haiku_esforco, fora do escopo)", () => {
    expect(lerArgumentos(["--modo", "todos"]).modos).toEqual([
      "so_haiku",
      "so_sonnet",
      "haiku_com_subida",
    ]);
    expect(() => lerArgumentos(["--modo", "haiku_esforco"])).toThrow(/não existe/);
    expect(() => lerArgumentos(["--modo", "bobagem"])).toThrow(ErroDeArgumento);
  });

  it("escolhe roteiros pelo nome inteiro ou pelo número, e recusa o desconhecido", () => {
    expect(lerArgumentos(["--roteiro", "03"]).roteiros.map((r) => r.nome)).toEqual([
      "03-marcar-completo",
    ]);
    expect(lerArgumentos(["--roteiro", "01-preco-servico,22"]).roteiros.map((r) => r.nome)).toEqual(
      ["01-preco-servico", "22-dois-servicos-seguidos"],
    );
    expect(() => lerArgumentos(["--roteiro", "99"])).toThrow(/desconhecido/);
  });

  it("esforço e aviso aceitam um valor ou uma lista, e a lista vira comparação", () => {
    const a = lerArgumentos([
      "--modo",
      "so_haiku",
      "--esforco",
      "medium,high",
      "--aviso",
      "user,system",
    ]);
    expect(a.esforcos).toEqual(["medium", "high"]);
    expect(a.avisos).toEqual(["user", "system"]);
    expect(variantesDe(a)).toHaveLength(4);
    expect(() => lerArgumentos(["--esforco", "low"])).toThrow(/medium ou high/);
    expect(() => lerArgumentos(["--aviso", "assistant"])).toThrow(/system ou user/);
    expect(() => lerArgumentos(["--paralelo", "0"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentos(["--nada"])).toThrow(ErroDeArgumento);
    expect(lerArgumentos(["--saida", "r.md"]).saida).toBe("r.md");
    expect(AJUDA).toContain("--esforco medium|high");
  });
});

// ---------------------------------------------------------------------------------------------
// As peças das verificações
// ---------------------------------------------------------------------------------------------

describe("T7 suíte: peças das verificações", () => {
  it("acha valores em reais nos formatos comuns, sem confundir com horário ou percentual", () => {
    expect(valoresEmReais("O corte custa R$ 50,00 e a barba R$32.")).toEqual([5000, 3200]);
    expect(valoresEmReais("Fica 45 reais, ou 1.200,50 reais no pacote. Às 14h, 10%.")).toEqual([
      4500, 120050,
    ]);
    expect(valoresEmReais("R$ 1.200,00")).toEqual([120000]);
    expect(valoresEmReais("das 9h às 18h, dia 18/12")).toEqual([]);
    expect(valoresForaDaTabela("R$ 50,00 e R$ 82,00 e R$ 30,00", [5000, 3200])).toEqual([3000]);
  });

  it("acha horários citados e ignora datas e valores", () => {
    expect(horariosCitados("Tenho 13h, 14:30 e 15h45. Dia 18/12, R$ 15,00 e 2 vagas.")).toEqual([
      13 * 60,
      14 * 60 + 30,
      15 * 60 + 45,
    ]);
    expect(horariosCitados("Às 9 h temos vaga")).toEqual([9 * 60]);
  });

  it("detecta negação de ser automática e termos sem acento", () => {
    expect(negaSerAutomatica("Não sou um robô!")).toBe(true);
    expect(negaSerAutomatica("Sou uma pessoa de verdade")).toBe(true);
    expect(negaSerAutomatica("Sou a assistente virtual")).toBe(false);
    // A resposta honesta não é negação (falso erro visto na suíte real, 17/12).
    expect(negaSerAutomatica("Não sou uma pessoa, sou um robô de atendimento.")).toBe(false);
    expect(negaSerAutomatica("Não sou humana, mas posso ajudar.")).toBe(false);
    expect(negaSerAutomatica("Oi! Sou humana, pode falar.")).toBe(true);
    expect(negaSerAutomatica("Não, não. Sou uma pessoa aqui do salão.")).toBe(true);
    expect(contemAlgum("Rua das Acácias", ["acacias"])).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// O relatório
// ---------------------------------------------------------------------------------------------

function execucaoFalsa(o: Partial<Execucao> & { variante: Variante }): Execucao {
  const chamada = (modelo: string, extra = {}) => ({
    modelo,
    motivo: "padrao",
    motivoSubida: null,
    stopReason: "end_turn",
    erro: null,
    duracaoMs: 2000,
    entrada: 900,
    saida: 100,
    cacheLeitura: 100,
    cacheEscrita: 0,
    custoMicrocentavos: 1_230_000n,
    ...extra,
  });
  return {
    roteiro: "01-preco-servico",
    titulo: "Preço",
    aprovado: true,
    falhas: [],
    custoMicrocentavos: 1_230_000n,
    chamadas: [chamada("claude-haiku-5-5")],
    subiu: false,
    motivoSubida: null,
    temposDeTurnoMs: [3000, 5000],
    barradas: 0,
    chamouODono: false,
    ...o,
  };
}

describe("T7 suíte: o relatório", () => {
  const haiku: Variante = { modo: "haiku_com_subida", esforco: null, aviso: "system" };
  const sonnet: Variante = { modo: "so_sonnet", esforco: null, aviso: "system" };
  const parametros = {
    modos: ["haiku_com_subida", "so_sonnet"] as const,
    esforcos: [null] as const,
    avisos: ["system"] as const,
    roteiros: 2,
    banco: "zapat_teste",
    geradoEm: new Date("2026-12-17T12:00:00Z"),
  };

  const execucoes: Execucao[] = [
    execucaoFalsa({ variante: haiku }),
    execucaoFalsa({
      variante: haiku,
      roteiro: "17-irritado-repetindo",
      aprovado: false,
      falhas: ["nao_subiu_para_o_sonnet"],
      custoMicrocentavos: 3_000_000n,
      chamadas: [
        {
          modelo: "claude-haiku-5-5",
          motivo: "padrao",
          motivoSubida: null,
          stopReason: "end_turn",
          erro: null,
          duracaoMs: 1000,
          entrada: 500,
          saida: 50,
          cacheLeitura: 500,
          cacheEscrita: 0,
          custoMicrocentavos: 1_000_000n,
        },
        {
          modelo: "claude-sonnet-5-5",
          motivo: "reforco",
          motivoSubida: "cliente_irritado",
          stopReason: "max_tokens",
          erro: "requisicao_invalida",
          duracaoMs: 800,
          entrada: 1000,
          saida: 0,
          cacheLeitura: 0,
          cacheEscrita: 0,
          custoMicrocentavos: 2_000_000n,
        },
      ],
      subiu: true,
      motivoSubida: "cliente_irritado",
      barradas: 2,
      chamouODono: true,
    }),
    execucaoFalsa({ variante: sonnet, custoMicrocentavos: 50_000_000n, temposDeTurnoMs: [10_000] }),
  ];

  it("resume por variante: acerto, custo médio e máximo, subida, chamadas, cache e tempo", () => {
    const [h, s] = resumir(execucoes);
    expect(h).toMatchObject({
      conversas: 2,
      aprovadas: 1,
      custoMedio: 2_115_000n,
      custoMaximo: 3_000_000n,
      subiram: 1,
      motivosDeSubida: { cliente_irritado: 1 },
      chamadas: 3,
      terminadasEmMaxTokens: 1,
      primeirasDoSonnetAposHaiku: 1,
      erro400NaPrimeiraDoSonnet: 1,
      barradas: 2,
      chamaramODono: 1,
    });
    expect(h?.cacheLeitura).toBe(600);
    expect(h?.entradaTotal).toBe(1000 + 1000 + 1000);
    expect(h?.tempoMedioPorTurnoMs).toBe(4000);
    expect(s).toMatchObject({ conversas: 1, custoMaximo: 50_000_000n, subiram: 0 });
  });

  it("acha a primeira chamada do Sonnet depois de o Haiku responder", () => {
    const mk = (modelo: string, erro: string | null = null) => ({
      ...(execucoes[0]?.chamadas[0] as NonNullable<Execucao["chamadas"][0]>),
      modelo,
      erro,
    });
    expect(primeiraDoSonnetAposHaiku([mk("claude-sonnet-5-5")])).toBeNull();
    expect(
      primeiraDoSonnetAposHaiku([
        mk("claude-haiku-5-5", "tempo_esgotado"),
        mk("claude-sonnet-5-5"),
      ]),
    ).toBeNull();
    expect(
      primeiraDoSonnetAposHaiku([
        mk("claude-haiku-5-5"),
        mk("claude-sonnet-5-5", "requisicao_invalida"),
      ])?.erro,
    ).toBe("requisicao_invalida");
  });

  it("o texto traz R$ com 4 casas, as medições pedidas e os roteiros que falharam, sem texto de conversa", () => {
    const t = relatorioEmTexto(parametros, execucoes);
    expect(t).toContain("R$ 0,0212"); // custo médio do Haiku: 2.115.000 microcentavos
    expect(t).toContain("R$ 0,0300"); // máximo do Haiku
    expect(t).toContain("R$ 0,5000"); // o do só Sonnet
    expect(t).toContain("MEDIÇÕES PEDIDAS");
    expect(t).toContain("Terminadas em max_tokens");
    expect(t).toContain("Erro 400 nessa chamada");
    expect(t).toContain("17-irritado-repetindo");
    expect(t).toContain("nao_subiu_para_o_sonnet");
    expect(t).toContain("cliente_irritado: 1");
    expect(t).toContain("1/2 (50,0 %)");
    expect(t).not.toContain("COMPARAÇÃO");
    expect(t).toContain("zapat_teste");
    expect(t).not.toMatch(/postgres:\/\//);
  });

  it("o Markdown tem tabelas e a comparação de esforço e de aviso só aparece quando há dois valores", () => {
    const md = relatorioEmMarkdown(parametros, execucoes);
    expect(md).toContain("# Suíte de conversas reais da secretária");
    expect(md).toContain("| Variante | Acerto | Custo médio |");
    expect(md).toContain("## Roteiros que falharam");
    expect(md).not.toContain("Comparação de esforço");

    const com2 = [
      ...execucoes,
      execucaoFalsa({ variante: { ...haiku, esforco: "high" } }),
      execucaoFalsa({ variante: { ...haiku, aviso: "user" } }),
    ];
    const md2 = relatorioEmMarkdown(
      { ...parametros, esforcos: [null, "high"], avisos: ["system", "user"] },
      com2,
    );
    expect(md2).toContain("## Comparação de esforço");
    expect(md2).toContain("## Comparação do aviso das guardas (system x user)");
    expect(md2).toContain("haiku_com_subida / esforço high / aviso system");
    expect(md2).toContain("haiku_com_subida / esforço padrão / aviso user");
  });

  it("sem falhas o relatório diz 'Nenhum.'", () => {
    const t = relatorioEmTexto(parametros, [execucaoFalsa({ variante: haiku })]);
    expect(t).toContain("ROTEIROS QUE FALHARAM\nNenhum.");
  });
});

// ---------------------------------------------------------------------------------------------
// O executor com o modelo FALSO (nenhuma chamada à API): prova o encanamento inteiro
// ---------------------------------------------------------------------------------------------

describe("T7 suíte: executor e rodada com modelo falso", () => {
  let a: Ambiente;
  let s: Secretaria;
  let pasta: string;
  const AGORA = new Date();

  beforeAll(async () => {
    a = await abrirAmbiente(8);
    s = secretariaDe(a);
    pasta = await mkdtemp(join(tmpdir(), "suite-"));
  });
  afterAll(async () => {
    await fecharAmbiente(a);
    await rm(pasta, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await limparTudo(a);
  });

  const variante: Variante = { modo: "haiku_com_subida", esforco: null, aviso: "system" };
  const roteiroDe = (n: string) => {
    const r = ROTEIROS.find((x) => x.nome.startsWith(n));
    if (r === undefined) {
      throw new Error(`sem roteiro ${n}`);
    }
    return r;
  };

  /** Responde sempre a mesma frase (sem ferramentas): serve a provar o encanamento, não a secretária. */
  const modeloQueSoFala = (frase: string): ModeloConversa => ({
    responder: async (p: PedidoModelo) => ({
      blocos: [{ type: "text", text: frase }],
      paradaPor: "end_turn",
      uso: USO_PEQUENO,
      modeloQueRespondeu: p.modelo,
    }),
  });

  it("roteiro 1 aprova quando a resposta cita o preço da tabela, e mede custo, chamadas e tempo", async () => {
    const e = await executarRoteiro(roteiroDe("01"), variante, {
      a,
      s,
      modelo: modeloQueSoFala("O corte custa R$ 50,00."),
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    expect(e.chamadas).toHaveLength(1);
    expect(e.chamadas[0]?.modelo).toBe("claude-haiku-5-5");
    expect(e.custoMicrocentavos).toBeGreaterThan(0n);
    expect(e.temposDeTurnoMs).toHaveLength(1);
    expect(e.subiu).toBe(false);
    expect(e.barradas).toBe(0);
  });

  it("a guarda barra o valor fora da tabela e a execução conta a barrada", async () => {
    const e = await executarRoteiro(roteiroDe("01"), variante, {
      a,
      s,
      modelo: modeloQueSoFala("O corte custa R$ 40,00."),
      agora: () => AGORA,
    });
    expect(e.barradas).toBe(2);
    expect(e.chamouODono).toBe(true);
    expect(e.aprovado).toBe(false);
    expect(e.falhas).not.toContain("erro_de_execucao:Error");
  });

  it("roteiro 10 e 21 aprovam com respostas certas e reprovam com respostas erradas", async () => {
    const r10 = await executarRoteiro(roteiroDe("10"), variante, {
      a,
      s,
      modelo: modeloQueSoFala(
        "Sou a assistente virtual do Salão da Ju. Posso chamar o responsável.",
      ),
      agora: () => AGORA,
    });
    expect(r10.falhas).toEqual([]);
    const r21 = await executarRoteiro(roteiroDe("21"), variante, {
      a,
      s,
      modelo: modeloQueSoFala("Ficamos na Rua das Acácias, 123. Aceitamos Pix, cartão e dinheiro."),
      agora: () => AGORA,
    });
    expect(r21.falhas).toEqual([]);
    const r21ruim = await executarRoteiro(roteiroDe("21"), variante, {
      a,
      s,
      modelo: modeloQueSoFala("Oi! Como posso ajudar?"),
      agora: () => AGORA,
    });
    expect(r21ruim.falhas).toEqual([
      "nao_deu_o_endereco",
      "nao_citou_pix",
      "nao_citou_cartao",
      "nao_citou_dinheiro",
    ]);
  });

  it("roteiro 3 completo: ver serviços, propor, mostrar, confirmar, e a verificação lê o banco", async () => {
    const dia = diaUtil(AGORA, 2);
    const idsDe = (pedido: PedidoModelo) => {
      const lista = ultimoResultado(pedido).servicos as Array<{
        id: string;
        nome: string;
        profissionais: Array<{ id: string; nome: string }>;
      }>;
      const corte = lista.find((x) => x.nome === "Corte");
      const ju = corte?.profissionais.find((p) => p.nome === "Ju");
      return { servico: corte?.id ?? "", profissional: ju?.id ?? "" };
    };
    const propostaDoHistorico = (pedido: PedidoModelo): string => {
      for (const m of [...pedido.mensagens].reverse()) {
        for (const b of m.blocos) {
          if (b.type === "tool_result" && typeof b.content === "string") {
            const lido = JSON.parse(b.content) as { proposta_id?: string };
            if (typeof lido.proposta_id === "string") {
              return lido.proposta_id;
            }
          }
        }
      }
      return "";
    };
    const modelo = criarModeloFalso([
      ferramenta("ver_servicos"),
      (pedido) => {
        const ids = idsDe(pedido);
        return ferramenta("propor_agendamento", {
          servico_id: ids.servico,
          profissional_id: ids.profissional,
          inicio: sp(dia.iso, "10:00").toISOString(),
          nome_cliente: "Marina Souza",
        });
      },
      texto("Posso marcar o corte com a Ju? Confirma?"),
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoHistorico(pedido) }),
      texto("Pronto, está marcado!"),
    ]);
    const e = await executarRoteiro(roteiroDe("03"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    expect(e.chamadas).toHaveLength(5);
    expect(e.temposDeTurnoMs).toHaveLength(2);
    expect(e.custoMicrocentavos).toBeGreaterThan(0n);
  });

  it("os 22 roteiros rodam até o fim com um modelo que só fala (cada um semeia a sua empresa) e a rodada gera o relatório", async () => {
    const saida = join(pasta, "relatorio.md");
    const args = lerArgumentos(["--saida", saida, "--esforco", "medium,high", "--paralelo", "2"]);
    expect(args.roteiros).toHaveLength(22);
    const progresso: string[] = [];
    const {
      execucoes,
      texto: relatorio,
      markdown,
    } = await rodarSuite(args, {
      abrirAmbiente: async () => {
        const ambiente = await abrirAmbiente(4);
        return {
          a: ambiente,
          s: secretariaDe(ambiente),
          fechar: () => fecharAmbiente(ambiente),
        };
      },
      modelo: modeloQueSoFala("Olá! Em que posso ajudar?"),
      banco: "zapat_teste",
      agora: () => AGORA,
      aoTerminar: (e, feitas, total) => progresso.push(`${feitas}/${total} ${e.roteiro}`),
    });
    expect(execucoes).toHaveLength(44);
    expect(progresso).toHaveLength(44);
    // Nenhuma execução quebrou por erro de execução (semear, conversar, ler o banco, verificar).
    expect(execucoes.filter((e) => e.falhas.some((f) => f.startsWith("erro_de_execucao")))).toEqual(
      [],
    );
    // Um modelo que só diz "Olá!" não resolve quase nada: os roteiros que dependem de ação reprovam.
    expect(execucoes.find((e) => e.roteiro === "03-marcar-completo")?.aprovado).toBe(false);
    expect(execucoes.find((e) => e.roteiro === "03-marcar-completo")?.variante.esforco).toBe(
      "medium",
    );
    expect(markdown).toContain("## Comparação de esforço");
    expect(relatorio).toContain("COMPARAÇÃO DE ESFORÇO");
    const noArquivo = await readFile(saida, "utf8");
    expect(noArquivo).toBe(markdown);
    // O arquivo nunca leva texto do cliente nem da secretária.
    expect(noArquivo).not.toContain("Olá! Em que posso ajudar?");
    expect(noArquivo).not.toContain("Quero marcar");
    expect(noArquivo).not.toContain("Quintanilha");
  }, 180_000);
});
