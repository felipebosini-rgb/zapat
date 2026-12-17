import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { atendimentosDoDia, receberAtendimento } from "../../db/financeiro.ts";
import { lerTaxas } from "../../db/financeiro-cadastros.ts";
import { hojeDoFinanceiro } from "../../db/financeiro-dia.ts";
import type { Solicitante } from "../../dominio/financeiro.ts";
import {
  CAMINHO,
  campoData,
  campoDoCorpo,
  campoDoMotivo,
  campoForma,
  campoOculto,
  campoValor,
  centavosParaCampo,
  comQuery,
  diaLocal,
  dinheiro,
  ehFormaDeCartao,
  entregarPaginaFinanceiro,
  exigirFinanceiro,
  formatarDia,
  formatarHora,
  idDaRota,
  lerDataDoCampo,
  lerDiaDoInicio,
  lerFormaDoCampo,
  lerValorDigitado,
  MENSAGEM_DO_MOTIVO,
  maisOpcoes,
  mensagemDoMotivo,
  naoAchadoFinanceiro,
  parametro,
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
 * Recebido (etapa 3b):
 * - R6 GET  /painel/financeiro/receber/:agendamentoId   `dia` (o dia da lista)
 * - R7 POST /painel/financeiro/receber/:agendamentoId   `dia, valor, forma, data?, acao?`
 * Plano técnico, seções 3 e 5.3. O atendimento sai de `atendimentosDoDia(quem, dia)`, nunca de um
 * id solto: id de outra empresa, de outro dia ou inexistente é o mesmo 404 "não achei".
 *
 * Decisões do Felipe: atendimento de outro dia vem com a DATA DO ATENDIMENTO marcada (o dono pode
 * trocar) e data antes do atendimento é recusada (`min` no campo e `antes_do_atendimento` no serviço).
 */

/** O que o dono digitou, como texto (volta ao formulário do jeito que foi escrito). */
interface Digitado {
  readonly valor: string;
  readonly forma: string;
  readonly data: string;
}

interface ErrosDoFormulario {
  readonly valor?: string;
  readonly forma?: string;
  readonly data?: string;
  /** Recusa que não é de um campo (aviso no alto da página). */
  readonly topo?: string;
}

/** O atendimento do dia pedido, no formato do serviço. */
type Atendimento = Awaited<ReturnType<typeof atendimentosDoDia>>[number];

interface Cenario {
  readonly quem: Solicitante;
  readonly id: string;
  /** O dia da lista de onde veio o link (hoje se faltar ou for inválido). */
  readonly dia: string;
  readonly hoje: string;
  readonly fuso: string;
  readonly atendimento: Atendimento;
}

async function acharAtendimento(
  quem: Solicitante,
  id: string,
  dia: string,
): Promise<Atendimento | null> {
  const lista = await atendimentosDoDia(quem, dia);
  return lista.find((a) => a.agendamentoId === id) ?? null;
}

/** Carrega hoje, o dia da lista e o atendimento; `null` quando a rota deve responder 404. */
async function carregar(req: FastifyRequest, textoDoDia: string): Promise<Cenario | null> {
  const quem = solicitanteDaRequisicao(req);
  const id = idDaRota(req, "agendamentoId");
  if (id === null) {
    return null;
  }
  const { hoje, fuso } = await hojeDoFinanceiro(quem);
  const dia = lerDiaDoInicio(textoDoDia, hoje) ?? hoje;
  const atendimento = await acharAtendimento(quem, id, dia);
  return atendimento === null ? null : { quem, id, dia, hoje, fuso, atendimento };
}

function quando(c: Cenario): string {
  const diaDoAtendimento = diaLocal(c.atendimento.inicio, c.fuso);
  const hora = formatarHora(c.atendimento.inicio, c.fuso);
  if (diaDoAtendimento === c.hoje) {
    return `Hoje às ${hora}`;
  }
  return `${formatarDia(diaDoAtendimento).slice(0, 5)} às ${hora}`;
}

interface OpcoesDaPagina {
  readonly status?: number;
  readonly digitado: Digitado;
  readonly erros?: ErrosDoFormulario;
}

/** O formulário "Recebido" (ou a explicação, se o atendimento for de teste). */
function paginaRecebido(
  req: FastifyRequest,
  reply: FastifyReply,
  c: Cenario,
  o: OpcoesDaPagina,
): FastifyReply {
  const a = c.atendimento;
  const erros = o.erros ?? {};
  const diaDoAtendimento = diaLocal(a.inicio, c.fuso);
  return entregarPaginaFinanceiro(req, reply, {
    titulo: "Recebido",
    ...(o.status === undefined ? {} : { status: o.status }),
    conteudo: (csrf) => html`${erros.topo === undefined ? "" : avisoErro(erros.topo)}
<div class="ax-cartao">
<p class="ax-intro"><strong>${a.clienteNome}</strong>, ${a.servicoNome}, com ${a.profissionalNome}.</p>
<p class="ax-nota">${quando(c)}. Preço: ${dinheiro(a.precoCentavos)}.</p>
${
  a.teste
    ? html`<p class="ax-intro">${MENSAGEM_DO_MOTIVO.agendamento_de_teste}</p>`
    : formulario({
        acao: CAMINHO.receber(c.id),
        csrf,
        filhos: html`${campoOculto("dia", c.dia)}${campoValor({ valor: o.digitado.valor, ...(erros.valor === undefined ? {} : { erro: erros.valor }) })}
${campoForma({ selecionado: o.digitado.forma, ...(erros.forma === undefined ? {} : { erro: erros.forma }) })}
${maisOpcoes({
  aberto: erros.data !== undefined || o.digitado.data !== "",
  conteudo: campoData({
    min: diaDoAtendimento,
    max: c.hoje,
    valor: o.digitado.data,
    ...(erros.data === undefined ? {} : { erro: erros.data }),
  }),
})}
${botao("Guardar")}`,
      })
}
</div>
<p class="pn-links"><a href="${comQuery(CAMINHO.inicio, { dia: c.dia })}">Voltar ao financeiro</a></p>`,
  });
}

function lerDigitado(req: FastifyRequest): Digitado {
  return {
    valor: campoDoCorpo(req, "valor"),
    forma: campoDoCorpo(req, "forma"),
    data: campoDoCorpo(req, "data"),
  };
}

export function registrarFinanceiroReceber(app: FastifyInstance): void {
  const guarda = { preHandler: exigirFinanceiro };

  // R6: o formulário.
  app.get("/painel/financeiro/receber/:agendamentoId", guarda, async (req, reply) => {
    const c = await carregar(req, parametro(req, "dia"));
    if (c === null) {
      return naoAchadoFinanceiro(reply, "atendimento");
    }
    if (c.atendimento.recebido !== null) {
      return voltarComAviso(reply, CAMINHO.inicio, "ja_recebido", { dia: c.dia });
    }
    const diaDoAtendimento = diaLocal(c.atendimento.inicio, c.fuso);
    return paginaRecebido(req, reply, c, {
      digitado: {
        valor: centavosParaCampo(c.atendimento.precoCentavos),
        forma: "",
        // Decisão do Felipe: atendimento de outro dia vem com a data do atendimento marcada.
        data: diaDoAtendimento === c.hoje ? "" : diaDoAtendimento,
      },
    });
  });

  // R7: gravar (com o passo de conferência da taxa do cartão).
  app.post("/painel/financeiro/receber/:agendamentoId", guarda, async (req, reply) => {
    const c = await carregar(req, campoDoCorpo(req, "dia"));
    if (c === null) {
      return naoAchadoFinanceiro(reply, "atendimento");
    }
    const aoInicio = { dia: c.dia };
    if (c.atendimento.recebido !== null) {
      return voltarComAviso(reply, CAMINHO.inicio, "ja_recebido", aoInicio);
    }
    const digitado = lerDigitado(req);
    if (c.atendimento.teste) {
      return paginaRecebido(req, reply, c, { status: 409, digitado });
    }

    const valor = lerValorDigitado(digitado.valor);
    const forma = lerFormaDoCampo(digitado.forma);
    const data = lerDataDoCampo(digitado.data);
    if (!valor.ok || forma === null || !data.ok) {
      return paginaRecebido(req, reply, c, {
        status: 400,
        digitado,
        erros: {
          ...(valor.ok ? {} : { valor: valor.erro }),
          ...(forma === null ? { forma: MENSAGEM_DO_MOTIVO.forma } : {}),
          ...(data.ok ? {} : { data: data.erro }),
        },
      });
    }

    const acao = campoDoCorpo(req, "acao");
    // Só consulta a taxa se for cartão e ainda não confirmou nem pediu para corrigir.
    const taxas =
      ehFormaDeCartao(forma) && acao !== "confirmar" && acao !== "corrigir"
        ? await lerTaxas(c.quem)
        : null;
    const passo = passoDaTaxa(acao, forma, valor.centavos, taxas);
    if (passo.passo === "corrigir") {
      return paginaRecebido(req, reply, c, { digitado });
    }
    if (passo.passo === "conferir") {
      const campos = { dia: c.dia, valor: digitado.valor, forma, data: digitado.data };
      return entregarPaginaFinanceiro(req, reply, {
        titulo: "Recebido",
        conteudo: (csrf) =>
          telaDaTaxa({
            acao: CAMINHO.receber(c.id),
            csrf,
            valorCentavos: valor.centavos,
            forma,
            taxaCentavos: passo.taxaCentavos,
            campos,
          }),
      });
    }

    const r = await receberAtendimento(c.quem, {
      agendamentoId: c.id,
      forma,
      valorCentavos: valor.centavos,
      ...(data.data === undefined ? {} : { data: data.data }),
    });
    if (r.ok) {
      return voltarComAviso(
        reply,
        CAMINHO.inicio,
        r.taxa === null ? "recebido" : "recebido_com_taxa",
        aoInicio,
      );
    }
    const calma = recusaCalma(r.motivo);
    if (calma !== null) {
      return voltarComAviso(reply, CAMINHO.inicio, calma, aoInicio);
    }
    if (r.motivo === "nao_encontrado") {
      return naoAchadoFinanceiro(reply, "atendimento");
    }
    const mensagem = mensagemDoMotivo(r.motivo, {
      diaDoAtendimento: diaLocal(c.atendimento.inicio, c.fuso),
      anoAtual: Number(c.hoje.slice(0, 4)),
    });
    const campo = campoDoMotivo(r.motivo);
    const erros: ErrosDoFormulario =
      campo === "valor" || campo === "forma" || campo === "data"
        ? { [campo]: mensagem }
        : { topo: mensagem };
    return paginaRecebido(req, reply, c, { status: statusDoMotivo(r.motivo), digitado, erros });
  });
}
