/**
 * O adaptador real da porta do modelo: o ÚNICO arquivo de `src/` que importa o SDK da Anthropic
 * (teste P15). Traduz o `PedidoModelo` para a API de mensagens e a resposta, o uso e os erros de
 * volta para os tipos da porta.
 *
 * Regras do plano (7.2), conferidas nos tipos do SDK 1.22.0 e na documentação em 17/12/2026:
 *  - nunca se envia `temperature`, `top_p`, `top_k` nem `budget_tokens` (dão 400 nestes modelos);
 *  - raciocínio adaptativo (`thinking: {type: "adaptive"}`), esforço sempre explícito, ferramentas
 *    com `strict: true` (salvo as que a definição marca `estrita: false`), `tool_choice: auto` (forçar dá 400 no Sonnet) e sem streaming;
 *  - cache: uma marca no fim da parte fixa, outra no fim da parte da empresa e a marca automática
 *    da cauda (`cache_control` no topo do pedido);
 *  - `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) só nas chamadas ao Sonnet; o
 *    Haiku 5.5 não tem troca automática no servidor (V3);
 *  - `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` (beta
 *    `thinking-binding-controls-2026-08-01`) só quando o pedido manda descartar o raciocínio que
 *    deixou de valer (conversa aberta antes de uma implantação que mudou o prompt fixo; V4);
 *  - a chave vem de `lerChaveAnthropic`, nunca entra em log, em erro nem em `ConfigPainel`;
 *  - os erros são traduzidos pela CLASSE tipada do SDK; a mensagem do erro nunca é lida nem
 *    guardada (ela poderia carregar texto da conversa), e o erro original não vira `cause`.
 */
import Anthropic from "@anthropic-ai/sdk";
import {
  type BlocoOpaco,
  ErroModelo,
  type ModeloConversa,
  type ParadaPor,
  type PedidoModelo,
  type RespostaModelo,
  type TentativaDescartada,
  type UsoModelo,
} from "./modelo.ts";
import { precoDoModelo } from "./precos.ts";

export const BETA_TROCA_NO_SERVIDOR = "server-side-fallback-2026-07-01";
export const BETA_RACIOCINIO_DESCARTAVEL = "thinking-binding-controls-2026-08-01";

export interface OpcoesModeloAnthropic {
  /** Chave da API (de `lerChaveAnthropic`). Nunca é registrada. */
  readonly chave: string;
  /** `fetch` próprio (testes do adaptador sem rede; V5). Padrão: o global. */
  readonly fetch?: typeof globalThis.fetch;
  /** Tempo limite de cada chamada (padrão 60 s). */
  readonly timeoutMs?: number;
  /** Novas tentativas do próprio SDK (padrão 1). */
  readonly maxRetries?: number;
}

type ClienteAnthropic = InstanceType<typeof Anthropic>;
type Parametros = Parameters<ClienteAnthropic["beta"]["messages"]["create"]>[0];

function numero(valor: unknown): number {
  return typeof valor === "number" && Number.isFinite(valor) && valor >= 0 ? valor : 0;
}

function objeto(valor: unknown): Record<string, unknown> | null {
  return typeof valor === "object" && valor !== null ? (valor as Record<string, unknown>) : null;
}

/** Lê o uso da API (`usage` ou uma iteração dele) para a forma da porta. */
function lerUso(bruto: unknown): UsoModelo {
  const u = objeto(bruto) ?? {};
  const criacao = objeto(u.cache_creation);
  const total = numero(u.cache_creation_input_tokens);
  let escrita5m = numero(criacao?.ephemeral_5m_input_tokens);
  const escrita1h = numero(criacao?.ephemeral_1h_input_tokens);
  // Sem o detalhe por validade, o total de escrita conta como o de 5 minutos (o padrão).
  if (criacao === null && total > 0) {
    escrita5m = total;
  }
  return {
    entrada: numero(u.input_tokens),
    saida: numero(u.output_tokens),
    cacheLeitura: numero(u.cache_read_input_tokens),
    cacheEscrita5m: escrita5m,
    cacheEscrita1h: escrita1h,
  };
}

function lerParada(bruto: unknown): ParadaPor {
  switch (bruto) {
    case "end_turn":
    case "tool_use":
    case "max_tokens":
    case "refusal":
      return bruto;
    default:
      return "outro";
  }
}

/**
 * As tentativas que a API fez e recusou antes de a resposta sair (troca no servidor): cada uma é
 * cobrada com o preço do seu modelo. A tentativa que serviu a resposta é o `usage` de cima.
 */
function lerTentativasDescartadas(usage: unknown, modeloPedido: string): TentativaDescartada[] {
  const iteracoes = objeto(usage)?.iterations;
  if (!Array.isArray(iteracoes)) {
    return [];
  }
  const descartadas: TentativaDescartada[] = [];
  for (const it of iteracoes) {
    const o = objeto(it);
    if (o?.type !== "message") {
      continue;
    }
    descartadas.push({
      modelo: typeof o.model === "string" && o.model !== "" ? o.model : modeloPedido,
      uso: lerUso(o),
    });
  }
  // Uma única `message` é a própria tentativa que respondeu (sem troca): não é descartada.
  return descartadas.length > 1 || iteracoes.some((i) => objeto(i)?.type === "fallback_message")
    ? descartadas
    : [];
}

/** A tradução de erro do SDK para a porta: só pela classe e pelo status, nunca pela mensagem. */
export function traduzirErro(erro: unknown): ErroModelo {
  if (erro instanceof ErroModelo) {
    return erro;
  }
  if (erro instanceof Anthropic.APIConnectionTimeoutError) {
    return new ErroModelo("tempo_esgotado");
  }
  if (erro instanceof Anthropic.APIConnectionError) {
    return new ErroModelo("indisponivel");
  }
  if (erro instanceof Anthropic.RateLimitError) {
    return new ErroModelo("limite_taxa", 429);
  }
  if (
    erro instanceof Anthropic.AuthenticationError ||
    erro instanceof Anthropic.PermissionDeniedError ||
    erro instanceof Anthropic.PaymentRequiredError
  ) {
    return new ErroModelo("autenticacao", erro.status);
  }
  if (erro instanceof Anthropic.RequestTimeoutError) {
    return new ErroModelo("tempo_esgotado", 408);
  }
  if (erro instanceof Anthropic.InternalServerError) {
    return new ErroModelo("indisponivel", erro.status);
  }
  if (
    erro instanceof Anthropic.BadRequestError ||
    erro instanceof Anthropic.UnprocessableEntityError ||
    erro instanceof Anthropic.NotFoundError ||
    erro instanceof Anthropic.ContentTooLargeError ||
    erro instanceof Anthropic.ConflictError
  ) {
    return new ErroModelo("requisicao_invalida", erro.status);
  }
  if (erro instanceof Anthropic.APIError) {
    return new ErroModelo("desconhecido", typeof erro.status === "number" ? erro.status : null);
  }
  return new ErroModelo("desconhecido");
}

/** A mensagem de sistema só leva texto (regra da API): junta os blocos de texto do aviso. */
function textoDaMensagemDeSistema(blocos: readonly BlocoOpaco[]): string {
  return blocos
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n");
}

/** Monta o corpo do pedido (função pura: os testes conferem o que seria enviado). */
export function montarPedidoAnthropic(pedido: PedidoModelo): { corpo: Parametros } {
  const betas: string[] = [];
  const aceitaTroca = precoDoModelo(pedido.modelo)?.aceitaFallbackNoServidor === true;
  if (aceitaTroca) {
    betas.push(BETA_TROCA_NO_SERVIDOR);
  }
  if (pedido.descartarRaciocinioInvalido === true) {
    betas.push(BETA_RACIOCINIO_DESCARTAVEL);
  }
  const corpo: Parametros = {
    model: pedido.modelo,
    max_tokens: pedido.maxTokens,
    system: pedido.sistema.map((parte) => ({
      type: "text" as const,
      text: parte.texto,
      ...(parte.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
    })),
    tools: pedido.ferramentas.map((f) => ({
      name: f.name,
      description: f.description,
      input_schema: f.input_schema as { type: "object" },
      strict: f.estrita !== false,
    })),
    tool_choice: { type: "auto" },
    thinking:
      pedido.descartarRaciocinioInvalido === true
        ? { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } }
        : { type: "adaptive" },
    output_config: { effort: pedido.esforco },
    cache_control: { type: "ephemeral" },
    // Os blocos são opacos: voltam à API exatamente como ela os devolveu. A mensagem de sistema
    // (o aviso das guardas) vai como `{role: "system", content: "<texto>"}`: o SDK 1.22.0 já a
    // aceita nos tipos (`BetaSystemMessageParam`); o cast de baixo cobre só os blocos opacos.
    // Sem `clear_at`: o padrão ("never") mantém o aviso em toda chamada, e o histórico só cresce.
    messages: pedido.mensagens.map((m) =>
      m.papel === "system"
        ? { role: "system" as const, content: textoDaMensagemDeSistema(m.blocos) }
        : { role: m.papel, content: m.blocos },
    ) as unknown as Parametros["messages"],
    ...(aceitaTroca ? { fallbacks: "default" as const } : {}),
    ...(betas.length > 0 ? { betas } : {}),
  };
  return { corpo };
}

/** O modelo real. Só é criado com a chave da API em mãos (ver `criarSecretariaDoAmbiente`). */
/** O tempo de cada tentativa: o padrão, ou a parte que cabe a cada uma do prazo que sobra ao turno. */
export function tempoPorTentativa(
  padraoMs: number,
  maxRetries: number,
  prazoMs: number | undefined,
): number {
  if (prazoMs === undefined || !Number.isFinite(prazoMs)) {
    return padraoMs;
  }
  return Math.max(1, Math.min(padraoMs, Math.floor(prazoMs / (1 + maxRetries))));
}

export function criarModeloAnthropic(opcoes: OpcoesModeloAnthropic): ModeloConversa {
  const maxRetries = opcoes.maxRetries ?? 1;
  const timeoutPadrao = opcoes.timeoutMs ?? 60_000;
  const cliente = new Anthropic({
    apiKey: opcoes.chave,
    // Sempre a API da Anthropic, qualquer que seja o ambiente (`ANTHROPIC_BASE_URL` mandaria a chave
    // e a conversa para outro servidor), e sem o log do SDK (ele poderia registrar o corpo do pedido).
    baseURL: "https://api.anthropic.com",
    logLevel: "off",
    maxRetries,
    timeout: timeoutPadrao,
    ...(opcoes.fetch === undefined ? {} : { fetch: opcoes.fetch }),
  });

  return {
    async responder(pedido: PedidoModelo): Promise<RespostaModelo> {
      const { corpo } = montarPedidoAnthropic(pedido);
      let resposta: Awaited<ReturnType<ClienteAnthropic["beta"]["messages"]["create"]>>;
      try {
        resposta = await cliente.beta.messages.create(
          { ...corpo, stream: false },
          { timeout: tempoPorTentativa(timeoutPadrao, maxRetries, pedido.prazoMs) },
        );
      } catch (erro) {
        throw traduzirErro(erro);
      }
      // Cópia profunda em JSON: o bloco volta ao histórico exatamente como veio.
      const blocos = JSON.parse(JSON.stringify(resposta.content ?? [])) as BlocoOpaco[];
      const tentativas = lerTentativasDescartadas(resposta.usage, pedido.modelo);
      return {
        blocos,
        paradaPor: lerParada(resposta.stop_reason),
        uso: lerUso(resposta.usage),
        modeloQueRespondeu: typeof resposta.model === "string" ? resposta.model : pedido.modelo,
        ...(tentativas.length > 0 ? { tentativasDescartadas: tentativas } : {}),
      };
    },
  };
}
