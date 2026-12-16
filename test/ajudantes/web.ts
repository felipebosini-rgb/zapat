import { Writable } from "node:stream";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { type ConfigPainel, lerConfigPainel } from "../../src/config.ts";
import { EnviadorFalso } from "../../src/email/falso.ts";
import { criarServidor, type OpcoesServidor } from "../../src/web/servidor.ts";

const URL_APP_FALSA = "postgres://zapat_app:segredo@localhost:5432/zapat_teste";

/** Config de painel para testes (AMBIENTE=teste, e-mail falso, URL base fixa). `extra` sobrescreve variáveis. */
export function configDeTeste(extra: Record<string, string> = {}): ConfigPainel {
  return lerConfigPainel({
    DATABASE_URL_APP: URL_APP_FALSA,
    AMBIENTE: "teste",
    PAINEL_URL_BASE: "https://painel.teste",
    MODO_EMAIL: "falso",
    ...extra,
  });
}

/** Captura de logs: cada linha JSON escrita pelo pino. */
export class CapturaDeLogs extends Writable {
  readonly linhas: string[] = [];

  override _write(chunk: Buffer, _enc: BufferEncoding, cb: (erro?: Error | null) => void): void {
    this.linhas.push(chunk.toString("utf8"));
    cb();
  }

  texto(): string {
    return this.linhas.join("");
  }
}

export interface ServidorDeTeste {
  readonly app: FastifyInstance;
  readonly config: ConfigPainel;
  readonly enviador: EnviadorFalso;
  readonly logs: CapturaDeLogs;
  /** Pote de cookies deste "navegador". */
  readonly cookies: PoteDeCookies;
  fechar(): Promise<void>;
}

/** Sobe o servidor sem porta (app.inject), com enviador falso e logs capturados. */
export async function criarServidorDeTeste(
  opcoes: Partial<Omit<OpcoesServidor, "config" | "enviador">> & {
    config?: ConfigPainel;
  } = {},
): Promise<ServidorDeTeste> {
  const config = opcoes.config ?? configDeTeste();
  const enviador = new EnviadorFalso();
  const logs = new CapturaDeLogs();
  const app = await criarServidor({ logStream: logs, ...opcoes, config, enviador });
  await app.ready();
  return { app, config, enviador, logs, cookies: new PoteDeCookies(), fechar: () => app.close() };
}

/** Extrai o valor do campo oculto _csrf de um HTML. */
export function extrairCsrf(htmlTexto: string): string {
  const m = /<input type="hidden" name="_csrf" value="([^"]+)">/.exec(htmlTexto);
  if (!m?.[1]) {
    throw new Error("campo _csrf não encontrado no HTML");
  }
  return m[1];
}

/** Pote de cookies simples: guarda o que o servidor mandou (Set-Cookie) e o devolve no cabeçalho Cookie. */
export class PoteDeCookies {
  readonly #valores = new Map<string, string>();

  guardar(resposta: LightMyRequestResponse): void {
    for (const c of resposta.cookies) {
      const expirou =
        c.maxAge === 0 || (c.expires !== undefined && c.expires.getTime() <= Date.now());
      if (expirou || c.value === "") {
        this.#valores.delete(c.name);
      } else {
        this.#valores.set(c.name, c.value);
      }
    }
  }

  obter(nome: string): string | undefined {
    return this.#valores.get(nome);
  }

  definir(nome: string, valor: string): void {
    this.#valores.set(nome, valor);
  }

  cabecalho(): string | undefined {
    if (this.#valores.size === 0) {
      return undefined;
    }
    return [...this.#valores].map(([n, v]) => `${n}=${v}`).join("; ");
  }
}

/** GET com o pote de cookies; guarda os cookies novos. */
export async function obter(
  s: ServidorDeTeste,
  url: string,
  cabecalhos: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  const cookie = s.cookies.cabecalho();
  const resposta = await s.app.inject({
    method: "GET",
    url,
    headers: { ...(cookie ? { cookie } : {}), ...cabecalhos },
  });
  s.cookies.guardar(resposta);
  return resposta;
}

export interface OpcoesPost {
  /** Origin enviado. Padrão: a origem do painel. `null` = não envia Origin. */
  readonly origin?: string | null;
  /** Sec-Fetch-Site enviado. Padrão: same-origin. `null` = não envia. */
  readonly secFetchSite?: string | null;
  readonly cabecalhos?: Record<string, string>;
  /** Endereço do cliente (padrão do inject: 127.0.0.1). */
  readonly remoteAddress?: string;
}

/** POST de formulário (urlencoded) com Origin e Sec-Fetch-Site de navegador por padrão. */
export async function postarForm(
  s: ServidorDeTeste,
  url: string,
  campos: Record<string, string>,
  op: OpcoesPost = {},
): Promise<LightMyRequestResponse> {
  const cookie = s.cookies.cabecalho();
  const origin = op.origin === undefined ? s.config.painelUrlBase : op.origin;
  const site = op.secFetchSite === undefined ? "same-origin" : op.secFetchSite;
  const resposta = await s.app.inject({
    method: "POST",
    url,
    ...(op.remoteAddress === undefined ? {} : { remoteAddress: op.remoteAddress }),
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(cookie ? { cookie } : {}),
      ...(origin === null ? {} : { origin }),
      ...(site === null ? {} : { "sec-fetch-site": site }),
      ...op.cabecalhos,
    },
    payload: new URLSearchParams(campos).toString(),
  });
  s.cookies.guardar(resposta);
  return resposta;
}
