import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { temaDaEmpresa } from "../../db/aparencia.ts";
import {
  diasDoLink,
  gradeDoDia,
  type HorarioDaGrade,
  nomeDaEmpresa,
  profissionaisDoServico,
  servicosDoLink,
  servicosPagosDoLink,
} from "../../db/link-publico.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import type { AmbienteMp } from "../../dominio/pagamento.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { pareceCodigoLink } from "../../seguranca/token.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPaginaPublica } from "../layout.ts";
import type { LimiteIp } from "../limite-ip.ts";
import {
  bloco,
  blocoEscolhido,
  consultaDoPasso,
  duracaoPorExtenso,
  type Escolha,
  formatarDia,
  gradeDeHorarios,
  listaProfissionais,
  listaServicos,
  nomeDoDia,
  SEMANAS_LINK,
  semanaDeDias,
  textoDaQuery,
} from "../link-pagina.ts";

/**
 * Link público de horários: `GET /agendar/:codigo`. Mostra, sem login, os horários "livre" e
 * "indisponível" de um serviço e de um profissional da empresa dona do código. NÃO marca nada.
 *
 * Regras (plano da 1.3b, R12 e decisões do Felipe):
 * - Só GET. Esta rota não lê nem grava cookie, não consulta quem está logado e não mexe em nada.
 * - A empresa vem só do código (`plataforma.empresaDoLink`), nunca de parâmetro. Serviço,
 *   profissional e dia da URL só valem se estiverem nas listas da própria empresa; o resto é
 *   ignorado, sem erro e sem pista do motivo.
 * - A página mostra o nome do negócio, serviços (preço só se a empresa ligou), profissionais e a
 *   grade. Nunca endereço, descrição de serviço, nome de cliente nem o motivo de um horário estar
 *   indisponível: a grade só diz "livre" ou "indisponível" (R12).
 * - Código inexistente, desligado, de empresa inativa, antigo ou fora do formato: o mesmo 404 do
 *   resto do sistema (`callNotFound`). O limite por IP conta ANTES de procurar o código.
 * - O erro inesperado vira uma página genérica e o log leva só o tipo do erro, nunca a mensagem.
 * - Passo a passo por links (GET): serviço, profissional, uma semana por vez (60 dias, 9 semanas)
 *   e o dia. Sem JavaScript.
 * - Fatia 1.3d: se o dono ligou "permitir marcar", cada horário livre vira um link para a tela de
 *   revisão (rota de marcar). A decisão vem de `plataforma.marcacaoDoLink`, perguntada SÓ depois de
 *   o código valer. Desligada, a página é byte a byte a de antes.
 */

export { SEMANAS_LINK } from "../link-pagina.ts";

const AVISO_FIXO = "Para marcar, fale com o estabelecimento.";
const AVISO_MARCAVEL = "Toque num horário livre para marcar.";

/** Parâmetro da URL como texto; ausente ou repetido vira "". */
function texto(req: FastifyRequest, nome: string): string {
  return textoDaQuery(req.query, nome);
}

/** URL de um passo. Só entram valores já validados contra as listas da empresa. */
function urlDoPassoDe(codigo: string): (e: Escolha) => string {
  return (e) => {
    const consulta = consultaDoPasso(e);
    return consulta === "" ? `/agendar/${codigo}` : `/agendar/${codigo}?${consulta}`;
  };
}

/** O 404 do resto do sistema (o mesmo manipulador, mesmos cabeçalhos): não diz por que o código não vale. */
function paginaNaoEncontrada(reply: FastifyReply): FastifyReply {
  reply.callNotFound();
  return reply;
}

interface DadosDaPagina {
  readonly empresaId: EmpresaId;
  readonly mostrarPrecos: boolean;
  /** O dono ligou "permitir marcar": os horários livres viram link para a revisão. */
  readonly marcavel: boolean;
  /** Ambiente do Mercado Pago deste servidor (`null` = pagamento desligado): só com `marcavel`. */
  readonly ambiente: AmbienteMp | null;
}

async function montarPagina(
  req: FastifyRequest,
  codigo: string,
  d: DadosDaPagina,
): Promise<string | null> {
  const [nome, servicos, dias, pagos] = await Promise.all([
    nomeDaEmpresa(d.empresaId),
    servicosDoLink(d.empresaId, d.mostrarPrecos),
    diasDoLink(d.empresaId),
    // Sem "permitir marcar" ou sem pagamento neste servidor, nenhuma consulta nova: a página é a de antes.
    // Sem pagamento, nenhuma conta existe para dizer "parada", então o serviço fica como hoje.
    d.marcavel && d.ambiente !== null
      ? servicosPagosDoLink(d.empresaId, d.ambiente)
      : Promise.resolve(null),
  ]);
  if (nome === null) {
    return null;
  }
  // Serviço que cobra ao reservar e não está disponível (conta parada): não se marca por aqui.
  const indisponiveis = new Set(
    [...(pagos ?? [])].filter(([, p]) => !p.disponivel).map(([id]) => id),
  );

  // Serviço: só vale se está na lista desta empresa e se pode ser marcado agora.
  const servicoPedido = lerUuid(texto(req, "servico"));
  const servico = servicos.find((s) => s.id === servicoPedido && !indisponiveis.has(s.id)) ?? null;

  // Profissional: só vale se faz o serviço escolhido. Quem é o único do serviço vale sozinho.
  const profissionais =
    servico === null ? [] : await profissionaisDoServico(d.empresaId, servico.id);
  const profissionalPedido = lerUuid(texto(req, "profissional"));
  const profissional =
    servico === null
      ? null
      : (profissionais.find((p) => p.id === profissionalPedido) ??
        (profissionais.length === 1 ? (profissionais[0] ?? null) : null));
  const unico = profissionais.length === 1;

  // Dia: só vale se está entre os 60 dias do link. A semana vem do dia; sem dia, do parâmetro.
  const diaPedido = texto(req, "dia");
  const indiceDoDia = dias.indexOf(diaPedido);
  const dia = profissional !== null && indiceDoDia >= 0 ? diaPedido : null;
  const semanaPedida = /^[0-8]$/.test(texto(req, "semana")) ? Number(texto(req, "semana")) : 0;
  const semana =
    dia !== null ? Math.floor(indiceDoDia / 7) : Math.min(semanaPedida, SEMANAS_LINK - 1);

  const grade =
    servico !== null && profissional !== null && dia !== null
      ? await gradeDoDia(d.empresaId, {
          servicoId: servico.id,
          profissionalId: profissional.id,
          dia,
        })
      : null;

  const urlDoPasso = urlDoPassoDe(codigo);
  const base = urlDoPasso({});
  const blocos: HtmlSeguro[] = [];

  if (servico === null) {
    blocos.push(bloco(1, "Escolha o serviço", listaServicos(urlDoPasso, servicos, indisponiveis)));
  } else {
    const preco =
      servico.precoCentavos === null ? "" : ` · ${formatarReais(servico.precoCentavos)}`;
    blocos.push(
      blocoEscolhido(
        1,
        "Serviço",
        html`${servico.nome} <span class="pn-hora">${duracaoPorExtenso(servico.duracaoMin)}${preco}</span>`,
        base,
      ),
    );
    if (profissional === null) {
      blocos.push(
        bloco(
          2,
          "Escolha o profissional",
          listaProfissionais(urlDoPasso, servico.id, profissionais),
        ),
      );
    } else if (unico) {
      blocos.push(
        bloco(2, "Profissional", html`<p class="pn-pub-escolhido">${profissional.nome}</p>`),
      );
    } else {
      blocos.push(
        blocoEscolhido(
          2,
          "Profissional",
          html`${profissional.nome}`,
          urlDoPasso({ servico: servico.id }),
        ),
      );
    }
  }

  if (servico !== null && profissional !== null) {
    blocos.push(
      bloco(
        3,
        "Escolha o dia",
        semanaDeDias(
          urlDoPasso,
          { servico: servico.id, profissional: profissional.id },
          dias,
          semana,
          dia,
        ),
      ),
    );
  }

  if (servico !== null && profissional !== null && dia !== null && grade !== null) {
    // Marcável: o horário livre leva à revisão. O endereço só leva valores já validados acima.
    const hrefDoLivre = d.marcavel
      ? (h: HorarioDaGrade): string =>
          `/agendar/${codigo}/marcar?${new URLSearchParams({
            servico: servico.id,
            profissional: profissional.id,
            dia,
            inicio: h.inicio.toISOString(),
          }).toString()}`
      : undefined;
    blocos.push(
      bloco(
        4,
        html`Horários de ${nomeDoDia(dia)}, <span class="pn-hora">${formatarDia(dia)}</span>`,
        gradeDeHorarios(grade, hrefDoLivre),
      ),
    );
  }

  return renderizarPaginaPublica({
    negocio: nome,
    tema: await temaDaEmpresa(d.empresaId),
    sobre: "Horários disponíveis",
    conteudo: html`<p class="pn-pub-aviso" role="note">${d.marcavel ? AVISO_MARCAVEL : AVISO_FIXO}</p>
${blocos}`,
  });
}

export function registrarLinkPublico(app: FastifyInstance, limite: LimiteIp): void {
  app.get<{ Params: { codigo: string } }>("/agendar/:codigo", async (req, reply) => {
    // 1. O limite conta antes de procurar o código (formato errado também gasta o limite).
    const decisao = limite.consumir(req.ip);
    if (!decisao.permitido) {
      return reply
        .code(429)
        .header("retry-after", String(decisao.esperarSegundos))
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(paginaErro(429, "Muitos pedidos", "Aguarde alguns minutos e tente de novo."));
    }

    try {
      // 2. Formato errado: nem vai ao banco. Sem empresa: o mesmo 404 do resto do sistema.
      const codigo = req.params.codigo;
      if (!pareceCodigoLink(codigo)) {
        return paginaNaoEncontrada(reply);
      }
      const link = await req.server.painel.plataforma.empresaDoLink(codigo);
      if (link === null) {
        return paginaNaoEncontrada(reply);
      }
      // 3. Só com o código valendo, pergunta se o dono permite marcar (nunca antes disto).
      const marcavel = (await req.server.painel.plataforma.marcacaoDoLink(codigo)) !== null;
      const pagina = await montarPagina(req, codigo, {
        empresaId: link.empresaId,
        mostrarPrecos: link.mostrarPrecos,
        marcavel,
        // Só o ambiente da configuração importa; sem pagamento no servidor, `null` e nada é consultado.
        ambiente: req.server.painel.pagamento?.ambiente ?? null,
      });
      if (pagina === null) {
        return paginaNaoEncontrada(reply);
      }
      return reply
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(pagina);
    } catch (erro) {
      // Só o tipo e o código do erro vão ao log: a mensagem do banco pode trazer dado da agenda.
      const e = erro as { name?: unknown; code?: unknown };
      req.log.error(
        {
          tipo: typeof e.name === "string" ? e.name : "Error",
          codigo: typeof e.code === "string" ? e.code : null,
        },
        "erro no link público",
      );
      return reply
        .code(500)
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(paginaErro(500, "Algo deu errado", "Tente de novo em instantes."));
    }
  });
}
