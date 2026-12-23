import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TIPOS_ACAO } from "../src/dominio/modo-dono.ts";
import { TIPOS_MUDANCA } from "../src/dominio/mudancas.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente } from "./ajudantes/agenda.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-F), estático no molde de DA22: as fronteiras de `mudancas-config.ts`,
 * `mudancas.ts` e `porcentagem-do-dono.ts`, e a migração nova. As listas do domínio batem com os
 * CHECKs do banco, lidas com `pg_get_constraintdef`.
 */

const ler = (caminho: string): string =>
  readFileSync(new URL(`../${caminho}`, import.meta.url), "utf8");

const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function importsDe(fonte: string): string[] {
  return [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
}

const MUDANCA_CONFIG = "src/db/mudancas-config.ts";
const LIGACAO_COMUM = "src/db/ligacao-comum.ts";
const DOMINIO_MUDANCAS = "src/dominio/mudancas.ts";
const PORCENTAGEM = "src/modo-dono/porcentagem-do-dono.ts";
const MIGRACAO = "db/migracoes/20261230000001_mudancas_por_mensagem.sql";
const TODOS = [MUDANCA_CONFIG, LIGACAO_COMUM, DOMINIO_MUDANCAS, PORCENTAGEM];

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});

describe("MP-F. fronteiras da fatia 2.1c-1 (PR A)", () => {
  it("mudancas-config.ts e ligacao-comum.ts só importam ./com-empresa.ts, ./ligacao-comum.ts e dominio/* (nada de financeiro, web, secretária nem pool)", () => {
    for (const arquivo of [MUDANCA_CONFIG, LIGACAO_COMUM]) {
      for (const caminho of importsDe(ler(arquivo))) {
        expect(
          caminho === "./com-empresa.ts" ||
            caminho === "./ligacao-comum.ts" ||
            caminho.startsWith("../dominio/"),
          `import proibido em ${arquivo}: ${caminho}`,
        ).toBe(true);
      }
    }
  });

  it("dominio/mudancas.ts só importa ./*.ts do domínio e zod; porcentagem-do-dono.ts não importa nada do banco", () => {
    for (const caminho of importsDe(ler(DOMINIO_MUDANCAS))) {
      expect(caminho === "zod" || caminho.startsWith("./"), `import proibido: ${caminho}`).toBe(
        true,
      );
    }
    expect(importsDe(ler(PORCENTAGEM)).filter((c) => /(^|\/)db\//.test(c))).toEqual([]);
  });

  it("nos três arquivos: nenhum .message, nenhum SELECT *, nenhum log e nenhum ator de sistema", () => {
    for (const arquivo of TODOS) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).not.toMatch(/\.message\b/);
      expect(fonte, arquivo).not.toMatch(/SELECT\s+\*/i);
      expect(fonte, arquivo).not.toMatch(/\bconsole\.|\blogger\b|\bpino\b|process\.std(out|err)/);
      expect(fonte, arquivo).not.toMatch(/ATOR_SECRETARIA|ATOR_LINK_PUBLICO|dominio\/atores/);
      expect(fonte, arquivo).not.toContain("00000000-0000-4000-8000-00000000000");
    }
  });

  it("mudancas-config.ts e ligacao-comum.ts não citam as tabelas do financeiro, a lista de clientes nem os telefones do dono", () => {
    const fonte = semComentarios(ler(MUDANCA_CONFIG)) + semComentarios(ler(LIGACAO_COMUM));
    expect(fonte).not.toMatch(
      /public\.(clientes|lancamentos|contas_fixas|contas_avulsas|categorias_financeiras|financeiro_config)\b/,
    );
    expect(fonte).not.toMatch(/telefones_dono/);
  });

  it("a migração nova não cria função em plataforma, não dá DELETE, TRUNCATE nem ALL, e não derruba tabela nem coluna", () => {
    const sql = semComentarios(ler(MIGRACAO).replace(/^\s*--.*$/gm, ""));
    expect(sql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+plataforma\./i);
    for (const m of sql.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)/gi)) {
      expect(m[1], "função fora do schema app").toMatch(/^app\./);
    }
    expect(sql).not.toMatch(/GRANT\s+[^;]*\b(DELETE|TRUNCATE|ALL)\b/i);
    expect(sql).not.toMatch(/DROP\s+TABLE|DROP\s+COLUMN/i);
  });

  it("TIPOS_MUDANCA bate com mudancas_config_tipo_valido e TIPOS_ACAO com acoes_dono_tipo_valido (definição do banco)", async () => {
    const r = await a.dono.query<{ nome: string; def: string }>(
      `SELECT conname AS nome, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conname IN ('mudancas_config_tipo_valido', 'acoes_dono_tipo_valido')`,
    );
    const def = (nome: string): string => r.rows.find((x) => x.nome === nome)?.def ?? "";
    const tiposNoBanco = (texto: string): string[] =>
      [...texto.matchAll(/'([a-z_]+)'/g)].map((m) => m[1] ?? "").sort();
    expect(tiposNoBanco(def("mudancas_config_tipo_valido"))).toEqual([...TIPOS_MUDANCA].sort());
    expect(tiposNoBanco(def("acoes_dono_tipo_valido"))).toEqual([...TIPOS_ACAO].sort());
    for (const tipo of TIPOS_MUDANCA) {
      expect(TIPOS_ACAO, tipo).toContain(tipo);
    }
  });
});
