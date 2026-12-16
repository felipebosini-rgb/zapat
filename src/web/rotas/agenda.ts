import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from "fastify";
import type { ConfigPainel } from "../../config.ts";
import {
  type Agendamento,
  agendaDoDia,
  cancelar,
  detalheAgendamento,
  type EventoHistorico,
  lerAgendamento,
  lerProfissional,
  listarProfissionais,
  marcar,
  type Profissional,
  remarcar,
} from "../../db/agenda.ts";
import { type AlvoEmpresa, empresaDoAlvo, profissionalDoAlvo } from "../../db/com-empresa.ts";
import {
  lerAntecedencia,
  lerEmpresa,
  lerServico,
  listarServicos,
  salvarAntecedencia,
} from "../../db/configuracao.ts";
import { agoraDoBanco, diaDeHoje, horariosLivres } from "../../db/disponibilidade.ts";
import {
  CLIENTE_NOME_MAX,
  HORIZONTE_DIAS,
  lerDia,
  lerTextoObrigatorio,
  lerTextoOpcional,
  MOTIVO_CANCELAMENTO_MAX,
  type MotivoRecusa,
  OBSERVACAO_MAX,
} from "../../dominio/agenda.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import { temCaractereDeControle } from "../../dominio/texto.ts";
import { lerUuid } from "../../dominio/uuid.ts";
import { textoDoCorpo } from "../corpo.ts";
import {
  avisoErro,
  avisoOk,
  botao,
  botoesDeOpcao,
  caixaSimples,
  campoAreaTexto,
  campoSelecao,
  campoTexto,
  formulario,
} from "../formularios.ts";
import {
  empresaDaConfiguracao,
  escopoDaRequisicao,
  exigirConfigurador,
  exigirProfissional,
  sessaoDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";

// ---------------------------------------------------------------------------------------------
// Apoio compartilhado com as telas de profissionais e de compromissos
// ---------------------------------------------------------------------------------------------

export interface PaginaDoPainel {
  readonly status?: number;
  readonly titulo: string;
  readonly sobretitulo?: string;
  readonly largura?: "estreita" | "larga";
  readonly conteudo: (csrf: string) => HtmlSeguro;
}

/** Entrega uma página do painel da empresa (mesma moldura das telas de configuração). */
export function entregarPagina(
  config: ConfigPainel,
  req: FastifyRequest,
  reply: FastifyReply,
  p: PaginaDoPainel,
): FastifyReply {
  const sessao = sessaoDaRequisicao(req);
  const csrf = csrfParaFormulario(req, reply, config);
  return reply
    .code(p.status ?? 200)
    .type("text/html; charset=utf-8")
    .send(
      renderizarPagina({
        titulo: p.titulo,
        sobretitulo: p.sobretitulo ?? "Agenda",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao),
        sair: { csrf },
        conteudo: p.conteudo(csrf),
        ...(p.largura ? { largura: p.largura } : {}),
      }),
    );
}

export function paginaNaoEncontrada(
  reply: FastifyReply,
  titulo: string,
  mensagem: string,
): FastifyReply {
  return reply
    .code(404)
    .type("text/html; charset=utf-8")
    .send(paginaErro(404, titulo, mensagem));
}

/** Id da URL: UUID válido, senão null (404 sem consultar o banco). */
export function idDaUrl(req: FastifyRequest): string | null {
  return lerUuid((req.params as { id?: unknown }).id);
}

/** Parâmetro da query como texto ("" se ausente ou repetido). */
export function parametro(req: FastifyRequest, nome: string): string {
  const v = (req.query as Record<string, unknown> | null | undefined)?.[nome];
  return typeof v === "string" ? v : "";
}

/** "2027-01-05" vira "05/01/2027". */
export function formatarDia(dia: string): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano}`;
}

const DIAS_DA_SEMANA = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
] as const;

/** "05/01/2027 (terça-feira)". Conta de calendário, sem fuso. */
export function diaPorExtenso(dia: string): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  const semana = new Date(Date.UTC(ano, mes - 1, d)).getUTCDay();
  return `${formatarDia(dia)} (${DIAS_DA_SEMANA[semana]})`;
}

/** Soma dias a um dia "AAAA-MM-DD" (calendário, sem fuso). */
export function somarDias(dia: string, n: number): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, d + n)).toISOString().slice(0, 10);
}

const formatadores = new Map<string, Intl.DateTimeFormat>();
function formatador(fuso: string, tipo: "hora" | "dia"): Intl.DateTimeFormat {
  const chave = `${tipo}|${fuso}`;
  let f = formatadores.get(chave);
  if (f === undefined) {
    f =
      tipo === "hora"
        ? new Intl.DateTimeFormat("pt-BR", {
            timeZone: fuso,
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          })
        : new Intl.DateTimeFormat("en-CA", {
            timeZone: fuso,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          });
    formatadores.set(chave, f);
  }
  return f;
}

/** Hora "HH:MM" de um instante, no fuso da empresa (só para mostrar; a conta fica no banco). */
export function formatarHora(instante: Date, fuso: string): string {
  return formatador(fuso, "hora").format(instante);
}

/** Dia local "AAAA-MM-DD" de um instante, no fuso da empresa (só para mostrar). */
export function diaLocal(instante: Date, fuso: string): string {
  return formatador(fuso, "dia").format(instante);
}

/** "05/01/2027 às 09:30". */
export function formatarDiaHora(instante: Date, fuso: string): string {
  return `${formatarDia(diaLocal(instante, fuso))} às ${formatarHora(instante, fuso)}`;
}

/** Período para mostrar no dia `dia`: "09:00 às 09:30", ou "Dia inteiro". */
export function descreverPeriodo(inicio: Date, fim: Date, fuso: string, dia: string): string {
  const hi = formatarHora(inicio, fuso);
  const hf = formatarHora(fim, fuso);
  if (hi === "00:00" && hf === "00:00" && fim.getTime() - inicio.getTime() >= 23 * 3_600_000) {
    return "Dia inteiro";
  }
  const di = diaLocal(inicio, fuso);
  const df = diaLocal(new Date(fim.getTime() - 1), fuso);
  const comeco = di === dia ? hi : `${formatarDia(di)} ${hi}`;
  const termino = df === dia ? hf : `${formatarDia(df)} ${hf}`;
  return `${comeco} às ${termino}`;
}

/** Link com query (valores vazios saem). */
export function comQuery(caminho: string, campos: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(campos)) {
    if (v !== undefined && v !== "") {
      p.set(k, v);
    }
  }
  const t = p.toString();
  return t === "" ? caminho : `${caminho}?${t}`;
}

// ---------------------------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------------------------

const SO_TEXTO = "Use só letras, números e pontuação.";

const SUCESSOS = {
  marcado: "Horário marcado.",
  remarcado: "Horário remarcado. O horário antigo ficou guardado como remarcado.",
  cancelado: "Horário cancelado.",
  regras: "A regra foi salva.",
} as const;
type ChaveSucesso = keyof typeof SUCESSOS;
const ehChaveSucesso = (v: unknown): v is ChaveSucesso =>
  typeof v === "string" && Object.hasOwn(SUCESSOS, v);

const MSG_OCUPADO = "Esse horário acabou de ser ocupado. Escolha outro.";
const MSG_ALTERADO =
  "Este horário já foi alterado por outra pessoa. Veja como ele está agora e tente de novo.";

/** Por que a marcação ou remarcação foi recusada: status da resposta e frase simples. */
const RECUSAS: Readonly<Record<MotivoRecusa, { status: number; texto: string }>> = {
  dados_invalidos: { status: 400, texto: "Confira os dados e tente de novo." },
  servico_inexistente: { status: 400, texto: "Não encontramos esse serviço." },
  servico_inativo: { status: 409, texto: "Esse serviço está desativado. Escolha outro." },
  profissional_inexistente: { status: 400, texto: "Não encontramos esse profissional." },
  profissional_inativo: { status: 409, texto: "Esse profissional está desativado." },
  profissional_nao_faz_servico: { status: 409, texto: "Esse profissional não faz esse serviço." },
  no_passado: { status: 409, texto: "Esse horário já passou. Escolha outro." },
  antecedencia: {
    status: 409,
    texto: "Esse horário está perto demais. Escolha um horário mais para frente.",
  },
  alem_do_horizonte: {
    status: 409,
    texto: `Só dá para marcar até ${HORIZONTE_DIAS} dias à frente.`,
  },
  fora_do_funcionamento: {
    status: 409,
    texto: "Esse horário está fora do funcionamento da empresa.",
  },
  sobre_bloqueio: { status: 409, texto: MSG_OCUPADO },
  ocupado: { status: 409, texto: MSG_OCUPADO },
};

const SELOS: Readonly<Record<Agendamento["status"], { classe: string; texto: string }>> = {
  confirmado: { classe: "ax-selo ok", texto: "Confirmado" },
  cancelado: { classe: "ax-selo erro", texto: "Cancelado" },
  remarcado: { classe: "ax-selo alerta", texto: "Remarcado" },
};

function selo(status: Agendamento["status"]): HtmlSeguro {
  const s = SELOS[status];
  return html`<span class="${s.classe}">${s.texto}</span>`;
}

/** Opções de antecedência mínima (em minutos). */
const ANTECEDENCIAS: readonly { valor: number; texto: string }[] = [
  { valor: 0, texto: "Sem antecedência" },
  { valor: 15, texto: "15 minutos" },
  { valor: 30, texto: "30 minutos" },
  { valor: 60, texto: "1 hora" },
  { valor: 120, texto: "2 horas" },
  { valor: 240, texto: "4 horas" },
  { valor: 720, texto: "12 horas" },
  { valor: 1440, texto: "24 horas" },
  { valor: 2880, texto: "48 horas" },
];

/** O instante vindo do formulário: só o formato que o próprio painel gera (ISO em UTC). */
function lerInstante(texto: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(\.000)?Z$/.test(texto)) {
    return null;
  }
  const d = new Date(texto);
  return Number.isFinite(d.getTime()) ? d : null;
}

// ---------------------------------------------------------------------------------------------
// Modos: a mesma agenda para o dono e para o profissional
// ---------------------------------------------------------------------------------------------

/**
 * Como as telas da agenda (e dos compromissos) se comportam: para o dono (a empresa inteira) ou
 * para o profissional (só a agenda dele). O alvo (empresa, ou empresa e profissional) vem SEMPRE
 * da guarda, nunca do corpo nem da URL.
 */
export interface ModoAgenda {
  /** Caminho da agenda: "/painel/agenda" (dono) ou "/painel/minha-agenda" (profissional). */
  readonly prefixo: string;
  /** Caminho dos compromissos pessoais: "/painel/bloqueios" ou "/painel/meus-compromissos". */
  readonly prefixoCompromissos: string;
  /** Guarda das rotas (preHandler). */
  readonly guarda: preHandlerAsyncHookHandler;
  /** Alvo do banco da requisição (só vale depois da guarda). */
  alvo(req: FastifyRequest): AlvoEmpresa;
  /** O dono escolhe o profissional; o profissional é sempre o da sessão (o campo do corpo é ignorado). */
  readonly escolheProfissional: boolean;
  /** Mostra preço (R$). O profissional nunca vê preço. */
  readonly mostraPreco: boolean;
  /** Mostra e registra as regras da agenda (antecedência): só o dono. */
  readonly mostraRegras: boolean;
}

export const MODO_DONO: ModoAgenda = {
  prefixo: "/painel/agenda",
  prefixoCompromissos: "/painel/bloqueios",
  guarda: exigirConfigurador,
  alvo: (req) => empresaDaConfiguracao(req),
  escolheProfissional: true,
  mostraPreco: true,
  mostraRegras: true,
};

export const MODO_PROFISSIONAL: ModoAgenda = {
  prefixo: "/painel/minha-agenda",
  prefixoCompromissos: "/painel/meus-compromissos",
  guarda: exigirProfissional,
  alvo: (req) => escopoDaRequisicao(req),
  escolheProfissional: false,
  mostraPreco: false,
  mostraRegras: false,
};

// ---------------------------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------------------------

/**
 * Agenda no painel: dia, marcar, detalhe, cancelar, remarcar e regras. No modo do dono, todas
 * passam por `exigirConfigurador` (dono ou administrador atuando; funcionário 403); no modo do
 * profissional, por `exigirProfissional` (só a agenda dele, sem preço e sem regras). A empresa (e o
 * profissional) vêm SEMPRE da sessão e o ator da auditoria é a conta da sessão. Nenhuma rota passa
 * o relógio para o banco.
 */
export function registrarAgenda(app: FastifyInstance, modo: ModoAgenda = MODO_DONO): void {
  const { config } = app.painel;
  const guarda = { preHandler: modo.guarda };
  const P = modo.prefixo;
  const entregar = (req: FastifyRequest, reply: FastifyReply, p: PaginaDoPainel) =>
    entregarPagina(config, req, reply, p);

  const semAgendamento = (reply: FastifyReply) =>
    paginaNaoEncontrada(
      reply,
      "Horário não encontrado",
      modo.escolheProfissional
        ? "Este horário não foi encontrado na sua empresa."
        : "Não encontramos este horário na sua agenda.",
    );

  // -------------------------------------------------------------------------------------------
  // Agenda do dia
  // -------------------------------------------------------------------------------------------

  app.get(P, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const empresaId = empresaDoAlvo(alvo);
    const empresa = await lerEmpresa(empresaId);
    const hoje = await diaDeHoje(alvo);
    if (empresa === null || hoje === null) {
      return paginaNaoEncontrada(
        reply,
        "Empresa não encontrada",
        "Esta empresa não foi encontrada.",
      );
    }
    const fuso = empresa.fusoHorario;
    const dia = lerDia(parametro(req, "data")) ?? hoje;
    // O profissional não escolhe profissional: o filtro da URL é ignorado (a RLS também o limita).
    const filtroTexto = modo.escolheProfissional ? parametro(req, "profissional") : "";
    const filtro = filtroTexto === "" ? null : lerUuid(filtroTexto);
    const encerrados = parametro(req, "cancelados") === "1";
    const profissionais = await listarProfissionais(alvo);
    if (filtroTexto !== "" && !profissionais.some((p) => p.id === filtro)) {
      return paginaNaoEncontrada(
        reply,
        "Profissional não encontrado",
        "Este profissional não foi encontrado na sua empresa.",
      );
    }
    const { agendamentos, bloqueios } = await agendaDoDia(alvo, {
      dia,
      ...(filtro === null ? {} : { profissionalId: filtro }),
      incluirEncerrados: encerrados,
    });

    const base = { profissional: filtro ?? undefined, cancelados: encerrados ? "1" : undefined };
    const blocos = profissionais
      .filter((p) => filtro === null || p.id === filtro)
      .map((p) => {
        const itens = [
          ...agendamentos
            .filter((a) => a.profissionalId === p.id)
            .map((a) => ({ inicio: a.inicio, a, b: null })),
          ...bloqueios
            .filter((b) => b.profissionalId === p.id)
            .map((b) => ({ inicio: b.inicio, a: null, b })),
        ].sort((x, y) => x.inicio.getTime() - y.inicio.getTime());
        return { p, itens };
      })
      .filter(({ p, itens }) => p.ativo || itens.length > 0);

    const ok = parametro(req, "ok");
    const sucesso = ehChaveSucesso(ok) ? ok : null;

    return entregar(req, reply, {
      titulo: "Agenda do dia",
      largura: "larga",
      conteudo: () => {
        return html`${sucesso ? avisoOk(SUCESSOS[sucesso]) : ""}
<section class="ax-cartao">
<h2 class="ax-titulo-secao">${diaPorExtenso(dia)}</h2>
<p class="pn-links">
<a href="${comQuery(P, { ...base, data: somarDias(dia, -1) })}">Dia anterior</a>
<a href="${comQuery(P, { ...base, data: somarDias(dia, 1) })}">Próximo dia</a>
<a href="${comQuery(P, { ...base, data: hoje })}">Hoje</a>
</p>
<form method="get" action="${P}">
${campoTexto({ nome: "data", rotulo: "Dia", tipo: "date", valor: dia })}
${modo.escolheProfissional ? campoSelecao({ nome: "profissional", rotulo: "Profissional", obrigatorio: false, opcoes: [{ valor: "", texto: "Todos" }, ...profissionais.map((p) => ({ valor: p.id, texto: p.ativo ? p.nome : `${p.nome} (desativado)` }))], selecionado: filtro ?? "" }) : ""}
${caixaSimples({ nome: "cancelados", valor: "1", texto: "Mostrar também os cancelados e remarcados", marcada: encerrados })}
${botao("Ver este dia", "linha")}
</form>
<p class="pn-links"><a class="ax-botao" href="${comQuery(`${P}/novo`, { data: dia, profissional: filtro ?? undefined })}">Marcar horário</a><a href="${comQuery(modo.prefixoCompromissos, { data: dia })}">${modo.escolheProfissional ? "Compromissos pessoais" : "Meus compromissos"}</a>${modo.mostraRegras ? html`<a href="${P}/regras">Regras da agenda</a>` : ""}</p>
</section>
${
  modo.escolheProfissional && profissionais.filter((p) => p.ativo).length === 0
    ? html`<section class="ax-cartao"><p class="ax-nota">Você ainda não cadastrou nenhum profissional. <a href="/painel/profissionais/novo">Cadastrar o primeiro</a>.</p></section>`
    : ""
}
${blocos.map(({ p, itens }) => blocoDoProfissional(p, itens, fuso, dia))}`;
      },
    });
  });

  function blocoDoProfissional(
    p: Profissional,
    itens: readonly {
      inicio: Date;
      a: Agendamento | null;
      b: { id: string; inicio: Date; fim: Date; titulo: string } | null;
    }[],
    fuso: string,
    dia: string,
  ): HtmlSeguro {
    return html`<section class="ax-cartao pn-bloco">
<h2>${p.nome}${p.ativo ? "" : " (desativado)"}</h2>
${
  itens.length === 0
    ? html`<p class="ax-nota">Nada marcado neste dia.</p>`
    : html`<table class="ax-tabela">
<thead><tr><th scope="col">Hora</th><th scope="col">O que é</th><th scope="col">Situação</th><th scope="col"><span class="ax-oculto">Ver</span></th></tr></thead>
<tbody>
${itens.map((i) =>
  i.a
    ? html`<tr><td class="pn-hora">${descreverPeriodo(i.a.inicio, i.a.fim, fuso, dia)}</td><td>${i.a.clienteNome} <span class="ax-nota">${i.a.servicoNome}</span></td><td>${selo(i.a.status)}</td><td><a href="${P}/${i.a.id}">Ver</a></td></tr>`
    : i.b
      ? html`<tr><td class="pn-hora">${descreverPeriodo(i.b.inicio, i.b.fim, fuso, dia)}</td><td>Compromisso: ${i.b.titulo}</td><td><span class="ax-selo vazado">Compromisso</span></td><td><a href="${comQuery(modo.prefixoCompromissos, { data: dia })}">Ver</a></td></tr>`
      : "",
)}
</tbody></table>`
}
</section>`;
  }

  // -------------------------------------------------------------------------------------------
  // Marcar
  // -------------------------------------------------------------------------------------------

  interface ValoresNovo {
    readonly profissional: string;
    readonly servico: string;
    readonly data: string;
    readonly inicio?: string;
    readonly cliente?: string;
    readonly observacao?: string;
  }

  /** Bloco com os horários livres (botões de opção) e o botão de enviar. */
  function horariosEmFormulario(o: {
    csrf: string;
    acao: string;
    escondidos: Readonly<Record<string, string>>;
    horarios: readonly { inicio: Date; rotulo: string }[];
    escolhido: string;
    erro?: string;
    extra: HtmlSeguro;
    textoBotao: string;
  }): HtmlSeguro {
    if (o.horarios.length === 0) {
      return html`<p class="ax-nota">Nenhum horário livre neste dia. Tente outro dia ou outro profissional.</p>`;
    }
    return formulario({
      acao: o.acao,
      csrf: o.csrf,
      filhos: html`${Object.entries(o.escondidos).map(([n, v]) => html`<input type="hidden" name="${n}" value="${v}">`)}
${botoesDeOpcao({ nome: "inicio", rotulo: "Horários livres", opcoes: o.horarios.map((h) => ({ valor: h.inicio.toISOString(), texto: h.rotulo })), selecionado: o.escolhido, ...(o.erro ? { erro: o.erro } : {}) })}
${o.extra}
${botao(o.textoBotao)}`,
    });
  }

  async function paginaNovo(
    req: FastifyRequest,
    reply: FastifyReply,
    e: {
      status?: number;
      erroGeral?: string;
      erros?: Record<string, string>;
      valores: ValoresNovo;
    },
  ): Promise<FastifyReply> {
    const alvo = modo.alvo(req);
    const empresaId = empresaDoAlvo(alvo);
    const [profissionais, servicos] = await Promise.all([
      listarProfissionais(alvo),
      listarServicos(empresaId),
    ]);
    const ativosP = profissionais.filter((p) => p.ativo);
    const v = e.valores;
    const pid = lerUuid(v.profissional);
    const sid = lerUuid(v.servico);
    const dia = lerDia(v.data);
    // O dono escolhe o profissional; o profissional é sempre o da sessão (a única linha que ele vê).
    const profissional = modo.escolheProfissional
      ? (ativosP.find((p) => p.id === pid) ?? null)
      : (ativosP[0] ?? null);
    // O profissional só vê os serviços que ele faz.
    const ativosS = servicos.filter(
      (s) => s.ativo && (modo.escolheProfissional || profissional?.servicoIds.includes(s.id)),
    );
    const servico = ativosS.find((s) => s.id === sid) ?? null;

    let aviso: HtmlSeguro | string = "";
    let horarios: { inicio: Date; rotulo: string }[] | null = null;
    if (profissional !== null && servico !== null && dia !== null) {
      if (!profissional.servicoIds.includes(servico.id)) {
        aviso = avisoErro(
          "Esse profissional não faz esse serviço. Escolha outro profissional ou outro serviço.",
        );
      } else {
        horarios = await horariosLivres(alvo, {
          profissionalId: profissional.id,
          servicoId: servico.id,
          dia,
        });
      }
    }
    const erros = e.erros ?? {};
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Marcar horário",
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
<p class="ax-intro">Passo 1: escolha quem atende, o serviço e o dia.</p>
<form method="get" action="${P}/novo">
${modo.escolheProfissional ? campoSelecao({ nome: "profissional", rotulo: "Profissional", opcoes: [{ valor: "", texto: "Escolha o profissional" }, ...ativosP.map((p) => ({ valor: p.id, texto: p.nome }))], selecionado: profissional?.id ?? "" }) : ""}
${campoSelecao({ nome: "servico", rotulo: "Serviço", opcoes: [{ valor: "", texto: "Escolha o serviço" }, ...ativosS.map((s) => ({ valor: s.id, texto: `${s.nome} (${s.duracaoMin} min)` }))], selecionado: servico?.id ?? "" })}
${campoTexto({ nome: "data", rotulo: "Dia", tipo: "date", valor: dia ?? "" })}
${botao("Ver horários livres", "linha")}
</form>
</div>
${
  profissional !== null && servico !== null && dia !== null
    ? html`<div class="ax-cartao">
<p class="ax-intro">Passo 2: ${servico.nome}${modo.escolheProfissional ? html` com ${profissional.nome}` : ""}, em ${diaPorExtenso(dia)}.</p>
${aviso}
${
  horarios === null
    ? ""
    : horariosEmFormulario({
        csrf,
        acao: `${P}/novo`,
        escondidos: modo.escolheProfissional
          ? { profissional: profissional.id, servico: servico.id, data: dia }
          : { servico: servico.id, data: dia },
        horarios,
        escolhido: v.inicio ?? "",
        ...(erros.inicio ? { erro: erros.inicio } : {}),
        extra: html`${campoTexto({ nome: "cliente", rotulo: "Nome do cliente", valor: v.cliente ?? "", ...(erros.cliente ? { erro: erros.cliente } : {}), maximo: CLIENTE_NOME_MAX, autocomplete: "off" })}
${campoAreaTexto({ nome: "observacao", rotulo: "Observação (se quiser)", valor: v.observacao ?? "", ...(erros.observacao ? { erro: erros.observacao } : {}), maximo: OBSERVACAO_MAX })}`,
        textoBotao: "Marcar horário",
      })
}
</div>`
    : ""
}
<p class="pn-links"><a href="${comQuery(P, { data: dia ?? undefined })}">Voltar para a agenda</a></p>`,
    });
  }

  app.get(`${P}/novo`, guarda, async (req, reply) => {
    const hoje = await diaDeHoje(modo.alvo(req));
    const data = parametro(req, "data");
    return paginaNovo(req, reply, {
      valores: {
        profissional: modo.escolheProfissional ? parametro(req, "profissional") : "",
        servico: parametro(req, "servico"),
        data: data === "" ? (hoje ?? "") : data,
      },
    });
  });

  app.post(`${P}/novo`, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const empresaId = empresaDoAlvo(alvo);
    const ator = sessaoDaRequisicao(req).contaId;
    const valores: ValoresNovo = {
      // O profissional do corpo só vale para o dono; o profissional usa sempre o da sessão.
      profissional: modo.escolheProfissional
        ? textoDoCorpo(req.body, "profissional")
        : (profissionalDoAlvo(alvo) ?? ""),
      servico: textoDoCorpo(req.body, "servico"),
      data: textoDoCorpo(req.body, "data"),
      inicio: textoDoCorpo(req.body, "inicio"),
      cliente: textoDoCorpo(req.body, "cliente"),
      observacao: textoDoCorpo(req.body, "observacao"),
    };
    const pid = lerUuid(valores.profissional);
    const sid = lerUuid(valores.servico);
    const profissional = pid === null ? null : await lerProfissional(alvo, pid);
    const servico = sid === null ? null : await lerServico(empresaId, sid);
    if (profissional === null || servico === null || pid === null || sid === null) {
      return paginaNaoEncontrada(
        reply,
        "Não encontrado",
        modo.escolheProfissional
          ? "Não encontramos este profissional ou este serviço na sua empresa."
          : "Não encontramos este serviço.",
      );
    }
    const erros: Record<string, string> = {};
    const inicio = lerInstante(valores.inicio ?? "");
    if (inicio === null) {
      erros.inicio = "Escolha um dos horários livres.";
    }
    const cliente = lerTextoObrigatorio(valores.cliente, CLIENTE_NOME_MAX);
    if (cliente === null) {
      erros.cliente = temCaractereDeControle(valores.cliente ?? "")
        ? SO_TEXTO
        : "Informe o nome do cliente.";
    }
    const observacao = lerTextoOpcional(valores.observacao, OBSERVACAO_MAX, true);
    if (observacao === undefined) {
      erros.observacao = temCaractereDeControle(valores.observacao ?? "", true)
        ? SO_TEXTO
        : `Use no máximo ${OBSERVACAO_MAX} letras.`;
    }
    if (inicio === null || cliente === null || observacao === undefined) {
      return paginaNovo(req, reply, { status: 400, valores, erros });
    }
    const r = await marcar(alvo, ator, {
      profissionalId: pid,
      servicoId: sid,
      inicio,
      clienteNome: cliente,
      observacao,
    });
    if (r.ok) {
      return reply.redirect(`${P}/${r.id}?ok=marcado`, 303);
    }
    const recusa = RECUSAS[r.motivo];
    return paginaNovo(req, reply, {
      status: recusa.status,
      erroGeral: recusa.texto,
      valores: { ...valores, inicio: "" },
    });
  });

  // -------------------------------------------------------------------------------------------
  // Regras (antes de /:id; rotas fixas têm prioridade, mas fica mais claro assim)
  // -------------------------------------------------------------------------------------------

  function registrarRegras(): void {
    async function paginaRegras(
      req: FastifyRequest,
      reply: FastifyReply,
      e: { status?: number; sucesso?: ChaveSucesso; erro?: string; atual: number },
    ): Promise<FastifyReply> {
      const opcoes = ANTECEDENCIAS.some((a) => a.valor === e.atual)
        ? ANTECEDENCIAS
        : [...ANTECEDENCIAS, { valor: e.atual, texto: `${e.atual} minutos (valor de hoje)` }];
      return entregar(req, reply, {
        ...(e.status ? { status: e.status } : {}),
        titulo: "Regras da agenda",
        conteudo: (csrf) => html`${e.sucesso ? avisoOk(SUCESSOS[e.sucesso]) : ""}
<div class="ax-cartao">
${formulario({
  acao: `${P}/regras`,
  csrf,
  filhos: html`${campoSelecao({ nome: "antecedencia", rotulo: "Antecedência mínima", opcoes: opcoes.map((a) => ({ valor: String(a.valor), texto: a.texto })), selecionado: String(e.atual), ...(e.erro ? { erro: e.erro } : {}), ajuda: "Quanto tempo antes do horário ainda dá para marcar. Exemplo: com 2 horas, quem pede às 10:00 só consegue horário a partir das 12:00." })}
${botao("Salvar")}`,
})}
</div>
<p class="pn-links"><a href="${P}">Voltar para a agenda</a></p>`,
      });
    }

    app.get(`${P}/regras`, guarda, async (req, reply) => {
      const atual = await lerAntecedencia(empresaDoAlvo(modo.alvo(req)));
      if (atual === null) {
        return paginaNaoEncontrada(
          reply,
          "Empresa não encontrada",
          "Esta empresa não foi encontrada.",
        );
      }
      const ok = parametro(req, "ok");
      return paginaRegras(req, reply, { ...(ehChaveSucesso(ok) ? { sucesso: ok } : {}), atual });
    });

    app.post(`${P}/regras`, guarda, async (req, reply) => {
      const empresaId = empresaDoAlvo(modo.alvo(req));
      const atual = await lerAntecedencia(empresaId);
      if (atual === null) {
        return paginaNaoEncontrada(
          reply,
          "Empresa não encontrada",
          "Esta empresa não foi encontrada.",
        );
      }
      const escolhida = ANTECEDENCIAS.find(
        (a) => String(a.valor) === textoDoCorpo(req.body, "antecedencia"),
      );
      if (escolhida === undefined) {
        return paginaRegras(req, reply, {
          status: 400,
          erro: "Escolha uma das opções da lista.",
          atual,
        });
      }
      const r = await salvarAntecedencia(
        empresaId,
        sessaoDaRequisicao(req).contaId,
        escolhida.valor,
      );
      if (r !== "ok") {
        return paginaNaoEncontrada(
          reply,
          "Empresa não encontrada",
          "Esta empresa não foi encontrada.",
        );
      }
      return reply.redirect(`${P}/regras?ok=regras`, 303);
    });
  }
  if (modo.mostraRegras) {
    registrarRegras();
  }

  // -------------------------------------------------------------------------------------------
  // Detalhe e histórico
  // -------------------------------------------------------------------------------------------

  function descreverEvento(h: EventoHistorico): string {
    if (h.acao === "inserir") {
      return "Horário marcado";
    }
    if (h.statusDepois === "cancelado") {
      return "Horário cancelado";
    }
    if (h.statusDepois === "remarcado") {
      return "Horário remarcado";
    }
    return "Horário alterado";
  }

  app.get(`${P}/:id`, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const empresaId = empresaDoAlvo(alvo);
    const id = idDaUrl(req);
    const [detalhe, empresa] = await Promise.all([
      id === null ? null : detalheAgendamento(alvo, id),
      lerEmpresa(empresaId),
    ]);
    if (detalhe === null || empresa === null) {
      return semAgendamento(reply);
    }
    const fuso = empresa.fusoHorario;
    const sessao = sessaoDaRequisicao(req);
    const a = detalhe.agendamento;
    const ok = parametro(req, "ok");
    // Relógio do PostgreSQL (o mesmo que o POST usa), não o do processo.
    const podeAlterar =
      a.status === "confirmado" && a.inicio.getTime() > (await agoraDoBanco(alvo)).getTime();
    return entregar(req, reply, {
      titulo: "Horário marcado",
      conteudo: () => html`${ehChaveSucesso(ok) ? avisoOk(SUCESSOS[ok]) : ""}
<div class="ax-cartao">
<p class="pn-links">${selo(a.status)}</p>
<dl class="pn-dados">
<dt>Cliente</dt><dd>${a.clienteNome}</dd>
<dt>Serviço</dt><dd>${a.servicoNome}</dd>
${modo.escolheProfissional ? html`<dt>Profissional</dt><dd>${a.profissionalNome}</dd>` : ""}
<dt>Dia</dt><dd>${diaPorExtenso(diaLocal(a.inicio, fuso))}</dd>
<dt>Hora</dt><dd class="pn-hora">${formatarHora(a.inicio, fuso)} às ${formatarHora(a.fim, fuso)}</dd>
${modo.mostraPreco ? html`<dt>Preço combinado</dt><dd class="pn-hora">${formatarReais(a.precoCentavos)}</dd>` : ""}
${a.observacao ? html`<dt>Observação</dt><dd>${a.observacao}</dd>` : ""}
${a.status === "cancelado" ? html`<dt>Motivo do cancelamento</dt><dd>${a.motivoCancelamento ?? "Não informado"}</dd>` : ""}
${detalhe.remarcadoDeId ? html`<dt>Remarcado de</dt><dd><a href="${P}/${detalhe.remarcadoDeId}">ver o horário antigo</a></dd>` : ""}
${detalhe.remarcadoParaId ? html`<dt>Remarcado para</dt><dd><a href="${P}/${detalhe.remarcadoParaId}">ver o horário novo</a></dd>` : ""}
</dl>
${
  podeAlterar
    ? html`<p class="pn-links"><a class="ax-botao" href="${P}/${a.id}/remarcar">Remarcar</a><a class="ax-botao linha" href="${P}/${a.id}/cancelar">Cancelar horário</a></p>`
    : ""
}
</div>
<div class="ax-cartao">
<h2 class="ax-titulo-secao">Histórico</h2>
<ul class="pn-historico">
${detalhe.historico.map((h) => html`<li>${descreverEvento(h)} em ${formatarDiaHora(h.criadoEm, fuso)}, por ${h.atorId === sessao.contaId ? "você" : "outra pessoa da equipe"}.</li>`)}
</ul>
</div>
<p class="pn-links"><a href="${comQuery(P, { data: diaLocal(a.inicio, fuso) })}">Voltar para a agenda</a></p>`,
    });
  });

  // -------------------------------------------------------------------------------------------
  // Cancelar
  // -------------------------------------------------------------------------------------------

  async function paginaCancelar(
    req: FastifyRequest,
    reply: FastifyReply,
    a: Agendamento,
    e: { status?: number; erroGeral?: string; erro?: string; motivo?: string },
  ): Promise<FastifyReply> {
    const empresa = await lerEmpresa(empresaDoAlvo(modo.alvo(req)));
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Cancelar horário",
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
<p class="ax-intro">Cancelar o horário de ${a.clienteNome}, ${a.servicoNome}, em ${formatarDiaHora(a.inicio, fuso)}${modo.escolheProfissional ? html`, com ${a.profissionalNome}` : ""}?</p>
<p class="ax-nota">O horário fica guardado no histórico como cancelado.</p>
${formulario({
  acao: `${P}/${a.id}/cancelar`,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "motivo", rotulo: "Motivo (se quiser)", valor: e.motivo ?? "", ...(e.erro ? { erro: e.erro } : {}), maximo: MOTIVO_CANCELAMENTO_MAX })}
${botao("Sim, cancelar o horário")}`,
})}
<p class="pn-links"><a href="${P}/${a.id}">Não, voltar</a></p>
</div>`,
    });
  }

  app.get(`${P}/:id/cancelar`, guarda, async (req, reply) => {
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(modo.alvo(req), id);
    if (a === null) {
      return semAgendamento(reply);
    }
    if (a.status !== "confirmado") {
      return paginaCancelar(req, reply, a, {
        status: 409,
        erroGeral: "Este horário não está mais confirmado. Veja os detalhes.",
      });
    }
    return paginaCancelar(req, reply, a, {});
  });

  app.post(`${P}/:id/cancelar`, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(alvo, id);
    if (id === null || a === null) {
      return semAgendamento(reply);
    }
    const motivo = textoDoCorpo(req.body, "motivo");
    const r = await cancelar(alvo, sessaoDaRequisicao(req).contaId, id, motivo);
    switch (r) {
      case "ok":
        return reply.redirect(`${P}/${id}?ok=cancelado`, 303);
      case "nao_encontrado":
        return semAgendamento(reply);
      case "ja_alterado":
        return paginaCancelar(req, reply, a, { status: 409, erroGeral: MSG_ALTERADO, motivo });
      case "ja_comecou":
        return paginaCancelar(req, reply, a, {
          status: 409,
          erroGeral: "Este horário já começou. Não dá mais para cancelar.",
          motivo,
        });
      case "dados_invalidos":
        return paginaCancelar(req, reply, a, {
          status: 400,
          erro: temCaractereDeControle(motivo, true)
            ? SO_TEXTO
            : `Use no máximo ${MOTIVO_CANCELAMENTO_MAX} letras.`,
          motivo,
        });
      default: {
        const _exaustivo: never = r;
        return _exaustivo;
      }
    }
  });

  // -------------------------------------------------------------------------------------------
  // Remarcar
  // -------------------------------------------------------------------------------------------

  async function paginaRemarcar(
    req: FastifyRequest,
    reply: FastifyReply,
    a: Agendamento,
    e: {
      status?: number;
      erroGeral?: string;
      erros?: Record<string, string>;
      profissional: string;
      data: string;
      inicio?: string;
    },
  ): Promise<FastifyReply> {
    const alvo = modo.alvo(req);
    const [empresa, profissionais] = await Promise.all([
      lerEmpresa(empresaDoAlvo(alvo)),
      listarProfissionais(alvo),
    ]);
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    const ativos = profissionais.filter((p) => p.ativo || p.id === a.profissionalId);
    // O profissional só remarca para si mesmo: o destino é sempre o dono do horário (o dele).
    const destino = modo.escolheProfissional
      ? (ativos.find((p) => p.id === lerUuid(e.profissional)) ?? null)
      : (ativos.find((p) => p.id === a.profissionalId) ?? null);
    const dia = lerDia(e.data);
    const duracaoMin = Math.round((a.fim.getTime() - a.inicio.getTime()) / 60_000);
    let horarios: { inicio: Date; rotulo: string }[] | null = null;
    if (destino !== null && dia !== null) {
      horarios = await horariosLivres(alvo, {
        profissionalId: destino.id,
        duracaoMin,
        ignorarAgendamentoId: a.id,
        ...(destino.id === a.profissionalId ? {} : { servicoId: a.servicoId }),
        dia,
      });
    }
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Remarcar horário",
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
<p class="ax-intro">${a.clienteNome}, ${a.servicoNome}, hoje marcado para ${formatarDiaHora(a.inicio, fuso)}${modo.escolheProfissional ? html`, com ${a.profissionalNome}` : ""}.</p>
<p class="ax-nota">${modo.mostraPreco ? html`O preço combinado (${formatarReais(a.precoCentavos)}) continua o mesmo.` : "O serviço e o tempo do atendimento continuam os mesmos."}</p>
<form method="get" action="${P}/${a.id}/remarcar">
${modo.escolheProfissional ? campoSelecao({ nome: "profissional", rotulo: "Profissional", opcoes: ativos.map((p) => ({ valor: p.id, texto: p.nome })), selecionado: destino?.id ?? a.profissionalId }) : ""}
${campoTexto({ nome: "data", rotulo: "Novo dia", tipo: "date", valor: dia ?? "" })}
${botao("Ver horários livres", "linha")}
</form>
</div>
${
  destino !== null && dia !== null && horarios !== null
    ? html`<div class="ax-cartao">
<p class="ax-intro">Novo horário em ${diaPorExtenso(dia)}${modo.escolheProfissional ? html`, com ${destino.nome}` : ""}.</p>
${horariosEmFormulario({
  csrf,
  acao: `${P}/${a.id}/remarcar`,
  escondidos: modo.escolheProfissional ? { profissional: destino.id, data: dia } : { data: dia },
  horarios,
  escolhido: e.inicio ?? "",
  ...(e.erros?.inicio ? { erro: e.erros.inicio } : {}),
  extra: html``,
  textoBotao: "Remarcar",
})}
</div>`
    : ""
}
<p class="pn-links"><a href="${P}/${a.id}">Voltar sem remarcar</a></p>`,
    });
  }

  app.get(`${P}/:id/remarcar`, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(alvo, id);
    if (a === null) {
      return semAgendamento(reply);
    }
    const empresa = await lerEmpresa(empresaDoAlvo(alvo));
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    if (a.status !== "confirmado") {
      return paginaRemarcar(req, reply, a, {
        status: 409,
        erroGeral: "Este horário não está mais confirmado. Veja os detalhes.",
        profissional: a.profissionalId,
        data: diaLocal(a.inicio, fuso),
      });
    }
    const data = parametro(req, "data");
    const profissional = modo.escolheProfissional ? parametro(req, "profissional") : "";
    return paginaRemarcar(req, reply, a, {
      profissional: profissional === "" ? a.profissionalId : profissional,
      data: data === "" ? diaLocal(a.inicio, fuso) : data,
    });
  });

  app.post(`${P}/:id/remarcar`, guarda, async (req, reply) => {
    const alvo = modo.alvo(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(alvo, id);
    if (id === null || a === null) {
      return semAgendamento(reply);
    }
    // O profissional do corpo só vale para o dono; o profissional remarca só o próprio horário.
    const pid = modo.escolheProfissional
      ? lerUuid(textoDoCorpo(req.body, "profissional"))
      : a.profissionalId;
    const destino = pid === null ? null : await lerProfissional(alvo, pid);
    if (pid === null || destino === null) {
      return paginaNaoEncontrada(
        reply,
        "Profissional não encontrado",
        "Este profissional não foi encontrado na sua empresa.",
      );
    }
    const data = textoDoCorpo(req.body, "data");
    const inicioTexto = textoDoCorpo(req.body, "inicio");
    const inicio = lerInstante(inicioTexto);
    if (inicio === null) {
      return paginaRemarcar(req, reply, a, {
        status: 400,
        erros: { inicio: "Escolha um dos horários livres." },
        profissional: pid,
        data,
      });
    }
    const r = await remarcar(alvo, sessaoDaRequisicao(req).contaId, {
      agendamentoId: id,
      novoInicio: inicio,
      ...(modo.escolheProfissional ? { profissionalId: pid } : {}),
    });
    if (r.ok) {
      return reply.redirect(`${P}/${r.id}?ok=remarcado`, 303);
    }
    const base = { profissional: pid, data };
    switch (r.motivo) {
      case "nao_encontrado":
        return semAgendamento(reply);
      case "ja_alterado":
        return paginaRemarcar(req, reply, a, { ...base, status: 409, erroGeral: MSG_ALTERADO });
      case "ja_comecou":
        return paginaRemarcar(req, reply, a, {
          ...base,
          status: 409,
          erroGeral: "Este horário já começou. Não dá mais para remarcar.",
        });
      default: {
        const recusa = RECUSAS[r.motivo];
        return paginaRemarcar(req, reply, a, {
          ...base,
          status: recusa.status,
          erroGeral: recusa.texto,
        });
      }
    }
  });
}
