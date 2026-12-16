import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Fronteira da R12 no código-fonte (docs/banco.md, "Regras para a 1.3b"): o código do link
 * público não importa `db/agenda.ts`, não usa `ocupacao` nem `motivo_fora_da_agenda`, não aceita
 * `ignorar` e não faz `SELECT *`. Teste estático: lê o texto dos arquivos.
 */

const raiz = new URL("../", import.meta.url);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");

/** Tira comentários (`/* ... */ ` e `; // ...`) para a varredura olhar só o código. */
const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Só o corpo de `gradeDoDia`, do `export async function gradeDoDia` até o fim do arquivo ou da próxima exportação. */
function corpoDaGrade(): string {
  const fonte = ler("src/db/disponibilidade.ts");
  const inicio = fonte.indexOf("export async function gradeDoDia");
  expect(inicio, "gradeDoDia existe").toBeGreaterThan(-1);
  const resto = fonte.slice(inicio + 1);
  const proxima = resto.search(/\nexport /);
  return proxima === -1 ? resto : resto.slice(0, proxima);
}

const PROIBIDOS = [
  /ocupacao/,
  /motivo_fora_da_agenda/,
  /ignorar/i,
  /SELECT\s+\*/i,
  /\btitulo\b/,
  /\bdescricao\b/,
  /cliente_nome/,
  /observacao/,
  /motivo_cancelamento/,
];

describe("F. fronteira da R12 no código do link", () => {
  it("src/db/link-publico.ts só importa com-empresa, disponibilidade e dominio/*", () => {
    const fonte = ler("src/db/link-publico.ts");
    const imports = [...fonte.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(imports.length).toBeGreaterThan(0);
    for (const caminho of imports) {
      expect(
        caminho === "./com-empresa.ts" ||
          caminho === "./disponibilidade.ts" ||
          caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
    expect(fonte).not.toMatch(/"\.\/agenda\.ts"/);
  });

  it("src/db/link-publico.ts não contém termos proibidos", () => {
    const fonte = semComentarios(ler("src/db/link-publico.ts"));
    for (const termo of PROIBIDOS) {
      expect(fonte, `link-publico.ts contém ${termo}`).not.toMatch(termo);
    }
  });

  it("gradeDoDia não contém termos proibidos", () => {
    const corpo = semComentarios(corpoDaGrade());
    for (const termo of PROIBIDOS) {
      expect(corpo, `gradeDoDia contém ${termo}`).not.toMatch(termo);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// F1 (fatia 1.3b-web): a rota pública e o que ela importa
// ---------------------------------------------------------------------------------------------

const ROTA_PUBLICA = "src/web/rotas/link-publico.ts";

/** Imports estáticos de um arquivo (`import ... from`, `export ... from` e `import "..."`), só os relativos. */
function importsRelativos(fonte: string): string[] {
  const achados = [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
  return achados.filter((c) => c.startsWith("."));
}

/** Todo arquivo de `src` alcançável por imports estáticos a partir de `inicio` (caminhos da raiz do projeto). */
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

describe("F1. fronteira da rota pública do link", () => {
  it("o grafo de imports a partir da rota pública não alcança agenda, configuração, sessão nem guardas", () => {
    expect(dirname(ROTA_PUBLICA)).toBe("src/web/rotas");
    const grafo = alcancaveisDe(ROTA_PUBLICA);
    // Não é um grafo vazio: a rota chega à vitrine, à grade e ao banco por comEmpresa.
    for (const esperado of [
      "src/db/link-publico.ts",
      "src/db/disponibilidade.ts",
      "src/db/com-empresa.ts",
      "src/web/limite-ip.ts",
      "src/web/layout.ts",
    ]) {
      expect(grafo.has(esperado), `deveria alcançar ${esperado}`).toBe(true);
    }
    for (const proibido of [
      "src/db/agenda.ts",
      "src/db/configuracao.ts",
      "src/db/plataforma.ts",
      "src/web/sessao.ts",
      "src/web/guardas.ts",
      "src/web/protecao.ts",
      "src/web/contexto.ts",
      "src/web/servidor.ts",
      "src/web/rotas/agenda.ts",
      "src/web/rotas/configuracao.ts",
      "src/web/rotas/acesso.ts",
    ]) {
      expect(grafo.has(proibido), `não pode alcançar ${proibido}`).toBe(false);
    }
  });

  it("o arquivo da rota não contém termos proibidos (nem leitura de sessão ou cookie)", () => {
    // `ax-bloco-titulo` é só o nome de uma classe do design system, não o título de um compromisso.
    const fonte = semComentarios(ler(ROTA_PUBLICA)).replaceAll("ax-bloco-titulo", "");
    for (const termo of [
      ...PROIBIDOS,
      /\bendereco\b/i,
      /cookie/i,
      /sess[aã]o/i,
      /\bagora\b/,
      /\bpasso\b/,
      /\bduracao\b/,
      /req\.body/,
      /\.post\(/,
      /\.put\(/,
    ]) {
      expect(fonte, `${ROTA_PUBLICA} contém ${termo}`).not.toMatch(termo);
    }
  });

  it("a rota só lê da URL serviço, profissional, dia e semana", () => {
    const fonte = semComentarios(ler(ROTA_PUBLICA));
    const lidos = [...fonte.matchAll(/texto\(req,\s*"([^"]+)"\)/g)].map((m) => m[1]);
    expect(new Set(lidos)).toEqual(new Set(["servico", "profissional", "dia", "semana"]));
    expect(fonte).not.toMatch(/req\.headers/);
  });

  it("src/web/limite-ip.ts só importa a normalização de IP", () => {
    const imports = importsRelativos(ler("src/web/limite-ip.ts"));
    expect(imports).toEqual(["../seguranca/ip.ts"]);
  });
});

describe("F2. o lint recusa importar db/agenda no link", () => {
  it("biome.json restringe db/agenda nos arquivos do link (rota pública, tela do dono, limite e vitrine)", () => {
    const config = JSON.parse(ler("biome.json")) as {
      overrides: {
        includes: string[];
        linter?: { rules?: { style?: { noRestrictedImports?: { options?: unknown } } } };
      }[];
    };
    for (const arquivo of [
      "src/web/rotas/link-publico.ts",
      "src/web/rotas/link-painel.ts",
      "src/web/rotas/link-marcacao.ts",
      "src/web/limite-ip.ts",
      "src/db/link-publico.ts",
      "src/db/link-marcacao.ts",
      "src/db/link-resumo.ts",
    ]) {
      const regras = config.overrides.filter((o) => o.includes.includes(arquivo));
      const ultima = regras.at(-1);
      const texto = JSON.stringify(
        ultima?.linter?.rules?.style?.noRestrictedImports?.options ?? {},
      );
      expect(texto, arquivo).toContain("**/db/agenda.ts");
      expect(texto, arquivo).toContain("./agenda.ts");
    }
  });
});
