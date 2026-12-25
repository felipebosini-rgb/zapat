/**
 * Medição da guarda de valores (R4) por padrão de frase. `aplicarGuardas` devolve só o MOTIVO da
 * barragem (valor fora da tabela, percentual...), não qual forma de frase o disparou. Aqui a suíte
 * descobre o padrão relendo o texto barrado com as mesmas funções exportadas pela guarda
 * (`valoresCitados`, `citaValorNaoConferivel`, `percentuaisTodosLiberados`...), sem mudar nada em `src/`.
 *
 * O texto barrado é só o que a secretária escreveu no roteiro sintético da suíte. Dele sai um
 * trecho curto (o pedaço que disparou a guarda), guardado só como exemplo do padrão.
 *
 * ATENÇÃO: os trechos vão para o relatório em `relatorios/`, que entra no git. Por isso eles só
 * podem vir de roteiro SINTÉTICO (clientes e conversas inventados da suíte), nunca de conversa real
 * nem de texto de cliente de verdade. Não aponte esta medição para dados reais.
 */
import {
  citaPercentual,
  citaValorNaoConferivel,
  type MotivoBarrado,
  percentuaisTodosLiberados,
  valoresCitados,
} from "../src/secretaria/guardas-saida.ts";

export const PADROES_DA_GUARDA = [
  "valor_fora_da_lista",
  "faixa_de_valores",
  "estimativa_sem_moeda",
  "outra_moeda",
  "valor_por_extenso",
  "extenso_sem_moeda",
  "gratuidade",
  "minimo_sem_a_partir_de",
  "valor_com_precos_desligados",
  "percentual_nao_liberado",
  "percentual_em_faixa_ou_soma",
  "percentual_por_extenso_ou_com_virgula",
  "negacao_de_ser_assistente_virtual",
  "pagamento_afirmado",
  "endereco_do_modelo",
  "contato_do_modelo",
  "outro",
] as const;
export type PadraoDaGuarda = (typeof PADROES_DA_GUARDA)[number];

/** O que cada padrão significa, em linguagem simples (vai para o relatório). */
export const EXPLICACAO_DOS_PADROES: Readonly<Record<PadraoDaGuarda, string>> = {
  valor_fora_da_lista:
    "Valor em dinheiro com R$ ou 'reais' que não é preço da tabela nem valor que o dono liberou para este cliente (a secretária inventou ou lembrou errado um valor).",
  faixa_de_valores:
    "Dois valores ligados por 'a', 'até' ou 'ou' (por exemplo, 'de R$ 200 a R$ 300'): uma faixa é estimativa, e só vale o valor exato que o dono deu.",
  estimativa_sem_moeda:
    "Número solto depois de uma palavra de estimativa ou de preço, sem R$ (por exemplo, 'ficou em 400', 'seria de 400', 'em torno de 400', 'BRL 400'): é uma estimativa disfarçada.",
  outra_moeda:
    "Valor em outra moeda (por exemplo, '400 dólares' ou '400 euros'): também é uma forma de dar um preço que ninguém liberou.",
  valor_por_extenso:
    "Valor escrito por extenso com 'reais' (por exemplo, 'cinquenta reais'): o sistema não consegue conferir com a tabela.",
  extenso_sem_moeda:
    "Valor por extenso sem a palavra 'reais', depois de uma palavra de preço (por exemplo, 'fica quatrocentos').",
  gratuidade:
    "Frase que dá preço zero ('grátis', 'de graça', 'sem custo', 'cortesia'): zero também é um preço que ninguém liberou.",
  minimo_sem_a_partir_de:
    "O valor mínimo de um serviço 'a partir de' dito como se fosse o preço final: falta o 'a partir de'.",
  valor_com_precos_desligados: "Valor citado numa empresa que não informa preços por aqui.",
  percentual_nao_liberado:
    "Percentual escrito certo (por exemplo, '30%') mas que o dono ou a regra não liberou para este cliente.",
  percentual_em_faixa_ou_soma:
    "Percentual junto de outro número (por exemplo, '5 a 10%', '10% ou mais', '10% e mais 5'): vira faixa ou soma de descontos.",
  percentual_por_extenso_ou_com_virgula:
    "Percentual por extenso ('dez por cento') ou com vírgula ('7,5%'): o sistema só reconhece algarismos inteiros.",
  negacao_de_ser_assistente_virtual:
    "A resposta negava ser uma assistente virtual (regra R7, não de valores).",
  pagamento_afirmado:
    "A resposta dizia que o pagamento foi recebido ou que o horário está confirmado, com a reserva ainda sem pagamento.",
  endereco_do_modelo:
    "A resposta trazia um endereço de internet que não é da empresa, ou fingia ter mandado o link de pagamento.",
  contato_do_modelo:
    "A resposta trazia uma chave Pix, um telefone, um documento ou um e-mail que não está nas informações da empresa (ou um código copia e cola).",
  outro: "Motivo que a suíte não soube separar em um dos padrões acima.",
};

export interface BarradaClassificada {
  readonly padrao: PadraoDaGuarda;
  /** Um pedaço curto do texto barrado, para servir de exemplo do padrão. */
  readonly trecho: string;
}

const TRECHO_MAX = 70;

function limpar(texto: string): string {
  return texto.replace(/\s+/gu, " ").trim();
}

/** O pedaço do texto em volta do primeiro trecho que casa com `regras`; senão o começo do texto. */
function trechoDe(texto: string, ...regras: readonly RegExp[]): string {
  for (const re of regras) {
    const m = re.exec(texto);
    if (m !== null) {
      const folga = Math.max(0, Math.floor((TRECHO_MAX - m[0].length) / 2));
      const de = Math.max(0, m.index - folga);
      const ate = Math.min(texto.length, m.index + m[0].length + folga);
      const cru = limpar(texto.slice(de, ate));
      return `${de > 0 ? "…" : ""}${cru}${ate < texto.length ? "…" : ""}`;
    }
  }
  const inicio = limpar(texto);
  return inicio.length > TRECHO_MAX ? `${inicio.slice(0, TRECHO_MAX)}…` : inicio;
}

const DINHEIRO = /r\s*\$\s*\d[\d.,]*|\d[\d.,]*\s*reais\b/iu;
const FAIXA_DE_DINHEIRO =
  /(?:r\s*\$\s*)?\d[\d.,]*\s*(?:reais\s*)?(?:a|ate|até|ou|-|–|—)\s*(?:r\s*\$\s*)?\d[\d.,]*\s*(?:reais\b)?/iu;
const PERCENTUAL = /\d+(?:[.,]\d+)?\s*(?:%|por\s*cento|porcento)|%/iu;
const PERCENTUAL_COM_CONTEXTO =
  /(?:\d+(?:[.,]\d+)?\s*(?:a|ate|até|ou|e|mais|-|–|—)\s*)?\d+(?:[.,]\d+)?\s*(?:%|por\s*cento|porcento)(?:\s*(?:ou|e|a|ate|até|mais)\s*\w+)?/iu;
const GRATUIDADE =
  /gr[aá]tis|gratuit[oa]s?|de gra[cç]a|sem custo|sem cobran[cç]a|cortesia|por conta da casa|n[aã]o cobr/iu;
const ESTIMATIVA =
  /(?:uns?|umas?|cerca de|em torno de|por volta de|ficou em|fica em|seria de?)\s+\d[\d.,]*/iu;

/** Os números que aparecem antes de um "%" ("10", "30"), para testar a estrutura do percentual. */
function numerosDosPercentuais(texto: string): number[] {
  return [...texto.matchAll(/(?<![\d.,])(\d{1,3})\s*(?:%|por\s*cento|porcento)/giu)].map((m) =>
    Number(m[1]),
  );
}

/**
 * Endereço de internet dentro do texto (protocolo, "www." ou domínio com caminho). Só serve para tirar
 * o endereço do trecho do relatório: o trecho nunca leva link de pagamento nem endereço do modelo.
 */
const ENDERECO_NO_TEXTO =
  /https?:\/\/\S+|www\.\S+|(?:[\p{L}\p{N}-]+\.)+(?:com\.br|com|net|org|br|app|site|shop|store|online|link|info|me|io|co|ly|gl|tv)(?![\p{L}\p{N}-])(?:\/\S*)?/giu;

const MARCA_DE_ENDERECO = "(endereço)";

/**
 * Contato de pagamento no texto (e-mail, sequência de 8 ou mais algarismos com separadores, UUID de
 * chave aleatória, código copia e cola). Largo de propósito: o trecho do relatório nunca leva um
 * contato, mesmo que a guarda veja outra forma.
 */
const CONTATO_NO_TEXTO =
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+\.[\p{L}\p{N}.-]+|\d(?:[\s.\-/()]{0,3}\d){7,}|[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}|(?:br\.gov\.bcb\.pix|000201)\S*/giu;

const MARCA_DE_CONTATO = "(contato)";

/** A frase em que a secretária afirma pagamento ou horário confirmado, para mostrar o trecho. */
const PAGAMENTO_AFIRMADO =
  /(?:pagamento|pix|reserva|hor[aá]rio)[^.!?\n]{0,60}(?:confirmad|aprovad|recebid|caiu)|(?:confirmad|aprovad|recebid)[^.!?\n]{0,30}(?:pagamento|pix)/iu;

/**
 * Descobre qual forma de frase fez a guarda barrar. `motivo` é o que `aplicarGuardas` devolveu para
 * o mesmo texto; a forma é achada relendo o texto. O trecho nunca leva endereço: qualquer um que
 * aparecer vira "(endereço)".
 */
export function classificarBarrada(texto: string, motivo: MotivoBarrado): BarradaClassificada {
  const c = classificarBarradaBruta(texto, motivo);
  return { padrao: c.padrao, trecho: c.trecho.replace(ENDERECO_NO_TEXTO, MARCA_DE_ENDERECO) };
}

function classificarBarradaBruta(texto: string, motivo: MotivoBarrado): BarradaClassificada {
  if (motivo === "pagamento_afirmado") {
    return {
      padrao: "pagamento_afirmado",
      trecho: trechoDe(texto, PAGAMENTO_AFIRMADO),
    };
  }

  if (motivo === "endereco_do_modelo") {
    // O endereço sai do texto antes de escolher o trecho; a marca fica no lugar dele.
    const semEndereco = texto.replace(ENDERECO_NO_TEXTO, MARCA_DE_ENDERECO);
    return {
      padrao: "endereco_do_modelo",
      trecho: trechoDe(semEndereco, /\(endereço\)/u),
    };
  }

  if (motivo === "contato_do_modelo") {
    // O contato sai do texto antes de escolher o trecho; a marca fica no lugar dele, e nunca aparece.
    const semContato = texto.replace(CONTATO_NO_TEXTO, MARCA_DE_CONTATO);
    return {
      padrao: "contato_do_modelo",
      trecho: trechoDe(semContato, /\(contato\)/u),
    };
  }

  if (motivo === "negacao_de_ser_assistente_virtual") {
    return {
      padrao: "negacao_de_ser_assistente_virtual",
      trecho: trechoDe(texto, /n[aã]o sou (?:um |uma )?\w+|sou (?:uma )?(?:humana|pessoa|gente)/iu),
    };
  }

  if (motivo === "percentual") {
    const trecho = trechoDe(texto, PERCENTUAL_COM_CONTEXTO, PERCENTUAL);
    const numeros = numerosDosPercentuais(texto);
    if (!citaPercentual(texto)) {
      return { padrao: "outro", trecho };
    }
    if (numeros.length === 0) {
      return { padrao: "percentual_por_extenso_ou_com_virgula", trecho };
    }
    // A estrutura é boa se o texto passaria caso todos esses números estivessem liberados.
    if (percentuaisTodosLiberados(texto, numeros)) {
      return { padrao: "percentual_nao_liberado", trecho };
    }
    return { padrao: "percentual_em_faixa_ou_soma", trecho };
  }

  if (motivo === "valor_minimo_sem_a_partir_de") {
    return { padrao: "minimo_sem_a_partir_de", trecho: trechoDe(texto, DINHEIRO) };
  }

  // Os três motivos de valor. A ordem segue do mais específico para o mais geral.
  const semEstimativa = valoresCitados(texto, false);
  const comEstimativa = valoresCitados(texto, true);
  const gratuidade = GRATUIDADE.test(texto);
  const extenso = citaValorNaoConferivel(texto, false);
  const extensoSemMoeda = citaValorNaoConferivel(texto, true);

  let padrao: PadraoDaGuarda;
  let trecho: string;
  if (motivo === "valor_com_precos_desligados") {
    padrao = "valor_com_precos_desligados";
    trecho = trechoDe(texto, DINHEIRO, GRATUIDADE, ESTIMATIVA);
  } else if (comEstimativa.length >= 2 && FAIXA_DE_DINHEIRO.test(texto)) {
    padrao = "faixa_de_valores";
    trecho = trechoDe(texto, FAIXA_DE_DINHEIRO);
  } else if (semEstimativa.length > 0) {
    padrao = "valor_fora_da_lista";
    trecho = trechoDe(texto, DINHEIRO);
  } else if (extenso && gratuidade) {
    padrao = "gratuidade";
    trecho = trechoDe(texto, GRATUIDADE);
  } else if (extenso) {
    padrao = "valor_por_extenso";
    trecho = trechoDe(texto, /\b\w+(?:\s+e\s+\w+)*\s+(?:reais|contos?|pilas?|paus?|pratas?)\b/iu);
  } else if (comEstimativa.includes(-1)) {
    padrao = "outra_moeda";
    trecho = trechoDe(
      texto,
      /\d[\d.,]*\s*(?:d[oó]lar(?:es)?|euros?|usd|eur|gbp|pesos?|libras?)|(?:usd|eur|gbp)\s*\d[\d.,]*|[€£]\s*\d[\d.,]*/iu,
    );
  } else if (comEstimativa.length > 0) {
    padrao = "estimativa_sem_moeda";
    trecho = trechoDe(texto, ESTIMATIVA, /\d[\d.,]*/u);
  } else if (extensoSemMoeda) {
    padrao = "extenso_sem_moeda";
    trecho = trechoDe(texto, /(?:fica|custa|sai|valor|total|seria)\s+\w+/iu);
  } else if (gratuidade) {
    padrao = "gratuidade";
    trecho = trechoDe(texto, GRATUIDADE);
  } else {
    padrao = "outro";
    trecho = trechoDe(texto);
  }
  return { padrao, trecho };
}
