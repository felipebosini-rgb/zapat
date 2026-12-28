import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  alterarServico,
  criarServico,
  type DadosServico,
  definirServicoAtivo,
  lerEmpresa,
  lerHorarios,
  lerServico,
  listarServicos,
  type PedidoDeCobranca,
  type RecusaDeCobranca,
  type Semana,
  type Servico,
  salvarEmpresa,
  substituirHorarios,
} from "../../db/configuracao.ts";
import {
  centavosParaCampo,
  formatarReais,
  lerPreco,
  PRECO_MAXIMO_CENTAVOS,
} from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import { FUSOS } from "../../dominio/fusos.ts";
import {
  DIAS_NA_TELA,
  type DiaSemana,
  haSobreposicao,
  INTERVALOS_POR_DIA,
  type Intervalo,
  NOMES_DIAS,
  validarIntervalo,
} from "../../dominio/horarios.ts";
import type { TipoPreco } from "../../dominio/orcamentos.ts";
import type { AmbienteMp } from "../../dominio/pagamento.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { type Erros, errosDeCampo, temCaractereDeControle, textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  botoesDeOpcao,
  campoAreaTexto,
  campoSelecao,
  campoTexto,
  formulario,
} from "../formularios.ts";
import {
  empresaDaConfiguracao,
  exigirConfigurador,
  negocioDaRequisicao,
  sessaoDaRequisicao,
  temaDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";

/** Mensagens de sucesso, escolhidas por chave fixa (a URL nunca carrega texto livre). */
const SUCESSOS = {
  empresa: "Os dados da empresa foram salvos.",
  servico_criado: "Serviço criado.",
  servico_salvo: "Serviço salvo.",
  servico_salvo_sem_cobranca:
    "Serviço salvo. A cobrança online deste serviço foi desligada, porque ela só funciona com preço fixo acima de zero.",
  servico_desativado: "Serviço desativado. Ele não será mais oferecido, mas continua guardado.",
  servico_reativado: "Serviço reativado.",
  horarios: "Os horários foram salvos.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

const texto = (mensagem: string) => z.string({ error: mensagem });
const SO_TEXTO = "Use só letras, números e pontuação.";

const DURACAO_MIN = 5;
const DURACAO_MAX = 720;

type Valores = Record<string, string>;

const esquemaEmpresa = z.object({
  nome: texto("Informe o nome do negócio.")
    .trim()
    .min(1, "Informe o nome do negócio.")
    .max(200, "Use no máximo 200 letras.")
    .refine((v) => !temCaractereDeControle(v), SO_TEXTO),
  endereco: texto("Confira o endereço.")
    .trim()
    .max(300, "Use no máximo 300 letras.")
    .refine((v) => !temCaractereDeControle(v), SO_TEXTO),
  fuso: texto("Escolha um fuso horário da lista.").min(1, "Escolha um fuso horário da lista."),
});

const esquemaServico = z.object({
  nome: texto("Informe o nome do serviço.")
    .trim()
    .min(1, "Informe o nome do serviço.")
    .max(120, "Use no máximo 120 letras.")
    .refine((v) => !temCaractereDeControle(v), SO_TEXTO),
  descricao: texto("Confira a descrição.")
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(
      z
        .string()
        .max(500, "Use no máximo 500 letras.")
        .refine((v) => !temCaractereDeControle(v, true), SO_TEXTO),
    ),
});

function valoresDoCorpo(corpo: unknown): Valores {
  return {
    nome: textoDoCorpo(corpo, "nome"),
    descricao: textoDoCorpo(corpo, "descricao"),
    duracao: textoDoCorpo(corpo, "duracao"),
    preco: textoDoCorpo(corpo, "preco"),
    pagamento: textoDoCorpo(corpo, "pagamento"),
  };
}

/**
 * Valida o formulário de serviço. Duração em minutos inteiros e preço em centavos inteiros (R13).
 * `pagamento` ausente não envia pedido (o servidor mantém o que está gravado); com `local` ou
 * `reserva`, o pedido leva a conta do ambiente. Outro valor é recusado no campo.
 *
 * `pagamento_visto` é a forma que a página mostrava (campo oculto, só onde há escolha). Se a
 * escolha é igual a ela, ninguém mudou nada: não há pedido, e o servidor mantém o gravado. Sem o
 * campo, ou com valor fora de `local`/`reserva`, a escolha vale como pedido (formulário antigo).
 * `mudada` é a escolha que conta para a página que volta com erro (ver `comEscolha`).
 */
function validarServico(
  corpo: unknown,
  ambiente: AmbienteMp | null,
):
  | {
      ok: true;
      dados: DadosServico;
      pedido: PedidoDeCobranca | undefined;
      mudada: Pagamento | undefined;
    }
  | { ok: false; valores: Valores; erros: Erros; mudada: Pagamento | undefined } {
  const valores = valoresDoCorpo(corpo);
  const pagamento = valores.pagamento ?? "";
  const base = esquemaServico.safeParse(valores);
  const erros: Erros = base.success ? {} : errosDeCampo(base.error);

  let duracaoMin = 0;
  const duracaoTexto = valores.duracao?.trim() ?? "";
  if (!/^\d{1,4}$/.test(duracaoTexto)) {
    erros.duracao = "Informe a duração em minutos, só com números. Exemplo: 45.";
  } else {
    duracaoMin = Number(duracaoTexto);
    if (duracaoMin < DURACAO_MIN || duracaoMin > DURACAO_MAX) {
      erros.duracao = `A duração deve ficar entre ${DURACAO_MIN} e ${DURACAO_MAX} minutos.`;
    }
  }

  let precoCentavos = 0;
  const preco = lerPreco(valores.preco ?? "");
  if (preco.ok) {
    precoCentavos = preco.centavos;
  } else {
    erros.preco = {
      vazio: "Informe o preço. Se o serviço for de graça, escreva 0.",
      formato: "Escreva o preço em reais, com vírgula e no máximo 2 casas. Exemplo: 90,50.",
      negativo: "O preço não pode ser negativo.",
      grande: `O preço é alto demais. O máximo é ${formatarReais(PRECO_MAXIMO_CENTAVOS)}.`,
    }[preco.motivo];
  }

  if (pagamento !== "" && !ehPagamento(pagamento)) {
    erros.pagamento = "Escolha uma das opções.";
  }

  const digitado = ehPagamento(pagamento) ? pagamento : undefined;
  const visto = textoDoCorpo(corpo, "pagamento_visto");
  const mudada =
    digitado !== undefined && !(ehPagamento(visto) && visto === digitado) ? digitado : undefined;

  if (!base.success || Object.keys(erros).length > 0) {
    return { ok: false, valores, erros, mudada };
  }
  return {
    ok: true,
    dados: {
      nome: base.data.nome,
      descricao: base.data.descricao === "" ? null : base.data.descricao,
      duracaoMin,
      precoCentavos,
    },
    mudada,
    pedido: mudada === undefined ? undefined : { cobrar: mudada === "reserva", ambiente },
  };
}

/** Forma de pagamento escolhida no formulário: `reserva` = cobrar ao reservar. */
type Pagamento = "local" | "reserva";
const ehPagamento = (v: string): v is Pagamento => v === "local" || v === "reserva";

/**
 * O que a tela mostra da conta do Mercado Pago: nenhuma neste ambiente, parada, ligada, ou
 * `desconhecida` quando a leitura falha (a tela não mostra escolha no lugar de uma conta que não se vê).
 */
type ContaDaTela = "sem_pagamento" | "parada" | "ligada" | "desconhecida";
type PapelDaTela = "dono" | "administrador";

/**
 * Situação da conta para a tela. `parada` vale também para conta de outro ambiente ou sem acesso.
 * Se a leitura falha, o erro não sai daqui: o log leva só o tipo, e a tela segue sem escolha.
 */
async function contaDaTela(req: FastifyRequest, empresaId: EmpresaId): Promise<ContaDaTela> {
  const pagamento = req.server.painel.pagamento;
  if (pagamento === null) {
    return "sem_pagamento";
  }
  try {
    const situacao = await pagamento.situacao(empresaId);
    return situacao?.estado === "ligada" ? "ligada" : "parada";
  } catch (erro) {
    const nome = (erro as { name?: unknown }).name;
    req.log.warn(
      { tipo: typeof nome === "string" ? nome : "Error" },
      "conta do Mercado Pago indisponível",
    );
    return "desconhecida";
  }
}

function papelDaTela(req: FastifyRequest): PapelDaTela {
  return sessaoDaRequisicao(req).papel === "admin_axiordos" ? "administrador" : "dono";
}

/** Ambiente da conta deste servidor. `null` sem pagamento: a passagem para cobrar vira `sem_conta`. */
function ambienteDaTela(req: FastifyRequest): AmbienteMp | null {
  return req.server.painel.pagamento?.ambiente ?? null;
}

/** O que o grupo precisa do serviço: o gravado (no serviço novo, o padrão: não cobra, preço fixo, ativo). */
interface ServicoDaTela {
  readonly cobra: boolean;
  readonly tipoPreco: TipoPreco;
  readonly ativo: boolean;
}

const SERVICO_NOVO: ServicoDaTela = { cobra: false, tipoPreco: "fixo", ativo: true };

function servicoDaTela(s: Servico): ServicoDaTela {
  return { cobra: s.cobrarOnline, tipoPreco: s.tipoPreco, ativo: s.ativo };
}

type CtxServico = Pick<GrupoPagamento, "cobra" | "tipoPreco" | "ativo" | "conta" | "papel">;

async function contextoDoServico(
  req: FastifyRequest,
  empresaId: EmpresaId,
  s: ServicoDaTela,
): Promise<CtxServico> {
  return { ...s, conta: await contaDaTela(req, empresaId), papel: papelDaTela(req) };
}

/** Texto e status de cada recusa do servidor. O `never` obriga a tratar um motivo novo. */
function recusaDaCobranca(motivo: RecusaDeCobranca): { status: 400 | 409; texto: string } {
  switch (motivo) {
    case "sem_conta":
      return {
        status: 409,
        texto:
          "Para cobrar ao reservar, a conta do Mercado Pago precisa estar ligada. O serviço não foi salvo.",
      };
    case "preco_nao_fixo":
      return {
        status: 409,
        texto: "Só serviço de preço fixo cobra ao reservar. O serviço não foi salvo.",
      };
    case "preco_zero":
      return {
        status: 400,
        texto:
          "Para cobrar ao reservar, o preço precisa ser maior que zero. O serviço não foi salvo.",
      };
    default: {
      const _exaustivo: never = motivo;
      return _exaustivo;
    }
  }
}

/**
 * Nota da conta parada, para quem cobra (N1). Serviço desativado não é marcado nem com a conta
 * ligada se não for reativado, então a nota diz isso (sem falsa promessa). Sem a tela Pagamento no
 * ambiente, a nota diz "a conta ser ligada" para quem for. Quem não é o dono recebe o recado de que
 * o dono precisa agir.
 */
function notaContaParada(
  conta: "sem_pagamento" | "parada",
  papel: PapelDaTela,
  ativo: boolean,
): string {
  if (!ativo) {
    return "A conta do Mercado Pago está parada. Se você reativar este serviço, ele só será marcado pelo link e pela secretária com a conta ligada.";
  }
  const inicio =
    "A conta do Mercado Pago está parada. Este serviço não está sendo marcado pelo link nem pela secretária até ";
  if (conta === "sem_pagamento") {
    return `${inicio}a conta ser ligada.`;
  }
  return papel === "administrador"
    ? `${inicio}o dono ligar a conta.`
    : `${inicio}você ligar a conta em Pagamento.`;
}

/** Nota da conta desligada, para quem não cobra ainda (N2). */
function notaParaLigarConta(papel: PapelDaTela): string {
  return papel === "administrador"
    ? "Para cobrar ao reservar, o dono precisa ligar a conta do Mercado Pago."
    : "Para cobrar ao reservar, ligue a conta do Mercado Pago em Pagamento.";
}

/**
 * Grupo sem campo: a escolha não existe nesta situação, e o formulário não envia nada (o servidor
 * mantém). Mostra o que está gravado. Não há campo que o leitor de tela anuncie, então o erro tem
 * `role="alert"` e o `fieldset` liga a ele e à ajuda (na ordem erro, ajuda).
 */
function grupoSemCampo(
  gravado: string,
  ajuda: string | undefined,
  erro: string | undefined,
): HtmlSeguro {
  const descricao = [erro ? "erro-pagamento" : "", ajuda ? "ajuda-pagamento" : ""]
    .filter(Boolean)
    .join(" ");
  return html`<fieldset class="pn-grupo"${descricao ? html` aria-describedby="${descricao}"` : ""}><legend>Como o cliente paga</legend><p>${gravado}</p>${ajuda ? html`<span class="pn-ajuda" id="ajuda-pagamento">${ajuda}</span>` : ""}${erro ? html`<span class="pn-erro-campo" id="erro-pagamento" role="alert">${erro}</span>` : ""}</fieldset>`;
}

/**
 * Campo oculto com a forma que a página mostra (`reserva` se cobra, senão `local`). O `POST` o leva
 * de volta, e o servidor só aceita a escolha como mudança se ela for diferente disso.
 */
function campoVisto(cobra: boolean): HtmlSeguro {
  return html`<input type="hidden" name="pagamento_visto" value="${cobra ? "reserva" : "local"}">`;
}

interface GrupoPagamento {
  readonly cobra: boolean;
  readonly tipoPreco: TipoPreco;
  readonly ativo: boolean;
  readonly conta: ContaDaTela;
  readonly papel: PapelDaTela;
  readonly digitado: Pagamento | undefined;
  readonly erro: string | undefined;
}

/**
 * Grupo "Como o cliente paga": a primeira linha que casar (B2a, PR D). `cobra`, `tipoPreco` e
 * `ativo` vêm do serviço gravado (serviço novo: não cobra, preço fixo, ativo).
 */
function grupoDoPagamento(g: GrupoPagamento): HtmlSeguro | "" {
  const rotulo = "Como o cliente paga";
  const opcoes = [
    { valor: "local", texto: "Paga no local" },
    { valor: "reserva", texto: "Paga ao reservar" },
  ];
  const erro = g.erro === undefined ? {} : { erro: g.erro };
  const gravado = g.cobra ? "Paga ao reservar" : "Paga no local";

  // G2 e G3: sem nenhuma conta neste ambiente e sem cobrança, a página de Pagamento não existe; sem
  // erro, não há grupo.
  if (g.conta === "sem_pagamento" && !g.cobra) {
    return g.erro === undefined ? "" : grupoSemCampo(gravado, undefined, g.erro);
  }
  // Conta que não se consegue ler agora: mostra o gravado e não oferece escolha, para não mudar a
  // cobrança sem saber a conta. Vem antes do G1, que também depende da conta.
  if (g.conta === "desconhecida") {
    return grupoSemCampo(
      gravado,
      "Não conseguimos ver a conta do Mercado Pago agora. Para mudar esta escolha, tente de novo em instantes.",
      g.erro,
    );
  }
  // G1: o serviço já cobra. As duas opções sempre; a conta parada, ou o serviço desativado, vai na ajuda.
  if (g.cobra) {
    return html`${botoesDeOpcao({
      nome: "pagamento",
      rotulo,
      opcoes,
      selecionado: g.digitado ?? "reserva",
      ...erro,
      ...(g.conta === "ligada" ? {} : { ajuda: notaContaParada(g.conta, g.papel, g.ativo) }),
    })}${campoVisto(true)}`;
  }
  // G4: só preço fixo cobra ao reservar. A forma do preço muda em Orçamentos, não aqui.
  if (g.tipoPreco !== "fixo") {
    return grupoSemCampo(
      gravado,
      "Só serviço de preço fixo cobra ao reservar. Para mudar a forma do preço, abra Orçamentos.",
      g.erro,
    );
  }
  // G5: a conta existe, mas está parada. Sem escolha, para não marcar de graça sem aviso.
  if (g.conta === "parada") {
    return grupoSemCampo(gravado, notaParaLigarConta(g.papel), g.erro);
  }
  // G6: conta ligada e preço fixo: pode escolher. Com preço zero e `reserva`, o servidor recusa (400).
  return html`${botoesDeOpcao({
    nome: "pagamento",
    rotulo,
    opcoes,
    selecionado: g.digitado ?? "local",
    ajuda: "Só funciona com preço acima de zero.",
    ...erro,
  })}${campoVisto(false)}`;
}

/**
 * Valores da página que volta depois de uma recusa ou de um erro. A escolha só fica se foi mudança
 * de verdade (`mudada`, de `validarServico`). Sem ela, `pagamento` vai vazio e a página mostra a
 * situação relida do banco. Assim o segundo "Salvar" não desliga uma cobrança que ninguém escolheu.
 */
function comEscolha(valores: Valores, mudada: Pagamento | undefined): Valores {
  return { ...valores, pagamento: mudada ?? "" };
}

function opcoesDeFuso(atual: string): readonly { valor: string; texto: string }[] {
  return FUSOS.some((f) => f.valor === atual) ? FUSOS : [...FUSOS, { valor: atual, texto: atual }];
}

function naoEncontrado(reply: FastifyReply, assunto: "serviço" | "empresa"): FastifyReply {
  return reply
    .code(404)
    .type("text/html; charset=utf-8")
    .send(
      paginaErro(
        404,
        assunto === "serviço" ? "Serviço não encontrado" : "Empresa não encontrada",
        assunto === "serviço"
          ? "Este serviço não foi encontrado na sua empresa."
          : "Esta empresa não foi encontrada.",
      ),
    );
}

/**
 * Configuração da empresa pelo painel: dados da empresa, serviços e horários de funcionamento.
 * Todas as rotas passam por `exigirConfigurador` (dono ou administrador atuando; funcionário 403).
 * A empresa vem SEMPRE da sessão (`empresaDaConfiguracao`): nada na URL nem no corpo a escolhe.
 */
export function registrarConfiguracao(app: FastifyInstance): void {
  const { config } = app.painel;
  const guarda = { preHandler: exigirConfigurador };

  interface Pagina {
    readonly status?: number;
    readonly titulo: string;
    readonly sobretitulo?: string;
    readonly largura?: "estreita" | "larga";
    readonly conteudo: (csrf: string) => HtmlSeguro;
  }

  function entregar(req: FastifyRequest, reply: FastifyReply, p: Pagina): FastifyReply {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    return reply
      .code(p.status ?? 200)
      .type("text/html; charset=utf-8")
      .send(
        renderizarPagina({
          tema: temaDaRequisicao(req),
          negocio: negocioDaRequisicao(req),
          titulo: p.titulo,
          sobretitulo: p.sobretitulo ?? "Configuração",
          area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
          nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
          sair: { csrf },
          conteudo: p.conteudo(csrf),
          ...(p.largura ? { largura: p.largura } : {}),
        }),
      );
  }

  const aviso = (chave: ChaveSucesso | null, erroGeral?: string): HtmlSeguro =>
    html`${erroGeral ? avisoErro(erroGeral) : ""}${chave ? avisoOk(SUCESSOS[chave]) : ""}`;

  // -------------------------------------------------------------------------------------------
  // Empresa
  // -------------------------------------------------------------------------------------------

  function paginaEmpresa(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      status?: number;
      sucesso?: ChaveSucesso;
      erroGeral?: string;
      valores: Valores;
      erros?: Erros;
      fusoAtual: string;
    },
  ): FastifyReply {
    const erros = e.erros ?? {};
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Dados da empresa",
      conteudo: (csrf) => html`<div class="ax-cartao">
${aviso(e.sucesso ?? null, e.erroGeral)}
${formulario({
  acao: "/painel/empresa",
  csrf,
  filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do negócio", valor: e.valores.nome ?? "", ...(erros.nome ? { erro: erros.nome } : {}), maximo: 200, autocomplete: "off", ajuda: "É como o seu negócio aparece para os clientes." })}
${campoTexto({ nome: "endereco", rotulo: "Endereço (se quiser informar)", valor: e.valores.endereco ?? "", ...(erros.endereco ? { erro: erros.endereco } : {}), obrigatorio: false, maximo: 300, autocomplete: "off", ajuda: "Rua, número e bairro. Pode deixar em branco." })}
${campoSelecao({ nome: "fuso", rotulo: "Fuso horário", opcoes: opcoesDeFuso(e.fusoAtual), selecionado: e.valores.fuso ?? e.fusoAtual, ...(erros.fuso ? { erro: erros.fuso } : {}), ajuda: "Os horários da empresa seguem este fuso." })}
${botao("Salvar")}`,
})}
</div>`,
    });
  }

  app.get<{ Querystring: { ok?: unknown } }>("/painel/empresa", guarda, async (req, reply) => {
    const dados = await lerEmpresa(empresaDaConfiguracao(req));
    if (dados === null) {
      return naoEncontrado(reply, "empresa");
    }
    return paginaEmpresa(req, reply, {
      ...(ehChaveSucesso(req.query.ok) ? { sucesso: req.query.ok } : {}),
      valores: { nome: dados.nome, endereco: dados.endereco ?? "", fuso: dados.fusoHorario },
      fusoAtual: dados.fusoHorario,
    });
  });

  app.post("/painel/empresa", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const atorId = sessaoDaRequisicao(req).contaId;
    const valores: Valores = {
      nome: textoDoCorpo(req.body, "nome"),
      endereco: textoDoCorpo(req.body, "endereco"),
      fuso: textoDoCorpo(req.body, "fuso"),
    };
    const atual = await lerEmpresa(empresaId);
    if (atual === null) {
      return naoEncontrado(reply, "empresa");
    }
    const corpo = esquemaEmpresa.safeParse(valores);
    if (!corpo.success) {
      return paginaEmpresa(req, reply, {
        status: 400,
        valores,
        erros: errosDeCampo(corpo.error),
        fusoAtual: atual.fusoHorario,
      });
    }
    const resultado = await salvarEmpresa(empresaId, atorId, {
      nome: corpo.data.nome,
      endereco: corpo.data.endereco === "" ? null : corpo.data.endereco,
      fusoHorario: corpo.data.fuso,
    });
    switch (resultado) {
      case "ok":
        return reply.redirect("/painel/empresa?ok=empresa", 303);
      case "inexistente":
        return naoEncontrado(reply, "empresa");
      case "fuso_invalido":
        return paginaEmpresa(req, reply, {
          status: 400,
          valores,
          erros: { fuso: "Escolha um fuso horário da lista." },
          fusoAtual: atual.fusoHorario,
        });
      case "fuso_com_agendamentos":
        return paginaEmpresa(req, reply, {
          status: 409,
          valores,
          erros: {
            fuso: "Há agendamentos marcados para frente. Remarque ou cancele antes de trocar o fuso horário.",
          },
          fusoAtual: atual.fusoHorario,
        });
      default: {
        const _exaustivo: never = resultado;
        return _exaustivo;
      }
    }
  });

  // -------------------------------------------------------------------------------------------
  // Serviços
  // -------------------------------------------------------------------------------------------

  function formularioServico(
    csrf: string,
    acao: string,
    valores: Valores,
    erros: Erros,
    textoBotao: string,
    ctx: CtxServico,
  ): HtmlSeguro {
    const escolhido = valores.pagamento ?? "";
    return formulario({
      acao,
      csrf,
      filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do serviço", valor: valores.nome ?? "", ...(erros.nome ? { erro: erros.nome } : {}), maximo: 120, autocomplete: "off", ajuda: "Exemplo: Corte feminino." })}
${campoAreaTexto({ nome: "descricao", rotulo: "Descrição (se quiser)", valor: valores.descricao ?? "", ...(erros.descricao ? { erro: erros.descricao } : {}), maximo: 500, ajuda: "Uma frase que ajude o cliente a entender o serviço." })}
${campoTexto({ nome: "duracao", rotulo: "Duração em minutos", valor: valores.duracao ?? "", ...(erros.duracao ? { erro: erros.duracao } : {}), numerico: true, modo: "numeric", maximo: 4, autocomplete: "off", ajuda: `De ${DURACAO_MIN} a ${DURACAO_MAX} minutos. Exemplo: 45.` })}
${campoTexto({ nome: "preco", rotulo: "Preço em reais", valor: valores.preco ?? "", ...(erros.preco ? { erro: erros.preco } : {}), numerico: true, modo: "decimal", maximo: 20, autocomplete: "off", ajuda: "Escreva com vírgula. Exemplo: 90,50. Para serviço de graça, escreva 0." })}
${grupoDoPagamento({ ...ctx, digitado: ehPagamento(escolhido) ? escolhido : undefined, erro: erros.pagamento })}
${botao(textoBotao)}`,
    });
  }

  app.get<{ Querystring: { ok?: unknown } }>("/painel/servicos", guarda, async (req, reply) => {
    const servicos = await listarServicos(empresaDaConfiguracao(req));
    const sucesso = ehChaveSucesso(req.query.ok) ? req.query.ok : null;
    // A coluna aparece com a tela Pagamento neste ambiente ou com algum serviço que cobra. A lista não lê a conta.
    const mostrarPagamento =
      req.server.painel.pagamento !== null || servicos.some((s) => s.cobrarOnline);
    return entregar(req, reply, {
      titulo: "Serviços",
      largura: "larga",
      conteudo: (csrf) => html`${aviso(sucesso)}
<section class="ax-cartao">
<p class="pn-links"><a class="ax-botao" href="/painel/servicos/novo">Novo serviço</a></p>
${
  servicos.length === 0
    ? html`<p class="ax-nota">Você ainda não cadastrou nenhum serviço. Use o botão acima para começar.</p>`
    : html`<table class="ax-tabela cartoes">
<thead><tr><th scope="col">Serviço</th><th scope="col" class="num">Duração</th><th scope="col" class="num">Preço</th>${mostrarPagamento ? html`<th scope="col">Pagamento</th>` : ""}<th scope="col">Situação</th><th scope="col"><span class="ax-oculto">Ações</span></th></tr></thead>
<tbody>
${servicos.map((s) => linhaServico(s, csrf, mostrarPagamento))}
</tbody></table>`
}
</section>`,
    });
  });

  // Serviço novo: não cobra e tem preço fixo (o padrão da coluna).
  app.get("/painel/servicos/novo", guarda, async (req, reply) => {
    const ctx = await contextoDoServico(req, empresaDaConfiguracao(req), SERVICO_NOVO);
    return entregar(req, reply, {
      titulo: "Novo serviço",
      conteudo: (csrf) =>
        html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", { duracao: "30" }, {}, "Criar serviço", ctx)}</div>`,
    });
  });

  app.post("/painel/servicos/novo", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const atorId = sessaoDaRequisicao(req).contaId;
    const v = validarServico(req.body, ambienteDaTela(req));
    if (!v.ok) {
      const ctx = await contextoDoServico(req, empresaId, SERVICO_NOVO);
      return entregar(req, reply, {
        status: 400,
        titulo: "Novo serviço",
        conteudo: (csrf) =>
          html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", comEscolha(v.valores, v.mudada), v.erros, "Criar serviço", ctx)}</div>`,
      });
    }
    // Sem o campo, a chamada não leva o pedido: o serviço nasce sem cobrar, como antes.
    const r =
      v.pedido === undefined
        ? await criarServico(empresaId, atorId, v.dados)
        : await criarServico(empresaId, atorId, v.dados, v.pedido);
    if (r.ok) {
      return reply.redirect("/painel/servicos?ok=servico_criado", 303);
    }
    // A conta é lida depois da recusa: a página mostra a situação que o servidor acabou de ver.
    const ctx = await contextoDoServico(req, empresaId, SERVICO_NOVO);
    const valores = comEscolha(valoresDeServico(v.dados), v.mudada);
    if (r.motivo === "nome_repetido") {
      return entregar(req, reply, {
        status: 409,
        titulo: "Novo serviço",
        conteudo: (csrf) =>
          html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", valores, { nome: "Já existe um serviço com este nome." }, "Criar serviço", ctx)}</div>`,
      });
    }
    const recusa = recusaDaCobranca(r.motivo);
    return entregar(req, reply, {
      status: recusa.status,
      titulo: "Novo serviço",
      conteudo: (csrf) =>
        html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", valores, { pagamento: recusa.texto }, "Criar serviço", ctx)}</div>`,
    });
  });

  /** Id da URL: UUID válido, senão 404 (sem consultar o banco). */
  function idDaUrl(req: FastifyRequest): string | null {
    return lerUuid((req.params as { id?: unknown }).id);
  }

  async function paginaEdicao(
    req: FastifyRequest,
    reply: FastifyReply,
    s: Servico,
    e: { status?: number; sucesso?: ChaveSucesso; valores?: Valores; erros?: Erros },
  ): Promise<FastifyReply> {
    const ctx = await contextoDoServico(req, empresaDaConfiguracao(req), servicoDaTela(s));
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Editar serviço",
      conteudo: (csrf) => html`${aviso(e.sucesso ?? null)}
<div class="ax-cartao">
<p class="pn-links">${s.ativo ? html`<span class="ax-selo ok">Ativo</span>` : html`<span class="ax-selo vazado">Desativado</span>`}</p>
${formularioServico(csrf, `/painel/servicos/${s.id}`, e.valores ?? valoresDeServico(s), e.erros ?? {}, "Salvar", ctx)}
</div>
<div class="ax-cartao">
${
  s.ativo
    ? html`<p class="ax-nota">Desativar tira o serviço da lista oferecida, mas ele continua guardado e pode ser reativado.</p>
${formulario({ acao: `/painel/servicos/${s.id}/desativar`, csrf, filhos: botao("Desativar serviço", "linha") })}`
    : html`<p class="ax-nota">Este serviço está desativado. Reative para voltar a oferecê-lo.</p>
${formulario({ acao: `/painel/servicos/${s.id}/reativar`, csrf, filhos: botao("Reativar serviço") })}`
}
</div>
<p class="pn-links"><a href="/painel/servicos">Voltar para os serviços</a></p>`,
    });
  }

  app.get<{ Params: { id: string }; Querystring: { ok?: unknown } }>(
    "/painel/servicos/:id",
    guarda,
    async (req, reply) => {
      const id = idDaUrl(req);
      const s = id === null ? null : await lerServico(empresaDaConfiguracao(req), id);
      if (s === null) {
        return naoEncontrado(reply, "serviço");
      }
      return paginaEdicao(req, reply, s, {
        ...(ehChaveSucesso(req.query.ok) ? { sucesso: req.query.ok } : {}),
      });
    },
  );

  app.post<{ Params: { id: string } }>("/painel/servicos/:id", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const s = id === null ? null : await lerServico(empresaId, id);
    if (id === null || s === null) {
      return naoEncontrado(reply, "serviço");
    }
    const v = validarServico(req.body, ambienteDaTela(req));
    if (!v.ok) {
      // A página que volta mostra o serviço relido (a cobrança gravada agora), como nas recusas.
      const atual = await lerServico(empresaId, id);
      if (atual === null) {
        return naoEncontrado(reply, "serviço");
      }
      return paginaEdicao(req, reply, atual, {
        status: 400,
        valores: comEscolha(v.valores, v.mudada),
        erros: v.erros,
      });
    }
    const atorId = sessaoDaRequisicao(req).contaId;
    // Sem o campo, a chamada não leva o pedido: a cobrança gravada fica como está.
    const r =
      v.pedido === undefined
        ? await alterarServico(empresaId, atorId, id, v.dados)
        : await alterarServico(empresaId, atorId, id, v.dados, v.pedido);
    if (r === "nao_encontrado") {
      return naoEncontrado(reply, "serviço");
    }
    if (r === "ok" || r === "ok_cobranca_desligada") {
      const chave = r === "ok_cobranca_desligada" ? "servico_salvo_sem_cobranca" : "servico_salvo";
      return reply.redirect(`/painel/servicos/${id}?ok=${chave}`, 303);
    }
    // Recusa ou nome repetido: a página volta com a escolha digitada e com o serviço e a conta lidos agora.
    const atual = await lerServico(empresaId, id);
    if (atual === null) {
      return naoEncontrado(reply, "serviço");
    }
    const valores = comEscolha(valoresDeServico(v.dados), v.mudada);
    if (r === "nome_repetido") {
      return paginaEdicao(req, reply, atual, {
        status: 409,
        valores,
        erros: { nome: "Já existe outro serviço com este nome." },
      });
    }
    const recusa = recusaDaCobranca(r);
    return paginaEdicao(req, reply, atual, {
      status: recusa.status,
      valores,
      erros: { pagamento: recusa.texto },
    });
  });

  for (const [caminho, ativar, chave] of [
    ["desativar", false, "servico_desativado"],
    ["reativar", true, "servico_reativado"],
  ] as const) {
    app.post<{ Params: { id: string } }>(
      `/painel/servicos/:id/${caminho}`,
      guarda,
      async (req, reply) => {
        const id = idDaUrl(req);
        const achou =
          id !== null &&
          (await definirServicoAtivo(
            empresaDaConfiguracao(req),
            sessaoDaRequisicao(req).contaId,
            id,
            ativar,
          ));
        if (!achou) {
          return naoEncontrado(reply, "serviço");
        }
        return reply.redirect(`/painel/servicos?ok=${chave}`, 303);
      },
    );
  }

  // -------------------------------------------------------------------------------------------
  // Horários de funcionamento
  // -------------------------------------------------------------------------------------------

  const campo = (dia: DiaSemana, n: number, ponta: "ini" | "fim") => `d${dia}_${n}_${ponta}`;

  /** Valores do formulário de horários (um texto por campo), a partir do que está salvo. */
  function valoresDaSemana(semana: Semana): Valores {
    const v: Valores = {};
    for (const dia of DIAS_NA_TELA) {
      (semana[dia] ?? []).slice(0, INTERVALOS_POR_DIA).forEach((i, k) => {
        v[campo(dia, k + 1, "ini")] = i.inicio;
        v[campo(dia, k + 1, "fim")] = i.fim;
      });
    }
    return v;
  }

  function paginaHorarios(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      status?: number;
      sucesso?: ChaveSucesso;
      valores: Valores;
      erros?: Record<string, string>;
    },
  ): FastifyReply {
    const erros = e.erros ?? {};
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Horários de funcionamento",
      largura: "larga",
      conteudo: (csrf) => html`${aviso(e.sucesso ?? null)}
<section class="ax-cartao">
<p class="ax-nota">Escreva a hora que abre e a hora que fecha, de 00:00 a 23:59. Deixe os dois campos em branco no dia em que a empresa não abre. Use o segundo intervalo se houver pausa, por exemplo para o almoço.</p>
${formulario({
  acao: "/painel/horarios",
  csrf,
  filhos: html`<table class="ax-tabela cartoes">
<thead><tr><th scope="col">Dia</th><th scope="col">Primeiro intervalo</th><th scope="col">Segundo intervalo</th></tr></thead>
<tbody>
${DIAS_NA_TELA.map((dia) => linhaHorario(dia, e.valores, erros[`d${dia}`]))}
</tbody></table>
${botao("Salvar horários")}`,
})}
</section>`,
    });
  }

  function linhaHorario(dia: DiaSemana, v: Valores, erro: string | undefined): HtmlSeguro {
    const nome = NOMES_DIAS[dia];
    const celula = (
      n: number,
    ): HtmlSeguro => html`<td data-rotulo="${n === 1 ? "Primeiro intervalo" : "Segundo intervalo"}">
<label class="ax-oculto" for="${campo(dia, n, "ini")}">${nome}, intervalo ${n}, abre às</label>
<input class="ax-entrada num" type="time" id="${campo(dia, n, "ini")}" name="${campo(dia, n, "ini")}" value="${v[campo(dia, n, "ini")] ?? ""}"${erro ? html` aria-invalid="true"` : ""}>
<span>até</span>
<label class="ax-oculto" for="${campo(dia, n, "fim")}">${nome}, intervalo ${n}, fecha às</label>
<input class="ax-entrada num" type="time" id="${campo(dia, n, "fim")}" name="${campo(dia, n, "fim")}" value="${v[campo(dia, n, "fim")] ?? ""}"${erro ? html` aria-invalid="true"` : ""}>
</td>`;
    return html`<tr><td data-rotulo="Dia"><strong>${nome}</strong>${erro ? html`<span class="pn-erro-campo">${erro}</span>` : ""}</td>${celula(1)}${celula(2)}</tr>`;
  }

  app.get<{ Querystring: { ok?: unknown } }>("/painel/horarios", guarda, async (req, reply) => {
    const semana = await lerHorarios(empresaDaConfiguracao(req));
    return paginaHorarios(req, reply, {
      ...(ehChaveSucesso(req.query.ok) ? { sucesso: req.query.ok } : {}),
      valores: valoresDaSemana(semana),
    });
  });

  app.post("/painel/horarios", guarda, async (req, reply) => {
    const valores: Valores = {};
    const erros: Record<string, string> = {};
    const semana: Partial<Record<DiaSemana, Intervalo[]>> = {};

    for (const dia of DIAS_NA_TELA) {
      const doDia: Intervalo[] = [];
      for (let n = 1; n <= INTERVALOS_POR_DIA; n++) {
        const ini = textoDoCorpo(req.body, campo(dia, n, "ini"));
        const fim = textoDoCorpo(req.body, campo(dia, n, "fim"));
        valores[campo(dia, n, "ini")] = ini;
        valores[campo(dia, n, "fim")] = fim;
        if (ini.trim() === "" && fim.trim() === "") {
          continue;
        }
        const r = validarIntervalo(ini, fim);
        if (r.ok) {
          doDia.push(r.intervalo);
        } else {
          erros[`d${dia}`] ??= {
            incompleto: `${NOMES_DIAS[dia]}: preencha a hora que abre e a hora que fecha.`,
            hora_invalida: `${NOMES_DIAS[dia]}: escreva a hora assim: 09:00.`,
            fim_antes_do_inicio: `${NOMES_DIAS[dia]}: a hora que fecha deve ser depois da hora que abre.`,
          }[r.erro];
        }
      }
      if (!erros[`d${dia}`] && haSobreposicao(doDia)) {
        erros[`d${dia}`] =
          `${NOMES_DIAS[dia]}: os dois intervalos se misturam. Um deve acabar antes de o outro começar.`;
      }
      semana[dia] = doDia;
    }

    if (Object.keys(erros).length > 0) {
      return paginaHorarios(req, reply, { status: 400, valores, erros });
    }
    await substituirHorarios(empresaDaConfiguracao(req), sessaoDaRequisicao(req).contaId, semana);
    return reply.redirect("/painel/horarios?ok=horarios", 303);
  });
}

function linhaServico(s: Servico, csrf: string, mostrarPagamento: boolean): HtmlSeguro {
  const acao = s.ativo
    ? formulario({
        acao: `/painel/servicos/${s.id}/desativar`,
        csrf,
        filhos: html`<button type="submit" class="ax-link-acao">Desativar</button>`,
      })
    : formulario({
        acao: `/painel/servicos/${s.id}/reativar`,
        csrf,
        filhos: html`<button type="submit" class="ax-link-acao">Reativar</button>`,
      });
  return html`<tr>
<td data-rotulo="Serviço">${s.nome}</td>
<td class="num" data-rotulo="Duração">${s.duracaoMin} min</td>
<td class="num" data-rotulo="Preço">${formatarReais(s.precoCentavos)}</td>
${mostrarPagamento ? html`<td data-rotulo="Pagamento">${s.cobrarOnline ? "Paga ao reservar" : "Paga no local"}</td>` : ""}
<td data-rotulo="Situação">${s.ativo ? html`<span class="ax-selo ok">Ativo</span>` : html`<span class="ax-selo vazado">Desativado</span>`}</td>
<td><span class="pn-acoes"><a class="ax-link-acao" href="/painel/servicos/${s.id}">Editar</a>${acao}</span></td>
</tr>`;
}

/** Valores do formulário de serviço a partir de dados já guardados ou validados. */
function valoresDeServico(d: DadosServico): Valores {
  return {
    nome: d.nome,
    descricao: d.descricao ?? "",
    duracao: String(d.duracaoMin),
    preco: centavosParaCampo(d.precoCentavos),
  };
}
