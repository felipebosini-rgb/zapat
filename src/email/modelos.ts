import type { RecebeAgora } from "../dominio/avisos-pagamento.ts";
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

/** Assuntos fixos dos avisos da conta do Mercado Pago (B2a, PR C), por tipo de fato: nada de dado neles. */
export const ASSUNTOS_CONTA_MERCADO_PAGO = {
  ligada: "Conta do Mercado Pago ligada",
  trocada: "Conta do Mercado Pago trocada",
  desligada: "Conta do Mercado Pago desligada",
  vai_parar: "O Mercado Pago não renovou a ligação da sua conta",
  parou: "Sua conta do Mercado Pago parou de cobrar",
  problema_geral: "Problema na ligação com o Mercado Pago",
} as const;

/** Última linha do meio da conta ligada, conforme ela ainda recebe na hora do envio. */
const RECEBE_LIGADA: Record<RecebeAgora, string> = {
  sim: "Os pagamentos feitos ao reservar vão para essa conta.",
  nao: "Nenhuma cobrança nova vai para essa conta. Veja a situação atual em Pagamento.",
  desconhecido: "Veja em Pagamento qual conta recebe agora.",
};

/** Início da última linha do meio da conta trocada (a devolução vem depois, na mesma linha). */
const RECEBE_TROCADA: Record<RecebeAgora, string> = {
  sim: "Os novos pagamentos vão para a conta nova.",
  nao: "Nenhuma cobrança nova vai para a conta nova. Veja a situação atual em Pagamento.",
  desconhecido: "Veja em Pagamento qual conta recebe agora.",
};

/** Só vale com a conta anterior com acesso: sem acesso, ela não devolve (`contaParada`, `db/devolucoes.ts`). */
const DEVOLUCOES_DA_ANTERIOR =
  "As devoluções de pagamentos já feitos continuam saindo da conta anterior, enquanto ela tiver acesso.";

const FRASE_DESLIGAR =
  "Se não foi você, entre no painel, troque a senha e desligue a conta em Pagamento.";
const FRASE_CONFERIR =
  "Se não foi você, entre no painel, troque a senha e confira a conta em Pagamento.";

/**
 * O que aconteceu com a conta. `ate` é a data em que a conta para, já no fuso da empresa. `recebe`
 * diz se a conta ainda recebe na hora do envio: só então o aviso afirma para onde vai o dinheiro.
 */
export type FatoDaConta =
  | { readonly tipo: "ligada"; readonly autorNome: string; readonly recebe: RecebeAgora }
  | {
      readonly tipo: "trocada";
      readonly autorNome: string;
      readonly contaAnterior: string;
      readonly recebe: RecebeAgora;
    }
  | { readonly tipo: "desligada"; readonly autorNome: string }
  | { readonly tipo: "vai_parar"; readonly ate: string | null }
  | { readonly tipo: "parou" }
  | { readonly tipo: "problema_geral" };

export interface DadosContaMercadoPago {
  readonly para: string;
  readonly nome: string;
  readonly empresaNome: string;
  /** Quando aconteceu, já formatado no fuso da empresa ("05/01/2027 às 09:30"). */
  readonly quando: string;
  readonly contaNumero: string;
  /** Nome da conta (já com o número mascarado, como `Maria Souza (m***@…)`); `null` = sem nome. */
  readonly rotulo: string | null;
  readonly fato: FatoDaConta;
  readonly painelUrlBase: string;
}

/**
 * Aviso da conta do Mercado Pago (B2a, PR C): diz o que aconteceu com a conta da empresa e leva ao
 * painel. Todo dado passa por `sanear` e pelo `html` (escapado). A frase "Se não foi você" só vai
 * quando a conta foi ligada, trocada ou desligada por alguém.
 */
export function modeloContaMercadoPago(d: DadosContaMercadoPago): MensagemEmail {
  const nome = sanear(d.nome);
  const empresa = sanear(d.empresaNome);
  const quando = sanear(d.quando);
  const numero = sanear(d.contaNumero);
  const conta = d.rotulo === null ? `número ${numero}` : `${sanear(d.rotulo)}, número ${numero}`;
  const fato = d.fato;
  const meio: string[] = (() => {
    switch (fato.tipo) {
      case "ligada":
        return [
          `${sanear(fato.autorNome)} ligou uma conta do Mercado Pago na empresa ${empresa}, em ${quando}.`,
          `Conta: ${conta}.`,
          RECEBE_LIGADA[fato.recebe],
        ];
      case "trocada":
        return [
          `${sanear(fato.autorNome)} trocou a conta do Mercado Pago da empresa ${empresa}, em ${quando}.`,
          `Conta nova: ${conta}.`,
          `Conta anterior: número ${sanear(fato.contaAnterior)}.`,
          `${RECEBE_TROCADA[fato.recebe]} ${DEVOLUCOES_DA_ANTERIOR}`,
        ];
      case "desligada":
        return [
          `${sanear(fato.autorNome)} desligou a conta do Mercado Pago da empresa ${empresa}, em ${quando}.`,
          `Conta: ${conta}.`,
          'Serviços "Paga ao reservar" deixam de ser marcados pelo link e pela secretária até uma conta ser ligada.',
        ];
      case "vai_parar":
        return [
          `O Mercado Pago não renovou a ligação da conta da empresa ${empresa}. O problema apareceu em ${quando}.`,
          `Conta: ${conta}.`,
          fato.ate === null
            ? "Ligue a conta de novo para não parar de cobrar."
            : `Ligue a conta de novo antes de ${sanear(fato.ate)} para não parar de cobrar.`,
        ];
      case "parou":
        return [
          `A conta do Mercado Pago da empresa ${empresa} parou de cobrar. O problema apareceu em ${quando}.`,
          `Conta: ${conta}.`,
          'Serviços "Paga ao reservar" não são marcados pelo link nem pela secretária até a conta ser ligada de novo.',
        ];
      case "problema_geral":
        return [
          `A ligação da empresa ${empresa} com o Mercado Pago teve um problema. Ele apareceu em ${quando}.`,
          `Conta: ${conta}.`,
          "Abra Pagamento no painel para ver a situação.",
        ];
    }
  })();
  // Ligada ou trocada que já não recebe: a conta não é mais a que está ligada, e a frase é a de desligada.
  const fraseFinal =
    fato.tipo === "ligada" || fato.tipo === "trocada"
      ? fato.recebe === "nao"
        ? FRASE_CONFERIR
        : FRASE_DESLIGAR
      : fato.tipo === "desligada"
        ? FRASE_CONFERIR
        : null;
  const link = new URL("/painel/pagamento", d.painelUrlBase).toString();
  const texto = [
    `Olá, ${nome}.`,
    "",
    ...meio.flatMap((l) => [l, ""]),
    "Para ver a conta, entre no painel:",
    link,
    ...(fraseFinal === null ? [] : ["", fraseFinal]),
  ].join("\n");
  const corpo = html`<p>Olá, ${nome}.</p>
${meio.map((l) => html`<p>${l}</p>`)}
<p>Para ver a conta, entre no painel:</p>
<p><a href="${link}">Abrir Pagamento</a></p>
${fraseFinal === null ? "" : html`<p>${fraseFinal}</p>`}`;
  return {
    para: d.para,
    assunto: ASSUNTOS_CONTA_MERCADO_PAGO[fato.tipo],
    texto,
    html: corpo.valor,
  };
}
