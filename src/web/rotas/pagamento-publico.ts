import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lerPaginaPagamento, type PaginaDoPagamento } from "../../db/pagina-pagamento.ts";
import { enderecoDeCheckoutValido } from "../../dominio/checkout-mp.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import { codigoParaLog } from "../codigo-log.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPaginaPublica } from "../layout.ts";
import type { LimiteIp } from "../limite-ip.ts";
import { diaPorExtenso } from "../link-pagina.ts";
import { textoDaDevolucao } from "../textos-devolucao.ts";

/**
 * A página de pagamento da reserva (fatia C1, etapa 3): `GET /pagamento/:referencia` e, só com o
 * simulador do falso (fora de produção), `POST /pagamento/:referencia/simular`. Sem sessão e sem
 * cookie: a referência (128 bits) é o que dá acesso, e a página só mostra o que está em
 * `db/pagina-pagamento.ts`. A ordem de toda requisição:
 *   1. limite por IP (60 a cada 5 minutos, o mesmo para as duas rotas): 429 com `Retry-After`;
 *   2. referência fora do formato, ou que não existe: o MESMO 404 do sistema;
 *   3. a situação da página (o simular só vale se a situação é `pagar` e a empresa está ativa).
 * Erro inesperado: 500 com a página de erro de sempre, e o log só com o código (`codigoParaLog`).
 * `Referrer-Policy: no-referrer` e `noindex` já vêm do servidor. A query da volta do Mercado Pago é
 * ignorada. A página não tem script: o "Atualizar" é um link para a própria página.
 */

const REFERENCIA = /^[A-Za-z0-9_-]{22}$/;

export interface OpcoesPagamentoPublico {
  readonly limite: LimiteIp;
  /** O simulador do falso (`simularPagamento` do pagamento online); `null` = sem botão e sem a rota. */
  readonly simularPagamento: ((referencia: string) => Promise<boolean>) | null;
}

function naoEncontrada(reply: FastifyReply): FastifyReply {
  reply.callNotFound();
  return reply;
}

function muitosPedidos(reply: FastifyReply, esperarSegundos: number): FastifyReply {
  return reply
    .code(429)
    .header("retry-after", String(esperarSegundos))
    .header("cache-control", "no-store")
    .type("text/html; charset=utf-8")
    .send(paginaErro(429, "Muitos pedidos", "Aguarde alguns minutos e tente de novo."));
}

function erroInterno(req: FastifyRequest, reply: FastifyReply, erro: unknown): FastifyReply {
  req.log.error({ codigo: codigoParaLog(erro) }, "erro na página de pagamento");
  return reply
    .code(500)
    .header("cache-control", "no-store")
    .type("text/html; charset=utf-8")
    .send(paginaErro(500, "Algo deu errado", "Tente de novo em instantes."));
}

/** O aviso da devolução: `feita` em confirmação; pendente, falhou e contestada em alerta (como na gestão). */
function avisoDaDevolucao(p: PaginaDoPagamento): HtmlSeguro {
  if (p.devolucao === null) {
    return html``;
  }
  const texto = textoDaDevolucao(p.devolucao.motivo, p.devolucao.estado);
  return p.devolucao.estado === "feita"
    ? html`<div class="ax-aviso ok" role="status">${texto}</div>`
    : html`<div class="ax-aviso erro" role="alert">${texto}</div>`;
}

function conteudoDaSituacao(
  p: PaginaDoPagamento,
  referencia: string,
  simular: boolean,
): HtmlSeguro {
  const atualizar = html`<p class="pn-links"><a href="/pagamento/${referencia}">Atualizar</a></p>`;
  const preparando = html`<p class="ax-intro">Preparando o pagamento.</p>${atualizar}`;
  switch (p.situacao) {
    case "confirmado":
      return html`<p class="ax-intro">Horário confirmado.</p>`;
    case "pago_e_cancelado":
      return html`<p class="ax-intro">Atendimento cancelado. Fale com a empresa sobre o valor.</p>`;
    case "devolvido":
      // O aviso da devolução é o conteúdo desta situação (ele já sai acima).
      return html``;
    case "analisando":
      return html`<p class="ax-intro">O Mercado Pago está analisando o pagamento. Esta página mostra o resultado.</p>${atualizar}`;
    case "teste":
      return html`<p class="ax-intro">Este é um teste. Nenhuma cobrança foi aberta.</p>`;
    case "pagar": {
      const reservado = html`<p class="ax-intro">Reservado até ${p.reservaRotulo}. O horário só fica confirmado depois do pagamento.</p>`;
      if (!p.ativo) {
        return html`${reservado}${atualizar}`;
      }
      // Sem endereço de checkout válido não há botão: a página diz que o pagamento está sendo preparado.
      if (simular) {
        return html`${reservado}<form method="post" action="/pagamento/${referencia}/simular"><button type="submit" class="ax-botao">Simular pagamento</button></form><p class="ax-nota">Já pagou? <a href="/pagamento/${referencia}">Atualizar</a></p>`;
      }
      if (!enderecoDeCheckoutValido(p.checkoutUrl)) {
        return preparando;
      }
      return html`${reservado}<p class="pn-links"><a class="ax-botao" href="${p.checkoutUrl}" rel="noreferrer">Pagar</a></p><p class="ax-nota">Já pagou? <a href="/pagamento/${referencia}">Atualizar</a></p>`;
    }
    case "preparando":
      return preparando;
    case "vencido":
      return html`<p class="ax-intro">O prazo acabou e o horário foi liberado. Se você já pagou, ele é confirmado se ainda estiver livre; senão, o valor volta.</p>${atualizar}`;
    case "cancelado":
      return html`<p class="ax-intro">Reserva cancelada.</p>`;
  }
}

function paginaDoPagamento(p: PaginaDoPagamento, referencia: string, simular: boolean): string {
  const conteudo = html`${avisoDaDevolucao(p)}
<div class="ax-cartao">
<dl class="pn-dados">
<dt>Serviço</dt><dd>${p.servico}</dd>
<dt>Dia</dt><dd>${diaPorExtenso(p.dia)}</dd>
<dt>Hora</dt><dd class="pn-hora">${p.hora}</dd>
<dt>Valor</dt><dd>${formatarReais(p.valorCentavos)}</dd>
</dl>
${conteudoDaSituacao(p, referencia, simular)}
</div>`;
  return renderizarPaginaPublica({
    negocio: p.negocio,
    tema: p.tema,
    sobre: "Pagamento da reserva",
    conteudo,
  });
}

export function registrarPagamentoPublico(
  app: FastifyInstance,
  opcoes: OpcoesPagamentoPublico,
): void {
  const { limite, simularPagamento } = opcoes;

  app.get<{ Params: { referencia: string } }>("/pagamento/:referencia", async (req, reply) => {
    const decisao = limite.consumir(req.ip);
    if (!decisao.permitido) {
      return muitosPedidos(reply, decisao.esperarSegundos);
    }
    try {
      const { referencia } = req.params;
      if (!REFERENCIA.test(referencia)) {
        return naoEncontrada(reply);
      }
      const pagina = await lerPaginaPagamento(referencia);
      if (pagina === null) {
        return naoEncontrada(reply);
      }
      return reply
        .code(200)
        .header("cache-control", "no-store")
        .type("text/html; charset=utf-8")
        .send(paginaDoPagamento(pagina, referencia, simularPagamento !== null));
    } catch (erro) {
      return erroInterno(req, reply, erro);
    }
  });

  if (simularPagamento === null) {
    return;
  }
  app.post<{ Params: { referencia: string } }>(
    "/pagamento/:referencia/simular",
    { config: { semTokenCsrf: true } },
    async (req, reply) => {
      const decisao = limite.consumir(req.ip);
      if (!decisao.permitido) {
        return muitosPedidos(reply, decisao.esperarSegundos);
      }
      try {
        const { referencia } = req.params;
        if (!REFERENCIA.test(referencia)) {
          return naoEncontrada(reply);
        }
        const pagina = await lerPaginaPagamento(referencia);
        if (pagina === null) {
          return naoEncontrada(reply);
        }
        // Só simula o que está à espera do pagamento: pagar de novo cria outro pagamento no falso.
        if (pagina.situacao === "pagar" && pagina.ativo) {
          await simularPagamento(referencia);
        }
        return reply.redirect(`/pagamento/${referencia}`, 303);
      } catch (erro) {
        return erroInterno(req, reply, erro);
      }
    },
  );
}
