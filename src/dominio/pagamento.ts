/**
 * Regras puras do pagamento na reserva (fatia B1, etapa 1). Sem banco e sem rede: o que decide se um
 * pagamento do Mercado Pago confirma, devolve ou espera. O banco repete as regras que importam
 * (ator, valor, situação) e o servidor só chama estas funções com o que o MP respondeu.
 */

/** Minutos que a reserva segura o horário antes de liberar (sem pagamento). */
export const RESERVA_MIN = 15;

/** Validade do Pix, contada da criação do checkout. O Pix do MP exige no mínimo 30 min. */
export const VALIDADE_PIX_MIN = 45;

/**
 * Minutos desde a criação em que a conferência consulta o MP (o último, 1485 = 24 h 45 min, é
 * também o limite que o banco confere antes de encerrar uma cobrança que já teve endereço).
 */
export const CONFERENCIAS_MIN = [1, 3, 6, 10, 14, 15, 25, 35, 47, 165, 1485] as const;

/** Folga, em segundos, antes de a tarefa de liberar uma reserva ser executada. */
export const FOLGA_LIBERAR_S = 60;

/**
 * Espera, em minutos, depois da n-ésima falha seguida da conferência (a 1ª espera é a da 1ª falha).
 * Depois da última, a espera fica em 60 minutos. O próximo ponto de CONFERENCIAS_MIN sempre vence a
 * espera se vier antes.
 */
export const ESPERAS_CONFERENCIA_MIN = [1, 2, 5, 15, 60] as const;

/**
 * Espera, em minutos, depois de cada tentativa de devolução que falhou. São 11 esperas, logo 12
 * tentativas: a última acontece 9.156 minutos (6,36 dias) depois da primeira. Acabadas as esperas,
 * a devolução vira `falhou`.
 */
export const ESPERAS_DEVOLUCAO_MIN = [
  1, 5, 30, 120, 360, 1440, 1440, 1440, 1440, 1440, 1440,
] as const;

/** Dias em que um pagamento ainda em análise continua sendo conferido, depois do último ponto. */
export const DIAS_EM_ANALISE = 5;

/** Segundos que uma conferência ou devolução fica reservada por um processo (se ele cair, outro toma). */
export const RESERVA_TAREFA_S = 60;

/** Horas que uma tarefa de conta parada (sem acesso ou desligada) espera antes de tentar de novo. */
export const ADIAR_PARADA_H = 24;

/** Dias que a chave de uma conta trocada fica guardada, para um pagamento ou aviso tardio ainda ser devolvido. */
export const DIAS_GUARDA_CHAVE = 30;

/** Minutos de validade da tentativa de ligar a conta (uso único). */
export const VALIDADE_AUTORIZACAO_MIN = 10;

/**
 * Minutos que a conta autorizada espera a confirmação do dono. Quem grava o prazo é o gatilho do banco
 * (`app.mp_autorizacao_transicao`); um teste mantém os dois iguais.
 */
export const VALIDADE_CONFIRMACAO_MIN = 15;

/** Situações de pagamento que o Mercado Pago pode devolver (lista fechada). */
export type SituacaoMp =
  | "pending"
  | "approved"
  | "authorized"
  | "in_process"
  | "in_mediation"
  | "rejected"
  | "cancelled"
  | "refunded"
  | "charged_back";

export type AmbienteMp = "teste" | "producao";

/** Por que um pagamento foi devolvido (fechado; o banco confere a mesma lista). */
export type MotivoDevolucao =
  | "horario_ocupado"
  | "pagamento_repetido"
  | "reserva_cancelada"
  | "valor_diferente"
  | "orcamento_usado";

/** O que a empresa espera receber: a cobrança que criamos. */
export interface CobrancaEsperada {
  readonly referencia: string;
  readonly recebedor: string;
  readonly ambiente: AmbienteMp;
  readonly valorCentavos: number;
}

/** O que o MP disse sobre um pagamento (já lido e conferido campo a campo). */
export interface PagamentoRecebido {
  readonly mpPagamento: string;
  readonly referencia: string;
  readonly recebedor: string;
  readonly ambiente: AmbienteMp;
  readonly moeda: string;
  readonly situacao: SituacaoMp;
  readonly valorCentavos: number;
  readonly devolvidoCentavos: number;
  readonly taxaCentavos: number | null;
  readonly liquidoCentavos: number | null;
  readonly aprovadoEm: Date | null;
}

export type CodigoIgnorado = "referencia" | "recebedor" | "ambiente" | "nao_aprovado";

export type Avaliacao =
  | { readonly tipo: "ignorar"; readonly codigo: CodigoIgnorado }
  | { readonly tipo: "aguardar" }
  | { readonly tipo: "registrar" }
  | { readonly tipo: "devolver"; readonly motivo: "valor_diferente" }
  | { readonly tipo: "confirmar" };

/**
 * Valor do MP (número com vírgula, em reais) para centavos inteiros.
 *
 * O computador guarda os números em base 2, onde 79,99 não tem representação exata (como 1/3 não
 * tem em base 10): 79.99 * 100 dá 7998.999999999999. Cortar os decimais daria 7998, um centavo a
 * menos, e o pagamento certo seria recusado. Por isso arredonda e exige que a diferença seja menor
 * que 0,0001; senão é um valor que não cabe em centavos (1,005, 80,001) e a resposta é null.
 */
export function centavosDoMercadoPago(valor: unknown): number | null {
  if (typeof valor !== "number" || !Number.isFinite(valor) || valor <= 0) {
    return null;
  }
  const centavos = Math.round(valor * 100);
  if (
    Math.abs(valor * 100 - centavos) >= 0.0001 ||
    centavos < 1 ||
    !Number.isSafeInteger(centavos)
  ) {
    return null;
  }
  return centavos;
}

/** Centavos inteiros (a partir de 1) para o valor que o MP espera, em reais. Ida e volta exata. */
export function centavosParaMercadoPago(centavos: number): number {
  if (!Number.isSafeInteger(centavos) || centavos < 1) {
    throw new RangeError(`valor em centavos inválido: ${centavos}`);
  }
  return centavos / 100;
}

/**
 * Decide o que fazer com um aviso/consulta de pagamento, na primeira regra que casar:
 * 1. não é desta cobrança (referência, conta ou ambiente): ignorar, nunca devolver;
 * 2. ainda não se decidiu (pendente, em processo, autorizado): aguardar;
 * 3. recusado ou cancelado: ignorar (não entrou dinheiro);
 * 4. estornado, contestado ou em mediação: registrar, sem confirmar;
 * 5. aprovado mas já devolvido em parte: registrar, sem confirmar;
 * 6. aprovado em moeda diferente de BRL ou em valor diferente do cobrado: devolver;
 * 7. aprovado e tudo igual: confirmar.
 * Compara o valor da transação (`transaction_amount`), não o total pago pelo cliente: no parcelado
 * com juros o cliente paga mais, mas o preço do serviço é o mesmo.
 */
export function avaliarPagamento(
  esperado: CobrancaEsperada,
  recebido: PagamentoRecebido,
): Avaliacao {
  if (recebido.referencia !== esperado.referencia) {
    return { tipo: "ignorar", codigo: "referencia" };
  }
  if (recebido.recebedor !== esperado.recebedor) {
    return { tipo: "ignorar", codigo: "recebedor" };
  }
  if (recebido.ambiente !== esperado.ambiente) {
    return { tipo: "ignorar", codigo: "ambiente" };
  }
  switch (recebido.situacao) {
    case "pending":
    case "in_process":
    case "authorized":
      return { tipo: "aguardar" };
    case "rejected":
    case "cancelled":
      return { tipo: "ignorar", codigo: "nao_aprovado" };
    case "refunded":
    case "charged_back":
    case "in_mediation":
      return { tipo: "registrar" };
    case "approved":
      break;
  }
  if (recebido.devolvidoCentavos > 0) {
    return { tipo: "registrar" };
  }
  if (recebido.moeda !== "BRL" || recebido.valorCentavos !== esperado.valorCentavos) {
    return { tipo: "devolver", motivo: "valor_diferente" };
  }
  return { tipo: "confirmar" };
}

/**
 * Reservas de serviço pago que um cliente pode ter abertas ao mesmo tempo (propostas aguardando
 * pagamento, de qualquer origem). O terceiro pedido é recusado.
 */
export const LIMITE_PROPOSTOS_POR_CLIENTE = 2;

/**
 * Segundos que a conferência de uma cobrança precisa estar parada (sem mudança na linha) antes de o
 * "já paguei" da pessoa poder adiantá-la. Evita consultar o MP a cada mensagem.
 */
export const INTERVALO_ADIANTAR_S = 60;

/** Estado de uma devolução, como a reserva a vê (o `resumirSituacoes`, de `selo-pagamento.ts`, escolhe um destes). */
export type EstadoDevolucao = "pendente" | "feita" | "falhou";

/**
 * O que o banco sabe de uma reserva para dizer em que pé ela está. Tudo já lido: nenhuma regra
 * aqui consulta nada.
 */
export interface FatosDaReserva {
  readonly statusOriginal: "proposto" | "confirmado" | "cancelado" | "remarcado" | "expirado";
  /** O último da cadeia de remarcações (o próprio original, se não houve). */
  readonly statusAtual: FatosDaReserva["statusOriginal"];
  readonly estadoCobranca: "criando" | "aguardando" | "paga" | "encerrada";
  /** Há pagamento destino 'confirmou'. */
  readonly pago: boolean;
  /** reserva_ate <= relógio do banco. */
  readonly prazoPassou: boolean;
  readonly devolucao: { readonly motivo: MotivoDevolucao; readonly estado: EstadoDevolucao } | null;
  /** Conversa de teste com conta de produção: a reserva nunca vai ao MP de verdade. */
  readonly testeSemCobranca: boolean;
}

/** O que a secretária diz da reserva (o que o cliente vê na conversa). */
export type SituacaoDaReserva =
  | "abrindo"
  | "teste"
  | "aguardando"
  | "vencida"
  | "cancelada"
  | "devolvida"
  | "confirmada"
  | "paga_e_cancelada";

/**
 * A situação, na primeira regra que casar:
 * 1. paga: confirmada se o atual da cadeia está confirmado; senão paga_e_cancelada;
 * 2. reserva de origem `proposto`: prazo passou, vencida; conversa de teste, teste; cobrança
 *    `criando`, abrindo; `aguardando`, aguardando; outra, vencida. Devolução aqui não muda nada:
 *    o cliente ainda pode pagar o valor certo;
 * 3. origem `expirado` ou `cancelado` com devolução: devolvida;
 * 4. origem `cancelado`: cancelada;
 * 5. resto: vencida.
 */
export function situacaoDaReserva(f: FatosDaReserva): SituacaoDaReserva {
  if (f.pago) {
    return f.statusAtual === "confirmado" ? "confirmada" : "paga_e_cancelada";
  }
  if (f.statusOriginal === "proposto") {
    if (f.prazoPassou) {
      return "vencida";
    }
    if (f.testeSemCobranca) {
      return "teste";
    }
    if (f.estadoCobranca === "criando") {
      return "abrindo";
    }
    if (f.estadoCobranca === "aguardando") {
      return "aguardando";
    }
    return "vencida";
  }
  if (
    (f.statusOriginal === "expirado" || f.statusOriginal === "cancelado") &&
    f.devolucao !== null
  ) {
    return "devolvida";
  }
  if (f.statusOriginal === "cancelado") {
    return "cancelada";
  }
  return "vencida";
}

/**
 * "Falhou" ganha de "pendente", que ganha de "feita" (havendo várias devoluções da cadeia).
 * Nenhuma devolução = `null`.
 */
export function resumirDevolucao(estados: readonly string[]): EstadoDevolucao | null {
  if (estados.includes("falhou")) {
    return "falhou";
  }
  if (estados.includes("pendente")) {
    return "pendente";
  }
  return estados.length > 0 ? "feita" : null;
}

/** O que a página de pagamento da reserva diz ao cliente (uma situação por vez). */
export type SituacaoDaPagina =
  | "confirmado"
  | "pago_e_cancelado"
  | "devolvido"
  | "analisando"
  | "cancelado"
  | "teste"
  | "pagar"
  | "preparando"
  | "vencido";

/**
 * A situação da página de pagamento, na primeira regra que casar:
 * 1. pago: confirmado se o atual da cadeia está confirmado; senão pago_e_cancelado;
 * 2. origem expirado ou cancelado com devolução: devolvido (a devolução é o conteúdo da página);
 * 3. pagamento em análise no MP (`emAnalise`): analisando;
 * 4. origem cancelado: cancelado;
 * 5. conversa de teste com conta de produção: teste;
 * 6. proposto no prazo: cobrança aguardando, pagar; criando, preparando;
 * 7. resto: vencido.
 */
export function situacaoDaPagina(f: FatosDaReserva, emAnalise: boolean): SituacaoDaPagina {
  if (f.pago) {
    return f.statusAtual === "confirmado" ? "confirmado" : "pago_e_cancelado";
  }
  if (
    (f.statusOriginal === "expirado" || f.statusOriginal === "cancelado") &&
    f.devolucao !== null
  ) {
    return "devolvido";
  }
  if (emAnalise) {
    return "analisando";
  }
  if (f.statusOriginal === "cancelado") {
    return "cancelado";
  }
  if (f.testeSemCobranca) {
    return "teste";
  }
  if (f.statusOriginal === "proposto" && !f.prazoPassou) {
    if (f.estadoCobranca === "aguardando") {
      return "pagar";
    }
    if (f.estadoCobranca === "criando") {
      return "preparando";
    }
  }
  return "vencido";
}

/** Letras do nome e do e-mail mascarado, cada um, e do rótulo inteiro. */
const LIMITE_PARTE_DO_ROTULO = 60;
const LIMITE_DO_ROTULO = 120;

/** Sem caractere de controle nem invisível, espaços reduzidos. Vazio vira `null`. */
function limparParaRotulo(texto: string | null): string | null {
  if (texto === null) {
    return null;
  }
  const limpo = texto
    .replace(/\p{Cc}/gu, " ")
    .replace(/[\p{Cf}\p{Cs}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  return limpo === "" ? null : limpo;
}

/** Corta por letra (ponto de código), nunca no meio de um emoji. */
function cortar(texto: string, limite: number): string {
  return Array.from(texto).slice(0, limite).join("").trimEnd();
}

/** `maria@exemplo.com.br` vira `m***@exemplo.com.br`. Fora do formato: `null`. */
function mascararEmail(email: string | null): string | null {
  const limpo = limparParaRotulo(email);
  if (limpo === null || limpo.includes(" ")) {
    return null;
  }
  const partes = limpo.split("@");
  const [antes, dominio] = partes;
  if (partes.length !== 2 || !antes || !dominio) {
    return null;
  }
  return cortar(`${Array.from(antes)[0] ?? ""}***@${dominio}`, LIMITE_PARTE_DO_ROTULO);
}

/**
 * Nome ou apelido sem as palavras com `@`: quem usa o e-mail como nome o escreveria inteiro no
 * rótulo. Não sobrou nada: `null`.
 */
function semArroba(texto: string | null): string | null {
  const palavras = limparParaRotulo(texto)?.split(" ") ?? [];
  const resto = palavras.filter((palavra) => !palavra.includes("@")).join(" ");
  return resto === "" ? null : resto;
}

/** O primeiro e-mail escrito no nome ou no apelido, já mascarado. Sem nenhum: `null`. */
function emailNoTexto(texto: string | null): string | null {
  for (const palavra of limparParaRotulo(texto)?.split(" ") ?? []) {
    const mascarado = mascararEmail(palavra);
    if (mascarado !== null) {
      return mascarado;
    }
  }
  return null;
}

/**
 * O nome que o dono vê para reconhecer a conta: o nome (ou o apelido) e o e-mail mascarado entre
 * parênteses. Só com o e-mail, ele sozinho. Sem nada: `null`. Palavra com `@` do nome e do apelido
 * sai antes do corte; o e-mail dela só aparece mascarado, e só se o campo `email` não servir.
 */
export function rotuloDaConta(conta: {
  readonly nome: string | null;
  readonly apelido: string | null;
  readonly email: string | null;
}): string | null {
  const nome = semArroba(conta.nome) ?? semArroba(conta.apelido);
  const email =
    mascararEmail(conta.email) ?? emailNoTexto(conta.nome) ?? emailNoTexto(conta.apelido);
  if (nome === null) {
    return email;
  }
  const curto = cortar(nome, LIMITE_PARTE_DO_ROTULO);
  return email === null ? curto : cortar(`${curto} (${email})`, LIMITE_DO_ROTULO);
}
