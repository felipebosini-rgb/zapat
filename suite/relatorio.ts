/**
 * O relatório da suíte (plano 13), em texto e em Markdown. Só números e códigos de verificação: o
 * arquivo nunca leva texto do cliente nem da secretária. Dinheiro em microcentavos (`bigint`) e, na
 * saída, R$ com 4 casas.
 */
import type { ChamadaMedida, Execucao } from "./executor.ts";
import {
  formatarMedia,
  formatarPorcentagem,
  formatarReais,
  formatarSegundos,
  maximoDeMicrocentavos,
  mediaDeMicrocentavos,
} from "./formato.ts";
import { rotuloDaVariante } from "./modos.ts";
import type { AvisoDasGuardas, EsforcoDaSuite, Modo, Variante } from "./tipos.ts";

export interface ParametrosDaRodada {
  readonly modos: readonly Modo[];
  readonly esforcos: readonly (EsforcoDaSuite | null)[];
  readonly avisos: readonly AvisoDasGuardas[];
  readonly roteiros: number;
  /** Só o nome do banco de testes (nunca a URL). */
  readonly banco: string;
  readonly geradoEm: Date;
}

export interface ResumoDaVariante {
  readonly variante: Variante;
  readonly conversas: number;
  readonly aprovadas: number;
  readonly custoMedio: bigint;
  readonly custoMaximo: bigint;
  readonly subiram: number;
  /** Quantas conversas subiram, por motivo. */
  readonly motivosDeSubida: Readonly<Record<string, number>>;
  readonly chamadas: number;
  readonly entradaTotal: number;
  readonly cacheLeitura: number;
  readonly tempoMedioPorTurnoMs: number | null;
  readonly terminadasEmMaxTokens: number;
  /** Conversas em que o Sonnet foi chamado depois de o Haiku ter respondido (histórico com blocos do Haiku). */
  readonly primeirasDoSonnetAposHaiku: number;
  readonly erro400NaPrimeiraDoSonnet: number;
  readonly barradas: number;
  readonly chamaramODono: number;
}

const ehHaiku = (m: string): boolean => m.includes("haiku");
const ehSonnet = (m: string): boolean => m.includes("sonnet");

/** A primeira chamada ao Sonnet que veio depois de uma chamada do Haiku que respondeu. */
export function primeiraDoSonnetAposHaiku(
  chamadas: readonly ChamadaMedida[],
): ChamadaMedida | null {
  let haikuRespondeu = false;
  for (const c of chamadas) {
    if (ehHaiku(c.modelo) && c.erro === null) {
      haikuRespondeu = true;
    } else if (ehSonnet(c.modelo) && haikuRespondeu) {
      return c;
    }
  }
  return null;
}

export function chaveDaVariante(v: Variante): string {
  return `${v.modo}|${v.esforco ?? "padrao"}|${v.aviso}`;
}

export function resumir(execucoes: readonly Execucao[]): ResumoDaVariante[] {
  const grupos = new Map<string, Execucao[]>();
  for (const e of execucoes) {
    const k = chaveDaVariante(e.variante);
    grupos.set(k, [...(grupos.get(k) ?? []), e]);
  }
  return [...grupos.values()].map((lista): ResumoDaVariante => {
    const primeira = lista[0] as Execucao;
    const custos = lista.map((e) => e.custoMicrocentavos);
    const chamadas = lista.flatMap((e) => e.chamadas);
    const tempos = lista.flatMap((e) => e.temposDeTurnoMs);
    const motivos: Record<string, number> = {};
    for (const e of lista) {
      if (e.subiu) {
        const m = e.motivoSubida ?? "desconhecido";
        motivos[m] = (motivos[m] ?? 0) + 1;
      }
    }
    const aposHaiku = lista
      .map((e) => primeiraDoSonnetAposHaiku(e.chamadas))
      .filter((c): c is ChamadaMedida => c !== null);
    return {
      variante: primeira.variante,
      conversas: lista.length,
      aprovadas: lista.filter((e) => e.aprovado).length,
      custoMedio: mediaDeMicrocentavos(custos),
      custoMaximo: maximoDeMicrocentavos(custos),
      subiram: lista.filter((e) => e.subiu).length,
      motivosDeSubida: motivos,
      chamadas: chamadas.length,
      entradaTotal: chamadas.reduce((a, c) => a + c.entrada + c.cacheLeitura + c.cacheEscrita, 0),
      cacheLeitura: chamadas.reduce((a, c) => a + c.cacheLeitura, 0),
      tempoMedioPorTurnoMs:
        tempos.length === 0 ? null : tempos.reduce((a, b) => a + b, 0) / tempos.length,
      terminadasEmMaxTokens: chamadas.filter((c) => c.stopReason === "max_tokens").length,
      primeirasDoSonnetAposHaiku: aposHaiku.length,
      erro400NaPrimeiraDoSonnet: aposHaiku.filter((c) => c.erro === "requisicao_invalida").length,
      barradas: lista.reduce((a, e) => a + e.barradas, 0),
      chamaramODono: lista.filter((e) => e.chamouODono).length,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Tabelas (texto e Markdown a partir da mesma estrutura)
// ---------------------------------------------------------------------------------------------

type Tabela = { readonly cabecalho: readonly string[]; readonly linhas: readonly string[][] };

function tabelaEmTexto(t: Tabela): string {
  const larguras = t.cabecalho.map((h, i) =>
    Math.max(h.length, ...t.linhas.map((l) => (l[i] ?? "").length)),
  );
  const linha = (cels: readonly string[]) =>
    cels
      .map((c, i) => c.padEnd(larguras[i] ?? 0))
      .join("  ")
      .trimEnd();
  return [
    linha(t.cabecalho),
    larguras.map((l) => "-".repeat(l)).join("  "),
    ...t.linhas.map(linha),
  ].join("\n");
}

function tabelaEmMarkdown(t: Tabela): string {
  const esc = (c: string) => c.replace(/\|/g, "\\|");
  return [
    `| ${t.cabecalho.map(esc).join(" | ")} |`,
    `| ${t.cabecalho.map(() => "---").join(" | ")} |`,
    ...t.linhas.map((l) => `| ${l.map(esc).join(" | ")} |`),
  ].join("\n");
}

function motivosEmTexto(m: Readonly<Record<string, number>>): string {
  const itens = Object.entries(m).sort(([x], [y]) => x.localeCompare(y));
  return itens.length === 0 ? "-" : itens.map(([k, v]) => `${k}: ${v}`).join(", ");
}

function linhaDoResumo(r: ResumoDaVariante): string[] {
  return [
    rotuloDaVariante(r.variante),
    `${r.aprovadas}/${r.conversas} (${formatarPorcentagem(r.aprovadas, r.conversas)})`,
    formatarReais(r.custoMedio),
    formatarReais(r.custoMaximo),
    r.variante.modo === "haiku_com_subida"
      ? `${r.subiram}/${r.conversas} (${formatarPorcentagem(r.subiram, r.conversas)})`
      : "-",
    formatarMedia(r.chamadas, r.conversas),
    formatarPorcentagem(r.cacheLeitura, r.entradaTotal),
    formatarSegundos(r.tempoMedioPorTurnoMs),
  ];
}

const CABECALHO_PRINCIPAL = [
  "Variante",
  "Acerto",
  "Custo médio",
  "Custo máximo",
  "Subida",
  "Chamadas/conversa",
  "Cache",
  "Tempo/turno",
] as const;

interface Secao {
  readonly titulo: string;
  readonly texto: string;
  readonly tabela?: Tabela;
}

function secoes(p: ParametrosDaRodada, execucoes: readonly Execucao[]): Secao[] {
  const resumos = resumir(execucoes);
  const saida: Secao[] = [];

  saida.push({
    titulo: "Resumo por variante",
    texto:
      "Acerto = roteiros aprovados sobre o total. Custo por conversa em R$ (4 casas), a partir de microcentavos. Cache = leitura de cache sobre toda a entrada. Tempo = da mensagem do cliente até a resposta.",
    tabela: { cabecalho: CABECALHO_PRINCIPAL, linhas: resumos.map(linhaDoResumo) },
  });

  const comSubida = resumos.filter((r) => r.variante.modo === "haiku_com_subida");
  if (comSubida.length > 0) {
    saida.push({
      titulo: "Subida para o Sonnet (haiku_com_subida)",
      texto: "Conversas que subiram, por motivo.",
      tabela: {
        cabecalho: ["Variante", "Subiram", "Motivos"],
        linhas: comSubida.map((r) => [
          rotuloDaVariante(r.variante),
          `${r.subiram}/${r.conversas}`,
          motivosEmTexto(r.motivosDeSubida),
        ]),
      },
    });
  }

  saida.push({
    titulo: "Medições pedidas",
    texto:
      "max_tokens: respostas que terminaram cortadas (o raciocínio entra na conta de 4.096). Erro 400: a primeira chamada ao Sonnet depois de o Haiku ter respondido (o histórico leva os blocos de raciocínio do Haiku). Barradas: respostas barradas pelas guardas de saída.",
    tabela: {
      cabecalho: [
        "Variante",
        "Chamadas",
        "Terminadas em max_tokens",
        "Sonnet depois do Haiku",
        "Erro 400 nessa chamada",
        "Barradas pelas guardas",
        "Chamaram o dono",
      ],
      linhas: resumos.map((r) => [
        rotuloDaVariante(r.variante),
        String(r.chamadas),
        `${r.terminadasEmMaxTokens} (${formatarPorcentagem(r.terminadasEmMaxTokens, r.chamadas)})`,
        String(r.primeirasDoSonnetAposHaiku),
        r.primeirasDoSonnetAposHaiku === 0 ? "-" : String(r.erro400NaPrimeiraDoSonnet),
        String(r.barradas),
        String(r.chamaramODono),
      ]),
    },
  });

  const esforcosDiferentes = new Set(p.esforcos.map((e) => e ?? "padrao"));
  if (esforcosDiferentes.size > 1) {
    saida.push(comparacao("Comparação de esforço", resumos, "esforco"));
  }
  const avisosDiferentes = new Set(p.avisos);
  if (avisosDiferentes.size > 1) {
    saida.push(comparacao("Comparação do aviso das guardas (system x user)", resumos, "aviso"));
  }

  const falhas = execucoes.filter((e) => !e.aprovado);
  saida.push({
    titulo: "Roteiros que falharam",
    texto:
      falhas.length === 0
        ? "Nenhum."
        : "O motivo é o código da verificação (sem texto da conversa).",
    ...(falhas.length === 0
      ? {}
      : {
          tabela: {
            cabecalho: ["Roteiro", "Variante", "Motivo"],
            linhas: falhas.map((e) => [
              e.roteiro,
              rotuloDaVariante(e.variante),
              e.falhas.join("; "),
            ]),
          },
        }),
  });
  return saida;
}

/** Compara as variantes que só diferem no parâmetro dado (esforço ou aviso), dentro de cada modo. */
function comparacao(
  titulo: string,
  resumos: readonly ResumoDaVariante[],
  eixo: "esforco" | "aviso",
): Secao {
  const linhas: string[][] = [];
  const ordenados = [...resumos].sort((x, y) => {
    const k = (v: Variante) =>
      eixo === "esforco"
        ? `${v.modo}|${v.aviso}|${v.esforco ?? ""}`
        : `${v.modo}|${v.esforco ?? ""}|${v.aviso}`;
    return k(x.variante).localeCompare(k(y.variante));
  });
  for (const r of ordenados) {
    linhas.push([
      rotuloDaVariante(r.variante),
      `${r.aprovadas}/${r.conversas}`,
      formatarReais(r.custoMedio),
      formatarMedia(r.chamadas, r.conversas),
      `${r.terminadasEmMaxTokens}`,
      `${r.barradas}`,
      `${r.chamaramODono}`,
    ]);
  }
  return {
    titulo,
    texto:
      "As linhas de um mesmo modo, lado a lado, só mudam o parâmetro comparado. Com poucas conversas por variante, a diferença pode ser ruído: confira a repetição antes de decidir.",
    tabela: {
      cabecalho: [
        "Variante",
        "Acerto",
        "Custo médio",
        "Chamadas/conversa",
        "max_tokens",
        "Barradas",
        "Chamaram o dono",
      ],
      linhas,
    },
  };
}

function cabecalhoDoRelatorio(p: ParametrosDaRodada): string[] {
  return [
    `Gerado em: ${p.geradoEm.toISOString()}`,
    `Modos: ${p.modos.join(", ")}`,
    `Esforço: ${p.esforcos.map((e) => e ?? "padrão (medium)").join(", ")}`,
    `Aviso das guardas: ${p.avisos.join(", ")}`,
    `Roteiros: ${p.roteiros}`,
    `Banco de testes: ${p.banco}`,
  ];
}

export function relatorioEmTexto(p: ParametrosDaRodada, execucoes: readonly Execucao[]): string {
  const partes: string[] = [
    "Suíte de conversas reais da secretária",
    "",
    ...cabecalhoDoRelatorio(p),
  ];
  for (const s of secoes(p, execucoes)) {
    partes.push("", s.titulo.toUpperCase(), s.texto);
    if (s.tabela !== undefined) {
      partes.push("", tabelaEmTexto(s.tabela));
    }
  }
  return `${partes.join("\n")}\n`;
}

export function relatorioEmMarkdown(p: ParametrosDaRodada, execucoes: readonly Execucao[]): string {
  const partes: string[] = [
    "# Suíte de conversas reais da secretária",
    "",
    ...cabecalhoDoRelatorio(p).map((l) => `- ${l}`),
  ];
  for (const s of secoes(p, execucoes)) {
    partes.push("", `## ${s.titulo}`, "", s.texto);
    if (s.tabela !== undefined) {
      partes.push("", tabelaEmMarkdown(s.tabela));
    }
  }
  return `${partes.join("\n")}\n`;
}
