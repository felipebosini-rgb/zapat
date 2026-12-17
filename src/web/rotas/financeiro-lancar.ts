import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lancar } from "../../db/financeiro.ts";
import { lerTaxas, listarCategorias } from "../../db/financeiro-cadastros.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import type { Forma, Tipo } from "../../dominio/financeiro.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import {
  CAMINHO,
  type ChaveSucesso,
  campoAnotacao,
  campoCategoria,
  campoData,
  campoDoCorpo,
  campoDoMotivo,
  campoForma,
  campoOculto,
  campoValor,
  ehFormaDeCartao,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  lerCategoriaDoCampo,
  lerDataDoCampo,
  lerFormaDoCampo,
  lerValorDigitado,
  limitesDaData,
  MENSAGEM_DO_MOTIVO,
  maisOpcoes,
  mensagemDoMotivo,
  novoPedido,
  passoDaTaxa,
  recusaCalma,
  solicitanteDaRequisicao,
  statusDoMotivo,
  telaDaTaxa,
  voltarComAviso,
} from "../financeiro-comum.ts";
import { avisoErro, botao, formulario } from "../formularios.ts";
import { html } from "../html.ts";

/**
 * Entrou e Saiu dinheiro (etapa 3c; plano técnico, seções 3 e 5.2):
 * - R2 GET  /painel/financeiro/entrou     R3 POST /painel/financeiro/entrou
 *   (`valor, forma, categoria, data?, anotacao?, pedido, acao?`)
 * - R4 GET  /painel/financeiro/saiu       R5 POST /painel/financeiro/saiu
 *
 * Três escolhas à vista (valor, como, do que é); "Outro dia" e "Anotação" ficam em "Mais opções".
 * Cada formulário leva um `pedido` (UUID novo a cada abertura, em campo oculto): o toque duplo grava
 * uma vez só, e a segunda resposta é o aviso calmo "Você tocou duas vezes...". Em "Entrou" no
 * cartão com taxa a descontar, o POST responde com a página de conferência (Confirmar/Corrigir),
 * sem gravar nada; os campos, o `pedido` inclusive, atravessam a conferência escondidos no formulário.
 *
 * A empresa vem só de `solicitanteDaRequisicao(req)`. Nenhum texto de erro do banco vai à tela.
 */

interface Cadastro {
  readonly tipo: Tipo;
  readonly caminho: string;
  readonly titulo: string;
  readonly intro: string;
  readonly botao: string;
}

const ENTROU: Cadastro = {
  tipo: "entrou",
  caminho: CAMINHO.entrou,
  titulo: "Entrou dinheiro",
  intro: "Anote o dinheiro que entrou no seu negócio.",
  botao: "Guardar entrada",
};

const SAIU: Cadastro = {
  tipo: "saiu",
  caminho: CAMINHO.saiu,
  titulo: "Saiu dinheiro",
  intro: "Anote o dinheiro que saiu do seu negócio.",
  botao: "Guardar saída",
};

/** O que a pessoa digitou ou marcou, como texto (volta ao formulário do jeito que veio). */
interface Valores {
  readonly valor: string;
  readonly forma: string;
  readonly categoria: string;
  readonly data: string;
  readonly anotacao: string;
  readonly pedido: string;
}

type Campo = "valor" | "forma" | "categoria" | "data" | "anotacao";
type Erros = Partial<Record<Campo, string>>;

function lerValores(req: FastifyRequest): Valores {
  return {
    valor: campoDoCorpo(req, "valor"),
    forma: campoDoCorpo(req, "forma"),
    categoria: campoDoCorpo(req, "categoria"),
    data: campoDoCorpo(req, "data"),
    anotacao: campoDoCorpo(req, "anotacao"),
    pedido: campoDoCorpo(req, "pedido"),
  };
}

function valoresEmBranco(): Valores {
  return { valor: "", forma: "", categoria: "", data: "", anotacao: "", pedido: novoPedido() };
}

interface OpcoesPagina {
  readonly status?: number;
  readonly valores: Valores;
  readonly erros?: Erros;
  /** Aviso no alto da página (erro que não é de um campo). */
  readonly aviso?: string;
}

/** A página do formulário (GET e POST com erro ou "Corrigir"). */
async function paginaDoFormulario(
  req: FastifyRequest,
  reply: FastifyReply,
  c: Cadastro,
  o: OpcoesPagina,
): Promise<FastifyReply> {
  const quem = solicitanteDaRequisicao(req);
  const doDono = await listarCategorias(quem);
  const { hoje } = await hojeDoFinanceiro(quem);
  const { min, max } = limitesDaData(hoje);
  const v = o.valores;
  const erros = o.erros ?? {};
  return entregarPaginaFinanceiro(req, reply, {
    titulo: c.titulo,
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`${o.aviso === undefined ? "" : avisoErro(o.aviso)}
<div class="ax-cartao">
<p class="ax-intro">${c.intro}</p>
${formulario({
  acao: c.caminho,
  csrf,
  filhos: html`${campoValor({ valor: v.valor, ...(erros.valor ? { erro: erros.valor } : {}) })}
${campoForma({ selecionado: v.forma, ...(erros.forma ? { erro: erros.forma } : {}) })}
${campoCategoria({ tipo: c.tipo, doDono, selecionado: v.categoria, ...(erros.categoria ? { erro: erros.categoria } : {}) })}
${maisOpcoes({
  aberto: erros.data !== undefined || erros.anotacao !== undefined,
  conteudo: html`${campoData({ min, max, valor: v.data, ajuda: "Foi em outro dia? Escolha a data aqui. Deixe em branco para hoje.", ...(erros.data ? { erro: erros.data } : {}) })}
${campoAnotacao({ valor: v.anotacao, ...(erros.anotacao ? { erro: erros.anotacao } : {}) })}`,
})}
${campoOculto("pedido", v.pedido)}
${botao(c.botao)}`,
})}
</div>
<p class="pn-links"><a href="${CAMINHO.inicio}">Voltar ao financeiro</a></p>`,
  });
}

/** O que o dono mandou, já em forma de dado; ou os erros de cada campo. */
function lerEnvio(
  v: Valores,
): { ok: true; centavos: number; forma: Forma } | { ok: false; erros: Erros } {
  const erros: Erros = {};
  const valor = lerValorDigitado(v.valor);
  if (!valor.ok) {
    erros.valor = valor.erro;
  }
  const forma = lerFormaDoCampo(v.forma);
  if (forma === null) {
    erros.forma = MENSAGEM_DO_MOTIVO.forma;
  }
  if (lerCategoriaDoCampo(v.categoria) === null) {
    erros.categoria = MENSAGEM_DO_MOTIVO.categoria;
  }
  const data = lerDataDoCampo(v.data);
  if (!data.ok) {
    erros.data = data.erro;
  }
  if (!valor.ok || forma === null || Object.keys(erros).length > 0) {
    return { ok: false, erros };
  }
  return { ok: true, centavos: valor.centavos, forma };
}

async function receber(
  req: FastifyRequest,
  reply: FastifyReply,
  c: Cadastro,
): Promise<FastifyReply> {
  const quem = solicitanteDaRequisicao(req);
  const v = lerValores(req);
  // O `pedido` é a defesa contra o toque duplo: sem um válido não se grava nada.
  if (lerUuid(v.pedido) === null) {
    return paginaDoFormulario(req, reply, c, {
      status: statusDoMotivo("pedido"),
      valores: { ...v, pedido: novoPedido() },
      aviso: MENSAGEM_DO_MOTIVO.pedido,
    });
  }
  // Só a entrada tem o passo da taxa; "Corrigir" volta ao formulário preenchido, sem gravar.
  const acao = c.tipo === "entrou" ? campoDoCorpo(req, "acao") : "";
  if (acao === "corrigir") {
    return paginaDoFormulario(req, reply, c, { valores: v });
  }
  const lido = lerEnvio(v);
  if (!lido.ok) {
    return paginaDoFormulario(req, reply, c, {
      status: 400,
      valores: v,
      erros: lido.erros,
    });
  }
  if (c.tipo === "entrou" && ehFormaDeCartao(lido.forma) && acao !== "confirmar") {
    const passo = passoDaTaxa(acao, lido.forma, lido.centavos, await lerTaxas(quem));
    if (passo.passo === "conferir") {
      return entregarPaginaFinanceiro(req, reply, {
        titulo: "Confira a taxa da maquininha",
        conteudo: (csrf) =>
          telaDaTaxa({
            acao: c.caminho,
            csrf,
            valorCentavos: lido.centavos,
            forma: lido.forma,
            taxaCentavos: passo.taxaCentavos,
            campos: {
              valor: v.valor,
              forma: v.forma,
              categoria: v.categoria,
              data: v.data,
              anotacao: v.anotacao,
              pedido: v.pedido,
            },
          }),
      });
    }
  }
  const categoria = lerCategoriaDoCampo(v.categoria);
  const data = lerDataDoCampo(v.data);
  if (categoria === null || !data.ok) {
    // Já conferido em `lerEnvio`; só estreita os tipos.
    return paginaDoFormulario(req, reply, c, { status: 400, valores: v });
  }
  const anotacao = v.anotacao.trim();
  const r = await lancar(quem, {
    tipo: c.tipo,
    valorCentavos: lido.centavos,
    forma: lido.forma,
    categoria,
    ...(data.data === undefined ? {} : { data: data.data }),
    descricao: anotacao === "" ? null : anotacao,
    pedido: v.pedido,
  });
  if (r.ok) {
    const chave: ChaveSucesso =
      c.tipo === "saiu" ? "saiu" : r.taxa === null ? "entrou" : "entrou_com_taxa";
    return voltarComAviso(reply, CAMINHO.inicio, chave);
  }
  const calma = recusaCalma(r.motivo);
  if (calma !== null) {
    return voltarComAviso(reply, CAMINHO.inicio, calma);
  }
  const campo = campoDoMotivo(r.motivo);
  const mensagem = mensagemDoMotivo(r.motivo);
  // O formulário volta com o `pedido` de antes: nada foi guardado, então ele ainda vale.
  return paginaDoFormulario(req, reply, c, {
    status: statusDoMotivo(r.motivo) === 404 ? 409 : statusDoMotivo(r.motivo),
    valores: v,
    ...(campo === null ? { aviso: mensagem } : { erros: { [campo]: mensagem } }),
  });
}

export function registrarFinanceiroLancar(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };
  app.get("/painel/financeiro/entrou", guarda, async (req, reply) =>
    paginaDoFormulario(req, reply, ENTROU, { valores: valoresEmBranco() }),
  );
  app.post("/painel/financeiro/entrou", guarda, async (req, reply) => receber(req, reply, ENTROU));
  app.get("/painel/financeiro/saiu", guarda, async (req, reply) =>
    paginaDoFormulario(req, reply, SAIU, { valores: valoresEmBranco() }),
  );
  app.post("/painel/financeiro/saiu", guarda, async (req, reply) => receber(req, reply, SAIU));
}
