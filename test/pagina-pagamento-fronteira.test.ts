import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Fronteira da página de pagamento (fatia C1, etapa 3; R12 e o plano § 5): o grafo de imports da rota
 * e o da leitura não alcançam a agenda, a configuração, a sessão nem as guardas, e o código da leitura
 * não cita nenhum dado do cliente. Teste estático: lê o texto dos arquivos.
 */

const raiz = new URL("../", import.meta.url);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");

/** Tira comentários para a varredura olhar só o código. */
const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const LEITURA = "src/db/pagina-pagamento.ts";
const ROTA = "src/web/rotas/pagamento-publico.ts";

/** Imports relativos (estáticos e de tipo) de um arquivo. */
function importsRelativos(fonte: string): string[] {
  const achados = [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
  return achados.filter((c) => c.startsWith("."));
}

/** Todo arquivo de `src` alcançável por imports a partir de `inicio` (caminhos da raiz do projeto). */
function alcancaveisDe(inicio: string): Set<string> {
  const raizFs = fileURLToPath(raiz);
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
      const relativoDaRaiz = fileURLToPath(alvo).slice(raizFs.length);
      expect(existsSync(alvo), `${atual} importa ${rel}: não existe`).toBe(true);
      fila.push(relativoDaRaiz);
    }
  }
  return visitados;
}

const PROIBIDOS_NO_GRAFO = [
  "src/db/agenda.ts",
  "src/db/configuracao.ts",
  "src/web/guardas.ts",
  "src/web/sessao.ts",
];

describe("C1-3. fronteira da página de pagamento (grafo de imports)", () => {
  for (const entrada of [LEITURA, ROTA]) {
    it(`${entrada}: nenhum caminho de imports chega a agenda, configuração, guardas ou sessão`, () => {
      const grafo = alcancaveisDe(entrada);
      expect(grafo.size).toBeGreaterThan(1);
      for (const proibido of PROIBIDOS_NO_GRAFO) {
        expect(grafo.has(proibido), `${entrada} não pode alcançar ${proibido}`).toBe(false);
      }
    });
  }

  it("a leitura alcança o banco por comEmpresa e a aparência (o controle de que o grafo é de verdade)", () => {
    const grafo = alcancaveisDe(LEITURA);
    for (const esperado of [
      "src/db/com-empresa.ts",
      "src/db/cobrancas.ts",
      "src/db/aparencia.ts",
    ]) {
      expect(grafo.has(esperado), `deveria alcançar ${esperado}`).toBe(true);
    }
  });
});

describe("C1-3. fronteira da página de pagamento (fonte e lint)", () => {
  it("a leitura não cita cliente, telefone, profissional nem observação (no código, sem comentários)", () => {
    const fonte = semComentarios(ler(LEITURA));
    for (const termo of [/cliente_nome/, /telefone/, /profissionais/, /observacao/]) {
      expect(fonte, `pagina-pagamento.ts contém ${termo}`).not.toMatch(termo);
    }
  });

  it("a rota não lê corpo de pedido nem sessão nem cookie", () => {
    const fonte = semComentarios(ler(ROTA));
    for (const termo of [/req\.body/, /cookie/i, /sess[aã]o/i, /painel\.pagamento\b[^?]/]) {
      expect(fonte, `pagamento-publico.ts contém ${termo}`).not.toMatch(termo);
    }
  });

  it("biome.json: a rota proíbe pg, o pool, db/agenda e db/configuracao; a leitura proíbe pg, db/agenda e db/configuracao", () => {
    type Opcoes = {
      paths?: Record<string, string>;
      patterns?: { group: string[] }[];
    };
    const config = JSON.parse(ler("biome.json")) as {
      overrides: {
        includes: string[];
        linter?: { rules?: { style?: { noRestrictedImports?: { options?: Opcoes } } } };
      }[];
    };
    const opcoesDe = (arquivo: string): Opcoes => {
      const regras = config.overrides.filter((o) => o.includes.includes(arquivo));
      return regras.at(-1)?.linter?.rules?.style?.noRestrictedImports?.options ?? {};
    };
    const grupos = (o: Opcoes): string[] => (o.patterns ?? []).flatMap((p) => p.group);
    const rota = opcoesDe(ROTA);
    expect(rota.paths?.pg, ROTA).toBeDefined();
    expect(grupos(rota), ROTA).toContain("**/db/pool.ts");
    expect(grupos(rota), ROTA).toContain("**/db/agenda.ts");
    expect(grupos(rota), ROTA).toContain("**/db/configuracao.ts");
    const leitura = opcoesDe(LEITURA);
    expect(leitura.paths?.pg, LEITURA).toBeDefined();
    expect(grupos(leitura), LEITURA).toContain("**/db/agenda.ts");
    expect(grupos(leitura), LEITURA).toContain("**/db/configuracao.ts");
  });
});
