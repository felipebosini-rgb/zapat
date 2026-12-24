import { corEfetiva, TEMA_PADRAO, type Tema, VERSAO_TEMA } from "../dominio/aparencia.ts";
import { campoCsrf } from "./formularios.ts";
import { type HtmlSeguro, html } from "./html.ts";

/**
 * Atributo e folha do tema (A1). `data-estilo` vai no <html>: as variáveis do estilo Delicado são
 * seletores de atributo e precisam estar no mesmo elemento que `:root`. A folha da cor é um endereço
 * que só depende da cor (`/tema/v1/<rrggbb>.css`), sem empresa: ver src/web/rotas/tema.ts.
 */
function cabecalhoDoTema(tema: Tema): { readonly estilo: string; readonly folha: HtmlSeguro | "" } {
  const cor = corEfetiva(tema);
  return {
    estilo: tema.estilo,
    folha:
      cor === null
        ? ""
        : html`<link rel="stylesheet" href="/tema/${VERSAO_TEMA}/${cor.slice(1)}.css">`,
  };
}

export interface LinkNav {
  readonly texto: string;
  readonly href: string;
}

export interface OpcoesPagina {
  /** Texto do <title> e do título (h1) da página. */
  readonly titulo: string;
  /** Linha pequena em caixa alta acima do título (opcional). */
  readonly sobretitulo?: string;
  /** Texto ao lado do logo no cabeçalho (ex.: "Painel", "Administração"). */
  readonly area?: string;
  /**
   * Nome do negócio, no lugar do logo da Axiordos (A1 PR B). Só quando a página é de uma empresa; sem
   * empresa (entrada, admin, erros) o cabeçalho leva o logo. A Axiordos segue no rodapé.
   */
  readonly negocio: string | null;
  readonly nav?: readonly LinkNav[];
  /** Se informado, mostra o botão "Sair" (POST /sair) com este token _csrf. */
  readonly sair?: { readonly csrf: string };
  readonly conteudo: HtmlSeguro;
  /** "estreita" (padrão): coluna de 480 px, boa para formulários. "larga": largura do painel. */
  readonly largura?: "estreita" | "larga";
  /**
   * Aparência da empresa desta página. Obrigatório: quem não tem empresa (entrada, admin sem empresa,
   * erros) passa `TEMA_PADRAO`, e o tsc acusa quem esquecer.
   */
  readonly tema: Tema;
}

/**
 * Moldura de toda página do painel: cabeçalho petróleo com o logo Axiordos, título, conteúdo e rodapé.
 * Só classes reais de moldura.css (ax-*) e de painel.css (pn-*); sem JavaScript, sem fonte externa.
 * Devolve o documento HTML completo (string).
 */
export function renderizarPagina(op: OpcoesPagina): string {
  const classeMain = op.largura === "larga" ? "pn-corpo" : "pn-estreito";
  const tema = cabecalhoDoTema(op.tema);
  const pagina = html`<!doctype html>
<html lang="pt-BR" data-estilo="${tema.estilo}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${op.titulo} · Axiordos</title>
<link rel="stylesheet" href="/estatico/tokens.css">
<link rel="stylesheet" href="/estatico/moldura.css">
<link rel="stylesheet" href="/estatico/painel.css">
<link rel="stylesheet" href="/estatico/amostras.css">
${tema.folha}
</head>
<body class="ax-pagina">
<header class="ax-cab">
<div class="ax-cab-marca">
${
  op.negocio
    ? html`<span class="ax-cab-negocio">${op.negocio}</span>`
    : html`<img class="ax-cab-logo" src="/estatico/marca/axiordos-horizontal-claro.svg" width="150" height="24" alt="Axiordos">`
}
${op.area ? html`<span class="ax-cab-nome">${op.area}</span>` : ""}
</div>
<nav class="ax-cab-nav" aria-label="Principal">
${(op.nav ?? []).map((l) => html`<a class="ax-cab-link" href="${l.href}">${l.texto}</a>`)}
${
  op.sair
    ? html`<form method="post" action="/sair">${campoCsrf(op.sair.csrf)}<button type="submit" class="ax-link-acao">Sair</button></form>`
    : ""
}
</nav>
</header>
<section class="ax-capa">
${op.sobretitulo ? html`<div class="ax-sobre">${op.sobretitulo}</div>` : ""}
<h1 class="ax-titulo">${op.titulo}</h1>
</section>
<main id="conteudo" class="${classeMain}">
${op.conteudo}
</main>
<footer class="ax-rodape"><span>Axiordos</span></footer>
</body>
</html>`;
  return pagina.valor;
}

/** Página de erro simples (403, 404, 500...) na mesma moldura. Não recebe dado de usuário. */
export function paginaErro(status: number, titulo: string, mensagem: string): string {
  return renderizarPagina({
    negocio: null,
    titulo,
    sobretitulo: `Erro ${status}`,
    conteudo: html`<div class="ax-cartao"><p class="ax-intro">${mensagem}</p><p class="pn-links"><a href="/entrar">Ir para a entrada</a></p></div>`,
    // Erro e 404 nunca leem o banco nem mostram a cara de uma empresa (plano A1, seção 4).
    tema: TEMA_PADRAO,
  });
}

/**
 * O 404 do sistema: o MESMO texto do endereço que não existe e das rotas do financeiro negadas ao
 * funcionário (com 403 ele descobriria que a página existe). Quem responde 404 chama esta função,
 * nunca monta o texto por conta própria: assim as duas respostas saem iguais byte a byte.
 */
export function paginaNaoEncontrada(): string {
  return paginaErro(404, "Página não encontrada", "O endereço não existe ou foi movido.");
}

export interface OpcoesPaginaPublica {
  /** Nome do negócio: é o <title> e o título (h1) da página. Nada da Axiordos aparece aqui. */
  readonly negocio: string;
  /** Linha pequena em caixa alta acima do nome do negócio. */
  readonly sobre: string;
  readonly conteudo: HtmlSeguro;
  /** Aparência da empresa do link (obrigatória, como em `OpcoesPagina`). */
  readonly tema: Tema;
}

/**
 * Moldura da página pública de horários (link do cliente final): sem navegação, sem "Sair", sem
 * formulário de POST e sem logo da Axiordos no alto (D7). A marca aparece só, e discreta, no rodapé.
 * `noindex` no meta (e no cabeçalho `X-Robots-Tag`, posto pelo servidor). Só recursos do mesmo
 * endereço: nada de fonte, script nem imagem de fora.
 */
export function renderizarPaginaPublica(op: OpcoesPaginaPublica): string {
  const tema = cabecalhoDoTema(op.tema);
  const pagina = html`<!doctype html>
<html lang="pt-BR" data-estilo="${tema.estilo}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${op.negocio}</title>
<link rel="stylesheet" href="/estatico/tokens.css">
<link rel="stylesheet" href="/estatico/moldura.css">
<link rel="stylesheet" href="/estatico/painel.css">
${tema.folha}
</head>
<body class="ax-pagina">
<section class="ax-capa pn-pub-capa">
<div class="ax-sobre">${op.sobre}</div>
<h1 class="ax-titulo">${op.negocio}</h1>
</section>
<main id="conteudo" class="pn-pub">
${op.conteudo}
</main>
<footer class="ax-rodape pn-pub-rodape"><span>Horários por Axiordos</span></footer>
</body>
</html>`;
  return pagina.valor;
}
