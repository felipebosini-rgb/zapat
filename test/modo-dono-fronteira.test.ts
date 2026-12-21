import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Fronteiras do Modo Dono (fatia 2.1b, PR A), lidas no código-fonte (teste estático) e pelo Biome:
 *  - R19: o Modo Dono nunca alcança o financeiro, a lista de clientes nem os telefones;
 *  - R16: só `modo-dono-telefones.ts` decide quem é o dono, e importa o mínimo;
 *  - o ator é sempre a conta da pessoa, nunca um ator de sistema;
 *  - nenhum erro é lido por mensagem, nenhum `SELECT *`, nenhum log de conversa;
 *  - a secretária não importa nada do Modo Dono e o override do Biome existe (V7).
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

const arquivosEm = (pasta: string, filtro: (nome: string) => boolean): string[] => {
  const dir = new URL(pasta, raiz);
  if (!existsSync(dir)) {
    return [];
  }
  const achados: string[] = [];
  for (const nome of readdirSync(dir)) {
    const caminho = `${pasta}${nome}`;
    if (statSync(new URL(caminho, raiz)).isDirectory()) {
      achados.push(...arquivosEm(`${caminho}/`, filtro));
    } else if (filtro(nome)) {
      achados.push(caminho);
    }
  }
  return achados;
};

const MODULOS = arquivosEm("src/db/", (n) => /^modo-dono-.*\.ts$/.test(n));
const TELEFONES = "src/db/modo-dono-telefones.ts";
const ACOES = "src/db/modo-dono-acoes.ts";
const TODOS = [...MODULOS, "src/db/canal-auditoria.ts", "src/dominio/modo-dono.ts"];

describe("DA22. fronteiras do Modo Dono", () => {
  it("existem os módulos esperados do PR A", () => {
    expect(MODULOS).toEqual([ACOES, "src/db/modo-dono-conversas.ts", TELEFONES]);
  });

  it("nenhum módulo do Modo Dono alcança o financeiro, o pool direto, o pg nem a web (R19)", () => {
    for (const arquivo of MODULOS) {
      const imports = importsDe(ler(arquivo));
      for (const proibido of ["./pool.ts", "pg", "./index.ts"]) {
        expect(imports, `${arquivo}: ${proibido}`).not.toContain(proibido);
      }
      const alcancados = [...alcancaveisDe(arquivo)];
      expect(
        alcancados.filter((c) => /(^|\/)financeiro[^/]*\.ts$/.test(c)),
        `${arquivo} alcança o financeiro`,
      ).toEqual([]);
      expect(
        alcancados.filter((c) => c.startsWith("src/web/")),
        arquivo,
      ).toEqual([]);
      // Da secretária só chega a tabela de preços (pura, via orçamentos do painel): nem o laço,
      // nem as ferramentas, nem o modelo.
      expect(
        alcancados.filter(
          (c) => c.startsWith("src/secretaria/") && c !== "src/secretaria/precos.ts",
        ),
        arquivo,
      ).toEqual([]);
      // A lista de clientes nunca é importada direto (a agenda do painel a usa por dentro).
      expect(imports, `${arquivo}: clientes`).not.toContain("./clientes.ts");
    }
  });

  it("só modo-dono-acoes.ts importa a agenda interna, a configuração do painel e os orçamentos do painel", () => {
    for (const arquivo of [...MODULOS, "src/db/canal-auditoria.ts"]) {
      const imports = importsDe(ler(arquivo));
      const agenda = ["./agenda.ts", "./configuracao.ts", "./orcamentos-painel.ts"];
      if (arquivo === ACOES) {
        expect(imports).toEqual(expect.arrayContaining(["./agenda.ts", "./orcamentos-painel.ts"]));
      } else {
        for (const proibido of agenda) {
          expect(imports, `${arquivo}: ${proibido}`).not.toContain(proibido);
        }
      }
    }
  });

  it("modo-dono-telefones.ts só importa com-empresa, chaves e dominio/*", () => {
    const imports = importsDe(ler(TELEFONES));
    expect(imports.length).toBeGreaterThan(3);
    for (const caminho of imports) {
      expect(
        ["./com-empresa.ts", "./chaves.ts"].includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("o Modo Dono não toca nas tabelas do financeiro, dos clientes nem dos telefones autorizados (fora o perfil do remetente)", () => {
    const proibidas =
      /public\.(clientes|lancamentos|contas_fixas|contas_avulsas|categorias_financeiras|financeiro_config)\b/;
    for (const arquivo of MODULOS) {
      expect(semComentarios(ler(arquivo)), arquivo).not.toMatch(proibidas);
    }
    for (const arquivo of [ACOES, "src/db/modo-dono-conversas.ts"]) {
      expect(semComentarios(ler(arquivo)), arquivo).not.toMatch(/telefones_dono/);
    }
    // Nenhuma consulta devolve o telefone de um cliente.
    expect(semComentarios(ler(ACOES))).not.toMatch(/telefone/i);
  });

  it("nenhum ator de sistema é usado: o ator é sempre a conta da pessoa", () => {
    for (const arquivo of TODOS) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).not.toMatch(/ATOR_SECRETARIA|ATOR_LINK_PUBLICO|dominio\/atores/);
      expect(fonte, arquivo).not.toContain("00000000-0000-4000-8000-00000000000");
      for (const m of fonte.matchAll(/atorId\s*:\s*([A-Za-z_.]+)/g)) {
        expect(m[1], `${arquivo}: atorId ${m[1]}`).toMatch(
          /^(ctx\.contaId|vez\.contaId|conta|ContaId)$/,
        );
      }
    }
  });

  it("nenhum erro é lido por mensagem, nenhum SELECT * e nenhum log (nem de texto de conversa)", () => {
    for (const arquivo of TODOS) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).not.toMatch(/\.message\b/);
      expect(fonte, arquivo).not.toMatch(/SELECT\s+\*/i);
      expect(fonte, arquivo).not.toMatch(/\bconsole\.|\blogger\b|\bpino\b|process\.std(out|err)/);
    }
  });

  it("nenhuma função é criada no schema plataforma pela migração do Modo Dono", () => {
    const sql = semComentarios(
      ler("db/migracoes/20261229000001_modo_dono.sql").replace(/^\s*--.*$/gm, ""),
    );
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+plataforma\./i);
    for (const m of sql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)/gi)) {
      expect(m[1], "função fora do schema app").toMatch(/^app\./);
    }
  });

  it("a secretária, a web e o resto do código não importam o Modo Dono (só o próprio Modo Dono e os testes)", () => {
    const candidatos = [
      ...arquivosEm("src/secretaria/", (n) => n.endsWith(".ts")),
      ...arquivosEm("src/db/", (n) => /^secretaria-.*\.ts$/.test(n)),
    ];
    expect(candidatos.length).toBeGreaterThan(5);
    for (const arquivo of candidatos) {
      for (const caminho of importsDe(ler(arquivo))) {
        expect(caminho, `${arquivo}: ${caminho}`).not.toMatch(/modo-dono|canal-auditoria/);
      }
    }
  });

  it("o biome.json tem o override do Modo Dono, sem a palavra 'secretaria-' (o SF4 acha só o da secretária)", () => {
    const config = JSON.parse(ler("biome.json")) as {
      overrides?: Array<{
        includes?: string[];
        linter?: { rules?: { style?: { noRestrictedImports?: { options?: unknown } } } };
      }>;
    };
    const overrides = config.overrides ?? [];
    const dono = overrides.find((o) => (o.includes ?? []).includes("src/db/modo-dono-*.ts"));
    expect(dono, "override do Modo Dono").toBeDefined();
    expect(dono?.includes).toEqual(["src/modo-dono/**", "src/db/modo-dono-*.ts"]);
    for (const i of dono?.includes ?? []) {
      expect(i).not.toContain("secretaria-");
    }
    const texto = JSON.stringify(dono);
    for (const proibido of ['"pg"', "pool", "financeiro"]) {
      expect(texto, proibido).toContain(proibido);
    }
    // O override da secretária continua sendo o único achado pela busca do SF4.
    const daSecretaria = overrides.filter((o) =>
      (o.includes ?? []).some((i) => i.includes("secretaria-")),
    );
    expect(daSecretaria).toHaveLength(1);
    expect(daSecretaria[0]?.includes).toContain("src/db/secretaria-*.ts");
  });
});

describe("V7. o Biome barra de verdade um import proibido no Modo Dono", () => {
  const biome = fileURLToPath(new URL("node_modules/.bin/biome", raiz));
  const criados: string[] = [];
  let criouPasta = false;

  afterAll(() => {
    for (const caminho of criados) {
      rmSync(new URL(caminho, raiz), { force: true });
    }
    if (criouPasta) {
      rmSync(new URL("src/modo-dono/", raiz), { recursive: true, force: true });
    }
  });

  /** Escreve o texto como o arquivo `caminho`, roda o lint do Biome nele e apaga o arquivo. */
  function lint(caminho: string, texto: string): { ok: boolean; saida: string } {
    if (caminho.startsWith("src/modo-dono/") && !existsSync(new URL("src/modo-dono/", raiz))) {
      mkdirSync(new URL("src/modo-dono/", raiz));
      criouPasta = true;
    }
    writeFileSync(new URL(caminho, raiz), texto);
    criados.push(caminho);
    try {
      const saida = execFileSync(biome, ["lint", caminho], {
        cwd: raizFs,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, saida };
    } catch (erro) {
      const e = erro as { stdout?: string; stderr?: string };
      return { ok: false, saida: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    } finally {
      rmSync(new URL(caminho, raiz), { force: true });
    }
  }

  const DB = "src/db/modo-dono-temp-fronteira.ts";
  const NOVA = "src/modo-dono/temp-fronteira.ts";

  it("um import do financeiro, do pool ou do pg num arquivo do Modo Dono é recusado", () => {
    const casos: Array<[string, string, string]> = [
      [
        DB,
        'import { x } from "./financeiro.ts";\nexport const y = x;\n',
        "O Modo Dono nunca importa o financeiro",
      ],
      [
        DB,
        'import { x } from "./financeiro-dia.ts";\nexport const y = x;\n',
        "O Modo Dono nunca importa o financeiro",
      ],
      [DB, 'import { x } from "./pool.ts";\nexport const y = x;\n', "o pool e interno a src/db"],
      [DB, 'import pg from "pg";\nexport const y = pg;\n', "Importar 'pg' so dentro de src/db"],
      [
        NOVA,
        'import { x } from "../db/financeiro.ts";\nexport const y = x;\n',
        "O Modo Dono nunca importa o financeiro",
      ],
      [
        NOVA,
        'import { x } from "../dominio/financeiro.ts";\nexport const y = x;\n',
        "O Modo Dono nunca importa o financeiro",
      ],
      [
        NOVA,
        'import { x } from "../db/pool.ts";\nexport const y = x;\n',
        "o pool e interno a src/db",
      ],
    ];
    for (const [caminho, texto, esperado] of casos) {
      const r = lint(caminho, texto);
      expect(r.ok, `${caminho}: ${texto}`).toBe(false);
      expect(r.saida, `${caminho}: ${texto}`).toContain(esperado);
    }
  });

  it("os imports permitidos passam, e o mesmo import do financeiro fora do Modo Dono não é barrado por esta regra", () => {
    const ok = lint(
      DB,
      'import { formatarReais } from "../dominio/dinheiro.ts";\nimport { comEmpresa } from "./com-empresa.ts";\n\nexport const y = [comEmpresa, formatarReais];\n',
    );
    expect(ok.ok, ok.saida).toBe(true);
    const fora = lint(
      "src/db/outro-modulo-temp-fronteira.ts",
      'import { x } from "./financeiro.ts";\n\nexport const y = x;\n',
    );
    expect(fora.saida).not.toContain("O Modo Dono nunca importa o financeiro");
  });
});
