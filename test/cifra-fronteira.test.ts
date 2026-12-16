import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * K19. Fronteiras da criptografia por campo, lidas no código-fonte (teste estático):
 *  - o link público (R12) não alcança cifra, chave mestra, cofre nem clientes;
 *  - só `cifra.ts` e `chave-mestra.ts` usam `createCipheriv`/`createDecipheriv`.
 */

const raiz = new URL("../", import.meta.url);
const raizFs = fileURLToPath(raiz);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");

const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Imports estáticos de um arquivo, só os relativos. */
function importsRelativos(fonte: string): string[] {
  const achados = [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
  return achados.filter((c) => c.startsWith("."));
}

/** Todo arquivo alcançável por imports estáticos a partir de `inicio` (caminhos da raiz do projeto). */
function alcancaveisDe(inicio: string): Set<string> {
  const visitados = new Set<string>();
  const fila = [inicio];
  while (fila.length > 0) {
    const atual = fila.pop() as string;
    if (visitados.has(atual)) {
      continue;
    }
    visitados.add(atual);
    for (const rel of importsRelativos(ler(atual))) {
      const alvo = new URL(rel, new URL(atual, raiz));
      expect(existsSync(alvo), `${atual} importa ${rel}: não existe`).toBe(true);
      fila.push(fileURLToPath(alvo).slice(raizFs.length));
    }
  }
  return visitados;
}

/** Todos os .ts de uma pasta, recursivamente (caminhos da raiz do projeto). */
function arquivosTs(pasta: string): string[] {
  const saida: string[] = [];
  for (const e of readdirSync(new URL(`${pasta}/`, raiz), { withFileTypes: true })) {
    const caminho = `${pasta}/${e.name}`;
    if (e.isDirectory()) {
      saida.push(...arquivosTs(caminho));
    } else if (e.name.endsWith(".ts")) {
      saida.push(caminho);
    }
  }
  return saida;
}

const PROIBIDOS_NO_LINK = [
  "src/seguranca/cifra.ts",
  "src/seguranca/chave-mestra.ts",
  "src/db/chaves.ts",
  "src/db/clientes.ts",
  // O índice reexporta o cofre e os clientes: importar `db/index.ts` traria os dois.
  "src/db/index.ts",
];

describe("K19. o link público não alcança a criptografia por campo (R12)", () => {
  const PONTOS_DE_ENTRADA = [
    "src/web/rotas/link-publico.ts",
    "src/db/link-publico.ts",
    "src/db/disponibilidade.ts",
    "src/web/limite-ip.ts",
  ];

  for (const entrada of PONTOS_DE_ENTRADA) {
    it(`${entrada}: nenhum caminho de imports estáticos chega a cifra, chave mestra, cofre ou clientes`, () => {
      const grafo = alcancaveisDe(entrada);
      expect(grafo.size).toBeGreaterThan(1);
      for (const proibido of PROIBIDOS_NO_LINK) {
        expect(grafo.has(proibido), `${entrada} não pode alcançar ${proibido}`).toBe(false);
      }
      // Sem import dinâmico nem require que escapem da conferência acima.
      for (const arquivo of grafo) {
        const fonte = semComentarios(ler(arquivo));
        expect(fonte, `${arquivo} usa import() dinâmico`).not.toMatch(/\bimport\s*\(/);
        expect(fonte, `${arquivo} usa require()`).not.toMatch(/\brequire\s*\(/);
        expect(fonte, `${arquivo} usa createRequire`).not.toMatch(/createRequire/);
      }
    });
  }

  it("a conferência enxerga o grafo de verdade: clientes.ts alcança o cofre, a cifra e a chave mestra", () => {
    // Controle positivo: prova que o caminhamento segue os imports de verdade (não é um grafo vazio).
    const grafo = alcancaveisDe("src/db/clientes.ts");
    for (const esperado of [
      "src/db/chaves.ts",
      "src/seguranca/cifra.ts",
      "src/seguranca/chave-mestra.ts",
    ]) {
      expect(grafo.has(esperado), `clientes.ts deveria alcançar ${esperado}`).toBe(true);
    }
  });

  it("nenhum arquivo do link importa cifra, chave mestra, cofre ou clientes por nome", () => {
    for (const arquivo of [
      "src/web/rotas/link-publico.ts",
      "src/web/rotas/link-painel.ts",
      "src/db/link-publico.ts",
      "src/db/disponibilidade.ts",
      "src/web/limite-ip.ts",
    ]) {
      const imports = importsRelativos(ler(arquivo));
      for (const i of imports) {
        expect(i, `${arquivo} importa ${i}`).not.toMatch(
          /cifra|chave-mestra|chaves|clientes|db\/index|\/index\.ts$/,
        );
      }
    }
  });
});

describe("K19. só cifra.ts e chave-mestra.ts usam as primitivas de cifra", () => {
  const PERMITIDOS = new Set(["src/seguranca/cifra.ts", "src/seguranca/chave-mestra.ts"]);
  const PRIMITIVAS =
    /\b(createCipheriv|createDecipheriv|createCipher|createDecipher|publicEncrypt|privateDecrypt)\b/;

  it("em src/ e scripts/ nenhum outro arquivo as usa", () => {
    const todos = [...arquivosTs("src"), ...arquivosTs("scripts")];
    expect(todos.length).toBeGreaterThan(20);
    const usam = todos.filter((a) => PRIMITIVAS.test(semComentarios(ler(a))));
    expect(new Set(usam)).toEqual(PERMITIDOS);
  });

  it("nenhum arquivo de src/ ou scripts/ importa node:crypto por um nome que escape da conferência", () => {
    // `import * as crypto` ou `import crypto from` permitiria `crypto.createCipheriv`; a busca por
    // nome acima já pegaria, mas fixamos o estilo: só importações nomeadas.
    for (const arquivo of [...arquivosTs("src"), ...arquivosTs("scripts")]) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+"node:crypto"/);
      expect(fonte, arquivo).not.toMatch(/import\s+\w+\s+from\s+"node:crypto"/);
    }
  });

  it("nenhuma dependência nova de criptografia no package.json", () => {
    const pacote = JSON.parse(ler("package.json")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const nomes = Object.keys({ ...pacote.dependencies, ...pacote.devDependencies });
    expect(
      nomes.filter((n) => /crypt|sodium|forge|jose|noble|tweetnacl|libsodium/i.test(n)),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// K21 (fatia 1.3d): a marcação pelo link cifra, mas nunca decifra
// ---------------------------------------------------------------------------------------------

describe("K21. a marcação pelo link cifra e nunca decifra", () => {
  const DB = "src/db/link-marcacao.ts";
  const ROTA = "src/web/rotas/link-marcacao.ts";
  const PROIBIDOS_NA_MARCACAO = [/decifrar/, /paraAgendamento/, /clientePorTelefone/];

  it("o módulo de banco da marcação não usa decifrar, paraAgendamento nem clientePorTelefone", () => {
    const fonte = semComentarios(ler(DB));
    for (const termo of PROIBIDOS_NA_MARCACAO) {
      expect(fonte, `${DB} contém ${termo}`).not.toMatch(termo);
    }
    // Controle positivo: ele cifra de verdade (nome do agendamento) e usa o cofre e os clientes.
    expect(fonte).toMatch(/cifrar\("agendamentos\.cliente_nome"/);
    const imports = importsRelativos(ler(DB));
    expect(imports).toContain("./chaves.ts");
    expect(imports).toContain("./clientes.ts");
  });

  it("o resumo do link não alcança cifra, cofre nem clientes", () => {
    const grafo = alcancaveisDe("src/db/link-resumo.ts");
    for (const proibido of PROIBIDOS_NO_LINK) {
      expect(grafo.has(proibido), `não pode alcançar ${proibido}`).toBe(false);
    }
  });

  it.skipIf(!existsSync(new URL(ROTA, raiz)))(
    "a rota nova não usa os termos e não importa chaves nem cifra por nome (só o módulo de banco faz)",
    () => {
      const fonte = semComentarios(ler(ROTA));
      for (const termo of PROIBIDOS_NA_MARCACAO) {
        expect(fonte, `${ROTA} contém ${termo}`).not.toMatch(termo);
      }
      for (const i of importsRelativos(ler(ROTA))) {
        expect(i, `${ROTA} importa ${i}`).not.toMatch(
          /cifra|chave-mestra|chaves|clientes|db\/index|\/index\.ts$/,
        );
      }
    },
  );
});
