import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ativarCategoria,
  type CategoriaDoDono,
  criarCategoria,
  lerTaxas,
  listarCategorias,
  listarContasFixas,
  renomearCategoria,
  salvarTaxas,
} from "../../db/financeiro-cadastros.ts";
import { formatarPorcentagem } from "../../dominio/dinheiro.ts";
import { CATEGORIAS_PADRAO, NOME_CATEGORIA_MAX, type Tipo } from "../../dominio/financeiro.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import {
  CAMINHO,
  campoDoCorpo,
  campoOculto,
  campoPorcentagem,
  ehChaveSucesso,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  idDaRota,
  lerPorcentagemDoCampo,
  MENSAGEM_DO_TIPO,
  naoAchadoFinanceiro,
  parametro,
  SUCESSOS,
  solicitanteDaRequisicao,
  statusDoTipo,
  voltarComAviso,
} from "../financeiro-comum.ts";
import { avisoOk, botao, botoesDeOpcao, campoTexto, formulario } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";

/**
 * Ajustes do financeiro, parte 2 (fatia 2.5b-2): tipos de entrada e de gasto (A8 a A11) e a taxa
 * da maquininha (A12). Mesmas regras da parte 1: empresa só de `solicitanteDaRequisicao(req)`,
 * `exigirFinanceiro` escrito em cada rota, PRG com `?ok=`, nenhuma frase do banco na tela.
 * "Parar de usar" não pede confirmação porque se desfaz com um toque ("Voltar a usar").
 */

const VOLTAR_AOS_AJUSTES = html`<p class="pn-links"><a href="${CAMINHO.ajustes}">Voltar aos ajustes</a></p>`;
const VOLTAR_AOS_TIPOS = html`<p class="pn-links"><a href="${CAMINHO.ajustesTipos}">Voltar aos tipos</a></p>`;

const ROTULO_DO_TIPO: Readonly<Record<Tipo, string>> = { entrou: "Entrada", saiu: "Gasto" };

function formularioDeUmBotao(
  csrf: string,
  acao: string,
  campo: string,
  valor: string,
  texto: string,
): HtmlSeguro {
  return formulario({
    acao,
    csrf,
    filhos: html`${campoOculto(campo, valor)}${botao(texto, "linha")}`,
  });
}

// ---------------------------------------------------------------------------------------------
// A8: a lista de tipos e o formulário de criar
// ---------------------------------------------------------------------------------------------

interface OpcoesPaginaTipos {
  readonly status?: number;
  readonly nome?: string;
  readonly tipo?: string;
  readonly erros?: { readonly nome?: string; readonly tipo?: string };
}

function itemPronto(rotulo: string): HtmlSeguro {
  return html`<li><div class="pn-fin-linha"><span>${rotulo}</span><span class="pn-fin-cadeado"><span class="ax-oculto">pronto, não muda</span></span></div></li>`;
}

function itemDoDono(c: CategoriaDoDono, csrf: string, usadoPor: readonly string[]): HtmlSeguro {
  return html`<li${c.ativa ? "" : html` class="pn-fin-parada"`}>
<div class="pn-fin-linha"><span>${c.nome}</span>${c.ativa ? "" : html`<span class="pn-fin-sub">parado</span>`}</div>
${usadoPor.length === 0 ? "" : html`<p class="pn-fin-sub">Usado pela conta fixa ${usadoPor.join(", ")}.</p>`}
<div class="pn-fin-acoes"><a class="ax-botao linha" href="${CAMINHO.ajustesTipo(c.id)}">Mudar nome</a>${formularioDeUmBotao(csrf, CAMINHO.ajustesTipoAtiva(c.id), "ativa", c.ativa ? "nao" : "sim", c.ativa ? "Parar de usar" : "Voltar a usar")}</div>
</li>`;
}

async function paginaDosTipos(
  req: FastifyRequest,
  reply: FastifyReply,
  o: OpcoesPaginaTipos = {},
): Promise<FastifyReply> {
  const quem = solicitanteDaRequisicao(req);
  const [doDono, fixas] = await Promise.all([listarCategorias(quem), listarContasFixas(quem)]);
  const erros = o.erros ?? {};
  const secao = (tipo: Tipo, titulo: string, csrf: string): HtmlSeguro => {
    const prontas = Object.values(CATEGORIAS_PADRAO).filter((c) => c.tipo === tipo);
    const proprias = doDono.filter((c) => c.tipo === tipo);
    return html`<section class="ax-cartao pn-bloco">
<h2>${titulo}</h2>
<ul class="pn-fin-lista">${prontas.map((c) => itemPronto(c.rotulo))}${proprias.map((c) =>
      itemDoDono(
        c,
        csrf,
        fixas.filter((x) => x.ativa && x.categoria.chave === c.id).map((x) => x.nome),
      ),
    )}</ul>
</section>`;
  };
  return entregarPaginaFinanceiro(req, reply, {
    titulo: "Tipos de entrada e de gasto",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`${avisoDosTipos(req, csrf, doDono)}
<p class="ax-intro">Os tipos prontos não mudam. Os que você cria podem ter o nome mudado e podem parar de aparecer nas escolhas.</p>
${secao("entrou", "Tipos de entrada", csrf)}
${secao("saiu", "Tipos de gasto", csrf)}
<section class="ax-cartao pn-bloco">
<h2>Criar um tipo</h2>
${formulario({
  acao: CAMINHO.ajustesTipoNovo,
  csrf,
  filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do tipo", valor: o.nome ?? "", maximo: NOME_CATEGORIA_MAX, ajuda: "Por exemplo: Café da equipe.", ...(erros.nome ? { erro: erros.nome } : {}) })}
${botoesDeOpcao({
  nome: "tipo",
  rotulo: "É uma entrada ou um gasto?",
  opcoes: [
    { valor: "entrou", texto: ROTULO_DO_TIPO.entrou },
    { valor: "saiu", texto: ROTULO_DO_TIPO.saiu },
  ],
  ...(o.tipo === undefined ? {} : { selecionado: o.tipo }),
  ...(erros.tipo ? { erro: erros.tipo } : {}),
})}
${botao("Criar tipo")}`,
})}
</section>
${VOLTAR_AOS_AJUSTES}`,
  });
}

/** O aviso do `?ok=`; "Parar de usar" leva o botão contrário (o id vem na URL e é conferido na lista). */
function avisoDosTipos(
  req: FastifyRequest,
  csrf: string,
  doDono: readonly CategoriaDoDono[],
): HtmlSeguro | "" {
  const chave = parametro(req, "ok");
  if (!ehChaveSucesso(chave)) {
    return "";
  }
  const id = lerUuid(parametro(req, "tipo"));
  if (chave === "tipo_parado" && id !== null && doDono.some((c) => c.id === id && !c.ativa)) {
    return html`<div class="ax-aviso ok" role="status">${SUCESSOS[chave]} ${formularioDeUmBotao(csrf, CAMINHO.ajustesTipoAtiva(id), "ativa", "sim", "Voltar a usar")}</div>`;
  }
  return avisoOk(SUCESSOS[chave]);
}

// ---------------------------------------------------------------------------------------------
// A10: renomear
// ---------------------------------------------------------------------------------------------

async function paginaDoNome(
  req: FastifyRequest,
  reply: FastifyReply,
  tipo: CategoriaDoDono,
  o: { readonly status?: number; readonly nome: string; readonly erro?: string },
): Promise<FastifyReply> {
  return entregarPaginaFinanceiro(req, reply, {
    titulo: "Mudar o nome do tipo",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`<div class="ax-cartao">
<p class="ax-intro">Tipo de ${tipo.tipo === "entrou" ? "entrada" : "gasto"}. O nome novo aparece também nos meses passados.</p>
${formulario({
  acao: CAMINHO.ajustesTipo(tipo.id),
  csrf,
  filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do tipo", valor: o.nome, maximo: NOME_CATEGORIA_MAX, ...(o.erro ? { erro: o.erro } : {}) })}
${botao("Guardar nome")}`,
})}
</div>
${VOLTAR_AOS_TIPOS}`,
  });
}

// ---------------------------------------------------------------------------------------------
// A12: taxa
// ---------------------------------------------------------------------------------------------

/** 199 vira "1,99" (sem o " %", que fica na ajuda); em branco vira "". */
function taxaParaCampo(bp: number | null): string {
  return bp === null ? "" : formatarPorcentagem(bp).replace(" %", "");
}

async function paginaDaTaxa(
  req: FastifyRequest,
  reply: FastifyReply,
  o: {
    readonly status?: number;
    readonly debito: string;
    readonly credito: string;
    readonly erros?: { readonly debito?: string; readonly credito?: string };
  },
): Promise<FastifyReply> {
  const erros = o.erros ?? {};
  return entregarPaginaFinanceiro(req, reply, {
    titulo: "Taxa da maquininha",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`<div class="ax-cartao">
<p class="ax-intro">É o que a maquininha desconta de cada venda no cartão. Mudar a taxa não muda o que já foi guardado.</p>
${formulario({
  acao: CAMINHO.ajustesTaxa,
  csrf,
  filhos: html`${campoPorcentagem({ nome: "debito", rotulo: "Cartão de débito (%)", valor: o.debito, ...(erros.debito ? { erro: erros.debito } : {}) })}
${campoPorcentagem({ nome: "credito", rotulo: "Cartão de crédito (%)", valor: o.credito, ...(erros.credito ? { erro: erros.credito } : {}) })}
${botao("Guardar taxas")}`,
})}
</div>
${VOLTAR_AOS_AJUSTES}`,
  });
}

export function registrarFinanceiroAjustesTipos(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };

  // A8: a lista de tipos.
  app.get("/painel/financeiro/ajustes/tipos", guarda, async (req, reply) =>
    paginaDosTipos(req, reply),
  );

  // A9: criar um tipo.
  app.post("/painel/financeiro/ajustes/tipos/novo", guarda, async (req, reply) => {
    const nome = campoDoCorpo(req, "nome");
    const tipo = campoDoCorpo(req, "tipo");
    if (tipo !== "entrou" && tipo !== "saiu") {
      return paginaDosTipos(req, reply, {
        status: 400,
        nome,
        erros: { tipo: MENSAGEM_DO_TIPO.tipo },
      });
    }
    const r = await criarCategoria(solicitanteDaRequisicao(req), { tipo, nome });
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustesTipos, "tipo_criado");
    }
    const mensagem = MENSAGEM_DO_TIPO[r.motivo];
    return paginaDosTipos(req, reply, {
      status: statusDoTipo(r.motivo) === 404 ? 400 : statusDoTipo(r.motivo),
      nome,
      tipo,
      erros: r.motivo === "tipo" ? { tipo: mensagem } : { nome: mensagem },
    });
  });

  // A10: mudar o nome.
  app.get("/painel/financeiro/ajustes/tipos/:categoriaId", guarda, async (req, reply) => {
    const id = idDaRota(req, "categoriaId");
    const achado =
      id === null
        ? undefined
        : (await listarCategorias(solicitanteDaRequisicao(req))).find((c) => c.id === id);
    if (achado === undefined) {
      return naoAchadoFinanceiro(reply, "tipo");
    }
    return paginaDoNome(req, reply, achado, { nome: achado.nome });
  });

  app.post("/painel/financeiro/ajustes/tipos/:categoriaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "categoriaId");
    const achado =
      id === null ? undefined : (await listarCategorias(quem)).find((c) => c.id === id);
    if (id === null || achado === undefined) {
      return naoAchadoFinanceiro(reply, "tipo");
    }
    const nome = campoDoCorpo(req, "nome");
    const r = await renomearCategoria(quem, id, nome);
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustesTipos, "tipo_mudado");
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "tipo");
    }
    return paginaDoNome(req, reply, achado, {
      status: statusDoTipo(r.motivo),
      nome,
      erro: MENSAGEM_DO_TIPO[r.motivo],
    });
  });

  // A11: parar de usar / voltar a usar (`ativa=sim|nao`).
  app.post("/painel/financeiro/ajustes/tipos/:categoriaId/ativa", guarda, async (req, reply) => {
    const id = idDaRota(req, "categoriaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "tipo");
    }
    const ativa = campoDoCorpo(req, "ativa");
    if (ativa !== "sim" && ativa !== "nao") {
      return reply.redirect(CAMINHO.ajustesTipos, 303);
    }
    const r = await ativarCategoria(solicitanteDaRequisicao(req), id, ativa === "sim");
    if (!r.ok) {
      return naoAchadoFinanceiro(reply, "tipo");
    }
    return ativa === "sim"
      ? voltarComAviso(reply, CAMINHO.ajustesTipos, "tipo_ativo")
      : voltarComAviso(reply, CAMINHO.ajustesTipos, "tipo_parado", { tipo: id });
  });

  // A12: a taxa da maquininha.
  app.get("/painel/financeiro/ajustes/taxa", guarda, async (req, reply) => {
    const taxas = await lerTaxas(solicitanteDaRequisicao(req));
    return paginaDaTaxa(req, reply, {
      debito: taxaParaCampo(taxas.debitoBp),
      credito: taxaParaCampo(taxas.creditoBp),
    });
  });

  app.post("/painel/financeiro/ajustes/taxa", guarda, async (req, reply) => {
    const debito = campoDoCorpo(req, "debito");
    const credito = campoDoCorpo(req, "credito");
    const d = lerPorcentagemDoCampo(debito);
    const c = lerPorcentagemDoCampo(credito);
    if (!d.ok || !c.ok) {
      return paginaDaTaxa(req, reply, {
        status: 400,
        debito,
        credito,
        erros: {
          ...(d.ok ? {} : { debito: d.erro }),
          ...(c.ok ? {} : { credito: c.erro }),
        },
      });
    }
    const r = await salvarTaxas(solicitanteDaRequisicao(req), { debitoBp: d.bp, creditoBp: c.bp });
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustes, r.alterada ? "taxa_salva" : "taxa_igual");
    }
    const frase = "A taxa é alta demais. O máximo é 20 %.";
    return paginaDaTaxa(req, reply, {
      status: 400,
      debito,
      credito,
      erros: { [r.campo]: frase },
    });
  });
}
