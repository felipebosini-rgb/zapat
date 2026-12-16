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
