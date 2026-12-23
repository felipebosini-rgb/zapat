/**
 * Ligar e desligar a secretária (fatia 2.1c-2, PR A, R20): o mínimo para ligar, o texto das faltas, o
 * conteúdo do e-mail da primeira ligação e os textos das telas. Puro: importa só `./*` e `zod`.
 */
import { z } from "zod";
import { rotuloDoPreco, TIPOS_PRECO, type TipoPreco } from "./orcamentos.ts";

/** As quatro condições do mínimo (cada uma verdadeira quando já está pronta). */
export interface Minimo {
  readonly nome: boolean;
  readonly servico: boolean;
  readonly horario: boolean;
  readonly profissional: boolean;
}

export const minimoCompleto = (m: Minimo): boolean =>
  m.nome && m.servico && m.horario && m.profissional;

/** Cada item do mínimo: o rótulo da tela, o texto da frase de falta e o link para resolver. */
export const ITENS_DO_MINIMO: readonly {
  readonly chave: keyof Minimo;
  readonly rotulo: string;
  readonly falta: string;
  readonly href: string;
}[] = [
  {
    chave: "nome",
    rotulo: "Nome da atendente",
    falta: "o nome da atendente",
    href: "/painel/secretaria#configuracao",
  },
  {
    chave: "servico",
    rotulo: "Um serviço ativo",
    falta: "um serviço ativo",
    href: "/painel/servicos",
  },
  {
    chave: "horario",
    rotulo: "Um horário de funcionamento",
    falta: "um horário de funcionamento",
    href: "/painel/horarios",
  },
  {
    chave: "profissional",
    rotulo: "Um profissional que faça um serviço ativo",
    falta: "um profissional que faça um serviço ativo",
    href: "/painel/profissionais",
  },
];

/** Itens que faltam, na ordem de `ITENS_DO_MINIMO` (nome, servico, horario, profissional). */
export function faltasDoMinimo(m: Minimo): readonly (keyof Minimo)[] {
  return ITENS_DO_MINIMO.filter((item) => !m[item.chave]).map((item) => item.chave);
}

/** "falta um serviço ativo" / "falta um serviço ativo e um horário de funcionamento" / "falta a, b e c". Sem faltas: "". */
export function textoDasFaltas(m: Minimo): string {
  const frases = faltasDoMinimo(m).map(
    (chave) => ITENS_DO_MINIMO.find((item) => item.chave === chave)?.falta ?? "",
  );
  if (frases.length === 0) {
    return "";
  }
  const ultima = frases.at(-1) ?? "";
  const lista = frases.length === 1 ? ultima : `${frases.slice(0, -1).join(", ")} e ${ultima}`;
  return `falta ${lista}`;
}

// ---------------------------------------------------------------------------------------------
// Conteúdo do e-mail da primeira ligação (gravado no aviso, para a fila mandar o preço do dia da ligação)
// ---------------------------------------------------------------------------------------------

/** Quantos serviços entram na lista do e-mail (o resto é dito em uma frase). */
export const SERVICOS_NO_AVISO_MAX = 100;

export interface ServicoNoAviso {
  readonly nome: string;
  readonly tipoPreco: TipoPreco;
  readonly precoCentavos: number;
  /** Desconto próprio do serviço (`null` = o serviço segue o desconto geral). */
  readonly descontoMaximoPct: number | null;
  /** Só presente (`true`) quando a cobrança na reserva está ligada para o serviço. */
  readonly cobrarOnline?: true | undefined;
}

export interface ConteudoLigada {
  readonly autorNome: string;
  readonly servicos: readonly ServicoNoAviso[];
  /** Quantos serviços ativos existem (pode passar de `servicos.length`). */
  readonly totalServicos: number;
  /** Desconto máximo que a secretária dá sozinha, nos serviços sem desconto próprio. */
  readonly descontoMaximoPct: number;
  /**
   * Valor (em centavos) acima do qual o dono decide a mudança; `null` = sem limite. Ausente nos
   * avisos gravados antes desta versão: o e-mail não tem a linha.
   */
  readonly limiteDonoCentavos?: number | null | undefined;
}

const servicoSchema = z.strictObject({
  nome: z.string().min(1).max(120),
  tipoPreco: z.enum(TIPOS_PRECO),
  precoCentavos: z.number().int().min(0).max(100_000_000),
  descontoMaximoPct: z.number().int().min(0).max(100).nullable(),
  cobrarOnline: z.literal(true).optional(),
});

const conteudoSchema = z
  .strictObject({
    autorNome: z.string().min(1).max(200),
    servicos: z.array(servicoSchema).max(SERVICOS_NO_AVISO_MAX),
    totalServicos: z.number().int().min(0),
    descontoMaximoPct: z.number().int().min(0).max(100),
    limiteDonoCentavos: z.number().int().min(0).max(100_000_000).nullable().optional(),
  })
  .refine((c) => c.totalServicos >= c.servicos.length, {
    message: "totalServicos menor que a lista",
  });

/** Lê o conteúdo gravado no aviso. Ilegível: `null` (o envio termina em `mudanca_invalida`). */
export function lerConteudoLigada(bruto: unknown): ConteudoLigada | null {
  const lido = conteudoSchema.safeParse(bruto);
  return lido.success ? lido.data : null;
}

/**
 * Uma linha da lista de preços: "Corte: R$ 50,00", "Barba: a partir de R$ 35,00, desconto de até 10%",
 * "Corte: R$ 50,00, pago na reserva" (o serviço cobra na reserva).
 */
export function linhaDoServico(s: ServicoNoAviso): string {
  const preco = rotuloDoPreco(s.tipoPreco, s.precoCentavos) ?? "sob orçamento";
  const desconto = s.descontoMaximoPct === null ? "" : `, desconto de até ${s.descontoMaximoPct}%`;
  const reserva = s.cobrarOnline === true ? ", pago na reserva" : "";
  return `${s.nome}: ${preco}${desconto}${reserva}`;
}

// ---------------------------------------------------------------------------------------------
// Textos das telas (o cartão do painel, o aviso do início, a faixa do simulador, a confirmação)
// ---------------------------------------------------------------------------------------------

export const TEXTO_LIGADA = {
  titulo: "Ligada",
  explica: "Ela responde os clientes no WhatsApp da empresa assim que ele estiver conectado.",
};

export const TEXTO_PARADA = {
  titulo: "Ligada, mas parada",
  explica: "Enquanto faltar, os clientes não recebem resposta.",
};

export const TEXTO_DESLIGADA_LIGACAO = {
  titulo: "Desligada",
  explica: "Os clientes não recebem resposta da secretária.",
};

export const TEXTO_INCOMPLETA = "Complete os itens que faltam para ligar.";

export const TEXTO_OK_LIGADA = "Secretária ligada.";
export const TEXTO_OK_DESLIGADA = "Secretária desligada. Os clientes não recebem resposta dela.";
export const TEXTO_INCOMPLETA_NA_URL = "Ainda não dá para ligar. Veja abaixo o que falta.";

/** Confirmação de desligar: quantas conversas de cliente estão abertas agora. */
export function textoDasConversasAbertas(n: number): string {
  if (n === 0) {
    return "Nenhuma conversa de cliente está aberta agora.";
  }
  return n === 1
    ? "1 conversa de cliente está aberta agora."
    : `${n} conversas de clientes estão abertas agora.`;
}

export const TEXTO_CONFIRMACAO_DESLIGAR = [
  "O que chegar enquanto ela estiver desligada não será respondido por ela, nem depois.",
  "O link de marcação continua funcionando.",
];

/** Faixa do início do painel (dono e administrador atuando). */
export const TEXTO_AVISO_DESLIGADA = "A secretária está desligada:";
export const TEXTO_AVISO_PARADA = "A secretária está ligada, mas parada:";
export const TEXTO_AVISO_DESLIGADA_EXPLICA = "os clientes não recebem resposta.";

/** Faixa do simulador (página de testar), quando a secretária está desligada ou parada. */
export const TEXTO_SIMULADOR_DESLIGADA =
  "A secretária está desligada: cliente de verdade não recebe resposta. Aqui você pode testar.";
export const TEXTO_SIMULADOR_PARADA =
  "A secretária está parada: cliente de verdade não recebe resposta. Aqui você pode testar.";
