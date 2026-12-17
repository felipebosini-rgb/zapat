import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Leitor de formulários com arquivo (`multipart/form-data`), sem dependência: o `Response.formData()`
 * do Node (o mesmo leitor do `fetch`) faz a leitura. Existe só para a foto do simulador (fatia
 * 2.1a, PR C).
 *
 * Como é registrado: DENTRO de um plugin encapsulado do Fastify (`app.register(async (sub) => ...)`),
 * então vale só para as rotas daquele plugin; em qualquer outra rota do painel o multipart continua
 * recusado com 415, porque o servidor só entende `application/x-www-form-urlencoded`. O limite de
 * tamanho é o `bodyLimit` da PRÓPRIA rota (que sobrepõe os 16 KB globais), nunca o do servidor.
 *
 * O corpo vira um objeto simples: cada campo de texto é uma `string` e cada arquivo é um
 * `ArquivoRecebido`. Assim `req.body._csrf` continua sendo lido pela proteção global como em todo
 * formulário. O tipo do arquivo NÃO é decidido aqui (nem pelo nome nem pelo cabeçalho do
 * navegador): quem usa confere o conteúdo. Nada deste arquivo registra nome, texto ou bytes.
 */

/** Um arquivo do formulário, já em memória (o corpo inteiro tem o teto da rota). */
export interface ArquivoRecebido {
  readonly tipo: "arquivo";
  /** Só informativo (vem do navegador). Nunca use para decidir o tipo. */
  readonly tipoDeclarado: string;
  readonly bytes: Uint8Array;
}

export type CampoMultipart = string | ArquivoRecebido;
export type CorpoMultipart = Readonly<Record<string, CampoMultipart>>;

export interface LimitesMultipart {
  /** Quantos arquivos o formulário pode trazer (os que vêm vazios, sem arquivo escolhido, não contam). */
  readonly maxArquivos: number;
  /** Quantos campos no total (texto e arquivo). */
  readonly maxCampos: number;
  /** Letras de cada campo de texto. */
  readonly maxLetrasDoCampo: number;
}

export const LIMITES_PADRAO: LimitesMultipart = {
  maxArquivos: 1,
  maxCampos: 8,
  maxLetrasDoCampo: 10_000,
};

function corpoInvalido(): Error {
  return Object.assign(new Error("multipart_invalido"), {
    statusCode: 400,
    code: "ZAPAT_MULTIPART_INVALIDO",
  });
}

const NOMES_PROIBIDOS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export function ehArquivoRecebido(v: unknown): v is ArquivoRecebido {
  return typeof v === "object" && v !== null && (v as { tipo?: unknown }).tipo === "arquivo";
}

/**
 * Lê um corpo multipart já em memória. Recusa (400): corpo que não é multipart de verdade, campo
 * repetido, campo chamado `__proto__`/`constructor`/`prototype`, campo demais, texto grande demais e arquivo demais. Um campo de arquivo sem arquivo
 * escolhido (o navegador manda uma parte vazia) é descartado em silêncio.
 */
export async function lerCorpoMultipart(
  corpo: Uint8Array,
  contentType: string,
  limites: LimitesMultipart = LIMITES_PADRAO,
): Promise<CorpoMultipart> {
  let dados: FormData;
  try {
    dados = await new Response(corpo, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw corpoInvalido();
  }
  // Objeto sem protótipo, e nomes que mexem no protótipo são recusados (400): o nome do campo vem do cliente.
  const saida: Record<string, CampoMultipart> = Object.create(null) as Record<
    string,
    CampoMultipart
  >;
  let campos = 0;
  let arquivos = 0;
  for (const [nome, valor] of dados.entries()) {
    campos += 1;
    if (campos > limites.maxCampos || NOMES_PROIBIDOS.has(nome) || Object.hasOwn(saida, nome)) {
      throw corpoInvalido();
    }
    if (typeof valor === "string") {
      if (valor.length > limites.maxLetrasDoCampo) {
        throw corpoInvalido();
      }
      saida[nome] = valor;
      continue;
    }
    // Arquivo. Sem nome de arquivo e sem bytes = campo "arquivo" que ficou em branco.
    if (valor.size === 0 && valor.name === "") {
      continue;
    }
    arquivos += 1;
    if (arquivos > limites.maxArquivos) {
      throw corpoInvalido();
    }
    saida[nome] = {
      tipo: "arquivo",
      tipoDeclarado: valor.type,
      bytes: new Uint8Array(await valor.arrayBuffer()),
    };
  }
  return saida;
}

/**
 * Registra o leitor de `multipart/form-data` na instância. Chame SÓ dentro de um plugin
 * encapsulado (`app.register(async (sub) => { registrarLeitorMultipart(sub); ... })`): o parser
 * vale para esse plugin e os filhos dele, nunca para o servidor todo.
 */
export function registrarLeitorMultipart(
  instancia: FastifyInstance,
  limites: LimitesMultipart = LIMITES_PADRAO,
): void {
  instancia.addContentTypeParser(
    "multipart/form-data",
    { parseAs: "buffer" },
    async (req: FastifyRequest, corpo: Buffer) => {
      const contentType = req.headers["content-type"];
      if (typeof contentType !== "string") {
        throw corpoInvalido();
      }
      return lerCorpoMultipart(corpo, contentType, limites);
    },
  );
}
