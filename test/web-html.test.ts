import { describe, expect, it } from "vitest";
import { TEMA_PADRAO } from "../src/dominio/aparencia.ts";
import { campoTexto } from "../src/web/formularios.ts";
import { escapar, HtmlSeguro, html, htmlBruto } from "../src/web/html.ts";
import { renderizarPagina } from "../src/web/layout.ts";

const ATAQUE = `<script>alert("x")</script> & 'aspas' "duplas"`;

describe("W2: html`` escapa por padrão", () => {
  it("escapa texto e atributos", () => {
    const r = html`<p title="${ATAQUE}">${ATAQUE}</p>`;
    expect(r).toBeInstanceOf(HtmlSeguro);
    expect(r.valor).not.toContain("<script>");
    expect(r.valor).toContain("&lt;script&gt;");
    expect(r.valor).toContain("&quot;duplas&quot;");
    expect(r.valor).toContain("&#39;aspas&#39;");
    expect(r.valor).toContain("&amp;");
  });

  it("só HtmlSeguro entra sem escapar; fragmentos e listas compõem", () => {
    const item = (t: string) => html`<li>${t}</li>`;
    const r = html`<ul>${["a", "<b>"].map(item)}</ul>`;
    expect(r.valor).toBe("<ul><li>a</li><li>&lt;b&gt;</li></ul>");
    expect(html`${htmlBruto("<hr>")}`.valor).toBe("<hr>");
    expect(html`${"<hr>"}`.valor).toBe("&lt;hr&gt;");
  });

  it("ignora null, undefined e booleanos; números viram texto", () => {
    expect(html`a${null}b${undefined}c${false}d${true}e${42}`.valor).toBe("abcde42");
  });

  it("não escapa duas vezes uma string já escapada pelo template", () => {
    expect(html`${escapar("<")}`.valor).toBe("&amp;lt;");
  });

  it("o layout escapa título, área e links", () => {
    const pagina = renderizarPagina({
      negocio: null,
      tema: TEMA_PADRAO,
      titulo: ATAQUE,
      sobretitulo: ATAQUE,
      area: ATAQUE,
      nav: [{ texto: ATAQUE, href: `/x?a="><script>` }],
      conteudo: html`<p>${ATAQUE}</p>`,
    });
    expect(pagina).not.toContain("<script>");
    expect(pagina).toContain("&lt;script&gt;");
  });

  it("campos repopulam o valor escapado e nunca repopulam senha", () => {
    const texto = campoTexto({
      nome: "email",
      rotulo: "E-mail",
      valor: ATAQUE,
      erro: ATAQUE,
    }).valor;
    expect(texto).not.toContain("<script>");
    const senha = campoTexto({
      nome: "senha",
      rotulo: "Senha",
      tipo: "password",
      valor: "segredo123",
    });
    expect(senha.valor).not.toContain("segredo123");
  });
});
