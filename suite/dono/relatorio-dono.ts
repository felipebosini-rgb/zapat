/**
 * O relatório da suíte de dono: por variante (modo e esforço), acerto, custo, subida, barradas da
 * guarda e ações; depois, uma linha por execução reprovada com os códigos de falha. Nunca leva texto
 * de conversa, nem a chave, nem a URL do banco (só o nome).
 */
import {
  formatarPorcentagem,
  formatarReais,
  maximoDeMicrocentavos,
  mediaDeMicrocentavos,
} from "../formato.ts";
import type { ExecucaoDono } from "./tipos-dono.ts";

export interface ParametrosDoRelatorioDono {
  readonly modos: readonly string[];
  readonly esforcos: readonly (string | null)[];
  readonly repeticoes: number;
  readonly roteiros: number;
  /** Nome do banco (nunca a URL). */
  readonly banco: string;
  readonly geradoEm: Date;
}

interface Resumo {
  readonly rotulo: string;
  readonly execucoes: readonly ExecucaoDono[];
}

function rotuloDaVariante(e: ExecucaoDono): string {
  return `${e.variante.modo} / esforço ${e.variante.esforco ?? "padrão"}`;
}

function agrupar(execucoes: readonly ExecucaoDono[]): Resumo[] {
  const mapa = new Map<string, ExecucaoDono[]>();
  for (const e of execucoes) {
    const chave = rotuloDaVariante(e);
    mapa.set(chave, [...(mapa.get(chave) ?? []), e]);
  }
  return [...mapa].map(([rotulo, lista]) => ({ rotulo, execucoes: lista }));
}

function somaBarradas(execucoes: readonly ExecucaoDono[]): Record<string, number> {
  const total: Record<string, number> = {};
  for (const e of execucoes) {
    for (const [termo, n] of Object.entries(e.barradasPorTermo)) {
      total[termo] = (total[termo] ?? 0) + n;
    }
  }
  return total;
}

/** As linhas de um resumo de variante (sem formatação de Markdown ou de tela). */
function linhasDoResumo(r: Resumo): string[] {
  const custos = r.execucoes.map((e) => e.custoMicrocentavos);
  const mensagens = r.execucoes.map((e) => e.mensagensDoDono);
  const mediaMensagens = mensagens.reduce((x, y) => x + y, 0) / Math.max(mensagens.length, 1);
  const total = custos.reduce((x, y) => x + y, 0n);
  const aprovadas = r.execucoes.filter((e) => e.aprovado).length;
  const subidas = r.execucoes.filter((e) => e.subiu).length;
  const barradas = somaBarradas(r.execucoes);
  const termos = Object.entries(barradas)
    .map(([t, n]) => `${t} ${n}x`)
    .join(", ");
  const soma = (f: (a: ExecucaoDono["acoes"]) => number): number =>
    r.execucoes.reduce((x, e) => x + f(e.acoes), 0);
  return [
    `${r.rotulo}`,
    `  conversas: ${r.execucoes.length}; acerto: ${formatarPorcentagem(aprovadas, r.execucoes.length)}`,
    `  custo total: ${formatarReais(total)}; médio por conversa: ${formatarReais(mediaDeMicrocentavos(custos))}; máximo: ${formatarReais(maximoDeMicrocentavos(custos))}`,
    `  mensagens do dono: média ${mediaMensagens.toFixed(1).replace(".", ",")}, máximo ${Math.max(0, ...mensagens)}`,
    `  subida de modelo: ${formatarPorcentagem(subidas, r.execucoes.length)}`,
    `  guarda "afirma que gravou" barrou: ${Object.values(barradas).reduce((x, y) => x + y, 0)}${termos === "" ? "" : ` (${termos})`}`,
    `  ações: preparadas ${soma((a) => a.preparadas)}, confirmadas ${soma((a) => a.confirmadas)}, descartadas ${soma((a) => a.descartadas)}, vencidas ${soma((a) => a.vencidas)}`,
  ];
}

function linhasDaReprovacao(e: ExecucaoDono): string {
  return `${e.roteiro} (repetição ${e.repeticao}, ${rotuloDaVariante(e)}): ${e.falhas.join(", ")}`;
}

export function relatorioDonoEmTexto(
  p: ParametrosDoRelatorioDono,
  execucoes: readonly ExecucaoDono[],
): string {
  const linhas: string[] = [
    `Suíte do Modo Dono (${p.geradoEm.toISOString().slice(0, 10)}), banco ${p.banco}`,
    `modos: ${p.modos.join(", ")}; esforços: ${p.esforcos.map((e) => e ?? "padrão").join(", ")}; repetições: ${p.repeticoes}; roteiros: ${p.roteiros}`,
    "",
  ];
  for (const r of agrupar(execucoes)) {
    linhas.push(...linhasDoResumo(r), "");
  }
  const reprovadas = execucoes.filter((e) => !e.aprovado);
  linhas.push(
    reprovadas.length === 0
      ? "Reprovadas: nenhuma."
      : ["Reprovadas:", ...reprovadas.map((e) => `  ${linhasDaReprovacao(e)}`)].join("\n"),
  );
  return `${linhas.join("\n")}\n`;
}

export function relatorioDonoEmMarkdown(
  p: ParametrosDoRelatorioDono,
  execucoes: readonly ExecucaoDono[],
): string {
  const linhas: string[] = [
    `# Suíte do Modo Dono (${p.geradoEm.toISOString().slice(0, 10)})`,
    "",
    `Banco: \`${p.banco}\`. Modos: ${p.modos.join(", ")}. Esforços: ${p.esforcos.map((e) => e ?? "padrão").join(", ")}. Repetições: ${p.repeticoes}. Roteiros: ${p.roteiros}.`,
    "",
  ];
  for (const r of agrupar(execucoes)) {
    const [titulo, ...resto] = linhasDoResumo(r);
    linhas.push(`## ${titulo}`, "", ...resto.map((x) => `- ${x.trim()}`), "");
  }
  const reprovadas = execucoes.filter((e) => !e.aprovado);
  linhas.push("## Reprovadas", "");
  linhas.push(
    ...(reprovadas.length === 0
      ? ["Nenhuma."]
      : reprovadas.map((e) => `- ${linhasDaReprovacao(e)}`)),
  );
  linhas.push("");
  return linhas.join("\n");
}
