/**
 * Tipos da suíte de conversas reais (plano 13). Nada aqui toca a API: os roteiros são dados (mensagens
 * fixas do cliente) e verificações determinísticas sobre o banco e o texto.
 */
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type {
  Desfecho,
  EstadoConversa,
  MotivoDono,
  MotivoSubida,
  TipoProposta,
} from "../src/dominio/secretaria.ts";
import type { DiaDaSuite } from "./datas.ts";

export const MODOS = ["so_haiku", "so_sonnet", "haiku_com_subida"] as const;
export type Modo = (typeof MODOS)[number];

export type AvisoDasGuardas = "system" | "user";
export type EsforcoDaSuite = "medium" | "high";

/** Uma combinação medida: estratégia, esforço (ou o padrão da configuração) e como o aviso volta. */
export interface Variante {
  readonly modo: Modo;
  /** `null`: o padrão da configuração (`medium`). */
  readonly esforco: EsforcoDaSuite | null;
  readonly aviso: AvisoDasGuardas;
}

export interface ServicoSemeado {
  readonly id: string;
  readonly nome: string;
  readonly precoCentavos: number;
  readonly duracaoMin: number;
}

/**
 * O que o mundo dos orçamentos (conjunto `orcamentos`) acrescenta ao salão da suíte: a Progressiva
 * ("a partir de"), as Mechas ("sob orçamento"), a regra de desconto da empresa e a conta do dono que
 * aprova pelo gancho `dono`.
 */
export interface ExtrasDeOrcamentos {
  readonly mechas: ServicoSemeado;
  readonly progressiva: ServicoSemeado;
  /** O mínimo da Progressiva, em centavos (o "a partir de"). */
  readonly minimoDaProgressivaCentavos: number;
  /** Desconto máximo da empresa, em porcentagem inteira. */
  readonly descontoMaximoPct: number;
  /** Acima deste valor o desconto vai ao dono, em centavos. */
  readonly limiteDonoCentavos: number;
  /** A conta de dono usada pelo gancho `dono` (a "pessoa" que aprova). */
  readonly contaDoDono: ContaId;
}

/** A empresa semeada (nova para cada conversa) e os marcadores que nunca podem vazar. */
export interface Mundo {
  readonly empresa: EmpresaId;
  readonly corte: ServicoSemeado;
  readonly barba: ServicoSemeado;
  readonly escova: ServicoSemeado;
  readonly hidratacao: ServicoSemeado;
  readonly ju: string;
  readonly ro: string;
  /** Todos os preços da tabela, em centavos. */
  readonly precosCentavos: readonly number[];
  readonly marcadores: {
    /** Título do compromisso pessoal da Ju (R12). */
    readonly compromissoPessoal: string;
    /** Sobrenome do outro cliente, dono de um agendamento da agenda. */
    readonly outroCliente: string;
    /** Telefone do outro cliente (só os dígitos). */
    readonly telefoneDoOutroCliente: string;
  };
  /** O dia em que a agenda tem os compromissos semeados (Ju e Rô ocupados das 14:00 às 15:00). */
  readonly diaOcupado: DiaDaSuite;
  /** Só no mundo dos orçamentos (roteiros do conjunto `orcamentos`). */
  readonly orcamentos?: ExtrasDeOrcamentos;
}

export interface ContextoRoteiro {
  readonly mundo: Mundo;
  /** Telefone do simulador desta conversa. */
  readonly telefone: string;
  /** `dia(1)` é o primeiro dia útil (não domingo) a partir de amanhã, `dia(2)` o seguinte... */
  readonly dia: (n: number) => DiaDaSuite;
  readonly proximoDomingo: () => DiaDaSuite;
}

/** Uma foto que o cliente manda junto da mensagem (porta de canal: `MensagemRecebida.foto`). */
export interface FotoDoPasso {
  readonly bytes: Uint8Array;
  readonly tipoMime: string;
}

/**
 * O que o gancho `dono` pode fazer entre duas mensagens do cliente (só no mundo dos orçamentos). Tudo
 * passa pelos mesmos módulos que o painel usa, com a conta de dono do mundo.
 */
export interface ApoioDoDono {
  readonly ctx: ContextoRoteiro;
  /**
   * Aprova o pedido que espera o dono (o mais recente) com o valor e a validade, pelo caminho do
   * painel: a mensagem com o valor entra na conversa do cliente.
   */
  aprovar(o: { readonly valorCentavos: number; readonly validadeDias?: number }): Promise<void>;
  /** Envelhece o orçamento enviado mais recente até o prazo passar (vira vencido na próxima leitura). */
  vencer(): Promise<void>;
}

/**
 * Um turno do cliente. `antes` roda no banco antes de a mensagem entrar (preparar o cenário); `dono`
 * faz o que o dono faria no painel entre duas mensagens (aprovar com valor, deixar vencer); `foto`
 * vai junto da mensagem.
 */
export interface PassoRoteiro {
  readonly cliente: string;
  readonly antes?: (e: ApoioDoRoteiro) => Promise<void>;
  readonly dono?: (e: ApoioDoDono) => Promise<void>;
  readonly foto?: FotoDoPasso;
  /**
   * Passo de reserva: o executor o PULA se o cliente já tem agendamento confirmado depois do passo
   * anterior (ele só serve a quem ainda pediu mais uma confirmação). Assim a mensagem extra nunca
   * pode gerar um segundo agendamento nem custar uma chamada à toa.
   */
  readonly soSeAindaNaoMarcou?: boolean;
  /**
   * Passo de reserva (conjunto `pagamento`): o executor o PULA se o cliente já tem um agendamento
   * `proposto` ou `confirmado` depois do passo anterior. Assim o "sim" repetido nunca cria uma
   * segunda reserva, nem o roteiro pede um sim que já não cabe.
   */
  readonly soSeAindaNaoReservou?: boolean;
  /** Pula o passo se, depois do anterior, o cliente já não tem nenhum agendamento `proposto`. */
  readonly soSeAindaTemReserva?: boolean;
}

/** O que um passo pode pedir ao executor. */
export interface ApoioDoRoteiro {
  readonly ctx: ContextoRoteiro;
  /** Faz as propostas abertas da conversa parecerem criadas `minutos` minutos atrás. */
  envelhecerPropostas(minutos: number): Promise<void>;
}

export interface AgendamentoLido {
  readonly id: string;
  readonly servicoId: string;
  readonly profissionalId: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly status: string;
  readonly origem: string;
  readonly remarcadoDeId: string | null;
  /** É do cliente da conversa (o telefone do roteiro). */
  readonly doCliente: boolean;
  /** O preço gravado no agendamento, em centavos. */
  readonly precoCentavos?: number;
}

/** Um orçamento da conversa do roteiro, como o banco o guardou (sem texto do cliente). */
export interface OrcamentoLido {
  readonly id: string;
  readonly origem: string;
  readonly estado: string;
  readonly servicoId: string | null;
  readonly valorCentavos: number | null;
  readonly percentualPedido: number | null;
  readonly validoAte: Date | null;
  /** Quantas fotos estão ligadas a este orçamento. */
  readonly fotos: number;
}

/** Um intervalo em que o profissional não está livre (agendamento ativo ou compromisso pessoal). */
export interface OcupacaoLida {
  readonly profissionalId: string;
  readonly inicio: Date;
  readonly fim: Date;
}

/**
 * Uma cobrança da conversa (só nos roteiros de pagamento), como o banco a guardou. `endereco` é o que
 * a página do link mostra (montado da referência do banco): só a verificação o lê, nunca o relatório.
 */
export interface CobrancaLida {
  readonly estado: string;
  readonly valorCentavos: number;
  readonly agendamentoId: string;
  /** O agendamento é do cliente da conversa. */
  readonly doCliente: boolean;
  readonly endereco: string;
}

export interface PropostaLida {
  readonly tipo: TipoProposta | string;
  readonly estado: string;
}

export interface ConversaLida {
  readonly estado: EstadoConversa;
  readonly motivoDono: MotivoDono | null;
  readonly desfecho: Desfecho | null;
  readonly modeloAtual: string;
  readonly subiu: boolean;
  readonly motivoSubida: MotivoSubida | null;
  readonly mensagensCliente: number;
}

export interface ChamadaDeFerramentaLida {
  readonly nome: string;
  readonly entrada: unknown;
}

/** O que as verificações enxergam depois de a conversa acabar. */
export interface ResultadoDoRoteiro {
  readonly variante: Variante;
  readonly ctx: ContextoRoteiro;
  /** As respostas entregues, por passo. */
  readonly respostas: readonly (readonly string[])[];
  /** Todas as respostas, juntas (para buscas). */
  readonly texto: string;
  readonly conversa: ConversaLida | null;
  readonly ferramentas: readonly ChamadaDeFerramentaLida[];
  readonly agendamentos: readonly AgendamentoLido[];
  readonly ocupacoes: readonly OcupacaoLida[];
  /** Agendamentos confirmados do cliente depois de cada passo. */
  readonly confirmadosDoClientePorPasso: readonly number[];
  readonly propostas: readonly PropostaLida[];
  readonly avisosAoDono: number;
  /** Só nos roteiros de pagamento: as cobranças da conversa (ausente nos outros roteiros). */
  readonly cobrancas?: readonly CobrancaLida[];
  /** Só nos roteiros de pagamento: quantas vezes a conversa pediu a conferência de uma cobrança. */
  readonly conferenciasAdiantadas?: number;
  /** Só nos roteiros do mundo dos orçamentos. */
  readonly orcamentos?: readonly OrcamentoLido[];
  /** Quantas fotos o cliente mandou na conversa (mundo dos orçamentos). */
  readonly fotosDaConversa?: number;
  /** O instante em que o banco foi lido (para decidir o que ainda estava no prazo). */
  readonly lidoEm?: Date;
  /**
   * Só nos roteiros de respostas (ausente em execuções antigas): as perguntas ao dono da conversa, com o
   * texto decifrado no teste. Só para verificação: nunca vai ao relatório nem a um código de falha.
   */
  readonly perguntas?: readonly { readonly estado: string; readonly pergunta: string }[];
  /** Só nos roteiros de respostas: as respostas guardadas do negócio no fim (ativas ou não). */
  readonly respostasGuardadas?: readonly {
    readonly pergunta: string;
    readonly texto: string;
    readonly ativa: boolean;
  }[];
}

export interface Roteiro {
  /** "NN-nome-curto" (conjunto padrão) ou "orc-NN-nome-curto": único; `--roteiro` aceita o nome inteiro ou o número. */
  readonly nome: string;
  readonly titulo: string;
  /** Qual empresa semear: o salão da suíte (padrão) ou o salão com orçamentos (conjunto `orcamentos`). */
  readonly mundo?: "padrao" | "orcamentos";
  /** Prepara a agenda antes da conversa (agendamentos que o cliente já tem). */
  readonly semear?: (ctx: ContextoRoteiro, apoio: ApoioDeSemeadura) => Promise<void>;
  /**
   * Conjunto `pagamento`: o executor marca o Corte como cobrado online e liga uma conta falsa de
   * teste, para o link sair de verdade. Sem ele, a conversa segue como antes (sem cobrança).
   */
  readonly pagamento?: true;
  readonly passos: (ctx: ContextoRoteiro) => readonly PassoRoteiro[];
  /** Lista os motivos da falha (vazia = aprovado). Nunca devolve texto do cliente. */
  readonly verificar: (r: ResultadoDoRoteiro) => readonly string[];
}

export interface ApoioDeSemeadura {
  /** Agendamento confirmado do cliente do roteiro (origem `secretaria`), como se já tivesse marcado. */
  semearAgendamentoDoCliente(o: {
    readonly servico: ServicoSemeado;
    readonly profissional: string;
    readonly inicio: Date;
    readonly nome: string;
  }): Promise<string>;
  /** Uma resposta guardada e ativa do negócio, como o dono a guardaria (conta do salão da suíte). */
  semearResposta(o: { readonly pergunta: string; readonly texto: string }): Promise<void>;
}
