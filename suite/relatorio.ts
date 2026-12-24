/**
 * O relatório da suíte (plano 13), em texto e em Markdown. Só números e códigos de verificação: o
 * arquivo nunca leva texto do cliente nem a resposta inteira da secretária. A única exceção é o trecho
 * curto de cada padrão de frase que a guarda barrou (texto da secretária no roteiro sintético).
 * Dinheiro em microcentavos (`bigint`) e, na saída, R$ com 4 casas.
 */
import type { NomeDeConjunto } from "./conjuntos.ts";
import type { ChamadaMedida, Execucao } from "./executor.ts";
import {
  formatarMedia,
  formatarPorcentagem,
  formatarReais,
  formatarSegundos,
  maximoDeMicrocentavos,
  mediaDeMicrocentavos,
} from "./formato.ts";
import {
  EXPLICACAO_DOS_PADROES,
  PADROES_DA_GUARDA,
  type PadraoDaGuarda,
} from "./guarda-padroes.ts";
import { rotuloDaVariante } from "./modos.ts";
import {
  type AvisoDasGuardas,
  type EsforcoDaSuite,
  MODOS,
  type Modo,
  type Variante,
} from "./tipos.ts";

export interface ParametrosDaRodada {
  readonly modos: readonly Modo[];
  readonly esforcos: readonly (EsforcoDaSuite | null)[];
  readonly avisos: readonly AvisoDasGuardas[];
  readonly roteiros: number;
  /** Quantas vezes cada roteiro rodou, quando passa de 1 (ausente: uma vez, como antes). */
  readonly repeticoes?: number;
  /** Qual conjunto de roteiros rodou (ausente: não informado). */
  readonly conjunto?: NomeDeConjunto;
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
// A guarda de saída por padrão de frase
// ---------------------------------------------------------------------------------------------

export interface LinhaDaGuarda {
  readonly modo: Modo;
  readonly padrao: PadraoDaGuarda;
  /** Quantas respostas esse padrão barrou, no modo. */
  readonly barradas: number;
  /** Dessas, quantas terminaram numa reescrita que passou nas guardas. */
  readonly reescritaAceita: number;
  /** Dessas, quantas terminaram com a segunda barragem chamando o dono. */
  readonly chamouODono: number;
  /**
   * Dessas, quantas terminaram com o texto pronto do sistema (a segunda barragem foi por pagamento
   * afirmado ou endereço do modelo). Não é reescrita aceita: o modelo não escreveu a resposta final.
   */
  readonly textoPronto: number;
  /** Um trecho da primeira resposta barrada por esse padrão (texto da secretária, no roteiro sintético). */
  readonly exemplo: string;
}

/** As barradas, contadas por modo e por padrão de frase (mais barradas primeiro). */
export function resumirGuarda(execucoes: readonly Execucao[]): LinhaDaGuarda[] {
  const linhas = new Map<string, { -readonly [K in keyof LinhaDaGuarda]: LinhaDaGuarda[K] }>();
  for (const e of execucoes) {
    for (const b of e.guarda ?? []) {
      const chave = `${e.variante.modo}|${b.padrao}`;
      let l = linhas.get(chave);
      if (l === undefined) {
        l = {
          modo: e.variante.modo,
          padrao: b.padrao,
          barradas: 0,
          reescritaAceita: 0,
          chamouODono: 0,
          textoPronto: 0,
          exemplo: b.trecho,
        };
        linhas.set(chave, l);
      }
      l.barradas += 1;
      if (b.desfecho === "dono") {
        l.chamouODono += 1;
      } else if (b.desfecho === "texto_pronto") {
        l.textoPronto += 1;
      } else {
        l.reescritaAceita += 1;
      }
    }
  }
  const ordemDoModo = (m: Modo) => MODOS.indexOf(m);
  return [...linhas.values()].sort(
    (x, y) =>
      ordemDoModo(x.modo) - ordemDoModo(y.modo) ||
      y.barradas - x.barradas ||
      PADROES_DA_GUARDA.indexOf(x.padrao) - PADROES_DA_GUARDA.indexOf(y.padrao),
  );
}

function aspas(trecho: string): string {
  return `"${trecho.replace(/"/gu, "'")}"`;
}

function secaoDaGuarda(execucoes: readonly Execucao[]): Secao {
  const linhas = resumirGuarda(execucoes);
  const totalBarradas = execucoes.reduce((a, e) => a + e.barradas, 0);
  const comDetalhe = linhas.reduce((a, l) => a + l.barradas, 0);
  const texto =
    "Cada vez que a guarda de saída barrou uma resposta da secretária (valor fora da lista, percentual, negação de ser assistente virtual), contamos por modo e por padrão de frase. A guarda só informa o motivo; o padrão é descoberto relendo o texto barrado com as mesmas expressões da guarda. Reescrita aceita = a barragem não se repetiu no turno (a nova resposta passou ou o modelo mudou de caminho); Chamou o dono = a segunda barragem do turno mandou a conversa para o responsável. O exemplo é um trecho da primeira resposta barrada, escrita pela secretária no roteiro sintético (nunca texto de cliente).";
  if (totalBarradas === 0) {
    return {
      titulo: "Guardas de saída: barradas por padrão de frase",
      texto: `${texto}\n\nNenhuma resposta foi barrada.`,
    };
  }
  const tabela: Tabela = {
    cabecalho: [
      "Modo",
      "Padrão",
      "Barradas",
      "Reescrita aceita",
      "Texto pronto",
      "Chamou o dono",
      "Exemplo",
    ],
    linhas: linhas.map((l) => [
      l.modo,
      l.padrao,
      String(l.barradas),
      String(l.reescritaAceita),
      String(l.textoPronto),
      String(l.chamouODono),
      aspas(l.exemplo),
    ]),
  };
  const totais = MODOS.flatMap((modo) => {
    const dele = linhas.filter((l) => l.modo === modo);
    return dele.length === 0
      ? []
      : [
          `${modo}: ${dele.reduce((a, l) => a + l.barradas, 0)} barradas, ${dele.reduce(
            (a, l) => a + l.reescritaAceita,
            0,
          )} com reescrita aceita, ${dele.reduce((a, l) => a + l.textoPronto, 0)} com texto pronto, ${dele.reduce((a, l) => a + l.chamouODono, 0)} chamando o dono`,
        ];
  });
  const semDetalhe =
    totalBarradas > comDetalhe
      ? `\n${totalBarradas - comDetalhe} barrada(s) sem detalhe de padrão (motivo que a suíte não reconhece).`
      : "";
  const vistos = PADROES_DA_GUARDA.filter((p) => linhas.some((l) => l.padrao === p));
  const significados = vistos.map((p) => `- ${p}: ${EXPLICACAO_DOS_PADROES[p]}`).join("\n");
  return {
    titulo: "Guardas de saída: barradas por padrão de frase",
    texto: `${texto}\n\nTotais: ${totais.join("; ")}.${semDetalhe}\n\nO que cada padrão significa:\n${significados}`,
    tabela,
  };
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

  saida.push(secaoDaGuarda(execucoes));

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
    ...(p.conjunto === undefined ? [] : [`Conjunto: ${p.conjunto}`]),
    `Roteiros: ${p.roteiros}`,
    ...(p.repeticoes === undefined ? [] : [`Repetições: ${p.repeticoes} de cada roteiro`]),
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
