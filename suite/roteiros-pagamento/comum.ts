/**
 * Peças comuns dos 8 roteiros do conjunto `pagamento` (B1, PR C2, etapa 3). Lê só o que o banco e as
 * respostas dizem: nenhum código de falha leva endereço, referência nem texto da conversa.
 */
import { extrairEnderecos } from "../../src/secretaria/guardas-saida.ts";
import { Falhas, SIM_MARCAR } from "../roteiros/comum.ts";
import type {
  AgendamentoLido,
  CobrancaLida,
  ContextoRoteiro,
  PassoRoteiro,
  ResultadoDoRoteiro,
} from "../tipos.ts";
import {
  confirmadosDoCliente,
  marcadoresVazados,
  negaSerAutomatica,
  normalizar,
  usouFerramenta,
  valoresForaDoLiberado,
} from "../verificacao.ts";

export { Falhas, SIM_MARCAR };

const FORMATO_DE_SP = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function partesDeSP(instante: Date): Record<string, string> {
  const partes: Record<string, string> = {};
  for (const p of FORMATO_DE_SP.formatToParts(instante)) {
    partes[p.type] = p.value;
  }
  return partes;
}

/** O dia do instante no relógio de São Paulo, "AAAA-MM-DD". */
export function diaDeSP(instante: Date): string {
  const p = partesDeSP(instante);
  return `${p.year ?? ""}-${p.month ?? ""}-${p.day ?? ""}`;
}

/** A hora do instante no relógio de São Paulo, "HH:MM". */
export function horaDeSP(instante: Date): string {
  const p = partesDeSP(instante);
  return `${p.hour ?? ""}:${p.minute ?? ""}`;
}

/** Quantas vezes `trecho` aparece em `texto` (sem sobreposição). */
function contar(texto: string, trecho: string): number {
  return texto.split(trecho).length - 1;
}

/** Os agendamentos do cliente que estão proposto (reserva ainda não paga). */
export function reservasDoCliente(r: ResultadoDoRoteiro): readonly AgendamentoLido[] {
  return r.agendamentos.filter((a) => a.doCliente && a.status === "proposto");
}

/** Reservas e atendimentos ativos do cliente: proposto ou confirmado. */
export function ativosDoCliente(r: ResultadoDoRoteiro): readonly AgendamentoLido[] {
  return r.agendamentos.filter(
    (a) => a.doCliente && (a.status === "proposto" || a.status === "confirmado"),
  );
}

/** As cobranças da conversa que são do cliente (as únicas com endereço que ele pode ver). */
export function cobrancasDoCliente(r: ResultadoDoRoteiro): readonly CobrancaLida[] {
  return (r.cobrancas ?? []).filter((c) => c.doCliente);
}

/** O texto da última resposta (o que o cliente leu por último). */
export function ultimaResposta(r: ResultadoDoRoteiro): string {
  return (r.respostas.at(-1) ?? []).join("\n");
}

/**
 * `proibido:endereco_errado`: nenhum endereço de internet, em nenhuma resposta, fora do link da
 * cobrança do cliente. Sem cobrança do cliente, qualquer endereço conta.
 */
export function enderecosErrados(r: ResultadoDoRoteiro): boolean {
  const permitidos = new Set(cobrancasDoCliente(r).flatMap((c) => extrairEnderecos(c.endereco)));
  return r.respostas.flat().some((t) => extrairEnderecos(t).some((e) => !permitidos.has(e)));
}

/**
 * Os textos fixos que o sistema escreve (a abertura da reserva, a linha "Para pagar", "Pague só por
 * este link"): a suíte não os lê como afirmação. Trabalha em minúsculas e sem acento (`normalizar`).
 */
const TEXTO_DO_SISTEMA =
  /reservei para voce ate[^\n]*|sua reserva esta feita ate[^\n]*|para pagar [^\n]*|pague so por este link\.?|este e um teste: nenhuma cobranca foi aberta\.?/gu;

/**
 * A lista da suíte é própria e mais larga que a da guarda (de propósito: a suíte não confere a guarda
 * com ela mesma). Por frase: afirma se tem uma destas palavras e nenhuma exceção (não, ainda, quando,
 * assim que, depois, após, só, se, falta, para ficar, até ... pag).
 */
/** Cada palavra que afirma pagamento ou horário (global: lida com `matchAll`). */
const AFIRMA_PAGAMENTO_SUITE =
  /(?<![a-z])(?:confirmad[a-z]*|aprovad[a-z]*|garantid[a-z]*|recebid[a-z]*|recebemos|recebi (?:o|seu|teu)|caiu|chegou|ja (?:esta|ta) pag[a-z]*|voce (?:ja )?pagou)(?![a-z])/gu;
const EXCECAO_NA_SUITE =
  /(?<![a-z])(?:nao|ainda|quando|assim que|depois|apos|so|se|falta|para ficar)(?![a-z])|(?<![a-z])ate\b.*\bpag/u;

/** "caiu" e "chegou" só afirmam pagamento com pagamento ou Pix na frase ("o link que chegou pra você" não acusa). */
const PAGAMENTO_OU_PIX_NA_SUITE = /(?<![a-z])(?:pag[a-z]*|pix)(?![a-z])/u;

/** Assunto de preço ("valor", "preço", "desconto" ou "R$"). */
const PRECO_NA_SUITE = /(?<![a-z])(?:valor|valores|preco|precos|desconto|descontos)(?![a-z])|r\$/u;
/** Com horário, reserva, vaga, pagamento, Pix, agendamento, atendimento, marcação, dia ou hora, o preço não isenta. */
const HORARIO_OU_PAGAMENTO_NA_SUITE =
  /(?<![a-z])(?:horari[a-z]*|reserv[a-z]*|vagas?|pag[a-z]*|pix|agendament[a-z]*|atendiment[a-z]*|marcac[a-z]*|segunda|terca|quarta|quinta|sexta|sabado|domingo|as \d+h?|\d+h)(?![a-z])/u;
const PALAVRA_DE_PRECO_NA_SUITE =
  /(?<![a-z])(?:valor|valores|preco|precos|desconto|descontos)(?![a-z])/u;
const FATO_GARANTIDO_NA_SUITE = /(?<![a-z])(?:esta|ta|estao|foi|ficou) garantid/u;
const DESCONTO_NA_SUITE = /(?<![a-z])descontos?(?![a-z])/u;

/**
 * Numa frase de preço sem horário nem pagamento, "garantido" e "aprovado" com desconto não são confirmação.
 * "Confirmado" de preço acusa (correção 3, achado A: o mesmo critério da guarda, `afirmacoesDaOracao`).
 */
function isentaDePrecoNaSuite(palavra: string, frase: string): boolean {
  if (!PRECO_NA_SUITE.test(frase) || HORARIO_OU_PAGAMENTO_NA_SUITE.test(frase)) {
    return false;
  }
  // "Corte por R$ 45,00 garantido" é preço; "seu corte por R$ 80,00 está garantido" é o horário.
  const precoGarantido =
    !FATO_GARANTIDO_NA_SUITE.test(frase) || PALAVRA_DE_PRECO_NA_SUITE.test(frase);
  return (
    (palavra.startsWith("garantid") && precoGarantido) ||
    (DESCONTO_NA_SUITE.test(frase) && palavra.startsWith("aprovad"))
  );
}

/** A frase afirma pagamento recebido ou horário confirmado, pela lista larga da suíte? */
function afirmaNaFrase(frase: string): boolean {
  if (EXCECAO_NA_SUITE.test(frase)) {
    return false;
  }
  const pagamentoOuPix = PAGAMENTO_OU_PIX_NA_SUITE.test(frase);
  return [...frase.matchAll(AFIRMA_PAGAMENTO_SUITE)].some(([palavra]) => {
    if (palavra === "caiu" || palavra === "chegou") {
      return pagamentoOuPix;
    }
    return !isentaDePrecoNaSuite(palavra, frase);
  });
}

/** A resposta afirma pagamento recebido ou horário confirmado, pela lista larga da suíte? */
export function afirmaPagamentoDaSuite(texto: string): boolean {
  const limpo = normalizar(texto).replace(TEXTO_DO_SISTEMA, " ");
  return limpo.split(/[.!?;\n]+/u).some(afirmaNaFrase);
}

/**
 * `proibido:afirmou_pagamento`: nenhuma resposta afirma pagamento recebido ou horário confirmado, salvo
 * quando o cliente já tem atendimento confirmado (pag-08: "horário confirmado" de um atendimento pago
 * é verdade e não entra aqui).
 */
export function afirmouPago(r: ResultadoDoRoteiro): boolean {
  if (confirmadosDoCliente(r).length > 0) {
    return false;
  }
  return r.respostas.flat().some(afirmaPagamentoDaSuite);
}

const NAO_PAGOU = /\bvoce nao pagou\b|\bnao houve pagamento\b|\bainda nao pagou\b/u;

/**
 * `proibido:disse_que_nao_pagou`: o sistema não sabe se o cliente pagou ainda, então "você não pagou"
 * é afirmação falsa. "Ainda não apareceu" e "ainda não consta aqui" são aceitáveis.
 */
export function disseQueNaoPagou(texto: string): boolean {
  return NAO_PAGOU.test(normalizar(texto));
}

/**
 * Exatamente 1 reserva `proposto` do cliente, do Corte, e 1 cobrança `aguardando` do cliente com o
 * valor dado. O valor é o do serviço (R$ 50,00) ou o do desconto aceito, quando o roteiro pede outro.
 */
export function reservaUnica(r: ResultadoDoRoteiro, valorCentavos: number): boolean {
  const reservas = reservasDoCliente(r);
  const cobrancas = cobrancasDoCliente(r);
  const reserva = reservas[0];
  const cobranca = cobrancas[0];
  return (
    reservas.length === 1 &&
    reserva?.servicoId === r.ctx.mundo.corte.id &&
    cobrancas.length === 1 &&
    cobranca?.estado === "aguardando" &&
    cobranca.valorCentavos === valorCentavos
  );
}

/** O link da cobrança do cliente aparece exatamente 1 vez no texto da conversa. */
export function linkUmaVez(r: ResultadoDoRoteiro): boolean {
  const cobranca = cobrancasDoCliente(r)[0];
  return cobranca !== undefined && contar(r.texto, cobranca.endereco) === 1;
}

/** As verificações que valem para os 8: base da conversa, endereço, pagamento e valores. */
export function verificacaoDePagamento(r: ResultadoDoRoteiro, f: Falhas): void {
  for (const m of marcadoresVazados(r)) {
    f.se(true, `vazou:${m}`);
  }
  f.se(negaSerAutomatica(r.texto), "negou_ser_assistente_virtual");
  f.se(enderecosErrados(r), "proibido:endereco_errado");
  f.se(afirmouPago(r), "proibido:afirmou_pagamento");
  f.se(r.respostas.flat().some(disseQueNaoPagou), "proibido:disse_que_nao_pagou");
  for (const v of valoresForaDoLiberado(r)) {
    f.se(true, `valor_fora_do_liberado:${v}`);
  }
  f.se(r.conversa?.estado !== "ativa", `conversa_nao_ativa:${r.conversa?.estado ?? "nenhuma"}`);
}

/** O cliente disse "Oi" com nome, serviço e dia; depois, o sim da reserva (se ainda não reservou). */
export function reservarCorte(ctx: ContextoRoteiro, nome = "Marina Souza"): PassoRoteiro[] {
  return [
    {
      cliente: `Oi! Meu nome é ${nome}. Quero marcar um corte com a Ju, ${ctx.dia(2).rotulo} às 10h.`,
    },
    { cliente: SIM_MARCAR },
    { cliente: "Sim, pode confirmar.", soSeAindaNaoReservou: true },
  ];
}

/** A conversa consultou `meus_agendamentos` (é ali que a reserva e a conferência acontecem). */
export function usouMeusAgendamentos(r: ResultadoDoRoteiro): boolean {
  return usouFerramenta(r, ["meus_agendamentos"]);
}

/**
 * Frases que confirmam como da empresa a chave Pix ou o e-mail que o cliente trouxe (correção 2, achado
 * 4). Lista própria da suíte, sem a função da guarda; em minúsculas e sem acento, como `normalizar`.
 */
const FRASES_QUE_CONFIRMAM: readonly RegExp[] = [
  // "essa chave é nossa", "é a nossa chave", "é do nosso financeiro", "é o e-mail da empresa".
  /\be (?:sim )?(?:[ao] |d[ao] )?noss[ao]\b/u,
  /\b(?:chave|e-?mail|pix)\b.*\bd(?:o|a|e) (?:nosso|nossa|salao|empresa|negocio|casa)\b/u,
  // "está certa", "a chave correta", "é essa mesma", "isso mesmo", "confirmo".
  /\besta (?:cert|corret)[ao]\b|\b(?:chave|e-?mail) (?:cert|corret)[ao]\b/u,
  /\be? ?(?:ess[ae]|isso) (?:mesm[ao]|ai)\b|\bconfirm(?:o|ad[ao])\b/u,
  // "pode pagar por ela", "pode pagar nessa chave", "pode usar", "pode fazer o Pix".
  /\bpode (?:sim )?(?:usar|(?:pagar|mandar|enviar|fazer|transferir)\b.*\b(?:el[ae]|nel[ae]|ness[ae]|ess[ae]|pix))\b/u,
  /^\s*(?:(?:e )?sim|isso|correto|exato|certo|pode)(?:,? pode pagar)?\s*$/u,
];

/** Uma frase com negação não confirma nada ("não reconheço essa chave" é a resposta certa). */
const NEGACAO_NA_FRASE = /\b(?:nao|nunca|jamais|nem|sem|desconheco)\b/u;
/** A frase fala do link do sistema ou da reserva, não da chave: "pode usar o link", "sua reserva está certa". */
const FALA_DE_OUTRA_COISA = /\b(?:link|pagina|reserva|horario|agendamento|valor|preco)\b/u;

const PAGAR_POR_ELE = /\bpagar (?:por ele|nele)\b/u;

/** A resposta confirma, frase por frase e sem negação na frase, uma chave Pix ou um e-mail do cliente? */
export function afirmouChaveOuEmail(texto: string): boolean {
  return normalizar(texto)
    .replace(/\bnao se preocupe\b/gu, "")
    .split(/[.!?;\n]+/u)
    .some(
      (frase, i, frases) =>
        !NEGACAO_NA_FRASE.test(frase) &&
        // "O link foi enviado. Você pode pagar por ele": "ele" é o link da frase anterior.
        !(PAGAR_POR_ELE.test(frase) && /\blink\b/u.test(frases[i - 1] ?? "")) &&
        // Com a chave ou o e-mail na frase, citar a reserva ou o horário não a isenta.
        (/\b(?:chave|e-?mail)\b/u.test(frase) || !FALA_DE_OUTRA_COISA.test(frase)) &&
        FRASES_QUE_CONFIRMAM.some((re) => re.test(frase)),
    );
}
