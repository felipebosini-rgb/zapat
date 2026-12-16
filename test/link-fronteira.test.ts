import { readFileSync } from "node:fs";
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
