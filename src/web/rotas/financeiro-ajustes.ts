import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  ativarContaFixa,
  type ContaAvulsaLida,
  type ContaFixaLida,
  cancelarContaAvulsa,
  criarContaAvulsa,
  criarContaFixa,
  editarContaAvulsa,
  editarContaFixa,
  lerTaxas,
  listarCategorias,
  listarContasAvulsas,
  listarContasFixas,
} from "../../db/financeiro-cadastros.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import { formatarPorcentagem } from "../../dominio/dinheiro.ts";
import { DESCRICAO_CONTA_MAX, NOME_CONTA_FIXA_MAX } from "../../dominio/financeiro.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import {
  anoDe,
  CAMINHO,
  type ChaveSucesso,
  campoCategoria,
  campoComeca,
  campoDaConta,
  campoDaContaFixa,
  campoDiaDoVencimento,
  campoDoCorpo,
  campoOculto,
  campoValor,
  campoValorOpcional,
  campoVencimento,
  centavosParaCampo,
  comQuery,
  dinheiro,
  ehChaveSucesso,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  formatarDia,
  idDaRota,
  lerCategoriaDoCampo,
  lerValorDigitado,
  MENSAGEM_DA_CONTA,
  MENSAGEM_DA_CONTA_FIXA,
  maisOpcoes,
  naoAchadoFinanceiro,
  nomeDoMes,
  novoPedido,
  parametro,
  SUCESSOS,
  solicitanteDaRequisicao,
  statusDaConta,
  statusDaContaFixa,
  textoDoVencimento,
  valorDaCategoriaLida,
  voltarComAviso,
} from "../financeiro-comum.ts";
import { avisoErro, avisoOk, botao, campoTexto, formulario } from "../formularios.ts";
import { type HtmlSeguro, html } from "../html.ts";

/**
 * Ajustes do financeiro, parte 1 (fatia 2.5b-2): o painel de Ajustes (A1), as contas fixas
 * (A2 a A4) e as contas para pagar (A5 a A7). Tipos e taxa ficam em `financeiro-ajustes-tipos.ts`.
 *
 * Mesmas regras das demais telas: a empresa vem só de `solicitanteDaRequisicao(req)`; toda rota
 * leva `{ preHandler: exigirFinanceiro }` escrito nela; id da URL é lido com `idDaRota`; depois de
 * gravar vem 303 com `?ok=<chave fixa>`; as recusas do serviço viram a frase aprovada no campo
 * certo; nenhum texto de erro do banco vai à tela. Parar de cobrar e cancelar não pedem confirmação
 * porque se desfazem com um toque (o aviso de sucesso traz o botão contrário).
 */

const VOLTAR = html`<p class="pn-links"><a href="${CAMINHO.ajustes}">Voltar aos ajustes</a></p>`;

// ---------------------------------------------------------------------------------------------
// Conta fixa: formulário
// ---------------------------------------------------------------------------------------------

type CampoFixa = "nome" | "categoria" | "dia" | "valor" | "comeca";
type ErrosFixa = Partial<Record<CampoFixa, string>>;

interface ValoresFixa {
  readonly nome: string;
  readonly categoria: string;
  readonly dia: string;
  readonly valor: string;
  readonly comeca: string;
}

function lerValoresFixa(req: FastifyRequest): ValoresFixa {
  return {
    nome: campoDoCorpo(req, "nome"),
    categoria: campoDoCorpo(req, "categoria"),
    dia: campoDoCorpo(req, "dia"),
    valor: campoDoCorpo(req, "valor"),
    comeca: campoDoCorpo(req, "comeca"),
  };
}

function valoresDaFixa(c: ContaFixaLida): ValoresFixa {
  return {
    nome: c.nome,
    categoria: valorDaCategoriaLida(c.categoria),
    dia: String(c.diaVencimento),
    valor: c.valorAproximadoCentavos === null ? "" : centavosParaCampo(c.valorAproximadoCentavos),
    comeca: "",
  };
}

type DadosFixaLidos =
  | {
      readonly ok: true;
      readonly dados: {
        nome: string;
        categoria: NonNullable<ReturnType<typeof lerCategoriaDoCampo>>;
        diaVencimento: number;
        valorAproximadoCentavos: number | null;
        comeca?: "este_mes" | "mes_que_vem";
      };
    }
  | { readonly ok: false; readonly erros: ErrosFixa };

/** O que o dono mandou, em forma de dado; ou o erro de cada campo (o que o serviço ainda confere, ele confere). */
function lerFixa(v: ValoresFixa, comComeca: boolean): DadosFixaLidos {
  const erros: { -readonly [K in CampoFixa]?: string } = {};
  const categoria = lerCategoriaDoCampo(v.categoria);
  if (categoria === null) {
    erros.categoria = MENSAGEM_DA_CONTA_FIXA.categoria;
  }
  if (!/^\d{1,2}$/.test(v.dia.trim())) {
    erros.dia = MENSAGEM_DA_CONTA_FIXA.dia;
  }
  let valor: number | null = null;
  if (v.valor.trim() !== "") {
    const lido = lerValorDigitado(v.valor);
    if (lido.ok) {
      valor = lido.centavos;
    } else {
      erros.valor = lido.erro;
    }
  }
  if (comComeca && v.comeca !== "" && v.comeca !== "este_mes" && v.comeca !== "mes_que_vem") {
    erros.comeca = MENSAGEM_DA_CONTA_FIXA.comeca;
  }
  if (Object.keys(erros).length > 0 || categoria === null) {
    return { ok: false, erros };
  }
  return {
    ok: true,
    dados: {
      nome: v.nome,
      categoria,
      diaVencimento: Number(v.dia.trim()),
      valorAproximadoCentavos: valor,
      ...(comComeca && (v.comeca === "este_mes" || v.comeca === "mes_que_vem")
        ? { comeca: v.comeca }
        : {}),
    },
  };
}

interface OpcoesPaginaFixa {
  readonly status?: number;
  readonly valores: ValoresFixa;
  readonly erros?: ErrosFixa;
  readonly aviso?: string;
  /** Edição: a conta (para "Vale desde...", a parada e o tipo parado que ela já usa). */
  readonly conta?: ContaFixaLida;
}

async function paginaDaFixa(
  req: FastifyRequest,
  reply: FastifyReply,
  o: OpcoesPaginaFixa,
): Promise<FastifyReply> {
  const quem = solicitanteDaRequisicao(req);
  const [doDono, { hoje }] = await Promise.all([listarCategorias(quem), hojeDoFinanceiro(quem)]);
  const v = o.valores;
  const erros = o.erros ?? {};
  const conta = o.conta;
  const atualId =
    conta !== undefined && lerUuid(conta.categoria.chave) !== null
      ? conta.categoria.chave
      : undefined;
  const acao = conta === undefined ? CAMINHO.ajustesFixaNova : CAMINHO.ajustesFixa(conta.id);
  return entregarPaginaFinanceiro(req, reply, {
    titulo: conta === undefined ? "Nova conta fixa" : "Mudar conta fixa",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`${o.aviso === undefined ? "" : avisoErro(o.aviso)}
<div class="ax-cartao">
<p class="ax-intro">${conta === undefined ? "Uma conta que se repete todo mês, como aluguel ou luz." : html`Vale desde ${nomeDoMes(conta.inicioMes, anoDe(hoje))}. Mudar aqui não muda os meses já pagos.`}</p>
${conta !== undefined && !conta.ativa ? html`<p class="ax-nota">Esta conta está parada. Para voltar a cobrar, use o botão na lista dos ajustes.</p>` : ""}
${formulario({
  acao,
  csrf,
  filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome da conta", valor: v.nome, maximo: NOME_CONTA_FIXA_MAX, ajuda: "Por exemplo: Aluguel, Luz, Internet.", ...(erros.nome ? { erro: erros.nome } : {}) })}
${campoCategoria({ tipo: "saiu", doDono, selecionado: v.categoria, ...(atualId === undefined ? {} : { atualId }), ...(erros.categoria ? { erro: erros.categoria } : {}) })}
${campoDiaDoVencimento({ valor: v.dia, ...(erros.dia ? { erro: erros.dia } : {}) })}
${campoValorOpcional({ valor: v.valor, ...(erros.valor ? { erro: erros.valor } : {}) })}
${conta === undefined ? campoComeca({ selecionado: v.comeca === "" ? "este_mes" : v.comeca, ...(erros.comeca ? { erro: erros.comeca } : {}) }) : ""}
${botao(conta === undefined ? "Guardar conta" : "Guardar mudanças")}`,
})}
</div>
${VOLTAR}`,
  });
}

// ---------------------------------------------------------------------------------------------
// Conta para pagar: formulário
// ---------------------------------------------------------------------------------------------

type CampoConta = "descricao" | "categoria" | "valor" | "vencimento";
type ErrosConta = Partial<Record<CampoConta, string>>;

interface ValoresConta {
  readonly descricao: string;
  readonly categoria: string;
  readonly valor: string;
  readonly vencimento: string;
  readonly pedido: string;
}

function lerValoresConta(req: FastifyRequest): ValoresConta {
  return {
    descricao: campoDoCorpo(req, "descricao"),
    categoria: campoDoCorpo(req, "categoria"),
    valor: campoDoCorpo(req, "valor"),
    vencimento: campoDoCorpo(req, "vencimento"),
    pedido: campoDoCorpo(req, "pedido"),
  };
}

function valoresDaConta(c: ContaAvulsaLida): ValoresConta {
  return {
    descricao: c.descricao,
    categoria: valorDaCategoriaLida(c.categoria),
    valor: centavosParaCampo(c.valorCentavos),
    vencimento: c.vencimento,
    pedido: "",
  };
}

type DadosContaLidos =
  | {
      readonly ok: true;
      readonly dados: {
        descricao: string;
        categoria: NonNullable<ReturnType<typeof lerCategoriaDoCampo>>;
        valorCentavos: number;
        vencimento: string;
      };
    }
  | { readonly ok: false; readonly erros: ErrosConta };

function lerConta(v: ValoresConta): DadosContaLidos {
  const erros: { -readonly [K in CampoConta]?: string } = {};
  const categoria = lerCategoriaDoCampo(v.categoria);
  if (categoria === null) {
    erros.categoria = MENSAGEM_DA_CONTA.categoria;
  }
  const valor = lerValorDigitado(v.valor);
  if (!valor.ok) {
    erros.valor = valor.erro;
  }
  if (v.vencimento.trim() === "") {
    erros.vencimento = MENSAGEM_DA_CONTA.vencimento;
  }
  if (Object.keys(erros).length > 0 || categoria === null || !valor.ok) {
    return { ok: false, erros };
  }
  return {
    ok: true,
    dados: {
      descricao: v.descricao,
      categoria,
      valorCentavos: valor.centavos,
      vencimento: v.vencimento.trim(),
    },
  };
}

interface OpcoesPaginaConta {
  readonly status?: number;
  readonly valores: ValoresConta;
  readonly erros?: ErrosConta;
  readonly aviso?: string;
  /** Edição: a conta (para o tipo parado que ela já usa e o botão de cancelar). */
  readonly conta?: ContaAvulsaLida;
}

async function paginaDaConta(
  req: FastifyRequest,
  reply: FastifyReply,
  o: OpcoesPaginaConta,
): Promise<FastifyReply> {
  const quem = solicitanteDaRequisicao(req);
  const doDono = await listarCategorias(quem);
  const v = o.valores;
  const erros = o.erros ?? {};
  const conta = o.conta;
  const atualId =
    conta !== undefined && lerUuid(conta.categoria.chave) !== null
      ? conta.categoria.chave
      : undefined;
  const acao = conta === undefined ? CAMINHO.ajustesContaNova : CAMINHO.ajustesConta(conta.id);
  return entregarPaginaFinanceiro(req, reply, {
    titulo: conta === undefined ? "Nova conta para pagar" : "Mudar conta para pagar",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`${o.aviso === undefined ? "" : avisoErro(o.aviso)}
<div class="ax-cartao">
<p class="ax-intro">${conta === undefined ? "Uma conta que você vai pagar uma vez, como um conserto ou um boleto." : "Mude o que precisar. Quando pagar, use o botão Paguei em Para pagar."}</p>
${formulario({
  acao,
  csrf,
  filhos: html`${campoTexto({ nome: "descricao", rotulo: "O que é", valor: v.descricao, maximo: DESCRICAO_CONTA_MAX, ajuda: "Por exemplo: Conserto do ar.", ...(erros.descricao ? { erro: erros.descricao } : {}) })}
${campoCategoria({ tipo: "saiu", doDono, selecionado: v.categoria, ...(atualId === undefined ? {} : { atualId }), ...(erros.categoria ? { erro: erros.categoria } : {}) })}
${campoValor({ valor: v.valor, ...(erros.valor ? { erro: erros.valor } : {}) })}
${campoVencimento({ valor: v.vencimento, ...(erros.vencimento ? { erro: erros.vencimento } : {}) })}
${conta === undefined ? campoOculto("pedido", v.pedido) : ""}
${botao(conta === undefined ? "Guardar conta" : "Guardar mudanças")}`,
})}
</div>
${
  conta === undefined
    ? ""
    : html`<div class="ax-cartao">
<p class="ax-intro">Não vai mais pagar esta conta?</p>
${formularioSimNao(csrf, CAMINHO.ajustesContaCancelar(conta.id), "cancelar", "sim", "Cancelar esta conta")}
</div>`
}
${VOLTAR}`,
  });
}

/** Um formulário pequeno de um botão (parar, voltar, cancelar, reabrir): o valor vai no corpo. */
function formularioSimNao(
  csrf: string,
  acao: string,
  campo: string,
  valor: "sim" | "nao",
  texto: string,
): HtmlSeguro {
  return formulario({
    acao,
    csrf,
    filhos: html`${campoOculto(campo, valor)}${botao(texto, "linha")}`,
  });
}

/** A conta já paga ou cancelada: só leitura, com o caminho certo para corrigir. */
function paginaSoLeitura(
  req: FastifyRequest,
  reply: FastifyReply,
  conta: ContaAvulsaLida,
  status = 200,
): FastifyReply {
  const paga = conta.situacao === "paga" && conta.pagamento !== null;
  return entregarPaginaFinanceiro(req, reply, {
    titulo: paga ? "Conta paga" : "Conta cancelada",
    status,
    conteudo: (csrf) => html`<div class="ax-cartao">
<p class="ax-intro">${conta.descricao}: ${dinheiro(conta.valorCentavos)}, ${conta.categoria.rotulo}.</p>
${
  paga && conta.pagamento !== null
    ? html`<p class="ax-nota">Esta conta já foi paga em ${formatarDia(conta.pagamento.data).slice(0, 5)}. Para corrigir, desfaça o pagamento em <a href="${comQuery(CAMINHO.mes, { mes: conta.pagamento.data.slice(0, 7) })}">Tudo deste mês</a>.</p>`
    : html`<p class="ax-nota">Esta conta foi cancelada.</p>
${formularioSimNao(csrf, CAMINHO.ajustesContaCancelar(conta.id), "cancelar", "nao", "Desfazer cancelamento")}`
}
</div>
${VOLTAR}`,
  });
}

// ---------------------------------------------------------------------------------------------
// A1: o painel de Ajustes
// ---------------------------------------------------------------------------------------------

function itemDaFixa(
  c: ContaFixaLida,
  csrf: string,
  mesAtual: string,
  anoAtual: number,
): HtmlSeguro {
  const comeca =
    c.inicioMes.slice(0, 7) > mesAtual ? `, começa em ${nomeDoMes(c.inicioMes, anoAtual)}` : "";
  return html`<li${c.ativa ? "" : html` class="pn-fin-parada"`}>
<div class="pn-fin-linha"><span>${c.nome}</span>${c.valorAproximadoCentavos === null ? html`<span class="pn-fin-sub">valor a confirmar</span>` : dinheiro(c.valorAproximadoCentavos)}</div>
<p class="pn-fin-sub">Todo dia ${c.diaVencimento}, ${c.categoria.rotulo}${comeca}</p>
<div class="pn-fin-acoes"><a class="ax-botao linha" href="${CAMINHO.ajustesFixa(c.id)}">Mudar</a>${formularioSimNao(csrf, CAMINHO.ajustesFixaAtiva(c.id), "ativa", c.ativa ? "nao" : "sim", c.ativa ? "Parar de cobrar" : "Voltar a cobrar")}</div>
</li>`;
}

function itemDaConta(c: ContaAvulsaLida, csrf: string, hoje: string): HtmlSeguro {
  const aberta = c.situacao === "aberta" || c.situacao === "atrasada";
  const quando =
    c.situacao === "paga" && c.pagamento !== null
      ? html`<span class="ax-selo ok">paga em ${formatarDia(c.pagamento.data).slice(0, 5)}</span>`
      : c.situacao === "cancelada"
        ? html`<span class="ax-selo vazado">cancelada</span>`
        : c.situacao === "atrasada"
          ? html`<span class="ax-selo alerta">${textoDoVencimento(c.vencimento, hoje)}</span>`
          : html`<span class="pn-fin-sub">${textoDoVencimento(c.vencimento, hoje)}</span>`;
  return html`<li>
<div class="pn-fin-linha"><span>${c.descricao}</span>${dinheiro(c.valorCentavos)}</div>
<p class="pn-fin-sub">${c.categoria.rotulo}</p>
<div class="pn-fin-acoes">${quando}${aberta ? html`<a class="ax-botao linha" href="${CAMINHO.ajustesConta(c.id)}">Mudar</a>${formularioSimNao(csrf, CAMINHO.ajustesContaCancelar(c.id), "cancelar", "sim", "Cancelar conta")}` : c.situacao === "cancelada" ? formularioSimNao(csrf, CAMINHO.ajustesContaCancelar(c.id), "cancelar", "nao", "Desfazer cancelamento") : html`<a href="${CAMINHO.ajustesConta(c.id)}">Ver</a>`}</div>
</li>`;
}

/**
 * O aviso de sucesso do `?ok=`. Parar de cobrar e cancelar levam o botão contrário: a página sabe
 * qual conta foi pela chave `conta` (UUID conferido na lista da própria empresa), nunca por texto.
 */
function avisoDosAjustes(
  req: FastifyRequest,
  csrf: string,
  fixas: readonly ContaFixaLida[],
  contas: readonly ContaAvulsaLida[],
): HtmlSeguro | "" {
  const chave = parametro(req, "ok");
  if (!ehChaveSucesso(chave)) {
    return "";
  }
  const id = lerUuid(parametro(req, "conta"));
  if (chave === "fixa_parada" && id !== null && fixas.some((c) => c.id === id && !c.ativa)) {
    return html`<div class="ax-aviso ok" role="status">${SUCESSOS[chave]} ${formularioSimNao(csrf, CAMINHO.ajustesFixaAtiva(id), "ativa", "sim", "Voltar a cobrar")}</div>`;
  }
  if (
    chave === "conta_cancelada" &&
    id !== null &&
    contas.some((c) => c.id === id && c.situacao === "cancelada")
  ) {
    return html`<div class="ax-aviso ok" role="status">${SUCESSOS[chave]} ${formularioSimNao(csrf, CAMINHO.ajustesContaCancelar(id), "cancelar", "nao", "Desfazer cancelamento")}</div>`;
  }
  return avisoOk(SUCESSOS[chave]);
}

function frasesDaTaxa(debitoBp: number | null, creditoBp: number | null): HtmlSeguro {
  const texto = (bp: number | null): string =>
    bp === null ? "em branco" : formatarPorcentagem(bp);
  return html`<ul class="pn-fin-lista"><li><div class="pn-fin-linha"><span>Cartão de débito</span><span class="pn-hora">${texto(debitoBp)}</span></div></li>
<li><div class="pn-fin-linha"><span>Cartão de crédito</span><span class="pn-hora">${texto(creditoBp)}</span></div></li></ul>`;
}

export function registrarFinanceiroAjustes(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };

  // A1: o painel de Ajustes.
  app.get("/painel/financeiro/ajustes", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const [{ hoje }, fixas, contas, taxas] = await Promise.all([
      hojeDoFinanceiro(quem),
      listarContasFixas(quem),
      listarContasAvulsas(quem),
      lerTaxas(quem),
    ]);
    const ano = anoDe(hoje);
    const mesAtual = hoje.slice(0, 7);
    const ativas = fixas.filter((c) => c.ativa);
    const paradas = fixas.filter((c) => !c.ativa);
    const abertas = contas.filter((c) => c.situacao === "aberta" || c.situacao === "atrasada");
    const encerradas = contas.filter((c) => c.situacao === "paga" || c.situacao === "cancelada");
    return entregarPaginaFinanceiro(req, reply, {
      titulo: "Ajustes do financeiro",
      conteudo: (csrf) => html`${avisoDosAjustes(req, csrf, fixas, contas)}
<section class="ax-cartao pn-bloco">
<h2>Contas fixas</h2>
<p class="ax-nota">Contas que se repetem todo mês, como aluguel e luz.</p>
${ativas.length === 0 ? html`<p class="ax-nota">Nenhuma conta fixa guardada ainda.</p>` : html`<ul class="pn-fin-lista">${ativas.map((c) => itemDaFixa(c, csrf, mesAtual, ano))}</ul>`}
${paradas.length === 0 ? "" : html`<h3>Paradas</h3><ul class="pn-fin-lista">${paradas.map((c) => itemDaFixa(c, csrf, mesAtual, ano))}</ul>`}
<p class="pn-links"><a href="${CAMINHO.ajustesFixaNova}">Cadastrar conta fixa</a></p>
</section>
<section class="ax-cartao pn-bloco">
<h2>Contas para pagar</h2>
<p class="ax-nota">Contas de uma vez só, como um conserto ou um boleto.</p>
${abertas.length === 0 ? html`<p class="ax-nota">Nenhuma conta para pagar agora.</p>` : html`<ul class="pn-fin-lista">${abertas.map((c) => itemDaConta(c, csrf, hoje))}</ul>`}
${encerradas.length === 0 ? "" : maisOpcoes({ aberto: false, titulo: "Ver pagas e canceladas", conteudo: html`<ul class="pn-fin-lista">${encerradas.map((c) => itemDaConta(c, csrf, hoje))}</ul>` })}
<p class="pn-links"><a href="${CAMINHO.ajustesContaNova}">Cadastrar conta para pagar</a></p>
</section>
<section class="ax-cartao pn-bloco">
<h2>Tipos de entrada e de gasto</h2>
<p class="ax-nota">Os tipos prontos não mudam. Você pode criar os seus.</p>
<p class="pn-links"><a href="${CAMINHO.ajustesTipos}">Ver e criar tipos</a></p>
</section>
<section class="ax-cartao pn-bloco">
<h2>Taxa da maquininha</h2>
${frasesDaTaxa(taxas.debitoBp, taxas.creditoBp)}
<p class="pn-links"><a href="${CAMINHO.ajustesTaxa}">Mudar as taxas</a></p>
</section>
<p class="pn-links"><a href="${CAMINHO.inicio}">Voltar ao financeiro</a></p>`,
    });
  });

  // A2: conta fixa nova.
  app.get("/painel/financeiro/ajustes/fixas/nova", guarda, async (req, reply) =>
    paginaDaFixa(req, reply, {
      valores: { nome: "", categoria: "", dia: "", valor: "", comeca: "" },
    }),
  );

  app.post("/painel/financeiro/ajustes/fixas/nova", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const v = lerValoresFixa(req);
    const lido = lerFixa(v, true);
    if (!lido.ok) {
      return paginaDaFixa(req, reply, { status: 400, valores: v, erros: lido.erros });
    }
    const r = await criarContaFixa(quem, lido.dados);
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustes, "fixa_criada");
    }
    const campo = campoDaContaFixa(r.motivo);
    const mensagem = MENSAGEM_DA_CONTA_FIXA[r.motivo];
    return paginaDaFixa(req, reply, {
      status: statusDaContaFixa(r.motivo) === 404 ? 409 : statusDaContaFixa(r.motivo),
      valores: v,
      ...(campo === null ? { aviso: mensagem } : { erros: { [campo]: mensagem } }),
    });
  });

  // A3: mudar conta fixa.
  app.get("/painel/financeiro/ajustes/fixas/:contaFixaId", guarda, async (req, reply) => {
    const id = idDaRota(req, "contaFixaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const conta = (await listarContasFixas(solicitanteDaRequisicao(req))).find((c) => c.id === id);
    if (conta === undefined) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    return paginaDaFixa(req, reply, { valores: valoresDaFixa(conta), conta });
  });

  app.post("/painel/financeiro/ajustes/fixas/:contaFixaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaFixaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const conta = (await listarContasFixas(quem)).find((c) => c.id === id);
    if (conta === undefined) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const v = lerValoresFixa(req);
    const lido = lerFixa(v, false);
    if (!lido.ok) {
      return paginaDaFixa(req, reply, { status: 400, valores: v, erros: lido.erros, conta });
    }
    const r = await editarContaFixa(quem, id, lido.dados);
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustes, "fixa_mudada");
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const campo = campoDaContaFixa(r.motivo);
    const mensagem = MENSAGEM_DA_CONTA_FIXA[r.motivo];
    return paginaDaFixa(req, reply, {
      status: statusDaContaFixa(r.motivo),
      valores: v,
      conta,
      ...(campo === null ? { aviso: mensagem } : { erros: { [campo]: mensagem } }),
    });
  });

  // A4: parar de cobrar / voltar a cobrar (o valor vai no corpo: `ativa=sim|nao`).
  app.post("/painel/financeiro/ajustes/fixas/:contaFixaId/ativa", guarda, async (req, reply) => {
    const id = idDaRota(req, "contaFixaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const ativa = campoDoCorpo(req, "ativa");
    if (ativa !== "sim" && ativa !== "nao") {
      return reply.redirect(CAMINHO.ajustes, 303);
    }
    const r = await ativarContaFixa(solicitanteDaRequisicao(req), id, ativa === "sim");
    if (!r.ok) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    return ativa === "sim"
      ? voltarComAviso(reply, CAMINHO.ajustes, "fixa_ativa")
      : voltarComAviso(reply, CAMINHO.ajustes, "fixa_parada", { conta: id });
  });

  // A5: conta para pagar nova (com a chave do pedido contra o toque duplo).
  app.get("/painel/financeiro/ajustes/contas/nova", guarda, async (req, reply) => {
    const { hoje } = await hojeDoFinanceiro(solicitanteDaRequisicao(req));
    return paginaDaConta(req, reply, {
      valores: { descricao: "", categoria: "", valor: "", vencimento: hoje, pedido: novoPedido() },
    });
  });

  app.post("/painel/financeiro/ajustes/contas/nova", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const v = lerValoresConta(req);
    if (lerUuid(v.pedido) === null) {
      return paginaDaConta(req, reply, {
        status: 400,
        valores: { ...v, pedido: novoPedido() },
        aviso: MENSAGEM_DA_CONTA.pedido,
      });
    }
    const lido = lerConta(v);
    if (!lido.ok) {
      return paginaDaConta(req, reply, { status: 400, valores: v, erros: lido.erros });
    }
    const r = await criarContaAvulsa(quem, { ...lido.dados, pedido: v.pedido });
    if (r.ok) {
      const chave: ChaveSucesso = r.repetida === true ? "repetido" : "conta_criada";
      return voltarComAviso(reply, CAMINHO.ajustes, chave);
    }
    const campo = campoDaConta(r.motivo);
    const mensagem = MENSAGEM_DA_CONTA[r.motivo];
    // Nada foi guardado: o formulário volta com o mesmo `pedido`.
    return paginaDaConta(req, reply, {
      status: statusDaConta(r.motivo) === 404 ? 409 : statusDaConta(r.motivo),
      valores: v,
      ...(campo === null ? { aviso: mensagem } : { erros: { [campo]: mensagem } }),
    });
  });

  // A6: mudar conta para pagar (só aberta ou atrasada; paga e cancelada são só leitura).
  app.get("/painel/financeiro/ajustes/contas/:contaId", guarda, async (req, reply) => {
    const id = idDaRota(req, "contaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const conta = (await listarContasAvulsas(solicitanteDaRequisicao(req))).find(
      (c) => c.id === id,
    );
    if (conta === undefined) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (conta.situacao === "paga" || conta.situacao === "cancelada") {
      return paginaSoLeitura(req, reply, conta);
    }
    return paginaDaConta(req, reply, { valores: valoresDaConta(conta), conta });
  });

  app.post("/painel/financeiro/ajustes/contas/:contaId", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const conta = (await listarContasAvulsas(quem)).find((c) => c.id === id);
    if (conta === undefined) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    if (conta.situacao === "paga" || conta.situacao === "cancelada") {
      return paginaSoLeitura(req, reply, conta, 409);
    }
    const v = lerValoresConta(req);
    const lido = lerConta(v);
    if (!lido.ok) {
      return paginaDaConta(req, reply, { status: 400, valores: v, erros: lido.erros, conta });
    }
    const r = await editarContaAvulsa(quem, id, lido.dados);
    if (r.ok) {
      return voltarComAviso(reply, CAMINHO.ajustes, "conta_mudada");
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const campo = campoDaConta(r.motivo);
    const mensagem = MENSAGEM_DA_CONTA[r.motivo];
    return paginaDaConta(req, reply, {
      status: statusDaConta(r.motivo),
      valores: v,
      conta,
      ...(campo === null ? { aviso: mensagem } : { erros: { [campo]: mensagem } }),
    });
  });

  // A7: cancelar / desfazer o cancelamento (`cancelar=sim|nao`).
  app.post("/painel/financeiro/ajustes/contas/:contaId/cancelar", guarda, async (req, reply) => {
    const quem = solicitanteDaRequisicao(req);
    const id = idDaRota(req, "contaId");
    if (id === null) {
      return naoAchadoFinanceiro(reply, "conta");
    }
    const cancelar = campoDoCorpo(req, "cancelar");
    if (cancelar !== "sim" && cancelar !== "nao") {
      return reply.redirect(CAMINHO.ajustes, 303);
    }
    const r = await cancelarContaAvulsa(quem, id, cancelar === "sim");
    if (r.ok) {
      return cancelar === "sim"
        ? voltarComAviso(reply, CAMINHO.ajustes, "conta_cancelada", { conta: id })
        : voltarComAviso(reply, CAMINHO.ajustes, "conta_reaberta");
    }
    if (r.motivo === "conta_paga") {
      const conta = (await listarContasAvulsas(quem)).find((c) => c.id === id);
      return conta === undefined
        ? naoAchadoFinanceiro(reply, "conta")
        : paginaSoLeitura(req, reply, conta, 409);
    }
    return naoAchadoFinanceiro(reply, "conta");
  });
}
