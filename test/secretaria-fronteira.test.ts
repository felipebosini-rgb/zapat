import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Fronteiras da secretária (fatia 1.5a, PR A), lidas no código-fonte (teste estático):
 *  - SF1: o que `secretaria-agenda.ts` (e os outros dois módulos) podem importar;
 *  - SF2: os termos da agenda interna que ela nunca usa (R12);
 *  - SF3: todo gravar leva o ator da secretária;
 *  - SF4: a regra de lint (Biome) que proíbe o caminho da agenda interna.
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

const AGENDA = "src/db/secretaria-agenda.ts";
const CONVERSAS = "src/db/secretaria-conversas.ts";
const CONFIG = "src/db/secretaria-config.ts";
const MODULOS = [AGENDA, CONVERSAS, CONFIG];

describe("SF1. imports dos módulos da secretária", () => {
  it("secretaria-agenda.ts só importa com-empresa, chaves, clientes, cobrancas, disponibilidade e dominio/*", () => {
    const imports = importsDe(ler(AGENDA));
    expect(imports.length).toBeGreaterThan(5);
    for (const caminho of imports) {
      expect(
        [
          "./com-empresa.ts",
          "./chaves.ts",
          "./clientes.ts",
          "./cobrancas.ts",
          "./disponibilidade.ts",
        ].includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
    for (const proibido of ["./agenda.ts", "./configuracao.ts", "./pool.ts", "pg", "./index.ts"]) {
      expect(imports, proibido).not.toContain(proibido);
    }
  });

  it("o grafo de imports da agenda da secretária não alcança a agenda interna, a configuração, o índice nem a web", () => {
    const alcancados = [...alcancaveisDe(AGENDA)];
    for (const proibido of [
      "src/db/agenda.ts",
      "src/db/configuracao.ts",
      "src/db/index.ts",
      "src/db/link-marcacao.ts",
    ]) {
      expect(alcancados, proibido).not.toContain(proibido);
    }
    expect(alcancados.filter((c) => c.startsWith("src/web/"))).toEqual([]);
    expect(alcancados).toContain("src/db/disponibilidade.ts");
  });

  it("conversas e configuração também não importam a agenda interna, a configuração, o pool nem o pg", () => {
    for (const arquivo of [CONVERSAS, CONFIG]) {
      const imports = importsDe(ler(arquivo));
      for (const proibido of [
        "./agenda.ts",
        "./configuracao.ts",
        "./pool.ts",
        "pg",
        "./index.ts",
        "./secretaria-agenda.ts",
      ]) {
        expect(imports, `${arquivo}: ${proibido}`).not.toContain(proibido);
      }
      const alcancados = [...alcancaveisDe(arquivo)];
      expect(alcancados, arquivo).not.toContain("src/db/agenda.ts");
      expect(alcancados, arquivo).not.toContain("src/db/configuracao.ts");
      expect(alcancados.filter((c) => c.startsWith("src/web/"))).toEqual([]);
    }
  });

  it("os módulos da secretária não importam nada de PR B (SDK, src/secretaria) nem de fora do projeto", () => {
    for (const arquivo of MODULOS) {
      for (const caminho of importsDe(ler(arquivo))) {
        expect(caminho, `${arquivo}: ${caminho}`).not.toMatch(/anthropic|\/secretaria\//);
        if (!caminho.startsWith(".")) {
          expect(caminho, `${arquivo}: pacote ${caminho}`).toMatch(/^node:/);
        }
      }
    }
  });
});

/** Termos da agenda interna que a secretária nunca usa (R12), olhando só o código. */
const PROIBIDOS_AGENDA = [
  /motivo_fora_da_agenda/,
  /ocupacao/,
  /p_ignorar/,
  /ignorar/i,
  /\.message\b/,
  /SELECT\s+\*/i,
  /\btitulo\b/,
  /\bdescricao\b/,
  /\bobservacao\b/,
  /motivo_cancelamento/,
  /sobre_bloqueio/,
  /fora_do_funcionamento/,
  /\bbloqueios\b/,
];

describe("SF2. termos da agenda interna e leitura de mensagem de erro", () => {
  it("secretaria-agenda.ts não contém nenhum dos termos proibidos (fora de comentários)", () => {
    const fonte = semComentarios(ler(AGENDA));
    for (const termo of PROIBIDOS_AGENDA) {
      expect(fonte, `${AGENDA} contém ${termo}`).not.toMatch(termo);
    }
  });

  it("conversas e configuração não leem `.message` de erro nem usam `SELECT *`", () => {
    for (const arquivo of [CONVERSAS, CONFIG]) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).not.toMatch(/\.message\b/);
      expect(fonte, arquivo).not.toMatch(/SELECT\s+\*/i);
      expect(fonte, arquivo).not.toMatch(/motivo_fora_da_agenda|ocupacao|p_ignorar/);
    }
  });

  it("a decifragem na agenda só acontece nos dois campos da confirmação (nome da proposta e telefone da conversa)", () => {
    const fonte = semComentarios(ler(AGENDA));
    const usos = [...fonte.matchAll(/\.decifrar\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(usos.sort()).toEqual(["conversas.telefone", "propostas_agendamento.cliente_nome"]);
  });

  it("a agenda não lê campo pessoal de agendamento nem de cliente (nome, telefone, observação)", () => {
    const fonte = semComentarios(ler(AGENDA));
    expect(fonte).not.toMatch(/\bc\.nome\b|\bc\.telefone\b|\ba\.observacao\b/);
    expect(fonte).not.toMatch(/FROM public\.clientes[^`]*\bnome\b/);
  });

  it("nenhum parâmetro das funções da secretária recebe empresa, telefone ou cliente 'do modelo'", () => {
    const fonte = semComentarios(ler(AGENDA));
    const interfaceAgenda = fonte.slice(
      fonte.indexOf("export interface SecretariaAgenda"),
      fonte.indexOf("export interface OpcoesSecretariaAgenda"),
    );
    // Toda função recebe `ctx: ContextoConversa` (do orquestrador) e nunca ids de empresa ou cliente soltos.
    expect(interfaceAgenda).not.toMatch(/empresaId|telefone\s*:|clienteId\s*:/);
    const metodos = [...interfaceAgenda.matchAll(/^\s{2}(\w+)\(\s*ctx: ContextoConversa/gm)];
    // Sem `ultimaReserva` (correção 2, achado 6): a guarda usa `reservasSemPagamento`.
    expect(metodos.length).toBe(11);
  });
});

describe("SF3. toda gravação leva o ator da secretária", () => {
  it("na agenda, todo `atorId:` é ATOR_SECRETARIA e leituras não levam ator", () => {
    const fonte = semComentarios(ler(AGENDA));
    const atores = [...fonte.matchAll(/atorId\s*:\s*([A-Za-z_.]+)/g)].map((m) => m[1]);
    expect(atores.length).toBeGreaterThan(0);
    for (const ator of atores) {
      expect(ator).toBe("ATOR_SECRETARIA");
    }
    expect(fonte).not.toMatch(/ATOR_LINK_PUBLICO/);
    // Há uma única porta de entrada para a transação: o helper `naSecretaria`.
    expect(fonte.match(/\bcomEmpresa\(/g)?.length).toBe(1);
  });

  it("nas conversas, o ator padrão é ATOR_SECRETARIA e só `liberarConversa` usa a conta de quem libera", () => {
    const fonte = semComentarios(ler(CONVERSAS));
    expect(fonte).toMatch(/atorId: ContaId \| null = ATOR_SECRETARIA/);
    expect(fonte.match(/\bcomEmpresa\(/g)?.length).toBe(1);
    const usosDeConta = [...fonte.matchAll(/\bconta,?\s*$/gm)];
    expect(usosDeConta.length).toBe(1);
    const posLiberar = fonte.indexOf("async liberarConversa");
    const proximo = fonte.indexOf("async transcricao");
    expect(posLiberar).toBeGreaterThan(-1);
    const trecho = fonte.slice(posLiberar, proximo);
    expect(trecho).toMatch(/conta === ATOR_SECRETARIA \|\| conta === ATOR_LINK_PUBLICO/);
    // Fora de liberarConversa, nenhuma gravação passa `null` de ator (só leituras passam).
    const nulos = [...fonte.matchAll(/^\s+null,\s*$/gm)].length;
    expect(nulos).toBeGreaterThan(0);
  });

  it("a configuração grava só com o ator de quem configura e recusa os atores de sistema", () => {
    const fonte = semComentarios(ler(CONFIG));
    expect(fonte).toMatch(/atorId === ATOR_SECRETARIA \|\| atorId === ATOR_LINK_PUBLICO/);
    expect(fonte).toMatch(/\{ atorId \}/);
  });

  it("a constante do ator existe em um lugar só e é a do SQL da migração", () => {
    const atores = ler("src/dominio/atores.ts");
    expect(atores).toMatch(
      /ATOR_SECRETARIA: ContaId\s*=\s*parseContaId\("00000000-0000-4000-8000-000000000002"\)/,
    );
    const sql = ler("db/migracoes/20261223000001_secretaria.sql");
    expect(sql).toContain("00000000-0000-4000-8000-000000000002");
    for (const arquivo of MODULOS) {
      expect(semComentarios(ler(arquivo)), arquivo).not.toContain(
        "00000000-0000-4000-8000-000000000002",
      );
    }
  });
});

describe("SF4. regra de lint (Biome) da fronteira", () => {
  it("biome.json proíbe, nos módulos da secretária, a agenda interna, a configuração, o pool e o pg", () => {
    const config = JSON.parse(ler("biome.json")) as {
      overrides?: Array<{
        includes?: string[];
        linter?: {
          rules?: {
            style?: { noRestrictedImports?: { options?: { paths?: Record<string, unknown> } } };
          };
        };
      }>;
    };
    const regra = (config.overrides ?? []).find((o) =>
      (o.includes ?? []).some((i) => i.includes("secretaria-")),
    );
    expect(regra, "override da secretária").toBeDefined();
    expect(regra?.includes).toContain("src/db/secretaria-*.ts");
    expect(regra?.includes).toContain("src/secretaria/**");
    const texto = JSON.stringify(regra);
    for (const proibido of ["agenda", "configuracao", "pool", '"pg"']) {
      expect(texto, proibido).toContain(proibido);
    }
  });

  // Atualizado no PR B com aprovação do Felipe (17/12/2026): src/secretaria/ e o SDK passam a existir.
  it("só os PRs A e B existem: SDK da Anthropic fixo em 1.22.0, nada do PR C", () => {
    expect(existsSync(new URL("test/secretaria/", raiz))).toBe(false);
    const pacote = JSON.parse(ler("package.json")) as { dependencies?: Record<string, string> };
    expect(
      Object.entries(pacote.dependencies ?? {}).filter(([d]) => d.includes("anthropic")),
    ).toEqual([["@anthropic-ai/sdk", "1.22.0"]]);
  });
});
