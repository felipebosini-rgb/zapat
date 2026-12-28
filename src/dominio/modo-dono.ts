/**
 * O Modo Dono por texto (fatia 2.1b, PR A): limites, listas fechadas e textos fixos, sem banco e
 * sem modelo. As listas de tipos, estados e códigos são iguais aos `CHECK` de
 * `db/migracoes/20261229000001_modo_dono.sql`. Mora fora de `dominio/secretaria.ts` de propósito: o
 * cérebro do cliente não importa nada do dono (teste de fronteira).
 */
import type { ContaId } from "./conta-id.ts";
import type { EmpresaId } from "./empresa-id.ts";
import { TIPOS_MUDANCA } from "./mudancas.ts";
import { MENSAGEM_TEXTO_MAX } from "./secretaria.ts";

// ---------------------------------------------------------------------------------------------
// Limites
// ---------------------------------------------------------------------------------------------

/** O "sim" do dono vale 15 minutos e só para o último resumo (D4; igual ao `CHECK` do banco). */
export const ACAO_VALIDADE_MINUTOS = 15;

/** Texto de uma mensagem do dono, em caracteres (o `CHECK` aceita 3 bytes por caractere). */
export const MENSAGEM_DONO_TEXTO_MAX = MENSAGEM_TEXTO_MAX;

/** Quantos itens a agenda do dia mostra ao dono, no máximo. */
export const AGENDA_ITENS_MAX = 40;

/** Quantos orçamentos e conversas a lista de pendências mostra, no máximo (cada lista). */
export const PENDENCIAS_ITENS_MAX = 20;

/** O trecho da descrição de um orçamento que o dono vê, em letras. */
export const DESCRICAO_TRECHO_MAX = 200;

/** O resumo escrito pelo sistema, em caracteres (fatia 2.1c-1: 4.000, com o fecho contado). */
export const RESUMO_ACAO_MAX = 4000;

/**
 * O mesmo resumo, em bytes UTF-8 (fatia 2.1c-1). O resumo também vai para `mensagens_dono.texto`,
 * cujo `CHECK` conta bytes (12.033 com a cifra); um emoji tem 4 bytes e 1 caractere.
 */
export const RESUMO_ACAO_MAX_BYTES = 12_000;

/** O JSON dos dados da ação, em caracteres (fatia 2.1c-1: 20.000; o `CHECK` aceita 4 bytes por caractere). */
export const DADOS_ACAO_MAX = 20_000;

/** Maior número de um código curto ("A999"): o formato aceita 1 a 3 dígitos. */
export const CODIGO_NUMERO_MAX = 999;

/** Título de um bloqueio feito pelo Modo Dono quando o dono não diz um. */
export const TITULO_BLOQUEIO_PADRAO = "Bloqueado pelo dono";

/** Passo (em minutos) das faixas livres de "a Ju está livre sexta?". */
export const FAIXA_LIVRE_PASSO_MINUTOS = 15;

// ---------------------------------------------------------------------------------------------
// Contexto do dono
// ---------------------------------------------------------------------------------------------

/**
 * Tudo o que as consultas e as ações do Modo Dono sabem de quem fala: montado pelo backend a
 * partir da conversa do dono, NUNCA do modelo (nenhuma ferramenta tem campo de empresa, conta ou
 * conversa). A conta é o ator de toda gravação.
 */
export interface ContextoDono {
  readonly empresaId: EmpresaId;
  readonly contaId: ContaId;
  readonly conversaDonoId: string;
}

// ---------------------------------------------------------------------------------------------
// Erro
// ---------------------------------------------------------------------------------------------

export type CodigoErroModoDono = "dado_ilegivel" | "vez_perdida" | "dado_invalido" | "erro_interno";

/** Erro dos módulos do Modo Dono: o código é fechado e a mensagem é só o código (nunca texto). */
export class ErroModoDono extends Error {
  readonly codigo: CodigoErroModoDono;
  constructor(codigo: CodigoErroModoDono, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroModoDono";
    this.codigo = codigo;
  }
}

// ---------------------------------------------------------------------------------------------
// Listas fechadas (iguais aos `CHECK` do banco)
// ---------------------------------------------------------------------------------------------

export const TIPOS_ACAO = [
  "bloquear",
  "desbloquear",
  "marcar",
  "remarcar",
  "cancelar",
  "aprovar_orcamento",
  "recusar_orcamento",
  "liberar_conversa",
  ...TIPOS_MUDANCA,
] as const;
export type TipoAcao = (typeof TIPOS_ACAO)[number];

export const ESTADOS_ACAO = [
  "aberta",
  "executando",
  "confirmada",
  "falhou",
  "descartada",
  "vencida",
  "interrompida",
] as const;
export type EstadoAcao = (typeof ESTADOS_ACAO)[number];

/** Estados de uma ação que ainda pode mudar. */
export const ESTADOS_ACAO_ATIVOS = [
  "aberta",
  "executando",
] as const satisfies readonly EstadoAcao[];

export const AUTORES_DONO = ["dono", "secretaria"] as const;
export type AutorDono = (typeof AUTORES_DONO)[number];

export const PAPEIS_HISTORICO_DONO = ["user", "assistant", "system"] as const;
export type PapelHistoricoDono = (typeof PAPEIS_HISTORICO_DONO)[number];

/** O que um código curto aponta. */
export const TIPOS_REFERENCIA = [
  "profissional",
  "servico",
  "agendamento",
  "bloqueio",
  "orcamento",
  "conversa",
  "pergunta",
  "resposta",
] as const;
export type TipoReferencia = (typeof TIPOS_REFERENCIA)[number];

/** A letra de cada tipo: P, S, A, B, O, C, Q (pergunta ao dono) e R (resposta guardada). */
export const LETRA_DA_REFERENCIA: Readonly<Record<TipoReferencia, string>> = {
  profissional: "P",
  servico: "S",
  agendamento: "A",
  bloqueio: "B",
  orcamento: "O",
  conversa: "C",
  pergunta: "Q",
  resposta: "R",
};

/** Igual ao `CHECK referencias_dono_codigo_valido`: uma letra e 1 a 3 dígitos, sem zero à esquerda. */
const FORMATO_CODIGO = /^[PSABOCQR][1-9][0-9]{0,2}$/;

/** O código curto bem formado ("A3"), ou `null`. Aceita minúsculas e espaços nas pontas. */
export function lerCodigo(valor: unknown): string | null {
  if (typeof valor !== "string") {
    return null;
  }
  const c = valor.trim().toUpperCase();
  return FORMATO_CODIGO.test(c) ? c : null;
}

/** O tipo que a letra do código indica. */
export function tipoDoCodigo(codigo: string): TipoReferencia | null {
  const letra = codigo.slice(0, 1);
  for (const tipo of TIPOS_REFERENCIA) {
    if (LETRA_DA_REFERENCIA[tipo] === letra) {
      return tipo;
    }
  }
  return null;
}

/** O código curto de um número: `codigoDe("agendamento", 3)` é "A3". */
export function codigoDe(tipo: TipoReferencia, numero: number): string {
  if (!Number.isInteger(numero) || numero < 1 || numero > CODIGO_NUMERO_MAX) {
    throw new RangeError("o número do código deve ser um inteiro de 1 a 999");
  }
  return `${LETRA_DA_REFERENCIA[tipo]}${numero}`;
}

/**
 * O resultado fechado de uma ação (a coluna `acoes_dono.resultado`): `ok` ou o motivo da recusa.
 * Todos casam com `^[a-z_]{1,40}$` (o `CHECK` do banco).
 */
export const RESULTADOS_DE_FALHA = [
  "ocupado",
  "sobre_bloqueio",
  "fora_do_funcionamento",
  "antecedencia",
  "no_passado",
  "alem_do_horizonte",
  "sobre_agendamento",
  "ja_decidido",
  "ja_alterado",
  "ja_comecou",
  "aguardando_pagamento",
  "situacao_mudou",
  "ja_liberada",
  "nao_encontrado",
  "profissional_inativo",
  "servico_inativo",
  "profissional_nao_faz_servico",
  "dado_invalido",
  "recusado",
  "nome_repetido",
  "minimo_incompleto",
  "lista_cheia",
  "janela_fechada",
] as const;
export type ResultadoDeFalha = (typeof RESULTADOS_DE_FALHA)[number];
export type ResultadoDaAcao = "ok" | ResultadoDeFalha;

// ---------------------------------------------------------------------------------------------
// Textos fixos (escritos pelo sistema; o modelo nunca os escreve)
// ---------------------------------------------------------------------------------------------

/** O fecho de todo resumo: o que o "sim" faz e quanto tempo vale. */
export const FECHO_DO_RESUMO = "Responda sim para confirmar. Vale por 15 minutos.";

/**
 * O fecho do resumo de uma resposta guardada COM envio (PR C, etapa 1): "sim" envia e guarda, "só
 * desta vez" só envia. Fora disso, o fecho é `FECHO_DO_RESUMO`.
 */
export const FECHO_DA_RESPOSTA =
  'Quer que eu responda assim sempre? Responda "sim" para enviar e guardar, "só desta vez" para enviar sem guardar, ou "não" para não fazer nada. Vale por 15 minutos.';

/** O fecho que o resumo de uma ação leva. Única fonte do fecho (guardar, executar e conferir). */
export function fechoDaAcao(tipo: TipoAcao, enviar: boolean): string {
  return tipo === "guardar_resposta" && enviar ? FECHO_DA_RESPOSTA : FECHO_DO_RESUMO;
}

/** O "só desta vez" chegou antes de o dono ver o resumo (antes dos 3 s da fila): não vale, a ação segue aberta. */
export const TEXTO_SO_DESTA_VEZ_CEDO =
  'Essa resposta chegou antes de você ver o resumo acima e não valeu. Se o resumo estiver certo, responda "só desta vez" de novo.';

/** A ação ficou `executando` e o processo caiu: ninguém sabe se gravou. */
export const TEXTO_ACAO_INTERROMPIDA =
  "Não consegui confirmar se a última ação foi gravada. Confira no painel antes de pedir de novo.";

/** O "sim" chegou depois dos 15 minutos. */
export const TEXTO_ACAO_VENCIDA =
  "Esse resumo passou de 15 minutos e não foi gravado. Quer que eu prepare de novo?";

/** Segunda `preparar_*` no mesmo turno (PR B usa). */
export const TEXTO_UM_PEDIDO_POR_VEZ = "Um pedido por vez. Confirme ou cancele o resumo anterior.";

// ---------------------------------------------------------------------------------------------
// Fila de pedidos numa mensagem só (D74 a D84): cada pedido tem o seu resumo e o seu "sim"
// ---------------------------------------------------------------------------------------------

/** Quantos pedidos a fila leva depois do primeiro (D79): 4 por mensagem no total. */
export const FILA_MAX_PEDIDOS = 3;

/** O JSON dos pedidos da fila, em caracteres (D79). */
export const FILA_MAX_CARACTERES = 9000;

/** Um "sim" que chega antes disto, depois da criação de uma ação da fila, não vale (D75). */
export const ESPERA_DO_RESUMO_DA_FILA_MS = 3000;

/** Quantas mensagens do dono a janela do preço de `preparar_servicos_iniciais` pode levar (1 a 10). */
export const JANELA_DO_PRECO_MAX = 10;

/** Um pedido guardado na fila: a ferramenta e a entrada, como o modelo mandou. */
export interface PedidoNaFila {
  readonly nome: string;
  readonly entrada: Record<string, unknown>;
}

/** A fila de uma ação, guardada na chave `fila` de `acoes_dono.dados` (cifrada, imutável). */
export interface FilaDaAcao {
  readonly pedidos: readonly PedidoNaFila[];
  /** Os `seq` das mensagens do dono que trouxeram os pedidos (R18). */
  readonly seqsDoPedido: readonly number[];
  /** Esta ação foi preparada pelo sistema depois de um "sim" (vale a espera de D75). */
  readonly daFila: boolean;
  /**
   * As mensagens do dono que valem para o preço do pedido de `preparar_servicos_iniciais` (a janela,
   * de 1 a `JANELA_DO_PRECO_MAX`). Ausente nas ações antigas.
   */
  readonly seqsDaJanela?: readonly number[];
}

export const FILA_VAZIA: FilaDaAcao = { pedidos: [], seqsDoPedido: [], daFila: false };

const NOME_DE_PEDIDO_NA_FILA = /^preparar_[a-z_]{1,40}$/;

const ehObjetoSimplesDaFila = (valor: unknown): valor is Record<string, unknown> =>
  typeof valor === "object" && valor !== null && !Array.isArray(valor);

/** Os caracteres de uma lista de pedidos, do jeito que vai ao banco (mesma conta nos dois lados). */
function caracteresDaLista(pedidos: readonly unknown[]): number {
  return [...JSON.stringify(pedidos)].length;
}

/**
 * Lê a fila guardada. Devolve só as chaves conhecidas, ou `null` se a forma não vale (lista de
 * pedidos fora da faixa, nome que não é `preparar_`, entrada que não é objeto, JSON grande demais,
 * seq que não é inteiro maior que zero, `daFila` que não é booleano).
 */
export function lerFila(valor: unknown): FilaDaAcao | null {
  if (!ehObjetoSimplesDaFila(valor)) {
    return null;
  }
  const pedidos = valor.pedidos;
  const seqs = valor.seqsDoPedido;
  const daFila = valor.daFila;
  if (!Array.isArray(pedidos) || pedidos.length > FILA_MAX_PEDIDOS) {
    return null;
  }
  const lidos: PedidoNaFila[] = [];
  for (const p of pedidos) {
    if (!ehObjetoSimplesDaFila(p)) {
      return null;
    }
    const nome = p.nome;
    const entrada = p.entrada;
    if (
      typeof nome !== "string" ||
      !NOME_DE_PEDIDO_NA_FILA.test(nome) ||
      !ehObjetoSimplesDaFila(entrada) ||
      Array.isArray(entrada)
    ) {
      return null;
    }
    lidos.push({ nome, entrada });
  }
  if (caracteresDaLista(pedidos) > FILA_MAX_CARACTERES) {
    return null;
  }
  if (!Array.isArray(seqs) || seqs.length < 1 || seqs.length > 500) {
    return null;
  }
  const seqsLidos: number[] = [];
  for (const s of seqs) {
    if (typeof s !== "number" || !Number.isInteger(s) || s < 1) {
      return null;
    }
    seqsLidos.push(s);
  }
  if (typeof daFila !== "boolean") {
    return null;
  }
  // Chave ausente: a fila é a de antes (sem janela). Presente: 1 a `JANELA_DO_PRECO_MAX` seqs válidos.
  if (valor.seqsDaJanela === undefined) {
    return { pedidos: lidos, seqsDoPedido: seqsLidos, daFila };
  }
  const janela = valor.seqsDaJanela;
  if (!Array.isArray(janela) || janela.length < 1 || janela.length > JANELA_DO_PRECO_MAX) {
    return null;
  }
  const seqsJanela: number[] = [];
  for (const s of janela) {
    if (typeof s !== "number" || !Number.isInteger(s) || s < 1) {
      return null;
    }
    seqsJanela.push(s);
  }
  return { pedidos: lidos, seqsDoPedido: seqsLidos, daFila, seqsDaJanela: seqsJanela };
}

/**
 * Os candidatos que cabem na fila, na ordem: aceita enquanto há menos de `FILA_MAX_PEDIDOS`
 * aceitos e a lista dos aceitos mais ele continua dentro de `FILA_MAX_CARACTERES`. O que não cabe
 * é pulado e a conta segue. Devolve os índices aceitos.
 */
export function escolherDaFila(candidatos: readonly PedidoNaFila[]): number[] {
  const aceitos: PedidoNaFila[] = [];
  const indices: number[] = [];
  candidatos.forEach((candidato, indice) => {
    if (aceitos.length >= FILA_MAX_PEDIDOS) {
      return;
    }
    const proposta: PedidoNaFila[] = [
      ...aceitos,
      { nome: candidato.nome, entrada: candidato.entrada },
    ];
    if (caracteresDaLista(proposta) > FILA_MAX_CARACTERES) {
      return;
    }
    aceitos.push({ nome: candidato.nome, entrada: candidato.entrada });
    indices.push(indice);
  });
  return indices;
}

/** O resumo anterior foi descartado porque veio um comando novo (bloco do sistema, PR B usa). */
export const AVISO_RESUMO_DESCARTADO = "[o resumo anterior foi descartado; nada foi gravado]";

/** Depois do resumo: a mensagem tem mais pedidos, e este resumo é só do primeiro (D83). */
export const TEXTO_HA_MAIS_PEDIDOS =
  "Sua mensagem tem mais de um pedido e este resumo é de um só. Depois do seu sim, mostro o resumo do próximo.";

/** Um pedido da mensagem não virou resumo: o sistema conta, sem o motivo (D80). */
export const TEXTO_PEDIDO_SEM_RESUMO =
  "Parte do que você pediu ficou sem resumo, porque não consegui preparar. Mande essa parte de novo, em outra mensagem.";

/**
 * A fila acabou sem resumo novo e sem pedido sem resumo: todos os pedidos já estavam como o dono quer
 * (`nada_muda`). Sem esta frase, o dono fica sem saber se o pedido foi feito (correção 4 da PR C, achado 3).
 * Hoje o laço diz a frase de cada pedido (`fraseNadaMuda`, acerto 5); esta fica só de reserva, para quando
 * a fila não tiver frase nenhuma.
 */
export const TEXTO_PEDIDO_JA_FEITO = "O outro pedido já estava como você queria.";

/** O "não", outra mensagem, resumo vencido ou falha derrubou a fila: o resto não foi feito (D76). */
export const TEXTO_FILA_DESCARTADA =
  "O resto do que você pediu naquela mensagem também ficou sem fazer. Se ainda quiser, mande de novo.";

/** Um "sim" que chegou cedo demais para valer (D75). A ação continua aberta. */
export const TEXTO_SIM_CEDO =
  "Esse sim chegou antes de você ver o resumo acima e não valeu. Se o resumo estiver certo, responda sim de novo.";

/** Bloco do sistema para o modelo, quando a fila foi descartada junto com o resumo (D76). */
export const AVISO_FILA_DESCARTADA =
  "[os outros pedidos daquela mensagem também foram descartados; o sistema já avisou o dono]";

/** Resposta de ferramenta para um pedido que está na fila: o sistema mostra o resumo depois (D74). */
export const PROXIMO_PASSO_NA_FILA =
  "O sistema mostra o resumo deste pedido ao dono depois do sim do resumo anterior. Não escreva mais nada neste turno.";

/**
 * Resposta de ferramenta para um pedido igual (mesmo nome e mesma entrada, com as chaves em qualquer
 * ordem) a outro desta resposta: não entra na fila e não é recusa, então não avisa o dono.
 */
export const PROXIMO_PASSO_REPETIDO =
  "Este pedido é igual a outro desta resposta e não será feito de novo. Não escreva mais nada neste turno.";

/** Por que uma ação não deu certo, em texto para o dono (um por resultado fechado). */
const TEXTO_DA_FALHA: Readonly<Record<ResultadoDeFalha, string>> = {
  ocupado: "esse horário já foi ocupado",
  sobre_bloqueio: "esse horário tem um compromisso bloqueado",
  fora_do_funcionamento: "esse horário está fora do funcionamento",
  antecedencia: "esse horário está dentro da antecedência mínima",
  no_passado: "esse horário já passou",
  alem_do_horizonte: "esse dia está longe demais",
  sobre_agendamento: "já existe um atendimento nesse horário",
  ja_decidido: "isso já foi decidido por outro caminho",
  ja_alterado: "isso já foi alterado por outro caminho",
  ja_comecou: "o atendimento já começou",
  aguardando_pagamento:
    "a reserva ainda aguarda o pagamento; se não for paga, o horário se libera sozinho em alguns minutos",
  situacao_mudou: "a situação desse horário mudou; veja a agenda de novo",
  ja_liberada: "a conversa já tinha sido liberada",
  nao_encontrado: "não encontrei isso na agenda",
  profissional_inativo: "o profissional está desativado",
  servico_inativo: "o serviço está desativado",
  profissional_nao_faz_servico: "o profissional não faz esse serviço",
  dado_invalido: "os dados não valem mais",
  recusado: "a agenda recusou o pedido",
  nome_repetido: "já existe um serviço com esse nome",
  minimo_incompleto:
    "ainda falta completar o básico para eu poder atender. Veja o que falta em Secretária, no painel",
  lista_cheia: "a lista de respostas está cheia (4.000 letras)",
  janela_fechada: "já passaram 24 horas da última mensagem do cliente",
};

/**
 * "Não deu: ... Nada foi gravado." `tipo` só muda o texto de `nome_repetido` numa mudança de equipe
 * (ali o nome repetido é de profissional, não de serviço).
 */
export function textoDaFalha(resultado: ResultadoDeFalha, tipo?: TipoAcao): string {
  if (tipo === "guardar_resposta") {
    const proprio = TEXTO_DA_FALHA_DA_RESPOSTA[resultado as FalhaDaResposta];
    if (proprio !== undefined) {
      return proprio;
    }
  }
  const motivo =
    resultado === "nome_repetido" && tipo === "mudar_equipe"
      ? "já existe um profissional com esse nome"
      : TEXTO_DA_FALHA[resultado];
  return `Não deu: ${motivo}. Nada foi gravado.`;
}

/** As três falhas de "guardar resposta" têm texto próprio (sem o "Não deu:" e sem o "Nada foi gravado."). */
type FalhaDaResposta = "lista_cheia" | "ja_decidido" | "janela_fechada";
const TEXTO_DA_FALHA_DA_RESPOSTA: Readonly<Record<FalhaDaResposta, string>> = {
  lista_cheia:
    "A lista de respostas está cheia (4.000 letras). Desative uma antes de guardar outra. Nada foi enviado.",
  ja_decidido: "Essa pergunta já foi respondida ou dispensada. Nada foi enviado de novo.",
  janela_fechada:
    "Não deu para enviar: já passaram 24 horas da última mensagem do cliente. A pergunta continua na lista.",
};

/**
 * O texto de uma resposta do dono. `guardou` é "vale para os próximos"; `entregue` é "a mensagem
 * saiu". "Só desta vez" sem entrega não existe (a janela fechada falha antes de gravar): quem chama
 * não passa esse caso.
 */
export function textoDaRespostaDoDono(p: {
  readonly guardou: boolean;
  readonly entregue: boolean;
}): string {
  if (!p.guardou) {
    return "Pronto. O cliente recebeu a resposta. Não guardei para os próximos.";
  }
  return p.entregue
    ? "Pronto. O cliente recebeu a resposta, e eu vou responder assim sempre."
    : "Guardei a resposta. O cliente não recebeu, porque já passaram 24 horas da última mensagem dele.";
}

/** O resultado é um dos fechados? */
export function ehResultadoDeFalha(valor: unknown): valor is ResultadoDeFalha {
  return typeof valor === "string" && (RESULTADOS_DE_FALHA as readonly string[]).includes(valor);
}

/** A frase de sucesso de cada tipo; `rotulo` é o resumo curto guardado nos dados ("Ju, sexta 26/12, 14h às 16h"). */
const TEXTO_DO_SUCESSO: Readonly<Record<TipoAcao, string>> = {
  bloquear: "Pronto, bloqueado",
  desbloquear: "Pronto, desbloqueado",
  marcar: "Pronto, marcado",
  remarcar: "Pronto, remarcado",
  cancelar: "Pronto, cancelado",
  aprovar_orcamento: "Pronto, orçamento aprovado e enviado",
  recusar_orcamento: "Pronto, o cliente foi avisado de que não vamos orçar",
  liberar_conversa: "Pronto, conversa liberada",
  // Fatia 2.1c-1 (decisão D10): um texto só para as mudanças; a PR C pode refinar.
  mudar_preco: "Pronto, mudança gravada",
  criar_servico: "Pronto, mudança gravada",
  mudar_servico: "Pronto, mudança gravada",
  mudar_horario: "Pronto, mudança gravada",
  mudar_desconto: "Pronto, mudança gravada",
  mudar_informacao: "Pronto, mudança gravada",
  mudar_atendimento: "Pronto, mudança gravada",
  criar_servicos: "Pronto, mudança gravada",
  mudar_equipe: "Pronto, mudança gravada",
  mudar_perguntas: "Pronto, mudança gravada",
  ligar_secretaria: "Pronto, mudança gravada",
  guardar_resposta: "Pronto, mudança gravada",
  mudar_resposta: "Pronto, mudança gravada",
};

/**
 * O pedido foi gravado, mas a conversa do cliente já tinha terminado (fora da janela de 24 h): o
 * painel registra a decisão e não entrega a mensagem. O texto nunca diz "enviado" nem "avisado".
 */
const TEXTO_SEM_ENTREGA: Readonly<Partial<Record<TipoAcao, string>>> = {
  aprovar_orcamento: "Orçamento aprovado e registrado",
  recusar_orcamento: "Pedido registrado como não orçado",
};

/** O que o dono precisa fazer quando a mensagem ao cliente não saiu. */
const AVISO_SEM_ENTREGA =
  "Mas a conversa do cliente já tinha terminado: avise o cliente por outro caminho.";

/**
 * O texto de sucesso. `entregue` só importa para aprovar e recusar orçamento: `false` quer dizer que
 * a decisão foi gravada, mas a mensagem ao cliente não saiu (a conversa dele já tinha terminado).
 */
export function textoDoSucesso(tipo: TipoAcao, rotulo: string, entregue = true): string {
  const semEntrega = entregue ? undefined : TEXTO_SEM_ENTREGA[tipo];
  if (semEntrega !== undefined) {
    return `${semEntrega}: ${rotulo}. ${AVISO_SEM_ENTREGA}`;
  }
  return `${TEXTO_DO_SUCESSO[tipo]}: ${rotulo}.`;
}

// ---------------------------------------------------------------------------------------------
// O "sim" do dono: palavras a mais por tipo (a lista fechada continua a de `dominio/secretaria.ts`)
// ---------------------------------------------------------------------------------------------

/**
 * Palavras que, SÓ naquele tipo de ação, contam como "sim" ("bloqueia", "pode bloquear" num
 * bloqueio; "aprova", "manda" numa aprovação). O verificador (`ehSimClaro`, PR B) normaliza o
 * texto antes de comparar. As recusas e ressalvas da lista fechada continuam valendo.
 */
export const PALAVRAS_EXTRAS_DO_SIM: Readonly<Record<TipoAcao, readonly string[]>> = {
  bloquear: ["bloqueia", "bloquear", "pode bloquear"],
  desbloquear: ["desbloqueia", "desbloquear", "pode desbloquear"],
  marcar: ["marca", "marcar", "pode marcar"],
  remarcar: ["remarca", "remarcar", "pode remarcar"],
  cancelar: ["cancela", "cancelar", "pode cancelar"],
  aprovar_orcamento: ["aprova", "aprovar", "pode aprovar", "manda", "mandar", "pode mandar"],
  recusar_orcamento: ["recusa", "recusar", "pode recusar"],
  liberar_conversa: ["libera", "liberar", "pode liberar"],
  // Fatia 2.1c-1 (D38): as mudanças aceitam também as frases de FRASES_DO_SIM_DA_MUDANCA, por igualdade exata.
  mudar_preco: [],
  criar_servico: [],
  mudar_servico: [],
  mudar_horario: [],
  mudar_desconto: [],
  mudar_informacao: [],
  mudar_atendimento: [],
  criar_servicos: [],
  mudar_equipe: [],
  mudar_perguntas: [],
  // Vazio de propósito: o mesmo tipo serve para desligar, e "pode ligar" num resumo de desligar seria um "sim" errado.
  ligar_secretaria: [],
  guardar_resposta: [],
  mudar_resposta: [],
};

/** Frases que, nas mudanças de configuração, valem como "sim" (D38). Já normalizadas. */
export const FRASES_DO_SIM_DA_MUDANCA: readonly string[] = [
  "pode mudar",
  "pode trocar",
  "pode alterar",
  "pode cadastrar",
  "muda",
  "cadastra",
];

/** O `tipo` que `ehSimClaro` entende (só marcar, remarcar e cancelar têm tratamento próprio). */
export const TIPO_DO_SIM: Readonly<Partial<Record<TipoAcao, "marcar" | "remarcar" | "cancelar">>> =
  {
    marcar: "marcar",
    remarcar: "remarcar",
    cancelar: "cancelar",
  };

// ---------------------------------------------------------------------------------------------
// O cérebro do dono (fatia 2.1b, PR B): textos fixos, limites e a lista da guarda de saída
// ---------------------------------------------------------------------------------------------

/** O turno inteiro do dono desiste aos 150 s (menos que os 3 minutos da vez). */
export const TURNO_DONO_MAX_MS = 150_000;

/**
 * O que entra no histórico quando o turno anterior acabou com o aviso `system` por último e o dono
 * NÃO recebeu a resposta (queda do processo, vez perdida). Neutro: não afirma nada.
 */
export const TEXTO_RESPOSTA_DONO_NAO_ENVIADA = "(resposta anterior não enviada)";

/** Erro do modelo, M7 sem saída, tempo esgotado: o dono não tem a quem "chamar", então usa o painel. */
export const TEXTO_ERRO_DO_MODELO_DONO =
  "Não consegui responder agora. Tente de novo em instantes ou use o painel.";

/** A guarda "afirma que gravou" barrou duas vezes. */
export const TEXTO_GUARDA_DONO = "Não consegui responder agora. Pode repetir o pedido?";

/** Mais de 8 chamadas ao modelo ou mais de 12 ferramentas num mesmo turno. */
export const TEXTO_LIMITE_DO_TURNO_DONO =
  "Esse pedido ficou grande demais para resolver de uma vez. Peça uma coisa por vez.";

/** O aviso que volta ao modelo (mensagem `system`) quando a resposta dele afirma que gravou. */
export const AVISO_AFIRMA_QUE_GRAVOU =
  "Sua resposta foi barrada: ela diz que algo já foi gravado. Quem grava é o sistema, só depois do sim do dono. Reescreva sem dizer que bloqueou, marcou, remarcou, cancelou, aprovou, recusou, liberou, mudou, cadastrou, desativou, respondeu ao cliente, enviou ou guardou uma resposta: use uma ferramenta preparar_ ou responda só o que as consultas mostraram.";

/**
 * "DD/MM às HH:MM" de um instante no fuso da empresa (o fim da janela de 24 horas do dono). Fuso
 * desconhecido cai em São Paulo (a conta nunca falha por causa de um texto de aviso).
 */
export function rotuloDoInstante(instante: Date, fusoHorario: string): string {
  const formatar = (fuso: string): string => {
    const partes = new Intl.DateTimeFormat("pt-BR", {
      timeZone: fuso,
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(instante);
    const p = (tipo: string): string => partes.find((x) => x.type === tipo)?.value ?? "00";
    return `${p("day")}/${p("month")} às ${p("hour")}:${p("minute")}`;
  };
  try {
    return formatar(fusoHorario);
  } catch {
    return formatar("America/Sao_Paulo");
  }
}

/** O texto fixo ao bater o teto de custo da janela; o fim da janela é quando o Modo Dono volta. */
export function textoDoTeto(fimDaJanela: Date, fusoHorario: string): string {
  return `Por hoje, o Modo Dono chegou ao limite de uso. Use o painel; ele volta em ${rotuloDoInstante(fimDaJanela, fusoHorario)}.`;
}

/**
 * Expressões que, na resposta do modelo, afirmam que algo JÁ foi gravado ("bloqueei", "já está
 * marcado", "pronto, bloqueado"). Quem diz "pronto" é só o texto fixo do sistema, depois do "sim"
 * do dono. Já normalizadas (minúsculas, sem acento, sem pontuação), como `normalizarTexto` as
 * deixa; a guarda procura cada uma como palavra inteira ou expressão inteira.
 */
export const TERMOS_VERBO_PRIMEIRA_PESSOA: readonly string[] = [
  "bloqueei",
  "desbloqueei",
  "marquei",
  "remarquei",
  "cancelei",
  "aprovei",
  "recusei",
  "liberei",
  "gravei",
  "registrei",
  "enviei o valor",
  "enviei o orcamento",
  "avisei o cliente",
  "mudei",
  "alterei",
  "troquei",
  "criei",
  "cadastrei",
  "liguei",
  "desliguei",
  "atualizei",
  "desativei",
  "reativei",
  // Respostas guardadas (PR C, correção 1): o modelo não pode dizer que respondeu ao cliente.
  "respondi",
  "guardei",
  "enviei a resposta",
  "enviei sua resposta",
  "mandei a resposta",
];

export const TERMOS_AFIRMA_GRAVOU: readonly string[] = [
  // Primeira pessoa do passado: é o único tipo que aceita negação antes ("não marquei").
  ...TERMOS_VERBO_PRIMEIRA_PESSOA,
  // "já está / já ficou" ligado a uma ação: SEMPRE barrado, mesmo com "não" antes ("Não, já está
  // marcado." responde à pergunta e afirma que marcou). Não entra em `TERMOS_VERBO_PRIMEIRA_PESSOA`.
  ...[
    "bloqueado",
    "desbloqueado",
    "marcado",
    "remarcado",
    "cancelado",
    "aprovado",
    "recusado",
    "liberado",
    "gravado",
    "alterado",
    "mudado",
    "atualizado",
    "desativado",
  ].flatMap((p) => [`ja esta ${p}`, `ja ficou ${p}`]),
  // O começo dos textos fixos de sucesso: o modelo nunca os escreve.
  "pronto bloqueado",
  "pronto desbloqueado",
  "pronto marcado",
  "pronto remarcado",
  "pronto cancelado",
  "pronto orcamento aprovado",
  "pronto conversa liberada",
  "pronto mudanca gravada",
  // Respostas guardadas (PR C, correção 1). "ja esta guardada", "ja esta respondida" e "ja esta
  // desativada" NÃO entram: são verdadeiras sobre respostas antigas (a própria orientação de
  // `nada_muda` manda dizer "já está desativada"). Limite aceito: o modelo pode dizer isso sobre
  // uma resposta que já existia; não sobre uma que ele acabou de mandar.
  "ja ficou guardada",
  "ja ficou respondida",
  "ja ficou respondido",
  "ja foi enviada",
  "ja ficou enviada",
  "ja ficou trocada",
  "ja ficou desativada",
  "o cliente recebeu a resposta",
  "o cliente ja recebeu",
  "resposta enviada",
  "pronto resposta guardada",
  "pronto respondido",
  "pronto guardado",
  "pronto guardada",
  // Envio ao cliente (PR C, correção 2): "pronto, enviei ao cliente" e "a resposta foi enviada".
  // "resposta foi enviada" barra também frases verdadeiras, como "Nenhuma resposta foi enviada ainda.";
  // o efeito é uma reescrita (limite aceito), não um bloqueio.
  "pronto enviei",
  "pronto enviado",
  "pronto enviada",
  "resposta foi enviada",
];

/**
 * O que, logo antes de um termo de `TERMOS_VERBO_PRIMEIRA_PESSOA` (normalizado, com espaço em volta),
 * o NEGA: "não marquei", "ainda não bloqueei", "nem guardei". Uma ocorrência negada não afirma nada; outra ocorrência
 * do mesmo termo, ou de outro, sem negação, continua barrando. Os demais termos nunca são negados.
 */
// "ainda nao" é redundante: todo "ainda nao X" termina em "nao X", e "nao" sozinho já é checado.
// Fica aqui só como documentação do que a guarda aceita como negação.
export const PREFIXOS_DE_NEGACAO: readonly string[] = ["nao", "ainda nao", "nem"];
