/**
 * Template de HTML que escapa tudo por padrão.
 *
 *   html`<p>Olá, ${nome}</p>`   // nome (string) é escapado
 *   html`<ul>${itens.map((i) => html`<li>${i}</li>`)}</ul>`   // fragmento HtmlSeguro entra sem escapar
 *
 * Só um HtmlSeguro entra cru. Texto vindo do usuário, do banco ou de query string é sempre string e
 * por isso sempre escapado. `htmlBruto` existe só para texto confiável escrito no código.
 * Atenção: o escape serve para texto e valores de atributo entre aspas; não monte `href`/`src`
 * com dado de usuário sem validar o esquema (o CSP também bloqueia scripts e javascript:).
 */

const marca = Symbol("HtmlSeguro");

export class HtmlSeguro {
  readonly [marca] = true;
  readonly valor: string;

  constructor(valor: string) {
    this.valor = valor;
  }

  toString(): string {
    return this.valor;
  }
}

export function ehHtmlSeguro(valor: unknown): valor is HtmlSeguro {
  return valor instanceof HtmlSeguro;
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapa texto para HTML (corpo e atributos entre aspas). */
export function escapar(texto: string): string {
  return texto.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** Marca como seguro um texto confiável (escrito no código). Nunca use com dado de usuário. */
export function htmlBruto(texto: string): HtmlSeguro {
  return new HtmlSeguro(texto);
}

export type ValorHtml =
  HtmlSeguro | string | number | bigint | boolean | null | undefined | ValorHtml[];

function converter(valor: ValorHtml): string {
  if (valor === null || valor === undefined || valor === false || valor === true) {
    return "";
  }
  if (valor instanceof HtmlSeguro) {
    return valor.valor;
  }
  if (Array.isArray(valor)) {
    return valor.map(converter).join("");
  }
  return escapar(String(valor));
}

/** Tag de template: strings do código entram como estão; valores são escapados (salvo HtmlSeguro). */
export function html(strings: TemplateStringsArray, ...valores: ValorHtml[]): HtmlSeguro {
  let saida = strings[0] ?? "";
  for (let i = 0; i < valores.length; i++) {
    saida += converter(valores[i]) + (strings[i + 1] ?? "");
  }
  return new HtmlSeguro(saida);
}
