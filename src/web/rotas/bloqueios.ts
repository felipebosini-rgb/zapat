import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  agendaDoDia,
  criarBloqueio,
  lerProfissional,
  listarProfissionais,
  removerBloqueio,
} from "../../db/agenda.ts";
import { lerEmpresa } from "../../db/configuracao.ts";
import { diaDeHoje, instanteLocal } from "../../db/disponibilidade.ts";
import {
  DESCRICAO_BLOQUEIO_MAX,
  ehHoraLocal,
  lerDia,
  lerTextoObrigatorio,
  lerTextoOpcional,
  TITULO_BLOQUEIO_MAX,
} from "../../dominio/agenda.ts";
import { temCaractereDeControle } from "../../dominio/texto.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  caixaSimples,
  campoAreaTexto,
  campoSelecao,
  campoTexto,
  formulario,
} from "../formularios.ts";
import { empresaDaConfiguracao, exigirConfigurador, sessaoDaRequisicao } from "../guardas.ts";
import { html } from "../html.ts";
import {
  comQuery,
  descreverPeriodo,
  diaPorExtenso,
  entregarPagina,
  idDaUrl,
  paginaNaoEncontrada,
  parametro,
  somarDias,
} from "./agenda.ts";

const SO_TEXTO = "Use só letras, números e pontuação.";

const SUCESSOS = {
  criado: "Compromisso criado.",
  removido: "Compromisso removido.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

const TITULO_DA_TELA = "Compromisso pessoal (não aparece para clientes)";

interface Valores {
  profissional: string;
  data: string;
  dia_inteiro: string;
  inicio: string;
  fim: string;
  titulo: string;
  descricao: string;
}

/**
 * Compromissos pessoais no painel (folga, dentista, almoço): listar o dia, criar (com hora ou o
 * dia inteiro) e remover. Dono ou administrador atuando; funcionário 403. O compromisso que cobre
 * um agendamento é recusado pelo banco.
 */
export function registrarBloqueios(app: FastifyInstance): void {
  const { config } = app.painel;
  const guarda = { preHandler: exigirConfigurador };
  const entregar = (
    req: FastifyRequest,
    reply: FastifyReply,
    p: Parameters<typeof entregarPagina>[3],
  ) => entregarPagina(config, req, reply, { sobretitulo: "Agenda", ...p });

  // ---------------------------------------------------------------------------------------
  // Lista do dia
  // ---------------------------------------------------------------------------------------

  app.get("/painel/bloqueios", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const [empresa, hoje] = await Promise.all([lerEmpresa(empresaId), diaDeHoje(empresaId)]);
    if (empresa === null || hoje === null) {
      return paginaNaoEncontrada(
        reply,
        "Empresa não encontrada",
        "Esta empresa não foi encontrada.",
      );
    }
    const dia = lerDia(parametro(req, "data")) ?? hoje;
    const { bloqueios } = await agendaDoDia(empresaId, { dia });
    const ok = parametro(req, "ok");
    return entregar(req, reply, {
      titulo: "Compromissos pessoais",
      largura: "larga",
      conteudo: (csrf) => html`${ehChaveSucesso(ok) ? avisoOk(SUCESSOS[ok]) : ""}
<section class="ax-cartao">
<h2 class="ax-titulo-secao">${diaPorExtenso(dia)}</h2>
<p class="ax-nota">Aqui ficam folgas, idas ao médico e outros compromissos. Os clientes não veem nada disso.</p>
<p class="pn-links">
<a href="${comQuery("/painel/bloqueios", { data: somarDias(dia, -1) })}">Dia anterior</a>
<a href="${comQuery("/painel/bloqueios", { data: somarDias(dia, 1) })}">Próximo dia</a>
<a class="ax-botao" href="${comQuery("/painel/bloqueios/novo", { data: dia })}">Novo compromisso</a>
</p>
${
  bloqueios.length === 0
    ? html`<p class="ax-nota">Nenhum compromisso pessoal neste dia.</p>`
    : html`<table class="ax-tabela">
<thead><tr><th scope="col">Hora</th><th scope="col">Profissional</th><th scope="col">Compromisso</th><th scope="col"><span class="ax-oculto">Ações</span></th></tr></thead>
<tbody>
${bloqueios.map((b) => html`<tr><td class="pn-hora">${descreverPeriodo(b.inicio, b.fim, empresa.fusoHorario, dia)}</td><td>${b.profissionalNome}</td><td>${b.titulo}${b.descricao ? html` <span class="ax-nota">${b.descricao}</span>` : ""}</td><td>${formulario({ acao: `/painel/bloqueios/${b.id}/remover`, csrf, filhos: html`<input type="hidden" name="data" value="${dia}">${botao("Remover", "linha")}` })}</td></tr>`)}
</tbody></table>`
}
</section>
<p class="pn-links"><a href="${comQuery("/painel/agenda", { data: dia })}">Voltar para a agenda</a></p>`,
    });
  });

  // ---------------------------------------------------------------------------------------
  // Novo
  // ---------------------------------------------------------------------------------------

  async function paginaNovo(
    req: FastifyRequest,
    reply: FastifyReply,
    e: { status?: number; erroGeral?: string; erros?: Record<string, string>; valores: Valores },
  ): Promise<FastifyReply> {
    const profissionais = (await listarProfissionais(empresaDaConfiguracao(req))).filter(
      (p) => p.ativo,
    );
    const v = e.valores;
    const erros = e.erros ?? {};
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: TITULO_DA_TELA,
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
${
  profissionais.length === 0
    ? html`<p class="ax-nota">Cadastre um profissional antes. <a href="/painel/profissionais/novo">Cadastrar profissional</a>.</p>`
    : formulario({
        acao: "/painel/bloqueios/novo",
        csrf,
        filhos: html`${campoSelecao({ nome: "profissional", rotulo: "Profissional", opcoes: [{ valor: "", texto: "Escolha o profissional" }, ...profissionais.map((p) => ({ valor: p.id, texto: p.nome }))], selecionado: v.profissional, ...(erros.profissional ? { erro: erros.profissional } : {}) })}
${campoTexto({ nome: "data", rotulo: "Dia", tipo: "date", valor: v.data, ...(erros.data ? { erro: erros.data } : {}) })}
${caixaSimples({ nome: "dia_inteiro", valor: "1", texto: "O dia inteiro", marcada: v.dia_inteiro === "1" })}
${campoTexto({ nome: "inicio", rotulo: "Hora de início", tipo: "time", valor: v.inicio, obrigatorio: false, ...(erros.inicio ? { erro: erros.inicio } : {}), ajuda: "Deixe em branco se marcou o dia inteiro." })}
${campoTexto({ nome: "fim", rotulo: "Hora de fim", tipo: "time", valor: v.fim, obrigatorio: false, ...(erros.fim ? { erro: erros.fim } : {}) })}
${campoTexto({ nome: "titulo", rotulo: "Título", valor: v.titulo, ...(erros.titulo ? { erro: erros.titulo } : {}), maximo: TITULO_BLOQUEIO_MAX, autocomplete: "off", ajuda: "Exemplo: Dentista. Só você vê. Não aparece para clientes." })}
${campoAreaTexto({ nome: "descricao", rotulo: "Descrição (se quiser)", valor: v.descricao, ...(erros.descricao ? { erro: erros.descricao } : {}), maximo: DESCRICAO_BLOQUEIO_MAX })}
${botao("Criar compromisso")}`,
      })
}
</div>
<p class="pn-links"><a href="${comQuery("/painel/bloqueios", { data: lerDia(v.data) ?? undefined })}">Voltar para os compromissos</a></p>`,
    });
  }

  app.get("/painel/bloqueios/novo", guarda, async (req, reply) => {
    const hoje = await diaDeHoje(empresaDaConfiguracao(req));
    const data = lerDia(parametro(req, "data")) ?? hoje ?? "";
    return paginaNovo(req, reply, {
      valores: {
        profissional: lerUuid(parametro(req, "profissional")) ?? "",
        data,
        dia_inteiro: "",
        inicio: "",
        fim: "",
        titulo: "",
        descricao: "",
      },
    });
  });

  app.post("/painel/bloqueios/novo", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const valores: Valores = {
      profissional: textoDoCorpo(req.body, "profissional"),
      data: textoDoCorpo(req.body, "data"),
      dia_inteiro: textoDoCorpo(req.body, "dia_inteiro") === "1" ? "1" : "",
      inicio: textoDoCorpo(req.body, "inicio").trim(),
      fim: textoDoCorpo(req.body, "fim").trim(),
      titulo: textoDoCorpo(req.body, "titulo"),
      descricao: textoDoCorpo(req.body, "descricao"),
    };
    const pid = lerUuid(valores.profissional);
    const profissional = pid === null ? null : await lerProfissional(empresaId, pid);
    if (pid === null || profissional === null) {
      return paginaNaoEncontrada(
        reply,
        "Profissional não encontrado",
        "Este profissional não foi encontrado na sua empresa.",
      );
    }
    const erros: Record<string, string> = {};
    const dia = lerDia(valores.data);
    if (dia === null) {
      erros.data = "Escolha o dia.";
    }
    const titulo = lerTextoObrigatorio(valores.titulo, TITULO_BLOQUEIO_MAX);
    if (titulo === null) {
      erros.titulo = temCaractereDeControle(valores.titulo)
        ? SO_TEXTO
        : `Informe o título, com até ${TITULO_BLOQUEIO_MAX} letras.`;
    }
    const descricao = lerTextoOpcional(valores.descricao, DESCRICAO_BLOQUEIO_MAX, true);
    if (descricao === undefined) {
      erros.descricao = temCaractereDeControle(valores.descricao, true)
        ? SO_TEXTO
        : `Use no máximo ${DESCRICAO_BLOQUEIO_MAX} letras.`;
    }
    const diaInteiro = valores.dia_inteiro === "1";
    if (!diaInteiro) {
      if (!ehHoraLocal(valores.inicio)) {
        erros.inicio = "Informe a hora de início. Exemplo: 14:00.";
      }
      if (!ehHoraLocal(valores.fim)) {
        erros.fim = "Informe a hora de fim. Exemplo: 15:30.";
      }
    }
    if (
      dia === null ||
      titulo === null ||
      descricao === undefined ||
      Object.keys(erros).length > 0
    ) {
      return paginaNovo(req, reply, { status: 400, valores, erros });
    }

    let quando: { tipo: "dia"; dia: string } | { tipo: "instantes"; inicio: Date; fim: Date };
    if (diaInteiro) {
      quando = { tipo: "dia", dia };
    } else {
      const inicio = await instanteLocal(empresaId, dia, valores.inicio);
      const fim = await instanteLocal(empresaId, dia, valores.fim);
      if (inicio === null || fim === null || fim.getTime() <= inicio.getTime()) {
        return paginaNovo(req, reply, {
          status: 400,
          valores,
          erros: { fim: "A hora de fim precisa ser depois da hora de início." },
        });
      }
      quando = { tipo: "instantes", inicio, fim };
    }

    const r = await criarBloqueio(empresaId, sessaoDaRequisicao(req).contaId, {
      profissionalId: pid,
      quando,
      titulo,
      descricao,
    });
    if (r.ok) {
      return reply.redirect(`/painel/bloqueios?data=${dia}&ok=criado`, 303);
    }
    switch (r.motivo) {
      case "sobre_agendamento":
        return paginaNovo(req, reply, {
          status: 409,
          valores,
          erroGeral:
            "Já há cliente marcado nesse horário. Cancele ou remarque o cliente antes de criar o compromisso.",
        });
      case "profissional_inexistente":
        return paginaNaoEncontrada(
          reply,
          "Profissional não encontrado",
          "Este profissional não foi encontrado na sua empresa.",
        );
      case "dados_invalidos":
        return paginaNovo(req, reply, {
          status: 400,
          valores,
          erroGeral: "Confira o dia e as horas. O compromisso precisa durar pelo menos 5 minutos.",
        });
      default: {
        const _exaustivo: never = r.motivo;
        return _exaustivo;
      }
    }
  });

  // ---------------------------------------------------------------------------------------
  // Remover
  // ---------------------------------------------------------------------------------------

  app.post("/painel/bloqueios/:id/remover", guarda, async (req, reply) => {
    const id = idDaUrl(req);
    const achou =
      id === null
        ? false
        : await removerBloqueio(empresaDaConfiguracao(req), sessaoDaRequisicao(req).contaId, id);
    if (!achou) {
      return paginaNaoEncontrada(
        reply,
        "Compromisso não encontrado",
        "Este compromisso não foi encontrado na sua empresa.",
      );
    }
    const dia = lerDia(textoDoCorpo(req.body, "data"));
    return reply.redirect(
      comQuery("/painel/bloqueios", { data: dia ?? undefined, ok: "removido" }),
      303,
    );
  });
}
