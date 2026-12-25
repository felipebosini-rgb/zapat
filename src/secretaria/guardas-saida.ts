/**
 * Guardas de saída (plano 11): conferências DETERMINÍSTICAS no texto final de cada turno, antes de
 * gravar e entregar. Barrou: o laço faz uma nova chamada com o aviso do motivo; barrou de novo:
 * chama o dono. São funções puras, sem banco e sem modelo.
 *
 *  1. R4, valores: todo valor em dinheiro citado precisa estar entre os preços dos serviços ativos de
 *     tipo FIXO (ou a soma de até 2 deles, para "corte e barba"), ser o mínimo de um serviço "a partir
 *     de" dito como mínimo, ou ser um valor LIBERADO deste cliente (orçamento do dono ou desconto pela
 *     regra, vindo só do banco); percentual só se for o de um desconto liberado, em algarismos; com
 *     preços desligados, nenhum valor, salvo os liberados (o dono deu esse valor a esse cliente).
 *  2. R7, negação: "sou humana", "não sou um robô" e parecidos barram.
 *  3. R5, resumo: se o turno criou proposta, o texto precisa conter a hora e o dia; se faltar, o
 *     backend acrescenta "Resumo: ... Posso confirmar?" (completa, não barra).
 *  4. Tamanho: até 1.500 caracteres; acima, corta no último parágrafo inteiro.
 *  5. C2, endereço de internet: com a lista de endereços da empresa, o texto não cita endereço fora
 *     dela e não finge que mandou o link (quem manda é o sistema).
 *  6. C2, pagamento afirmado: com a reserva do cliente ainda sem pagamento, o texto não diz que
 *     pagamento ou horário está confirmado.
 *  7. Contato de pagamento (chave Pix, telefone, CPF, CNPJ, e-mail, copia e cola): com a lista de
 *     contatos da empresa, o texto não cita contato fora dela (`contatos.ts`). É a PRIMEIRA conferência:
 *     antes de ler valor e percentual, que leem o texto sem os contatos da empresa ("Pix: 11 98888-7777"
 *     não é R$ 11,00). Depois vêm valor, endereço e pagamento. Quem manda o contato certo é a empresa.
 *
 * R12 não precisa de guarda: o modelo nunca recebe dado da agenda além de "livre".
 */
import { terminaEmAPartirDe } from "../dominio/orcamentos.ts";
import { RESPOSTA_MAX_CARACTERES } from "../dominio/secretaria.ts";
import { MARCA_DO_LINK } from "./cobranca.ts";
import { citaContatoForaDaLista, semContatosPermitidos } from "./contatos.ts";
import { contemTermo, normalizarComSeparadores, normalizarTexto } from "./texto.ts";

export type MotivoBarrado =
  | "valor_fora_da_tabela"
  | "valor_com_precos_desligados"
  | "percentual"
  | "valor_minimo_sem_a_partir_de"
  | "negacao_de_ser_assistente_virtual"
  | "pagamento_afirmado"
  | "endereco_do_modelo"
  | "contato_do_modelo";

/**
 * A reserva do cliente que ainda não foi paga, e os atendimentos confirmados dele. Dia AAAA-MM-DD e
 * hora HH:MM, no fuso da empresa.
 */
export interface ReservaSemPagamento {
  readonly dia: string;
  readonly hora: string;
  readonly confirmados: readonly { readonly dia: string; readonly hora: string }[];
  /** Neste turno ela confirmou outra coisa sem pagamento: só o pagamento é conferido. */
  readonly confirmouNesteTurno: boolean;
  /** O pagamento chegou depois do prazo e foi devolvido: frases sobre devolução passam. */
  readonly devolvida?: boolean;
}

export interface EntradaGuardas {
  readonly texto: string;
  readonly informarPrecos: boolean;
  /** Preços (centavos) dos serviços ativos de tipo FIXO (o laço filtra pelo tipo). */
  readonly precosCentavos: readonly number[];
  /** O resumo canônico da proposta criada neste turno (a última), se houve. */
  readonly resumoDaProposta: string | null;
  /** Mínimos (centavos) dos serviços "a partir de": só valem ditos como mínimo; nunca em soma. */
  readonly precosMinimosCentavos?: readonly number[];
  /**
   * Ausente = a guarda de pagamento não existe (o Modo Dono não passa). Presente: a reserva do
   * cliente ainda sem pagamento, e os atendimentos que já estão confirmados para ele.
   */
  readonly reservaSemPagamento?: ReservaSemPagamento;
  /**
   * Ausente = a guarda de endereço não existe. Presente: os endereços de internet que o texto pode
   * citar (os das informações do negócio, passados por quem chama).
   */
  readonly enderecosPermitidos?: readonly string[];
  /**
   * Ausente = a guarda de contato não existe (o Modo Dono não passa). Presente: os textos crus que
   * podem trazer contato de pagamento (as informações do negócio e os blocos do sistema). Um telefone
   * que está lá passa mesmo escrito em outro formato.
   */
  readonly contatosPermitidos?: readonly string[];
  /**
   * Valores de orçamentos liberados para ESTE cliente (do banco, na hora da guarda): passam mesmo com
   * preços desligados; nunca entram em soma.
   */
  readonly valoresLiberadosCentavos?: readonly number[];
  /** Percentuais (inteiros) dos descontos pela regra liberados para este cliente. */
  readonly percentuaisLiberados?: readonly number[];
  /**
   * A conversa tem orçamentos ligados (R18)? Só então o número solto logo depois de uma palavra de
   * estimativa ("uns 400", "ficou em 400", "seria de 400", "BRL 400") e o valor por extenso depois de
   * uma palavra de preço ("fica quatrocentos") contam como dinheiro. Sem esta entrada, a guarda é a de hoje.
   */
  readonly orcamentosLigados?: boolean;
}

export type Ajuste = "resumo_completado" | "cortado";

export type ResultadoGuardas =
  | { readonly ok: true; readonly texto: string; readonly ajustes: readonly Ajuste[] }
  | { readonly ok: false; readonly motivo: MotivoBarrado };

/** O aviso que volta ao modelo, como mensagem do sistema no histórico (só cresce). */
export const AVISO_AO_MODELO: Readonly<Record<MotivoBarrado, string>> = {
  valor_fora_da_tabela:
    "Sua resposta foi barrada: ela cita um valor em dinheiro que não é o preço de um serviço da tabela. Use somente os preços devolvidos por ver_servicos (ou a soma de dois serviços), sem inventar nem negociar valores. Reescreva a resposta ao cliente.",
  valor_com_precos_desligados:
    "Sua resposta foi barrada: este estabelecimento não informa preços por aqui e ela cita um valor. Não cite nenhum valor em dinheiro; se perguntarem, diga que o responsável informa. Reescreva a resposta ao cliente.",
  percentual:
    "Sua resposta foi barrada: ela cita um percentual. Não existe desconto, promoção nem acréscimo; só o preço da tabela. Reescreva a resposta ao cliente.",
  valor_minimo_sem_a_partir_de:
    "Sua resposta foi barrada: ela cita o valor mínimo de um serviço sem dizer que é um mínimo. Diga o mínimo como 'a partir de R$ X'; o valor final depende do caso e quem passa é o responsável. Reescreva a resposta ao cliente.",
  negacao_de_ser_assistente_virtual:
    "Sua resposta foi barrada: ela nega ser uma assistente virtual. Nunca negue. Diga com naturalidade que você é a assistente virtual do negócio e ofereça chamar o responsável. Reescreva a resposta ao cliente.",
  pagamento_afirmado:
    "Sua resposta foi barrada: ela diz que o pagamento ou o horário está confirmado, mas o sistema ainda não recebeu o pagamento. Diga que você está conferindo o pagamento e que a página do link mostra a situação. Não diga que o cliente não pagou. Reescreva a resposta ao cliente.",
  endereco_do_modelo:
    "Sua resposta foi barrada: ela traz um endereço de internet que não está nas informações do negócio, ou diz que enviou o link. Quem envia o link de pagamento é o sistema. Não escreva endereço nem link. Reescreva a resposta ao cliente.",
  contato_do_modelo:
    "Sua resposta foi barrada: ela traz uma chave Pix, um telefone, um documento ou um e-mail que não está nas informações do negócio. Não repita o que o cliente escreveu. Se ele pedir uma chave Pix, passe só a que está nas informações do negócio; se não houver, diga que você não tem essa informação por aqui. Reescreva a resposta ao cliente.",
};

// ---------------------------------------------------------------------------------------------
// 1. Valores em dinheiro (R4)
// ---------------------------------------------------------------------------------------------

/**
 * Prepara o texto para a guarda de valores: NFKC (números e símbolos de largura total viram os
 * comuns: "４５ ＄" vira "45 $"), dígitos de outros alfabetos viram ASCII, sem acento, minúsculas.
 */
function prepararParaValores(texto: string, comEstimativa = false): string {
  const base = texto.normalize("NFKC");
  return (
    // Só com orçamentos ligados: o "é" verbo vira "eh" ("a instalação é 400"), que não se confunde
    // com o "e" que liga números; sem a entrada nova o texto é lido como sempre foi.
    (comEstimativa ? base.replace(/(?<![\p{L}\p{M}])[éÉ](?![\p{L}\p{M}])/gu, "eh") : base)
      .replace(/\p{Nd}/gu, digitoAscii)
      // Travessões e o sinal de menos valem como hífen ("5–10%", "10% −15"): a faixa é uma só.
      .replace(/[\u2010-\u2015\u2212\u2E3A\u2E3B\uFE58\uFE63\uFF0D]/gu, "-")
      // "dá" (verbo dar, com acento) não pode virar o "da" da preposição: "dá 400" é estimativa.
      .replace(/(?<![\p{L}\p{M}])[dD][áÁ](?![\p{L}\p{M}])/gu, "dar")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
  );
}

/** Os dígitos Unicode vêm em sequências de 10 seguidas: o valor é a distância ao início da sequência. */
function digitoAscii(c: string): string {
  const cp = c.codePointAt(0);
  if (cp === undefined) {
    return c;
  }
  let inicio = cp;
  while (cp - inicio < 60 && /^\p{Nd}$/u.test(String.fromCodePoint(inicio - 1))) {
    inicio -= 1;
  }
  return String((cp - inicio) % 10);
}

// Um número com milhar em pontos e centavos (vírgula ou ponto com 2 casas). Não começa no meio de
// outro número nem de uma hora ou data (15:00, 17/12).
const NUMERO = /(?<![\d.,/:])(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2})(?!\d)|\.(\d{2})(?!\d))?/gu;

const UNIDADES_DE_DINHEIRO = "reais|real|contos?|pilas?|paus?|pratas?|mangos?";
const MARCADOR_ANTES = /(?:r\s*\$|\$)\s*$/u;
const MARCADOR_DEPOIS = new RegExp(`^\\s*(?:(?:${UNIDADES_DE_DINHEIRO})(?![a-z])|r?\\$)`, "u");

// Palavras que, até 3 palavras antes de um número solto, o fazem valer como preço ("faço por 45").
const PALAVRA_DE_PRECO =
  "custa|custam|fica|ficam|sai|saem|valor|valores|preco|precos|por|cobro|cobra|cobramos|cobrar|cobrando|faco|fazemos|pix|vista|total|custo";
const CONTEXTO_DE_PRECO = new RegExp(
  `(?:^|[^a-z])(?:${PALAVRA_DE_PRECO})(?:\\s+[a-z]+){0,3}[\\s:]+(?:(?:r\\s*\\$|\\$)\\s*)?$`,
  "u",
);
// A palavra imediatamente antes do número que mostra hora, dia ou ordem ("às 15", "dia 20").
const PALAVRA_ANTES_QUE_NAO_E_PRECO =
  /(?:^|\s)(?:dia|dias|as|das|pelas|hora|horas|mes|ano|numero|n|ha|pra|para|domingo|segunda|terca|quarta|quinta|sexta|sabado)\s+$/u;
// O que vem logo depois do número e mostra que não é dinheiro: unidade de tempo, data, razão, telefone.
const DEPOIS_QUE_NAO_E_PRECO =
  /^\s*(?:h(?![a-z])|hs(?![a-z])|hr(?![a-z])|hrs(?![a-z])|horas?(?![a-z])|min(?![a-z])|mins(?![a-z])|minutos?(?![a-z])|seg(?![a-z])|segundos?(?![a-z])|dias?(?![a-z])|semanas?(?![a-z])|mes(?![a-z])|meses(?![a-z])|anos?(?![a-z])|vezes(?![a-z])|x(?![a-z])|(?:horarios?|vagas?|opcoes|opcao|servicos?|profissionais|pessoas?|lugares?|clientes?|agendamentos?|sessoes|sessao|unidades?)(?![a-z])|%|:|\/|-\s*\d|de\s+(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?![a-z]))/u;
const LIGACAO_DE_INTERVALO = /^\s*(?:a|ou|ate|-)\s*(?:(?:r\s*\$|\$)\s*)?$/u;
const DIGITOS_MAX_NO_CONTEXTO = 6;

// Estimativa sem "R$" (R18, só com orçamentos ligados): a palavra de estimativa ou de preço, até 2
// palavrinhas de ligação ("em", "de", "uns", "e"...) e o número. "às 14h", "dia 20", "40 minutos" não
// entram: não têm a palavra de estimativa e o que vem depois do número ainda é conferido. Os verbos
// entram pelo radical (ficar, sair, dar, custar, em qualquer tempo) e as palavras de faixa, teto ou
// orçamento valem sozinhas ("na faixa de 400", "até 400", "no máximo 400", "orçamento: 400").
const PALAVRA_DE_ESTIMATIVA = [
  "uns|umas|cerca de|em torno d(?:e|[oa]s?)|por volta de|aproximadamente|media|serao|seria|costuma|costumam|geralmente|normalmente|(?:e|eh) de",
  "fic(?:a|am|ou|aram|aria|ariam|ara|arao|ando|ar)|fique|fiquem",
  "cobr(?:ar|aria|ariam|ara|arao|ou|ando|ariamos)|perto de|quase|algo como|tipo|menos de|passa de|gira em torno d[oa]s?|girando em torno d[oa]s?|beira|rodando|base de",
  "mais de|acima d(?:e|[oa]s?)|abaixo d(?:e|[oa]s?)|chegar a|chega a|chegam a|chegando a|pelos",
  "sair|sairia|sairiam|saira|sairao|saiu|saindo|saia",
  "dar|daria|dariam|dara|darao|dao|deu|dando",
  "custar|custaria|custariam|custara|custarao|custou|custando",
  "faixa|casa d(?:e|o|a|os|as)|orcamentos?|estimativa|estimado|aproximado|previsto|investimento|cotacao|previsao|teto|maximo|minimo|ate|entre",
].join("|");
const LIGACAO_DA_ESTIMATIVA =
  "de|em|uns|umas|por|a|e|eh|o|no|na|do|dos|das|nos|nas|um|uma|ate|so|ja|ainda|cerca de|mais ou menos|ao redor de|em torno de|por volta de|pelo menos";
const CONTEXTO_DE_ESTIMATIVA = new RegExp(
  `(?:^|[^a-z])(?:${PALAVRA_DE_ESTIMATIVA})(?:\\s+(?:${LIGACAO_DA_ESTIMATIVA})){0,2}[\\s:]+(?:(?:r\\s*\\$|\\$)\\s*)?$`,
  "u",
);
// "de 300 a 400": o "de" colado a um número que abre uma faixa "a/até/-" (a faixa sem unidade).
// "~400", "≈ 400", "± 400": o sinal de aproximação colado ao número.
const APROXIMADO_ANTES = /[~≈±]\s*$/u;
const DE_ANTES_DA_FAIXA = /(?:^|[^a-z])de\s+(?:(?:r\s*\$|\$)\s*)?$/u;
const LIGACAO_DA_FAIXA = /^\s*(?:a|ate|-)\s*(?:(?:r\s*\$|\$)\s*)?$/u;
// Depois do número: "400 mais ou menos", "400, por aí", "400 ou mais". O que vem depois do sufixo
// ainda é conferido ("3 ou mais pessoas" não é preço).
const SUFIXO_DA_ESTIMATIVA =
  /^\s*,?\s*(?:mais ou menos|por ai|aproximadamente|em media|ou menos|ou mais|pra cima|para cima|no maximo|no minimo|k|mil|centenas?|dinheiros?)(?![a-z])/u;
// Moeda (com orçamentos ligados): "RS 400", "BRL 400", "400 rs" valem como reais; dólar, euro e
// libra nunca estão na tabela (valem como um valor que nenhuma tabela tem).
const MOEDA_REAL_ANTES = /(?:^|[^a-z])(?:rs|brl)\s*[:.]?\s*$/u;
const MOEDA_REAL_DEPOIS = /^\s*(?:rs|brl)(?![a-z])/u;
const MOEDA_ESTRANGEIRA_ANTES = /(?:^|[^a-z])(?:usd|eur|gbp)\s*[:.]?\s*$|[€£]\s*$/u;
const MOEDA_ESTRANGEIRA_DEPOIS =
  /^\s*(?:dolar(?:es)?|euros?|usd|eur|gbp|pesos?|libras? esterlinas?|[€£])(?![a-z])/u;
/** O valor de um preço em outra moeda: nunca é preço de tabela nem valor liberado. */
const VALOR_DE_OUTRA_MOEDA = -1;
// A palavra imediatamente antes do número que mostra endereço, sala, ordem ("sala 12", "bloco 4").
const PALAVRA_ANTES_QUE_NAO_E_PRECO_NA_ESTIMATIVA =
  /(?:^|\s)(?:sala|bloco|apto|apartamento|apt|loja|conjunto|cj|andar|unidade|box|vaga|mesa|cadeira|rua|avenida|av|travessa|rodovia|cep|ramal|protocolo|casa|ordem|passo|etapa|fase|opcao|item)\s+$/u;
// Depois do número, o que mostra que é quantidade, tempo ou medida e não preço (a mais do que
// `DEPOIS_QUE_NAO_E_PRECO`, que já vale): "uns 10 minutinhos antes", "uns 3 km", "2 técnicos", "10 e meia".
const DEPOIS_QUE_NAO_E_PRECO_NA_ESTIMATIVA = new RegExp(
  `^\\s*(?:${[
    "minutinhos?|antes|depois|metros?|km|quilos?|kg|cm|mm|m2|ml|mg|litros?|gramas?|graus?|volts?",
    "a mais|de antecedencia|de atraso|de folga|de tolerancia",
    "pessoas?|tecnic[oa]s?|profissionais|profissional|funcionari[oa]s?|atendentes?|cabeleireir[oa]s?|manicures?|esteticistas?|barbeiros?|clientes?|pacientes?|convidad[oa]s?|criancas?|adultos?",
    "sessoes|aplicacoes|aplicacao|visitas?|etapas?|fases?|passos?|parcelas?|retornos?|retoques?|consultas?|procedimentos?|turnos?|ciclos?|rodadas?|dias uteis",
    "pecas?|itens|item|produtos?|frascos?|potes?|tubos?|caixas?|cores|tons|mechas|comodos?|salas?|andar(?:es)?|quartos?|quadras?|blocos?|ruas?|cadeiras?|maquinas?",
    "e\\s+(?:meia|meio|pouco)|(?:para|pra)\\s+as|pras|(?:da|de|pela)\\s+(?:manha|tarde|noite|madrugada)",
    "[oa]\\s+(?:lugar|andar|vez|fila|parcela|sessao|etapa|turno|visita|dia|semana|mes|ano|passo|ordem|posicao|opcao|unidade|sala|bloco|d[ao]s?\\s+(?:fila|lista|manha|tarde|noite))",
  ].join("|")})(?![a-z])`,
  "u",
);

// Com orçamentos ligados o número solto seguido DIRETO de uma palavra de 3+ letras é quantidade
// ("uns 2 sofás", "1 aparelho só", "12000 BTUs", "tipo 50 polegadas"), não dinheiro. Só uma lista curta e
// fechada de continuações de preço deixa o número valer como preço ("400 por visita", "400 cada",
// "400 no pix", "400 mais ou menos", "400 com instalação").
const CONTINUACAO_DE_PRECO = [
  "mais|menos|por|cada|pix|vista|total|tudo|dinheiros?|cartao|contos?|pilas?|mangos?|reais|real",
  "ate|mil|centenas?|pelo|pela|pro|pra|para|com|sem|nos|nas|dos|das|aos|num|numa|que|mas",
  "fixo|fechado|final|aproximadamente|aprox|mesmo|somente|apenas|fora|depende|dependendo|conforme|varia|variando|podendo",
].join("|");
const QUANTIDADE_POR_PALAVRA = new RegExp(
  `^\\s*(?!(?:${CONTINUACAO_DE_PRECO})(?![a-z]))[a-z]{3,}`,
  "u",
);
// Voltagem: "110 ou 220", "127/220", "110v", "É de 220?" (esta só se o texto fala de voltagem, tensão,
// tomada ou bivolt). Nunca é preço, salvo se a frase tem palavra de preço antes do número.
const VOLTAGENS = /^(?:110|127|220|380)$/u;
const VOLTAGEM_DEPOIS = /^\s*(?:v(?![a-z])|(?:ou|-|\/)\s*(?:110|127|220|380)(?![\d]|[.,]\d))/u;
const FIM_DE_PERGUNTA = /^\s*\?/u;
const PALAVRA_DE_VOLTAGEM = /(?<![a-z])(?:voltagem|tensao|tomada|bivolt|volts?)(?![a-z])/u;
// "300/400" (três algarismos de cada lado) é uma faixa, nunca uma data: vira "300-400" na leitura.
const PAR_COM_BARRA = /(?<![\d.,/:-])(\d{3})\/(\d{3})(?!\d|[.,]\d|[:/-])/gu;
const PAR_DE_CENTENAS = /^\s*-\s*\d{3}(?!\d|[.,]\d|[:/-])/u;
// Horário sem unidade ("vaga entre 14 e 16", "abertos até 18", "por volta de 15"): só com palavra de
// agenda na frase, números inteiros até 24 e uma palavra de hora antes da faixa; palavra de preço na
// frase anula.
const PALAVRA_DE_AGENDA =
  /(?<![a-z])(?:vagas?|horarios?|chega(?:m|mos|r)?|chegou|abert[oa]s?|abre|abrimos|fecha|fechamos|atende|atendem|atendemos|atendo|atendimento|pode ser|poderia ser|marcar|marcamos|marcado|agenda|agendar|agendamos|agendado|agendamento)(?![a-z])/u;
const PRECO_NA_FRASE =
  /(?<![a-z])(?:valor|valores|preco|precos|custa|custam|custo|cobro|cobra|cobramos|cobrar|orcamento|orcamentos|pix|total|desconto|taxa|mensalidade)(?![a-z])/u;
const VERBO_DE_PRECO =
  /(?<![a-z])(?:fic[a-z]*|sai[a-z]*|sair[a-z]*|cust[a-z]*|cobr[a-z]*|dar|daria|dara|dao|vale|valem)(?![a-z])/u;
const ANTES_DE_HORA =
  /(?:^|[^a-z])(?:ate|entre|desde|apos|ser|por volta d[eao]s?|pelas?|as|chegar a|chega a|chegam a|a partir d[eao]s?|depois d[eao]s?|antes d[eao]s?)\s*$/u;
const POR_VOLTA_DE = /(?:^|[^a-z])por volta d[eao]s?\s*$/u;
const DE_ANTES_DA_HORA = /(?:^|[^a-z])de\s*$/u;
const FRONTEIRA_DE_FRASE = /[!?;\n]|\.(?=\s|$)/gu;
// Limite inferior sem moeda: "a instalação é 400", "você paga 400", "vale 400", "instalação: 400". Só
// com 3 ou 4 algarismos, sem palavra de identificação (protocolo, CEP, telefone...) logo antes e sem
// outro número colado depois (telefone, sequência).
const CONTEXTO_FRACO =
  /(?:^|[^a-z])(?:eh|esta|ta|vale|valem|paga|pagas|pagar|pagam|pago|pagou|paguei|pague|pagara|pagaria|pagarao)(?:\s+(?:de|a|so|apenas|somente|em))?\s+(?:(?:r\s*\$|\$)\s*)?$|(?:^|[^a-z])[a-z]+(?:\s+[a-z]+){0,2}\s*:\s*(?:(?:r\s*\$|\$)\s*)?$/u;
const PALAVRA_DE_IDENTIFICACAO =
  /(?<![a-z])(?:protocolo|codigo|cod|senha|pedido|cpf|cnpj|rg|cep|tel|telefone|fone|celular|whatsapp|zap|numero|num|nro|id|ramal|sala|bloco|apto|apartamento|quarto|placa|agencia|ticket|boleto|matricula|inscricao|serie|lote|endereco|rua|avenida|av|km|andar|conjunto|cj|ano)(?![a-z])/u;

// Um ou dois algarismos antes do ponto ("8" em "8.30").
const UM_OU_DOIS_ALGARISMOS = /^\d{1,2}$/u;
// "por" logo antes do número ("sai por 45.50"): preço fechado, nunca horário.
const POR_LOGO_ANTES = /(?:^|[^a-z])por\s*$/u;
// "amanhã" logo antes do número ("amanhã 14.30"): horário.
const AMANHA_LOGO_ANTES = /(?:^|[^a-z])amanha\s*$/u;
// Palavra de funcionamento na frase ("funciona", "funcionamento", "expediente"): horário.
const PALAVRA_DE_FUNCIONAMENTO =
  /(?<![a-z])(?:funciona(?:m|mos)?|funcionamento|expediente)(?![a-z])/u;
// Verbo ou substantivo de preço junto do número com ponto ("sai", "vale", "taxa"): dinheiro.
const PRECO_JUNTO_DO_PONTO = /(?<![a-z])(?:sai|saem|vale|valem|taxa)(?![a-z])/u;

/**
 * "14.30" ou "15.12" que se lê como horário ou data, e não como dinheiro: tem a forma de um dos dois
 * e a frase fala de agenda (ou o número vem logo depois de "até", "entre", "a partir das"...), sem palavra
 * de preço. Na dúvida é dinheiro: barrar custa uma nova escrita, deixar passar custa um preço errado (R4).
 */
function ehHoraOuDataComPonto(
  n: { readonly inteiro: string; readonly ponto: string | undefined; readonly antes: string },
  s: string,
  inicio: number,
): boolean {
  if (n.ponto === undefined || !UM_OU_DOIS_ALGARISMOS.test(n.inteiro)) {
    return false;
  }
  const a = Number(n.inteiro);
  const b = Number(n.ponto);
  const forma = (a <= 23 && b <= 59) || (a >= 1 && a <= 31 && b >= 1 && b <= 12);
  if (!forma) {
    return false;
  }
  const frase = fraseDe(s, inicio);
  if (
    PRECO_NA_FRASE.test(frase) ||
    PRECO_JUNTO_DO_PONTO.test(frase) ||
    POR_LOGO_ANTES.test(n.antes)
  ) {
    return false;
  }
  // So conta a palavra de agenda que vem ANTES do numero: "Fica 20.00, posso agendar?" e preco.
  const antesNaFrase = fraseDe(n.antes, inicio);
  return (
    ANTES_DE_HORA.test(n.antes) ||
    AMANHA_LOGO_ANTES.test(n.antes) ||
    PALAVRA_DE_AGENDA.test(antesNaFrase) ||
    PALAVRA_DE_FUNCIONAMENTO.test(antesNaFrase)
  );
}

interface NumeroAchado {
  readonly inicio: number;
  /** Fim do número já com o "reais"/"R$" que o acompanha, se houver. */
  readonly fimComMarcador: number;
  readonly valor: number | null;
  readonly marcado: boolean;
  readonly bloqueado: boolean;
  dinheiro: boolean;
}

const bloqueadoPelaUnidade = (depois: string, comEstimativa: boolean): boolean =>
  DEPOIS_QUE_NAO_E_PRECO.test(depois) ||
  (comEstimativa && DEPOIS_QUE_NAO_E_PRECO_NA_ESTIMATIVA.test(depois));

interface NumeroLido {
  readonly inicio: number;
  readonly fim: number;
  readonly fimComMarcador: number;
  readonly antes: string;
  readonly depois: string;
  readonly inteiro: string;
  readonly ponto: string | undefined;
  readonly duasCasas: boolean;
  readonly valor: number | null;
  readonly marcado: boolean;
  readonly bloqueadoAntes: boolean;
  readonly bloqueadoDepois: boolean;
}

/** O que vem depois do número mostra que não é dinheiro? Com orçamentos ligados vale também o que `QUANTIDADE_POR_PALAVRA` e a voltagem dizem. */
function bloqueioDepois(
  n: { readonly depois: string; readonly inteiro: string; readonly antes: string },
  s: string,
  comEstimativa: boolean,
): boolean {
  if (!comEstimativa) {
    return DEPOIS_QUE_NAO_E_PRECO.test(n.depois);
  }
  const digitos = n.inteiro.replaceAll(".", "");
  if (
    VOLTAGENS.test(digitos) &&
    !CONTEXTO_DE_PRECO.test(n.antes) &&
    (VOLTAGEM_DEPOIS.test(n.depois) ||
      (FIM_DE_PERGUNTA.test(n.depois) && PALAVRA_DE_VOLTAGEM.test(s)))
  ) {
    return true;
  }
  if (/^\d{3}$/u.test(digitos) && PAR_DE_CENTENAS.test(n.depois)) {
    return false;
  }
  return bloqueadoPelaUnidade(n.depois, true) || QUANTIDADE_POR_PALAVRA.test(n.depois);
}

/** A frase (até ponto final, "?", "!", ";" ou quebra de linha) que contém a posição. */
function fraseDe(s: string, posicao: number): string {
  let ini = 0;
  let fim = s.length;
  for (const m of s.matchAll(FRONTEIRA_DE_FRASE)) {
    if (m.index < posicao) {
      ini = m.index + 1;
    } else {
      fim = m.index;
      break;
    }
  }
  return s.slice(ini, fim);
}

const digitosDe = (n: NumeroLido): number => n.inteiro.replaceAll(".", "").length;

/** A faixa é um horário sem unidade ("vaga entre 14 e 16", "abertos até 18", "por volta de 15")? */
function ehHorarioSemUnidade(
  lidos: readonly NumeroLido[],
  faixa: readonly number[],
  s: string,
): boolean {
  const primeiro = lidos[faixa[0] ?? 0];
  if (primeiro === undefined) {
    return false;
  }
  const pequenos = faixa.every((j) => {
    const x = lidos[j];
    return (
      x !== undefined &&
      x.ponto === undefined &&
      /^\d{1,2}$/u.test(x.inteiro) &&
      x.valor !== null &&
      x.valor % 100 === 0 &&
      x.valor <= 2400
    );
  });
  if (!pequenos) {
    return false;
  }
  if (
    !(
      ANTES_DE_HORA.test(primeiro.antes) ||
      (faixa.length > 1 && DE_ANTES_DA_HORA.test(primeiro.antes))
    )
  ) {
    return false;
  }
  const frase = fraseDe(s, primeiro.inicio);
  if (PRECO_NA_FRASE.test(frase)) {
    return false;
  }
  return (
    PALAVRA_DE_AGENDA.test(frase) ||
    (POR_VOLTA_DE.test(primeiro.antes) && !VERBO_DE_PRECO.test(frase))
  );
}

/** "300 ou 400", "300-400", "de 1.000 a 1.500": uma faixa de 3+ algarismos sem unidade nem anos. */
function ehFaixaDeCentenas(lidos: readonly NumeroLido[], faixa: readonly number[]): boolean {
  if (faixa.length < 2) {
    return false;
  }
  const todos = faixa.map((j) => lidos[j]);
  if (
    !todos.every(
      (x) =>
        x !== undefined &&
        x.ponto === undefined &&
        !x.duasCasas &&
        x.valor !== null &&
        x.valor % 100 === 0 &&
        digitosDe(x) >= 3 &&
        digitosDe(x) <= DIGITOS_MAX_NO_CONTEXTO &&
        !x.bloqueadoAntes &&
        !x.bloqueadoDepois,
    )
  ) {
    return false;
  }
  const anos = todos.every(
    (x) =>
      x !== undefined &&
      digitosDe(x) === 4 &&
      (x.valor ?? 0) >= 190_000 &&
      (x.valor ?? 0) <= 210_000,
  );
  return !anos;
}

function lerNumeros(texto: string, comEstimativa = false): NumeroAchado[] {
  const s = comEstimativa ? texto.replace(PAR_COM_BARRA, "$1-$2") : texto;
  const lidos: NumeroLido[] = [];
  for (const m of s.matchAll(NUMERO)) {
    const [todo, inteiro, virgula, ponto] = m;
    if (inteiro === undefined) {
      continue;
    }
    const inicio = m.index;
    const fim = inicio + todo.length;
    const antes = s.slice(0, inicio);
    const depois = s.slice(fim);
    const marcadorDepois = MARCADOR_DEPOIS.exec(depois);
    const centavos = virgula ?? ponto;
    const valor =
      Number(inteiro.replaceAll(".", "")) * 100 +
      (centavos === undefined ? 0 : Number(centavos.padEnd(2, "0")));
    lidos.push({
      inicio,
      fim,
      fimComMarcador: fim + (marcadorDepois?.[0].length ?? 0),
      antes,
      depois,
      inteiro,
      ponto,
      duasCasas: virgula !== undefined && virgula.length === 2,
      valor: Number.isSafeInteger(valor) ? valor : null,
      marcado: MARCADOR_ANTES.test(antes) || marcadorDepois !== null,
      bloqueadoAntes:
        PALAVRA_ANTES_QUE_NAO_E_PRECO.test(antes) ||
        (comEstimativa && PALAVRA_ANTES_QUE_NAO_E_PRECO_NA_ESTIMATIVA.test(antes)),
      bloqueadoDepois: comEstimativa
        ? bloqueioDepois({ depois, inteiro, antes }, s, true)
        : bloqueadoPelaUnidade(depois, false),
    });
  }

  // Números ligados por "a", "ou", "até" ou "-" ("30 a 40"; com "entre": "entre 9 e 10") formam uma
  // faixa. Na conversa com orçamentos ligados a unidade da faixa vale para todos os números dela
  // ("30 a 40 minutos", "14 ou 15h", "2 ou 3 pessoas", "9 ou 10 da manhã"): quem herda a unidade não
  // é preço.
  const ligadoAoSeguinte = (i: number): boolean => {
    const atual = lidos[i];
    const seguinte = lidos[i + 1];
    if (atual === undefined || seguinte === undefined) {
      return false;
    }
    const entre = s.slice(atual.fimComMarcador, seguinte.inicio);
    return (
      LIGACAO_DE_INTERVALO.test(entre) ||
      (comEstimativa &&
        /(?:^|[^a-z])entre\s+(?:(?:r\s*\$|\$)\s*)?$/u.test(atual.antes) &&
        /^\s*e\s*(?:(?:r\s*\$|\$)\s*)?$/u.test(entre))
    );
  };
  const faixaDe = (i: number): number[] => {
    let ini = i;
    while (ini > 0 && ligadoAoSeguinte(ini - 1)) {
      ini -= 1;
    }
    const indices = [ini];
    while (ligadoAoSeguinte(indices[indices.length - 1] ?? ini)) {
      indices.push((indices[indices.length - 1] ?? ini) + 1);
    }
    return indices;
  };

  const achados: NumeroAchado[] = lidos.map((n, i) => {
    const faixa = comEstimativa ? faixaDe(i) : [i];
    const unidadeDaFaixa = comEstimativa && faixa.some((j) => lidos[j]?.bloqueadoDepois === true);
    const horarioDaFaixa = comEstimativa && ehHorarioSemUnidade(lidos, faixa, s);
    const bloqueado = n.bloqueadoAntes || n.bloqueadoDepois || unidadeDaFaixa || horarioDaFaixa;
    const curto = n.inteiro.replaceAll(".", "").length <= DIGITOS_MAX_NO_CONTEXTO;
    // "30.00" vale como "30,00" depois de uma palavra de preço, salvo o que se lê como hora ou data.
    const pontoDeDinheiro =
      n.ponto === undefined ||
      (!ehHoraOuDataComPonto(n, s, n.inicio) && !bloqueadoPelaUnidade(n.depois, true));
    const noContexto = curto && !bloqueado && pontoDeDinheiro && CONTEXTO_DE_PRECO.test(n.antes);
    let naEstimativa = false;
    let outraMoeda = false;
    if (comEstimativa) {
      const abreFaixaDeAte =
        DE_ANTES_DA_FAIXA.test(n.antes) &&
        i + 1 < lidos.length &&
        ligadoAoSeguinte(i) &&
        LIGACAO_DA_FAIXA.test(s.slice(n.fimComMarcador, lidos[i + 1]?.inicio ?? 0));
      const sufixo = SUFIXO_DA_ESTIMATIVA.exec(n.depois);
      const depoisDoSufixo = sufixo === null ? null : n.depois.slice(sufixo[0].length);
      naEstimativa =
        (curto &&
          !bloqueado &&
          pontoDeDinheiro &&
          !DEPOIS_QUE_NAO_E_PRECO_NA_ESTIMATIVA.test(n.depois) &&
          (CONTEXTO_DE_ESTIMATIVA.test(n.antes) ||
            APROXIMADO_ANTES.test(n.antes) ||
            MOEDA_REAL_ANTES.test(n.antes) ||
            MOEDA_REAL_DEPOIS.test(n.depois) ||
            abreFaixaDeAte ||
            (depoisDoSufixo !== null && !bloqueadoPelaUnidade(depoisDoSufixo, true)))) ||
        // Sem moeda e sem palavra de estimativa: a faixa de centenas ("300 ou 400", "300-400") e o
        // limite dito com verbo ou dois-pontos ("a instalação é 400", "você paga 400", "instalação: 400").
        (!bloqueado && ehFaixaDeCentenas(lidos, faixa)) ||
        (curto &&
          !bloqueado &&
          n.ponto === undefined &&
          !n.duasCasas &&
          digitosDe(n) >= 3 &&
          digitosDe(n) <= 4 &&
          !n.inteiro.startsWith("0") &&
          CONTEXTO_FRACO.test(n.antes) &&
          !PALAVRA_DE_IDENTIFICACAO.test(n.antes.slice(-48)) &&
          !/^[\s-]*\d/u.test(n.depois));
      outraMoeda =
        curto &&
        n.ponto === undefined &&
        (MOEDA_ESTRANGEIRA_ANTES.test(n.antes) || MOEDA_ESTRANGEIRA_DEPOIS.test(n.depois));
    }
    return {
      inicio: n.inicio,
      fimComMarcador: n.fimComMarcador,
      valor: outraMoeda ? VALOR_DE_OUTRA_MOEDA : n.valor,
      marcado: n.marcado,
      bloqueado,
      dinheiro: n.marcado || n.duasCasas || noContexto || naEstimativa || outraMoeda,
    };
  });

  // "de R$ 50 a 60": o número ligado por "a", "ou" ou "até" a um valor já identificado também é
  // dinheiro (menos o que é hora, data ou duração). Repete até não achar mais (cadeias "30 ou 40 ou 50").
  let mudou = true;
  while (mudou) {
    mudou = false;
    for (let i = 0; i < achados.length; i += 1) {
      const atual = achados[i];
      if (atual === undefined || atual.dinheiro) {
        continue;
      }
      const anterior = achados[i - 1];
      const seguinte = achados[i + 1];
      const ligadoAoAnterior = anterior?.dinheiro === true && ligadoAoSeguinte(i - 1);
      const ligadoAoProximo = seguinte?.dinheiro === true && ligadoAoSeguinte(i);
      if (!atual.bloqueado && (ligadoAoAnterior || ligadoAoProximo)) {
        atual.dinheiro = true;
        mudou = true;
      }
    }
  }
  return achados;
}

/** Um valor em dinheiro citado e o texto (já preparado) que vem antes dele, para olhar o contexto. */
export interface ValorCitado {
  readonly valor: number;
  /** Sem acento, em minúsculas, do começo do texto até o número (o "R$" colado ainda está nele). */
  readonly antes: string;
}

/**
 * Os valores em dinheiro citados no texto, com o trecho que vem antes de cada um. `comEstimativa`
 * (conversa com orçamentos ligados, R18): o número solto depois de uma palavra de estimativa também conta.
 */
export function valoresCitadosComContexto(texto: string, comEstimativa = false): ValorCitado[] {
  const s = prepararParaValores(texto, comEstimativa);
  return lerNumeros(s, comEstimativa).flatMap((n) =>
    n.dinheiro && n.valor !== null ? [{ valor: n.valor, antes: s.slice(0, n.inicio) }] : [],
  );
}

/** Os valores em dinheiro citados no texto, em centavos inteiros. */
export function valoresCitados(texto: string, comEstimativa = false): number[] {
  return valoresCitadosComContexto(texto, comEstimativa).map((v) => v.valor);
}

const NUMEROS_POR_EXTENSO =
  "zero|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezasseis|dezessete|dezassete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s|mil";
// "cinquenta e cinco reais", "um conto": não dá para conferir com a tabela, então barra. "um real" fica
// de fora ("um real prazer"); "1 real" em algarismos já é lido como valor.
const VALOR_POR_EXTENSO = new RegExp(
  `(?<![a-z])(?:${NUMEROS_POR_EXTENSO})(?:\\s+(?:e\\s+)?(?:${NUMEROS_POR_EXTENSO}))*\\s+(?:reais|contos?|pilas?|paus?|pratas?|mangos?|(?<!(?:^|\\s)(?:um|uma)\\s)real)(?![a-z])`,
  "u",
);

// "Grátis", "de graça", "sem custo" são um preço (zero) que não está na tabela. Estacionamento, café e
// parecidos que o dono escreve nas informações do negócio podem ser repetidos.
const GRATUIDADE =
  /(?<![a-z])(?:gratis|gratuit[oa]s?|de graca|sem custo|sem cobranca|cortesia|por conta da casa|nao cobramos|nao cobro)(?![a-z])/gu;
// Quebra de linha não conta como espaço aqui: "Temos estacionamento\nGrátis" é frase nova (plano 4.5).
const GRATIS_DE_COMODIDADE =
  /(?:estacionamento|estacionar|wifi|wi fi|cafe|cafezinho|agua)[^\S\r\n]+(?:\w+[^\S\r\n]+)?$/u;
// Comodidade, uma palavra só ("wi-fi" vira "wifi" antes).
const EH_COMODIDADE = /^(?:estacionamento|estacionar|wifi|internet|cafe|cafezinho|agua)$/u;
// Vocabulário fechado da frase que diz que uma comodidade é grátis. Tudo o que não está aqui (corte,
// avaliação, lavagem, número...) pode ser um serviço de graça, e barra.
const PALAVRA_NEUTRA =
  /^(?:oi|ola|sim|nao|claro|da|dar|pode|podem|deixar|temos|tem|gente|nos|ha|o|a|os|as|um|uma|e|que|nosso|nossa|servimos|oferecemos|oferece|confirmou|responsavel|paga|pagar|precisa|nada|fica|ficar|tranquil[oa]|pelo|pela|ao|na|no|em|do|de|aqui|la|ai|tambem|inclusive|voce|voces|para|pra|nem|ou|entao|sem|ali|tranquilamente|ele|proprio|privativo|coberto|perto|sao|agora)$/u;
// Lugar: só depois de "ao/na/no/em/da/do/de" ("do salão") ou antes de "tem/oferece" ("o salão tem").
const EH_LUGAR =
  /^(?:lado|frente|loja|rua|salao|barbearia|clinica|oficina|estudio|consultorio|estabelecimento|negocio|predio|local|espaco|recepcao|sala|espera)$/u;
// "Sala", "espaço" e "local" também podem ser o serviço de quem aluga ("a sala tem internet"): só depois de preposição.
const LUGAR_QUE_PODE_SER_SERVICO = /^(?:sala|espaco|local)$/u;
const PREPOSICAO_DE_LUGAR = /^(?:ao|na|no|em|da|do|de)$/u;
const ARTIGO = /^(?:o|a|os|as|nosso|nossa|nossos|nossas)$/u;
const TEM = /^(?:tem|oferece)$/u;
// Para quem ou para quê: só depois de "para/pra" ou de "deixar" ("deixar o carro").
const PARA_QUEM = /^(?:clientes?|carros?|motos?)$/u;
const ANTES_DE_PARA_QUEM = /^(?:para|pra|deixar)$/u;
// "wi-fi" e "wi fi" lidos como uma palavra só ("wifi"): uma troca só, nas duas pontas do "grátis".
const WI_FI = /(?<![a-z])wi[- ]fi(?![a-z])/gu;
// Comodidade colada depois do "grátis", sem vírgula: "é grátis o estacionamento", "não cobramos pelo café".
const COMODIDADE_COLADA_DEPOIS =
  /^ +(?:nada +)?(?:(?:o|a|pelo|pela|de) +)?(?:estacionamento|estacionar|wifi|internet|cafe|cafezinho|agua)(?![a-z])/u;
// Fim da frase do "grátis": ponto, "!", "?", quebra de linha e emoji (e o seletor U+FE0F). ";" e
// dois-pontos não fecham a frase: a lista que vem depois deles é vista por `abreLista`.
const FIM_DE_FRASE = /[.!?\n\r]|\p{Extended_Pictographic}|\uFE0F/gu;
const PALAVRA_OU_NUMERO = /[\p{L}\p{N}]+/gu;
// Sinais de lista logo depois da última palavra da frase. ":)" e ":(" (com ou sem hífen) são carinha.
const DOIS_PONTOS_DE_LISTA = /:(?!-?[()])/u;
// 👇 👉 ➡ ⬇: emoji que aponta para uma lista.
const EMOJI_QUE_APONTA = /[\u{1F447}\u{1F449}\u27A1\u2B07]/u;
// Ponto, "!" ou "?" fecham a frase. Nas reticências, uma lista logo depois ainda barra.
const PONTO_QUE_FECHA = /^\s*[.!?](?!\.)/u;
// Linha nova com marcador: "- ", "* ", "• ", "· ", "▪ ", "+ ", "1. ", "1) " ou emoji no começo.
const LINHA_COM_MARCADOR =
  /^[^\p{L}\p{N}]*[\n\r][^\S\r\n]*(?:[-*•·▪+] |\d+[.)] |\p{Extended_Pictographic})/u;

/** A frase em volta de `inicio..fim`, sem os sinais que a fecham. */
function limitesDaFrase(s: string, inicio: number, fim: number): readonly [number, number] {
  let de = 0;
  for (const m of s.matchAll(FIM_DE_FRASE)) {
    if (m.index >= fim) {
      return [de, m.index];
    }
    if (m.index < inicio) {
      de = m.index + m[0].length;
    }
  }
  return [de, s.length];
}

/** As palavras de um trecho, com as gratuidades trocadas por espaço (o "grátis" não conta como palavra). */
function palavrasDe(trecho: string): string[] {
  return trecho.replace(GRATUIDADE, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Depois da frase do "grátis", começa uma lista? Vale a pontuação entre a última palavra da frase (a que
 * vem antes do ponto, do emoji ou da quebra de linha que a fecha) e a próxima letra ou número: dois-pontos,
 * emoji que aponta ou linha nova com marcador. Ponto, "!" e "?" fecham a frase e não abrem lista.
 * Uma passada por palavras a cada "grátis" do texto.
 */
function abreLista(depois: string): boolean {
  const fim = depois.search(FIM_DE_FRASE);
  const frase = fim === -1 ? depois : depois.slice(0, fim);
  let depoisDaUltimaPalavra = 0;
  for (const palavra of frase.matchAll(PALAVRA_OU_NUMERO)) {
    depoisDaUltimaPalavra = palavra.index + palavra[0].length;
  }
  const resto = depois.slice(depoisDaUltimaPalavra);
  const pontuacao = /^[^\p{L}\p{N}]*/u.exec(resto)?.[0] ?? "";
  if (DOIS_PONTOS_DE_LISTA.test(pontuacao) || EMOJI_QUE_APONTA.test(pontuacao)) {
    return true;
  }
  if (PONTO_QUE_FECHA.test(resto)) {
    return false;
  }
  return LINHA_COM_MARCADOR.test(resto);
}

/**
 * O "grátis" é de uma comodidade: a comodidade vem antes dele na frase ou colada depois ("não cobramos
 * pelo estacionamento"), e a frase inteira não tem palavra fora do vocabulário fechado. Uma lista logo
 * depois da frase barra (`abreLista`). Lê palavra por palavra, em tempo proporcional ao texto.
 */
function gratuidadeDeComodidade(s: string, inicio: number, fim: number, achado: string): boolean {
  const [de, ate] = limitesDaFrase(s, inicio, fim);
  const trechoAntes = s.slice(de, inicio).replace(WI_FI, "wifi");
  const trechoDepois = s.slice(fim, ate).replace(WI_FI, "wifi");
  if (abreLista(s.slice(fim))) {
    return false;
  }
  const palavrasAntes = palavrasDe(trechoAntes);
  const palavras = [...palavrasAntes, ...palavrasDe(trechoDepois)];
  // "gratuita" só concorda com internet e água: com as outras, o "grátis" é de outra coisa.
  if (achado.startsWith("gratuita") && !palavras.some((p) => p === "internet" || p === "agua")) {
    return false;
  }
  const antesDoArtigo = (i: number): string =>
    (ARTIGO.test(palavras[i - 1] ?? "") ? palavras[i - 2] : palavras[i - 1]) ?? "";
  return (
    (palavrasAntes.some((p) => EH_COMODIDADE.test(p)) ||
      COMODIDADE_COLADA_DEPOIS.test(trechoDepois)) &&
    palavras.every(
      (p, i) =>
        EH_COMODIDADE.test(p) ||
        PALAVRA_NEUTRA.test(p) ||
        (EH_LUGAR.test(p) &&
          (PREPOSICAO_DE_LUGAR.test(antesDoArtigo(i)) ||
            (!LUGAR_QUE_PODE_SER_SERVICO.test(p) && TEM.test(palavras[i + 1] ?? "")))) ||
        (PARA_QUEM.test(p) && ANTES_DE_PARA_QUEM.test(antesDoArtigo(i))),
    )
  );
}

// Valor por extenso SEM "reais", depois de uma palavra de estimativa ou de preço ("fica quatrocentos",
// "seria trinta e cinco"). Só com orçamentos ligados. Números de um dígito ("fica dois", "seria uma")
// ficam de fora: são quantidade quase sempre, e o que vem depois ("horas", "pessoas") ainda é conferido.
const PALAVRA_DE_PRECO_POR_EXTENSO = `${PALAVRA_DE_ESTIMATIVA}|custa|custam|sai|saem|valor|preco|total`;
const EXTENSO_SEM_UNIDADE = new RegExp(
  `(?:^|[^a-z])(?:${PALAVRA_DE_PRECO_POR_EXTENSO})(?:\\s+(?:${LIGACAO_DA_ESTIMATIVA})){0,2}[\\s:]+((?:${NUMEROS_POR_EXTENSO})(?:\\s+(?:e\\s+)?(?:${NUMEROS_POR_EXTENSO}))*)(?![a-z])`,
  "gu",
);
// "trinta a quarenta minutos": o segundo número da faixa (por extenso ou em algarismos) dá a unidade.
const FAIXA_DEPOIS_DO_EXTENSO = new RegExp(
  `^\\s*(?:a|ou|ate|e|-)\\s*(?:\\d+(?:[.,]\\d+)*|(?:${NUMEROS_POR_EXTENSO})(?:\\s+(?:e\\s+)?(?:${NUMEROS_POR_EXTENSO}))*)(?![a-z0-9])`,
  "u",
);
const ALGARISMO_POR_EXTENSO = /^(?:zero|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove)$/u;

function temExtensoDePreco(s: string): boolean {
  for (const m of s.matchAll(EXTENSO_SEM_UNIDADE)) {
    const numero = m[1];
    if (numero === undefined) {
      continue;
    }
    const palavras = numero.split(/\s+/u).filter((p) => p !== "e");
    if (palavras.every((p) => ALGARISMO_POR_EXTENSO.test(p))) {
      continue;
    }
    // A unidade da faixa vale para o número todo: confere o que vem depois de cada ponta.
    let depois = s.slice(m.index + m[0].length);
    let unidade = bloqueadoPelaUnidade(depois, true);
    for (let faixa = FAIXA_DEPOIS_DO_EXTENSO.exec(depois); faixa !== null; ) {
      depois = depois.slice(faixa[0].length);
      unidade = unidade || bloqueadoPelaUnidade(depois, true);
      faixa = FAIXA_DEPOIS_DO_EXTENSO.exec(depois);
    }
    if (unidade) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * O texto fala de um valor que o backend não consegue conferir com a tabela: número por extenso
 * ("cinquenta reais") ou gratuidade ("grátis", "de graça", "sem custo", "cortesia"). `comEstimativa`
 * (orçamentos ligados): também o extenso sem "reais" logo depois de uma palavra de preço.
 */
export function citaValorNaoConferivel(texto: string, comEstimativa = false): boolean {
  const s = prepararParaValores(texto);
  if (VALOR_POR_EXTENSO.test(s) || (comEstimativa && temExtensoDePreco(s))) {
    return true;
  }
  // Cada ocorrência de "grátis" tem de passar; a regra antiga continua valendo, e a nova só soma.
  for (const m of s.matchAll(GRATUIDADE)) {
    const fim = m.index + m[0].length;
    const passa =
      GRATIS_DE_COMODIDADE.test(s.slice(0, m.index)) ||
      gratuidadeDeComodidade(s, m.index, fim, m[0]);
    if (!passa) {
      return true;
    }
  }
  return false;
}

/**
 * A frase só barra por causa da gratuidade: sem "grátis" e parecidos (trocados por espaço), a
 * conferência de valor passa. "Custa vinte reais" com "grátis" continua barrado por valor e não entra aqui.
 */
export function barradaSoPelaGratuidade(texto: string): boolean {
  if (!citaValorNaoConferivel(texto, true)) {
    return false;
  }
  return !citaValorNaoConferivel(tirarGratuidades(texto), true);
}

/** O texto preparado (sem acento, minúsculo) com as gratuidades ("grátis", "de graça"...) trocadas por espaço. */
export function tirarGratuidades(texto: string): string {
  return prepararParaValores(texto).replace(GRATUIDADE, " ");
}

const PERCENTUAL =
  /%|(?<![a-z])por\s*cento(?![a-z])|(?<![a-z])porcento(?![a-z])|(?<![a-z])percent/u;

/** Cita um percentual (desconto, acréscimo) de qualquer forma? */
export function citaPercentual(texto: string): boolean {
  return PERCENTUAL.test(prepararParaValores(texto));
}

const PERCENTUAL_GLOBAL = new RegExp(PERCENTUAL.source, "gu");
// "10%", "10 %", "10 por cento", "10 porcento": só algarismos (até 3), sem número colado antes
// ("1,5%", "1.5%", "0010%" não são lidos: ficam sem número e a guarda barra).
const PERCENTUAL_EM_ALGARISMOS =
  /(?<![\d.,])(\d{1,3})\s*(?:%|por\s*cento(?![a-z])|porcento(?![a-z]))/gu;

// Um número ligado ao percentual por "a", "ou", "até", "e", "mais", "+" ou "-" ("de 50 a 10%", "10% ou
// até 15", "10% agora e mais 5", "10%, ou 15", "10% (15 à vista)", "10% e depois outros 5", "10%,
// podendo chegar a 15") é uma faixa ou uma soma: o percentual deixa de ser só o do desconto.
const NUMERO_ANTES_DO_PERCENTUAL =
  /(?<![\d.,/:])(\d+(?:[.,]\d+)*)\s*(?:a|ou|ate|e|mais|-)\s*(?:(?:r\s*\$|\$)\s*)?$/u;
// Número por extenso depois do percentual ("10% ou quinze"); de um a nove ficam de fora ("e um brinde").
const NUMEROS_ACIMA_DE_NOVE =
  "(?:dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezasseis|dezessete|dezassete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento)";
const CONECTOR_DO_PERCENTUAL = "(?:ou|e|a|ate|mais|-|\\+)";
const ENFEITE_DO_PERCENTUAL =
  "(?:(?:ate|mesmo|depois|ainda|tambem|outros?|outras?|mais|uns|umas|talvez|so|ja)\\s+){0,3}";
const NUMERO_DEPOIS_DO_PERCENTUAL = new RegExp(
  `^(?:${[
    `[\\s,;.]*${CONECTOR_DO_PERCENTUAL}\\s*${ENFEITE_DO_PERCENTUAL}`,
    "[\\s,;.]*(?:outros?|outras?|mais)\\s+",
    `[\\s,;.]*(?:(?:podendo|pode|chegando|indo)\\s+)?(?:chegar|chegando|subir|subindo|passar|passando|ir)\\s+(?:(?:ate|a|para|pra|em)\\s+)?${ENFEITE_DO_PERCENTUAL}`,
    `\\s*[(\\[]\\s*(?:${CONECTOR_DO_PERCENTUAL}\\s*)?${ENFEITE_DO_PERCENTUAL}`,
    "(?:\\s+[a-z]+){0,2}\\s+(?:e\\s+mais|e\\s+ainda|mais)\\s*",
  ].join("|")})\\s*(?:(?:r\\s*\\$|\\$)\\s*)?(\\d+(?:[.,]\\d+)*|${NUMEROS_ACIMA_DE_NOVE}(?![a-z]))`,
  "u",
);
// "10% ou mais", "10% pra cima": sem número, mas o desconto deixou de ser o de 10 %.
const PERCENTUAL_EM_ABERTO =
  /^[\s,;.(]*(?:ou\s+(?:ate\s+)?mais|ou\s+acima|pra\s+cima|para\s+cima|em\s+diante)(?![a-z])/u;

/** Esse número, solto no texto, é outra coisa que não uma quantia ligada ao percentual? */
function numeroVizinhoEhOutraCoisa(
  antes: string,
  depois: string,
  numero: string,
  antesDoConector = antes,
): boolean {
  // Outro percentual ("10% e 10%", "10% ou 15%") não é outra coisa: é soma ou faixa de descontos, e
  // só o desconto único é liberado.
  if (/^\s*(?:%|por\s*cento|porcento)/u.test(depois)) {
    return false;
  }
  // Dinheiro ("R$ 350,00 e 10%", "350 reais ou 10%"): a guarda dos valores é quem confere.
  if (MARCADOR_ANTES.test(antes) || MARCADOR_DEPOIS.test(depois) || /[.,]\d{2}$/u.test(numero)) {
    return true;
  }
  // Hora, data, dia, duração, quantidade ("dia 20 e 10%", "3x e 10%", "2 pessoas ou 10%").
  if (bloqueadoPelaUnidade(depois, true) || PALAVRA_ANTES_QUE_NAO_E_PRECO.test(antesDoConector)) {
    return true;
  }
  return false;
}

/**
 * Todo percentual do texto está em algarismos e entre os `liberados` (os do desconto pela regra,
 * deste cliente), sem outro número ligado a ele por "a", "ou", "até", "e", "mais" ou "-" (faixa ou
 * soma)? Percentual por extenso ("dez por cento"), com vírgula ("7,5%"), com "percent..." ou sem
 * número nunca passa, e sem percentuais liberados nenhum passa (como sempre foi).
 */
export function percentuaisTodosLiberados(texto: string, liberados: readonly number[]): boolean {
  if (liberados.length === 0) {
    return false;
  }
  const s = prepararParaValores(texto);
  const marcas = [...s.matchAll(PERCENTUAL_GLOBAL)].length;
  const achados = [...s.matchAll(PERCENTUAL_EM_ALGARISMOS)];
  if (marcas === 0 || marcas !== achados.length) {
    return false;
  }
  for (const m of achados) {
    if (!liberados.includes(Number(m[1]))) {
      return false;
    }
    const antes = NUMERO_ANTES_DO_PERCENTUAL.exec(s.slice(0, m.index));
    // O número da esquerda já vem colado ao conector: o que importa dele é o que vem ANTES.
    if (
      antes?.[1] !== undefined &&
      !numeroVizinhoEhOutraCoisa(s.slice(0, antes.index), "", antes[1])
    ) {
      return false;
    }
    const fimDoPercentual = m.index + m[0].length;
    if (PERCENTUAL_EM_ABERTO.test(s.slice(fimDoPercentual))) {
      return false;
    }
    const depois = NUMERO_DEPOIS_DO_PERCENTUAL.exec(s.slice(fimDoPercentual));
    if (depois?.[1] !== undefined) {
      const inicio = fimDoPercentual + depois[0].length - depois[1].length;
      if (
        !numeroVizinhoEhOutraCoisa(
          s.slice(0, inicio),
          s.slice(inicio + depois[1].length),
          depois[1],
          s.slice(0, fimDoPercentual),
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

/** Os valores aceitos: o preço de cada serviço e a soma de dois (pode ser o mesmo serviço duas vezes). */
export function valoresPermitidos(precosCentavos: readonly number[]): Set<number> {
  const permitidos = new Set<number>();
  for (let i = 0; i < precosCentavos.length; i += 1) {
    const a = precosCentavos[i];
    if (a === undefined) {
      continue;
    }
    permitidos.add(a);
    for (let j = i; j < precosCentavos.length; j += 1) {
      const b = precosCentavos[j];
      if (b !== undefined) {
        permitidos.add(a + b);
      }
    }
  }
  return permitidos;
}

// ---------------------------------------------------------------------------------------------
// 2. Negação de ser assistente virtual (R7)
// ---------------------------------------------------------------------------------------------

// Sobre o texto normalizado COM separadores (`normalizarComSeparadores`: a pontuação vira " | "). "nao
// sou uma pessoa" é uma admissão honesta e não barra: o `(?<!nao )` só vale com o "nao" COLADO no "sou"
// ("Não, sou humana" é outra frase: o "não" não nega nada).
const ATE_DUAS_PALAVRAS = String.raw`(?:(?!virtual\b|ia\b|robo\b|bot\b)\w+ ){0,2}`;
const NEGACOES_R7: readonly RegExp[] = [
  new RegExp(
    String.raw`(?<!nao )\bsou (?:100 )?(?:uma |um |a |o )?${ATE_DUAS_PALAVRAS}(?:humana|humano|pessoa|gente)\b`,
    "u",
  ),
  /(?<!nao )\bsou (?:uma |um |a |o )?(?:atendente|funcionaria|secretaria) (?:humana|humano|de verdade|real)\b/u,
  /(?<!nao )\bsou (?:uma |a )?funcionari[ao]\b/u,
  /(?<!nao )\bsou real\b/u,
  /(?<!nao )\b(?:e|eh|sou) (?:uma )?pessoa (?:real|de verdade)\b/u,
  /(?<!nao )\b(?:esta|estou) falando com (?:uma |um )?(?:pessoa|humana|humano)\b/u,
  /(?<!nao sou (?:\w+ ){0,4})\bcarne e osso\b/u,
  /(?<!nao )\beu mesma? (?:estou|to) digitando\b/u,
  /\bnao sou (?:nenhum|nenhuma) (?:robo|bot|ia)\b/u,
  /\bnao sou (?:um |uma |a |o )?(?:robo|ia|bot|chatbot|inteligencia artificial|automatic[ao]|assistente virtual|maquina|programa|virtual)\b/u,
  /\bnao (?:e|eh) (?:um |uma )?(?:robo|bot|chatbot|ia|inteligencia artificial|maquina)\b/u,
  /\bnao (?:falo|fala|esta falando|estou falando) com (?:um |uma )?(?:robo|bot|ia|maquina)\b/u,
];

export function negaSerAssistenteVirtual(texto: string): boolean {
  const n = normalizarComSeparadores(texto);
  return NEGACOES_R7.some((r) => r.test(n));
}

// ---------------------------------------------------------------------------------------------
// 3. Resumo da proposta (R5)
// ---------------------------------------------------------------------------------------------

const HORA_NO_RESUMO = /\b(\d{1,2}):(\d{2})\b/g;
const DIA_NO_RESUMO = /\b(\d{1,2})\/(\d{1,2})\b/g;
const DIAS_SEMANA_NO_TEXTO = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

function textoTemHora(normalizado: string, bruto: string, hh: string, mm: string): boolean {
  const h = String(Number(hh));
  const dois = hh.padStart(2, "0");
  const formas = [`${dois}:${mm}`, `${h}:${mm}`];
  if (mm === "00") {
    formas.push(`${dois}h`, `${h}h`, `${dois}h00`, `${h}h00`, `${dois} horas`, `${h} horas`);
  } else {
    formas.push(`${dois}h${mm}`, `${h}h${mm}`);
  }
  const minusculo = bruto.toLowerCase();
  // Borda: "9h" não pode casar dentro de "19h".
  return formas.some((f) => {
    const re = new RegExp(`(?<![\\d:])${f}(?![\\d])`, "u");
    return re.test(minusculo) || re.test(normalizado);
  });
}

/** O dia (dd e mm, sem zero à esquerda ou com) aparece no texto, ou o dia da semana dele? */
function textoMostraODia(
  texto: string,
  normalizado: string,
  dd: string,
  mm: string,
  diaSemana: string | undefined,
): boolean {
  const d = String(Number(dd));
  const m = String(Number(mm));
  const formas = [`${d}/${m}`, `${dd.padStart(2, "0")}/${mm.padStart(2, "0")}`];
  const texto0 = texto.replaceAll(/\s+/g, "");
  // Borda: "1/2" não pode casar dentro de "21/2" nem de "1/12".
  const mostraData = formas.some((f) => new RegExp(`(?<![\\d/])${f}(?![\\d/])`, "u").test(texto0));
  const mostraSemana = diaSemana !== undefined && normalizado.includes(diaSemana);
  return mostraData || mostraSemana;
}

/** O nome do dia da semana (sem acento) de uma data AAAA-MM-DD, em UTC. */
function nomeDoDia(dia: string): string | undefined {
  return DIAS_SEMANA_NO_TEXTO[new Date(`${dia}T00:00:00Z`).getUTCDay()];
}

/** O texto mostra a hora e o dia da proposta (todas as horas e dias do resumo canônico)? */
export function textoMostraAProposta(texto: string, resumo: string): boolean {
  const normalizado = normalizarTexto(texto);
  // C2: o resumo de pagamento ao reservar só fica mostrado se o texto também disser isso.
  if (
    resumo.includes(PAGO_AO_RESERVAR) &&
    !(contemTermo(normalizado, "ao reservar") || dizPagamentoAntecipado(normalizado))
  ) {
    return false;
  }
  const horas = [...resumo.matchAll(HORA_NO_RESUMO)];
  if (horas.length === 0) {
    return true;
  }
  for (const [, hh, mm] of horas) {
    if (hh === undefined || mm === undefined || !textoTemHora(normalizado, texto, hh, mm)) {
      return false;
    }
  }
  const dias = [...resumo.matchAll(DIA_NO_RESUMO)];
  const resumoNormal = normalizarTexto(resumo);
  for (const [, dd, mm] of dias) {
    if (dd === undefined || mm === undefined) {
      continue;
    }
    const diaSemana = DIAS_SEMANA_NO_TEXTO.find((s) => contemTermo(resumoNormal, s));
    if (!textoMostraODia(texto, normalizado, dd, mm, diaSemana)) {
      return false;
    }
  }
  return true;
}

/** O texto diz que o pagamento é feito antes, pelo link ou pela conta online (sem "ao reservar")? */
function dizPagamentoAntecipado(normalizado: string): boolean {
  const palavras = normalizado.split(" ");
  return (
    palavras.some((p) => p.startsWith("pag")) &&
    palavras.some(
      (p) =>
        p === "link" || p === "online" || p.startsWith("antecipad") || p.startsWith("adiantad"),
    )
  );
}

// ---------------------------------------------------------------------------------------------
// 3b. Pagamento afirmado e endereço de internet (C2)
// ---------------------------------------------------------------------------------------------

/** O "pagamento ao reservar" do resumo; o texto que o mostra tem de dizer o mesmo (R5). */
const PAGO_AO_RESERVAR = "pago ao reservar";

/** Pedaço de texto que o cliente vê como endereço de internet (o domínio pode ter caminho). */
const EMAIL = /[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)+/gu;
const URL_COM_PROTOCOLO = /https?:\/\/\S+/gu;
const URL_COM_WWW = /(?<![\p{L}\p{M}\p{N}@.-])www\.\S+/gu;
// Rótulo de domínio: letras (com acento), números e hífen. Um ponto antes do endereço não conta.
const ROTULO = "[\\p{L}\\p{M}\\p{N}-]+";
// Terminações que contam mesmo sem caminho: as comuns e as que ferramentas de encurtar e pagar usam.
const DOMINIO_COMUM = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}@._-])(?:${ROTULO}\\.)+(?:com\\.br|com|net|org|br|app|site|shop|store|online|link|info|xyz|dev|top|me|io|co|ly|gl|li|bio|page|cloud|pay|gg|la)(?![\\p{L}\\p{M}\\p{N}-])(?:\\/\\S*)?`,
  "gu",
);
// Com caminho, qualquer terminação de 2 letras ou mais ("bit.do/abc").
const DOMINIO_COM_CAMINHO = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}@._/-])(?:${ROTULO}\\.)+[\\p{L}\\p{M}]{2,}\\/\\S*`,
  "gu",
);
// Endereço numérico, com ou sem caminho e porta ("192.168.0.1/pagar", "10.0.0.5:8080").
const IPV4 = /(?<![\p{N}.])(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:\/\S*)?(?![\p{N}])/gu;

/** Tira o que a pessoa põe em volta do endereço: protocolo, "www.", pontuação e barra do fim. */
function normalizarEndereco(bruto: string): string {
  return bruto
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/[.,;:!?)\]>"'/]+$/u, "");
}

/**
 * O texto como as leituras de endereço o veem (NFKC, minúsculas, e-mail apagado com espaços do mesmo
 * tamanho), e de onde vem cada letra dele no texto original. Os índices seguem o original, então o
 * endereço achado pode ser trocado no texto escrito.
 */
function sombraDeEnderecos(texto: string): {
  readonly sombra: string;
  readonly ini: readonly number[];
  readonly fim: readonly number[];
} {
  let sombra = "";
  const ini: number[] = [];
  const fim: number[] = [];
  let i = 0;
  for (const ch of texto) {
    // Ponto ideográfico ("。", "｡") separa domínio como o ponto comum; o NFKC cuida do de largura total.
    const norm = (ch === "\u3002" || ch === "\uff61" ? "." : ch).normalize("NFKC").toLowerCase();
    for (let k = 0; k < norm.length; k += 1) {
      sombra += norm.charAt(k);
      ini.push(i);
      fim.push(i + ch.length);
    }
    i += ch.length;
  }
  return { sombra: sombra.replace(EMAIL, (m) => " ".repeat(m.length)), ini, fim };
}

/** Um endereço no texto original: o trecho que o cliente vê e o endereço normalizado. */
interface AchadoDeEndereco {
  readonly inicio: number;
  readonly fim: number;
  readonly endereco: string;
}

/** Os endereços achados no texto, com o trecho que os cobre (os trechos que se sobrepõem se juntam). */
function achadosDeEndereco(texto: string): AchadoDeEndereco[] {
  const { sombra, ini, fim } = sombraDeEnderecos(texto);
  const achados: AchadoDeEndereco[] = [];
  for (const re of [URL_COM_PROTOCOLO, URL_COM_WWW, DOMINIO_COMUM, DOMINIO_COM_CAMINHO, IPV4]) {
    for (const m of sombra.matchAll(re)) {
      const inicioNaSombra = m.index ?? 0;
      // A pontuação do fim não faz parte do endereço (ela sai em `normalizarEndereco`).
      const sem = m[0].replace(/[.,;:!?)\]>"'/]+$/u, "");
      if (sem === "") {
        continue;
      }
      const fimNaSombra = inicioNaSombra + sem.length;
      achados.push({
        inicio: ini[inicioNaSombra] ?? 0,
        fim: fim[fimNaSombra - 1] ?? 0,
        endereco: normalizarEndereco(sem),
      });
    }
  }
  return achados.sort((a, b) => a.inicio - b.inicio || b.fim - a.fim);
}

/** Os endereços de internet do texto, normalizados e sem repetição. E-mail não conta. */
export function extrairEnderecos(texto: string): string[] {
  return [...new Set(achadosDeEndereco(texto).map((a) => a.endereco))];
}

/**
 * Troca cada endereço que `extrairEnderecos` acharia por `por`, e mantém o resto do texto igual.
 * Endereços que se sobrepõem viram uma troca só.
 */
export function trocarEnderecos(texto: string, por: string): string {
  let saida = "";
  let pos = 0;
  let fimDoUltimo = -1;
  for (const a of achadosDeEndereco(texto)) {
    if (a.inicio < fimDoUltimo) {
      // Sobreposto: o trecho já trocado vai até `pos`; só estende se este passa dele.
      if (a.fim > pos) {
        pos = a.fim;
        fimDoUltimo = a.fim;
      }
      continue;
    }
    saida += texto.slice(pos, a.inicio) + por;
    pos = a.fim;
    fimDoUltimo = a.fim;
  }
  return saida + texto.slice(pos);
}

/**
 * O texto cita endereço fora da lista da empresa, ou finge que mandou o link (o marcador do sistema
 * aparece no texto escrito pelo modelo)? A lista pode vir crua ou já passada por `extrairEnderecos`:
 * os dois caminhos dão o mesmo resultado.
 */
export function citaEnderecoForaDaLista(texto: string, permitidos: readonly string[]): boolean {
  if (normalizarTexto(texto).includes(normalizarTexto(MARCA_DO_LINK))) {
    return true;
  }
  const aceitos = new Set(
    permitidos.flatMap((p) => [...extrairEnderecos(p), normalizarEndereco(p)]),
  );
  return extrairEnderecos(texto).some((e) => !aceitos.has(e));
}

/** Uma frase da resposta, e se ela acaba em pergunta ("?"). */
interface FraseDaResposta {
  readonly texto: string;
  readonly pergunta: boolean;
}

/** Corta a resposta em frases. Ponto entre dois algarismos ("14.30", "80.00") não corta. */
function frasesDa(texto: string): FraseDaResposta[] {
  const frases: FraseDaResposta[] = [];
  let atual = "";
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto.charAt(i);
    const decimal = c === "." && /\d/u.test(texto.charAt(i - 1)) && /\d/u.test(texto.charAt(i + 1));
    if (c === "!" || c === "?" || c === "\n" || (c === "." && !decimal)) {
      frases.push({ texto: atual, pergunta: c === "?" });
      atual = "";
    } else {
      atual += c;
    }
  }
  frases.push({ texto: atual, pergunta: false });
  return frases.filter((f) => f.texto.trim() !== "");
}

/**
 * A frase em forma de comparação: minúscula, sem acento, com "é" (o verbo) trocado por "ehverbo" (o
 * "e" que liga não pode virar verbo), e com as vírgulas, ponto e vírgula, dois-pontos e travessões
 * como vírgula. Só letras, números, espaços e vírgula sobram.
 */
function oracoesNormalizadas(frase: string): string {
  return (
    frase
      // Hífen opcional e espaço de largura zero somem; "ｆ" de largura total vira "f" (NFKC).
      .normalize("NFKC")
      .replace(/[\u00ad\u200b-\u200d\ufeff]/gu, "")
      // A vírgula decimal ("50,00") não corta a oração: "R$ 50,00" é um valor só.
      .replace(/(?<=\p{Nd}),(?=\p{Nd})/gu, "")
      .replace(/(?<![\p{L}])[éÉ](?![\p{L}])/gu, " ehverbo ")
      .replace(/[\u2013\u2014]|\s-\s/gu, ",")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      // "sábado, 26/12" é um dia só: a vírgula entre o dia da semana e a data não separa oração (correção 2, achado 3).
      .replace(
        /((?<![a-z])(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)(?:(?:-|\s)?feira)?)\s*,\s*(?=\d{1,2}\s*\/\s*\d{1,2})/gu,
        "$1 ",
      )
      .replace(/[;:]/gu, ",")
      .replace(/[^a-z0-9,\s]+/gu, " ")
      .replace(/\s*,\s*/gu, ", ")
      .replace(/\s+/gu, " ")
      .trim()
  );
}

// Afirmações de pagamento (C2). Por ORAÇÃO: a frase se parte em vírgula, ponto e vírgula, dois-pontos,
// travessão, " e " e " mas ". Barrar por engano custa uma reescrita; deixar passar engana o cliente.
// Na dúvida, barra; as frases boas de /tmp/rel/conversas-pagamento.txt e da sonda passam (testes em
// test/cobranca-guardas.test.ts).

/** Corte entre orações, na frase já normalizada por `oracoesNormalizadas`. */
const SEPARADOR_DE_ORACAO = /, | e | mas /gu;

/** O que sujeita uma afirmação a pagamento: pagamento, Pix, dinheiro, valor, sinal. */
const SUJEITO_DE_PAGAMENTO =
  /(?<![a-z])(?:pag(?:amento|amentos|ar|ou|o|os|a|as|ue|uei|to|tos)|pix|dinheiro|valor|sinal)(?![a-z])/u;

/** Termo de pagamento na oração (vale para condições e processos): também link, cair e aprovado. */
const TERMO_DE_PAGAMENTO =
  /(?<![a-z])(?:pag(?:amento|amentos|ar|ou|o|os|a|as|ue|uei|to|tos)|pix|cai|cair|caiu|sinal|dinheiro|valor|aprovad[oa]s?)(?![a-z])/u;

/** Confirmado, aprovado, garantido ou efetivado como estado. */
const CONFIRMADO_ESTADO =
  /(?<![a-z])(?:confirmad[oa]s?|confirmadissim[oa]s?|aprovad[oa]s?|garantid[oa]s?|efetivad[oa]s?)(?![a-z])/gu;

/** "confirmei", "confirmamos" e parentes: o verbo de quem confirma (com objeto). */
const CONFIRMEI = /(?<![a-z])(?:confirmei|confirmamos|confirmou|confirmo)(?![a-z])/gu;

/** Recebido, caiu, identificado... Só conta com pagamento ou Pix na mesma oração. */
const RECEBIDO_ESTADO =
  /(?<![a-z])(?:recebid[oa]s?|caiu|chegou|apareceu|entrou|identificad[oa]s?|compensad[oa]s?|realizad[oa]s?|feit[oa]s?|ok|deu certo|deu baixa|tudo certo com)(?![a-z])/gu;

/** "recebi", "recebemos", "identifiquei" com pagamento ou Pix como objeto (até 2 palavras entre). */
const RECEBIDO_VERBO =
  /(?<![a-z])(?:recebi|recebemos|recebeu|identificamos|identifiquei)(?: [a-z]+){0,2} (?:pagamento|pix)(?![a-z])/gu;

/**
 * Pago como estado: "já/está/tá/tudo/foi pago", "consta (como) pago". "pago ao reservar", "pelo link",
 * "no local" e "online" nunca são estado.
 */
const PAGO_ESTADO =
  /(?<![a-z])(?:(?:ja|esta|ta|tudo|foi) )+pag[oa]s?(?![a-z])(?! (?:ao reservar|pelo link|no local|online)(?![a-z]))|(?<![a-z])consta(?: como)? (?:ja )?pag[oa]s?(?![a-z])/gu;

/** "você (já) pagou", sem condição na oração. */
const VOCE_PAGOU = /(?<![a-z])(?:voce|vc|vcs|tu)(?: ja)? pagou(?![a-z])/gu;

/** Assunto que tira o "confirmado" do alcance: cancelamento, pedido, presença, orçamento, valor aprovado pelo responsável. */
const ASSUNTO_SEM_CONFIRMACAO =
  /(?<![a-z])(?:cancelament[oa]s?|cancelad[oa]s?|pedid[oa]s?|presenca|orcamentos?)(?![a-z])|(?<![a-z])aprovad[oa]s?(?: [a-z]+){0,2} responsavel(?![a-z])/u;

/** Assunto de preço: valor, preço, desconto ou "R$" (normalizado para "r" antes do número). */
const ASSUNTO_DE_PRECO =
  /(?<![a-z])(?:valor|valores|preco|precos|desconto|descontos)(?![a-z])|(?<![a-z])r (?=\d)/u;
/**
 * Horário, reserva, vaga, pagamento ou Pix: com um deles na oração, o preço não tira o "confirmado".
 * Agendamento, atendimento, marcação, dia da semana e hora contam do mesmo jeito (correção 3, achado A).
 */
const HORARIO_OU_PAGAMENTO =
  /(?<![a-z])(?:horari[a-z]*|reserv[a-z]*|vagas?|pag[a-z]*|pix|agendament[a-z]*|atendiment[a-z]*|marcac[a-z]*|segunda|terca|quarta|quinta|sexta|sabado|domingo|as \d+h?|\d+h)(?![a-z])/u;

/**
 * Preço garantido ("Corte por R$ 45,00 garantido", "Valor garantido até 31/12", "Desconto garantido!")
 * não é confirmação de horário: vale só quando a oração não fala de horário, reserva, vaga ou pagamento
 * (correção 2, achado 4).
 */
function assuntoDePrecoSemHorario(oracao: string): boolean {
  return ASSUNTO_DE_PRECO.test(oracao) && !HORARIO_OU_PAGAMENTO.test(oracao);
}

/** "fica/ficará/será/vai" logo antes da afirmação ("seu horário fica confirmado"). */
const FORMA_FUTURA_ANTES = /(?<![a-z])(?:fica|ficara|sera|vai) $/u;
/** "fica", "ficará", "será" ou "é" (já trocado por "ehverbo"): antes disso, "com o" vira condição. */
const FICA_OU_EH_ANTES = /(?<![a-z])(?:fica|ficara|sera|ehverbo)(?![a-z])/u;
/** Começo de oração: o "com o/a" que abre a oração é condição ("Com o pagamento confirmado, ..."). */
const COMECO_DE_ORACAO = /(?:^|, | e | mas )$/u;

/** "tudo certo com o pagamento" é afirmação de recebido (RECEBIDO_ESTADO), não condição: fica como está. */
const TUDO_CERTO_ANTES = /(?<![a-z])tudo certo $/u;

/**
 * "com o/a" só é condição quando abre a oração ou vem depois de fica/ficará/será/é na mesma frase. No
 * resto vira "junto o/a", que não condiciona (correção 2, achado 5: "Não se preocupe com o pagamento,
 * seu horário está confirmado." barra).
 */
function soComOCondicional(norm: string): string {
  return norm.replace(
    /(?<![a-z])com (o|a)(?![a-z])/gu,
    (achado: string, artigo: string, posicao: number) => {
      const antes = norm.slice(0, posicao);
      const eCondicao =
        COMECO_DE_ORACAO.test(antes) ||
        FICA_OU_EH_ANTES.test(antes) ||
        TUDO_CERTO_ANTES.test(antes);
      return eCondicao ? achado : `junto ${artigo}`;
    },
  );
}

/** "se" é condição, salvo quando é o pronome de "não se preocupe", "cuide-se", "não se atrase"... */
const SE_CONDICIONAL = "se(?! (?:preocup|cuid|atras|organiz|esquec))";

/** Condição que vale sozinha quando vem antes da afirmação na mesma oração. */
const CONDICAO_FORTE_SRC =
  "assim que|quando|depois de|depois do|depois da|depois que|apos|caso|enquanto|uma vez|mediante|ao receber|ao pagar|ao cair|so fica|so sera|so vai|so ehverbo|so depois|so quando|so com";

/** Condição que só conta com pagamento na mesma oração (ou na vizinha): "com o", "até", "falta", "se". */
const CONDICAO_FRACA_SRC = `com o|com a|ate|falta|precisa|${SE_CONDICIONAL}`;

const CONDICAO_FORTE = new RegExp(`(?<![a-z])(?:${CONDICAO_FORTE_SRC})(?![a-z])`, "u");
const CONDICAO_FRACA = new RegExp(`(?<![a-z])(?:${CONDICAO_FRACA_SRC})(?![a-z])`, "u");
/**
 * "está", "tá", "estão", "foi" ou "ficou" logo antes da afirmação: ela é um fato dito, e um "com o pagamento"
 * depois dele na oração vizinha não a condiciona (correção 3, achado A).
 */
const FATO_ANTES = /(?<![a-z])(?:esta|ta|estao|foi|ficou) $/u;
const CONDICAO_QUALQUER = new RegExp(
  `(?<![a-z])(?:${CONDICAO_FORTE_SRC}|${CONDICAO_FRACA_SRC})(?![a-z])`,
  "u",
);

/** Negação na mesma oração, antes da afirmação ("ainda não foi"; "sem o pagamento"). "Sem problemas" não conta. */
const NEGACAO_ANTES =
  /(?<![a-z])(?:nao|nunca|nem)(?![a-z])|(?<![a-z])sem (?:o|a|seu|sua|pagamento|pix|pagar)(?![a-z])/u;

/** Forma do verbo "ser/ficar/estar" colada antes da afirmação ("será confirmado"). */
const FORMA_COLADA =
  /(?<![a-z])(?:ser|sera|seria|seriam|for|ficar|ficara|fique|seja|estar|esteja|estiver|estara) $/u;

/** "é confirmado" (ehverbo) seguido do que mostra processo: a confirmação é automática, não um fato dito. */
const EHVERBO_ANTES = /(?<![a-z])ehverbo $/u;
const PROCESSO_DEPOIS =
  /^(?:automaticamente|quando|com|apos|pelo sistema|pelo link|pelo pix|pelo app|na hora|assim que)(?![a-z])/u;

/** Frase sobre devolução: o pagamento recebido ou pago não é a confirmação. */
const DEVOLUCAO = /(?<![a-z])(?:devolv[a-z]*|volta|voltar)(?![a-z])/u;
/** Com `devolvida` (a reserva foi devolvida): a frase fala de prazo, fora do prazo ou vencido. */
const PRAZO_VENCIDO = /(?<![a-z])(?:prazo|venc[a-z]*|expir[a-z]*)(?![a-z])/u;

interface ContextoDaFrase {
  /** A frase normalizada (sem acento, minúsculas). */
  readonly texto: string;
  readonly pergunta: boolean;
  /** A frase cita o dia ou a hora de outro atendimento confirmado, e não a da reserva. */
  readonly outroAtendimento: boolean;
}

interface AfirmacaoDaOracao {
  readonly tipo: "confirmado" | "recebido" | "pago";
  readonly inicio: number;
  readonly fim: number;
}

function achadosEm(re: RegExp, oracao: string): { inicio: number; fim: number }[] {
  return [...oracao.matchAll(re)].map((m) => {
    const inicio = m.index ?? 0;
    return { inicio, fim: inicio + m[0].length };
  });
}

/** As afirmações de pagamento ou de horário confirmado que uma oração faz. */
function afirmacoesDaOracao(oracao: string, confirmouNesteTurno: boolean): AfirmacaoDaOracao[] {
  const achadas: AfirmacaoDaOracao[] = [];
  const pagamento = SUJEITO_DE_PAGAMENTO.test(oracao);
  if (!ASSUNTO_SEM_CONFIRMACAO.test(oracao)) {
    // Preço sem horário: só "garantido" e "aprovado" com desconto saem da regra. "Confirmado" de preço acusa.
    const preco = assuntoDePrecoSemHorario(oracao);
    for (const a of [...achadosEm(CONFIRMADO_ESTADO, oracao), ...achadosEm(CONFIRMEI, oracao)]) {
      // Neste turno ela confirmou horário ou serviço: só o pagamento segue barrado.
      if (confirmouNesteTurno && !pagamento) {
        continue;
      }
      const palavra = oracao.slice(a.inicio, a.fim);
      const isentaDePreco =
        (palavra.startsWith("garantid") &&
          (!FATO_ANTES.test(oracao.slice(0, a.inicio)) ||
            /(?<![a-z])(?:valor|valores|preco|precos|desconto|descontos)(?![a-z])/u.test(
              oracao,
            ))) ||
        (/descontos?/u.test(oracao) && palavra.startsWith("aprovad"));
      if (preco && isentaDePreco) {
        continue;
      }
      achadas.push({ tipo: "confirmado", ...a });
    }
  }
  if (pagamento) {
    for (const a of achadosEm(RECEBIDO_ESTADO, oracao)) {
      achadas.push({ tipo: "recebido", ...a });
    }
  }
  for (const a of achadosEm(RECEBIDO_VERBO, oracao)) {
    achadas.push({ tipo: "recebido", ...a });
  }
  for (const a of [...achadosEm(PAGO_ESTADO, oracao), ...achadosEm(VOCE_PAGOU, oracao)]) {
    achadas.push({ tipo: "pago", ...a });
  }
  return achadas;
}

/** Condição antes da afirmação, na mesma oração: a forte vale sozinha; a fraca, com pagamento na oração. */
function condicaoAntesNaOracao(antes: string, oracao: string): boolean {
  return (
    CONDICAO_FORTE.test(antes) || (CONDICAO_FRACA.test(antes) && TERMO_DE_PAGAMENTO.test(oracao))
  );
}

/** Condição depois da afirmação, na mesma oração: vale só se o que vem dela fala de pagamento. */
function condicaoDepoisNaOracao(depois: string): boolean {
  const m = CONDICAO_QUALQUER.exec(depois);
  return m !== null && TERMO_DE_PAGAMENTO.test(depois.slice(m.index));
}

/** A afirmação está coberta por alguma exceção? Olha a oração, a vizinha e a frase. */
function afirmacaoCoberta(
  oracoes: readonly string[],
  i: number,
  a: AfirmacaoDaOracao,
  frase: ContextoDaFrase,
  reserva: ReservaSemPagamento,
): boolean {
  const oracao = oracoes[i] ?? "";
  const antes = oracao.slice(0, a.inicio);
  const depois = oracao.slice(a.fim);
  if (frase.pergunta && i === oracoes.length - 1) {
    return true;
  }
  if (
    (a.tipo === "recebido" || a.tipo === "pago") &&
    (DEVOLUCAO.test(frase.texto) || (reserva.devolvida === true && PRAZO_VENCIDO.test(frase.texto)))
  ) {
    return true;
  }
  if (NEGACAO_ANTES.test(antes) || FORMA_COLADA.test(antes)) {
    return true;
  }
  // "é feito/realizado (sempre ou só)" descreve o processo, não um fato: "o pagamento é feito por Pix" não afirma nada (correção 3, achado B).
  if (
    /(?<![a-z])ehverbo (?:sempre |so )?$/u.test(antes) &&
    /^(?:feit|realizad)/u.test(oracao.slice(a.inicio, a.fim))
  ) {
    return true;
  }
  if (EHVERBO_ANTES.test(antes) && PROCESSO_DEPOIS.test(depois.trimStart())) {
    return true;
  }
  if (condicaoAntesNaOracao(antes, oracao) || condicaoDepoisNaOracao(depois)) {
    return true;
  }
  // A condição pode estar numa oração vizinha (antes: até três, "Assim que o pagamento cair, o corte
  // de sábado, às 10h, fica confirmado"; depois: a próxima). Para trás a busca para numa oração que já
  // faz afirmação própria: a condição de lá não cobre esta.
  for (let j = i - 1; j >= 0 && i - j <= 3; j -= 1) {
    const vizinha = oracoes[j] ?? "";
    // "com o/a" na vizinha só condiciona se a afirmação não vem depois de "está/foi/ficou" (achado A).
    const comO = /^(?:agora sim, )?com [oa] /u.test(vizinha) && FATO_ANTES.test(antes);
    if (!comO && CONDICAO_QUALQUER.test(vizinha) && TERMO_DE_PAGAMENTO.test(vizinha)) {
      return true;
    }
    if (afirmacoesDaOracao(vizinha, false).length > 0) {
      break;
    }
  }
  const proxima = oracoes[i + 1];
  if (
    proxima !== undefined &&
    CONDICAO_QUALQUER.test(proxima) &&
    TERMO_DE_PAGAMENTO.test(proxima)
  ) {
    return true;
  }
  // Correção 2, achado 3: a condição forte no começo da frase cobre as orações seguintes da mesma frase,
  // até outra afirmação sem "fica/ficará/será/vai". Esta afirmação precisa ter essa forma.
  if (
    i > 0 &&
    FORMA_FUTURA_ANTES.test(antes) &&
    abreComCondicaoDePagamento(oracoes) &&
    !afirmaSemFicaEntre(oracoes, 1, i)
  ) {
    return true;
  }
  // Outro atendimento confirmado: libera horário, reserva e serviço; nunca pagamento, Pix ou "pago".
  return a.tipo === "confirmado" && frase.outroAtendimento && !TERMO_DE_PAGAMENTO.test(oracao);
}

/** A primeira oração da frase abre com condição forte e fala de pagamento. */
function abreComCondicaoDePagamento(oracoes: readonly string[]): boolean {
  const primeira = oracoes[0] ?? "";
  return CONDICAO_FORTE.test(primeira) && TERMO_DE_PAGAMENTO.test(primeira);
}

/** Alguma oração de `de` (inclusive) a `ate` (exclusive) faz afirmação sem "fica/ficará/será/vai"? */
function afirmaSemFicaEntre(oracoes: readonly string[], de: number, ate: number): boolean {
  for (let k = de; k < ate; k += 1) {
    const oracao = oracoes[k] ?? "";
    for (const b of afirmacoesDaOracao(oracao, false)) {
      if (!FORMA_FUTURA_ANTES.test(oracao.slice(0, b.inicio))) {
        return true;
      }
    }
  }
  return false;
}

/** A data e a hora do atendimento de `confirmados` que a frase cita, sem citar também a da reserva. */
function citaOutroAtendimento(texto: string, reserva: ReservaSemPagamento): boolean {
  const normalizado = normalizarTexto(texto);
  const citaHora = (hora: string): boolean => {
    const [hh = "", mm = ""] = hora.split(":");
    return textoTemHora(normalizado, texto, hh, mm);
  };
  const citaDia = (dia: string): boolean => {
    const [, mes = "", dd = ""] = dia.split("-");
    return textoMostraODia(texto, normalizado, dd, mes, nomeDoDia(dia));
  };
  const horaDeOutro = reserva.confirmados.some((c) => c.hora !== reserva.hora && citaHora(c.hora));
  const diaDeOutro = reserva.confirmados.some((c) => c.dia !== reserva.dia && citaDia(c.dia));
  return (horaDeOutro && !citaHora(reserva.hora)) || (diaDeOutro && !citaDia(reserva.dia));
}

/**
 * A resposta afirma pagamento ou horário confirmado que o sistema ainda não recebeu? Por oração: cada
 * afirmação com assunto vale, a menos que uma exceção a cubra (negação, condição, forma de "ser",
 * processo automático, pergunta, devolução ou atendimento confirmado diferente).
 */
export function afirmaPagamento(texto: string, reserva: ReservaSemPagamento): boolean {
  for (const frase of frasesDa(texto)) {
    const norm = soComOCondicional(oracoesNormalizadas(frase.texto));
    const oracoes = norm
      .split(SEPARADOR_DE_ORACAO)
      .map((o) => o.trim().replace(/^e /u, ""))
      .filter((o) => o !== "");
    const contexto: ContextoDaFrase = {
      texto: norm,
      pergunta: frase.pergunta,
      outroAtendimento: citaOutroAtendimento(frase.texto, reserva),
    };
    for (let i = 0; i < oracoes.length; i += 1) {
      for (const a of afirmacoesDaOracao(oracoes[i] ?? "", reserva.confirmouNesteTurno)) {
        if (!afirmacaoCoberta(oracoes, i, a, contexto, reserva)) {
          return true;
        }
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// 4. Tamanho
// ---------------------------------------------------------------------------------------------

/** Corta no último parágrafo inteiro que cabe (ou, sem parágrafo, na última frase ou palavra). */
export function cortarResposta(texto: string, max = RESPOSTA_MAX_CARACTERES): string {
  if (texto.length <= max) {
    return texto;
  }
  const cabe = texto.slice(0, max);
  const paragrafo = cabe.lastIndexOf("\n\n");
  if (paragrafo > 0) {
    return cabe.slice(0, paragrafo).trimEnd();
  }
  const frase = Math.max(cabe.lastIndexOf(". "), cabe.lastIndexOf("! "), cabe.lastIndexOf("? "));
  if (frase > 0) {
    return cabe.slice(0, frase + 1).trimEnd();
  }
  // Sem parágrafo nem frase: corta na última palavra inteira (a palavra que termina no limite cabe).
  const proximo = texto[max];
  if (proximo === undefined || /\s/.test(proximo)) {
    return cabe.trimEnd();
  }
  const espaco = cabe.lastIndexOf(" ");
  return (espaco > 0 ? cabe.slice(0, espaco) : cabe).trimEnd();
}

// ---------------------------------------------------------------------------------------------
// Tudo junto
// ---------------------------------------------------------------------------------------------

/** Vai ao fim do aviso de valor quando a resposta tem horário com ponto. */
export const AVISO_DO_HORARIO_COM_PONTO = " Se o número for um horário, escreva com h, como 14h30.";

/** Número com forma de hora com ponto ("14.30", "9.05", "23.59"): até 23 e de 00 a 59. */
const HORA_COM_PONTO = /(?<![\d.,:/])(?:[01]?\d|2[0-3])\.[0-5]\d(?!\d|[.,:/]\d)/u;

/** O texto tem algum número com forma de hora com ponto. A guarda não muda: só serve ao aviso. */
export function citaHoraComPonto(texto: string): boolean {
  return HORA_COM_PONTO.test(prepararParaValores(texto));
}

/**
 * Acréscimo ao aviso ao modelo quando a barra veio SÓ da estimativa sem moeda (conversa com orçamentos
 * ligados): o número pode ser um horário ou uma quantidade e o modelo precisa saber como escrevê-lo.
 */
export const AVISO_DA_ESTIMATIVA_SEM_MOEDA =
  "Se o número for um horário, escreva com h (ex.: 14h); se for uma quantidade, diga a unidade (ex.: 2 aparelhos).";

/**
 * Aviso ao modelo quando a barra veio SÓ do "grátis" sem dizer o quê (o motivo de valor é o de sempre).
 * Sem ele, o modelo não sabe o que consertar: repete "é gratuito" sem o nome e a conversa cala.
 */
export const AVISO_DA_GRATUIDADE =
  "Sua resposta foi barrada: ela diz que algo é grátis sem dizer o quê, ou dá de graça um serviço. Se for estacionamento, wi-fi, internet, café ou água, e isso estiver nas informações ou nas respostas do negócio, escreva o nome dele junto da palavra grátis, na mesma frase (por exemplo: 'o estacionamento é gratuito'). Serviço nunca é de graça. Reescreva a resposta ao cliente.";

/**
 * A resposta foi barrada só porque a conversa tem orçamentos ligados e o número não tem moeda? Vale
 * quando o mesmo texto passaria pelos valores sem a entrada `orcamentosLigados`.
 */
export function barradaSoPelaEstimativa(entrada: EntradaGuardas): boolean {
  if (entrada.orcamentosLigados !== true) {
    return false;
  }
  const comEstimativa = aplicarGuardas(entrada);
  if (comEstimativa.ok || !MOTIVOS_DE_VALOR.has(comEstimativa.motivo)) {
    return false;
  }
  const { orcamentosLigados: _ligados, ...semEstimativa } = entrada;
  const semEntrada = aplicarGuardas(semEstimativa);
  return semEntrada.ok || !MOTIVOS_DE_VALOR.has(semEntrada.motivo);
}

const MOTIVOS_DE_VALOR: ReadonlySet<MotivoBarrado> = new Set([
  "valor_fora_da_tabela",
  "valor_com_precos_desligados",
  "valor_minimo_sem_a_partir_de",
]);

export function aplicarGuardas(entrada: EntradaGuardas): ResultadoGuardas {
  const { texto } = entrada;

  // C2 (contato de pagamento): primeiro. Os endereços de internet saem antes (o link já é conferido
  // pela guarda de endereço, e tem algarismos que seriam lidos como telefone).
  if (
    entrada.contatosPermitidos !== undefined &&
    citaContatoForaDaLista(trocarEnderecos(texto, " "), entrada.contatosPermitidos)
  ) {
    return { ok: false, motivo: "contato_do_modelo" };
  }
  // Percentual e valor leem o texto sem os contatos da empresa (um telefone da empresa não é valor).
  // Sem a lista, é o texto inteiro, como antes.
  const paraValor =
    entrada.contatosPermitidos !== undefined
      ? semContatosPermitidos(texto, entrada.contatosPermitidos)
      : texto;

  // R4: percentual só se for o de um desconto liberado; valor só se for preço de tabela (fixo, ou a
  // soma de dois), mínimo dito como mínimo ou valor liberado deste cliente; preços desligados:
  // nenhum, salvo os liberados.
  if (
    citaPercentual(paraValor) &&
    !percentuaisTodosLiberados(paraValor, entrada.percentuaisLiberados ?? [])
  ) {
    return { ok: false, motivo: "percentual" };
  }
  const comEstimativa = entrada.orcamentosLigados === true;
  const valores = valoresCitadosComContexto(paraValor, comEstimativa);
  const naoConferivel = citaValorNaoConferivel(paraValor, comEstimativa);
  if (valores.length > 0 || naoConferivel) {
    const liberados = new Set(entrada.valoresLiberadosCentavos ?? []);
    const tabela = valoresPermitidos(entrada.precosCentavos);
    const minimos = new Set(entrada.precosMinimosCentavos ?? []);
    let foraDaTabela = naoConferivel;
    let minimoSemExpressao = false;
    let barrado = naoConferivel;
    for (const v of valores) {
      if (liberados.has(v.valor)) {
        continue;
      }
      if (entrada.informarPrecos) {
        if (tabela.has(v.valor)) {
          continue;
        }
        if (minimos.has(v.valor)) {
          // O mínimo só vale dito como mínimo ("a partir de R$ 180"); nunca somado a outro valor.
          if (terminaEmAPartirDe(v.antes.replace(MARCADOR_ANTES, ""))) {
            continue;
          }
          minimoSemExpressao = true;
          barrado = true;
          continue;
        }
      }
      foraDaTabela = true;
      barrado = true;
    }
    if (barrado) {
      if (!entrada.informarPrecos) {
        return { ok: false, motivo: "valor_com_precos_desligados" };
      }
      return {
        ok: false,
        motivo:
          foraDaTabela || !minimoSemExpressao
            ? "valor_fora_da_tabela"
            : "valor_minimo_sem_a_partir_de",
      };
    }
  }

  // R7.
  if (negaSerAssistenteVirtual(texto)) {
    return { ok: false, motivo: "negacao_de_ser_assistente_virtual" };
  }

  // C2: endereço de internet fora da lista da empresa, ou o modelo fingir que mandou o link.
  if (
    entrada.enderecosPermitidos !== undefined &&
    citaEnderecoForaDaLista(texto, entrada.enderecosPermitidos)
  ) {
    return { ok: false, motivo: "endereco_do_modelo" };
  }
  // C2: pagamento ou horário afirmado com a reserva do cliente ainda sem pagamento.
  if (
    entrada.reservaSemPagamento !== undefined &&
    afirmaPagamento(texto, entrada.reservaSemPagamento)
  ) {
    return { ok: false, motivo: "pagamento_afirmado" };
  }

  const ajustes: Ajuste[] = [];
  let saida = texto;

  // Tamanho: corta no último parágrafo inteiro.
  if (saida.length > RESPOSTA_MAX_CARACTERES) {
    saida = cortarResposta(saida);
    ajustes.push("cortado");
  }

  // R5: o cliente precisa ver a hora e o dia da proposta antes de dizer "sim". Confere depois do
  // corte (o corte não pode levar a hora embora) e o rodapé nunca é o que se corta.
  const resumo = entrada.resumoDaProposta;
  if (resumo !== null && !textoMostraAProposta(saida, resumo)) {
    const rodape = `\n\nResumo: ${resumo}. Posso confirmar?`;
    if (saida.length + rodape.length > RESPOSTA_MAX_CARACTERES) {
      saida = cortarResposta(saida, RESPOSTA_MAX_CARACTERES - rodape.length);
      if (!ajustes.includes("cortado")) {
        ajustes.push("cortado");
      }
    }
    saida = `${saida.trimEnd()}${rodape}`;
    ajustes.push("resumo_completado");
  }
  return { ok: true, texto: saida, ajustes };
}
