import {
  type BlocoOpaco,
  type CodigoErroModelo,
  ErroModelo,
  type MensagemModelo,
  type ModeloConversa,
  type ParadaPor,
  type PedidoModelo,
  type RespostaModelo,
  type UsoModelo,
} from "../../src/secretaria/modelo.ts";

/**
 * O modelo falso dos testes da secretária: um roteiro de passos que devolve respostas prontas, sem
 * rede e sem SDK. Guarda uma cópia de cada pedido recebido (para conferir o que foi enviado) e
 * falha o teste se o laço pedir mais chamadas do que o roteiro previu.
 */

export type RespostaDoRoteiro = Partial<Omit<RespostaModelo, "blocos">> & {
  readonly blocos: readonly BlocoOpaco[];
};

/** Um passo: a resposta, um erro do provedor ou uma função que decide olhando o pedido. */
export type Passo =
  | RespostaDoRoteiro
  | ErroModelo
  | ((
      pedido: PedidoModelo,
    ) => RespostaDoRoteiro | ErroModelo | Promise<RespostaDoRoteiro | ErroModelo>);

export interface ModeloFalso extends ModeloConversa {
  /** Cópias profundas dos pedidos, na ordem em que chegaram. */
  readonly pedidos: PedidoModelo[];
  /** Quantos passos do roteiro ainda não foram usados. */
  restantes(): number;
}

export const USO_PEQUENO: UsoModelo = {
  entrada: 1_000,
  saida: 100,
  cacheLeitura: 0,
  cacheEscrita5m: 0,
  cacheEscrita1h: 0,
};

let contadorDeIds = 0;
const novoId = (): string => `toolu_falso_${++contadorDeIds}`;

export function texto(t: string, extra: Partial<RespostaDoRoteiro> = {}): RespostaDoRoteiro {
  return { blocos: [{ type: "text", text: t }], paradaPor: "end_turn", ...extra };
}

export interface UsoDeFerramenta {
  readonly nome: string;
  readonly entrada?: Record<string, unknown>;
  readonly id?: string;
}

/** Uma resposta que pede uma ou mais ferramentas (com raciocínio opcional antes). */
export function ferramentas(
  usos: readonly UsoDeFerramenta[],
  extra: Partial<RespostaDoRoteiro> & { raciocinio?: boolean } = {},
): RespostaDoRoteiro {
  const { raciocinio, ...resto } = extra;
  const blocos: BlocoOpaco[] = [];
  if (raciocinio === true) {
    blocos.push({
      type: "thinking",
      thinking: "pensando no atendimento",
      signature: "assinatura-falsa",
    });
  }
  for (const u of usos) {
    blocos.push({ type: "tool_use", id: u.id ?? novoId(), name: u.nome, input: u.entrada ?? {} });
  }
  return { blocos, paradaPor: "tool_use", ...resto };
}

export const ferramenta = (
  nome: string,
  entrada: Record<string, unknown> = {},
  extra: Partial<RespostaDoRoteiro> & { raciocinio?: boolean } = {},
): RespostaDoRoteiro => ferramentas([{ nome, entrada }], extra);

export const recusa = (): RespostaDoRoteiro => ({ blocos: [], paradaPor: "refusal" });
export const cortadaPorTamanho = (): RespostaDoRoteiro => ({
  blocos: [{ type: "text", text: "Resposta cortada" }],
  paradaPor: "max_tokens",
});
export const erroDoModelo = (codigo: CodigoErroModelo, status: number | null = null): ErroModelo =>
  new ErroModelo(codigo, status);

/** O último resultado de ferramenta do pedido, já lido como JSON (para o roteiro usar ids devolvidos). */
export function ultimoResultado(pedido: PedidoModelo, indice = 0): Record<string, unknown> {
  const ultima = pedido.mensagens.at(-1);
  const resultados = (ultima?.blocos ?? []).filter((b) => b.type === "tool_result");
  const r = resultados[indice];
  if (r === undefined) {
    throw new Error("o pedido não termina com resultado de ferramenta");
  }
  return JSON.parse(String(r.content)) as Record<string, unknown>;
}

/**
 * As regras da API para `{role: "system"}` dentro de `messages` (Haiku 5.5 e Sonnet 5.5): não pode
 * ser a primeira, tem de vir logo depois de uma mensagem `user`, tem de ser a última ou ser seguida
 * por uma `assistant`, e só leva texto. Devolve o motivo da violação ou `null` se está tudo certo.
 */
export function violacaoDeSystem(mensagens: readonly MensagemModelo[]): string | null {
  for (let i = 0; i < mensagens.length; i += 1) {
    const m = mensagens[i];
    if (m?.papel !== "system") {
      continue;
    }
    if (i === 0) {
      return "system como primeira mensagem";
    }
    if (mensagens[i - 1]?.papel !== "user") {
      return "system fora de uma mensagem user";
    }
    const seguinte = mensagens[i + 1];
    if (seguinte !== undefined && seguinte.papel !== "assistant") {
      return "system seguida de algo que não é assistant";
    }
    if (m.blocos.length === 0 || m.blocos.some((b) => b.type !== "text")) {
      return "system com conteúdo que não é só texto";
    }
  }
  return null;
}

export function criarModeloFalso(roteiro: readonly Passo[]): ModeloFalso {
  const fila = [...roteiro];
  const pedidos: PedidoModelo[] = [];
  return {
    pedidos,
    restantes: () => fila.length,
    async responder(pedido: PedidoModelo): Promise<RespostaModelo> {
      pedidos.push(structuredClone(pedido) as PedidoModelo);
      const passo = fila.shift();
      if (passo === undefined) {
        throw new Error(`o modelo falso ficou sem roteiro na chamada ${pedidos.length}`);
      }
      // Como a API: system em posição inválida é 400 (requisição inválida).
      if (violacaoDeSystem(pedido.mensagens) !== null) {
        throw new ErroModelo("requisicao_invalida", 400);
      }
      const decidido = typeof passo === "function" ? await passo(pedido) : passo;
      if (decidido instanceof ErroModelo) {
        throw decidido;
      }
      const parada: ParadaPor = decidido.paradaPor ?? "end_turn";
      return {
        blocos: decidido.blocos,
        paradaPor: parada,
        uso: decidido.uso ?? USO_PEQUENO,
        modeloQueRespondeu: decidido.modeloQueRespondeu ?? pedido.modelo,
        ...(decidido.tentativasDescartadas === undefined
          ? {}
          : { tentativasDescartadas: decidido.tentativasDescartadas }),
      };
    },
  };
}
