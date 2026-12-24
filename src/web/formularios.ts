import { CAMPO_CSRF } from "../seguranca/csrf.ts";
import { type HtmlSeguro, html, type ValorHtml } from "./html.ts";

/** Campo oculto com o token CSRF. Todo formulário POST deve incluí-lo. */
export function campoCsrf(token: string): HtmlSeguro {
  return html`<input type="hidden" name="${CAMPO_CSRF}" value="${token}">`;
}

export interface OpcoesCampo {
  readonly nome: string;
  readonly rotulo: string;
  readonly tipo?: "text" | "email" | "password" | "date" | "time";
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
  /** Altura em linhas (atributo rows). Padrão: 3. */
  readonly linhas?: number;
}

/** Campo de texto de várias linhas (textarea) com rótulo, ajuda e erro acessíveis. */
export function campoAreaTexto(op: OpcoesAreaTexto): HtmlSeguro {
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  const descricao = [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" ");
  return html`<label class="ax-campo"><span>${op.rotulo}</span>
<textarea name="${op.nome}" rows="${op.linhas ?? 3}"${op.maximo ? html` maxlength="${op.maximo}"` : ""}${op.obrigatorio ? html` required` : ""}${op.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}>${op.valor ?? ""}</textarea>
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
  /** false = pode ficar sem escolha (a primeira opção costuma ter valor vazio). Padrão: true. */
  readonly obrigatorio?: boolean;
}

/** Lista de escolha (select) com rótulo, ajuda e erro acessíveis. */
export function campoSelecao(op: OpcoesSelecao): HtmlSeguro {
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  const descricao = [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" ");
  return html`<label class="ax-campo"><span>${op.rotulo}</span>
<select name="${op.nome}"${op.obrigatorio === false ? "" : html` required`}${op.erro ? html` aria-invalid="true"` : ""}${descricao ? html` aria-describedby="${descricao}"` : ""}>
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

/**
 * Botão de envio. `linha` = contorno; padrão = petróleo cheio. `nome` e `valor` (opcionais) dizem
 * qual botão foi apertado, quando o mesmo formulário tem mais de um.
 */
export function botao(
  texto: string,
  variante: "principal" | "linha" = "principal",
  op: { readonly nome?: string; readonly valor?: string } = {},
): HtmlSeguro {
  const classe = variante === "linha" ? "ax-botao linha" : "ax-botao";
  const nome = op.nome === undefined ? html`` : html` name="${op.nome}"`;
  const valor = op.valor === undefined ? html`` : html` value="${op.valor}"`;
  return html`<button type="submit" class="${classe}"${nome}${valor}>${texto}</button>`;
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

export interface OpcoesGrupo {
  readonly nome: string;
  readonly rotulo: string;
  readonly opcoes: readonly {
    readonly valor: string;
    readonly texto: string;
    /** Só para caixas de seleção: já vem marcada. */
    readonly marcado?: boolean;
  }[];
  /** Só para botões de opção: valor já escolhido. */
  readonly selecionado?: string;
  readonly erro?: string;
  readonly ajuda?: string;
  /** Só para botões de opção: é preciso escolher um. Padrão: true. */
  readonly obrigatorio?: boolean;
}

function notasDoGrupo(op: OpcoesGrupo): { descricao: string; ajuda: HtmlSeguro; erro: HtmlSeguro } {
  const idErro = `erro-${op.nome}`;
  const idAjuda = `ajuda-${op.nome}`;
  return {
    descricao: [op.erro ? idErro : "", op.ajuda ? idAjuda : ""].filter(Boolean).join(" "),
    ajuda: op.ajuda ? html`<span class="pn-ajuda" id="${idAjuda}">${op.ajuda}</span>` : html``,
    erro: op.erro ? html`<span class="pn-erro-campo" id="${idErro}">${op.erro}</span>` : html``,
  };
}

/** Botões de opção (radio): uma só escolha entre várias, todas à vista. */
export function botoesDeOpcao(op: OpcoesGrupo): HtmlSeguro {
  const n = notasDoGrupo(op);
  return html`<fieldset class="pn-grupo"${n.descricao ? html` aria-describedby="${n.descricao}"` : ""}><legend>${op.rotulo}</legend>
<div class="pn-opcoes">
${op.opcoes.map((o, i) => html`<label class="ax-caixa"><input type="radio" name="${op.nome}" value="${o.valor}"${o.valor === op.selecionado ? html` checked` : ""}${op.obrigatorio === false || i > 0 ? "" : html` required`}><span>${o.texto}</span></label>`)}
</div>
${n.ajuda}${n.erro}
</fieldset>`;
}

/** Caixas de seleção (checkbox): várias escolhas. Cada uma vai no corpo com o mesmo nome. */
export function caixasDeSelecao(op: OpcoesGrupo): HtmlSeguro {
  const n = notasDoGrupo(op);
  return html`<fieldset class="pn-grupo"${n.descricao ? html` aria-describedby="${n.descricao}"` : ""}><legend>${op.rotulo}</legend>
<div class="pn-opcoes pn-coluna">
${op.opcoes.map((o) => html`<label class="ax-caixa"><input type="checkbox" name="${op.nome}" value="${o.valor}"${o.marcado ? html` checked` : ""}><span>${o.texto}</span></label>`)}
</div>
${n.ajuda}${n.erro}
</fieldset>`;
}

/** Uma caixa de seleção sozinha (sim ou não). Marcada, chega no corpo como `valor`. */
export function caixaSimples(op: {
  readonly nome: string;
  readonly valor: string;
  readonly texto: string;
  readonly marcada?: boolean;
}): HtmlSeguro {
  return html`<label class="ax-caixa"><input type="checkbox" name="${op.nome}" value="${op.valor}"${op.marcada ? html` checked` : ""}><span>${op.texto}</span></label>`;
}
