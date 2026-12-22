import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A1 (PR A): as folhas do painel só citam as funções de cor da marca, e o padrão do tema resolve para o
// petróleo de hoje (prova de zero mudança, seção 2 do plano técnico).
const ESTATICO = new URL("../src/web/estatico/", import.meta.url);
const lerEstatico = (nome: string): string => readFileSync(new URL(nome, ESTATICO), "utf8");

/** Tudo antes do bloco de impressão (moldura.css termina com ele; painel.css não tem). */
const semImpressao = (css: string): string => css.split("@media print")[0] ?? css;

describe("A1.12 folhas: nenhuma cor da marca fora das funções", () => {
  it.each(["moldura.css", "painel.css"])(
    "%s não cita --ax-petroleo, --ax-claro nem --ax-campo",
    (nome) => {
      const css = semImpressao(lerEstatico(nome));
      expect(css).not.toMatch(/var\(--ax-(petroleo|claro|campo)/);
    },
  );

  it.each(["moldura.css", "painel.css"])(
    "%s não tem cor escrita em hexadecimal fora da impressão",
    (nome) => {
      const css = semImpressao(lerEstatico(nome));
      expect(css).not.toMatch(/#[0-9a-fA-F]{3,6}\b/);
      expect(css).not.toMatch(/rgba?\(/);
    },
  );

  it("os raios e a sombra da barra vêm dos tokens", () => {
    const css = semImpressao(lerEstatico("moldura.css")) + lerEstatico("painel.css");
    expect(css).not.toMatch(/border-radius:(6|8)px/);
    expect(css).not.toMatch(/box-shadow:0 -6px 18px/);
  });
});

/** Declarações de todos os blocos `:root ...{ ... }` (inclui `:root, [data-theme="light"]`), nome -> valor. */
function declaracoesDaRaiz(cssComComentarios: string): Map<string, string> {
  const css = cssComComentarios.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocos = [...css.matchAll(/:root[^{}]*\{([^}]*)\}/g)].map((m) => m[1] ?? "");
  const mapa = new Map<string, string>();
  for (const bloco of blocos) {
    for (const par of bloco.split(";")) {
      const m = /^\s*(--[a-z0-9-]+)\s*:\s*(.+?)\s*$/s.exec(par);
      if (m?.[1] !== undefined && m[2] !== undefined) {
        mapa.set(m[1], m[2]);
      }
    }
  }
  return mapa;
}

function resolver(mapa: Map<string, string>, nome: string): string {
  const valor = mapa.get(nome);
  if (valor === undefined) {
    throw new Error(`variável sem valor: ${nome}`);
  }
  const via = /^var\((--[a-z0-9-]+)\)$/.exec(valor);
  return via?.[1] !== undefined ? resolver(mapa, via[1]) : valor;
}

describe("A1.13 tokens: o padrão é o visual de hoje", () => {
  const mapa = declaracoesDaRaiz(lerEstatico("tokens.css"));

  it.each([
    ["--marca", "#15434d"],
    ["--marca-sobre", "#fffdf8"],
    ["--marca-sobre-suave", "#c9d6d6"],
    ["--marca-hover", "#0e2f36"],
    ["--marca-realce", "#245661"],
    ["--marca-fio", "#2c6a77"],
    ["--marca-borda", "#658389"],
    ["--marca-contorno", "transparent"],
    ["--marca-texto", "#15434d"],
    ["--marca-texto-forte", "#0e2f36"],
    ["--marca-suave", "#e3ecec"],
    ["--marca-campo", "#eef4f3"],
    ["--cab-fundo", "#15434d"],
    ["--cab-sobre", "#fffdf8"],
    ["--ax-titulo-peso", "700"],
  ])("%s resolve para %s", (nome, esperado) => {
    expect(resolver(mapa, nome)).toBe(esperado);
  });

  it("o Delicado traz a paleta do visual de origem (app-cerimonialista, web/app.css)", () => {
    const css = lerEstatico("tokens.css");
    const bloco = /\[data-estilo="delicado"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(bloco).toContain("--surface-page: #f8f5f0");
    expect(bloco).toContain("--surface-card: #ffffff");
    expect(bloco).toContain("--text-body: #2e2b27");
    expect(bloco).toContain("--text-muted: #766f67");
    expect(bloco).toContain("--border-default: #e8e1d7");
    expect(bloco).toContain("--ax-raio: 10px");
    expect(bloco).toContain("--ax-raio-cartao: 14px");
    expect(bloco).toContain('--font-titulo: "Cormorant Garamond"');
  });

  it("a Cormorant entra com os pesos 500 e 600 e a licença OFL (arquivos presentes)", () => {
    const css = lerEstatico("tokens.css");
    expect(css).toContain(
      'font-family: "Cormorant Garamond"; font-style: normal; font-weight: 500',
    );
    expect(css).toContain(
      'font-family: "Cormorant Garamond"; font-style: normal; font-weight: 600',
    );
    for (const arquivo of [
      "fontes/cormorant-garamond-500.woff2",
      "fontes/cormorant-garamond-600.woff2",
      "fontes/LICENCA-cormorant-garamond.txt",
    ]) {
      expect(existsSync(new URL(arquivo, ESTATICO)), arquivo).toBe(true);
    }
    expect(lerEstatico("fontes/LICENCA-cormorant-garamond.txt")).toContain("SIL");
  });
});

/** Corpo de uma regra de seletor simples (`.nome{...}`), ou "" se não existir. */
function corpoDa(css: string, seletor: string): string {
  const i = css.indexOf(`${seletor}{`);
  return i < 0 ? "" : css.slice(i + seletor.length + 1, css.indexOf("}", i));
}

describe("A1.14 papéis da cor: letra e fio usam --marca-texto; fundo usa --marca", () => {
  // Só com cor clara isso aparece (um --marca no lugar de --marca-texto some no amarelo). Por isso a
  // conferência é também por regra, e as capturas de amarelo ficam para a PR B.
  const moldura = semImpressao(lerEstatico("moldura.css"));
  const painel = lerEstatico("painel.css");

  it.each([
    [moldura, ".ax-pagina a", "color:var(--marca-texto)"],
    [moldura, ".ax-titulo", "color:var(--marca-texto)"],
    [moldura, ".ax-selo", "color:var(--marca-texto)"],
    [moldura, ".ax-resultado", "background:var(--marca)"],
    [moldura, ".ax-resultado", "color:var(--marca-sobre)"],
    [moldura, ".ax-cab", "background:var(--cab-fundo)"],
    [moldura, ".ax-cartao.escuro", "background:var(--marca)"],
    [painel, ".pn-fin-barra", "background:var(--marca-texto)"],
    [painel, ".pn-balao.secretaria", "background:var(--marca-suave)"],
  ])("%s traz %s", (css, seletor, declaracao) => {
    expect(corpoDa(css, seletor)).toContain(declaracao);
  });
});

/** Todos os blocos `seletores{corpo}` das folhas (sem impressão), como pares [seletor, corpo]. */
function blocosDas(css: string): [string, string][] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1] ?? "", m[2] ?? ""]);
}

describe("A1.15 classificação geral: toda regra da folha segue o papel da cor", () => {
  const folhas = [semImpressao(lerEstatico("moldura.css")), lerEstatico("painel.css")].join("\n");
  const blocos = blocosDas(folhas);

  it("sobre fundo --marca, a letra é --marca-sobre (ou a regra não mexe na letra)", () => {
    const fundoMarca = blocos.filter(([, corpo]) =>
      /(^|[;\s])background:var\(--marca\)/.test(corpo),
    );
    expect(fundoMarca.length).toBeGreaterThan(0);
    for (const [seletor, corpo] of fundoMarca) {
      // A cor efetiva é a última declaração `color:` do bloco (a que o navegador aplica).
      const cores = [...corpo.matchAll(/(?:^|[;\s])color:([^;]+)/g)].map((m) => m[1]);
      expect(cores.at(-1), seletor).toBe("var(--marca-sobre)");
    }
  });

  it("nenhuma letra, fio, borda ou foco usa --marca nem --marca-sobre fora de fundo", () => {
    for (const [seletor, corpo] of blocos) {
      if (/(^|[;\s])background:var\(--marca\)/.test(corpo)) continue;
      expect(corpo, seletor).not.toMatch(/(^|[;\s])color:var\(--marca\)/);
      // Letra --marca-sobre só dentro de um fundo da marca (cartão, botão, barra, cabeçalho).
      if (!/ax-resultado|escuro|ax-botao|ax-cab|ax-barra/.test(seletor)) {
        expect(corpo, seletor).not.toMatch(/(^|[;\s])color:var\(--marca-sobre\)/);
      }
      expect(corpo, seletor).not.toMatch(
        /(outline|outline-color|border-color|border-left):[^;]*var\(--marca\)/,
      );
    }
  });

  it("a letra do cabeçalho vem de --cab-sobre (no Delicado o cabeçalho é claro)", () => {
    for (const [seletor, corpo] of blocos) {
      if (!seletor.includes("ax-cab")) continue;
      expect(corpo, seletor).not.toMatch(/(^|[;\s])color:var\(--marca/);
    }
  });
});
