/**
 * Orçamentos e descontos (fatia 2.1a): limites, listas fechadas e as contas de dinheiro, tudo puro
 * (sem banco e sem modelo). Os limites de tamanho são iguais aos `CHECK` de
 * `db/migracoes/20261226000001_orcamentos.sql`.
 *
 * Dinheiro: centavos inteiros (R13), conta do desconto em `BigInt`, nenhum ponto flutuante.
 */
import { lerTextoObrigatorio } from "./agenda.ts";
import { formatarReais, PRECO_MAXIMO_CENTAVOS } from "./dinheiro.ts";
import type { Tom } from "./secretaria.ts";

// ---------------------------------------------------------------------------------------------
// Listas fechadas (iguais aos `CHECK` do banco)
// ---------------------------------------------------------------------------------------------

export const TIPOS_PRECO = ["fixo", "a_partir_de", "sob_orcamento"] as const;
export type TipoPreco = (typeof TIPOS_PRECO)[number];

export const ORIGENS_ORCAMENTO = ["pedido", "desconto"] as const;
export type OrigemOrcamento = (typeof ORIGENS_ORCAMENTO)[number];

export const ESTADOS_ORCAMENTO = [
  "esperando_dono",
  "enviado",
  "aceito",
  "recusado",
  "vencido",
  "cancelado",
] as const;
export type EstadoOrcamento = (typeof ESTADOS_ORCAMENTO)[number];

/** O que o cliente pode responder a um orçamento enviado. */
export const RESPOSTAS_ORCAMENTO = ["aceito", "recusado"] as const;
export type RespostaOrcamento = (typeof RESPOSTAS_ORCAMENTO)[number];

export const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp"] as const;
export type TipoFoto = (typeof TIPOS_FOTO)[number];

// ---------------------------------------------------------------------------------------------
// Limites
// ---------------------------------------------------------------------------------------------

/** Descrição do pedido, em caracteres (o `CHECK` aceita 3 bytes por caractere). */
export const DESCRICAO_ORCAMENTO_MAX = 1000;
/** Resposta a uma pergunta do orçamento, em caracteres. */
export const RESPOSTA_ORCAMENTO_MAX = 500;
/** Pergunta do orçamento, em caracteres. */
export const PERGUNTA_ORCAMENTO_MAX = 200;
/** Perguntas por serviço (igual ao `CHECK servicos_perguntas_orcamento_forma`). */
export const PERGUNTAS_POR_SERVICO_MAX = 5;
/** Bytes UTF-8 de todas as perguntas de um serviço somadas (igual ao `CHECK servicos_perguntas_orcamento_forma`). */
export const PERGUNTAS_MAX_BYTES = 3000;
/** Motivo escrito pelo dono ao "não vou orçar" ou cancelar, em caracteres. */
export const MOTIVO_CANCELAMENTO_MAX = 300;
/** Foto: até 5 MB, até 5 por conversa, guardada 12 meses. */
export const FOTO_TAMANHO_MAX_BYTES = 5_242_880;
export const FOTOS_POR_CONVERSA_MAX = 5;
export const FOTO_VALIDADE_MESES = 12;
/** Orçamentos esperando o dono por telefone; acima disso a secretária chama o dono. */
export const LIMITE_ESPERANDO_POR_TELEFONE = 3;
/** Validade em dias inteiros, no fuso da empresa. */
export const VALIDADE_DIAS_MIN = 1;
export const VALIDADE_DIAS_MAX = 90;
export const VALIDADE_DIAS_PADRAO = 7;
/** Maior valor aceito: R$ 1.000.000,00 (igual ao `CHECK orcamentos_valor_valido`). */
export const VALOR_ORCAMENTO_MAX_CENTAVOS = PRECO_MAXIMO_CENTAVOS;

// ---------------------------------------------------------------------------------------------
// Leitura de entradas (nunca confiar: o modelo e o formulário mandam texto e números soltos)
// ---------------------------------------------------------------------------------------------

/** Inteiro de 1 a 100 (percentual pedido pelo cliente). `null` se não for. */
export function lerPercentual(valor: unknown): number | null {
  return typeof valor === "number" && Number.isInteger(valor) && valor >= 1 && valor <= 100
    ? valor
    : null;
}

/** Desconto máximo de 0 a 100 (da empresa ou do serviço). `null` se não for. */
export function lerDescontoMaximo(valor: unknown): number | null {
  return typeof valor === "number" && Number.isInteger(valor) && valor >= 0 && valor <= 100
    ? valor
    : null;
}

/** Validade em dias inteiros (1 a 90). `null` se não for. */
export function lerValidadeDias(valor: unknown): number | null {
  return typeof valor === "number" &&
    Number.isInteger(valor) &&
    valor >= VALIDADE_DIAS_MIN &&
    valor <= VALIDADE_DIAS_MAX
    ? valor
    : null;
}

/** Valor em centavos de 0 a R$ 1.000.000,00, inteiro. `null` se não for. */
export function lerValorCentavos(valor: unknown): number | null {
  return typeof valor === "number" &&
    Number.isSafeInteger(valor) &&
    valor >= 0 &&
    valor <= VALOR_ORCAMENTO_MAX_CENTAVOS
    ? valor
    : null;
}

/** Limite que exige o dono: `null` = sem limite; senão de 0 a R$ 1.000.000,00. `undefined` = inválido. */
export function lerLimiteDono(valor: unknown): number | null | undefined {
  if (valor === null) {
    return null;
  }
  return lerValorCentavos(valor) ?? undefined;
}

/** Descrição do pedido: 1 a 1.000 letras, sem caractere de controle (quebra de linha vale). */
export function lerDescricao(valor: unknown): string | null {
  return lerTextoObrigatorio(valor, DESCRICAO_ORCAMENTO_MAX, true);
}

/** Resposta a uma pergunta: 1 a 500 letras, sem caractere de controle. */
export function lerRespostaDaPergunta(valor: unknown): string | null {
  return lerTextoObrigatorio(valor, RESPOSTA_ORCAMENTO_MAX, true);
}

/** Motivo do dono: opcional (vazio vira `null`), até 300 letras; `undefined` = inválido. */
export function lerMotivoCancelamento(valor: unknown): string | null | undefined {
  if (valor === null || valor === undefined) {
    return null;
  }
  if (typeof valor !== "string") {
    return undefined;
  }
  if (valor.trim() === "") {
    return null;
  }
  return lerTextoObrigatorio(valor, MOTIVO_CANCELAMENTO_MAX, true) ?? undefined;
}

/**
 * Perguntas do serviço: até 5, cada uma com 1 a 200 letras, sem espaço nas pontas e sem caractere
 * de controle; vazias são descartadas. `null` = inválido (mais de 5, ou uma pergunta longa demais
 * ou com caractere de controle).
 */
export function lerPerguntas(valor: unknown): string[] | null {
  if (!Array.isArray(valor)) {
    return null;
  }
  const saida: string[] = [];
  for (const item of valor) {
    if (typeof item === "string" && item.trim() === "") {
      continue;
    }
    const pergunta = lerTextoObrigatorio(item, PERGUNTA_ORCAMENTO_MAX);
    if (pergunta === null) {
      return null;
    }
    saida.push(pergunta);
  }
  return saida.length <= PERGUNTAS_POR_SERVICO_MAX ? saida : null;
}

// ---------------------------------------------------------------------------------------------
// A conta do desconto (R4, R13, R18)
// ---------------------------------------------------------------------------------------------

export interface ContaDoDesconto {
  /** O que o cliente deixa de pagar: `piso(preço × percentual / 100)`. */
  readonly descontoCentavos: number;
  /** O que o cliente paga: `preço − desconto`. */
  readonly valorCentavos: number;
}

/**
 * `desconto = piso(preço × percentual / 100)` e `valor = preço − desconto`, em `BigInt` e só com
 * inteiros. O piso arredonda a favor do negócio: o cliente nunca ganha um centavo além do máximo
 * (R$ 49,99 com 7 % dá desconto de R$ 3,49 e valor de R$ 46,50). É a mesma conta do
 * `CHECK orcamentos_desconto_coerente`. Entrada fora da faixa: `RangeError` (falhar fechado).
 */
export function contaDoDesconto(precoCentavos: number, percentual: number): ContaDoDesconto {
  if (
    !Number.isSafeInteger(precoCentavos) ||
    precoCentavos < 0 ||
    precoCentavos > VALOR_ORCAMENTO_MAX_CENTAVOS
  ) {
    throw new RangeError("preço fora da faixa");
  }
  if (!Number.isInteger(percentual) || percentual < 0 || percentual > 100) {
    throw new RangeError("percentual deve ser um inteiro de 0 a 100");
  }
  const desconto = (BigInt(precoCentavos) * BigInt(percentual)) / 100n;
  return {
    descontoCentavos: Number(desconto),
    valorCentavos: Number(BigInt(precoCentavos) - desconto),
  };
}

/** Desconto máximo efetivo de um serviço: o do serviço, senão o da empresa, senão 0. */
export function descontoMaximoEfetivo(
  doServico: number | null | undefined,
  daEmpresa: number | null | undefined,
): number {
  return doServico ?? daEmpresa ?? 0;
}

/**
 * Um desconto com este percentual e este valor precisa do dono? Sim se passa do máximo efetivo, ou
 * se o valor com desconto passa do limite (mesmo dentro do máximo), ou se o desconto zera o preço
 * (valor 0 ou menos: a secretária nunca oferece de graça, decisão 7 da fatia 2.1c). Preço de tabela
 * sem desconto nunca passa por aqui.
 */
export function descontoPrecisaDoDono(
  percentual: number,
  valorCentavos: number,
  maximoEfetivo: number,
  limiteDonoCentavos: number | null,
): boolean {
  return (
    valorCentavos <= 0 ||
    percentual > maximoEfetivo ||
    (limiteDonoCentavos !== null && valorCentavos > limiteDonoCentavos)
  );
}

// ---------------------------------------------------------------------------------------------
// Tipo de imagem pelo conteúdo (nunca pelo nome nem pelo cabeçalho do navegador)
// ---------------------------------------------------------------------------------------------

const ASSINATURA_JPEG = [0xff, 0xd8, 0xff] as const;
const ASSINATURA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function comecaCom(bytes: Uint8Array, assinatura: readonly number[], desde = 0): boolean {
  return (
    bytes.length >= desde + assinatura.length && assinatura.every((b, i) => bytes[desde + i] === b)
  );
}

/**
 * JPEG começa com `FF D8 FF`; PNG com `89 50 4E 47 0D 0A 1A 0A`; WebP com `RIFF`, 4 bytes de
 * tamanho e `WEBP`. Qualquer outra coisa (inclusive imagem de outro formato): `null`.
 */
export function tipoDeImagem(bytes: Uint8Array): TipoFoto | null {
  if (comecaCom(bytes, ASSINATURA_JPEG)) {
    return "image/jpeg";
  }
  if (comecaCom(bytes, ASSINATURA_PNG)) {
    return "image/png";
  }
  if (comecaCom(bytes, [0x52, 0x49, 0x46, 0x46]) && comecaCom(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

export type ResultadoFoto =
  | { readonly ok: true; readonly tipoMime: TipoFoto }
  | { readonly ok: false; readonly motivo: "vazia" | "grande" | "tipo_invalido" };

/** A foto cabe no limite e é uma imagem de verdade (pelo conteúdo)? */
export function conferirFoto(bytes: Uint8Array): ResultadoFoto {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return { ok: false, motivo: "vazia" };
  }
  if (bytes.length > FOTO_TAMANHO_MAX_BYTES) {
    return { ok: false, motivo: "grande" };
  }
  const tipoMime = tipoDeImagem(bytes);
  return tipoMime === null ? { ok: false, motivo: "tipo_invalido" } : { ok: true, tipoMime };
}

// ---------------------------------------------------------------------------------------------
// Textos fixos ao cliente (por tom; o Felipe revisa no PR C, como a mensagem fixa da 1.5a)
// ---------------------------------------------------------------------------------------------

/** A mensagem que o cliente recebe quando o dono aprova o valor. `ate` é "DD/MM". */
export function textoValorAprovado(
  tom: Tom,
  dados: { readonly servico: string | null; readonly valorCentavos: number; readonly ate: string },
): string {
  const valor = formatarReais(dados.valorCentavos);
  // Pedido especial (sem serviço): "do seu pedido", em vez de "do seu orçamento de seu pedido".
  const item = dados.servico === null ? "seu pedido" : `seu orçamento de ${dados.servico}`;
  return tom === "formal"
    ? `Olá. O responsável informou o valor do ${item}: ${valor}, válido até ${dados.ate}. Deseja confirmar?`
    : `Oi! O responsável passou o valor do ${item}: ${valor}, válido até ${dados.ate}. Quer fechar?`;
}

/** A mensagem que o cliente recebe quando o dono decide não orçar. */
export function textoNaoOrcar(tom: Tom): string {
  return tom === "formal"
    ? "Olá. O responsável analisou o seu pedido de orçamento e, por aqui, não poderá atendê-lo. Posso ajudar em mais alguma coisa?"
    : "Oi! O responsável analisou o seu pedido de orçamento e, por aqui, não vai conseguir fazer. Posso ajudar com mais alguma coisa?";
}

/** Para a lista e o resumo: o preço de tabela dito do jeito do tipo de preço. */
export function rotuloDoPreco(tipo: TipoPreco, precoCentavos: number): string | null {
  if (tipo === "fixo") {
    return formatarReais(precoCentavos);
  }
  if (tipo === "a_partir_de") {
    return `a partir de ${formatarReais(precoCentavos)}`;
  }
  return null;
}

/** Só serviço de preço fixo acima de zero cobra ao reservar (o CHECK do banco diz o mesmo). */
export function podeCobrarAoReservar(tipo: TipoPreco, precoCentavos: number): boolean {
  return tipo === "fixo" && precoCentavos > 0;
}

// ---------------------------------------------------------------------------------------------
// "A partir de": como a secretária pode dizer o valor mínimo de um serviço (PR B, guarda da R4)
// ---------------------------------------------------------------------------------------------

/**
 * As expressões que, logo antes de um valor, mostram que ele é um MÍNIMO e não o preço final.
 * Sem acento e em minúsculas (o texto já chega assim à guarda). A lista é ajustável aqui: uma forma
 * rara de dizer "a partir de" custa uma reescrita e, depois de duas barragens, a chamada ao dono.
 */
export const EXPRESSOES_A_PARTIR_DE = [
  "a partir de",
  "apartir de",
  "partir de",
  "a partir dos",
  "no minimo",
  "minimo de",
  "pelo menos",
  "desde",
] as const;

/** Quantas palavras, antes do valor, a guarda olha. */
const PALAVRAS_ANTES_DO_MINIMO = 3;

/**
 * O trecho `antes` (já sem acento, em minúsculas e sem o "R$" que cola no número) termina, nas últimas
 * 3 palavras, numa das expressões de mínimo? Só olha palavras: pontuação e espaços não contam.
 */
export function terminaEmAPartirDe(antes: string): boolean {
  const palavras = (antes.match(/[a-z0-9]+/gu) ?? []).slice(-PALAVRAS_ANTES_DO_MINIMO);
  if (palavras.length === 0) {
    return false;
  }
  const fim = ` ${palavras.join(" ")}`;
  return EXPRESSOES_A_PARTIR_DE.some((e) => fim.endsWith(` ${e}`));
}
