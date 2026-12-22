/**
 * A porta do modelo (plano 7.1): a única coisa que o resto da secretária conhece do provedor. Este
 * arquivo NÃO importa o SDK da Anthropic (só `modelo-anthropic.ts` importa; teste P15). Os blocos
 * de conteúdo são opacos: o laço lê só `type`, `text`, `id`, `name` e `input` e NUNCA altera nem
 * remove um bloco (o raciocínio do Haiku precisa chegar intacto ao Sonnet).
 */
import type { Esforco } from "../dominio/secretaria.ts";

export type { Esforco };

/** Um bloco de conteúdo exatamente como o modelo o devolveu (JSON). */
export type BlocoOpaco = Readonly<Record<string, unknown>> & { readonly type: string };

/** Uma parte do prompt de sistema; `cache: true` marca o fim do trecho que vale guardar em cache. */
export interface BlocoSistema {
  readonly texto: string;
  readonly cache: boolean;
}

/**
 * A API aceita no máximo esta quantidade de ferramentas com `strict: true` por pedido (medido com
 * 22 e com 20: 400, "Too many strict tools" e "The compiled grammar is too large", coordenação, 22/12/2026).
 */
export const MAX_FERRAMENTAS_ESTRITAS = 20;

export interface DefinicaoFerramenta {
  readonly name: string;
  readonly description: string;
  /** JSON Schema do objeto de entrada (com `additionalProperties: false`). */
  readonly input_schema: Readonly<Record<string, unknown>>;
  /**
   * Ausente ou true: a API confere a entrada pelo esquema (strict). false: só o Zod do backend
   * confere. A API aceita no máximo `MAX_FERRAMENTAS_ESTRITAS` por pedido.
   */
  readonly estrita?: boolean;
}

/**
 * `system` é uma mensagem de sistema no meio da conversa (o aviso das guardas de saída). Regras da
 * API (Haiku 5.5 e Sonnet 5.5, sem beta): vem logo depois de uma mensagem `user`, nunca depois de
 * uma `assistant` nem como a primeira; é a última ou é seguida por uma `assistant`; só texto.
 */
export type PapelMensagem = "user" | "assistant" | "system";

export interface MensagemModelo {
  readonly papel: PapelMensagem;
  readonly blocos: readonly BlocoOpaco[];
}

export interface PedidoModelo {
  /** "claude-haiku-5-5" ou "claude-sonnet-5-5". */
  readonly modelo: string;
  /** [parte fixa (cache), parte da empresa (cache)]. */
  readonly sistema: readonly BlocoSistema[];
  readonly ferramentas: readonly DefinicaoFerramenta[];
  /** Papel e blocos opacos, reenviados sem mudança. */
  readonly mensagens: readonly MensagemModelo[];
  readonly esforco: Esforco;
  readonly maxTokens: number;
  /**
   * Conversa aberta antes de uma implantação que mudou a parte fixa do prompt ou as ferramentas
   * (plano 10.5): os blocos de raciocínio antigos podem não valer mais, e o adaptador pede à API
   * que os descarte em vez de dar erro 400 (`drop_block`, V4).
   */
  readonly descartarRaciocinioInvalido?: boolean;
  /**
   * O que sobra do tempo do turno, em milissegundos. O adaptador nunca espera mais que isso, novas
   * tentativas inclusas (cada tentativa recebe a parte que lhe cabe). Sem o campo, vale o tempo
   * limite padrão do adaptador.
   */
  readonly prazoMs?: number;
}

export interface UsoModelo {
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita5m: number;
  readonly cacheEscrita1h: number;
}

export const USO_ZERO: UsoModelo = {
  entrada: 0,
  saida: 0,
  cacheLeitura: 0,
  cacheEscrita5m: 0,
  cacheEscrita1h: 0,
};

export type ParadaPor = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "outro";

/** Tentativa que a API fez e descartou antes de a resposta sair (troca no servidor): é cobrada. */
export interface TentativaDescartada {
  readonly modelo: string;
  readonly uso: UsoModelo;
}

export interface RespostaModelo {
  /** Guardados como vieram (raciocínio incluso). */
  readonly blocos: readonly BlocoOpaco[];
  readonly paradaPor: ParadaPor;
  /** O uso da tentativa que produziu a resposta. */
  readonly uso: UsoModelo;
  /** `response.model`. */
  readonly modeloQueRespondeu: string;
  /** Só quando a API trocou de modelo no servidor: as tentativas recusadas (cobradas à parte). */
  readonly tentativasDescartadas?: readonly TentativaDescartada[];
}

export type CodigoErroModelo =
  | "indisponivel"
  | "limite_taxa"
  | "tempo_esgotado"
  | "requisicao_invalida"
  | "autenticacao"
  | "desconhecido";

/** Erro do provedor: só código e status; nunca texto de conversa nem a mensagem do SDK. */
export class ErroModelo extends Error {
  readonly codigo: CodigoErroModelo;
  readonly status: number | null;
  constructor(codigo: CodigoErroModelo, status: number | null = null) {
    super(codigo);
    this.name = "ErroModelo";
    this.codigo = codigo;
    this.status = status;
  }
}

export interface ModeloConversa {
  responder(pedido: PedidoModelo): Promise<RespostaModelo>;
}
