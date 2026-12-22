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
