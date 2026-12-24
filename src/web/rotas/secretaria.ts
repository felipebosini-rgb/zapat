import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { lerEmpresa } from "../../db/configuracao.ts";
import { contarPerguntas } from "../../db/respostas.ts";
import { lerConfigSecretaria, salvarConfigSecretaria } from "../../db/secretaria-config.ts";
import { liberarConversa, usoDoMes } from "../../db/secretaria-conversas.ts";
import {
  avisoPorId,
  avisosPendentes,
  conversasRecentes,
  resolverAvisoDeCota,
} from "../../db/secretaria-painel.ts";
import {
  TEXTO_INCOMPLETA_NA_URL,
  TEXTO_OK_DESLIGADA,
  TEXTO_OK_LIGADA,
} from "../../dominio/ligar-secretaria.ts";
import {
  INFORMACOES_NEGOCIO_MAX,
  lerNomeAtendente,
  NOME_ATENDENTE_MAX,
  TONS,
  type Tom,
} from "../../dominio/secretaria.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { type Erros, temCaractereDeControle, textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  botoesDeOpcao,
  campoAreaTexto,
  campoTexto,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import {
  EXEMPLO_DE_TOM,
  ehAdministradorAtuando,
  entregarPagina,
  formatarMicrocentavosEmReais,
  MENSAGEM_CHAMAR_DONO,
  mesPorExtenso,
  naoEncontrada,
  podeConfigurarSecretaria,
  rotuloDoMotivo,
  TEXTO_DESLIGADA,
  TEXTO_R7,
  TEXTO_VALE_PARA_PROXIMAS,
  textoDaCota,
  textoDePerguntas,
} from "../secretaria-comum.ts";
import { formatarDiaHora, telefoneLegivel } from "./agenda.ts";
import { cartaoDaLigacao, type DadosDoCartao, lerDadosDoCartao } from "./secretaria-ligar.ts";

const SUCESSOS = {
  ligada: TEXTO_OK_LIGADA,
  desligada: TEXTO_OK_DESLIGADA,
  salvo: "A configuração da secretária foi salva.",
  resolvido: "Aviso resolvido. A secretária volta a responder nesta conversa.",
  cota_resolvido: "Aviso resolvido.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

/** Avisos que outra tela manda pela URL (chave fixa; a URL nunca leva texto livre). */
const MENSAGENS_DA_URL = {
  configurar: "Dê um nome à atendente antes de testar a secretária.",
  incompleta: TEXTO_INCOMPLETA_NA_URL,
} as const;

type Valores = Record<string, string>;

const OPCOES_PRECOS = [
  { valor: "sim", texto: "Sim, a secretária informa os preços dos serviços" },
  { valor: "nao", texto: "Não, ela não fala de preços (chama você quando perguntam)" },
] as const;

function valoresDoCorpo(corpo: unknown): Valores {
  return {
    nome_atendente: textoDoCorpo(corpo, "nome_atendente"),
    tom: textoDoCorpo(corpo, "tom"),
    informar_precos: textoDoCorpo(corpo, "informar_precos"),
    informacoes_negocio: textoDoCorpo(corpo, "informacoes_negocio"),
  };
}

type Dados = {
  readonly nomeAtendente: string;
  readonly tom: Tom;
  readonly informarPrecos: boolean;
  readonly informacoesNegocio: string | null;
};

function validar(valores: Valores): { ok: true; dados: Dados } | { ok: false; erros: Erros } {
  const erros: Erros = {};
  const nome = (valores.nome_atendente ?? "").trim();
  if (nome === "") {
    erros.nome_atendente = "Dê um nome à atendente.";
  } else if (lerNomeAtendente(nome) === null) {
    erros.nome_atendente = `Use só letras, espaço, hífen e apóstrofo, com no máximo ${NOME_ATENDENTE_MAX} letras.`;
  }
  const tom = valores.tom ?? "";
  const tomValido = TONS.find((t) => t === tom);
  if (tomValido === undefined) {
    erros.tom = "Escolha o tom da conversa.";
  }
  const precos = valores.informar_precos ?? "";
  if (precos !== "sim" && precos !== "nao") {
    erros.informar_precos = "Escolha se a secretária informa preços.";
  }
  const informacoes = (valores.informacoes_negocio ?? "").replace(/\r\n?/g, "\n").trim();
  if (informacoes.length > INFORMACOES_NEGOCIO_MAX) {
    erros.informacoes_negocio = "Use no máximo 4.000 letras.";
  } else if (temCaractereDeControle(informacoes, true)) {
    erros.informacoes_negocio = "Use só letras, números e pontuação.";
  }
  if (Object.keys(erros).length > 0 || tomValido === undefined) {
    return { ok: false, erros };
  }
  return {
    ok: true,
    dados: {
      nomeAtendente: nome,
      tom: tomValido,
      informarPrecos: precos === "sim",
      informacoesNegocio: informacoes === "" ? null : informacoes,
    },
  };
}

/**
 * Telas da secretária no painel: configuração, avisos ao dono e custos (administrador). Todas
 * passam por `exigirConfigurador` (dono ou administrador atuando; funcionário 403) e a empresa vem
 * SEMPRE da sessão. O simulador fica em `secretaria-simulador.ts`.
 */
export function registrarSecretaria(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  // -------------------------------------------------------------------------------------------
  // Configuração
  // -------------------------------------------------------------------------------------------

  function paginaConfiguracao(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      status?: number;
      sucesso?: ChaveSucesso;
      mensagem?: string;
      valores: Valores;
      erros?: Erros;
      /** O tom já salvo (a mensagem fixa mostrada é a dele). */
      tomSalvo: Tom;
      /** A situação da secretária (ligada, mínimo, e-mail da ligação) para o cartão do topo. */
      ligacao: DadosDoCartao;
    },
  ): FastifyReply {
    const erros = e.erros ?? {};
    const sessao = sessaoDaRequisicao(req);
    const ligada = req.server.painel.secretaria !== null;
    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Secretária",
      sobretitulo: "Configuração",
      conteudo: (
        csrf,
      ) => html`${e.sucesso ? avisoOk(SUCESSOS[e.sucesso]) : ""}${e.mensagem ? avisoErro(e.mensagem) : ""}
${cartaoDaLigacao(csrf, e.ligacao)}
<div class="ax-cartao" id="configuracao">
${ligada ? "" : html`<p class="ax-nota">${TEXTO_DESLIGADA}</p>`}
<p class="ax-intro">${TEXTO_R7} ${TEXTO_VALE_PARA_PROXIMAS}</p>
${formulario({
  acao: "/painel/secretaria",
  csrf,
  filhos: html`${campoTexto({ nome: "nome_atendente", rotulo: "Nome da atendente", valor: e.valores.nome_atendente ?? "", ...(erros.nome_atendente ? { erro: erros.nome_atendente } : {}), maximo: NOME_ATENDENTE_MAX, autocomplete: "off", ajuda: "É o nome com que a secretária se apresenta aos clientes. Exemplo: Ana." })}
${botoesDeOpcao({
  nome: "tom",
  rotulo: "Tom da conversa",
  opcoes: [
    { valor: "informal", texto: `Informal. Exemplo: “${EXEMPLO_DE_TOM.informal}”` },
    { valor: "formal", texto: `Formal. Exemplo: “${EXEMPLO_DE_TOM.formal}”` },
  ],
  ...(e.valores.tom ? { selecionado: e.valores.tom } : {}),
  ...(erros.tom ? { erro: erros.tom } : {}),
})}
${botoesDeOpcao({ nome: "informar_precos", rotulo: "Informar preços", opcoes: OPCOES_PRECOS.map((o) => ({ valor: o.valor, texto: o.texto })), ...(e.valores.informar_precos ? { selecionado: e.valores.informar_precos } : {}), ...(erros.informar_precos ? { erro: erros.informar_precos } : {}) })}
${campoAreaTexto({ nome: "informacoes_negocio", rotulo: "Informações do negócio", valor: e.valores.informacoes_negocio ?? "", ...(erros.informacoes_negocio ? { erro: erros.informacoes_negocio } : {}), obrigatorio: false, maximo: INFORMACOES_NEGOCIO_MAX, linhas: 10, ajuda: `Endereço, formas de pagamento, políticas e perguntas frequentes. Até ${INFORMACOES_NEGOCIO_MAX.toLocaleString("pt-BR")} letras.` })}
${botao("Salvar")}`,
})}
</div>
<div class="ax-cartao">
<h2 class="ax-titulo-secao">Quando a secretária chama você</h2>
<p class="ax-nota">Este é o texto fixo que o cliente recebe no tom escolhido. Ele não pode ser editado.</p>
<p class="ax-intro">“${MENSAGEM_CHAMAR_DONO[e.tomSalvo]}”</p>
</div>
<p class="pn-links"><a href="/painel/secretaria/comecar">Começar</a><a href="/painel/secretaria/testar">Testar a secretária</a><a href="/painel/secretaria/dono">Falar como dono</a><a href="/painel/secretaria/avisos">Avisos</a><a href="/painel/secretaria/respostas">Perguntas e respostas</a><a href="/painel/secretaria/historico">Histórico de mudanças</a>${ehAdministradorAtuando(sessao) ? html`<a href="/painel/secretaria/custos">Custos</a>` : ""}</p>`,
    });
  }

  app.get<{ Querystring: { ok?: unknown; aviso?: unknown } }>(
    "/painel/secretaria",
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const config = await lerConfigSecretaria(empresaId);
      const ligacao = await lerDadosDoCartao(empresaId);
      const aviso = req.query.aviso;
      // "Ligada" só aparece como sucesso se a secretária de fato atende (ligada e com o mínimo).
      // "Desligada" só aparece se ela de fato está desligada (recarregar depois de outra pessoa ligar).
      const ok = ehChaveSucesso(req.query.ok) ? req.query.ok : undefined;
      const sucesso =
        (ok === "ligada" && !ligacao.situacao.atende) ||
        (ok === "desligada" && ligacao.situacao.ligada)
          ? undefined
          : ok;
      return paginaConfiguracao(req, reply, {
        ...(sucesso === undefined ? {} : { sucesso }),
        ...(typeof aviso === "string" && Object.hasOwn(MENSAGENS_DA_URL, aviso)
          ? { mensagem: MENSAGENS_DA_URL[aviso as keyof typeof MENSAGENS_DA_URL] }
          : {}),
        valores: {
          nome_atendente: config.nomeAtendente ?? "",
          tom: config.tom,
          informar_precos: config.informarPrecos ? "sim" : "nao",
          informacoes_negocio: config.informacoesNegocio ?? "",
        },
        tomSalvo: config.tom,
        ligacao,
      });
    },
  );

  app.post("/painel/secretaria", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const atorId = sessaoDaRequisicao(req).contaId;
    const valores = valoresDoCorpo(req.body);
    const atual = await lerConfigSecretaria(empresaId);
    const conferido = validar(valores);
    if (!conferido.ok) {
      return paginaConfiguracao(req, reply, {
        status: 400,
        valores,
        erros: conferido.erros,
        tomSalvo: atual.tom,
        ligacao: await lerDadosDoCartao(empresaId),
      });
    }
    const resultado = await salvarConfigSecretaria(empresaId, atorId, conferido.dados);
    if (!resultado.ok) {
      return paginaConfiguracao(req, reply, {
        status: 400,
        valores,
        erros: { [resultado.campo]: "Confira este campo." },
        tomSalvo: atual.tom,
        ligacao: await lerDadosDoCartao(empresaId),
      });
    }
    return reply.redirect("/painel/secretaria?ok=salvo", 303);
  });

  // -------------------------------------------------------------------------------------------
  // Avisos ao dono
  // -------------------------------------------------------------------------------------------

  app.get<{ Querystring: { ok?: unknown } }>(
    "/painel/secretaria/avisos",
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const [avisos, empresa, perguntas] = await Promise.all([
        avisosPendentes(empresaId),
        lerEmpresa(empresaId),
        contarPerguntas(empresaId),
      ]);
      const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
      const daConversa = avisos.filter((a) => a.tipo === "precisa_do_dono");
      const daCota = avisos.filter((a) => a.tipo !== "precisa_do_dono");
      return entregarPagina(req, reply, {
        titulo: "Avisos da secretária",
        sobretitulo: "Secretária",
        largura: "larga",
        conteudo: (
          csrf,
        ) => html`${ehChaveSucesso(req.query.ok) ? avisoOk(SUCESSOS[req.query.ok]) : ""}
${
  avisos.length === 0 && perguntas === 0
    ? html`<div class="ax-cartao"><p class="ax-nota">Nenhum aviso pendente. A secretária está dando conta sozinha.</p></div>`
    : ""
}
${
  perguntas > 0
    ? html`<section class="ax-cartao pn-bloco">
<h2>Perguntas de clientes</h2>
<p><strong>${textoDePerguntas(perguntas)}</strong></p>
<p class="pn-links"><a href="/painel/secretaria/respostas">Responder</a></p>
</section>`
    : ""
}
${
  daConversa.length > 0
    ? html`<section class="ax-cartao pn-bloco">
<h2>Conversas que precisam de você</h2>
<ul class="pn-avisos">
${daConversa.map(
  (a) => html`<li class="pn-aviso">
<p class="pn-aviso-motivo"><strong>${rotuloDoMotivo(a.motivo)}</strong> <span class="ax-nota">${formatarDiaHora(a.criadoEm, fuso)}</span></p>
${a.resumo ? html`<p class="pn-aviso-resumo">${a.resumo}</p>` : ""}
<p class="pn-links">${
    a.canal === "simulador" && a.conversaId
      ? html`<a href="/painel/secretaria/testar/${a.conversaId}">Abrir a conversa de teste</a>`
      : a.telefone
        ? html`<span class="pn-hora">${telefoneLegivel(a.telefone)}</span>`
        : ""
  }</p>
${formulario({ acao: `/painel/secretaria/avisos/${a.id}/resolver`, csrf, filhos: botao("Resolver e liberar a secretária", "linha") })}
</li>`,
)}
</ul>
</section>`
    : ""
}
${
  daCota.length > 0
    ? html`<section class="ax-cartao pn-bloco">
<h2>Cota do plano</h2>
<ul class="pn-avisos">
${daCota.map(
  (a) => html`<li class="pn-aviso">
<p>${a.tipo === "cota_100" || a.tipo === "cota_80" ? textoDaCota(a.tipo) : ""} <span class="ax-nota">${a.referenciaMes ? mesPorExtenso(a.referenciaMes) : ""}</span></p>
${formulario({ acao: `/painel/secretaria/avisos/${a.id}/resolver`, csrf, filhos: botao("Entendi", "linha") })}
</li>`,
)}
</ul>
</section>`
    : ""
}
<p class="pn-links"><a href="/painel/secretaria/comecar">Começar</a><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/testar">Testar a secretária</a><a href="/painel/secretaria/respostas">Perguntas e respostas</a></p>`,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/painel/secretaria/avisos/:id/resolver",
    guarda,
    async (req, reply) => {
      const sessao = sessaoDaRequisicao(req);
      const empresaId = empresaDaConfiguracao(req);
      const avisoId = lerUuid(req.params.id);
      const aviso = avisoId === null ? null : await avisoPorId(empresaId, avisoId);
      if (aviso === null) {
        return naoEncontrada(reply, "Aviso não encontrado", "Este aviso não foi encontrado.");
      }
      if (aviso.resolvido) {
        return reply.redirect("/painel/secretaria/avisos", 303);
      }
      // Papel conferido aqui, antes de qualquer escrita: quem libera a secretária é o dono ou o
      // administrador atuando (o guarda da rota já barra o funcionário; esta é a conferência dupla).
      if (!podeConfigurarSecretaria(sessao)) {
        return reply
          .code(403)
          .type("text/html; charset=utf-8")
          .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
      }
      if (aviso.tipo === "precisa_do_dono") {
        if (aviso.conversaId === null) {
          return naoEncontrada(reply, "Aviso não encontrado", "Este aviso não foi encontrado.");
        }
        // Libera a conversa e resolve o aviso (ator: a conta da sessão).
        await liberarConversa(empresaId, aviso.conversaId, sessao.contaId);
        return reply.redirect("/painel/secretaria/avisos?ok=resolvido", 303);
      }
      await resolverAvisoDeCota(empresaId, aviso.id, sessao.contaId);
      return reply.redirect("/painel/secretaria/avisos?ok=cota_resolvido", 303);
    },
  );

  // -------------------------------------------------------------------------------------------
  // Custos (só administrador atuando)
  // -------------------------------------------------------------------------------------------

  app.get("/painel/secretaria/custos", guarda, async (req, reply) => {
    const sessao = sessaoDaRequisicao(req);
    // O custo é da Axiordos, não do plano da empresa: o dono recebe 404, como se a página não
    // existisse. Papel conferido ANTES de ler `usoDoMes` e as conversas.
    if (!ehAdministradorAtuando(sessao)) {
      return naoEncontrada(reply, "Página não encontrada", "O endereço não existe ou foi movido.");
    }
    const empresaId = empresaDaConfiguracao(req);
    const [uso, conversas, empresa] = await Promise.all([
      usoDoMes(empresaId),
      conversasRecentes(empresaId, 50),
      lerEmpresa(empresaId),
    ]);
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    return entregarPagina(req, reply, {
      titulo: "Custos da secretária",
      sobretitulo: "Administração",
      largura: "larga",
      conteudo: () => html`${
        uso === null
          ? ""
          : html`<section class="ax-cartao pn-bloco">
<h2>Uso do mês (${mesPorExtenso(uso.mes)})</h2>
<dl class="pn-dados">
<dt>Conversas que contam na cota</dt><dd>${uso.conversasNaCota}${uso.cota === null ? " (sem cota definida)" : ` de ${uso.cota}`}</dd>
<dt>Conversas a mais que a cota</dt><dd>${uso.excedentes}</dd>
<dt>Conversas de teste</dt><dd>${uso.conversasDeTeste}</dd>
<dt>Chamadas ao modelo</dt><dd>${uso.chamadas}</dd>
<dt>Custo do mês</dt><dd class="pn-hora">${formatarMicrocentavosEmReais(uso.custoMicrocentavos)}</dd>
</dl>
</section>`
      }
<section class="ax-cartao pn-bloco">
<h2>Conversas mais recentes</h2>
${
  conversas.length === 0
    ? html`<p class="ax-nota">Ainda não há conversas.</p>`
    : html`<table class="ax-tabela">
<thead><tr><th scope="col">Quando</th><th scope="col">Tipo</th><th scope="col">Modelo</th><th scope="col">Mensagens</th><th scope="col">Custo</th><th scope="col">Desfecho</th><th scope="col"><span class="ax-oculto">Ver</span></th></tr></thead>
<tbody>
${conversas.map(
  (c) =>
    html`<tr><td class="pn-hora">${formatarDiaHora(c.abertaEm, fuso)}</td><td>${c.teste ? "Teste" : "WhatsApp"}</td><td>${c.modeloAtual}</td><td class="pn-hora">${c.mensagensCliente}</td><td class="pn-hora">${formatarMicrocentavosEmReais(c.custoMicrocentavos)}</td><td>${c.desfecho === "chamou_dono" ? "Chamou o dono" : c.desfecho === "resolvido" ? "Resolvido" : "Em andamento"}</td><td>${c.teste ? html`<a href="/painel/secretaria/testar/${c.id}">Ver</a>` : ""}</td></tr>`,
)}
</tbody></table>`
}
</section>
<p class="pn-links"><a href="/painel/secretaria/comecar">Começar</a><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/testar">Testar a secretária</a></p>`,
    });
  });
}
