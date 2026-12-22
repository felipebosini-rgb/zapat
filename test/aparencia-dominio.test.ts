import { describe, expect, it } from "vitest";
import {
  CORES_SUGERIDAS,
  type CorHex,
  contraste,
  corEfetiva,
  cssDoTema,
  derivarPaleta,
  lerCor,
  lerEstilo,
  luminancia,
  misturar,
  type Tema,
} from "../src/dominio/aparencia.ts";

const cor = (valor: string): CorHex => {
  const lida = lerCor(valor);
  if (lida === null) {
    throw new Error(`cor de teste inválida: ${valor}`);
  }
  return lida;
};

const CREME = cor("#f7f2e9");
const CREME2 = cor("#f8f5f0");

describe("A1.1 lerCor e lerEstilo (entrada: só o formato esperado)", () => {
  it("aceita #rrggbb e devolve minúsculas, com espaços tirados", () => {
    expect(lerCor("#FFD400")).toBe("#ffd400");
    expect(lerCor("  #8a6f5a  ")).toBe("#8a6f5a");
  });

  it.each(["red", "#fff", "#ffd400;}", "#ffd4000", "ffd400", "#ffd40g", "", "   "])(
    "recusa %j",
    (valor) => {
      expect(lerCor(valor)).toBeNull();
    },
  );

  it("recusa o que não é texto (degenerado)", () => {
    expect(lerCor(undefined)).toBeNull();
    expect(lerCor(null)).toBeNull();
    expect(lerCor(123456)).toBeNull();
    expect(lerCor(["#ffd400"])).toBeNull();
  });

  it("lerEstilo aceita só os dois nomes exatos", () => {
    expect(lerEstilo("firme")).toBe("firme");
    expect(lerEstilo("delicado")).toBe("delicado");
    expect(lerEstilo("Firme")).toBeNull();
    expect(lerEstilo(" delicado")).toBeNull();
    expect(lerEstilo("<script>")).toBeNull();
    expect(lerEstilo(undefined)).toBeNull();
  });
});

describe("A1.2 contraste, luminância e mistura (WCAG 2.x)", () => {
  it("preto contra branco dá 21, e a ordem não importa", () => {
    expect(contraste(cor("#000000"), cor("#ffffff"))).toBeCloseTo(21, 5);
    expect(contraste(cor("#ffffff"), cor("#000000"))).toBeCloseTo(21, 5);
  });

  it("uma cor contra ela mesma dá 1 (degenerado)", () => {
    expect(contraste(cor("#15434d"), cor("#15434d"))).toBeCloseTo(1, 5);
  });

  it("luminância de preto é 0 e de branco é 1", () => {
    expect(luminancia(cor("#000000"))).toBe(0);
    expect(luminancia(cor("#ffffff"))).toBeCloseTo(1, 5);
  });

  it("misturar: 0% devolve a primeira cor, 100% devolve a segunda, 50% arredonda", () => {
    expect(misturar(cor("#15434d"), cor("#ffffff"), 0)).toBe("#15434d");
    expect(misturar(cor("#15434d"), cor("#ffffff"), 100)).toBe("#ffffff");
    expect(misturar(cor("#000000"), cor("#ffffff"), 50)).toBe("#808080");
    expect(misturar(cor("#ffffff"), cor("#ffffff"), 37)).toBe("#ffffff");
  });
});

describe("A1.3 derivarPaleta: casos da tabela do plano técnico (seção 3.2)", () => {
  // Origem: planos/apoio/personalizacao-paleta-prototipo.mjs, rodado pelo diretor em 22/12/2026.
  const casos: readonly {
    nome: string;
    entrada: string;
    marca: string;
    ajustada: boolean;
    sobre: string;
    texto: string;
    hover: string;
    suave: string;
    sobreMarca: number;
    textoCreme: number;
  }[] = [
    {
      nome: "petróleo",
      entrada: "#15434d",
      marca: "#15434d",
      ajustada: false,
      sobre: "#fffdf8",
      texto: "#15434d",
      hover: "#10343c",
      suave: "#e3e8ea",
      sobreMarca: 10.64,
      textoCreme: 9.7,
    },
    {
      nome: "terracota",
      entrada: "#8a6f5a",
      marca: "#8a6f5a",
      ajustada: false,
      sobre: "#fffdf8",
      texto: "#806754",
      hover: "#6c5746",
      suave: "#f1eeeb",
      sobreMarca: 4.59,
      textoCreme: 4.72,
    },
    {
      nome: "amarelo",
      entrada: "#ffd400",
      marca: "#ffd400",
      ajustada: false,
      sobre: "#1d2a2d",
      texto: "#826c00",
      hover: "#ffdd38",
      suave: "#fffae0",
      sobreMarca: 10.32,
      textoCreme: 4.6,
    },
    {
      nome: "vermelho",
      entrada: "#e53935",
      marca: "#da3632",
      ajustada: true,
      sobre: "#fffdf8",
      texto: "#c6312e",
      hover: "#aa2a27",
      suave: "#fbe7e6",
      sobreMarca: 4.54,
      textoCreme: 4.85,
    },
    {
      nome: "laranja",
      entrada: "#f57c00",
      marca: "#f57c00",
      ajustada: false,
      sobre: "#1d2a2d",
      texto: "#ac5700",
      hover: "#f79938",
      suave: "#feefe0",
      sobreMarca: 5.46,
      textoCreme: 4.57,
    },
    {
      nome: "rosa",
      entrada: "#e91e63",
      marca: "#e21d60",
      ajustada: true,
      sobre: "#fffdf8",
      texto: "#cb1a56",
      hover: "#b0174b",
      suave: "#fce4ec",
      sobreMarca: 4.51,
      textoCreme: 4.93,
    },
    {
      nome: "lilás",
      entrada: "#b39ddb",
      marca: "#b39ddb",
      ajustada: false,
      sobre: "#1d2a2d",
      texto: "#766891",
      hover: "#c4b3e3",
      suave: "#f6f3fb",
      sobreMarca: 6.16,
      textoCreme: 4.53,
    },
    {
      nome: "cinza médio",
      entrada: "#777777",
      marca: "#757575",
      ajustada: true,
      sobre: "#fffdf8",
      texto: "#6c6c6c",
      hover: "#5b5b5b",
      suave: "#eeeeee",
      sobreMarca: 4.53,
      textoCreme: 4.71,
    },
    {
      nome: "preto (degenerado)",
      entrada: "#000000",
      marca: "#000000",
      ajustada: false,
      sobre: "#fffdf8",
      texto: "#000000",
      hover: "#000000",
      suave: "#e0e0e0",
      sobreMarca: 20.66,
      textoCreme: 18.83,
    },
    {
      nome: "branco (degenerado)",
      entrada: "#ffffff",
      marca: "#ffffff",
      ajustada: false,
      sobre: "#1d2a2d",
      texto: "#6e6e6e",
      hover: "#ffffff",
      suave: "#ffffff",
      sobreMarca: 14.77,
      textoCreme: 4.57,
    },
  ];

  it.each(casos)("$nome: marca, letra, texto e tons batem com a tabela", (caso) => {
    const p = derivarPaleta(cor(caso.entrada));
    expect(p.marca).toBe(caso.marca);
    expect(p.ajustada).toBe(caso.ajustada);
    expect(p.sobre).toBe(caso.sobre);
    expect(p.texto).toBe(caso.texto);
    expect(p.hover).toBe(caso.hover);
    expect(p.suave).toBe(caso.suave);
    expect(contraste(p.sobre, p.marca)).toBeCloseTo(caso.sobreMarca, 1);
    expect(contraste(p.texto, CREME)).toBeCloseTo(caso.textoCreme, 1);
  });
});

describe("A1.3b derivarPaleta: tons que a tabela não traz (terracota e petróleo, conta à mão)", () => {
  // Conta feita à mão: mistura canal a canal, arredondada, com as constantes 30, 11, 18, 40, 93 e 22.
  it("terracota: textoForte, campo, realce, fio e borda", () => {
    const p = derivarPaleta(cor("#8a6f5a"));
    expect(p.textoForte).toBe("#5a483b");
    expect(p.campo).toBe("#f7f5f3");
    expect(p.realce).toBe("#977f6b");
    expect(p.fio).toBe("#9f8976");
    expect(p.borda).toBe("#b9a899");
  });

  it("petróleo: letra secundária sobre a marca usa o maior q (22) que passa", () => {
    expect(derivarPaleta(cor("#15434d")).sobreSuave).toBe("#ccd4d2");
  });
});

describe("A1.4 derivarPaleta: propriedades (R21), em amostra", () => {
  // A varredura completa (16.777.216 cores) não entra na suíte: leva minutos. Aqui, uma cor a cada 4.099
  // (4.093 cores) mais os piores casos achados na varredura de 22/12/2026.
  const amostra: number[] = [];
  for (let n = 0; n < 16777216; n += 4099) {
    amostra.push(n);
  }
  const piores = ["#d013c6", "#fd00f0", "#5ea95e", "#6aa3e0", "#917fff"].map((c) =>
    Number.parseInt(c.slice(1), 16),
  );
  const cores = [...amostra, ...piores].map((n) => `#${n.toString(16).padStart(6, "0")}` as CorHex);

  it("letra sobre a marca, sobre o hover e letra secundária: contraste ≥ 4,5", () => {
    for (const c of cores) {
      const p = derivarPaleta(c);
      expect(contraste(p.sobre, p.marca), c).toBeGreaterThanOrEqual(4.5);
      expect(contraste(p.sobre, p.hover), c).toBeGreaterThanOrEqual(4.5);
      expect(contraste(p.sobreSuave, p.marca), c).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("texto da marca: contraste ≥ 4,5 contra os dois fundos e contra o tom suave", () => {
    for (const c of cores) {
      const p = derivarPaleta(c);
      for (const fundo of [CREME, CREME2, p.suave]) {
        expect(contraste(p.texto, fundo), c).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("A1.5 cores sugeridas e tema efetivo", () => {
  it("as oito sugestões são válidas, distintas e não precisam de ajuste", () => {
    expect(CORES_SUGERIDAS).toHaveLength(8);
    expect(new Set(CORES_SUGERIDAS.map((s) => s.cor)).size).toBe(8);
    for (const s of CORES_SUGERIDAS) {
      expect(lerCor(s.cor)).toBe(s.cor);
      expect(derivarPaleta(s.cor).ajustada, s.nome).toBe(false);
    }
  });

  it("firme sem cor não tem cor efetiva; delicado sem cor usa terracota; a escolhida vence", () => {
    const firme: Tema = { estilo: "firme", cor: null };
    const delicado: Tema = { estilo: "delicado", cor: null };
    const azul: Tema = { estilo: "firme", cor: cor("#1565c0") };
    expect(corEfetiva(firme)).toBeNull();
    expect(corEfetiva(delicado)).toBe("#8a6f5a");
    expect(corEfetiva(azul)).toBe("#1565c0");
  });
});

describe("A1.6 cssDoTema: a folha só tem as variáveis da paleta", () => {
  const CORPO = /^:root\{(--[a-z-]+:(#[0-9a-f]{6}|transparent);)+\}$/;

  it("casa com a forma fixa e traz os valores esperados", () => {
    const css = cssDoTema(cor("#8a6f5a"));
    expect(css).toMatch(CORPO);
    expect(css).toContain("--marca:#8a6f5a;");
    expect(css).toContain("--marca-texto:#806754;");
    expect(css).toContain("--marca-contorno:transparent;");
  });

  it("a letra escura de um amarelo traz o contorno escuro", () => {
    const css = cssDoTema(cor("#ffd400"));
    expect(css).toMatch(CORPO);
    expect(css).toContain("--marca-contorno:#826c00;");
  });

  it("cor fora do formato nem chega aqui: a entrada é a CorHex validada", () => {
    expect(lerCor("#ffd400;}body{")).toBeNull();
  });
});
