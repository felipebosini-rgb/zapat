import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AGENDAMENTO_MAX_MINUTOS,
  AGENDAMENTO_MIN_MINUTOS,
  lerTextoObrigatorio,
} from "../src/dominio/agenda.ts";
import { lerPerguntas } from "../src/dominio/orcamentos.ts";
import { MODELOS_DE_RAMO, RAMOS, type Ramo, ROTULO_DO_RAMO } from "../src/dominio/ramos.ts";
import { INFORMACOES_NEGOCIO_MAX } from "../src/dominio/secretaria.ts";

/**
 * Entrevista guiada, fronteiras (fatia 2.1c-2 PR B, etapa 1, EN-F). A secretária de clientes
 * (`src/secretaria/**`) não enxerga o ramo nem a entrevista, nem por import direto nem pelo grafo;
 * os textos dos modelos não falam de preço; os dados cabem nos limites do banco. Estático, pelo
 * código-fonte e pelos módulos.
 */

const RAIZ = fileURLToPath(new URL("../", import.meta.url));
const CAMINHO_DOS_PROIBIDOS = [
  resolve(RAIZ, "src/dominio/ramos.ts"),
  resolve(RAIZ, "src/dominio/entrevista.ts"),
];

function arquivosTs(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) {
      return arquivosTs(caminho);
    }
    return nome.endsWith(".ts") ? [caminho] : [];
  });
}

/** Especificadores de import estáticos de um arquivo (`import ... from`, `export ... from`, `import "..."`). */
function especificadores(fonte: string): string[] {
  const achados = [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ];
  return achados.map((m) => m[1] ?? "");
}

/** Todo arquivo alcançável por imports relativos a partir de `inicio` (caminhos absolutos). */
function alcancaveisDe(inicio: string): Set<string> {
  const visitados = new Set<string>();
  const fila = [inicio];
  while (fila.length > 0) {
    const atual = fila.pop() as string;
    if (visitados.has(atual)) {
      continue;
    }
    visitados.add(atual);
    const fonte = readFileSync(atual, "utf8");
    for (const alvo of especificadores(fonte)) {
      if (!alvo.startsWith(".")) {
        continue;
      }
      const caminho = resolve(dirname(atual), alvo);
      expect(existsSync(caminho), `${atual} importa ${alvo}: não existe`).toBe(true);
      fila.push(caminho);
    }
  }
  return visitados;
}

describe("EN-F1 a secretária de clientes não alcança o ramo nem a entrevista", () => {
  it("nenhum arquivo de src/secretaria importa ramos.ts nem entrevista.ts, direta ou pelo grafo", () => {
    const arquivos = arquivosTs(join(RAIZ, "src/secretaria"));
    expect(arquivos.length).toBeGreaterThan(0);
    for (const arquivo of arquivos) {
      const alcancaveis = alcancaveisDe(arquivo);
      for (const proibido of CAMINHO_DOS_PROIBIDOS) {
        expect(alcancaveis.has(proibido), `${arquivo} alcança ${proibido}`).toBe(false);
      }
    }
  });

  it("o grafo do que a secretária usa de verdade (secretaria/texto.ts) também não alcança os proibidos", () => {
    const alcancaveis = alcancaveisDe(join(RAIZ, "src/secretaria/texto.ts"));
    expect(alcancaveis.size).toBeGreaterThan(0);
    for (const proibido of CAMINHO_DOS_PROIBIDOS) {
      expect(alcancaveis.has(proibido)).toBe(false);
    }
  });
});

describe("EN-F2 os modelos não falam de preço", () => {
  it("nenhum texto dos modelos tem 'R$', 'reais' ou '%'", () => {
    const textos: string[] = [];
    for (const r of RAMOS) {
      const m = MODELOS_DE_RAMO[r];
      textos.push(...m.servicos.map((s) => s.nome));
      if (m.perguntasDoOrcamento !== null) {
        textos.push(...m.perguntasDoOrcamento.servicos, ...m.perguntasDoOrcamento.perguntas);
      }
      if (m.politica !== null) {
        textos.push(m.politica);
      }
      textos.push(...m.perguntasFrequentes);
    }
    expect(textos.length).toBeGreaterThan(0);
    for (const t of textos) {
      expect(t, t).not.toMatch(/R\$|reais|%/i);
    }
  });

  it("nenhuma chave de ServicoDoRamo lembra preço em valor (tipoPreco é a forma, não o valor)", () => {
    for (const r of RAMOS) {
      for (const servico of MODELOS_DE_RAMO[r].servicos) {
        const chaves = Object.keys(servico).filter((k) => k !== "tipoPreco");
        expect(chaves).toEqual(["nome", "duracaoMin"]);
        for (const chave of chaves) {
          expect(chave, chave).not.toMatch(/preco|valor|centavos|reais|r\$/i);
        }
      }
    }
  });
});

describe("EN-F3 os módulos só importam dominio/*", () => {
  it("entrevista.ts e ramos.ts importam só arquivos do próprio diretório (./)", () => {
    for (const arquivo of ["src/dominio/entrevista.ts", "src/dominio/ramos.ts"]) {
      const especs = especificadores(readFileSync(join(RAIZ, arquivo), "utf8"));
      expect(especs.length, arquivo).toBeGreaterThan(0);
      for (const e of especs) {
        expect(e.startsWith("./"), `${arquivo} importa ${e}`).toBe(true);
      }
    }
  });
});

describe("EN-F5 os dados são os do plano (seção 3), campo a campo", () => {
  it("serviços, duração e forma de cobrança de cada ramo", () => {
    const lista = (r: Ramo) =>
      MODELOS_DE_RAMO[r].servicos.map((s) => `${s.nome}|${s.duracaoMin}|${s.tipoPreco}`);
    expect(lista("barbearia")).toEqual([
      "Corte|30|fixo",
      "Barba|30|fixo",
      "Corte com barba|60|fixo",
    ]);
    expect(lista("salao")).toEqual([
      "Corte feminino|60|fixo",
      "Escova|45|fixo",
      "Manicure|45|fixo",
      "Pedicure|45|fixo",
      "Coloração|120|a_partir_de",
    ]);
    expect(lista("oficina")).toEqual([
      "Troca de óleo|45|fixo",
      "Alinhamento e balanceamento|60|fixo",
      "Revisão|120|a_partir_de",
      "Diagnóstico|60|sob_orcamento",
    ]);
    expect(lista("outro")).toEqual([]);
  });

  it("tom, políticas e perguntas do orçamento de cada ramo", () => {
    expect(MODELOS_DE_RAMO.barbearia.tom).toBe("informal");
    expect(MODELOS_DE_RAMO.salao.tom).toBe("informal");
    expect(MODELOS_DE_RAMO.oficina.tom).toBe("formal");
    expect(MODELOS_DE_RAMO.outro).toEqual({
      tom: "informal",
      servicos: [],
      perguntasDoOrcamento: null,
      politica: null,
      perguntasFrequentes: [],
    });
    expect(MODELOS_DE_RAMO.barbearia.perguntasDoOrcamento).toBeNull();
    expect(MODELOS_DE_RAMO.salao.perguntasDoOrcamento).toEqual({
      servicos: ["Coloração"],
      perguntas: [
        "Qual é o comprimento do cabelo?",
        "Já tem tinta ou química?",
        "Que cor você quer?",
      ],
    });
    expect(MODELOS_DE_RAMO.oficina.perguntasDoOrcamento?.servicos).toEqual([
      "Revisão",
      "Diagnóstico",
    ]);
    expect(MODELOS_DE_RAMO.barbearia.politica).toBe(
      "Tolerância de 10 minutos de atraso. Para cancelar, avise com 2 horas de antecedência.",
    );
    expect(ROTULO_DO_RAMO).toEqual({
      barbearia: "Barbearia",
      salao: "Salão",
      oficina: "Oficina",
      outro: "Outro",
    });
  });
});

describe("EN-F4 limites do que os modelos gravam", () => {
  it("duração de cada serviço entre o mínimo e o máximo do agendamento", () => {
    for (const r of RAMOS) {
      for (const s of MODELOS_DE_RAMO[r].servicos) {
        expect(s.duracaoMin, s.nome).toBeGreaterThanOrEqual(AGENDAMENTO_MIN_MINUTOS);
        expect(s.duracaoMin, s.nome).toBeLessThanOrEqual(AGENDAMENTO_MAX_MINUTOS);
      }
    }
  });

  it("nome de serviço cabe em 120 letras; perguntas passam em lerPerguntas (até 5, até 200 letras); política cabe no texto do negócio", () => {
    for (const r of RAMOS) {
      const m = MODELOS_DE_RAMO[r];
      for (const s of m.servicos) {
        expect(lerTextoObrigatorio(s.nome, 120), s.nome).toBe(s.nome);
      }
      if (m.perguntasDoOrcamento !== null) {
        for (const nome of m.perguntasDoOrcamento.servicos) {
          expect(
            m.servicos.map((s) => s.nome),
            `${r}: ${nome} existe`,
          ).toContain(nome);
        }
        expect(lerPerguntas(m.perguntasDoOrcamento.perguntas)).toEqual(
          m.perguntasDoOrcamento.perguntas,
        );
      }
      expect(lerPerguntas(m.perguntasFrequentes)).toEqual(m.perguntasFrequentes);
      if (m.politica !== null) {
        expect(lerTextoObrigatorio(m.politica, INFORMACOES_NEGOCIO_MAX, true), r).toBe(m.politica);
      }
    }
  });
});
