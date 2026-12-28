import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import type { Executor } from "../src/db/erros-plataforma.ts";
import { criarPagamentoOnline } from "../src/pagamento/online.ts";
import { configDeTeste, logCapturado, mpFalsoDeProducao } from "./ajudantes/pagamento-online.ts";

/**
 * Fronteira da conta a confirmar (B2a, PR A, etapa 5), estático e sem banco: a PR A não muda tela, e
 * só `src/pagamento/online.ts` e `src/pagamento/laco.ts` falam com as funções novas de
 * `src/db/mp-conexoes.ts`. A PR B troca o item 5 (a tela passa a confirmar e descartar) e o item 2
 * (`concluirLigacao` sai, e `conexoes.ligar(` some de `online.ts`).
 *
 * Lê o código de `src/` sem os comentários (de bloco e de linha), como o teste de avisos.
 */

const ler = (caminho: string): string =>
  readFileSync(new URL(`../${caminho}`, import.meta.url), "utf8");

function semComentarios(fonte: string): string {
  return fonte
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/.*$/gm, "");
}

function arquivosDe(pasta: string): string[] {
  return readdirSync(new URL(`../${pasta}`, import.meta.url)).flatMap((nome) => {
    const caminho = `${pasta}/${nome}`;
    if (statSync(new URL(`../${caminho}`, import.meta.url)).isDirectory()) {
      return arquivosDe(caminho);
    }
    return nome.endsWith(".ts") ? [caminho] : [];
  });
}

const FONTES = arquivosDe("src").map((caminho) => ({
  caminho,
  fonte: semComentarios(ler(caminho)),
}));

/** Arquivos de `src/` em que o padrão aparece (depois de tirar os comentários). */
function ondeAparece(padrao: RegExp): string[] {
  return FONTES.filter(({ fonte }) => padrao.test(fonte))
    .map(({ caminho }) => caminho)
    .sort();
}

const MP_CONEXOES = "src/db/mp-conexoes.ts";

describe("CF. fronteira da conta a confirmar (PR A, etapa 5)", () => {
  it("CF1. nenhum arquivo de src/web/ importa valor de db/mp-conexoes.ts (import type é permitido)", () => {
    // Sentinela: a regra enxerga o `import type` que a tela já usa hoje.
    const comTipo = FONTES.filter(
      ({ caminho }) =>
        caminho.startsWith("src/web/") &&
        /import\s+type\b[^;]*mp-conexoes\.ts/.test(semComentarios(ler(caminho))),
    );
    expect(comTipo.map((f) => f.caminho)).toEqual(["src/web/rotas/pagamento.ts"]);

    const valores = FONTES.filter(({ caminho, fonte }) => {
      if (!caminho.startsWith("src/web/")) {
        return false;
      }
      // Import, export ... from e import() dinâmico que não são `import type`: contam como valor.
      const importacoes = [
        ...fonte.matchAll(
          /\b(import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']*mp-conexoes\.ts)["']/g,
        ),
      ];
      const soEfeito = [...fonte.matchAll(/\bimport\s*["']([^"']*mp-conexoes\.ts)["']/g)];
      const dinamico = [...fonte.matchAll(/\bimport\(\s*["']([^"']*mp-conexoes\.ts)["']\s*\)/g)];
      const valor = importacoes.filter((m) => m[2] === undefined);
      return valor.length > 0 || soEfeito.length > 0 || dinamico.length > 0;
    });
    expect(valores.map((f) => f.caminho)).toEqual([]);
  });

  it("CF2. `conexoes.ligar(` em src/ só aparece em src/pagamento/online.ts, uma vez (concluirLigacao, que sai na PR B)", () => {
    const padrao = /\bconexoes\.ligar\(/g;
    const contagens = FONTES.map(({ caminho, fonte }) => ({
      caminho,
      n: [...fonte.matchAll(padrao)].length,
    })).filter((c) => c.n > 0);
    expect(contagens).toEqual([{ caminho: "src/pagamento/online.ts", n: 1 }]);
  });

  it("CF3. guardarAutorizada, confirmarAutorizada e descartarAutorizada só aparecem em online.ts (fora de mp-conexoes.ts); vencerAutorizada só em laco.ts", () => {
    for (const nome of ["guardarAutorizada", "confirmarAutorizada", "descartarAutorizada"]) {
      const achados = FONTES.filter(
        ({ caminho, fonte }) =>
          caminho !== MP_CONEXOES && new RegExp(`\\b${nome}\\??\\.?\\(`).test(fonte),
      ).map((f) => f.caminho);
      expect(achados, nome).toEqual(["src/pagamento/online.ts"]);
    }
    // `conexoes.vencerAutorizada?.(` no laço: o `?.` conta como chamada.
    const vencer = FONTES.filter(
      ({ caminho, fonte }) => caminho !== MP_CONEXOES && /\bvencerAutorizada\??\.?\(/.test(fonte),
    ).map((f) => f.caminho);
    expect(vencer).toEqual(["src/pagamento/laco.ts"]);
  });

  it("CF4. `mp_autorizacoes` em código de src/ só em mp-conexoes.ts; em cifra.ts, só como nome de campo", () => {
    const achados = ondeAparece(/mp_autorizacoes/);
    expect(achados).toEqual(["src/db/mp-conexoes.ts", "src/seguranca/cifra.ts"]);
    const cifra = FONTES.find((f) => f.caminho === "src/seguranca/cifra.ts");
    const total = [...(cifra?.fonte ?? "").matchAll(/mp_autorizacoes/g)].length;
    const comoCampo = [...(cifra?.fonte ?? "").matchAll(/"mp_autorizacoes\./g)].length;
    expect(comoCampo).toBe(total);
  });

  it("CF5. src/web/ não chama autorizarLigacao, confirmarLigacao, descartarLigacao nem .pendencia(: a PR A não muda tela", () => {
    const telas = FONTES.filter(({ caminho }) => caminho.startsWith("src/web/"));
    const proibidos = telas.filter(({ fonte }) =>
      /\b(autorizarLigacao|confirmarLigacao|descartarLigacao)\b|\.pendencia\(/.test(fonte),
    );
    expect(proibidos.map((f) => f.caminho)).toEqual([]);
  });

  it("CF6. criarPagamentoOnline montado sobre dependências que lançam ao ser usadas: a fachada não expõe ligar, guardar, confirmar nem conexoes", () => {
    // Nenhuma dependência pode ser usada na montagem: se alguma for, o teste falha aqui.
    const morta = (nome: string): never => {
      throw new Error(`dependência usada na montagem: ${nome}`);
    };
    const falsa = <T>(nome: string): T =>
      new Proxy(() => morta(nome), {
        get: () => morta(nome),
        apply: () => morta(nome),
      }) as unknown as T;

    const online = criarPagamentoOnline({
      config: configDeTeste("producao"),
      urlBase: "https://painel.teste.exemplo",
      comEmpresa: falsa<ComEmpresa>("comEmpresa"),
      cofre: falsa<Cofre>("cofre"),
      executor: falsa<Executor>("executor"),
      provedor: mpFalsoDeProducao(),
      relogio: () => new Date(),
      log: logCapturado(),
    });

    const chaves = Object.keys(online);
    for (const proibido of ["ligar", "guardarAutorizada", "confirmarAutorizada", "conexoes"]) {
      expect(chaves).not.toContain(proibido);
    }
  });
});
