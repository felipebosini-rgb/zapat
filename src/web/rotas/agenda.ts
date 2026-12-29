import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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
import {
  lerAntecedencia,
  lerEmpresa,
  lerServico,
  listarServicos,
  salvarAntecedencia,
} from "../../db/configuracao.ts";
import { agoraDoBanco, diaDeHoje, horariosLivres } from "../../db/disponibilidade.ts";
import { agendamentosDeTeste } from "../../db/secretaria-painel.ts";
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
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../../dominio/atores.ts";
import { formatarReais } from "../../dominio/dinheiro.ts";
import type { EmpresaId } from "../../dominio/empresa-id.ts";
import {
  avisoAoCancelar,
  lerSituacaoVista,
  type PagamentoLido,
  pagamentoQueConfirmou,
  type SeloDoPagamento,
  type SituacaoDoSelo,
  seloDoPagamento,
  situacaoDaDevolucao,
  situacaoDoHorario,
} from "../../dominio/selo-pagamento.ts";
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
  exigirConfigurador,
  negocioDaRequisicao,
  sessaoDaRequisicao,
  temaDaRequisicao,
} from "../guardas.ts";
import { type HtmlSeguro, html } from "../html.ts";
import { paginaErro, renderizarPagina } from "../layout.ts";
import { navegacaoDoPainel } from "../navegacao.ts";
import { csrfParaFormulario } from "../protecao.ts";
import { MOTIVOS_DEVOLUCAO } from "../textos-devolucao.ts";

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
        tema: temaDaRequisicao(req),
        negocio: negocioDaRequisicao(req),
        titulo: p.titulo,
        sobretitulo: p.sobretitulo ?? "Agenda",
        area: sessao.papel === "admin_axiordos" ? "Administração" : "Painel",
        nav: navegacaoDoPainel(sessao, req.server.painel.pagamento !== null),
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
  proposto: { classe: "ax-selo alerta", texto: "Aguardando pagamento" },
  expirado: { classe: "ax-selo", texto: "Não pago" },
  confirmado: { classe: "ax-selo ok", texto: "Confirmado" },
  cancelado: { classe: "ax-selo erro", texto: "Cancelado" },
  remarcado: { classe: "ax-selo alerta", texto: "Remarcado" },
};

/**
 * O selo do status. Expirado com pagamento: o cliente pagou depois do prazo, então "Não pago" ao lado
 * de "Valor devolvido" se contradiz; por isso o selo diz "Não pago a tempo" (mesma classe).
 */
function selo(a: Agendamento): HtmlSeguro {
  const pagouTarde = a.status === "expirado" && seloDoPagamento(a.status, a.pagamento) !== null;
  const s = pagouTarde ? { classe: "ax-selo", texto: "Não pago a tempo" } : SELOS[a.status];
  return html`<span class="${s.classe}">${s.texto}</span>`;
}

/**
 * Selo de quem marcou: "pelo link" (cliente no link público) ou "pela secretária" (e "teste" quando
 * veio do simulador). Nada para o agendamento do painel.
 */
function seloDaOrigem(origem: Agendamento["origem"], doTeste = false): HtmlSeguro | "" {
  if (origem === "link") {
    return html`<span class="ax-selo">pelo link</span>`;
  }
  if (origem === "secretaria") {
    return html`<span class="ax-selo">pela secretária</span>${doTeste ? html` <span class="ax-selo alerta">teste</span>` : ""}`;
  }
  return "";
}

const CLASSE_SELO_PAGAMENTO: Readonly<Record<SituacaoDoSelo, string>> = {
  pago: "ax-selo ok",
  devolvido: "ax-selo",
  devolucao_feita: "ax-selo",
  devolvido_em_parte: "ax-selo alerta",
  contestado: "ax-selo alerta",
  devolucao_pendente: "ax-selo alerta",
  devolucao_falhou: "ax-selo erro",
};

/** Selo do pagamento do atendimento (Mercado Pago); vazio quando não há o que mostrar. */
function seloPagamento(a: Agendamento): HtmlSeguro | "" {
  const s = seloDoPagamento(a.status, a.pagamento);
  return s === null
    ? ""
    : html`<span class="${CLASSE_SELO_PAGAMENTO[s.situacao]}">${s.texto}</span>`;
}

/** O selo do pagamento com um espaço antes, na célula da situação; vazio sem selo. */
function seloPagamentoComEspaco(a: Agendamento): HtmlSeguro | "" {
  const s = seloPagamento(a);
  return s === "" ? "" : html` ${s}`;
}

interface OpcoesDoPagamento {
  readonly agora: Date;
  readonly fuso: string;
  /** O dono tem o atalho para a tela Pagamento; o administrador lê só a frase. */
  readonly papel: "dono" | "administrador";
  /** Há a tela Pagamento neste ambiente (o pagamento está configurado no servidor). */
  readonly pagamentoNoAmbiente: boolean;
}

/** Pagamento: a linha de quanto foi pago (ou do prazo, se espera) e as de devolução. */
function linhasDoPagamento(a: Agendamento, o: OpcoesDoPagamento): HtmlSeguro | "" {
  if (a.pagamento === null) {
    return "";
  }
  // O horário remarcado não mostra devolução: a da cadeia aparece no horário novo.
  const devolucoes = a.status === "remarcado" ? [] : a.pagamento.pagamentos;
  return html`${linhaDoPagamento(a, o)}${devolucoes.map((p) => linhaDaDevolucao(p, o))}`;
}

function linhaDoPagamento(a: Agendamento, o: OpcoesDoPagamento): HtmlSeguro | "" {
  const fatos = a.pagamento;
  if (fatos === null) {
    return "";
  }
  if (a.status === "proposto") {
    const prazo = formatarDiaHora(fatos.reservaAte, o.fuso);
    return fatos.reservaAte.getTime() > o.agora.getTime()
      ? html`<dt>Pagamento</dt><dd>Aguardando o cliente pagar até ${prazo}.</dd>`
      : html`<dt>Pagamento</dt><dd>O prazo para pagar terminou em ${prazo}. O horário é liberado sozinho em alguns minutos.</dd>`;
  }
  if (a.status === "remarcado") {
    return pagamentoQueConfirmou(fatos) === null
      ? ""
      : html`<dt>Pagamento</dt><dd>O pagamento acompanhou a remarcação.</dd>`;
  }
  const selo = seloDoPagamento(a.status, fatos);
  if (selo === null || selo.confirmado === null) {
    return "";
  }
  return html`<dt>Pagamento</dt><dd>${textoDoPagamento(a.status, selo, selo.confirmado, o.fuso)}</dd>`;
}

/** O texto da linha Pagamento com pagamento que confirmou (sem a linha de devolução). */
function textoDoPagamento(
  status: Agendamento["status"],
  selo: SeloDoPagamento,
  c: NonNullable<SeloDoPagamento["confirmado"]>,
  fuso: string,
): string {
  const numero = ` Número do pagamento no Mercado Pago: ${c.mpPagamento}.`;
  const cancelado = status === "cancelado";
  switch (selo.situacao) {
    case "pago": {
      const quando = c.aprovadoEm === null ? "" : ` em ${formatarDiaHora(c.aprovadoEm, fuso)}`;
      const depois = cancelado
        ? " Cancelado depois de pago. A devolução é combinada com o cliente: o sistema ainda não devolve sozinho."
        : "";
      return `${formatarReais(c.valorCentavos)}${quando}.${numero}${depois}`;
    }
    case "devolvido":
      return `Pago: ${formatarReais(c.valorCentavos)}. Devolvido: ${formatarReais(c.devolvidoCentavos)}.${numero}`;
    case "devolvido_em_parte": {
      const depois = cancelado
        ? " Cancelado depois de pago. O que falta devolver é combinado com o cliente: o sistema ainda não devolve sozinho."
        : "";
      return `Pago: ${formatarReais(c.valorCentavos)}. Devolvido: ${formatarReais(c.devolvidoCentavos)}. Ficou com a empresa: ${formatarReais(c.restanteCentavos)}.${numero}${depois}`;
    }
    case "contestado":
      return `${formatarReais(c.valorCentavos)}. O cliente contestou no cartão. Veja no Mercado Pago.${numero}`;
    default:
      return "";
  }
}

/**
 * A linha de devolução de um pagamento. A situação vem de `situacaoDaDevolucao`: o que o MP já
 * informou (devolvido, contestado) vale mais que o estado gravado.
 */
function linhaDaDevolucao(p: PagamentoLido, o: OpcoesDoPagamento): HtmlSeguro | "" {
  const d = p.devolucao;
  const situacao = situacaoDaDevolucao(p);
  if (d === null || situacao === null) {
    return "";
  }
  const valor = formatarReais(d.valorCentavos);
  const motivo = MOTIVOS_DEVOLUCAO[d.motivo];
  // Quando a devolução já é parcial (menos que o valor), a linha diz quanto já voltou.
  const jaDevolvido =
    p.devolvidoCentavos > 0 ? ` ${formatarReais(p.devolvidoCentavos)} já foram devolvidos.` : "";
  switch (situacao) {
    case "pendente":
      // Conta parada: a devolução não sai sozinha, e a frase não pode dizer "em andamento".
      if (p.contaParada === true) {
        return html`<dt>Devolução</dt><dd>Parada: ${valor}. Motivo: ${motivo}. A conta do Mercado Pago que recebeu este pagamento está sem acesso ou desligada.${jaDevolvido}${atalhoDaDevolucao(o)}</dd>`;
      }
      return html`<dt>Devolução</dt><dd>Em andamento: ${valor}. Motivo: ${motivo}.${jaDevolvido}</dd>`;
    case "feita":
      return html`<dt>Devolução</dt><dd>Devolvido ao cliente: ${valor}. Motivo: ${motivo}.</dd>`;
    case "falhou":
      return html`<dt>Devolução</dt><dd>Não foi possível devolver ${valor}. Motivo da devolução: ${motivo}.${jaDevolvido}${atalhoDaDevolucao(o)}</dd>`;
    case "contestada":
      return html`<dt>Devolução</dt><dd>${valor}. O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora.</dd>`;
    default: {
      const _exaustivo: never = situacao;
      return _exaustivo;
    }
  }
}

/** Quem pode resolver a devolução que falhou: o dono vai para Pagamento; o administrador lê a frase. */
function atalhoDaDevolucao(o: OpcoesDoPagamento): HtmlSeguro | "" {
  if (!o.pagamentoNoAmbiente) {
    return "";
  }
  return o.papel === "dono"
    ? html` <a href="/painel/pagamento">Abrir Pagamento</a>`
    : html` O dono pode ver a conta em Pagamento.`;
}

/** "+5511999998888" vira "+55 11 99999-8888"; outro formato fica como está. */
export function telefoneLegivel(e164: string): string {
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : e164;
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
// Rotas
// ---------------------------------------------------------------------------------------------

/**
 * Agenda no painel: dia, marcar, detalhe, cancelar, remarcar e regras. Todas passam por
 * `exigirConfigurador` (dono ou administrador atuando; funcionário 403). A empresa vem SEMPRE da
 * sessão e o ator da auditoria é a conta da sessão. Nenhuma rota passa `{ agora }` para o banco.
 */
export function registrarAgenda(app: FastifyInstance): void {
  const { config } = app.painel;
  const guarda = { preHandler: exigirConfigurador };
  const entregar = (req: FastifyRequest, reply: FastifyReply, p: PaginaDoPainel) =>
    entregarPagina(config, req, reply, p);

  const semAgendamento = (reply: FastifyReply) =>
    paginaNaoEncontrada(
      reply,
      "Horário não encontrado",
      "Este horário não foi encontrado na sua empresa.",
    );

  // -------------------------------------------------------------------------------------------
  // Agenda do dia
  // -------------------------------------------------------------------------------------------

  app.get("/painel/agenda", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const empresa = await lerEmpresa(empresaId);
    const hoje = await diaDeHoje(empresaId);
    if (empresa === null || hoje === null) {
      return paginaNaoEncontrada(
        reply,
        "Empresa não encontrada",
        "Esta empresa não foi encontrada.",
      );
    }
    const fuso = empresa.fusoHorario;
    const dia = lerDia(parametro(req, "data")) ?? hoje;
    const filtroTexto = parametro(req, "profissional");
    const filtro = filtroTexto === "" ? null : lerUuid(filtroTexto);
    const encerrados = parametro(req, "cancelados") === "1";
    const profissionais = await listarProfissionais(empresaId);
    if (filtroTexto !== "" && !profissionais.some((p) => p.id === filtro)) {
      return paginaNaoEncontrada(
        reply,
        "Profissional não encontrado",
        "Este profissional não foi encontrado na sua empresa.",
      );
    }
    const { agendamentos, bloqueios } = await agendaDoDia(empresaId, {
      dia,
      ...(filtro === null ? {} : { profissionalId: filtro }),
      incluirEncerrados: encerrados,
    });

    // Dos marcados pela secretária, os que nasceram no simulador ganham o selo "teste".
    const doTeste = await agendamentosDeTeste(
      empresaId,
      agendamentos.filter((a) => a.origem === "secretaria").map((a) => a.id),
    );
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
<a href="${comQuery("/painel/agenda", { ...base, data: somarDias(dia, -1) })}">Dia anterior</a>
<a href="${comQuery("/painel/agenda", { ...base, data: somarDias(dia, 1) })}">Próximo dia</a>
<a href="${comQuery("/painel/agenda", { ...base, data: hoje })}">Hoje</a>
</p>
<form method="get" action="/painel/agenda">
${campoTexto({ nome: "data", rotulo: "Dia", tipo: "date", valor: dia })}
${campoSelecao({ nome: "profissional", rotulo: "Profissional", obrigatorio: false, opcoes: [{ valor: "", texto: "Todos" }, ...profissionais.map((p) => ({ valor: p.id, texto: p.ativo ? p.nome : `${p.nome} (desativado)` }))], selecionado: filtro ?? "" })}
${caixaSimples({ nome: "cancelados", valor: "1", texto: "Mostrar também os cancelados e remarcados", marcada: encerrados })}
${botao("Ver este dia", "linha")}
</form>
<p class="pn-links"><a class="ax-botao" href="${comQuery("/painel/agenda/novo", { data: dia, profissional: filtro ?? undefined })}">Marcar horário</a><a href="${comQuery("/painel/bloqueios", { data: dia })}">Compromissos pessoais</a><a href="/painel/agenda/regras">Regras da agenda</a></p>
</section>
${
  profissionais.filter((p) => p.ativo).length === 0
    ? html`<section class="ax-cartao"><p class="ax-nota">Você ainda não cadastrou nenhum profissional. <a href="/painel/profissionais/novo">Cadastrar o primeiro</a>.</p></section>`
    : ""
}
${blocos.map(({ p, itens }) => blocoDoProfissional(p, itens, fuso, dia, doTeste))}`;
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
    doTeste: ReadonlySet<string>,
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
    ? html`<tr><td class="pn-hora">${descreverPeriodo(i.a.inicio, i.a.fim, fuso, dia)}</td><td>${i.a.clienteNome} ${seloDaOrigem(i.a.origem, doTeste.has(i.a.id))} <span class="ax-nota">${i.a.servicoNome}</span></td><td>${selo(i.a)}${seloPagamentoComEspaco(i.a)}</td><td><a href="/painel/agenda/${i.a.id}">Ver</a></td></tr>`
    : i.b
      ? html`<tr><td class="pn-hora">${descreverPeriodo(i.b.inicio, i.b.fim, fuso, dia)}</td><td>Compromisso: ${i.b.titulo}</td><td><span class="ax-selo vazado">Compromisso</span></td><td><a href="${comQuery("/painel/bloqueios", { data: dia })}">Ver</a></td></tr>`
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
    const empresaId = empresaDaConfiguracao(req);
    const [profissionais, servicos] = await Promise.all([
      listarProfissionais(empresaId),
      listarServicos(empresaId),
    ]);
    const ativosP = profissionais.filter((p) => p.ativo);
    const ativosS = servicos.filter((s) => s.ativo);
    const v = e.valores;
    const pid = lerUuid(v.profissional);
    const sid = lerUuid(v.servico);
    const dia = lerDia(v.data);
    const profissional = ativosP.find((p) => p.id === pid) ?? null;
    const servico = ativosS.find((s) => s.id === sid) ?? null;

    let aviso: HtmlSeguro | string = "";
    let horarios: { inicio: Date; rotulo: string }[] | null = null;
    if (profissional !== null && servico !== null && dia !== null) {
      if (!profissional.servicoIds.includes(servico.id)) {
        aviso = avisoErro(
          "Esse profissional não faz esse serviço. Escolha outro profissional ou outro serviço.",
        );
      } else {
        horarios = await horariosLivres(empresaId, {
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
<form method="get" action="/painel/agenda/novo">
${campoSelecao({ nome: "profissional", rotulo: "Profissional", opcoes: [{ valor: "", texto: "Escolha o profissional" }, ...ativosP.map((p) => ({ valor: p.id, texto: p.nome }))], selecionado: profissional?.id ?? "" })}
${campoSelecao({ nome: "servico", rotulo: "Serviço", opcoes: [{ valor: "", texto: "Escolha o serviço" }, ...ativosS.map((s) => ({ valor: s.id, texto: `${s.nome} (${s.duracaoMin} min)` }))], selecionado: servico?.id ?? "" })}
${campoTexto({ nome: "data", rotulo: "Dia", tipo: "date", valor: dia ?? "" })}
${botao("Ver horários livres", "linha")}
</form>
</div>
${
  profissional !== null && servico !== null && dia !== null
    ? html`<div class="ax-cartao">
<p class="ax-intro">Passo 2: ${servico.nome} com ${profissional.nome}, em ${diaPorExtenso(dia)}.</p>
${aviso}
${
  horarios === null
    ? ""
    : horariosEmFormulario({
        csrf,
        acao: "/painel/agenda/novo",
        escondidos: { profissional: profissional.id, servico: servico.id, data: dia },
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
<p class="pn-links"><a href="${comQuery("/painel/agenda", { data: dia ?? undefined })}">Voltar para a agenda</a></p>`,
    });
  }

  app.get("/painel/agenda/novo", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const hoje = await diaDeHoje(empresaId);
    const data = parametro(req, "data");
    return paginaNovo(req, reply, {
      valores: {
        profissional: parametro(req, "profissional"),
        servico: parametro(req, "servico"),
        data: data === "" ? (hoje ?? "") : data,
      },
    });
  });

  app.post("/painel/agenda/novo", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const ator = sessaoDaRequisicao(req).contaId;
    const valores: ValoresNovo = {
      profissional: textoDoCorpo(req.body, "profissional"),
      servico: textoDoCorpo(req.body, "servico"),
      data: textoDoCorpo(req.body, "data"),
      inicio: textoDoCorpo(req.body, "inicio"),
      cliente: textoDoCorpo(req.body, "cliente"),
      observacao: textoDoCorpo(req.body, "observacao"),
    };
    const pid = lerUuid(valores.profissional);
    const sid = lerUuid(valores.servico);
    const profissional = pid === null ? null : await lerProfissional(empresaId, pid);
    const servico = sid === null ? null : await lerServico(empresaId, sid);
    if (profissional === null || servico === null || pid === null || sid === null) {
      return paginaNaoEncontrada(
        reply,
        "Não encontrado",
        "Não encontramos este profissional ou este serviço na sua empresa.",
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
    const r = await marcar(empresaId, ator, {
      profissionalId: pid,
      servicoId: sid,
      inicio,
      clienteNome: cliente,
      observacao,
    });
    if (r.ok) {
      return reply.redirect(`/painel/agenda/${r.id}?ok=marcado`, 303);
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
  acao: "/painel/agenda/regras",
  csrf,
  filhos: html`${campoSelecao({ nome: "antecedencia", rotulo: "Antecedência mínima", opcoes: opcoes.map((a) => ({ valor: String(a.valor), texto: a.texto })), selecionado: String(e.atual), ...(e.erro ? { erro: e.erro } : {}), ajuda: "Quanto tempo antes do horário ainda dá para marcar. Exemplo: com 2 horas, quem pede às 10:00 só consegue horário a partir das 12:00." })}
${botao("Salvar")}`,
})}
</div>
<p class="pn-links"><a href="/painel/agenda">Voltar para a agenda</a></p>`,
    });
  }

  app.get("/painel/agenda/regras", guarda, async (req, reply) => {
    const atual = await lerAntecedencia(empresaDaConfiguracao(req));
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

  app.post("/painel/agenda/regras", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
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
    const r = await salvarAntecedencia(empresaId, sessaoDaRequisicao(req).contaId, escolhida.valor);
    if (r !== "ok") {
      return paginaNaoEncontrada(
        reply,
        "Empresa não encontrada",
        "Esta empresa não foi encontrada.",
      );
    }
    return reply.redirect("/painel/agenda/regras?ok=regras", 303);
  });

  // -------------------------------------------------------------------------------------------
  // Detalhe e histórico
  // -------------------------------------------------------------------------------------------

  /**
   * Quem fez: o cliente pelo link e a secretária (atores de sistema), o próprio usuário ou outra
   * pessoa da equipe.
   */
  function autorDoEvento(h: EventoHistorico, contaId: string): string {
    if (h.atorId === ATOR_LINK_PUBLICO) {
      return "pelo cliente, no link";
    }
    if (h.atorId === ATOR_SECRETARIA) {
      return "pela secretária";
    }
    if (h.atorId === ATOR_PAGAMENTO) {
      return "pelo pagamento online";
    }
    return h.atorId === contaId ? "por você" : "por outra pessoa da equipe";
  }

  function descreverEvento(h: EventoHistorico): string {
    if (h.acao === "inserir") {
      return h.statusDepois === "proposto"
        ? "Horário reservado, aguardando pagamento"
        : "Horário marcado";
    }
    if (h.statusDepois === "confirmado") {
      return "Pagamento confirmado";
    }
    if (h.statusDepois === "expirado") {
      return "Reserva liberada sem pagamento";
    }
    if (h.statusDepois === "cancelado") {
      return "Horário cancelado";
    }
    if (h.statusDepois === "remarcado") {
      return "Horário remarcado";
    }
    return "Horário alterado";
  }

  app.get("/painel/agenda/:id", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const [detalhe, empresa] = await Promise.all([
      id === null ? null : detalheAgendamento(empresaId, id),
      lerEmpresa(empresaId),
    ]);
    if (detalhe === null || empresa === null) {
      return semAgendamento(reply);
    }
    const fuso = empresa.fusoHorario;
    const sessao = sessaoDaRequisicao(req);
    const a = detalhe.agendamento;
    const veioDoTeste =
      a.origem === "secretaria" && (await agendamentosDeTeste(empresaId, [a.id])).has(a.id);
    const ok = parametro(req, "ok");
    // Relógio do PostgreSQL (o mesmo que o POST usa), não o do processo.
    // Proposto (aguardando pagamento) futuro: só cancelar. Confirmado futuro: remarcar e cancelar.
    const agora = await agoraDoBanco(empresaId);
    const futuro = a.inicio.getTime() > agora.getTime();
    const podeRemarcar = a.status === "confirmado" && futuro;
    const podeCancelar = (a.status === "confirmado" || a.status === "proposto") && futuro;
    return entregar(req, reply, {
      titulo: "Horário marcado",
      conteudo: () => html`${ehChaveSucesso(ok) ? avisoOk(SUCESSOS[ok]) : ""}
<div class="ax-cartao">
<p class="pn-links">${selo(a)}${seloPagamentoComEspaco(a)}</p>
<dl class="pn-dados">
<dt>Cliente</dt><dd>${a.clienteNome}</dd>
${a.clienteTelefone === null ? "" : html`<dt>WhatsApp</dt><dd class="pn-hora">${telefoneLegivel(a.clienteTelefone)}</dd>`}
${a.origem === "link" ? html`<dt>Origem</dt><dd>Marcado pelo link</dd>` : ""}
${a.origem === "secretaria" ? html`<dt>Origem</dt><dd>Marcado pela secretária${veioDoTeste ? " (teste no simulador)" : ""}</dd>` : ""}
<dt>Serviço</dt><dd>${a.servicoNome}</dd>
<dt>Profissional</dt><dd>${a.profissionalNome}</dd>
<dt>Dia</dt><dd>${diaPorExtenso(diaLocal(a.inicio, fuso))}</dd>
<dt>Hora</dt><dd class="pn-hora">${formatarHora(a.inicio, fuso)} às ${formatarHora(a.fim, fuso)}</dd>
<dt>Preço combinado</dt><dd class="pn-hora">${formatarReais(a.precoCentavos)}</dd>
${linhasDoPagamento(a, { agora, fuso, papel: sessao.papel === "dono" ? "dono" : "administrador", pagamentoNoAmbiente: app.painel.pagamento !== null })}
${a.observacao ? html`<dt>Observação</dt><dd>${a.observacao}</dd>` : ""}
${a.status === "cancelado" ? html`<dt>Motivo do cancelamento</dt><dd>${a.motivoCancelamento ?? "Não informado"}</dd>` : ""}
${detalhe.remarcadoDeId ? html`<dt>Remarcado de</dt><dd><a href="/painel/agenda/${detalhe.remarcadoDeId}">ver o horário antigo</a></dd>` : ""}
${detalhe.remarcadoParaId ? html`<dt>Remarcado para</dt><dd><a href="/painel/agenda/${detalhe.remarcadoParaId}">ver o horário novo</a></dd>` : ""}
</dl>
${
  podeRemarcar || podeCancelar
    ? html`<p class="pn-links">${podeRemarcar ? html`<a class="ax-botao" href="/painel/agenda/${a.id}/remarcar">Remarcar</a>` : ""}${podeCancelar ? html`<a class="ax-botao linha" href="/painel/agenda/${a.id}/cancelar">Cancelar horário</a>` : ""}</p>`
    : ""
}
</div>
<div class="ax-cartao">
<h2 class="ax-titulo-secao">Histórico</h2>
<ul class="pn-historico">
${detalhe.historico.map((h) => html`<li>${descreverEvento(h)} em ${formatarDiaHora(h.criadoEm, fuso)}, ${autorDoEvento(h, sessao.contaId)}.</li>`)}
</ul>
</div>
<p class="pn-links"><a href="${comQuery("/painel/agenda", { data: diaLocal(a.inicio, fuso) })}">Voltar para a agenda</a></p>`,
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
    const empresa = await lerEmpresa(empresaDaConfiguracao(req));
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    // O aviso e o `visto` saem da mesma leitura do agendamento: o POST compara com o que a pessoa viu.
    const aviso = avisoAoCancelar(a.status, a.pagamento);
    const visto = situacaoDoHorario(a.status, pagamentoQueConfirmou(a.pagamento) !== null);
    const mesmoPago =
      a.status === "confirmado" && seloDoPagamento(a.status, a.pagamento)?.situacao === "pago";
    return entregar(req, reply, {
      ...(e.status ? { status: e.status } : {}),
      titulo: "Cancelar horário",
      conteudo: (csrf) => html`${e.erroGeral ? avisoErro(e.erroGeral) : ""}
<div class="ax-cartao">
<p class="ax-intro">Cancelar o horário de ${a.clienteNome}, ${a.servicoNome}, em ${formatarDiaHora(a.inicio, fuso)}, com ${a.profissionalNome}?</p>
${aviso === null ? "" : html`<div class="ax-aviso" role="note">${aviso}</div>`}
<p class="ax-nota">O horário fica guardado no histórico como cancelado.</p>
${formulario({
  acao: `/painel/agenda/${a.id}/cancelar`,
  csrf,
  filhos: html`${campoAreaTexto({ nome: "motivo", rotulo: "Motivo (se quiser)", valor: e.motivo ?? "", ...(e.erro ? { erro: e.erro } : {}), maximo: MOTIVO_CANCELAMENTO_MAX })}
<input type="hidden" name="visto" value="${visto}">
${botao(mesmoPago ? "Sim, cancelar mesmo pago" : "Sim, cancelar o horário")}`,
})}
<p class="pn-links"><a href="/painel/agenda/${a.id}">Não, voltar</a></p>
</div>`,
    });
  }

  /**
   * Página de cancelar depois de uma recusa. O agendamento é lido de novo: ele pode ter mudado (um
   * pagamento que chegou agora), e a página nova traz o aviso e o `visto` atuais.
   */
  async function paginaCancelarAtual(
    req: FastifyRequest,
    reply: FastifyReply,
    empresaId: EmpresaId,
    id: string,
    e: { status?: number; erroGeral?: string; erro?: string; motivo?: string },
  ): Promise<FastifyReply> {
    const atual = await lerAgendamento(empresaId, id);
    return atual === null ? semAgendamento(reply) : paginaCancelar(req, reply, atual, e);
  }

  app.get("/painel/agenda/:id/cancelar", guarda, async (req, reply) => {
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(empresaDaConfiguracao(req), id);
    if (a === null) {
      return semAgendamento(reply);
    }
    if (a.status !== "confirmado" && a.status !== "proposto") {
      return paginaCancelar(req, reply, a, {
        status: 409,
        erroGeral: "Este horário não está mais confirmado. Veja os detalhes.",
      });
    }
    return paginaCancelar(req, reply, a, {});
  });

  app.post("/painel/agenda/:id/cancelar", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(empresaId, id);
    if (id === null || a === null) {
      return semAgendamento(reply);
    }
    const motivo = textoDoCorpo(req.body, "motivo");
    // A situação que a página mostrou. Sem ela (ou fora dos três textos), nada é cancelado.
    const visto = lerSituacaoVista(textoDoCorpo(req.body, "visto"));
    if (visto === null) {
      return paginaCancelarAtual(req, reply, empresaId, id, {
        status: 400,
        erroGeral: "Confira a situação do horário abaixo e confirme de novo.",
        motivo,
      });
    }
    const r = await cancelar(empresaId, sessaoDaRequisicao(req).contaId, id, motivo, { visto });
    switch (r) {
      case "ok":
        return reply.redirect(`/painel/agenda/${id}?ok=cancelado`, 303);
      case "nao_encontrado":
        return semAgendamento(reply);
      case "ja_alterado":
        return paginaCancelarAtual(req, reply, empresaId, id, {
          status: 409,
          erroGeral: MSG_ALTERADO,
          motivo,
        });
      case "ja_comecou":
        return paginaCancelarAtual(req, reply, empresaId, id, {
          status: 409,
          erroGeral: "Este horário já começou. Não dá mais para cancelar.",
          motivo,
        });
      case "acabou_de_pagar":
        return paginaCancelarAtual(req, reply, empresaId, id, {
          status: 409,
          erroGeral: "O cliente acabou de pagar. O horário não foi cancelado.",
          motivo,
        });
      case "situacao_mudou":
        return paginaCancelarAtual(req, reply, empresaId, id, {
          status: 409,
          erroGeral: "A situação deste horário mudou. Confira de novo.",
          motivo,
        });
      case "dados_invalidos":
        return paginaCancelarAtual(req, reply, empresaId, id, {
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
    const empresaId = empresaDaConfiguracao(req);
    const [empresa, profissionais] = await Promise.all([
      lerEmpresa(empresaId),
      listarProfissionais(empresaId),
    ]);
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    const ativos = profissionais.filter((p) => p.ativo || p.id === a.profissionalId);
    const destino = ativos.find((p) => p.id === lerUuid(e.profissional)) ?? null;
    const dia = lerDia(e.data);
    const duracaoMin = Math.round((a.fim.getTime() - a.inicio.getTime()) / 60_000);
    let horarios: { inicio: Date; rotulo: string }[] | null = null;
    if (destino !== null && dia !== null) {
      horarios = await horariosLivres(empresaId, {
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
<p class="ax-intro">${a.clienteNome}, ${a.servicoNome}, hoje marcado para ${formatarDiaHora(a.inicio, fuso)}, com ${a.profissionalNome}.</p>
<p class="ax-nota">O preço combinado (${formatarReais(a.precoCentavos)}) continua o mesmo.</p>
<form method="get" action="/painel/agenda/${a.id}/remarcar">
${campoSelecao({ nome: "profissional", rotulo: "Profissional", opcoes: ativos.map((p) => ({ valor: p.id, texto: p.nome })), selecionado: destino?.id ?? a.profissionalId })}
${campoTexto({ nome: "data", rotulo: "Novo dia", tipo: "date", valor: dia ?? "" })}
${botao("Ver horários livres", "linha")}
</form>
</div>
${
  destino !== null && dia !== null && horarios !== null
    ? html`<div class="ax-cartao">
<p class="ax-intro">Novo horário em ${diaPorExtenso(dia)}, com ${destino.nome}.</p>
${horariosEmFormulario({
  csrf,
  acao: `/painel/agenda/${a.id}/remarcar`,
  escondidos: { profissional: destino.id, data: dia },
  horarios,
  escolhido: e.inicio ?? "",
  ...(e.erros?.inicio ? { erro: e.erros.inicio } : {}),
  extra: html``,
  textoBotao: "Remarcar",
})}
</div>`
    : ""
}
<p class="pn-links"><a href="/painel/agenda/${a.id}">Voltar sem remarcar</a></p>`,
    });
  }

  app.get("/painel/agenda/:id/remarcar", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(empresaId, id);
    if (a === null) {
      return semAgendamento(reply);
    }
    const empresa = await lerEmpresa(empresaId);
    const fuso = empresa?.fusoHorario ?? "America/Sao_Paulo";
    if (a.status !== "confirmado") {
      return paginaRemarcar(req, reply, a, {
        status: 409,
        erroGeral:
          a.status === "proposto"
            ? "Este horário ainda aguarda o pagamento: não dá para remarcar. Você pode cancelá-lo."
            : "Este horário não está mais confirmado. Veja os detalhes.",
        profissional: a.profissionalId,
        data: diaLocal(a.inicio, fuso),
      });
    }
    const data = parametro(req, "data");
    const profissional = parametro(req, "profissional");
    return paginaRemarcar(req, reply, a, {
      profissional: profissional === "" ? a.profissionalId : profissional,
      data: data === "" ? diaLocal(a.inicio, fuso) : data,
    });
  });

  app.post("/painel/agenda/:id/remarcar", guarda, async (req, reply) => {
    const empresaId = empresaDaConfiguracao(req);
    const id = idDaUrl(req);
    const a = id === null ? null : await lerAgendamento(empresaId, id);
    if (id === null || a === null) {
      return semAgendamento(reply);
    }
    const profissionalTexto = textoDoCorpo(req.body, "profissional");
    const pid = lerUuid(profissionalTexto);
    const destino = pid === null ? null : await lerProfissional(empresaId, pid);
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
    const r = await remarcar(empresaId, sessaoDaRequisicao(req).contaId, {
      agendamentoId: id,
      novoInicio: inicio,
      profissionalId: pid,
    });
    if (r.ok) {
      return reply.redirect(`/painel/agenda/${r.id}?ok=remarcado`, 303);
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
