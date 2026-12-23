import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SituacaoConexao } from "../../db/mp-conexoes.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { codigoParaLog } from "../codigo-log.ts";
import { avisoErro, avisoOk, botao, formulario } from "../formularios.ts";
import { exigirPapel, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaNaoEncontrada } from "../layout.ts";
import { entregarPagina } from "../secretaria-comum.ts";
import { empresaEfetiva } from "../sessao.ts";

/**
 * Ligar a conta do Mercado Pago (fatia B1, PR B, etapa 3b). Página mínima, fora do menu: a tela de
 * verdade é da B2. SÓ o dono (`exigirPapel("dono")`): o administrador da Axiordos atuando numa empresa
 * não liga conta, porque isso poria dinheiro dela na nossa (R23). A empresa e a conta vêm SEMPRE da
 * sessão. Sem `pagamento` ligado neste ambiente, todas as rotas dão 404.
 *
 *   GET  /painel/pagamento          situação da conta e os botões
 *   POST /painel/pagamento/ligar    página com o link para o Mercado Pago (sem redirecionamento)
 *   GET  /painel/pagamento/volta    volta do Mercado Pago: troca o código e manda de volta com um aviso
 *   POST /painel/pagamento/desligar desliga a conta
 *
 * O `Location` nunca leva `code` nem `state`. O log leva só códigos fixos.
 */

const TAMANHO_MAX_PARAMETRO = 500;

const AVISOS: Readonly<Record<string, string>> = {
  expirada: "O pedido de ligação expirou. Comece de novo.",
  falhou: "Não conseguimos ligar a conta agora. Tente de novo em instantes.",
  recusada: "A ligação não foi autorizada no Mercado Pago.",
};

/** O aviso só muda o texto quando é um dos códigos da lista; qualquer outro valor é ignorado. */
function avisoDaQuery(valor: unknown): HtmlSeguro | "" {
  if (typeof valor !== "string") {
    return "";
  }
  const texto = AVISOS[valor];
  return texto === undefined ? "" : avisoErro(texto);
}

function situacaoDaConta(situacao: SituacaoConexao | null): string {
  if (situacao === null) {
    return "Nenhuma conta ligada";
  }
  return situacao.estado === "ligada"
    ? `Conta ${situacao.mpUsuario} ligada`
    : `A conta ${situacao.mpUsuario} perdeu o acesso. Ligue de novo.`;
}

/** Um parâmetro da volta: texto de 1 a 500 letras. Ausente, repetido (lista) ou longo: `null`. */
function parametroUnico(valor: unknown): string | null {
  return typeof valor === "string" && valor.length > 0 && valor.length <= TAMANHO_MAX_PARAMETRO
    ? valor
    : null;
}

function empresaDoDono(req: FastifyRequest): EmpresaId {
  const empresaId = empresaEfetiva(sessaoDaRequisicao(req));
  if (empresaId === null) {
    // O guarda do dono garante a empresa; sem ela é um erro de programação (falha fechada).
    throw new Error("pagamento sem empresa na sessão do dono");
  }
  return empresaId;
}

export function registrarPagamento(app: FastifyInstance): void {
  /** Sem pagamento ligado neste ambiente, a página não existe: 404 para qualquer pessoa. */
  async function semPagamento(req: FastifyRequest, reply: FastifyReply) {
    if (req.server.painel.pagamento === null) {
      return reply.code(404).type("text/html; charset=utf-8").send(paginaNaoEncontrada());
    }
  }
  const guarda = { preHandler: [semPagamento, exigirPapel("dono")] };

  app.get("/painel/pagamento", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const empresaId = empresaDoDono(req);
    const situacao = await pagamento.situacao(empresaId);
    const consulta = req.query as Record<string, unknown>;
    const ok =
      consulta.ok === "ligada"
        ? avisoOk("Conta ligada.")
        : consulta.ok === "desligada"
          ? avisoOk("Conta desligada.")
          : "";
    const ambiente =
      situacao === null
        ? ""
        : situacao.ambiente === "teste"
          ? html`<p class="ax-nota">Ambiente de teste do Mercado Pago.</p>`
          : "";
    return entregarPagina(req, reply, {
      titulo: "Pagamento",
      sobretitulo: "Configuração",
      conteudo: (csrf) => html`${ok}${avisoDaQuery(consulta.aviso)}
<div class="ax-cartao">
<h2 class="ax-titulo-secao">Conta do Mercado Pago</h2>
<p class="ax-intro">${situacaoDaConta(situacao)}</p>
${ambiente}
${formulario({
  acao: "/painel/pagamento/ligar",
  csrf,
  filhos: botao(situacao === null ? "Ligar a conta do Mercado Pago" : "Trocar ou ligar de novo"),
})}
${
  situacao === null
    ? ""
    : formulario({
        acao: "/painel/pagamento/desligar",
        csrf,
        filhos: botao("Desligar", "linha"),
      })
}
</div>`,
    });
  });

  app.post("/painel/pagamento/ligar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDoDono(req);
    const { url } = await pagamento.iniciarLigacao(empresaId, {
      contaId: sessao.contaId,
      sessaoHash: sessao.tokenHash,
    });
    // Página com um link, e não redirecionamento: a política `form-action 'self'` barraria um
    // formulário que termina em outro site, e o link comum não depende dela.
    return entregarPagina(req, reply, {
      titulo: "Ligar a conta",
      sobretitulo: "Configuração",
      conteudo: () => html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Ligar a conta do Mercado Pago</h2>
<p class="ax-intro">Você vai para o site do Mercado Pago para autorizar a ligação. Depois volta para cá.</p>
<p class="pn-links"><a class="ax-botao" href="${url}" rel="noreferrer">Continuar no Mercado Pago</a></p>
</div>
<p class="pn-links"><a href="/painel/pagamento">Voltar</a></p>`,
    });
  });

  app.get("/painel/pagamento/volta", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const consulta = req.query as Record<string, unknown>;
    // O MP devolve `error` quando a pessoa recusou: não há código para trocar.
    if (consulta.error !== undefined) {
      return reply.redirect("/painel/pagamento?aviso=recusada", 303);
    }
    const estado = parametroUnico(consulta.state);
    const codigo = parametroUnico(consulta.code);
    if (estado === null || codigo === null) {
      return reply.redirect("/painel/pagamento?aviso=expirada", 303);
    }
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDoDono(req);
    try {
      const resultado = await pagamento.concluirLigacao(empresaId, {
        contaId: sessao.contaId,
        sessaoHash: sessao.tokenHash,
        estado,
        codigo,
      });
      if (resultado === "ligada") {
        return reply.redirect("/painel/pagamento?ok=ligada", 303);
      }
      return reply.redirect(
        resultado === "expirada"
          ? "/painel/pagamento?aviso=expirada"
          : "/painel/pagamento?aviso=falhou",
        303,
      );
    } catch (erro) {
      // Só o código (ver `codigoParaLog`): a mensagem do erro pode trazer dado do MP ou do banco.
      req.log.error({ codigo: codigoParaLog(erro) }, "volta do Mercado Pago falhou");
      return reply.redirect("/painel/pagamento?aviso=falhou", 303);
    }
  });

  app.post("/painel/pagamento/desligar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    await pagamento.desligar(empresaDoDono(req), sessao.contaId);
    return reply.redirect("/painel/pagamento?ok=desligada", 303);
  });
}
