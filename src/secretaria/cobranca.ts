/**
 * Textos da cobrança na conversa (B1, PR C2): o que a secretária escreve quando reserva um serviço
 * pago e o que diz do link. Puro: sem banco e sem `src/pagamento`. O endereço do pagamento entra só
 * nestes textos prontos, depois do modelo; ele nunca passa pelo modelo.
 */
import { formatarReais } from "../dominio/dinheiro.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { AmbienteMp, SituacaoDaReserva } from "../dominio/pagamento.ts";
import type { Tom } from "../dominio/secretaria.ts";
import type { ReservaSemPagamento } from "./guardas-saida.ts";

/** O que a conversa usa da cobrança: o ambiente da conta e as ações, sem nada de banco. */
export interface CobrancaDaConversa {
  readonly ambiente: AmbienteMp;
  abrirPagamento(
    empresaId: EmpresaId,
    cobrancaId: string,
  ): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false }>;
  adiantarConferencia(empresaId: EmpresaId, cobrancaId: string): Promise<boolean>;
  enderecoDaPagina(referencia: string): string;
}

/** O que o histórico do modelo guarda no lugar do endereço: o modelo nunca vê o link de verdade. */
export const MARCA_DO_LINK = "(link enviado pelo sistema)";

/** Os campos de uma reserva que o texto usa (o que `PagamentoDaReserva` já diz). */
export interface ReservaParaTexto {
  readonly reservaRotulo: string;
  readonly servicoNome: string;
  readonly dia: string;
  readonly hora: string;
  readonly valorCentavos: number;
}

const DIAS_DA_SEMANA = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
] as const;

/** "2027-02-13" vira "sábado 13/02". O dia da semana sai da data pura, em UTC, sem fuso. */
export function diaPorExtenso(dia: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(dia);
  if (partes === null) {
    throw new RangeError("dia_invalido");
  }
  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const diaDoMes = Number(partes[3]);
  const semana = new Date(Date.UTC(ano, mes - 1, diaDoMes)).getUTCDay();
  const nome = DIAS_DA_SEMANA[semana] ?? "";
  return `${nome} ${String(diaDoMes).padStart(2, "0")}/${String(mes).padStart(2, "0")}`;
}

/**
 * O texto da reserva que o sistema manda logo depois do "sim" (o cliente não passa pelo modelo).
 * `endereco: null` é a conversa de teste com conta real: não há link e a linha "Pague só" não vai.
 * `outraVencida`: o cliente tem outra reserva que não foi paga, então avisa que vale só este link.
 */
export function textoDaReserva(
  tom: Tom,
  reserva: ReservaParaTexto,
  o: { readonly endereco: string | null; readonly outraVencida: boolean },
): string {
  const abertura = tom === "formal" ? "Sua reserva está feita até" : "Reservei para você até";
  const cabeca = `${abertura} ${reserva.reservaRotulo}: ${reserva.servicoNome}, ${diaPorExtenso(reserva.dia)} às ${reserva.hora}.`;
  const valor = formatarReais(reserva.valorCentavos);
  if (o.endereco === null) {
    return `${cabeca} O horário só fica confirmado depois do pagamento de ${valor}. Este é um teste: nenhuma cobrança foi aberta.`;
  }
  const linha = `${cabeca} O horário só fica confirmado depois do pagamento de ${valor}: ${o.endereco}`;
  return o.outraVencida ? `${linha}\nPague só por este link.` : linha;
}

/** A linha que a consulta de reservas manda junto da resposta, uma por reserva aguardando pagamento. */
export function linhaDePagamento(reserva: ReservaParaTexto, endereco: string): string {
  return `Para pagar ${reserva.servicoNome}, ${diaPorExtenso(reserva.dia)} às ${reserva.hora}, até ${reserva.reservaRotulo}: ${endereco}`;
}

/** Resposta quando a guarda barra de novo a afirmação de pagamento: o sistema confere e diz isso. */
export const TEXTO_CONFERINDO_PAGAMENTO =
  "Estou conferindo o pagamento. A página do link mostra a situação.";

/** Resposta quando o cliente pede um endereço que o negócio não tem. */
export const TEXTO_SEM_ENDERECO =
  "Não tenho esse endereço por aqui. Posso ajudar com serviços, horários e agendamentos.";

/** Resposta quando a guarda barra de novo um contato (chave Pix, telefone, documento) que não é da empresa. */
export const TEXTO_SEM_CONTATO =
  "Não tenho esse contato por aqui. Posso ajudar com serviços, horários e agendamentos.";

/** O rótulo que o histórico do modelo põe no lugar do link que o próprio cliente colou. */
const ROTULO_DO_LINK_COLADO = "(link de pagamento)";

/**
 * Cobrança da conversa a partir da conta e do pagamento montado (`main.ts`). Sem conta com pagamento
 * ligado (ou sem o pagamento montado), não há cobrança: a conversa é a de hoje.
 */
export function cobrancaDaConversaDe(
  config: { readonly ambiente: AmbienteMp } | null,
  pagamento: Omit<CobrancaDaConversa, "ambiente"> | null,
): CobrancaDaConversa | undefined {
  if (config === null || pagamento === null) {
    return undefined;
  }
  return {
    ambiente: config.ambiente,
    abrirPagamento: pagamento.abrirPagamento,
    adiantarConferencia: pagamento.adiantarConferencia,
    enderecoDaPagina: pagamento.enderecoDaPagina,
  };
}

/** As linhas e os textos que o sistema escreve (a linha de `linhaDePagamento`, os de `textoDaReserva`, os prontos). */
const PADROES_DO_SISTEMA: readonly RegExp[] = [
  /^Para pagar .+, (?:domingo|segunda|terça|quarta|quinta|sexta|sábado) \d{2}\/\d{2} às \d{2}:\d{2}, até \d{2}:\d{2}: \S+$/u,
  /^(?:Sua reserva está feita|Reservei para você) até \d{2}:\d{2}: .+ O horário só fica confirmado depois do pagamento de R\$ .+$/u,
  /^Pague só por este link\.$/u,
];

const TEXTOS_PRONTOS_DO_SISTEMA: readonly string[] = [
  TEXTO_CONFERINDO_PAGAMENTO,
  TEXTO_SEM_ENDERECO,
  TEXTO_SEM_CONTATO,
];

/**
 * O texto sem as linhas e os textos que o próprio sistema escreveu sobre a reserva e o link. A conferência
 * do "sim" (R5) usa esta versão: uma linha "Para pagar ..." com o mesmo dia e hora de uma proposta não
 * pode provar que a proposta foi mostrada (correção 1, achado 2).
 */
export function semTextosDoSistema(texto: string): string {
  return texto
    .split("\n")
    .filter((linha) => {
      const limpa = linha.trim();
      return (
        !TEXTOS_PRONTOS_DO_SISTEMA.includes(limpa) &&
        !PADROES_DO_SISTEMA.some((padrao) => padrao.test(limpa))
      );
    })
    .join("\n");
}

/**
 * O histórico do modelo não guarda o link que o próprio cliente colou: a referência da página dele sai e
 * fica o rótulo. `base` é o início da página (`enderecoDaPagina("")`). Outros endereços ficam como estão.
 */
export function trocarLinkDePagamento(texto: string, base: string): string {
  // O cliente pode colar o link sem "https://" (correção 3, sugestão 3): o protocolo da busca é opcional.
  const semProtocolo = base.replace(/^https?:\/\//u, "");
  const escapado = semProtocolo.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return texto.replace(
    new RegExp(`(?:https?:\\/\\/)?${escapado}[A-Za-z0-9_-]+`, "gu"),
    ROTULO_DO_LINK_COLADO,
  );
}

/** Uma reserva que a guarda conhece: a situação e o dia e a hora do atual. */
export interface ReservaParaGuarda {
  readonly situacao: SituacaoDaReserva;
  readonly dia: string;
  readonly hora: string;
}

/**
 * A entrada da guarda da reserva sem pagamento: a reserva mais nova da lista (a lista já vem só com as que
 * ligam a guarda). Com duas ou mais, um atendimento confirmado que coincide em dia ou em hora com qualquer
 * uma delas sai da lista (é a mesma reserva contada duas vezes). `undefined` se a lista está vazia.
 */
export function entradaDaGuardaDaReserva(o: {
  readonly reservas: readonly ReservaParaGuarda[];
  readonly confirmados: readonly { readonly dia: string; readonly hora: string }[];
  readonly confirmouNesteTurno: boolean;
}): ReservaSemPagamento | undefined {
  const nova = o.reservas[0];
  if (nova === undefined) {
    return undefined;
  }
  const confirmados =
    o.reservas.length >= 2
      ? o.confirmados.filter((c) => !o.reservas.some((r) => r.dia === c.dia || r.hora === c.hora))
      : [...o.confirmados];
  return {
    dia: nova.dia,
    hora: nova.hora,
    confirmados,
    confirmouNesteTurno: o.confirmouNesteTurno,
    devolvida: nova.situacao === "devolvida",
  };
}
