/**
 * Aparência da empresa (fatia A1, PR A): estilo (Firme ou Delicado) e uma cor principal. Tudo aqui é
 * função pura: o servidor deriva a paleta inteira a partir da cor escolhida pelo dono, e nenhuma
 * entrada vira CSS sem passar por `lerCor`/`lerEstilo` e pela derivação (R21).
 *
 * Por que a cor é derivada e não escolhida em lista: o dono escolhe UMA cor; o sistema calcula os
 * tons de fundo, de letra e de fio, e garante o contraste mínimo de 4,5 (WCAG AA) entre letra e fundo.
 *
 * Limite conhecido: o par letra (`sobre`) sobre `realce` NÃO é garantido (mínimo ~3,6). Hoje só o
 * `.ax-botao.vazado:hover` usa esse par, e nenhuma tela usa esse botão. Corrigir antes de usá-lo.
 */

export type Estilo = "firme" | "delicado";

/** Cor no formato `#rrggbb`, minúscula. O tipo marca que a cor já passou por `lerCor`. */
export type CorHex = string & { readonly __marca: "CorHex" };

export interface Tema {
  readonly estilo: Estilo;
  /** null = a empresa não escolheu cor: vale a cor padrão do estilo (ver `corEfetiva`). */
  readonly cor: CorHex | null;
}

export interface Paleta {
  readonly marca: CorHex;
  /** true quando a cor escolhida era clara ou média demais e foi escurecida para a letra branca caber. */
  readonly ajustada: boolean;
  readonly sobre: CorHex;
  readonly sobreSuave: CorHex;
  readonly hover: CorHex;
  readonly realce: CorHex;
  readonly fio: CorHex;
  readonly borda: CorHex;
  readonly contorno: CorHex | "transparent";
  readonly texto: CorHex;
  readonly textoForte: CorHex;
  readonly suave: CorHex;
  readonly campo: CorHex;
}

/** Contraste mínimo entre letra e fundo (WCAG AA, texto comum). */
const CONTRASTE_MINIMO = 4.5;

const CLARO = "#fffdf8" as CorHex;
const ESCURO = "#1d2a2d" as CorHex;
const BRANCO = "#ffffff" as CorHex;
const PRETO = "#000000" as CorHex;
/** Fundos de página do Firme e do Delicado: a letra da marca precisa passar nos dois. */
const FUNDOS_DE_PAGINA: readonly CorHex[] = ["#f7f2e9" as CorHex, "#f8f5f0" as CorHex];

/** Cor padrão do estilo Delicado quando a empresa não escolheu cor (terracota do visual de origem). */
const COR_PADRAO_DELICADO = "#8a6f5a" as CorHex;

/** As oito cores que a tela oferece como atalho (todas com `ajustada = false`; teste confere). */
export const CORES_SUGERIDAS: readonly { readonly nome: string; readonly cor: CorHex }[] = [
  { nome: "Petróleo", cor: "#15434d" as CorHex },
  { nome: "Terracota", cor: "#8a6f5a" as CorHex },
  { nome: "Verde", cor: "#2e7d32" as CorHex },
  { nome: "Azul", cor: "#1565c0" as CorHex },
  { nome: "Roxo", cor: "#6a1b9a" as CorHex },
  { nome: "Vinho", cor: "#ad1457" as CorHex },
  { nome: "Grafite", cor: "#37474f" as CorHex },
  { nome: "Marrom", cor: "#5d4037" as CorHex },
];

export const TEMA_PADRAO: Tema = { estilo: "firme", cor: null };

/** Aceita só `#rrggbb` (depois de tirar espaços e pôr em minúsculas). Qualquer outra coisa é null. */
export function lerCor(valor: unknown): CorHex | null {
  if (typeof valor !== "string") {
    return null;
  }
  const normalizada = valor.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(normalizada) ? (normalizada as CorHex) : null;
}

/** Aceita só os dois nomes de estilo, exatos. Nada de maiúsculas nem de espaços: o valor vem do formulário. */
export function lerEstilo(valor: unknown): Estilo | null {
  return valor === "firme" || valor === "delicado" ? valor : null;
}

function canais(cor: CorHex): [number, number, number] {
  return [1, 3, 5].map((i) => Number.parseInt(cor.slice(i, i + 2), 16)) as [number, number, number];
}

function paraHex(canaisRgb: readonly number[]): CorHex {
  return `#${canaisRgb.map((v) => v.toString(16).padStart(2, "0")).join("")}` as CorHex;
}

/** Luminância relativa, WCAG 2.x (0 = preto, 1 = branco). */
export function luminancia(cor: CorHex): number {
  const [r, g, b] = canais(cor).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Razão de contraste WCAG entre duas cores, de 1 a 21. A ordem não importa. */
export function contraste(a: CorHex, b: CorHex): number {
  const [claro, escuro] = [luminancia(a), luminancia(b)].sort((p, q) => q - p) as [number, number];
  return (claro + 0.05) / (escuro + 0.05);
}

/** Mistura `porcento`% de `b` sobre `a`, canal a canal, arredondado. 0 devolve `a`; 100 devolve `b`. */
export function misturar(a: CorHex, b: CorHex, porcento: number): CorHex {
  const cA = canais(a);
  const cB = canais(b);
  return paraHex(cA.map((v, i) => Math.round(v + (((cB[i] ?? 0) - v) * porcento) / 100)));
}

/**
 * Deriva a paleta inteira da cor escolhida. Regras e números em `docs/decisoes.md` (fatia A1).
 * Nunca lança: qualquer cor `CorHex` tem resultado.
 */
export function derivarPaleta(cor: CorHex): Paleta {
  // 1. Fundo da marca e letra sobre ele. A letra é clara ou escura, a que passar; se nenhuma passa,
  //    a cor escurece até a letra clara caber, e o dono é avisado (ajustada).
  let marca: CorHex = cor;
  let sobre: CorHex;
  let ajustada = false;
  if (contraste(CLARO, cor) >= CONTRASTE_MINIMO) {
    sobre = CLARO;
  } else if (contraste(ESCURO, cor) >= CONTRASTE_MINIMO) {
    sobre = ESCURO;
  } else {
    let p = 1;
    marca = misturar(cor, PRETO, p);
    while (contraste(CLARO, marca) < CONTRASTE_MINIMO) {
      p += 1;
      marca = misturar(cor, PRETO, p);
    }
    sobre = CLARO;
    ajustada = true;
  }

  // 2. Tons claros para fundos de campo e de realce suave.
  const suave = misturar(marca, BRANCO, 88);
  const campo = misturar(marca, BRANCO, 93);

  // 3. Letra da marca sobre a página: a mais próxima da marca que passa nos fundos e sobre `suave`.
  const piores = [...FUNDOS_DE_PAGINA, suave];
  let p = 0;
  let texto = marca;
  while (Math.min(...piores.map((f) => contraste(texto, f))) < CONTRASTE_MINIMO) {
    p += 1;
    texto = misturar(marca, PRETO, p);
  }
  const textoForte = misturar(texto, PRETO, 30);

  // 4. Estados e fios. O hover se afasta da letra, então o contraste só cresce. (realce não tem garantia:
  //    ver o limite conhecido no topo do arquivo.)
  const hover = misturar(marca, sobre === CLARO ? PRETO : BRANCO, 22);
  const realce = misturar(marca, sobre, 11);
  const fio = misturar(marca, sobre, 18);
  const borda = misturar(marca, sobre, 40);

  // 5. Letra secundária sobre a marca: a mais próxima da letra que ainda passa sobre a marca.
  let q = 22;
  let sobreSuave = misturar(sobre, marca, q);
  // q = 0 é a própria letra, que já passa por construção: o limite evita laço sem fim se algo falhar.
  while (q > 0 && contraste(sobreSuave, marca) < CONTRASTE_MINIMO) {
    q -= 1;
    sobreSuave = misturar(sobre, marca, q);
  }

  // 6. Botão de cor clara ganha contorno escuro para não sumir sobre cartão claro.
  const contorno = sobre === ESCURO ? texto : "transparent";

  return {
    marca,
    ajustada,
    sobre,
    sobreSuave,
    hover,
    realce,
    fio,
    borda,
    contorno,
    texto,
    textoForte,
    suave,
    campo,
  };
}

/** Versão do endereço `/tema/v1/`. Troca se a regra de derivação mudar. */
export const VERSAO_TEMA = "v1";

/**
 * Folha de estilo da cor: só variáveis `--marca*`, com valores já validados pela paleta. A folha é
 * função só da cor (sem empresa, sem banco), por isso é servida com cache imutável.
 */
export function cssDoTema(cor: CorHex): string {
  const p = derivarPaleta(cor);
  const pares: readonly [string, string][] = [
    ["--marca", p.marca],
    ["--marca-sobre", p.sobre],
    ["--marca-sobre-suave", p.sobreSuave],
    ["--marca-hover", p.hover],
    ["--marca-realce", p.realce],
    ["--marca-fio", p.fio],
    ["--marca-borda", p.borda],
    ["--marca-contorno", p.contorno],
    ["--marca-texto", p.texto],
    ["--marca-texto-forte", p.textoForte],
    ["--marca-suave", p.suave],
    ["--marca-campo", p.campo],
  ];
  return `:root{${pares.map(([nome, valor]) => `${nome}:${valor};`).join("")}}`;
}

/** Cor que vale para o tema: a escolhida, ou a padrão do estilo Delicado. Firme sem cor: null. */
export function corEfetiva(tema: Tema): CorHex | null {
  if (tema.cor !== null) {
    return tema.cor;
  }
  return tema.estilo === "delicado" ? COR_PADRAO_DELICADO : null;
}
