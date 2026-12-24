import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { TIPOS_AVISO } from "../src/dominio/secretaria.ts";

/**
 * Fronteiras da fatia 2.1a (orçamentos), lidas no código-fonte (teste estático):
 *  - OA25a: o que os dois módulos novos do banco podem importar;
 *  - OA25b: a porta única da transação e o ator de cada gravação;
 *  - OA25c: nada de mensagem de erro do banco, `SELECT *`, log nem variável de ambiente;
 *  - OA25d: a agenda da secretária não ganhou imports nem termos da agenda interna;
 *  - OA25e: a migração só acrescenta (sem DELETE para o app, sem `SELECT *`).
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

const SEC_ORC = "src/db/secretaria-orcamentos.ts";
const PAINEL = "src/db/orcamentos-painel.ts";
const FOTOS = "src/armazenamento/fotos.ts";
const DOMINIO = "src/dominio/orcamentos.ts";
const AGENDA = "src/db/secretaria-agenda.ts";
const MIGRACAO = "db/migracoes/20261226000001_orcamentos.sql";

const PERMITIDOS_SEC_ORC = [
  "./com-empresa.ts",
  "./chaves.ts",
  "./erros-plataforma.ts",
  "./secretaria-conversas.ts",
  "../armazenamento/fotos.ts",
  "../seguranca/cifra.ts",
];
const PERMITIDOS_PAINEL = [
  ...PERMITIDOS_SEC_ORC,
  "./secretaria-orcamentos.ts",
  "./entrega-cliente.ts",
];

describe("OA25a. imports dos módulos novos", () => {
  it("secretaria-orcamentos.ts só importa a lista combinada, dominio/* e nada de fora do projeto", () => {
    const imports = importsDe(ler(SEC_ORC));
    expect(imports.length).toBeGreaterThan(8);
    for (const caminho of imports) {
      expect(
        PERMITIDOS_SEC_ORC.includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("orcamentos-painel.ts só importa a lista combinada, o módulo da secretária e dominio/*", () => {
    const imports = importsDe(ler(PAINEL));
    for (const caminho of imports) {
      expect(
        PERMITIDOS_PAINEL.includes(caminho) || caminho.startsWith("../dominio/"),
        `import proibido: ${caminho}`,
      ).toBe(true);
    }
  });

  it("os dois módulos não alcançam a agenda interna, a configuração, o índice nem a web", () => {
    for (const arquivo of [SEC_ORC, PAINEL]) {
      const alcancados = [...alcancaveisDe(arquivo)];
      for (const proibido of [
        "src/db/agenda.ts",
        "src/db/configuracao.ts",
        "src/db/index.ts",
        "src/db/link-marcacao.ts",
        "src/db/secretaria-agenda.ts",
      ]) {
        expect(alcancados, `${arquivo} alcança ${proibido}`).not.toContain(proibido);
      }
      expect(alcancados.filter((c) => c.startsWith("src/web/"))).toEqual([]);
    }
  });

  it("nenhum módulo novo importa SDK, pacote de fora, pg ou cria cifra por conta própria", () => {
    for (const arquivo of [SEC_ORC, PAINEL, FOTOS, DOMINIO]) {
      const fonte = semComentarios(ler(arquivo));
      for (const caminho of importsDe(fonte)) {
        expect(caminho, `${arquivo}: ${caminho}`).not.toMatch(/anthropic|\/secretaria\//);
        if (!caminho.startsWith(".")) {
          expect(caminho, `${arquivo}: pacote ${caminho}`).toMatch(/^node:/);
        }
      }
      expect(fonte, arquivo).not.toMatch(/createCipheriv|createDecipheriv/);
    }
  });

  it("o armazenamento de fotos só importa node:crypto, node:fs/promises, node:path e o id da empresa", () => {
    expect(importsDe(ler(FOTOS)).sort()).toEqual(
      ["../dominio/empresa-id.ts", "node:crypto", "node:fs/promises", "node:path"].sort(),
    );
  });

  it("o domínio dos orçamentos é puro: só dominio/*, sem banco, sem node e sem relógio", () => {
    const fonte = semComentarios(ler(DOMINIO));
    for (const caminho of importsDe(fonte)) {
      expect(caminho.startsWith("./"), caminho).toBe(true);
    }
    expect(fonte).not.toMatch(/Date\.now|new Date\(|Math\.random|process\./);
    // Dinheiro sem ponto flutuante: a conta do desconto é toda em BigInt.
    expect(fonte).toMatch(/BigInt\(precoCentavos\)/);
    expect(fonte).not.toMatch(/Math\.(round|floor|ceil|trunc)\(/);
  });
});

describe("OA25b. a porta da transação e o ator de cada gravação", () => {
  it("secretaria-orcamentos.ts tem uma única chamada de comEmpresa e todo atorId é ATOR_SECRETARIA", () => {
    const fonte = semComentarios(ler(SEC_ORC));
    expect(fonte.match(/\bcomEmpresa\(/g)?.length).toBe(1);
    const atores = [...fonte.matchAll(/atorId\s*:\s*([A-Za-z_.]+)/g)].map((m) => m[1]);
    expect(atores.length).toBeGreaterThan(0);
    for (const ator of atores) {
      expect(ator).toBe("ATOR_SECRETARIA");
    }
    expect(fonte).not.toMatch(/ATOR_LINK_PUBLICO/);
  });

  it("orcamentos-painel.ts tem uma única chamada de comEmpresa e o ator é sempre a conta da sessão", () => {
    const fonte = semComentarios(ler(PAINEL));
    expect(fonte.match(/\bcomEmpresa\(/g)?.length).toBe(1);
    const atores = [...fonte.matchAll(/atorId\s*:\s*([A-Za-z_.]+)/g)].map((m) => m[1]);
    expect(atores).toEqual(["conta"]);
    // Os atores de sistema só aparecem para serem recusados.
    const usos = [...fonte.matchAll(/ATOR_(SECRETARIA|LINK_PUBLICO)/g)].length;
    expect(usos).toBe(4); // import (2) e a recusa em exigirPessoa (2)
    expect(fonte).toMatch(/id === ATOR_SECRETARIA \|\| id === ATOR_LINK_PUBLICO/);
  });

  it("toda função que muda dinheiro ou estado pede a conta e recusa ator de sistema (aprovar, não orçar, cancelar, regras)", () => {
    const fonte = semComentarios(ler(PAINEL));
    for (const nome of [
      "aprovarOrcamento",
      "naoOrcar",
      "cancelarOrcamento",
      "salvarRegras",
      "salvarRegrasDoServico",
    ]) {
      const inicio = fonte.indexOf(`async ${nome}(`);
      expect(inicio, nome).toBeGreaterThan(-1);
      expect(fonte.slice(inicio, inicio + 400), nome).toMatch(/exigirPessoa\(/);
    }
  });

  it("só a lista fixa de travas: 7302 (seq das mensagens), 7304 (orçamentos do telefone); nada novo no painel", () => {
    const sec = semComentarios(ler(SEC_ORC));
    expect(sec).toMatch(/CLASSE_TRAVA_ORCAMENTOS = 7304/);
    const painel = semComentarios(ler(PAINEL));
    expect(painel).not.toMatch(/pg_advisory/);
    // A entrega (e o `seq` pela 7302) saiu para `entrega-cliente.ts`, que também não tem trava própria.
    const entrega = semComentarios(ler("src/db/entrega-cliente.ts"));
    expect(entrega).toMatch(/proximoSeqNaTransacao\(/);
    expect(entrega).not.toMatch(/pg_advisory/);
    const conversas = semComentarios(ler("src/db/secretaria-conversas.ts"));
    expect(conversas).toMatch(/CLASSE_TRAVA_CONVERSA = 7302/);
    expect(conversas).toMatch(/export async function proximoSeqNaTransacao/);
  });
});

describe("OA25c. erros, logs e ambiente", () => {
  it("nenhum módulo novo lê .message de erro, usa SELECT *, escreve em console ou lê o ambiente", () => {
    for (const arquivo of [SEC_ORC, PAINEL, FOTOS, DOMINIO]) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, `${arquivo}: .message`).not.toMatch(/\.message\b/);
      expect(fonte, `${arquivo}: SELECT *`).not.toMatch(/SELECT\s+\*/i);
      expect(fonte, `${arquivo}: RETURNING *`).not.toMatch(/RETURNING\s+\*/i);
      expect(fonte, `${arquivo}: console`).not.toMatch(/\bconsole\./);
      expect(fonte, `${arquivo}: log`).not.toMatch(/\b(log|logger|pino)\b/i);
      expect(fonte, `${arquivo}: ambiente`).not.toMatch(/process\.env/);
    }
  });

  it("os erros dos módulos têm código fixo e a mensagem é o próprio código", () => {
    for (const arquivo of [SEC_ORC, PAINEL, FOTOS]) {
      const fonte = semComentarios(ler(arquivo));
      expect(fonte, arquivo).toMatch(/super\(codigo, opcoes\)/);
    }
  });

  it("o erro do banco só é olhado pelo code (nunca pelo texto)", () => {
    const fonte = semComentarios(ler(SEC_ORC));
    expect(fonte).toMatch(/\.code\b|\{ code \}/);
    expect(fonte).not.toMatch(/\.detail|\.hint|\.where|\.stack/);
  });
});

describe("OA25d. a agenda da secretária", () => {
  it("não importa os módulos novos nem o armazenamento, e não ganhou imports", () => {
    const imports = importsDe(ler(AGENDA));
    for (const caminho of imports) {
      expect(caminho, caminho).not.toMatch(/orcamentos|armazenamento|cifra/);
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
  });

  it("não usa o termo 'orcamentos' como tabela de leitura da agenda além da escolha do valor aceito", () => {
    const fonte = semComentarios(ler(AGENDA));
    const usos = [...fonte.matchAll(/public\.orcamentos/g)].length;
    expect(usos).toBe(1);
    // E nenhum campo de preço, desconto ou orçamento entra pelo modelo.
    expect(fonte).not.toMatch(/desconto/i);
  });
});

describe("OA25e. a migração só acrescenta", () => {
  const sql = (): string => semComentarios(ler(MIGRACAO).replace(/^--.*$/gm, ""));

  it("existe com o nome combinado (depois do financeiro) e a anterior continua no lugar", () => {
    expect(existsSync(new URL(MIGRACAO, raiz))).toBe(true);
    expect(existsSync(new URL("db/migracoes/20261225000001_financeiro.sql", raiz))).toBe(true);
  });

  it("nenhum GRANT de DELETE, TRUNCATE ou ALL; nenhum DROP de tabela ou coluna; sem SELECT *", () => {
    const texto = sql();
    expect(texto).not.toMatch(/GRANT\s+[^;]*\b(DELETE|TRUNCATE|ALL)\b/i);
    expect(texto).not.toMatch(/DROP\s+(TABLE|COLUMN|SCHEMA)/i);
    expect(texto).not.toMatch(/SELECT\s+\*/i);
    // Os únicos DROP são os dois CHECK de avisos_dono que são recriados com o mesmo nome.
    const drops = [...texto.matchAll(/DROP\s+CONSTRAINT\s+(\w+)/gi)].map((m) => m[1]);
    expect(drops).toEqual(["avisos_dono_tipo_valido", "avisos_dono_forma_do_tipo"]);
  });

  it("toda tabela nova tem RLS aplicada e as funções de trigger perdem o EXECUTE de PUBLIC", () => {
    const texto = sql();
    for (const tabela of ["regras_orcamento", "orcamentos", "fotos_orcamento"]) {
      expect(texto, tabela).toContain(`app.aplicar_rls_empresa('public.${tabela}')`);
    }
    for (const funcao of ["orcamentos_transicao", "fotos_orcamento_transicao"]) {
      expect(texto, funcao).toContain(`REVOKE ALL ON FUNCTION app.${funcao}() FROM PUBLIC`);
    }
    expect(texto.match(/SECURITY INVOKER/g)?.length).toBe(2);
    expect(texto).not.toMatch(/SECURITY DEFINER/i);
  });

  it("os atores de sistema escritos no SQL são os literais de atores.ts", () => {
    const fonte = ler(MIGRACAO);
    expect(fonte).toContain(ATOR_LINK_PUBLICO);
    expect(fonte).toContain(ATOR_SECRETARIA);
    const uuids = new Set(fonte.match(/00000000-0000-4000-8000-0000000000\d\d/g));
    expect([...uuids].sort()).toEqual([ATOR_LINK_PUBLICO, ATOR_SECRETARIA].sort());
  });

  it("o tipo de aviso novo existe na lista do domínio e a lista do banco concorda", () => {
    expect(TIPOS_AVISO).toEqual(["precisa_do_dono", "cota_80", "cota_100", "orcamento"]);
    for (const tipo of TIPOS_AVISO) {
      expect(sql()).toContain(`'${tipo}'`);
    }
  });
});
