import { formatarReais } from "../dominio/dinheiro.ts";
import { type ConteudoLigada, linhaDoServico } from "../dominio/ligar-secretaria.ts";
import type { LinhaDaMudanca } from "../dominio/mudancas.ts";
import { html } from "../web/html.ts";
import type { MensagemEmail } from "./enviador.ts";

/** Validade do link (30 minutos, igual ao banco). Texto só para o e-mail. */
const VALIDADE_TEXTO = "30 minutos";

/**
 * Link de redefinição/definição de senha. Construído SEMPRE a partir de PAINEL_URL_BASE (config),
 * nunca do cabeçalho Host da requisição: um Host malicioso não muda o link.
 */
export function linkRedefinicao(painelUrlBase: string, token: string): string {
  const url = new URL("/redefinir", painelUrlBase);
  url.searchParams.set("t", token);
  return url.toString();
}

export interface DadosModelo {
  readonly para: string;
  readonly nome: string;
  readonly token: string;
  readonly painelUrlBase: string;
}

/** Convite de conta nova: o destinatário define a senha pelo mesmo fluxo da redefinição. */
export function modeloConvite(d: DadosModelo): MensagemEmail {
  const link = linkRedefinicao(d.painelUrlBase, d.token);
  const texto = [
    `Olá, ${d.nome}.`,
    "",
    "Criamos o seu acesso ao painel da Axiordos. Para definir a sua senha, abra o link abaixo.",
    `O link vale por ${VALIDADE_TEXTO} e só pode ser usado uma vez.`,
    "",
    link,
    "",
    "Se você não esperava este convite, ignore esta mensagem.",
  ].join("\n");
  const corpo = html`<p>Olá, ${d.nome}.</p>
<p>Criamos o seu acesso ao painel da Axiordos. Para definir a sua senha, use o link abaixo. O link vale por ${VALIDADE_TEXTO} e só pode ser usado uma vez.</p>
<p><a href="${link}">Definir minha senha</a></p>
<p>Se você não esperava este convite, ignore esta mensagem.</p>`;
  return {
    para: d.para,
    assunto: "Defina a sua senha no painel da Axiordos",
    texto,
    html: corpo.valor,
  };
}

/** Pedido de redefinição de senha esquecida. */
export function modeloRedefinicao(d: DadosModelo): MensagemEmail {
  const link = linkRedefinicao(d.painelUrlBase, d.token);
  const texto = [
    `Olá, ${d.nome}.`,
    "",
    "Recebemos um pedido para redefinir a sua senha no painel da Axiordos. Para escolher uma nova, abra o link abaixo.",
    `O link vale por ${VALIDADE_TEXTO} e só pode ser usado uma vez.`,
    "",
    link,
    "",
    "Se não foi você, ignore esta mensagem: a sua senha continua a mesma.",
  ].join("\n");
  const corpo = html`<p>Olá, ${d.nome}.</p>
<p>Recebemos um pedido para redefinir a sua senha no painel da Axiordos. O link vale por ${VALIDADE_TEXTO} e só pode ser usado uma vez.</p>
<p><a href="${link}">Escolher uma nova senha</a></p>
<p>Se não foi você, ignore esta mensagem: a sua senha continua a mesma.</p>`;
  return {
    para: d.para,
    assunto: "Redefinição de senha no painel da Axiordos",
    texto,
    html: corpo.valor,
  };
}

/** Assunto fixo do aviso de mudança de dinheiro: nada de dado nele. */
export const ASSUNTO_MUDANCA_DE_DINHEIRO = "Mudança de preço ou desconto na sua secretária";

/** Link do histórico, montado a partir de PAINEL_URL_BASE. É o único endereço do aviso. */
export function linkDoHistorico(painelUrlBase: string): string {
  return new URL("/painel/secretaria/historico", painelUrlBase).toString();
}

export interface DadosMudancaDeDinheiro {
  readonly para: string;
  readonly nome: string;
  readonly autorNome: string;
  /** Quando a mudança foi feita, já formatado no fuso da empresa ("05/01/2027 às 09:30"). */
  readonly quando: string;
  readonly linhas: readonly LinhaDaMudanca[];
  readonly painelUrlBase: string;
}

/** Caracteres de controle (inclui \r, \n, U+2028 e U+2029) viram um espaço: nada quebra a linha do cabeçalho. */
const CONTROLE = /[\p{Cc}\u2028\u2029]+/gu;
const sanear = (texto: string): string => texto.replace(CONTROLE, " ");

/** Aviso de mudança de dinheiro (fatia 2.1c-1, PR B): conta o que mudou e leva ao histórico, sem link de desfazer. */
export function modeloMudancaDeDinheiro(d: DadosMudancaDeDinheiro): MensagemEmail {
  const nome = sanear(d.nome);
  const autorNome = sanear(d.autorNome);
  const linhas = d.linhas.map((l) => ({
    rotulo: sanear(l.rotulo),
    antes: sanear(l.antes),
    depois: sanear(l.depois),
  }));
  const link = linkDoHistorico(d.painelUrlBase);
  const texto = [
    `Olá, ${nome}.`,
    "",
    `${autorNome} mudou preço ou desconto da sua secretária por mensagem, em ${d.quando}.`,
    "",
    ...linhas.map((l) => `${l.rotulo}: de ${l.antes} para ${l.depois}`),
    "",
    "Para ver o histórico, entre no painel:",
    link,
    "",
    "Não foi você? Entre no painel e toque em Desfazer.",
  ].join("\n");
  const corpo = html`<p>Olá, ${nome}.</p>
<p>${autorNome} mudou preço ou desconto da sua secretária por mensagem, em ${d.quando}.</p>
<ul>
${linhas.map((l) => html`<li>${l.rotulo}: de ${l.antes} para ${l.depois}</li>`)}
</ul>
<p>Para ver o histórico, entre no painel:</p>
<p><a href="${link}">Abrir o histórico de mudanças</a></p>
<p>Não foi você? Entre no painel e toque em Desfazer.</p>`;
  return {
    para: d.para,
    assunto: ASSUNTO_MUDANCA_DE_DINHEIRO,
    texto,
    html: corpo.valor,
  };
}

/** Assunto do e-mail da primeira ligação: nada de dado nele. */
export const ASSUNTO_SECRETARIA_LIGADA = "Sua secretária foi ligada: confira os preços";

export interface DadosSecretariaLigada {
  readonly para: string;
  readonly nome: string;
  /** Quando a secretária foi ligada, já formatado no fuso da empresa ("05/01/2027 às 09:30"). */
  readonly quando: string;
  readonly conteudo: ConteudoLigada;
  readonly painelUrlBase: string;
}

/**
 * E-mail da primeira ligação (fatia 2.1c-2, R20): diz quem ligou e lista os preços que a secretária
 * usa, como estavam quando ela foi ligada. Todo texto passa por `sanear` e pelo `html` (escapado).
 */
export function modeloSecretariaLigada(d: DadosSecretariaLigada): MensagemEmail {
  const nome = sanear(d.nome);
  const { conteudo } = d;
  const autorNome = sanear(conteudo.autorNome);
  const linhas = conteudo.servicos.map((s) => sanear(linhaDoServico(s)));
  const mostrados = conteudo.servicos.length;
  const aviso =
    conteudo.totalServicos > mostrados
      ? `Mostramos ${mostrados} de ${conteudo.totalServicos} serviços. A lista completa está no painel.`
      : null;
  const descontoGeral = conteudo.descontoMaximoPct;
  const comDescontoProprio = conteudo.servicos.some((s) => s.descontoMaximoPct !== null);
  const linhaDesconto = comDescontoProprio
    ? descontoGeral === 0
      ? "Nos outros serviços, a secretária não dá desconto sozinha."
      : `Desconto máximo nos outros serviços: ${descontoGeral}%.`
    : descontoGeral === 0
      ? "Desconto: a secretária não dá desconto sozinha."
      : `Desconto máximo: ${descontoGeral}%.`;
  // Valor que o dono decide (R19). Ausente = aviso de antes desta versão: sem a linha.
  const limite = conteudo.limiteDonoCentavos;
  const linhaLimite =
    limite === undefined
      ? null
      : `Valor acima do qual o dono decide: ${limite === null ? "sem limite" : formatarReais(limite)}.`;
  const link = new URL("/painel/secretaria", d.painelUrlBase).toString();
  const texto = [
    `Olá, ${nome}.`,
    "",
    `${autorNome} ligou a sua secretária em ${d.quando}. Ela responde os clientes no WhatsApp da empresa assim que ele estiver conectado.`,
    "",
    "Estes são os preços cadastrados:",
    ...linhas,
    ...(aviso === null ? [] : [aviso]),
    linhaDesconto,
    ...(linhaLimite === null ? [] : [linhaLimite]),
    "",
    "Para conferir ou mudar, entre no painel:",
    link,
    "",
    "Não foi você? Entre no painel e toque em Desligar.",
  ].join("\n");
  const corpo = html`<p>Olá, ${nome}.</p>
<p>${autorNome} ligou a sua secretária em ${d.quando}. Ela responde os clientes no WhatsApp da empresa assim que ele estiver conectado.</p>
<p>Estes são os preços cadastrados:</p>
<ul>
${linhas.map((l) => html`<li>${l}</li>`)}
</ul>
${aviso === null ? "" : html`<p>${aviso}</p>`}
<p>${linhaDesconto}</p>
${linhaLimite === null ? "" : html`<p>${linhaLimite}</p>`}
<p>Para conferir ou mudar, entre no painel:</p>
<p><a href="${link}">Abrir a secretária no painel</a></p>
<p>Não foi você? Entre no painel e toque em Desligar.</p>`;
  return {
    para: d.para,
    assunto: ASSUNTO_SECRETARIA_LIGADA,
    texto,
    html: corpo.valor,
  };
}
