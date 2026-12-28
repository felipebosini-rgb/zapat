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
import { lerUuid } from "../../dominio/uuid.ts";
import { type Erros, errosDeCampo, temCaractereDeControle, textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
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
  };
}

/** Valida o formulário de serviço. Duração em minutos inteiros e preço em centavos inteiros (R13). */
function validarServico(
  corpo: unknown,
): { ok: true; dados: DadosServico } | { ok: false; valores: Valores; erros: Erros } {
  const valores = valoresDoCorpo(corpo);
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

  if (!base.success || Object.keys(erros).length > 0) {
    return { ok: false, valores, erros };
  }
  return {
    ok: true,
    dados: {
      nome: base.data.nome,
      descricao: base.data.descricao === "" ? null : base.data.descricao,
      duracaoMin,
      precoCentavos,
    },
  };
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
  ): HtmlSeguro {
    return formulario({
      acao,
      csrf,
      filhos: html`${campoTexto({ nome: "nome", rotulo: "Nome do serviço", valor: valores.nome ?? "", ...(erros.nome ? { erro: erros.nome } : {}), maximo: 120, autocomplete: "off", ajuda: "Exemplo: Corte feminino." })}
${campoAreaTexto({ nome: "descricao", rotulo: "Descrição (se quiser)", valor: valores.descricao ?? "", ...(erros.descricao ? { erro: erros.descricao } : {}), maximo: 500, ajuda: "Uma frase que ajude o cliente a entender o serviço." })}
${campoTexto({ nome: "duracao", rotulo: "Duração em minutos", valor: valores.duracao ?? "", ...(erros.duracao ? { erro: erros.duracao } : {}), numerico: true, modo: "numeric", maximo: 4, autocomplete: "off", ajuda: `De ${DURACAO_MIN} a ${DURACAO_MAX} minutos. Exemplo: 45.` })}
${campoTexto({ nome: "preco", rotulo: "Preço em reais", valor: valores.preco ?? "", ...(erros.preco ? { erro: erros.preco } : {}), numerico: true, modo: "decimal", maximo: 20, autocomplete: "off", ajuda: "Escreva com vírgula. Exemplo: 90,50. Para serviço de graça, escreva 0." })}
${botao(textoBotao)}`,
    });
  }

  app.get<{ Querystring: { ok?: unknown } }>("/painel/servicos", guarda, async (req, reply) => {
    const servicos = await listarServicos(empresaDaConfiguracao(req));
    const sucesso = ehChaveSucesso(req.query.ok) ? req.query.ok : null;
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
<thead><tr><th scope="col">Serviço</th><th scope="col" class="num">Duração</th><th scope="col" class="num">Preço</th><th scope="col">Situação</th><th scope="col"><span class="ax-oculto">Ações</span></th></tr></thead>
<tbody>
${servicos.map((s) => linhaServico(s, csrf))}
</tbody></table>`
}
</section>`,
    });
  });

  app.get("/painel/servicos/novo", guarda, async (req, reply) =>
    entregar(req, reply, {
      titulo: "Novo serviço",
      conteudo: (csrf) =>
        html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", { duracao: "30" }, {}, "Criar serviço")}</div>`,
    }),
  );

  app.post("/painel/servicos/novo", guarda, async (req, reply) => {
    const v = validarServico(req.body);
    if (!v.ok) {
      return entregar(req, reply, {
        status: 400,
        titulo: "Novo serviço",
        conteudo: (csrf) =>
          html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", v.valores, v.erros, "Criar serviço")}</div>`,
      });
    }
    const r = await criarServico(
      empresaDaConfiguracao(req),
      sessaoDaRequisicao(req).contaId,
      v.dados,
    );
    if (!r.ok) {
      return entregar(req, reply, {
        status: 409,
        titulo: "Novo serviço",
        conteudo: (csrf) =>
          html`<div class="ax-cartao">${formularioServico(csrf, "/painel/servicos/novo", valoresDeServico(v.dados), { nome: "Já existe um serviço com este nome." }, "Criar serviço")}</div>`,
      });
    }
    return reply.redirect("/painel/servicos?ok=servico_criado", 303);
  });

  /** Id da URL: UUID válido, senão 404 (sem consultar o banco). */
  function idDaUrl(req: FastifyRequest): string | null {
    return lerUuid((req.params as { id?: unknown }).id);
  }

  function paginaEdicao(
    req: FastifyRequest,
    reply: FastifyReply,
    s: Servico,
    e: { status?: number; sucesso?: ChaveSucesso; valores?: Valores; erros?: Erros },
  ): FastifyReply {
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Editar serviço",
      conteudo: (csrf) => html`${aviso(e.sucesso ?? null)}
<div class="ax-cartao">
<p class="pn-links">${s.ativo ? html`<span class="ax-selo ok">Ativo</span>` : html`<span class="ax-selo vazado">Desativado</span>`}</p>
${formularioServico(csrf, `/painel/servicos/${s.id}`, e.valores ?? valoresDeServico(s), e.erros ?? {}, "Salvar")}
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
    const v = validarServico(req.body);
    if (!v.ok) {
      return paginaEdicao(req, reply, s, { status: 400, valores: v.valores, erros: v.erros });
    }
    const r = await alterarServico(empresaId, sessaoDaRequisicao(req).contaId, id, v.dados);
    if (r === "nao_encontrado") {
      return naoEncontrado(reply, "serviço");
    }
    if (r === "nome_repetido") {
      return paginaEdicao(req, reply, s, {
        status: 409,
        valores: valoresDeServico(v.dados),
        erros: { nome: "Já existe outro serviço com este nome." },
      });
    }
    const chave = r === "ok_cobranca_desligada" ? "servico_salvo_sem_cobranca" : "servico_salvo";
    return reply.redirect(`/painel/servicos/${id}?ok=${chave}`, 303);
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

function linhaServico(s: Servico, csrf: string): HtmlSeguro {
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
