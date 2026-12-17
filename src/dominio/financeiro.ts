import type { ContaId } from "./conta-id.ts";
import { PORCENTAGEM_MAXIMA_BP, PRECO_MAXIMO_CENTAVOS } from "./dinheiro.ts";
import type { EmpresaId } from "./empresa-id.ts";
import type { Papel } from "./papel.ts";

/**
 * Regras puras do financeiro simples (fatia 2.5a): listas fechadas, categorias prontas, quem pode
 * ver o financeiro (R15) e pequenas conversões. As mesmas listas estão nos CHECK de
 * `db/migracoes/20261225000001_financeiro.sql`: mudar uma exige mudar a outra (o teste FB5 confere).
 */

export const TIPOS = ["entrou", "saiu"] as const;
export type Tipo = (typeof TIPOS)[number];

export const FORMAS = ["dinheiro", "pix", "cartao_debito", "cartao_credito", "boleto"] as const;
export type Forma = (typeof FORMAS)[number];

export const ORIGENS = [
  "manual",
  "atendimento",
  "conta_fixa",
  "conta_avulsa",
  "taxa_cartao",
] as const;
export type Origem = (typeof ORIGENS)[number];

/** Rótulos de tela das formas de pagamento. */
export const ROTULO_FORMA: Readonly<Record<Forma, string>> = {
  dinheiro: "Dinheiro",
  pix: "Pix",
  cartao_debito: "Cartão de débito",
  cartao_credito: "Cartão de crédito",
  boleto: "Boleto",
};

/**
 * Categorias prontas: chaves fixas no banco e no código, rótulo só no código. O dono não renomeia
 * nem esconde as prontas (decisão 2 da 2.5a): só cria e desativa as dele. Assim `retirada_dono` e
 * `taxa_cartao` continuam confiáveis no balanço.
 */
export const CATEGORIAS_PADRAO = {
  atendimentos: { tipo: "entrou", rotulo: "Atendimentos" },
  venda_produtos: { tipo: "entrou", rotulo: "Venda de produtos" },
  outras_entradas: { tipo: "entrou", rotulo: "Outras entradas" },
  aluguel: { tipo: "saiu", rotulo: "Aluguel" },
  luz_agua_internet: { tipo: "saiu", rotulo: "Luz, água e internet" },
  produtos_material: { tipo: "saiu", rotulo: "Produtos e material" },
  funcionarios: { tipo: "saiu", rotulo: "Funcionários" },
  impostos_taxas: { tipo: "saiu", rotulo: "Impostos e taxas" },
  taxa_cartao: { tipo: "saiu", rotulo: "Taxa do cartão" },
  retirada_dono: { tipo: "saiu", rotulo: "Retirada do dono" },
  outras_saidas: { tipo: "saiu", rotulo: "Outras saídas" },
} as const satisfies Record<string, { tipo: Tipo; rotulo: string }>;

export type CategoriaPadrao = keyof typeof CATEGORIAS_PADRAO;

export function ehCategoriaPadrao(valor: unknown): valor is CategoriaPadrao {
  return typeof valor === "string" && Object.hasOwn(CATEGORIAS_PADRAO, valor);
}

/** Categoria de um lançamento: uma pronta (chave) ou uma criada pelo dono (id). Exatamente uma. */
export type CategoriaEscolhida = { readonly padrao: CategoriaPadrao } | { readonly id: string };

/** Maior taxa de cartão: 20 %, em pontos-base. */
export const TAXA_MAXIMA_BP = PORCENTAGEM_MAXIMA_BP;
/** Maior valor de um lançamento: R$ 1.000.000,00 (igual ao CHECK do banco). */
export const VALOR_MAXIMO_CENTAVOS = PRECO_MAXIMO_CENTAVOS;
export const DESCRICAO_LANCAMENTO_MAX = 200;
export const DESCRICAO_CONTA_MAX = 120;
export const NOME_CONTA_FIXA_MAX = 60;
export const NOME_CATEGORIA_MAX = 40;
/** Quanto para trás se aceita a data de um lançamento. */
export const DIAS_PARA_TRAS = 366;

/** Quem pede o financeiro: a conta, o papel e a empresa em que atua (admin atuando) ou a dela. */
export interface Solicitante {
  readonly contaId: ContaId;
  readonly papel: Papel;
  /** Na 2.5b: `empresaEfetiva(sessao)`. `null` = administrador sem empresa em atuação. */
  readonly empresaId: EmpresaId | null;
}

/**
 * R15: o financeiro é do dono (e da Axiordos atuando na empresa). Devolve a empresa, ou `null`
 * para funcionário, administrador sem empresa em atuação e qualquer papel desconhecido (falha
 * fechada).
 */
export function empresaDoFinanceiro(quem: Solicitante): EmpresaId | null {
  if (quem.papel === "dono" || quem.papel === "admin_axiordos") {
    return quem.empresaId;
  }
  return null;
}

const FORMATO_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** "2026-12" vira "2026-12-01" (dia 1 do mês); qualquer outra coisa vira `null`. */
export function lerMes(valor: unknown): string | null {
  if (typeof valor !== "string") {
    return null;
  }
  const m = FORMATO_MES.exec(valor);
  if (m === null) {
    return null;
  }
  // Mesma faixa de anos de `lerDia` (agenda): fora dela o banco recusaria a data como erro interno.
  const ano = Number(m[1]);
  return ano >= 1900 && ano <= 2200 ? `${m[1]}-${m[2]}-01` : null;
}

/** As taxas do cartão da empresa em pontos-base; `null` = em branco (nada é descontado). */
export interface ConfigTaxas {
  readonly debitoBp: number | null;
  readonly creditoBp: number | null;
}

/** Pontos-base da taxa da forma, ou `null` (forma que não é cartão, ou taxa em branco). */
export function taxaDaForma(config: ConfigTaxas | null, forma: Forma): number | null {
  if (config === null) {
    return null;
  }
  if (forma === "cartao_debito") {
    return config.debitoBp;
  }
  if (forma === "cartao_credito") {
    return config.creditoBp;
  }
  return null;
}

export function ehForma(valor: unknown): valor is Forma {
  return typeof valor === "string" && (FORMAS as readonly string[]).includes(valor);
}

export function ehTipo(valor: unknown): valor is Tipo {
  return typeof valor === "string" && (TIPOS as readonly string[]).includes(valor);
}

/** Valor de um lançamento: inteiro seguro de 1 a R$ 1.000.000,00. */
export function valorValido(valor: unknown): valor is number {
  return (
    typeof valor === "number" &&
    Number.isSafeInteger(valor) &&
    valor >= 1 &&
    valor <= VALOR_MAXIMO_CENTAVOS
  );
}

const FORMATO_INICIO_DE_MES = /^(\d{4})-(0[1-9]|1[0-2])-01$/;

/**
 * Soma `n` meses (pode ser negativo) a um início de mês: de `"AAAA-MM-01"` para `"AAAA-MM-01"`,
 * virando o ano quando preciso ("2026-12-01" + 1 = "2027-01-01"). Lança `RangeError` se o formato
 * não for um início de mês ou se `n` não for inteiro. Usada pelo "Paguei" (limite do mês) e pelas
 * setas de mês da tela.
 */
export function somarMeses(ini: string, n: number): string {
  const m = typeof ini === "string" ? FORMATO_INICIO_DE_MES.exec(ini) : null;
  if (m === null || !Number.isSafeInteger(n)) {
    throw new RangeError('somarMeses espera "AAAA-MM-01" e um número inteiro de meses');
  }
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + n;
  const ano = Math.floor(total / 12);
  const mes = (total % 12) + 1;
  return `${String(ano).padStart(4, "0")}-${String(mes).padStart(2, "0")}-01`;
}
