import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Fronteiras das respostas guardadas e da entrega ao cliente (PR A, etapa 2), lidas no código-fonte:
 *  - a lista fechada de imports de `respostas.ts` e de `entrega-cliente.ts`, e nenhum dos dois
 *    alcança o outro lado (quem importa `respostas.ts` não está entre os que ele importa);
 *  - a única trava consultiva do módulo é a 7307, a do limite por telefone;
 *  - nada de `.message`, `SELECT *`, `console`, log ou variável de ambiente.
 */

const raiz = new URL("../", import.meta.url);
const raizFs = fileURLToPath(raiz);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");

const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function importsDe(fonte: string): string[] {
  return [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
}

/** Tudo o que se alcança seguindo os imports relativos a partir de `inicio` (incluindo ele). */
function alcancaveisDe(inicio: string): Set<string> {
  const visitados = new Set<string>();
  const fila = [inicio];
  while (fila.length > 0) {
    const atual = fila.pop() as string;
    if (visitados.has(atual)) {
      continue;
    }
    visitados.add(atual);
    for (const rel of importsDe(ler(atual)).filter((c) => c.startsWith("."))) {
      const alvo = new URL(rel, new URL(atual, raiz));
      expect(existsSync(alvo), `${atual} importa ${rel}: não existe`).toBe(true);
      fila.push(fileURLToPath(alvo).slice(raizFs.length));
    }
  }
  return visitados;
}

const RESPOSTAS = "src/db/respostas.ts";
const ENTREGA = "src/db/entrega-cliente.ts";

const PERMITIDOS_RESPOSTAS = [
  "node:crypto",
  "../dominio/atores.ts",
  "../dominio/conta-id.ts",
  "../dominio/empresa-id.ts",
  "../dominio/mudancas.ts",
  "../dominio/respostas.ts",
  "../dominio/secretaria.ts",
  "../dominio/uuid.ts",
  "./chaves.ts",
  "./com-empresa.ts",
  "./entrega-cliente.ts",
  "./erros-plataforma.ts",
  "./ligacao-comum.ts",
  "./mudancas-config.ts",
  "./secretaria-conversas.ts",
];

const PERMITIDOS_ENTREGA = [
  "../dominio/empresa-id.ts",
  "../dominio/secretaria.ts",
  "./chaves.ts",
  "./com-empresa.ts",
  "./secretaria-conversas.ts",
];

describe("RF-1. imports dos dois módulos", () => {
  it("respostas.ts só importa a lista fechada (e dominio/*)", () => {
    const imports = importsDe(ler(RESPOSTAS));
    expect(imports.length).toBeGreaterThan(8);
    for (const caminho of imports) {
      expect(
        PERMITIDOS_RESPOSTAS.includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("entrega-cliente.ts só importa a lista fechada (e dominio/*)", () => {
    for (const caminho of importsDe(ler(ENTREGA))) {
      expect(
        PERMITIDOS_ENTREGA.includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("nenhum dos dois importa SDK, pacote de fora, pg, cifra por conta própria ou a web", () => {
    for (const arquivo of [RESPOSTAS, ENTREGA]) {
      const fonte = semComentarios(ler(arquivo));
      for (const caminho of importsDe(fonte)) {
        expect(caminho, `${arquivo}: ${caminho}`).not.toMatch(
          /anthropic|\/secretaria\/|\bpg\b|seguranca|web/,
        );
        if (!caminho.startsWith(".")) {
          expect(caminho, `${arquivo}: pacote ${caminho}`).toMatch(/^node:/);
        }
      }
      expect(fonte, arquivo).not.toMatch(/createCipheriv|createDecipheriv/);
    }
  });
});

describe("RF-2. ninguém do grafo importa respostas.ts (sem ciclo)", () => {
  it("quem importa respostas.ts não está entre os que ele importa", () => {
    const alcancados = [...alcancaveisDe(RESPOSTAS)];
    for (const arquivo of alcancados) {
      for (const rel of importsDe(ler(arquivo)).filter((c) => c.startsWith("."))) {
        const alvo = fileURLToPath(new URL(rel, new URL(arquivo, raiz))).slice(raizFs.length);
        expect(alvo, `${arquivo} importa ${RESPOSTAS}`).not.toBe(RESPOSTAS);
      }
    }
  });

  it("a entrega não alcança a agenda interna, a configuração, o índice, o link nem a web", () => {
    const alcancados = [...alcancaveisDe(ENTREGA)];
    for (const proibido of [
      "src/db/agenda.ts",
      "src/db/configuracao.ts",
      "src/db/index.ts",
      "src/db/link-marcacao.ts",
      "src/db/secretaria-agenda.ts",
      "src/db/orcamentos-painel.ts",
      RESPOSTAS,
    ]) {
      expect(alcancados, `entrega-cliente alcança ${proibido}`).not.toContain(proibido);
    }
    expect(alcancados.filter((c) => c.startsWith("src/web/"))).toEqual([]);
  });
});

describe("RF-3. travas consultivas", () => {
  it("respostas.ts tem uma só trava própria, a 7307, e ela é a do limite por telefone", () => {
    const fonte = semComentarios(ler(RESPOSTAS));
    expect(fonte.match(/pg_advisory/g)?.length).toBe(1);
    expect(fonte).toMatch(/CLASSE_TRAVA_PERGUNTAS = 7307/);
    expect(fonte).toMatch(/pg_advisory_xact_lock\(\$1::int, hashtext\(\$2::text\)\)/);
    expect(fonte).toMatch(/`perguntas:\$\{empresaId\}:\$\{telefone\.toString\("hex"\)\}`/);
  });

  it("entrega-cliente.ts não tem trava própria: o seq vem de proximoSeqNaTransacao (7302)", () => {
    const fonte = semComentarios(ler(ENTREGA));
    expect(fonte).not.toMatch(/pg_advisory/);
    expect(fonte).toMatch(/proximoSeqNaTransacao\(/);
  });

  it("a 7306 só entra pelo utilitário compartilhado (não por SQL próprio)", () => {
    const fonte = semComentarios(ler(RESPOSTAS));
    expect(fonte).toMatch(/travarMudancasDaEmpresa\(/);
    expect(fonte).not.toMatch(/\b7306\b/);
  });
});

describe("RF-4. erros, logs e ambiente", () => {
  it("nenhum dos dois lê .message, usa SELECT *, escreve em console, loga ou lê o ambiente", () => {
    for (const arquivo of [RESPOSTAS, ENTREGA]) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, `${arquivo}: .message`).not.toMatch(/\.message\b/);
      expect(fonte, `${arquivo}: SELECT *`).not.toMatch(/SELECT\s+\*/i);
      expect(fonte, `${arquivo}: RETURNING *`).not.toMatch(/RETURNING\s+\*/i);
      expect(fonte, `${arquivo}: console`).not.toMatch(/\bconsole\./);
      expect(fonte, `${arquivo}: log`).not.toMatch(/\b(log|logger|pino)\b/i);
      expect(fonte, `${arquivo}: ambiente`).not.toMatch(/process\.env/);
    }
  });

  it("o erro do módulo tem código fixo e a mensagem é o próprio código", () => {
    const fonte = semComentarios(ler(RESPOSTAS));
    expect(fonte).toMatch(/super\(codigo, opcoes\)/);
    expect(fonte).toMatch(
      /export type CodigoErroRespostas = "erro_interno" \| "vez_perdida" \| "ator_invalido"/,
    );
  });
});
