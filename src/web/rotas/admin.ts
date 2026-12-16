import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  type EmpresaListada,
  ErroDadosInvalidos,
  ErroEmailJaCadastrado,
  ErroEmpresaInexistente,
  ErroSemPermissao,
} from "../../db/plataforma.ts";
import { parseEmail } from "../../dominio/email.ts";
import { ehEmpresaId, parseEmpresaId } from "../../dominio/empresa-id.ts";
import { modeloConvite } from "../../email/modelos.ts";
import { gerarToken, hashToken } from "../../seguranca/token.ts";
import { avisoErro, avisoOk, botao, campoSelecao, campoTexto, formulario } from "../formularios.ts";
import { exigirPapel, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina } from "../layout.ts";
import { csrfParaFormulario } from "../protecao.ts";

/** Fusos oferecidos ao criar empresa (o banco confere de novo). */
const FUSOS = [
  { valor: "America/Sao_Paulo", texto: "Brasília (a maior parte do Brasil)" },
  { valor: "America/Manaus", texto: "Manaus" },
  { valor: "America/Cuiaba", texto: "Cuiabá" },
  { valor: "America/Campo_Grande", texto: "Campo Grande" },
  { valor: "America/Rio_Branco", texto: "Rio Branco" },
  { valor: "America/Noronha", texto: "Fernando de Noronha" },
] as const;

const PAPEIS_CRIAVEIS = [
  { valor: "dono", texto: "Dono do negócio" },
  { valor: "funcionario", texto: "Funcionário" },
] as const;

/** Mensagens de sucesso, escolhidas por chave fixa (a URL nunca carrega texto livre). */
const SUCESSOS = {
  empresa: { ok: true, texto: "Empresa criada." },
  conta: { ok: true, texto: "Conta criada. O convite foi enviado por e-mail." },
  conta_sem_envio: {
    ok: false,
    texto:
      "Conta criada, mas o e-mail com o convite não pôde ser enviado. A pessoa pode usar “Esqueci minha senha” na tela de entrada.",
  },
  atuando: { ok: true, texto: "Pronto. Você está atuando nesta empresa." },
  parou: { ok: true, texto: "Você deixou de atuar em empresa." },
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

const texto = (mensagem: string) => z.string({ error: mensagem });

const esquemaEmpresa = z.object({
  nome_cadastro: texto("Informe o nome de cadastro.")
    .trim()
    .min(1, "Informe o nome de cadastro.")
    .max(200, "Use no máximo 200 letras."),
  nome: texto("Informe o nome do negócio.")
    .trim()
    .min(1, "Informe o nome do negócio.")
    .max(200, "Use no máximo 200 letras."),
  fuso: z.enum(FUSOS.map((f) => f.valor) as [string, ...string[]], {
    error: "Escolha um fuso horário da lista.",
  }),
});

const esquemaConta = z.object({
  empresa_id: texto("Escolha a empresa.").refine((v) => ehEmpresaId(v.toLowerCase()), {
    error: "Escolha a empresa.",
  }),
  papel: z.enum(["dono", "funcionario"], { error: "Escolha o papel da pessoa." }),
  nome: texto("Informe o nome da pessoa.")
    .trim()
    .min(1, "Informe o nome da pessoa.")
    .max(200, "Use no máximo 200 letras."),
  email: texto("Informe o e-mail.")
    .max(320, "O e-mail é muito longo.")
    .refine((v) => parseEmail(v) !== null, { error: "Este e-mail não parece certo." }),
});

const esquemaAtuar = z.object({
  empresa_id: texto("Escolha a empresa.").refine((v) => ehEmpresaId(v.toLowerCase()), {
    error: "Escolha a empresa.",
  }),
});

type Erros = Record<string, string>;

/** Primeira mensagem de cada campo com problema. */
function errosDeCampo(erro: z.ZodError): Erros {
  const saida: Erros = {};
  for (const problema of erro.issues) {
    const campo = String(problema.path[0] ?? "");
    saida[campo] ??= problema.message;
  }
  return saida;
}

function textoDoCorpo(corpo: unknown, campo: string): string {
  const v = (corpo as Record<string, unknown> | null | undefined)?.[campo];
  return typeof v === "string" ? v : "";
}

interface EstadoPagina {
  readonly status?: number;
  readonly erroGeral?: string;
  readonly sucesso?: ChaveSucesso;
  readonly valoresEmpresa?: Record<string, string>;
  readonly errosEmpresa?: Erros;
  readonly valoresConta?: Record<string, string>;
  readonly errosConta?: Erros;
}

function formatarData(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(d);
}

/**
 * Administração Axiordos: empresas (listar, criar), contas de dono e funcionário (criar e enviar
 * convite) e "atuar em empresa". Tudo atrás de `exigirPapel("admin_axiordos")`; o banco confere o
 * papel de novo em cada função (`plataforma.admin_da_sessao`).
 */
export function registrarAdmin(app: FastifyInstance): void {
  const { config, plataforma: plat, enviador } = app.painel;
  const guarda = { preHandler: exigirPapel("admin_axiordos") };

  async function pagina(
    req: FastifyRequest,
    reply: FastifyReply,
    e: EstadoPagina = {},
  ): Promise<FastifyReply> {
    const sessao = sessaoDaRequisicao(req);
    const csrf = csrfParaFormulario(req, reply, config);
    const empresas = await plat.listarEmpresas(sessao.tokenHash);
    const atuando = empresas.find((x) => x.id === sessao.empresaAtuacaoId) ?? null;
    const sucesso = e.sucesso ? SUCESSOS[e.sucesso] : null;
    const ve = e.valoresEmpresa ?? {};
    const vc = e.valoresConta ?? {};
    const ee = e.errosEmpresa ?? {};
    const ec = e.errosConta ?? {};

    const avisos = html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}${sucesso ? (sucesso.ok ? avisoOk(sucesso.texto) : avisoErro(sucesso.texto)) : ""}`;

    const faixaAtuacao = atuando
      ? html`<div class="ax-cartao"><p class="ax-intro">Você está atuando em <strong>${atuando.nomeCadastro}</strong>.</p>
<p class="pn-links"><a href="/painel">Ver o painel desta empresa</a></p>
${formulario({ acao: "/admin/parar-atuar", csrf, filhos: botao("Parar de atuar", "linha") })}</div>`
      : "";

    const tabela =
      empresas.length === 0
        ? html`<p class="ax-nota">Nenhuma empresa criada ainda. Use o formulário abaixo para criar a primeira.</p>`
        : html`<table class="ax-tabela cartoes">
<thead><tr><th scope="col">Empresa</th><th scope="col">Criada em</th><th scope="col"><span class="ax-oculto">Ação</span></th></tr></thead>
<tbody>
${empresas.map((x) => linhaEmpresa(x, csrf, x.id === sessao.empresaAtuacaoId))}
</tbody></table>`;

    const conteudo = html`${avisos}${faixaAtuacao}
<section class="ax-cartao"><h2 class="ax-titulo-secao">Empresas</h2>${tabela}</section>
<section class="ax-cartao"><h2 class="ax-titulo-secao">Criar empresa</h2>
${formulario({
  acao: "/admin/empresas",
  csrf,
  filhos: html`${campoTexto({ nome: "nome_cadastro", rotulo: "Nome de cadastro", valor: ve.nome_cadastro ?? "", ...(ee.nome_cadastro ? { erro: ee.nome_cadastro } : {}), ajuda: "Como a empresa aparece na lista da Axiordos." })}
${campoTexto({ nome: "nome", rotulo: "Nome do negócio", valor: ve.nome ?? "", ...(ee.nome ? { erro: ee.nome } : {}), ajuda: "Como o dono e os clientes conhecem o negócio." })}
${campoSelecao({ nome: "fuso", rotulo: "Fuso horário", opcoes: FUSOS, selecionado: ve.fuso ?? "America/Sao_Paulo", ...(ee.fuso ? { erro: ee.fuso } : {}) })}
${botao("Criar empresa")}`,
})}</section>
<section class="ax-cartao"><h2 class="ax-titulo-secao">Criar conta e enviar convite</h2>
${
  empresas.length === 0
    ? html`<p class="ax-nota">Crie uma empresa primeiro.</p>`
    : formulario({
        acao: "/admin/contas",
        csrf,
        filhos: html`${campoSelecao({ nome: "empresa_id", rotulo: "Empresa", opcoes: empresas.map((x) => ({ valor: x.id, texto: x.nomeCadastro })), ...(vc.empresa_id ? { selecionado: vc.empresa_id } : {}), ...(ec.empresa_id ? { erro: ec.empresa_id } : {}) })}
${campoSelecao({ nome: "papel", rotulo: "Quem é", opcoes: PAPEIS_CRIAVEIS, selecionado: vc.papel ?? "dono", ...(ec.papel ? { erro: ec.papel } : {}) })}
${campoTexto({ nome: "nome", rotulo: "Nome da pessoa", valor: vc.nome ?? "", ...(ec.nome ? { erro: ec.nome } : {}), autocomplete: "off" })}
${campoTexto({ nome: "email", rotulo: "E-mail da pessoa", tipo: "email", valor: vc.email ?? "", ...(ec.email ? { erro: ec.email } : {}), autocomplete: "off", ajuda: "A pessoa recebe um link por e-mail para escolher a senha. O link vale por 30 minutos." })}
${botao("Criar conta e enviar convite")}`,
      })
}</section>`;

    return reply
      .code(e.status ?? 200)
      .type("text/html; charset=utf-8")
      .send(
        renderizarPagina({
          titulo: "Administração",
          sobretitulo: "Axiordos",
          area: "Administração",
          nav: [{ texto: "Empresas", href: "/admin" }],
          sair: { csrf },
          conteudo,
          largura: "larga",
        }),
      );
  }

  /** Traduz erros do banco em mensagens simples; o que não é previsto continua sendo 500. */
  function erroPrevisto(erro: unknown, reply: FastifyReply): string | FastifyReply {
    if (erro instanceof ErroEmailJaCadastrado) {
      return "Já existe uma conta com este e-mail.";
    }
    if (erro instanceof ErroEmpresaInexistente) {
      return "Esta empresa não foi encontrada. Atualize a página e tente de novo.";
    }
    if (erro instanceof ErroDadosInvalidos) {
      return "Os dados não foram aceitos. Confira os campos e tente de novo.";
    }
    if (erro instanceof ErroSemPermissao) {
      return reply
        .code(403)
        .type("text/html; charset=utf-8")
        .send(paginaErro(403, "Acesso negado", "Você não tem permissão para fazer isto."));
    }
    throw erro;
  }

  app.get<{ Querystring: { ok?: unknown } }>("/admin", guarda, async (req, reply) =>
    pagina(req, reply, ehChaveSucesso(req.query.ok) ? { sucesso: req.query.ok } : {}),
  );

  app.post("/admin/empresas", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const corpo = esquemaEmpresa.safeParse(req.body);
    const valores = {
      nome_cadastro: textoDoCorpo(req.body, "nome_cadastro"),
      nome: textoDoCorpo(req.body, "nome"),
      fuso: textoDoCorpo(req.body, "fuso"),
    };
    if (!corpo.success) {
      return pagina(req, reply, {
        status: 400,
        valoresEmpresa: valores,
        errosEmpresa: errosDeCampo(corpo.error),
      });
    }
    try {
      await plat.criarEmpresa(sessao.tokenHash, {
        nomeCadastro: corpo.data.nome_cadastro,
        nome: corpo.data.nome,
        fuso: corpo.data.fuso,
      });
    } catch (erro) {
      const previsto = erroPrevisto(erro, reply);
      return typeof previsto === "string"
        ? pagina(req, reply, { status: 400, erroGeral: previsto, valoresEmpresa: valores })
        : previsto;
    }
    return reply.redirect("/admin?ok=empresa", 303);
  });

  app.post("/admin/contas", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const corpo = esquemaConta.safeParse(req.body);
    const valores = {
      empresa_id: textoDoCorpo(req.body, "empresa_id"),
      papel: textoDoCorpo(req.body, "papel"),
      nome: textoDoCorpo(req.body, "nome"),
      email: textoDoCorpo(req.body, "email"),
    };
    if (!corpo.success) {
      return pagina(req, reply, {
        status: 400,
        valoresConta: valores,
        errosConta: errosDeCampo(corpo.error),
      });
    }
    const email = parseEmail(corpo.data.email);
    if (email === null) {
      return pagina(req, reply, {
        status: 400,
        valoresConta: valores,
        errosConta: { email: "Este e-mail não parece certo." },
      });
    }
    // Convite: o token de 30 minutos nasce DENTRO de criar_conta (mesma transação da conta, só
    // com sessão de admin). Não passa por pedir_redefinicao, que recusa pedido sem IP.
    const token = gerarToken();
    try {
      await plat.criarConta(sessao.tokenHash, {
        empresaId: parseEmpresaId(corpo.data.empresa_id),
        email,
        nome: corpo.data.nome,
        papel: corpo.data.papel,
        conviteTokenHash: hashToken(token),
      });
    } catch (erro) {
      const previsto = erroPrevisto(erro, reply);
      if (typeof previsto !== "string") {
        return previsto;
      }
      const campo =
        erro instanceof ErroEmailJaCadastrado
          ? { errosConta: { email: previsto } }
          : { erroGeral: previsto };
      return pagina(req, reply, {
        status: erro instanceof ErroEmailJaCadastrado ? 409 : 400,
        valoresConta: valores,
        ...campo,
      });
    }

    let enviado = false;
    try {
      await enviador.enviar(
        modeloConvite({
          para: email,
          nome: corpo.data.nome,
          token,
          painelUrlBase: config.painelUrlBase,
        }),
      );
      enviado = true;
    } catch (erroEnvio) {
      req.log.error({ err: erroEnvio }, "convite não enviado");
    }
    return reply.redirect(`/admin?ok=${enviado ? "conta" : "conta_sem_envio"}`, 303);
  });

  app.post("/admin/atuar", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    const corpo = esquemaAtuar.safeParse(req.body);
    if (!corpo.success) {
      return pagina(req, reply, { status: 400, erroGeral: "Escolha uma empresa da lista." });
    }
    try {
      await plat.atuarEmEmpresa(sessao.tokenHash, parseEmpresaId(corpo.data.empresa_id));
    } catch (erro) {
      const previsto = erroPrevisto(erro, reply);
      return typeof previsto === "string"
        ? pagina(req, reply, { status: 400, erroGeral: previsto })
        : previsto;
    }
    return reply.redirect("/admin?ok=atuando", 303);
  });

  app.post("/admin/parar-atuar", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    try {
      await plat.atuarEmEmpresa(sessao.tokenHash, null);
    } catch (erro) {
      const previsto = erroPrevisto(erro, reply);
      return typeof previsto === "string"
        ? pagina(req, reply, { status: 400, erroGeral: previsto })
        : previsto;
    }
    return reply.redirect("/admin?ok=parou", 303);
  });
}

function linhaEmpresa(e: EmpresaListada, csrf: string, atuando: boolean): HtmlSeguro {
  const acao = atuando
    ? html`<span class="ax-selo">Atuando</span>`
    : formulario({
        acao: "/admin/atuar",
        csrf,
        filhos: html`<input type="hidden" name="empresa_id" value="${e.id}">${botao("Atuar nesta empresa", "linha")}`,
      });
  return html`<tr><td data-rotulo="Empresa">${e.nomeCadastro}</td><td class="num" data-rotulo="Criada em">${formatarData(e.criadaEm)}</td><td>${acao}</td></tr>`;
}
