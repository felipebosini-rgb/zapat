import { CAMPO_CSRF } from "../seguranca/csrf.ts";
import { type HtmlSeguro, html, type ValorHtml } from "./html.ts";

/** Campo oculto com o token CSRF. Todo formulário POST deve incluí-lo. */
export function campoCsrf(token: string): HtmlSeguro {
  return html`<input type="hidden" name="${CAMPO_CSRF}" value="${token}">`;
}

export interface OpcoesCampo {
  readonly nome: string;
  readonly rotulo: string;
  readonly tipo?: "text" | "email" | "password";
  /** Valor a repopular. Ignorado em campos de senha (senha nunca volta na página). */
  readonly valor?: string;
  readonly erro?: string;
  readonly ajuda?: string;
  readonly autocomplete?: string;
  readonly obrigatorio?: boolean;
  readonly foco?: boolean;
  /** Número ou preço: fonte IBM Plex Mono, alinhado à direita (classe `num` da moldura). */
  readonly numerico?: boolean;
  /** Teclado sugerido no celular (atributo inputmode), ex.: "numeric" ou "decimal". */
  readonly modo?: "numeric" | "decimal";
  /** Limite de letras do campo (atributo maxlength). */
  readonly maximo?: number;
}

/** Campo com rótulo (classe ax-campo), mensagem de erro e ajuda acessíveis. */
export function campoTexto(op: OpcoesCampo): HtmlSeguro {
  const tipo = op.tipo ?? "text";
  const valor = tipo === "password" ? "" : (op.valor ?? "");
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  const descricao = [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" ");
  return html`<label class="${op.numerico ? "ax-campo num" : "ax-campo"}"><span>${op.rotulo}</span>
<input type="${tipo}" name="${op.nome}" value="${valor}"${op.modo ? html` inputmode="${op.modo}"` : ""}${op.maximo ? html` maxlength="${op.maximo}"` : ""}${op.autocomplete ? html` autocomplete="${op.autocomplete}"` : ""}${op.obrigatorio === false ? "" : html` required`}${op.foco ? html` autofocus` : ""}${op.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}${tipo === "email" ? html` autocapitalize="none" spellcheck="false"` : ""}>
${op.ajuda ? html`<span class="pn-ajuda" id="${idAjuda}">${op.ajuda}</span>` : ""}
${op.erro ? html`<span class="pn-erro-campo" id="${idErro}">${op.erro}</span>` : ""}
</label>`;
}

export interface OpcoesAreaTexto {
  readonly nome: string;
  readonly rotulo: string;
  readonly valor?: string;
  readonly erro?: string;
  readonly ajuda?: string;
  readonly obrigatorio?: boolean;
  readonly maximo?: number;
}

/** Campo de texto de várias linhas (textarea) com rótulo, ajuda e erro acessíveis. */
export function campoAreaTexto(op: OpcoesAreaTexto): HtmlSeguro {
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  const descricao = [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" ");
  return html`<label class="ax-campo"><span>${op.rotulo}</span>
<textarea name="${op.nome}" rows="3"${op.maximo ? html` maxlength="${op.maximo}"` : ""}${op.obrigatorio ? html` required` : ""}${op.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}>${op.valor ?? ""}</textarea>
${op.ajuda ? html`<span class="pn-ajuda" id="${idAjuda}">${op.ajuda}</span>` : ""}
${op.erro ? html`<span class="pn-erro-campo" id="${idErro}">${op.erro}</span>` : ""}
</label>`;
}

export interface OpcoesSelecao {
  readonly nome: string;
  readonly rotulo: string;
  readonly opcoes: readonly { readonly valor: string; readonly texto: string }[];
  readonly selecionado?: string;
  readonly erro?: string;
  readonly ajuda?: string;
}

/** Lista de escolha (select) com rótulo, ajuda e erro acessíveis. */
export function campoSelecao(op: OpcoesSelecao): HtmlSeguro {
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  const descricao = [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" ");
  return html`<label class="ax-campo"><span>${op.rotulo}</span>
<select name="${op.nome}" required${op.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}>
${op.opcoes.map((o) => html`<option value="${o.valor}"${o.valor === op.selecionado ? html` selected` : ""}>${o.texto}</option>`)}
</select>
${op.ajuda ? html`<span class="pn-ajuda" id="${idAjuda}">${op.ajuda}</span>` : ""}
${op.erro ? html`<span class="pn-erro-campo" id="${idErro}">${op.erro}</span>` : ""}
</label>`;
}

/** Aviso de erro no topo do formulário (classe ax-aviso erro). */
export function avisoErro(mensagem: string): HtmlSeguro {
  return html`<div class="ax-aviso erro" role="alert">${mensagem}</div>`;
}

/** Aviso de sucesso ou informação (classe ax-aviso ok). */
export function avisoOk(mensagem: string): HtmlSeguro {
  return html`<div class="ax-aviso ok" role="status">${mensagem}</div>`;
}

/** Botão de envio. `linha` = contorno; padrão = petróleo cheio. */
export function botao(texto: string, variante: "principal" | "linha" = "principal"): HtmlSeguro {
  const classe = variante === "linha" ? "ax-botao linha" : "ax-botao";
  return html`<button type="submit" class="${classe}">${texto}</button>`;
}

export interface OpcoesFormulario {
  readonly acao: string;
  readonly csrf: string;
  readonly filhos: ValorHtml;
}

/** <form method="post"> com o campo _csrf já incluído. */
export function formulario(op: OpcoesFormulario): HtmlSeguro {
  return html`<form method="post" action="${op.acao}">${campoCsrf(op.csrf)}${op.filhos}</form>`;
}
