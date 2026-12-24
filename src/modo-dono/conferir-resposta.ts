/**
 * Conferência de uma resposta guardada antes de gravar (PR A de "responda assim sempre", etapa 3a).
 *
 * Confere primeiro o texto e depois a pergunta; em cada um, nesta ordem, para na primeira recusa:
 *  1. vazia ou longa (e a leitura recusar, caractere de controle): `texto_recusado`;
 *  2. valor (número, R$, porcentagem, ou a guarda de preço): `valor`;
 *  3. contato (telefone, CPF, CNPJ, e-mail), só quando vai guardar;
 *  4. `texto_recusado`: fecho do resumo ("responda sim") e as outras recusas da guarda (R7).
 *
 * Preço na resposta (achado 2 da revisão 1): se a pergunta do cliente OU a guardada fala de preço
 * (`falaDePreco`), o texto também passa pela guarda com "custa " antes de cada número. Assim "30" como
 * resposta de "Quanto custa o corte infantil?" é recusada, como seria se o dono escrevesse "custa 30".
 * Limite conhecido: pergunta de preço com número que não é preço nem tem unidade ("Rua das Flores,
 * 200") é recusada; o dono escreve de outro jeito.
 *
 * `perguntaOriginal` é a pergunta do cliente, já decifrada, e é sempre obrigatória: a mensagem que
 * sai a cita também no "só desta vez". Ela só entra na regra de preço; não passa pelas outras
 * conferências (o cliente escreveu o que quis).
 *
 * `perguntaGuardada: null` quer dizer "só desta vez": nada será guardado, então a pergunta guardada
 * não é conferida e o contato no texto passa.
 *
 * Não importa `src/db/*`. A secretária do cliente (`src/secretaria/`) não pode importar este arquivo.
 */

import {
  lerPerguntaDaResposta,
  lerTextoDaResposta,
  RESPOSTA_PERGUNTA_MAX,
  RESPOSTA_TEXTO_MAX,
  temContato,
  textoTemValor,
} from "../dominio/respostas.ts";
import {
  aplicarGuardas,
  type MotivoBarrado,
  tirarGratuidades,
} from "../secretaria/guardas-saida.ts";
import { textoTemFechoDaResposta } from "./mudancas-conversa.ts";

export type MotivoDaResposta = "vazia" | "longa" | "valor" | "contato" | "texto_recusado";

export type ConferenciaDaResposta =
  | { ok: true; texto: string; perguntaGuardada: string | null }
  | { ok: false; campo: "texto" | "pergunta"; motivo: MotivoDaResposta; frase: string };

const FRASE_VALOR_FINAL =
  "Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles.";

// Grátis que é só gratuidade (sem outro preço na frase): o serviço de graça vai na tabela de serviços.
const FRASE_GRATUIDADE =
  "Serviço de graça também é preço, então fica na tabela de serviços. Aqui posso guardar grátis só para estacionamento, wi-fi, internet, café e água.";

const FRASE_CONTATO =
  "Não guardo telefone, documento nem e-mail numa resposta. Se for o contato do negócio, coloque nas informações do negócio.";
const FRASE_RECUSADO = "Não consigo usar esse texto. Escreva de outro jeito.";

const FRASES: Readonly<Record<Campo, Record<MotivoDaResposta, string>>> = {
  texto: {
    vazia: "Escreva a resposta.",
    longa: `A resposta passou de ${RESPOSTA_TEXTO_MAX} letras. Encurte, por favor.`,
    valor: `Isso tem um número ou uma palavra que parece preço. ${FRASE_VALOR_FINAL} Escreva a resposta sem ele.`,
    contato: FRASE_CONTATO,
    texto_recusado: FRASE_RECUSADO,
  },
  pergunta: {
    vazia: "Escreva a pergunta.",
    longa: `A pergunta passou de ${RESPOSTA_PERGUNTA_MAX} letras. Encurte, por favor.`,
    valor: `Isso tem um número ou uma palavra que parece preço. ${FRASE_VALOR_FINAL} Escreva a pergunta sem ele.`,
    contato: FRASE_CONTATO,
    texto_recusado: FRASE_RECUSADO,
  },
};

type Campo = "texto" | "pergunta";

/** `porGratuidade`: o motivo `valor` só vem de "grátis" e parecidos (frase própria, ver `FRASE_GRATUIDADE`). */
type Recusa = { ok: false; motivo: MotivoDaResposta; porGratuidade: boolean };

type Conferido = { ok: true; valor: string } | Recusa;

/** Motivos da guarda de saída que são preço (R4). Os outros (R7, negação) são texto recusado. */
const MOTIVOS_DE_PRECO: ReadonlySet<MotivoBarrado> = new Set<MotivoBarrado>([
  "valor_fora_da_tabela",
  "valor_com_precos_desligados",
  "valor_minimo_sem_a_partir_de",
  "percentual",
]);

const recusa = (motivo: MotivoDaResposta, porGratuidade = false): Recusa => ({
  ok: false,
  motivo,
  porGratuidade,
});

/**
 * O valor só vem de "grátis" ou parecidos: o texto não tem número nem extenso de preço, e sem as
 * gratuidades a guarda não barra por preço. `avaliado` é o que a guarda leu (com "custa " antes dos
 * números, quando a pergunta fala de preço).
 */
function soPelaGratuidade(canonico: string, avaliado: string): boolean {
  return (
    !textoTemValor(canonico) &&
    !motivosDaGuarda(tirarGratuidades(avaliado)).some((m) => MOTIVOS_DE_PRECO.has(m))
  );
}

/**
 * Palavras que dizem que a pergunta é sobre preço. Sem acento, minúsculas, palavra inteira. "Quanto"
 * conta, exceto quando é de tempo (`QUANTO_DE_TEMPO`): "Quanto tempo leva?" com "De 30 a 40
 * minutos" passa. As abreviações ("qto", "qnto", "qnt") e as formas de cobrar, custar e taxar contam.
 */
const PALAVRAS_DE_PRECO: ReadonlySet<string> = new Set([
  "quanto",
  "qto",
  "qnto",
  "qnt",
  "preco",
  "precos",
  "valor",
  "valores",
  "taxa",
  "taxas",
  "tarifa",
  "custa",
  "custam",
  "custar",
  "custo",
  "cobra",
  "cobram",
  "cobrar",
  "cobranca",
  "cobrado",
  "cobrada",
  "pagar",
  "mensalidade",
  "anuidade",
  "desconto",
  "diaria",
  "orcamento",
]);

/**
 * O "quanto" de tempo, sem acento e minúsculo, com as abreviações ("qto", "qnto", "qnt"): "quanto
 * tempo", "quanto dura(m)", "quanto demora(m)" e "de quanto em quanto tempo". Sai da pergunta antes
 * de procurar as palavras de preço; o resto da pergunta continua contando ("Quanto tempo leva e
 * quanto custa?" tem "custa").
 */
const QUANTO_DE_TEMPO =
  /(?<!\p{L})(?:de (?:quanto|qto|qnto|qnt)\s+em\s+(?:quanto|qto|qnto|qnt)\s+tempo|(?:quanto|qto|qnto|qnt)\s+(?:tempo|dura|duram|demora|demoram))(?!\p{L})/gu;

/** A pergunta fala de preço? Acento e maiúscula não contam; a palavra tem de ser inteira. */
function falaDePreco(pergunta: string): boolean {
  return pergunta
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(QUANTO_DE_TEMPO, " ")
    .split(/\P{L}+/u)
    .some((palavra) => PALAVRAS_DE_PRECO.has(palavra));
}

/** Número por extenso a partir de "dez" (a primeira palavra; "trinta e cinco" é "trinta"). */
const NUMERO_POR_EXTENSO =
  /(?<!\p{L})(dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|duzentas|trezentos|trezentas|quatrocentos|quatrocentas|quinhentos|quinhentas|seiscentos|seiscentas|setecentos|setecentas|oitocentos|oitocentas|novecentos|novecentas|mil)(?!\p{L})/giu;

/** Número com ponto e exatamente duas casas ("30.00"), sem algarismo logo depois (não é milhar). */
const DECIMAL_COM_PONTO = /(?<![\p{Nd}/:.,])(\p{Nd}+)\.(\p{Nd}{2})(?!\p{Nd})/gu;

/** Unidade de horário ou de duração logo depois do número ("8.30h", "2.30 minutos"). */
const UNIDADE_DE_HORARIO = /^\s*(?:h|hs|horas?|min|minutos?)(?!\p{L})/iu;

/** Artigo de horário logo antes do número ("Abrimos às 8.30"). */
const ARTIGO_DE_HORARIO = /(?<!\p{L})(?:às|as|das)\s+$/iu;

/**
 * Número com ponto e duas casas vira preço com vírgula ("30.00" vira "30,00") antes de a guarda lê-lo,
 * exceto o que parece data ("15.12": dia até 31 e mês de 01 a 12) ou horário ("8.30h", "das 8.30",
 * "2.30 minutos"). O que não é um desses continua sendo lido como antes.
 */
function decimalComoPreco(
  m: string,
  inteiro: string,
  centavos: string,
  pos: number,
  todo: string,
): string {
  const antes = todo.slice(0, pos);
  const depois = todo.slice(pos + m.length);
  const data = Number(inteiro) <= 31 && /^(?:0[1-9]|1[0-2])$/u.test(centavos);
  const horario = ARTIGO_DE_HORARIO.test(antes) || UNIDADE_DE_HORARIO.test(depois);
  return data || horario ? m : `${inteiro},${centavos}`;
}

// Algarismos que não vêm logo depois de algarismo, `/`, `:`, `.` ou `,`, e que não são a parte inteira
// de um "8.30" que sobrou com ponto (horário ou data, que não ganha "custa").
const ALGARISMOS_DE_PRECO = /(?<![\p{Nd}/:.,])\p{Nd}+(?!\p{Nd})(?!\.\p{Nd}{2}(?!\p{Nd}))/gu;

/**
 * O texto com "custa " antes de cada número: algarismos (que não vêm logo depois de algarismo, `/`,
 * `:`, `.` ou `,`) e a primeira palavra de cada número por extenso. Só serve para a guarda ler o
 * número como preço.
 */
function comCusta(texto: string): string {
  return texto
    .replace(DECIMAL_COM_PONTO, decimalComoPreco)
    .replace(ALGARISMOS_DE_PRECO, (n) => `custa ${n}`)
    .replace(NUMERO_POR_EXTENSO, (n) => `custa ${n}`);
}

/** Os motivos da guarda de saída com a conversa de orçamentos desligada e ligada. Vazio = passa. */
function motivosDaGuarda(texto: string): MotivoBarrado[] {
  return [false, true].flatMap((orcamentosLigados) => {
    const r = aplicarGuardas({
      texto,
      informarPrecos: true,
      precosCentavos: [],
      resumoDaProposta: null,
      orcamentosLigados,
    });
    return r.ok ? [] : [r.motivo];
  });
}

/**
 * Passos 2 a 4 sobre o texto já na forma canônica. `contato` só entra quando a resposta vai ser
 * guardada.
 */
function conferirConteudo(canonico: string, guardar: boolean): Conferido {
  const motivos = motivosDaGuarda(canonico);
  if (textoTemValor(canonico) || motivos.some((m) => MOTIVOS_DE_PRECO.has(m))) {
    return recusa("valor", soPelaGratuidade(canonico, canonico));
  }
  if (guardar && temContato(canonico)) {
    return recusa("contato");
  }
  if (textoTemFechoDaResposta(canonico) || motivos.length > 0) {
    return recusa("texto_recusado");
  }
  return { ok: true, valor: canonico };
}

/**
 * Passo 1 e 2 a 4 do texto da resposta. Espaços das pontas saem antes da leitura. Com preço na
 * pergunta, a guarda também lê o texto com "custa " antes de cada número (achado 2).
 */
function conferirTexto(bruto: unknown, guardar: boolean, precoNaPergunta: boolean): Conferido {
  if (typeof bruto !== "string" || bruto.trim() === "") {
    return recusa("vazia");
  }
  const aparado = bruto.trim();
  if ([...aparado].length > RESPOSTA_TEXTO_MAX) {
    return recusa("longa");
  }
  const canonico = lerTextoDaResposta(aparado);
  if (canonico === null) {
    return recusa("texto_recusado");
  }
  const lidoComCusta = comCusta(canonico);
  if (precoNaPergunta && motivosDaGuarda(lidoComCusta).some((m) => MOTIVOS_DE_PRECO.has(m))) {
    return recusa("valor", soPelaGratuidade(canonico, lidoComCusta));
  }
  return conferirConteudo(canonico, guardar);
}

/** Igual ao texto, mas a pergunta é uma linha só: quebras de linha viram espaço. */
function conferirPergunta(bruto: unknown): Conferido {
  if (typeof bruto !== "string") {
    return recusa("vazia");
  }
  const aparado = bruto.replace(/\r\n|\r|\n/gu, " ").trim();
  if (aparado === "") {
    return recusa("vazia");
  }
  if ([...aparado].length > RESPOSTA_PERGUNTA_MAX) {
    return recusa("longa");
  }
  const canonico = lerPerguntaDaResposta(aparado);
  if (canonico === null) {
    return recusa("texto_recusado");
  }
  return conferirConteudo(canonico, true);
}

/** A frase da recusa: a de gratuidade quando o motivo `valor` vem só de "grátis" (texto e pergunta). */
function fraseDaRecusa(campo: Campo, r: Recusa): string {
  if (r.motivo === "valor" && r.porGratuidade) {
    return FRASE_GRATUIDADE;
  }
  return FRASES[campo][r.motivo];
}

export function conferirResposta(e: {
  texto: unknown;
  perguntaOriginal: string;
  perguntaGuardada: unknown | null;
}): ConferenciaDaResposta {
  const guardar = e.perguntaGuardada !== null;
  const precoNaPergunta =
    falaDePreco(e.perguntaOriginal) ||
    (typeof e.perguntaGuardada === "string" && falaDePreco(e.perguntaGuardada));

  const texto = conferirTexto(e.texto, guardar, precoNaPergunta);
  if (!texto.ok) {
    return {
      ok: false,
      campo: "texto",
      motivo: texto.motivo,
      frase: fraseDaRecusa("texto", texto),
    };
  }

  if (!guardar) {
    return { ok: true, texto: texto.valor, perguntaGuardada: null };
  }

  const pergunta = conferirPergunta(e.perguntaGuardada);
  if (!pergunta.ok) {
    return {
      ok: false,
      campo: "pergunta",
      motivo: pergunta.motivo,
      frase: fraseDaRecusa("pergunta", pergunta),
    };
  }
  return { ok: true, texto: texto.valor, perguntaGuardada: pergunta.valor };
}
