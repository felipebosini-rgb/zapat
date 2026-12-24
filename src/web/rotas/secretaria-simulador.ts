import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { obterCofre } from "../../db/chaves.ts";
import { comEmpresa as comEmpresaPadrao } from "../../db/com-empresa.ts";
import { lerEmpresa } from "../../db/configuracao.ts";
import { criarRespostas } from "../../db/respostas.ts";
import { lerConfigSecretaria, lerDadosDaEmpresa } from "../../db/secretaria-config.ts";
import {
  abrirOuAcharConversa,
  type Conversa,
  conversasDeTeste,
  custoDaConversa,
  lerConversa,
  liberarConversa,
  transcricao,
} from "../../db/secretaria-conversas.ts";
import { lerSituacao } from "../../db/secretaria-ligar.ts";
import { orcamentosLigados } from "../../db/secretaria-orcamentos.ts";
import { telefoneDaConversa } from "../../db/secretaria-painel.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  TEXTO_SIMULADOR_DESLIGADA,
  TEXTO_SIMULADOR_PARADA,
} from "../../dominio/ligar-secretaria.ts";
import {
  MENSAGEM_TEXTO_MAX,
  type MotivoSubida,
  novoTelefoneDeTeste,
} from "../../dominio/secretaria.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { montarContextoDaConversa, VERSAO_DO_PROMPT } from "../../secretaria/prompt.ts";
import { modeloInicial } from "../../secretaria/roteamento.ts";
import { textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  campoAreaTexto,
  campoCsrf,
  campoTexto,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro } from "../layout.ts";
import {
  ehAdministradorAtuando,
  entregarPagina,
  formatarMicrocentavosEmReais,
  naoEncontrada,
  podeConfigurarSecretaria,
  rotuloDoMotivo,
  TEXTO_DESLIGADA,
  TEXTO_LGPD,
} from "../secretaria-comum.ts";
import { formatarDiaHora } from "./agenda.ts";
import { type FotoDaConversa, fotosDaConversa } from "./secretaria-simulador-foto.ts";

/** Avisos que o redirecionamento do POST leva pela URL: chave fixa, nunca texto livre. */
const MENSAGENS_DA_URL = {
  respondendo:
    "A secretária ainda está respondendo à mensagem anterior. A sua mensagem foi guardada e será respondida em seguida.",
  calada:
    "A secretária está esperando você e não vai responder. Libere a conversa para ela voltar a atender.",
  liberada: "Conversa liberada. A secretária volta a responder.",
} as const;
type ChaveMensagem = keyof typeof MENSAGENS_DA_URL;
const ehChaveMensagem = (v: unknown): v is ChaveMensagem =>
  typeof v === "string" && Object.hasOwn(MENSAGENS_DA_URL, v);

const ROTULO_SUBIDA: Readonly<Record<MotivoSubida, string>> = {
  recusas_seguidas: "recusas seguidas das ferramentas",
  ferramenta_repetida: "ferramenta repetida",
  trocas_sem_resolver: "muitas trocas sem resolver",
  cliente_repetiu: "o cliente repetiu a mensagem",
  cliente_irritado: "o cliente ficou irritado",
  pedir_reforco: "a própria secretária pediu reforço",
  erro_modelo: "erro do modelo",
};

const URL_TESTAR = "/painel/secretaria/testar";

/** O texto que a mensagem leva quando o cliente mandou só a foto, sem legenda (o laço grava assim). */
const TEXTO_SO_FOTO = "(foto)";

/**
 * O texto do balão. Mensagem que trouxe foto só com o "(foto)" automático mostra apenas o link; com
 * legenda, mostra a legenda e o link logo abaixo.
 */
function corpoDoBalao(texto: string, fotosDaMensagem: readonly FotoDaConversa[]): HtmlSeguro {
  const soFoto = fotosDaMensagem.length > 0 && texto === TEXTO_SO_FOTO;
  return html`${soFoto ? "" : html`<p>${texto}</p>`}${fotosDaMensagem.map(linkDaFoto)}`;
}

/**
 * "(foto)" com o link para vê-la. A imagem mora na página do orçamento (só ela é servida); uma foto
 * que ainda não foi ligada a um pedido não tem para onde levar, e a mensagem diz isso.
 */
function linkDaFoto(f: FotoDaConversa): HtmlSeguro {
  return f.orcamentoId === null
    ? html`<p class="pn-balao-foto">(foto) Guardada. Você poderá vê-la quando o pedido de orçamento for registrado.</p>`
    : html`<p class="pn-balao-foto">(foto) <a href="/painel/orcamentos/${f.orcamentoId}/fotos/${f.id}">Ver a foto</a></p>`;
}

/**
 * O simulador do painel: o dono (ou o administrador atuando) conversa como se fosse um cliente. A
 * página não tem JavaScript: cada mensagem é um POST que roda o turno inteiro (síncrono, até
 * 150 s) e volta por redirecionamento (POST, 303, GET). A empresa vem SEMPRE da sessão; a conversa
 * da URL só vale se for DESTA empresa e de teste (senão 404, a mesma resposta para as duas
 * coisas). Nada do que o cliente de teste ou a secretária dizem vai para o log.
 */
export function registrarSecretariaSimulador(app: FastifyInstance): void {
  const guarda = { preHandler: exigirConfigurador };

  /** A conversa da URL, só se é desta empresa, de teste e do simulador. */
  async function conversaDeTeste(req: FastifyRequest, id: unknown): Promise<Conversa | null> {
    const conversaId = lerUuid(id);
    if (conversaId === null) {
      return null;
    }
    const conversa = await lerConversa(empresaDaConfiguracao(req), conversaId);
    if (conversa === null || !conversa.teste || conversa.canal !== "simulador") {
      return null;
    }
    return conversa;
  }

  const naoAchou = (reply: FastifyReply): FastifyReply =>
    naoEncontrada(
      reply,
      "Conversa não encontrada",
      "Esta conversa de teste não foi encontrada na sua empresa.",
    );

  // -------------------------------------------------------------------------------------------
  // Página
  // -------------------------------------------------------------------------------------------

  interface Estado {
    readonly status?: number;
    readonly conversa: Conversa | null;
    readonly erroGeral?: string;
    readonly erroTexto?: string;
    readonly texto?: string;
    readonly mensagem?: ChaveMensagem;
  }

  /** A situação da secretária para a faixa da página. Falha: `null` e o log leva só o tipo do erro. */
  async function situacaoSegura(req: FastifyRequest, empresaId: EmpresaId) {
    return lerSituacao(empresaId).catch((erro: unknown) => {
      const nome = (erro as { name?: unknown }).name;
      req.log.warn(
        { tipo: typeof nome === "string" ? nome : "Error" },
        "situação da secretária indisponível",
      );
      return null;
    });
  }

  async function desenhar(
    req: FastifyRequest,
    reply: FastifyReply,
    e: Estado,
  ): Promise<FastifyReply> {
    const sessao = sessaoDaRequisicao(req);
    const empresaId = empresaDaConfiguracao(req);
    const { secretaria } = req.server.painel;

    if (secretaria === null) {
      return entregarPagina(req, reply, {
        titulo: "Testar a secretária",
        conteudo: () =>
          html`<div class="ax-cartao"><p class="ax-intro">${TEXTO_DESLIGADA}</p><p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a></p></div>`,
      });
    }

    const [config, empresa, conversas, situacao] = await Promise.all([
      lerConfigSecretaria(empresaId),
      lerEmpresa(empresaId),
      conversasDeTeste(empresaId, 20),
      situacaoSegura(req, empresaId),
    ]);
    // Desligada, ou ligada sem o mínimo: a faixa avisa que o cliente de verdade não recebe resposta.
    // Falha na leitura: a página segue sem a faixa (informação de apoio).
    const faixaDaLigacao =
      situacao === null || situacao.atende
        ? ""
        : html`<div class="ax-aviso" role="note">${situacao.ligada ? TEXTO_SIMULADOR_PARADA : TEXTO_SIMULADOR_DESLIGADA}</div>`;
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    const nomeAtendente = config.nomeAtendente ?? "Secretária";
    const conversa = e.conversa;
    const encerrada = conversa !== null && conversa.janelaFim.getTime() <= Date.now();

    const mensagens = conversa === null ? [] : await transcricao(empresaId, conversa.id);
    // Fotos da conversa (só ids): o link "(foto)" aparece na mensagem que a trouxe. Informação de
    // apoio: se falhar, a conversa continua aparecendo sem os links.
    const fotos =
      conversa === null || !conversa.orcamentosLigados
        ? []
        : await fotosDaConversa(empresaId, conversa.id).catch((erro: unknown) => {
            const nome = (erro as { name?: unknown }).name;
            req.log.warn(
              { tipo: typeof nome === "string" ? nome : "Error" },
              "fotos da conversa de teste indisponíveis",
            );
            return [] as FotoDaConversa[];
          });
    // O custo é da Axiordos: só o administrador atuando lê. Papel conferido ANTES da leitura.
    const custo =
      conversa !== null && ehAdministradorAtuando(sessao)
        ? await custoDaConversa(empresaId, conversa.id)
        : null;

    return entregarPagina(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Testar a secretária",
      largura: "larga",
      conteudo: (
        csrf,
      ) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}${e.mensagem ? avisoOk(MENSAGENS_DA_URL[e.mensagem]) : ""}
${faixaDaLigacao}
<div class="ax-aviso" role="note">${TEXTO_LGPD}</div>
<section class="ax-cartao pn-bloco">
<h2>Conversas de teste</h2>
${formulario({ acao: `${URL_TESTAR}/nova`, csrf, filhos: botao("Nova conversa de teste") })}
${
  conversas.length === 0
    ? html`<p class="ax-nota">Ainda não há conversas de teste. Comece uma nova.</p>`
    : html`<ul class="pn-avisos">
${conversas.map(
  (c) =>
    html`<li class="pn-aviso"><a href="${URL_TESTAR}/${c.id}">Teste de ${formatarDiaHora(c.abertaEm, fuso)}</a> ${c.estado === "precisa_do_dono" ? html`<span class="ax-selo alerta">precisa de você</span>` : ""}${c.id === conversa?.id ? html` <span class="ax-selo">aberta</span>` : ""}</li>`,
)}
</ul>`
}
</section>
${
  conversa === null
    ? ""
    : html`<section class="ax-cartao pn-bloco">
<h2>Conversa de teste</h2>
${
  mensagens.length === 0
    ? html`<p class="ax-nota">Ninguém escreveu ainda. Diga “oi” como se fosse um cliente.</p>`
    : html`<ol class="pn-chat">
${mensagens.map(
  (m) =>
    html`<li class="pn-balao ${m.autor}"><span class="pn-balao-autor">${m.autor === "cliente" ? "Cliente de teste" : nomeAtendente}</span>${corpoDoBalao(m.texto, m.autor === "cliente" ? fotos.filter((f) => f.mensagemSeq === m.seq) : [])}</li>`,
)}
</ol>`
}
${
  conversa.estado === "precisa_do_dono"
    ? html`<div class="ax-aviso erro" role="status">
<p>Esta conversa precisa de você: ${rotuloDoMotivo(conversa.motivoDono)}. A secretária fica calada até você liberar.</p>
${formulario({ acao: `${URL_TESTAR}/${conversa.id}/liberar`, csrf, filhos: botao("Liberar a secretária", "linha") })}
</div>`
    : ""
}
${
  encerrada
    ? html`<p class="ax-nota">Esta conversa de teste terminou (passaram 24 horas). Comece uma nova conversa.</p>`
    : formulario({
        acao: `${URL_TESTAR}/${conversa.id}/mensagem`,
        csrf,
        filhos: html`${campoAreaTexto({ nome: "texto", rotulo: "Escreva como se fosse um cliente", valor: e.texto ?? "", ...(e.erroTexto ? { erro: e.erroTexto } : {}), maximo: MENSAGEM_TEXTO_MAX, linhas: 4, obrigatorio: true, ajuda: "A resposta pode levar alguns segundos." })}
${botao("Enviar")}`,
      })
}
${
  !encerrada && conversa.orcamentosLigados
    ? html`<h3>Enviar uma foto</h3>
<form method="post" action="${URL_TESTAR}/${conversa.id}/foto" enctype="multipart/form-data">${campoCsrf(csrf)}<label class="ax-campo"><span>Foto (JPEG, PNG ou WebP, até 5 MB)</span>
<input type="file" name="foto" accept="image/jpeg,image/png,image/webp" required>
<span class="pn-ajuda">A secretária não vê a foto: ela vai para você, junto com o pedido de orçamento.</span></label>
${campoTexto({ nome: "texto", rotulo: "Legenda (opcional)", valor: "", obrigatorio: false, maximo: MENSAGEM_TEXTO_MAX })}
${botao("Enviar foto", "linha")}</form>`
    : ""
}
</section>`
}
${custo === null || conversa === null ? "" : blocoDeCusto(conversa, custo, fuso)}
<p class="pn-links"><a href="/painel/secretaria">Configurar a secretária</a><a href="/painel/secretaria/dono">Falar como dono</a><a href="/painel/secretaria/avisos">Avisos</a></p>`,
    });
  }

  function blocoDeCusto(
    conversa: Conversa,
    custo: NonNullable<Awaited<ReturnType<typeof custoDaConversa>>>,
    fuso: string,
  ): HtmlSeguro {
    const soma = (f: (c: (typeof custo.chamadas)[number]) => number): number =>
      custo.chamadas.reduce((t, c) => t + f(c), 0);
    return html`<section class="ax-cartao pn-bloco">
<h2>Custo desta conversa (só para a Axiordos)</h2>
<dl class="pn-dados">
<dt>Modelo atual</dt><dd>${conversa.modeloAtual}</dd>
<dt>Subida de modelo</dt><dd>${
      conversa.subiuEm === null
        ? "Não subiu"
        : html`Subiu em ${formatarDiaHora(conversa.subiuEm, fuso)}${conversa.motivoSubida ? html`, motivo: ${ROTULO_SUBIDA[conversa.motivoSubida]}` : ""}`
    }</dd>
<dt>Chamadas ao modelo</dt><dd class="pn-hora">${custo.chamadas.length}</dd>
<dt>Tokens de entrada</dt><dd class="pn-hora">${soma((c) => c.tokensEntrada)}</dd>
<dt>Tokens de saída</dt><dd class="pn-hora">${soma((c) => c.tokensSaida)}</dd>
<dt>Cache lido</dt><dd class="pn-hora">${soma((c) => c.tokensCacheLeitura)}</dd>
<dt>Cache gravado</dt><dd class="pn-hora">${soma((c) => c.tokensCacheEscrita5m + c.tokensCacheEscrita1h)}</dd>
<dt>Custo</dt><dd class="pn-hora">${formatarMicrocentavosEmReais(custo.custoMicrocentavos)}</dd>
<dt>Alerta de custo</dt><dd>${conversa.alertaCustoEm === null ? "Não atingido" : html`Atingido em ${formatarDiaHora(conversa.alertaCustoEm, fuso)}`}</dd>
</dl>
</section>`;
  }

  app.get<{ Querystring: { msg?: unknown } }>(URL_TESTAR, guarda, async (req, reply) => {
    const pronta = await prepararSimulador(req, reply);
    if (pronta !== null) {
      return pronta;
    }
    return desenhar(req, reply, { conversa: null });
  });

  app.get<{ Params: { conversaId: string }; Querystring: { msg?: unknown } }>(
    `${URL_TESTAR}/:conversaId`,
    guarda,
    async (req, reply) => {
      const conversa = await conversaDeTeste(req, req.params.conversaId);
      if (conversa === null) {
        return naoAchou(reply);
      }
      const pronta = await prepararSimulador(req, reply);
      if (pronta !== null) {
        return pronta;
      }
      return desenhar(req, reply, {
        conversa,
        ...(ehChaveMensagem(req.query.msg) ? { mensagem: req.query.msg } : {}),
      });
    },
  );

  /**
   * Antes de mostrar: sem nome de atendente configurado, leva à configuração (a não ser que a
   * secretária esteja desligada, que é um fato do ambiente e a página diz isso). `null` = seguir.
   */
  async function prepararSimulador(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | null> {
    if (req.server.painel.secretaria === null) {
      return null;
    }
    const config = await lerConfigSecretaria(empresaDaConfiguracao(req));
    return config.nomeAtendente === null
      ? reply.redirect("/painel/secretaria?aviso=configurar", 303)
      : null;
  }

  // -------------------------------------------------------------------------------------------
  // Nova conversa
  // -------------------------------------------------------------------------------------------

  app.post(`${URL_TESTAR}/nova`, guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const sessao = sessaoDaRequisicao(req);
    if (req.server.painel.secretaria === null) {
      return reply.redirect(URL_TESTAR, 303);
    }
    const [dados, config] = await Promise.all([
      lerDadosDaEmpresa(empresaId),
      lerConfigSecretaria(empresaId),
    ]);
    if (config.nomeAtendente === null) {
      return reply.redirect("/painel/secretaria?aviso=configurar", 303);
    }
    if (dados === null || !dados.ativa) {
      return desenhar(req, reply, {
        status: 503,
        conversa: null,
        erroGeral: "A secretária não pode atender esta empresa agora.",
      });
    }
    // Orçamentos ligados, lido agora e congelado na abertura, como a secretária faz pela porta de
    // canal. Se não leu, abre sem eles (a conversa atende como sempre atendeu); só o tipo do erro
    // vai ao log.
    let ligados = false;
    try {
      ligados = await orcamentosLigados(empresaId);
    } catch (erro) {
      const nome = (erro as { name?: unknown }).name;
      req.log.warn(
        { tipo: typeof nome === "string" ? nome : "Error" },
        "falha ao ler se os orçamentos estão ligados; conversa de teste aberta sem eles",
      );
    }
    // O mesmo contexto congelado que a secretária monta ao abrir uma conversa pela porta de canal
    // (o teste T2 confere que são iguais). O telefone é um número do prefixo reservado dos testes.
    // As respostas do negócio, do mesmo jeito que a porta de canal lê (fatia 2.1c-3): se não leu, abre
    // sem elas e só o tipo do erro vai ao log.
    let respostas: { pergunta: string; texto: string }[] = [];
    try {
      respostas = (
        await criarRespostas({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() }).respostasAtivas(
          empresaId,
        )
      ).map((r) => ({ pergunta: r.pergunta, texto: r.texto }));
    } catch (erro) {
      const nome = (erro as { name?: unknown }).name;
      req.log.warn(
        { tipo: typeof nome === "string" ? nome : "Error" },
        "falha ao ler as respostas do negócio; conversa de teste aberta sem elas",
      );
    }
    const aberta = await abrirOuAcharConversa({
      empresaId,
      canal: "simulador",
      telefone: novoTelefoneDeTeste(),
      iniciadaPor: sessao.contaId,
      modeloInicial: modeloInicial(req.server.painel.configSecretaria),
      contextoEmpresa: montarContextoDaConversa(
        dados,
        config,
        config.nomeAtendente,
        ligados,
        respostas,
      ),
      versaoPrompt: VERSAO_DO_PROMPT,
      ...(ligados ? { orcamentosLigados: true } : {}),
    });
    if (!aberta.ok) {
      return desenhar(req, reply, {
        status: aberta.motivo === "empresa_inativa" ? 503 : 400,
        conversa: null,
        erroGeral: "Não foi possível começar a conversa de teste.",
      });
    }
    return reply.redirect(`${URL_TESTAR}/${aberta.conversa.id}`, 303);
  });

  // -------------------------------------------------------------------------------------------
  // Mensagem do cliente de teste
  // -------------------------------------------------------------------------------------------

  app.post<{ Params: { conversaId: string } }>(
    `${URL_TESTAR}/:conversaId/mensagem`,
    guarda,
    async (req, reply) => {
      const empresaId = empresaDaConfiguracao(req);
      const sessao = sessaoDaRequisicao(req);
      const conversa = await conversaDeTeste(req, req.params.conversaId);
      if (conversa === null) {
        return naoAchou(reply);
      }
      const { secretaria } = req.server.painel;
      if (secretaria === null) {
        return reply.redirect(URL_TESTAR, 303);
      }
      const bruto = textoDoCorpo(req.body, "texto");
      const texto = bruto.replace(/\r\n?/g, "\n").trim();
      if (texto === "") {
        return desenhar(req, reply, {
          status: 400,
          conversa,
          erroTexto: "Escreva uma mensagem.",
        });
      }
      if (texto.length > MENSAGEM_TEXTO_MAX) {
        return desenhar(req, reply, {
          status: 400,
          conversa,
          texto,
          erroTexto: `Use no máximo ${MENSAGEM_TEXTO_MAX.toLocaleString("pt-BR")} letras.`,
        });
      }
      if (conversa.janelaFim.getTime() <= Date.now()) {
        return desenhar(req, reply, {
          status: 409,
          conversa,
          erroGeral: "Esta conversa de teste terminou. Comece uma nova conversa.",
        });
      }
      const telefone = await telefoneDaConversa(empresaId, conversa.id);
      if (telefone === null) {
        return naoAchou(reply);
      }

      const r = await secretaria.receber({
        empresaId,
        canal: "simulador",
        telefone,
        texto,
        iniciadaPor: sessao.contaId,
      });

      switch (r.situacao) {
        case "respondida":
          return reply.redirect(`${URL_TESTAR}/${r.conversaId}`, 303);
        case "na_fila":
          return reply.redirect(`${URL_TESTAR}/${r.conversaId}?msg=respondendo`, 303);
        case "calada":
          return reply.redirect(`${URL_TESTAR}/${r.conversaId}?msg=calada`, 303);
        case "recusada":
          switch (r.motivo) {
            case "nao_configurada":
              return reply.redirect("/painel/secretaria?aviso=configurar", 303);
            case "nao_ligada":
              return reply.redirect("/painel/secretaria", 303);
            case "limite_simulador":
              return desenhar(req, reply, {
                status: 429,
                conversa,
                texto,
                erroGeral: `Você chegou ao limite de mensagens de teste de hoje (${req.server.painel.configSecretaria.simuladorPorDia}). O limite protege o custo da Axiordos e volta amanhã. Suas conversas de teste continuam salvas.`,
              });
            case "desligada":
              return desenhar(req, reply, {
                status: 503,
                conversa,
                texto,
                erroGeral: "A secretária está desligada para esta empresa.",
              });
            case "dado_invalido":
              return desenhar(req, reply, {
                status: 400,
                conversa,
                texto,
                erroGeral:
                  "Não foi possível enviar esta mensagem. Confira o texto e tente de novo.",
              });
            case "duplicada":
              return desenhar(req, reply, {
                status: 409,
                conversa,
                erroGeral: "Esta mensagem já foi recebida.",
              });
            default: {
              const _exaustivo: never = r.motivo;
              return _exaustivo;
            }
          }
        default: {
          const _exaustivo: never = r;
          return _exaustivo;
        }
      }
    },
  );

  // -------------------------------------------------------------------------------------------
  // Liberar
  // -------------------------------------------------------------------------------------------

  app.post<{ Params: { conversaId: string } }>(
    `${URL_TESTAR}/:conversaId/liberar`,
    guarda,
    async (req, reply) => {
      const sessao = sessaoDaRequisicao(req);
      const conversa = await conversaDeTeste(req, req.params.conversaId);
      if (conversa === null) {
        return naoAchou(reply);
      }
      // Quem libera é o dono ou o administrador atuando: papel conferido antes de escrever.
      if (!podeConfigurarSecretaria(sessao)) {
        return reply
          .code(403)
          .type("text/html; charset=utf-8")
          .send(paginaErro(403, "Acesso negado", "Você não tem permissão para ver esta página."));
      }
      await liberarConversa(empresaDaConfiguracao(req), conversa.id, sessao.contaId);
      return reply.redirect(`${URL_TESTAR}/${conversa.id}?msg=liberada`, 303);
    },
  );
}
