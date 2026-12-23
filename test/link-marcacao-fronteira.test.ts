import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Fronteiras da marcação pelo link (fatia 1.3d), lidas no código-fonte (teste estático):
 *  - F3: `src/db/link-marcacao.ts` (e `link-resumo.ts`) só importam o que o plano permite e não
 *    usam os termos da agenda interna;
 *  - F4: a rota nova (PR B) não alcança a agenda, a configuração, a sessão nem o painel;
 *  - F5: a vitrine (a grade pública) não alcança a marcação.
 * Os testes F1 e F2 (`link-fronteira.test.ts`) continuam valendo, sem mudança.
 */

const raiz = new URL("../", import.meta.url);
const raizFs = fileURLToPath(raiz);
const ler = (caminho: string): string => readFileSync(new URL(caminho, raiz), "utf8");
const existe = (caminho: string): boolean => existsSync(new URL(caminho, raiz));

const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Todos os imports (relativos e de pacote) de um arquivo, `import ... from` e `export ... from`. */
function importsDe(fonte: string): string[] {
  return [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
}

const importsRelativos = (fonte: string): string[] =>
  importsDe(fonte).filter((c) => c.startsWith("."));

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

const MARCACAO_DB = "src/db/link-marcacao.ts";
const RESUMO_DB = "src/db/link-resumo.ts";
const MARCACAO_ROTA = "src/web/rotas/link-marcacao.ts";

/** Termos da agenda interna que o código do link nunca usa (R12), olhando só o código. */
const PROIBIDOS = [
  /motivo_fora_da_agenda/,
  /ocupacao/,
  /ignorar/i,
  /SELECT\s+\*/i,
  /\btitulo\b/,
  /\bdescricao\b/,
  /\bobservacao\b/,
  /motivo_cancelamento/,
  /decifrar/,
  /sobre_bloqueio/,
  /fora_do_funcionamento/,
];

describe("F3. src/db/link-marcacao.ts e link-resumo.ts: imports e termos", () => {
  it("link-marcacao.ts só importa com-empresa, chaves, clientes, disponibilidade, dominio/* e seguranca/token", () => {
    const imports = importsDe(ler(MARCACAO_DB));
    expect(imports.length).toBeGreaterThan(3);
    for (const caminho of imports) {
      expect(
        [
          "./com-empresa.ts",
          "./chaves.ts",
          "./clientes.ts",
          "./disponibilidade.ts",
          "./cobrancas.ts",
          "../seguranca/token.ts",
        ].includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
    // O que o plano proíbe de nome: a agenda interna, a configuração, o pool e o pg.
    for (const proibido of ["./agenda.ts", "./configuracao.ts", "./pool.ts", "pg"]) {
      expect(imports, proibido).not.toContain(proibido);
    }
  });

  it("link-resumo.ts só importa com-empresa e dominio/*", () => {
    const imports = importsDe(ler(RESUMO_DB));
    expect(imports.length).toBeGreaterThan(0);
    for (const caminho of imports) {
      expect(
        caminho === "./com-empresa.ts" || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("nenhum dos dois contém os termos proibidos (fora de comentários)", () => {
    for (const arquivo of [MARCACAO_DB, RESUMO_DB]) {
      const fonte = semComentarios(ler(arquivo));
      for (const termo of PROIBIDOS) {
        expect(fonte, `${arquivo} contém ${termo}`).not.toMatch(termo);
      }
    }
  });

  it("link-marcacao.ts nunca lê a mensagem de um erro do banco (ela traria o motivo)", () => {
    const fonte = semComentarios(ler(MARCACAO_DB));
    expect(fonte).not.toMatch(/\.message\b/);
    expect(fonte).not.toMatch(/\bmessage\b/);
  });

  it("o grafo de imports não alcança a agenda interna, a configuração nem a camada web", () => {
    const grafo = alcancaveisDe(MARCACAO_DB);
    // Controle positivo: o grafo é de verdade (a marcação usa o cofre, os clientes e a transação).
    for (const esperado of ["src/db/chaves.ts", "src/db/clientes.ts", "src/db/com-empresa.ts"]) {
      expect(grafo.has(esperado), `deveria alcançar ${esperado}`).toBe(true);
    }
    for (const arquivo of grafo) {
      expect(arquivo, `${arquivo} é da camada web`).not.toMatch(/^src\/web\//);
    }
    for (const proibido of ["src/db/agenda.ts", "src/db/configuracao.ts", "src/db/index.ts"]) {
      expect(grafo.has(proibido), `não pode alcançar ${proibido}`).toBe(false);
    }
    const resumo = alcancaveisDe(RESUMO_DB);
    for (const proibido of [
      "src/db/agenda.ts",
      "src/db/chaves.ts",
      "src/db/clientes.ts",
      "src/seguranca/cifra.ts",
    ]) {
      expect(resumo.has(proibido), `o resumo não pode alcançar ${proibido}`).toBe(false);
    }
  });

  it("toda gravação do link usa o ator de sistema do link público", () => {
    const fonte = semComentarios(ler(MARCACAO_DB));
    expect(fonte).toContain("ATOR_LINK_PUBLICO");
    // Só `comEmpresa` abre transação, e só com o ator do link ou sem ator (leituras).
    expect(fonte).not.toMatch(/atorId:\s*(?!\s|ATOR_LINK_PUBLICO)/);
  });
});

describe("F4. a rota nova da marcação (PR B)", () => {
  // A rota nasce no PR B. Enquanto ela não existe, estes testes ficam de fora (skipIf).
  const temRota = existe(MARCACAO_ROTA);

  it.skipIf(!temRota)(
    "o grafo de imports não alcança agenda, configuração, plataforma, sessão, guardas, proteção, contexto nem a rota da agenda",
    () => {
      const grafo = alcancaveisDe(MARCACAO_ROTA);
      for (const proibido of [
        "src/db/agenda.ts",
        "src/db/configuracao.ts",
        "src/db/plataforma.ts",
        "src/web/sessao.ts",
        "src/web/guardas.ts",
        "src/web/protecao.ts",
        "src/web/contexto.ts",
        "src/web/rotas/agenda.ts",
      ]) {
        expect(grafo.has(proibido), `não pode alcançar ${proibido}`).toBe(false);
      }
      expect(grafo.has(MARCACAO_DB), "usa o módulo de banco da marcação").toBe(true);
    },
  );

  it.skipIf(!temRota)("não lê cookie nem sessão, e o corpo só nos campos do formulário", () => {
    const fonte = semComentarios(ler(MARCACAO_ROTA));
    expect(fonte).not.toMatch(/cookie/i);
    expect(fonte).not.toMatch(/sess[aã]o/i);
    const lidos = new Set(
      [...fonte.matchAll(/(?:corpo|body)\.(\w+)|campo\(\s*\w+,\s*"(\w+)"\s*\)/g)].map(
        (m) => m[1] ?? m[2],
      ),
    );
    for (const campo of lidos) {
      expect(
        ["servico", "profissional", "dia", "inicio", "nome", "whatsapp", "pedido", "site"].includes(
          campo ?? "",
        ),
        `campo do corpo fora da lista: ${campo}`,
      ).toBe(true);
    }
  });
});

describe("F5. a vitrine (grade pública) não alcança a marcação", () => {
  const VITRINE = [
    "src/web/rotas/link-publico.ts",
    "src/db/link-publico.ts",
    "src/db/disponibilidade.ts",
    "src/web/limite-ip.ts",
    ...(existe("src/web/link-pagina.ts") ? ["src/web/link-pagina.ts"] : []),
  ];

  for (const entrada of VITRINE) {
    it(`${entrada}: nenhum caminho de imports estáticos chega a link-marcacao`, () => {
      const grafo = alcancaveisDe(entrada);
      expect(grafo.size).toBeGreaterThan(1);
      for (const proibido of [MARCACAO_DB, RESUMO_DB, MARCACAO_ROTA]) {
        expect(grafo.has(proibido), `${entrada} não pode alcançar ${proibido}`).toBe(false);
      }
    });
  }
});

describe("F4b. o cofre e os clientes chegam à rota sem a plataforma (acréscimo do PR B)", () => {
  // O módulo de banco da marcação usa o cofre e os clientes (`db/chaves.ts` e `db/clientes.ts`),
  // que precisam só do executor e da classe de erro. Esses moram em `db/erros-plataforma.ts`, que
  // não importa nenhum arquivo do projeto; assim o F4 (sem `plataforma.ts` no grafo) vale inteiro.
  it("erros-plataforma.ts não importa arquivo do projeto; a rota usa a plataforma só pelo servidor", () => {
    expect(importsRelativos(ler("src/db/erros-plataforma.ts"))).toEqual([]);
    expect(alcancaveisDe(MARCACAO_ROTA).has("src/db/erros-plataforma.ts")).toBe(true);
    expect(semComentarios(ler(MARCACAO_ROTA))).toContain("req.server.painel.plataforma");
  });
});
