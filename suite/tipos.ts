/**
 * Tipos da suíte de conversas reais (plano 13). Nada aqui toca a API: os roteiros são dados (mensagens
 * fixas do cliente) e verificações determinísticas sobre o banco e o texto.
 */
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
}

export interface ContextoRoteiro {
  readonly mundo: Mundo;
  /** Telefone do simulador desta conversa. */
  readonly telefone: string;
  /** `dia(1)` é o primeiro dia útil (não domingo) a partir de amanhã, `dia(2)` o seguinte... */
  readonly dia: (n: number) => DiaDaSuite;
  readonly proximoDomingo: () => DiaDaSuite;
}

/** Um turno do cliente. `antes` roda no banco antes de a mensagem entrar (preparar o cenário). */
export interface PassoRoteiro {
  readonly cliente: string;
  readonly antes?: (e: ApoioDoRoteiro) => Promise<void>;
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
}

/** Um intervalo em que o profissional não está livre (agendamento ativo ou compromisso pessoal). */
export interface OcupacaoLida {
  readonly profissionalId: string;
  readonly inicio: Date;
  readonly fim: Date;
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
}

export interface Roteiro {
  /** "NN-nome-curto": único; `--roteiro` aceita o nome inteiro ou o número. */
  readonly nome: string;
  readonly titulo: string;
  /** Prepara a agenda antes da conversa (agendamentos que o cliente já tem). */
  readonly semear?: (ctx: ContextoRoteiro, apoio: ApoioDeSemeadura) => Promise<void>;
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
}
