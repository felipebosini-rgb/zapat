import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { contarServicosCobrandoOnline, lerEmpresa } from "../../db/configuracao.ts";
import type { ResultadoReabrir } from "../../db/devolucoes-abertas.ts";
import type { ContaPendente, SituacaoConexao } from "../../db/mp-conexoes.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { codigoParaLog } from "../codigo-log.ts";
import { textoDoCorpo } from "../corpo.ts";
import { depoisDeResponder } from "../depois-da-resposta.ts";
import { type ListaDeDevolucoes, secaoDeDevolucoes } from "../devolucoes-da-tela.ts";
import { avisoErro, avisoOk, botao, campoTexto, formulario } from "../formularios.ts";
import { exigirPapel, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaNaoEncontrada } from "../layout.ts";
import { textoDaRenovacaoRecusada } from "../renovacao.ts";
import { entregarPagina } from "../secretaria-comum.ts";
import { conferirSenhaDeNovo } from "../senha-de-novo.ts";
import { empresaEfetiva, type SessaoAtual } from "../sessao.ts";
import { MENSAGEM_LOGIN_BLOQUEADO } from "./acesso.ts";
import { diaLocal, formatarDia, formatarHora } from "./agenda.ts";

/**
 * Conta do Mercado Pago pela web (fatia B2a, PR B, etapa 1). SÓ o dono (`exigirPapel("dono")`): o
 * administrador da Axiordos atuando numa empresa não liga conta, porque isso poria dinheiro dela na
 * nossa (R23). A empresa e a conta vêm SEMPRE da sessão. Sem `pagamento` ligado neste ambiente, todas
 * as rotas dão 404.
 *
 *   GET  /painel/pagamento            a tela: a espera de confirmação, ou a conta ligada, sem conta
 *   POST /painel/pagamento/ligar      página com os requisitos e o link para o Mercado Pago
 *   GET  /painel/pagamento/volta      volta do Mercado Pago: só guarda a conta à espera
 *   POST /painel/pagamento/confirmar  senha de novo, depois liga a conta mostrada
 *   POST /painel/pagamento/descartar  "Não é esta conta": apaga a espera
 *   GET  /painel/pagamento/desligar   página de confirmação, com o aviso dos serviços
 *   POST /painel/pagamento/desligar   desliga a conta
 *   POST /painel/pagamento/devolucoes/:id/tentar  pede nova rodada de uma devolução que falhou (B2a, PR F)
 *
 * A seção "Devoluções" sai abaixo do cartão da conta, em qualquer situação (`devolucoes-da-tela.ts`).
 *
 * Ligar, trocar e desligar mandam o aviso por e-mail depois da resposta (B2a, PR C): o envio não atrasa
 * o 303 e não muda o resultado da troca.
 *
 * O `Location` nunca leva `code`, `state` nem senha. O log leva só códigos fixos.
 */

/** A fachada do pagamento, como o servidor a monta (sem importar `pagamento/`: a rota não alcança o laço). */
type PagamentoOnline = NonNullable<FastifyInstance["painel"]["pagamento"]>;

const TAMANHO_MAX_PARAMETRO = 500;
const TAMANHO_MAX_SENHA = 1024;
const FUSO_PADRAO = "America/Sao_Paulo";

const AVISO_EXPIRADA = "O pedido de ligação expirou. Comece de novo.";

const AVISOS: Readonly<Record<string, string>> = {
  expirada: AVISO_EXPIRADA,
  falhou: "Não conseguimos ligar a conta agora. Tente de novo em instantes.",
  recusada: "A ligação não foi autorizada no Mercado Pago.",
};

const AVISO_ESPERA_VENCIDA =
  "A conta que você estava conferindo não vale mais. Confira a conta abaixo.";
const AVISO_PEDIDO_VENCIDO = "Este pedido não vale mais. Confira a conta e digite a senha de novo.";

/** O aviso só muda o texto quando é um dos códigos da lista; qualquer outro valor é ignorado. */
function avisoDaQuery(valor: unknown): HtmlSeguro | "" {
  // `Object.hasOwn`: `?aviso=constructor` não pode pegar a propriedade herdada do objeto.
  if (typeof valor !== "string" || !Object.hasOwn(AVISOS, valor)) {
    return "";
  }
  const texto = AVISOS[valor];
  return texto === undefined ? "" : avisoErro(texto);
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

/** O que a tela lê, uma leitura depois da outra. */
interface Dados {
  readonly situacao: SituacaoConexao | null;
  readonly espera: ContaPendente | null;
  readonly servicos: number;
  readonly fuso: string;
  readonly devolucoes: ListaDeDevolucoes;
}

/** Aviso de cima depois de pedir a devolução de novo (`?ok=`); qualquer outro valor é ignorado. */
const AVISOS_DA_DEVOLUCAO: Readonly<Record<string, string>> = {
  devolucao: "Pedimos a devolução de novo. Quando ela sair, some desta lista.",
  devolucao_andamento: "Esta devolução já foi pedida. Veja a situação na lista.",
  devolucao_feita: "Esta devolução já foi feita.",
};

/** Para onde vai cada resposta de `tentarDevolucaoDeNovo`: o `?ok=` que a tela mostra. */
const OK_DA_DEVOLUCAO: Readonly<Record<ResultadoReabrir, string>> = {
  reaberta: "devolucao",
  ja_em_andamento: "devolucao_andamento",
  ja_feita: "devolucao_feita",
};

async function lerDados(
  pagamento: PagamentoOnline,
  empresaId: EmpresaId,
  sessao: SessaoAtual,
): Promise<Dados> {
  const situacao = await pagamento.situacao(empresaId);
  const espera = await pagamento.pendencia(empresaId, {
    contaId: sessao.contaId,
    sessaoHash: sessao.tokenHash,
  });
  const servicos = await contarServicosCobrandoOnline(empresaId);
  const empresa = await lerEmpresa(empresaId);
  const devolucoes = await pagamento.devolucoesAbertas(empresaId);
  return {
    situacao,
    espera,
    servicos,
    fuso: empresa?.fusoHorario ?? FUSO_PADRAO,
    devolucoes,
  };
}

/** Nome da conta no meio da frase: "Maria Souza (m***@exemplo.com.br), número 111", ou "de número 111". */
function contaNaFrase(rotulo: string | null, mpUsuario: string): HtmlSeguro {
  return rotulo === null ? html`de número ${mpUsuario}` : html`${rotulo}, número ${mpUsuario}`;
}

/** A frase que compara a conta à espera com a atual (A = atual, B = à espera). */
function fraseDaTroca(atual: SituacaoConexao | null, espera: ContaPendente): HtmlSeguro | "" {
  if (atual === null) {
    return "";
  }
  const mesma = atual.mpUsuario === espera.mpUsuario;
  const a = contaNaFrase(atual.rotulo, atual.mpUsuario);
  const b = contaNaFrase(espera.rotulo, espera.mpUsuario);
  if (atual.estado === "ligada") {
    return mesma
      ? html`<p class="ax-intro">É a mesma conta que já está ligada. Confirme para renovar a ligação.</p>`
      : html`<p class="ax-intro">Hoje os pagamentos vão para a conta ${a}. Depois de confirmar, os novos vão para a conta ${b}. As devoluções de pagamentos já feitos continuam saindo da conta ${a}.</p>`;
  }
  return mesma
    ? html`<p class="ax-intro">É a mesma conta que parou de cobrar. Confirme para ela voltar a cobrar.</p>`
    : html`<p class="ax-intro">A conta ${a} parou de cobrar. Depois de confirmar, os novos pagamentos vão para a conta ${b}.</p>`;
}

function textoDosServicosAoReservar(n: number): string {
  if (n === 0) {
    return "Nenhum serviço cobra ao reservar.";
  }
  return n === 1 ? "1 serviço cobra ao reservar." : `${n} serviços cobram ao reservar.`;
}

/** Com a conta ligada, o serviço deixa de ser marcado ao desligar. Com a conta parada, já não é marcado. */
function textoDosServicosAoDesligar(n: number, estado: SituacaoConexao["estado"]): string {
  if (n === 0) {
    return "Nenhum serviço cobra ao reservar.";
  }
  if (estado !== "ligada") {
    return n === 1
      ? '1 serviço "Paga ao reservar" continua sem ser marcado pelo link e pela secretária até você ligar uma conta ou mudá-lo para "Paga no local".'
      : `${n} serviços "Paga ao reservar" continuam sem ser marcados pelo link e pela secretária até você ligar uma conta ou mudá-los para "Paga no local".`;
  }
  return n === 1
    ? '1 serviço "Paga ao reservar" deixa de ser marcado pelo link e pela secretária até você ligar uma conta ou mudá-lo para "Paga no local".'
    : `${n} serviços "Paga ao reservar" deixam de ser marcados pelo link e pela secretária até você ligar uma conta ou mudá-los para "Paga no local".`;
}

/** Nota de ambiente de teste (só quando a conta ou a espera é do ambiente de teste do MP). */
function notaDeAmbiente(ambiente: string | undefined): HtmlSeguro | "" {
  return ambiente === "teste"
    ? html`<p class="ax-nota">Ambiente de teste do Mercado Pago.</p>`
    : "";
}

const LINK_DESLIGAR = html`<a class="ax-botao linha" href="/painel/pagamento/desligar">Desligar</a>`;

/** Os dois requisitos da conta do MP, antes do link (tela sem conta e página de ligar). */
function requisitosDaLigacao(): HtmlSeguro {
  return html`<p class="ax-intro">Antes de ligar, confira na sua conta do Mercado Pago:</p>
<ul class="pn-historico">
<li>Uma chave Pix cadastrada. Sem ela, o Pix não aparece para o cliente.</li>
<li>A identidade verificada. Sem ela, o Mercado Pago pode não aceitar a ligação.</li>
</ul>`;
}

/** S1. Espera viva: a conta que o MP autorizou, com a senha e as duas opções. */
function cartaoDaEspera(
  d: Dados,
  espera: ContaPendente,
  csrf: string,
  erroSenha: string | undefined,
): HtmlSeguro {
  const frase =
    espera.rotulo === null
      ? html`O Mercado Pago autorizou a conta de número <strong>${espera.mpUsuario}</strong>. Ele não informou o nome. Confira o número no seu perfil do Mercado Pago antes de confirmar.`
      : html`O Mercado Pago autorizou a conta <strong>${espera.rotulo}</strong>, número ${espera.mpUsuario}.`;
  const campoSenha = campoTexto({
    nome: "senha",
    rotulo: "Sua senha",
    tipo: "password",
    autocomplete: "current-password",
    ajuda: "A senha que você usa para entrar aqui, não a do Mercado Pago.",
    ...(erroSenha === undefined ? {} : { erro: erroSenha }),
  });
  return html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Confira a conta</h2>
<p class="ax-intro">${frase}</p>
${fraseDaTroca(d.situacao, espera)}
<p class="ax-intro">Confirme até as ${formatarHora(espera.confirmarAte, d.fuso)}. Depois disso, é preciso começar de novo.</p>
${formulario({
  acao: "/painel/pagamento/confirmar",
  csrf,
  filhos: html`<input type="hidden" name="pedido" value="${espera.pedido}">${campoSenha}${botao("Confirmar esta conta")}`,
})}
${formulario({
  acao: "/painel/pagamento/descartar",
  csrf,
  filhos: html`<input type="hidden" name="pedido" value="${espera.pedido}">${botao("Não é esta conta", "linha")}`,
})}
${notaDeAmbiente(espera.ambiente)}
</div>`;
}

/** Aviso de renovação recusada: o texto é o mesmo do Início (`renovacao.ts`). */
function avisoDeRenovacao(s: SituacaoConexao, fuso: string): HtmlSeguro {
  return avisoErro(
    textoDaRenovacaoRecusada({ expiraEm: s.expiraEm, fuso, agora: new Date(), quem: "dono" }),
  );
}

/** S2. Conta ligada. */
function cartaoDaLigada(d: Dados, s: SituacaoConexao, csrf: string): HtmlSeguro {
  const recusada = s.problema === "renovacao_recusada";
  return html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Conta do Mercado Pago</h2>
<p class="ax-intro">Os pagamentos vão para a conta ${contaNaFrase(s.rotulo, s.mpUsuario)}.</p>
<p class="ax-intro">Ligada desde ${formatarDia(diaLocal(s.ligadaEm, d.fuso))}.</p>
<p class="ax-intro">${textoDosServicosAoReservar(d.servicos)} <a href="/painel/servicos">Ver os serviços</a></p>
${recusada ? avisoDeRenovacao(s, d.fuso) : ""}
${formulario({
  acao: "/painel/pagamento/ligar",
  csrf,
  filhos: botao(recusada ? "Ligar a conta de novo" : "Trocar a conta"),
})}
${LINK_DESLIGAR}
${notaDeAmbiente(s.ambiente)}
</div>`;
}

/** S3. Conta parada: o MP tirou o acesso, e a ligação é refeita. */
function cartaoSemAcesso(s: SituacaoConexao, csrf: string): HtmlSeguro {
  return html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Conta do Mercado Pago</h2>
<div class="ax-aviso erro" role="alert">A conta ${contaNaFrase(s.rotulo, s.mpUsuario)} parou de cobrar. Ligue de novo.</div>
${formulario({ acao: "/painel/pagamento/ligar", csrf, filhos: botao("Ligar a conta de novo") })}
${LINK_DESLIGAR}
${notaDeAmbiente(s.ambiente)}
</div>`;
}

/** S4. Sem conta. */
function cartaoSemConta(csrf: string): HtmlSeguro {
  return html`<div class="ax-cartao">
<h2 class="ax-titulo-secao">Conta do Mercado Pago</h2>
<p class="ax-intro">Nenhuma conta ligada.</p>
${requisitosDaLigacao()}
${formulario({ acao: "/painel/pagamento/ligar", csrf, filhos: botao("Ligar a conta do Mercado Pago") })}
</div>`;
}

/** A primeira situação que casar: espera viva, conta ligada, conta parada, sem conta. */
function cartaoDaTela(d: Dados, csrf: string, erroSenha: string | undefined): HtmlSeguro {
  if (d.espera !== null) {
    return cartaoDaEspera(d, d.espera, csrf, erroSenha);
  }
  if (d.situacao === null) {
    return cartaoSemConta(csrf);
  }
  return d.situacao.estado === "ligada"
    ? cartaoDaLigada(d, d.situacao, csrf)
    : cartaoSemAcesso(d.situacao, csrf);
}

/** Avisos de cima da tela vindos da query (`ok` e `aviso`), conferidos com a situação atual. */
function avisosDaQuery(consulta: Record<string, unknown>, d: Dados): HtmlSeguro | "" {
  const ok =
    consulta.ok === "ligada" && d.situacao?.estado === "ligada"
      ? avisoOk("Conta ligada.")
      : consulta.ok === "desligada" && d.situacao === null
        ? avisoOk("Conta desligada.")
        : "";
  const aviso =
    consulta.aviso === "expirada" && d.espera !== null
      ? avisoErro(AVISO_ESPERA_VENCIDA)
      : avisoDaQuery(consulta.aviso);
  // `Object.hasOwn`, como o `aviso`: `?ok=constructor` não pode casar com a propriedade herdada.
  const devolucao =
    typeof consulta.ok === "string" && Object.hasOwn(AVISOS_DA_DEVOLUCAO, consulta.ok)
      ? avisoOk(AVISOS_DA_DEVOLUCAO[consulta.ok] ?? "")
      : "";
  return html`${ok}${devolucao}${aviso}`;
}

interface OpcoesTela {
  readonly status?: number;
  /** Aviso de cima, decidido com a situação lida de novo. */
  readonly topo?: (d: Dados) => HtmlSeguro | "";
  /** Erro do campo da senha. Sem espera viva, o topo passa a ser o de pedido vencido. */
  readonly erroSenha?: string;
  /** O pedido que a pessoa conferia (do formulário). Se a espera viva é outra, a tela avisa. */
  readonly pedido?: string;
}

/** Lê tudo de novo do banco e entrega a tela no status pedido. */
async function responderTela(
  req: FastifyRequest,
  reply: FastifyReply,
  pagamento: PagamentoOnline,
  o: OpcoesTela,
): Promise<FastifyReply> {
  const sessao = sessaoDaRequisicao(req);
  const d = await lerDados(pagamento, empresaDoDono(req), sessao);
  const topoDoStatus: HtmlSeguro | "" =
    o.erroSenha !== undefined && d.espera === null
      ? avisoErro(AVISO_EXPIRADA)
      : (o.topo?.(d) ?? "");
  // A conta da tela mudou desde a leitura da pessoa: avisa, também com senha errada ou vazia.
  const trocada = o.pedido !== undefined && d.espera !== null && d.espera.pedido !== o.pedido;
  const topo: HtmlSeguro | "" = trocada
    ? html`${topoDoStatus}${avisoErro(AVISO_ESPERA_VENCIDA)}`
    : topoDoStatus;
  return entregarPagina(req, reply, {
    titulo: "Pagamento",
    sobretitulo: "Configuração",
    status: o.status ?? 200,
    conteudo: (csrf) =>
      html`${topo}${cartaoDaTela(d, csrf, o.erroSenha)}${secaoDeDevolucoes(d.devolucoes, d.fuso, csrf)}`,
  });
}

function paginaDesligar(s: SituacaoConexao, servicos: number, csrf: string): HtmlSeguro {
  return html`<div class="ax-cartao">
<p class="ax-intro">Você vai desligar a conta ${contaNaFrase(s.rotulo, s.mpUsuario)}.</p>
<p class="ax-intro">${textoDosServicosAoDesligar(servicos, s.estado)}</p>
${formulario({ acao: "/painel/pagamento/desligar", csrf, filhos: botao("Desligar a conta") })}
</div>
<p class="pn-links"><a href="/painel/pagamento">Voltar</a></p>`;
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
    const consulta = req.query as Record<string, unknown>;
    return responderTela(req, reply, pagamento, { topo: (d) => avisosDaQuery(consulta, d) });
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
${requisitosDaLigacao()}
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
      const resultado = await pagamento.autorizarLigacao(empresaId, {
        contaId: sessao.contaId,
        sessaoHash: sessao.tokenHash,
        estado,
        codigo,
      });
      if (resultado === "autorizada") {
        return reply.redirect("/painel/pagamento", 303);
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

  app.post("/painel/pagamento/confirmar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDoDono(req);
    // 1 e 2 não gastam tentativa de senha.
    const pedido = lerUuid(textoDoCorpo(req.body, "pedido"));
    if (pedido === null) {
      return responderTela(req, reply, pagamento, {
        status: 400,
        topo: (d) => avisoErro(d.espera === null ? AVISO_EXPIRADA : AVISO_PEDIDO_VENCIDO),
      });
    }
    const senha = textoDoCorpo(req.body, "senha");
    if (senha === "") {
      return responderTela(req, reply, pagamento, {
        status: 400,
        erroSenha: "Informe a senha.",
        pedido,
      });
    }
    if (senha.length > TAMANHO_MAX_SENHA) {
      return responderTela(req, reply, pagamento, {
        status: 400,
        erroSenha: "A senha é muito longa.",
        pedido,
      });
    }
    const resultado = await conferirSenhaDeNovo(req.server.painel.plataforma, {
      sessao,
      ip: req.ip,
      senha,
    });
    if (resultado === "bloqueada") {
      return responderTela(req, reply, pagamento, {
        status: 429,
        topo: () => avisoErro(MENSAGEM_LOGIN_BLOQUEADO),
        pedido,
      });
    }
    if (resultado === "errada") {
      return responderTela(req, reply, pagamento, {
        status: 401,
        erroSenha: "Senha incorreta.",
        pedido,
      });
    }
    if (resultado === "encerrada") {
      // A sessão acabou durante a conferência: nada é confirmado, e a pessoa entra de novo.
      return reply.redirect("/entrar", 303);
    }
    try {
      const desfecho = await pagamento.confirmarLigacao(empresaId, {
        contaId: sessao.contaId,
        sessaoHash: sessao.tokenHash,
        pedido,
      });
      if (desfecho === "ligada") {
        depoisDeResponder(req, reply, async () => {
          await req.server.painel.avisos.enviarDaEmpresa(empresaId);
        });
      }
      return reply.redirect(
        desfecho === "expirada"
          ? "/painel/pagamento?aviso=expirada"
          : "/painel/pagamento?ok=ligada",
        303,
      );
    } catch (erro) {
      // Só o código (ver `codigoParaLog`): a mensagem do erro pode trazer dado do banco.
      req.log.error({ codigo: codigoParaLog(erro) }, "confirmação da conta falhou");
      return reply.redirect("/painel/pagamento?aviso=falhou", 303);
    }
  });

  app.post("/painel/pagamento/descartar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    const pedido = lerUuid(textoDoCorpo(req.body, "pedido"));
    if (pedido !== null) {
      await pagamento.descartarLigacao(empresaDoDono(req), {
        contaId: sessao.contaId,
        sessaoHash: sessao.tokenHash,
        pedido,
      });
    }
    // Sem aviso: a tela mostra a situação atual, seja qual for o resultado.
    return reply.redirect("/painel/pagamento", 303);
  });

  app.get("/painel/pagamento/desligar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const empresaId = empresaDoDono(req);
    const situacao = await pagamento.situacao(empresaId);
    if (situacao === null) {
      return reply.redirect("/painel/pagamento", 303);
    }
    const servicos = await contarServicosCobrandoOnline(empresaId);
    return entregarPagina(req, reply, {
      titulo: "Desligar a conta",
      sobretitulo: "Configuração",
      conteudo: (csrf) => paginaDesligar(situacao, servicos, csrf),
    });
  });

  app.post("/painel/pagamento/devolucoes/:id/tentar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    const { id } = req.params as { id?: unknown };
    // Só o dono desta empresa: a rota usa a empresa e a conta da sessão; outra empresa dá 404.
    const resultado = await pagamento.tentarDevolucaoDeNovo(
      empresaDoDono(req),
      sessao.contaId,
      typeof id === "string" ? id : "",
    );
    if (resultado === null) {
      return reply.code(404).type("text/html; charset=utf-8").send(paginaNaoEncontrada());
    }
    return reply.redirect(`/painel/pagamento?ok=${OK_DA_DEVOLUCAO[resultado]}`, 303);
  });

  app.post("/painel/pagamento/desligar", guarda, async (req, reply) => {
    const pagamento = req.server.painel.pagamento;
    if (pagamento === null) {
      return reply.code(404).send();
    }
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDoDono(req);
    if (await pagamento.desligar(empresaId, sessao.contaId)) {
      depoisDeResponder(req, reply, async () => {
        await req.server.painel.avisos.enviarDaEmpresa(empresaId);
      });
    }
    return reply.redirect("/painel/pagamento?ok=desligada", 303);
  });
}
