import {
  CLIENTE_NOME_MAX,
  ehMinutoInteiro,
  lerDia,
  lerTextoObrigatorio,
} from "../dominio/agenda.ts";
import { ATOR_SECRETARIA } from "../dominio/atores.ts";
import { formatarReais } from "../dominio/dinheiro.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type AmbienteMp,
  type EstadoDevolucao,
  LIMITE_PROPOSTOS_POR_CLIENTE,
  type MotivoDevolucao,
  type SituacaoDaReserva,
  situacaoDaReserva,
} from "../dominio/pagamento.ts";
import {
  type ContextoConversa,
  DIAS_SECRETARIA,
  LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE,
  MAX_HORARIOS_POR_CHAMADA,
  type TipoProposta,
  VEZ_VALIDADE_MINUTOS,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import {
  acharOuCriarClienteNaTransacao,
  type ClienteCifrado,
  ErroEmpresaInexistente,
  prepararCliente,
} from "./clientes.ts";
import {
  cobrancaDoAgendamentoNaTransacao,
  conexaoLigadaNaTransacao,
  conexaoLigadaSemTrava,
  criarCobrancaNaTransacao,
  lerReservasNaTransacao,
  propostosDoClienteNaTransacao,
  type ReservaLida,
} from "./cobrancas.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import {
  gradeDoDia,
  horarioLivreNaTransacao,
  servicoDoProfissionalNaTransacao,
} from "./disponibilidade.ts";

export type { ContextoConversa } from "../dominio/secretaria.ts";

/**
 * A agenda da secretária (fatia 1.5a): o caminho ESTREITO entre o modelo e a agenda. Vale a mesma
 * fronteira do link público (R12; docs/banco.md, "Secretária"): a secretária fala com o cliente e
 * NUNCA sabe por que um horário não está livre (compromisso pessoal, pausa, outro cliente). Se o
 * modelo não recebe o dado, nenhum prompt o faz vazar. Por isso este módulo:
 *  - nunca importa a agenda interna do painel, a configuração, o pool nem `pg` (override do Biome e
 *    teste SF1);
 *  - nunca consulta a ocupação da agenda nem o motivo de um horário não valer, nunca desconsidera
 *    um agendamento (nem passa "ignorar") e nunca lê a mensagem de um erro do banco, só `code` e
 *    `constraint` (teste SF2). O único teste de horário é "o instante está na lista de livres", o
 *    MESMO predicado da grade pública (`disponibilidade.ts`);
 *  - devolve tipos fechados: o "não" de horário é sempre `indisponivel`, sem motivo;
 *  - só decifra o que é da PRÓPRIA conversa: o telefone dela e o nome que o cliente disse na
 *    proposta, para criar o cliente na primeira confirmação (o AAD de cada campo é diferente, então
 *    os bytes não se copiam: decifra e cifra de novo, fora da transação).
 *
 * Nenhuma função recebe empresa, telefone ou cliente "vindos do modelo": tudo vem do
 * `ContextoConversa`, montado pelo backend a partir da conversa. E o banco manda: a conversa tem de
 * existir na empresa, com o mesmo índice de telefone, aberta (janela de 24 h) e `ativa` (R8); o
 * cliente é sempre o do telefone da conversa, achado pelo índice cego (o `clienteId` de
 * `ContextoConversa` é IGNORADO aqui: campo herdado, nunca lido nem confiado). Toda gravação usa
 * `comEmpresa(..., { atorId: ATOR_SECRETARIA })`, com o cofre obtido ANTES (regra de `chaves.ts`).
 *
 * A VEZ do turno (a mesma de `secretaria-conversas.ts`) protege toda gravação da agenda: propor
 * (marcar, remarcar, cancelar) e confirmar recebem a `VezDoTurno` e, como PRIMEIRA coisa dentro da
 * transação, conferem na linha da conversa que o `turno_id` ainda é o dela, que a vez não passou de
 * 3 minutos (relógio do banco) e que a conversa continua `ativa` (fecha a corrida com
 * `chamarDono`, R8). Sem isso: `ErroSecretariaAgenda("vez_perdida")` e nada é gravado.
 *
 * Ordem fixa das travas: CONVERSA (`FOR NO KEY UPDATE`, a mesma de `comVez`: ela conflita com o
 * `UPDATE` do estado em `chamarDono`, o que serializa as duas, e não conflita com o `FOR KEY SHARE`
 * das chaves estrangeiras nem bloqueia a leitura; um `FOR KEY SHARE` NÃO serviria, porque não
 * conflita com esse `UPDATE`), proposta (FOR UPDATE), empresa (FOR SHARE), cliente (achar ou
 * criar), trava consultiva do cliente (a MESMA classe do link, para link e secretária se
 * enfileirarem no mesmo cliente), profissional (FOR UPDATE), linha do agendamento alvo. A conversa
 * vem sempre primeiro (como em `comVez`) e ninguém a pega depois de empresa, cliente, profissional
 * ou agendamento: o painel não toma a trava do cliente nem toca na conversa, e o link e a secretária
 * tomam a trava do cliente sempre antes do profissional: sem ciclo.
 * A conta do Mercado Pago entra logo depois da trava do cliente e antes do profissional, só quando
 * o serviço cobra online (`FOR SHARE` em `conexaoLigadaNaTransacao`): a mesma ordem do link. Nenhuma
 * chamada ao provedor (rede) acontece dentro desta transação.
 */

/** Erro inesperado da agenda da secretária: o código é fixo; a causa (sem texto) fica em `cause`. */
export class ErroSecretariaAgenda extends Error {
  readonly codigo: "erro_interno" | "dado_ilegivel" | "vez_perdida";
  constructor(
    codigo: "erro_interno" | "dado_ilegivel" | "vez_perdida",
    opcoes?: { cause?: unknown },
  ) {
    super(codigo, opcoes);
    this.name = "ErroSecretariaAgenda";
    this.codigo = codigo;
  }
}

/**
 * A vez do turno (mesma forma de `Vez` em `secretaria-conversas.ts`, que este módulo não importa:
 * fronteira SF1). `Vez` é atribuível a ela.
 */
export interface VezDoTurno {
  readonly empresaId: EmpresaId;
  readonly conversaId: string;
  readonly turnoId: string;
}

/** Classe da trava consultiva "cliente": a mesma de `link-marcacao.ts` (7301). */
const CLASSE_TRAVA_CLIENTE = 7301;

/** Reservas que a conversa mostra ao cliente (no máximo 5, as mais novas primeiro). */
const MAX_RESERVAS_DO_CLIENTE = 5;
/** Janela em que uma reserva vencida ou devolvida ainda aparece para o cliente. */
const JANELA_RESERVA_CLIENTE_MS = 24 * 60 * 60 * 1000;
const SITUACOES_DO_CLIENTE: readonly SituacaoDaReserva[] = [
  "abrindo",
  "teste",
  "aguardando",
  "vencida",
  "devolvida",
];

// ---------------------------------------------------------------------------------------------
// Tipos de resultado (fechados: nenhum motivo da agenda)
// ---------------------------------------------------------------------------------------------

export interface ServicoDaSecretaria {
  readonly id: string;
  readonly nome: string;
  readonly duracaoMin: number;
  /** Centavos (R13). `null` quando o dono desligou "informar preços". */
  readonly precoCentavos: number | null;
  readonly profissionais: ReadonlyArray<{ readonly id: string; readonly nome: string }>;
}

export interface HorarioDaSecretaria {
  readonly profissionalId: string;
  readonly profissionalNome: string;
  readonly inicio: Date;
  /** "HH:MM" no fuso da empresa. */
  readonly rotulo: string;
}

export interface DadosProposta {
  readonly servicoId: string;
  readonly profissionalId: string;
  /** Início, em minuto inteiro. A duração e o preço vêm do serviço. */
  readonly inicio: Date;
  /** O nome que o cliente disse na conversa. */
  readonly nomeCliente: string;
}

export interface DestinoProposta {
  /** Opcional: sem ele, o mesmo profissional do agendamento. */
  readonly profissionalId?: string;
  readonly inicio: Date;
}

export type ResultadoProposta =
  | {
      readonly ok: true;
      readonly propostaId: string;
      readonly resumo: string;
      /** Só quando a proposta paga ao reservar (ausente no resto). */
      readonly pagaAoReservar?: true;
    }
  | {
      readonly ok: false;
      readonly motivo:
        | "indisponivel"
        | "limite_agendamentos"
        | "dado_invalido"
        | "exige_pagamento"
        | "pagamento_indisponivel"
        | "limite_reservas";
    };

export type ResultadoPropostaAlteracao =
  | { readonly ok: true; readonly propostaId: string; readonly resumo: string }
  | {
      readonly ok: false;
      readonly motivo:
        | "indisponivel"
        | "dado_invalido"
        | "nao_encontrado"
        | "fora_do_prazo"
        | "pago_fale_com_a_empresa"
        | "aguardando_pagamento";
    };

/**
 * O que a secretária diz de uma reserva paga ou aguardando pagamento (sem endereço do checkout, nome
 * nem telefone). `pagamento` só vem quando o agendamento tem cobrança.
 */
export interface PagamentoDaReserva {
  readonly situacao: SituacaoDaReserva;
  readonly cobrancaId: string;
  readonly referencia: string;
  readonly valorCentavos: number;
  readonly reservaAte: Date;
  /** "HH:MM" do fim da reserva, no fuso da empresa. */
  readonly reservaRotulo: string;
  readonly servicoNome: string;
  readonly dia: string;
  readonly hora: string;
  readonly devolucao: { readonly motivo: MotivoDevolucao; readonly estado: EstadoDevolucao } | null;
}

/** Uma reserva do cliente da conversa: o que `PagamentoDaReserva` diz, mais o agendamento original. */
export interface ReservaDoCliente extends PagamentoDaReserva {
  readonly agendamentoId: string;
}

export type ResultadoConfirmacao =
  | {
      readonly ok: true;
      /** `true`: a proposta já tinha sido confirmada (nada novo foi gravado). */
      readonly repetido: boolean;
      readonly tipo: TipoProposta;
      /** Marcar e remarcar: o agendamento novo. Cancelar: o agendamento cancelado. */
      readonly agendamentoId: string;
      readonly resumo: string;
      /** Só marcar com cobrança (ausente = agendamento sem cobrança). */
      readonly pagamento?: PagamentoDaReserva;
    }
  | {
      readonly ok: false;
      readonly motivo:
        | "nao_encontrada"
        | "vencida"
        | "indisponivel"
        | "limite_agendamentos"
        | "ja_alterado"
        | "fora_do_prazo"
        | "exige_pagamento"
        | "pago_fale_com_a_empresa"
        | "pagamento_indisponivel"
        | "limite_reservas"
        | "pagamento_mudou"
        | "orcamento_usado";
    };

/** O agendamento futuro do cliente da conversa. Nunca nome, telefone nem observação. */
export interface AgendamentoDoCliente {
  readonly id: string;
  readonly servicoNome: string;
  readonly profissionalNome: string;
  readonly inicio: Date;
  /** Dia local "AAAA-MM-DD", formatado no PostgreSQL com o fuso da empresa. */
  readonly dia: string;
  /** "HH:MM" local. */
  readonly rotulo: string;
  /** Ainda dá para remarcar ou cancelar (dentro da antecedência)? */
  readonly podeAlterar: boolean;
}

/** A proposta aberta da conversa (para a conferência do "sim", R5, no laço). */
export interface PropostaAberta {
  readonly id: string;
  readonly tipo: TipoProposta;
  readonly seqMensagemCliente: number;
  readonly criadaEm: Date;
  readonly expiraEm: Date;
}

export interface SecretariaAgenda {
  /**
   * Serviços ativos da empresa, com duração, preço (só se `informar_precos`) e profissionais
   * ativos. Contexto que não vale (conversa de outra empresa, inexistente, fechada ou chamada ao
   * dono) ou empresa inativa: lista vazia.
   */
  servicosDaSecretaria(ctx: ContextoConversa): Promise<ServicoDaSecretaria[]>;
  /**
   * Horários LIVRES do dia (no máximo 40, por início): para cada profissional ativo que faz o
   * serviço (ou só o pedido), a grade do link público com só os `livre`. Dia fora da janela
   * (de hoje a hoje + 59 dias), dado inválido, contexto que não vale ou empresa inativa: lista
   * vazia.
   */
  horariosDaSecretaria(
    ctx: ContextoConversa,
    servicoId: string,
    dia: string,
    profissionalId?: string,
  ): Promise<HorarioDaSecretaria[]>;
  /**
   * Grava a PROPOSTA de marcar (não a agenda): vale 15 minutos e não ocupa horário. Substitui a
   * proposta aberta anterior. Confere serviço do profissional, horário livre (R3) e o limite de 4
   * futuros da secretária (pré-checagem; a confirmação confere de novo sob trava).
   * `seqCliente`: a última mensagem do cliente agora (base do "sim na mensagem seguinte").
   * Toda proposta e a confirmação exigem a `vez` do turno (veja o topo do arquivo); sem ela (trocada,
   * vencida, de outra conversa ou conversa que já chamou o dono) lançam
   * `ErroSecretariaAgenda("vez_perdida")` e não gravam nada.
   */
  proporMarcacao(
    ctx: ContextoConversa,
    vez: VezDoTurno,
    dados: DadosProposta,
    seqCliente: number,
  ): Promise<ResultadoProposta>;
  /**
   * Proposta de remarcar: só agendamento confirmado, futuro e do cliente da conversa
   * (`nao_encontrado` é a mesma resposta para id inexistente, de outro telefone ou de outra
   * empresa), dentro do prazo, mesmo serviço e duração, destino livre.
   */
  proporRemarcacao(
    ctx: ContextoConversa,
    vez: VezDoTurno,
    agendamentoId: string,
    destino: DestinoProposta,
    seqCliente: number,
  ): Promise<ResultadoPropostaAlteracao>;
  /** Proposta de cancelar: as mesmas regras de dono e prazo. */
  proporCancelamento(
    ctx: ContextoConversa,
    vez: VezDoTurno,
    agendamentoId: string,
    seqCliente: number,
  ): Promise<ResultadoPropostaAlteracao>;
  /**
   * Executa a proposta aberta (marcar, remarcar ou cancelar) com as travas, a conferência de R1 e
   * R3 e o limite de 4. Idempotente: confirmar de novo devolve o mesmo resultado (`repetido`). O
   * "sim" do cliente (R5) é conferido ANTES, no laço; aqui se confere o que depende do banco:
   * proposta aberta, da conversa e não vencida (relógio do banco), e a vez do turno (a conversa
   * que virou `precisa_do_dono` depois de propor não confirma mais: R8).
   */
  confirmarProposta(
    ctx: ContextoConversa,
    vez: VezDoTurno,
    propostaId: string,
  ): Promise<ResultadoConfirmacao>;
  /** Futuros confirmados do cliente do telefone da conversa (achado pelo índice cego). */
  agendamentosDoCliente(ctx: ContextoConversa): Promise<AgendamentoDoCliente[]>;
  /** A proposta aberta da conversa, se houver. */
  propostaAberta(ctx: ContextoConversa): Promise<PropostaAberta | null>;
  /**
   * As reservas do cliente da conversa (de link e de secretária) em `abrindo`, `teste`, `aguardando`,
   * `vencida` ou `devolvida`. Só leitura. `vencida` só com endereço já criado; `vencida` e `devolvida`
   * só se criadas nas últimas 24 h; no máximo 5, mais novas primeiro.
   */
  reservasDoCliente(ctx: ContextoConversa): Promise<ReservaDoCliente[]>;
  /**
   * As reservas que ligam a guarda de pagamento, da mais nova para a mais antiga: `aguardando`, `abrindo` e
   * `teste` sempre; `vencida` e `devolvida` só se criadas nas últimas 24 h e sem atendimento confirmado
   * criado depois delas. Só leitura; nada de endereço nem nome (correção 1, achados 6 e 7).
   */
  reservasSemPagamento(ctx: ContextoConversa): Promise<ReservaSemPagamentoDaConversa[]>;
  /**
   * Outra reserva deste cliente (que não a `cobrancaId`) que morreu sem pagamento: vencida ou cancelada,
   * criada nas últimas 24 h. Vale para dizer "pague só por este link" (correção 1, achado 13).
   */
  temOutraReservaMorta(ctx: ContextoConversa, cobrancaId: string): Promise<boolean>;
}

/** Uma reserva que liga a guarda: a situação e o dia e a hora do atual (sem endereço). */
export interface ReservaSemPagamentoDaConversa {
  readonly situacao: SituacaoDaReserva;
  readonly dia: string;
  readonly hora: string;
}

export interface OpcoesSecretariaAgenda {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  /**
   * Cobrança na reserva: sem esta opção, a secretária não marca serviço pago (`exige_pagamento`). Com
   * ela, marca, na conta ligada do `ambiente` (o da configuração do Mercado Pago).
   */
  readonly cobranca?: { readonly ambiente: AmbienteMp };
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

interface ErroPg {
  code?: string;
  constraint?: string;
}

/** Só o código e a restrição do erro: a mensagem nunca é lida (ela traria o motivo da recusa). */
function lerErroPg(erro: unknown): ErroPg {
  if (typeof erro !== "object" || erro === null) {
    return {};
  }
  const { code, constraint } = erro as ErroPg;
  return {
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof constraint === "string" ? { constraint } : {}),
  };
}

/** O que identifica o orçamento aceito: por cliente e serviço (proposta) ou por id e valor (confirmação). */
interface FiltroAceito {
  readonly id: string | null;
  readonly telefoneIndice: Buffer | null;
  readonly servicoId: string | null;
  readonly valorCentavos: number | null;
  /** Na proposta, o orçamento já usado numa confirmação não serve; na confirmação o índice único decide. */
  readonly semConfirmada: boolean;
  /** Na confirmação, trava o orçamento (FOR SHARE) até o fim da transação: o cancelamento espera. */
  readonly travar: boolean;
}

/** A única leitura de orçamentos da agenda: o aceito mais recente que bate com o filtro. */
async function lerOrcamentoAceito(
  tx: Transacao,
  empresaId: EmpresaId,
  filtro: FiltroAceito,
): Promise<{ id: string; valor_centavos: number } | undefined> {
  const { rows } = await tx.query<{ id: string; valor_centavos: number }>(
    `SELECT o.id, o.valor_centavos
       FROM public.orcamentos o
      WHERE o.empresa_id = $1 AND o.estado = 'aceito'
        AND ($2::uuid IS NULL OR o.id = $2)
        AND ($3::bytea IS NULL OR o.telefone_indice = $3)
        AND ($4::uuid IS NULL OR o.servico_id = $4)
        AND ($5::int IS NULL OR o.valor_centavos = $5)
        AND (NOT $6::boolean OR app.orcamento_livre(o.id))
      ORDER BY o.respondido_em DESC, o.id DESC
      LIMIT 1
      ${filtro.travar ? "FOR SHARE OF o" : ""}`,
    [
      empresaId,
      filtro.id,
      filtro.telefoneIndice,
      filtro.servicoId,
      filtro.valorCentavos,
      filtro.semConfirmada,
    ],
  );
  return rows[0];
}

/**
 * O erro do banco é uma recusa de regra (vira "indisponível") e não um defeito? `23P01` (restrição
 * de exclusão ou trigger) e `23514` SEM restrição (erro lançado por trigger). `23514` com restrição
 * é uma `CHECK` violada: bug do código, não recusa. Também o orçamento já usado por outra
 * confirmação (`23505` no índice `propostas_orcamento_usado_idx`), e o serviço que passou a cobrar
 * online (`42501`, `servico_exige_pagamento`: a confirmação de marcar não grava sem pagamento).
 */
function ehRecusaDoBanco(erro: unknown): boolean {
  const { code, constraint } = lerErroPg(erro);
  return (
    code === "23P01" ||
    (code === "23514" && constraint === undefined) ||
    (code === "23505" && constraint === "propostas_orcamento_usado_idx") ||
    (code === "42501" && constraint === "servico_exige_pagamento")
  );
}

/**
 * O motivo de uma recusa do banco na confirmação: o serviço que passou a cobrar, o orçamento já usado
 * por outra reserva, ou o resto (horário, R1 e triggers), que é "indisponível".
 */
function motivoDaRecusaDoBanco(
  erro: unknown,
): "exige_pagamento" | "orcamento_usado" | "indisponivel" {
  const { code, constraint } = lerErroPg(erro);
  if (constraint === "servico_exige_pagamento") {
    return "exige_pagamento";
  }
  return code === "23505" && constraint === "propostas_orcamento_usado_idx"
    ? "orcamento_usado"
    : "indisponivel";
}

/** A reserva lida, do jeito que a secretária pode dizer (sem endereço do checkout). */
function paraPagamento(l: ReservaLida): PagamentoDaReserva {
  return {
    situacao: situacaoDaReserva(l.fatos),
    cobrancaId: l.cobrancaId,
    referencia: l.referencia,
    valorCentavos: l.valorCentavos,
    reservaAte: l.reservaAte,
    reservaRotulo: l.reservaRotulo,
    servicoNome: l.servicoNome,
    dia: l.dia,
    hora: l.hora,
    devolucao: l.devolucao,
  };
}

/**
 * As reservas (cobranças) do cliente da conversa, a mais nova primeiro. O cliente é o do telefone da
 * conversa, achado pelo índice cego (sem decifrar nada), a mesma junção de `agendamentosDoCliente`.
 */
async function reservasDaConversa(tx: Transacao, ctx: ContextoConversa): Promise<ReservaLida[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT c.id
       FROM public.conversas cv
       JOIN public.clientes c
         ON c.empresa_id = cv.empresa_id AND c.telefone_indice = cv.telefone_indice
      WHERE cv.empresa_id = $1 AND cv.id = $2 AND cv.telefone_indice = $3`,
    [ctx.empresaId, ctx.conversaId, ctx.telefoneIndice],
  );
  const clienteId = rows[0]?.id;
  if (clienteId === undefined) {
    return [];
  }
  return lerReservasNaTransacao(tx, ctx.empresaId, { clienteId });
}

/** O atendimento confirmado mais novo do cliente da conversa (quando foi criado); `null` se não há. */
async function ultimoConfirmadoDoCliente(
  tx: Transacao,
  ctx: ContextoConversa,
): Promise<Date | null> {
  const { rows } = await tx.query<{ ultimo: Date | null }>(
    `SELECT max(a.criado_em) AS ultimo
       FROM public.conversas cv
       JOIN public.clientes c
         ON c.empresa_id = cv.empresa_id AND c.telefone_indice = cv.telefone_indice
       JOIN public.agendamentos a
         ON a.empresa_id = c.empresa_id AND a.cliente_id = c.id
      WHERE cv.empresa_id = $1 AND cv.id = $2 AND cv.telefone_indice = $3
        AND a.status = 'confirmado'`,
    [ctx.empresaId, ctx.conversaId, ctx.telefoneIndice],
  );
  return rows[0]?.ultimo ?? null;
}

/** A reserva do agendamento (original) como a secretária a mostra; `undefined` = sem cobrança. */
async function pagamentoDaReserva(
  tx: Transacao,
  empresaId: EmpresaId,
  agendamentoId: string,
): Promise<PagamentoDaReserva | undefined> {
  const [lida] = await lerReservasNaTransacao(tx, empresaId, { agendamentoId });
  return lida === undefined ? undefined : paraPagamento(lida);
}

const DIA_MS = 24 * 60 * 60 * 1000;
/** Janela sã de um início: de ontem até o horizonte (60 dias) mais 2 de folga. */
const JANELA_PASSADO_MS = DIA_MS;
const JANELA_FUTURO_MS = (DIAS_SECRETARIA + 2) * DIA_MS;

function inicioSao(inicio: Date): boolean {
  const t = inicio.getTime();
  const agora = Date.now();
  return t >= agora - JANELA_PASSADO_MS && t <= agora + JANELA_FUTURO_MS;
}

function seqValido(seq: unknown): seq is number {
  return typeof seq === "number" && Number.isInteger(seq) && seq >= 0 && seq <= 1_000_000_000;
}

/** O contexto tem a forma certa? (Quem manda é o banco; isto só evita consulta com lixo.) */
function contextoSao(ctx: ContextoConversa): boolean {
  return (
    lerUuid(ctx.conversaId) !== null &&
    Buffer.isBuffer(ctx.telefoneIndice) &&
    ctx.telefoneIndice.length === 32
  );
}

const DIAS_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"] as const;

interface QuandoLocal {
  readonly dow: number;
  readonly dm: string;
  readonly hm: string;
}

const rotuloQuando = (q: QuandoLocal): string => `${DIAS_SEMANA[q.dow] ?? ""} ${q.dm} às ${q.hm}`;

/** A vez é desta conversa e tem forma de vez? (O banco decide se ainda vale: `travarVez`.) */
function vezCombina(ctx: ContextoConversa, vez: VezDoTurno): boolean {
  return (
    vez.empresaId === ctx.empresaId &&
    vez.conversaId === ctx.conversaId &&
    lerUuid(vez.turnoId) !== null
  );
}

/**
 * PRIMEIRA coisa de toda gravação da agenda: a vez do turno vale (é o `turno_id` da conversa, tem
 * menos de 3 minutos no relógio do banco) e a conversa está `ativa` (R8). Trava a linha da conversa
 * com `FOR NO KEY UPDATE`, a mesma de `comVez`: serializa com `chamarDono` e com as demais
 * gravações do turno e fica até o fim da transação. Sem a vez: `vez_perdida`, nada gravado.
 */
async function travarVez(tx: Transacao, vez: VezDoTurno): Promise<void> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM public.conversas
      WHERE empresa_id = $1 AND id = $2 AND turno_id = $3
        AND turno_desde > clock_timestamp() - make_interval(mins => $4::int)
        AND estado = 'ativa'
        FOR NO KEY UPDATE`,
    [vez.empresaId, vez.conversaId, vez.turnoId, VEZ_VALIDADE_MINUTOS],
  );
  if (!rowCount) {
    throw new ErroSecretariaAgenda("vez_perdida");
  }
}

async function travarEmpresaAtiva(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const { rowCount } = await tx.query(
    "SELECT 1 FROM public.empresas WHERE id = $1 AND ativo FOR SHARE",
    [empresaId],
  );
  return (rowCount ?? 0) > 0;
}

interface ConversaDoBanco {
  /** O cliente do telefone da conversa (achado pelo índice cego), ou `null` se ainda não existe. */
  readonly clienteId: string | null;
}

/**
 * A conversa existe na empresa, com o mesmo índice de telefone, está aberta (janela de 24 h) e
 * `ativa` (R8: depois de chamar o dono, a secretária não mexe mais na agenda)? `null` = não vale.
 * O cliente é sempre o do telefone da conversa; o `clienteId` do contexto nunca é usado.
 */
async function conversaValida(
  tx: Transacao,
  ctx: ContextoConversa,
): Promise<ConversaDoBanco | null> {
  const { rows } = await tx.query<{ cliente_id: string | null }>(
    `SELECT c.cliente_id
       FROM public.conversas c
      WHERE c.empresa_id = $1 AND c.id = $2 AND c.telefone_indice = $3
        AND c.estado = 'ativa' AND c.janela_fim > clock_timestamp()`,
    [ctx.empresaId, ctx.conversaId, ctx.telefoneIndice],
  );
  const conversa = rows[0];
  if (conversa === undefined) {
    return null;
  }
  const { rows: achados } = await tx.query<{ id: string }>(
    "SELECT id FROM public.clientes WHERE empresa_id = $1 AND telefone_indice = $2",
    [ctx.empresaId, ctx.telefoneIndice],
  );
  return { clienteId: achados[0]?.id ?? conversa.cliente_id };
}

/**
 * Pré-condição das LEITURAS (serviços e horários): empresa ativa e a mesma conversa que as
 * gravações exigem (`conversaValida`). Leitura simples, sem trava: não há gravação a proteger.
 */
async function leituraValida(tx: Transacao, ctx: ContextoConversa): Promise<boolean> {
  const { rowCount } = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1 AND ativo", [
    ctx.empresaId,
  ]);
  return (rowCount ?? 0) > 0 && (await conversaValida(tx, ctx)) !== null;
}

/**
 * Quantos futuros de origem "secretaria" o cliente já tem, propostos (aguardando pagamento) ou
 * confirmados.
 */
async function futurosDaSecretaria(
  tx: Transacao,
  empresaId: EmpresaId,
  clienteId: string,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM public.agendamentos
      WHERE empresa_id = $1 AND cliente_id = $2 AND origem = 'secretaria'
        AND status IN ('proposto', 'confirmado') AND lower(periodo) > clock_timestamp()`,
    [empresaId, clienteId],
  );
  return rows[0]?.n ?? 0;
}

interface AlvoDaProposta {
  readonly id: string;
  readonly servico_id: string;
  readonly profissional_id: string;
  readonly preco_centavos: number;
  readonly minutos: number;
  readonly no_prazo: boolean;
  /** Só os status pedidos chegam aqui: `confirmado` ou `proposto`. */
  readonly status: "confirmado" | "proposto";
}

/**
 * O agendamento futuro do cliente, com um dos `statusPedidos` (confirmado, ou proposto ainda não
 * pago). `null` = não existe para esta conversa.
 */
async function alvoDoCliente(
  tx: Transacao,
  empresaId: EmpresaId,
  clienteId: string,
  agendamentoId: string,
  statusPedidos: readonly ("confirmado" | "proposto")[],
): Promise<AlvoDaProposta | null> {
  const { rows } = await tx.query<AlvoDaProposta>(
    `SELECT a.id, a.servico_id, a.profissional_id, a.preco_centavos, a.status,
            (extract(epoch FROM upper(a.periodo) - lower(a.periodo)) / 60)::int AS minutos,
            lower(a.periodo) >= clock_timestamp()
              + make_interval(mins => e.antecedencia_min) AS no_prazo
       FROM public.agendamentos a
       JOIN public.empresas e ON e.id = a.empresa_id
      WHERE a.empresa_id = $1 AND a.id = $2 AND a.cliente_id = $3
        AND a.status = ANY($4::text[]) AND lower(a.periodo) > clock_timestamp()`,
    [empresaId, agendamentoId, clienteId, statusPedidos],
  );
  return rows[0] ?? null;
}

interface LinhaResumo {
  tipo: TipoProposta;
  preco_centavos: number | null;
  informar_precos: boolean;
  tipo_preco: string | null;
  com_orcamento: boolean;
  paga_ao_reservar: boolean;
  servico_nome: string | null;
  prof_nome: string | null;
  dow: number | null;
  dm: string | null;
  hm: string | null;
  alvo_servico_nome: string | null;
  alvo_prof_nome: string | null;
  alvo_dow: number | null;
  alvo_dm: string | null;
  alvo_hm: string | null;
}

/**
 * O resumo canônico da proposta, montado pelo backend (nunca pelo modelo): serviço, profissional,
 * dia e hora no fuso da empresa (formatados no PostgreSQL) e o preço do serviço (omitido se o dono
 * desligou "informar preços").
 */
async function resumoDaProposta(
  tx: Transacao,
  empresaId: EmpresaId,
  propostaId: string,
): Promise<string> {
  const { rows } = await tx.query<LinhaResumo>(
    `SELECT pr.tipo, pr.preco_centavos, COALESCE(sc.informar_precos, true) AS informar_precos,
            sv.tipo_preco, (pr.orcamento_id IS NOT NULL) AS com_orcamento,
            pr.paga_ao_reservar,
            sv.nome AS servico_nome, pf.nome AS prof_nome,
            extract(dow FROM pr.inicio AT TIME ZONE e.fuso_horario)::int AS dow,
            to_char(pr.inicio AT TIME ZONE e.fuso_horario, 'DD/MM') AS dm,
            to_char(pr.inicio AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hm,
            asv.nome AS alvo_servico_nome, apf.nome AS alvo_prof_nome,
            extract(dow FROM lower(al.periodo) AT TIME ZONE e.fuso_horario)::int AS alvo_dow,
            to_char(lower(al.periodo) AT TIME ZONE e.fuso_horario, 'DD/MM') AS alvo_dm,
            to_char(lower(al.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS alvo_hm
       FROM public.propostas_agendamento pr
       JOIN public.empresas e ON e.id = pr.empresa_id
       LEFT JOIN public.secretaria_config sc ON sc.empresa_id = pr.empresa_id
       LEFT JOIN public.servicos sv ON sv.empresa_id = pr.empresa_id AND sv.id = pr.servico_id
       LEFT JOIN public.profissionais pf
         ON pf.empresa_id = pr.empresa_id AND pf.id = pr.profissional_id
       LEFT JOIN public.agendamentos al
         ON al.empresa_id = pr.empresa_id AND al.id = pr.agendamento_alvo_id
       LEFT JOIN public.servicos asv ON asv.empresa_id = al.empresa_id AND asv.id = al.servico_id
       LEFT JOIN public.profissionais apf
         ON apf.empresa_id = al.empresa_id AND apf.id = al.profissional_id
      WHERE pr.empresa_id = $1 AND pr.id = $2`,
    [empresaId, propostaId],
  );
  const l = rows[0];
  if (l === undefined) {
    throw new Error("proposta_sumiu");
  }
  // O valor do orçamento aceito aparece mesmo com preços desligados: foi o dono quem o deu a este
  // cliente. Sem orçamento, "a partir de" diz o mínimo e "sob orçamento" não diz número nenhum.
  // Só a marcação tem tipo de preço; remarcar mantém o preço do agendamento de origem.
  let preco = "";
  if (l.preco_centavos !== null) {
    if (l.com_orcamento) {
      preco = `, ${formatarReais(l.preco_centavos)}`;
    } else if (l.tipo === "marcar" && l.tipo_preco === "sob_orcamento") {
      preco = ", valor sob orçamento";
    } else if (l.informar_precos) {
      preco =
        l.tipo === "marcar" && l.tipo_preco === "a_partir_de"
          ? `, a partir de ${formatarReais(l.preco_centavos)}`
          : `, ${formatarReais(l.preco_centavos)}`;
    }
  }
  const alvo =
    l.alvo_dow === null || l.alvo_dm === null || l.alvo_hm === null
      ? ""
      : rotuloQuando({ dow: l.alvo_dow, dm: l.alvo_dm, hm: l.alvo_hm });
  const destino =
    l.dow === null || l.dm === null || l.hm === null
      ? ""
      : rotuloQuando({ dow: l.dow, dm: l.dm, hm: l.hm });
  if (l.tipo === "marcar") {
    // C2: o resumo diz que o pagamento é ao reservar; o "sim" só vale depois de isso ser mostrado.
    const pago = l.paga_ao_reservar ? ", pago ao reservar" : "";
    return `${l.servico_nome} com ${l.prof_nome}, ${destino}${preco}${pago}`;
  }
  if (l.tipo === "remarcar") {
    const mesmoProf = l.alvo_prof_nome === l.prof_nome;
    return mesmoProf
      ? `Remarcar ${l.servico_nome} com ${l.prof_nome}: de ${alvo} para ${destino}${preco}`
      : `Remarcar ${l.servico_nome}: de ${alvo} com ${l.alvo_prof_nome} para ${destino} com ${l.prof_nome}${preco}`;
  }
  return `Cancelar ${l.alvo_servico_nome} com ${l.alvo_prof_nome}, ${alvo}`;
}

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarSecretariaAgenda({
  comEmpresa,
  cofre,
  cobranca,
}: OpcoesSecretariaAgenda): SecretariaAgenda {
  /**
   * O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. Empresa que não existe: `null`.
   * Qualquer outra falha do cofre vira `ErroSecretariaAgenda("erro_interno")`.
   */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroSecretariaAgenda("erro_interno", { cause: erro });
    }
  }

  /** Roda a transação da secretária (ator de sistema); erro inesperado vira `erro_interno`. */
  async function naSecretaria<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    comAtor: boolean,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, comAtor ? { atorId: ATOR_SECRETARIA } : {});
    } catch (erro) {
      if (erro instanceof ErroSecretariaAgenda) {
        throw erro;
      }
      throw new ErroSecretariaAgenda("erro_interno", { cause: erro });
    }
  }

  /** Grava a proposta (a anterior aberta vira `substituida`) e devolve o resumo. */
  async function gravarProposta(
    tx: Transacao,
    ctx: ContextoConversa,
    seqCliente: number,
    p: {
      tipo: TipoProposta;
      servicoId: string | null;
      profissionalId: string | null;
      inicio: Date | null;
      duracaoMin: number | null;
      precoCentavos: number | null;
      nomeCifrado: Buffer | null;
      alvoId: string | null;
      /** O orçamento aceito que dá o valor (só em "marcar"); ausente = preço do serviço. */
      orcamentoId?: string | null;
      /** Serviço que cobra online: a forma de pagamento que o cliente ouviu no "sim" (R5). */
      pagaAoReservar: boolean;
    },
  ): Promise<{ ok: true; propostaId: string; resumo: string } | { ok: false }> {
    await tx.query("SAVEPOINT proposta_secretaria");
    try {
      await tx.query(
        `UPDATE public.propostas_agendamento SET estado = 'substituida'
          WHERE empresa_id = $1 AND conversa_id = $2 AND estado = 'aberta'`,
        [ctx.empresaId, ctx.conversaId],
      );
      const novo = await tx.query<{ id: string }>(
        `INSERT INTO public.propostas_agendamento
           (empresa_id, conversa_id, tipo, servico_id, profissional_id, inicio, duracao_min,
            preco_centavos, cliente_nome, agendamento_alvo_id, seq_mensagem_cliente, orcamento_id,
            paga_ao_reservar)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [
          ctx.empresaId,
          ctx.conversaId,
          p.tipo,
          p.servicoId,
          p.profissionalId,
          p.inicio,
          p.duracaoMin,
          p.precoCentavos,
          p.nomeCifrado,
          p.alvoId,
          seqCliente,
          p.orcamentoId ?? null,
          p.pagaAoReservar,
        ],
      );
      const propostaId = novo.rows[0]?.id;
      if (propostaId === undefined) {
        throw new Error("sem_id");
      }
      return {
        ok: true,
        propostaId,
        resumo: await resumoDaProposta(tx, ctx.empresaId, propostaId),
      };
    } catch (erro) {
      // Duas propostas ao mesmo tempo na mesma conversa (a vez do turno deveria impedir): a
      // segunda perde na restrição de "uma aberta por conversa".
      if (lerErroPg(erro).code === "23505" || ehRecusaDoBanco(erro)) {
        await tx.query("ROLLBACK TO SAVEPOINT proposta_secretaria");
        return { ok: false };
      }
      throw erro;
    }
  }

  /** A proposta de remarcar ou cancelar: o agendamento alvo é do cliente da conversa. */
  async function proporAlteracao(
    ctx: ContextoConversa,
    vez: VezDoTurno,
    agendamentoIdBruto: string,
    destino: DestinoProposta | null,
    seqCliente: number,
  ): Promise<ResultadoPropostaAlteracao> {
    const agendamentoId = lerUuid(agendamentoIdBruto);
    const profissionalPedido =
      destino?.profissionalId === undefined ? null : lerUuid(destino.profissionalId);
    if (
      agendamentoId === null ||
      !contextoSao(ctx) ||
      !seqValido(seqCliente) ||
      (destino !== null &&
        (!ehMinutoInteiro(destino.inicio) ||
          !inicioSao(destino.inicio) ||
          (destino.profissionalId !== undefined && profissionalPedido === null)))
    ) {
      return { ok: false, motivo: "dado_invalido" };
    }
    if (!vezCombina(ctx, vez)) {
      throw new ErroSecretariaAgenda("vez_perdida");
    }
    return naSecretaria(
      ctx.empresaId,
      async (tx): Promise<ResultadoPropostaAlteracao> => {
        await travarVez(tx, vez);
        if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
          return { ok: false, motivo: "dado_invalido" };
        }
        const conversa = await conversaValida(tx, ctx);
        if (conversa === null) {
          return { ok: false, motivo: "dado_invalido" };
        }
        if (conversa.clienteId === null) {
          return { ok: false, motivo: "nao_encontrado" };
        }
        // Reserva ainda não paga só aparece para a secretária com a cobrança ligada (como na main, sem
        // ela, o pedido é do atendimento confirmado e o id de uma reserva é "nao_encontrado").
        const statusPedidos: ("confirmado" | "proposto")[] =
          cobranca === undefined ? ["confirmado"] : ["confirmado", "proposto"];
        const alvo = await alvoDoCliente(
          tx,
          ctx.empresaId,
          conversa.clienteId,
          agendamentoId,
          statusPedidos,
        );
        if (alvo === null) {
          return { ok: false, motivo: "nao_encontrado" };
        }
        // Reserva ainda não paga: só pode ser desfeita (desistir); remarcar espera o pagamento.
        if (alvo.status === "proposto") {
          if (destino !== null) {
            return { ok: false, motivo: "aguardando_pagamento" };
          }
        } else {
          // Atendimento pago: quem decide a devolução é a empresa. Vem antes do prazo.
          if (
            destino === null &&
            (await cobrancaDoAgendamentoNaTransacao(tx, ctx.empresaId, alvo.id))?.paga === true
          ) {
            return { ok: false, motivo: "pago_fale_com_a_empresa" };
          }
          if (!alvo.no_prazo) {
            return { ok: false, motivo: "fora_do_prazo" };
          }
        }
        let gravada: Awaited<ReturnType<typeof gravarProposta>>;
        if (destino === null) {
          gravada = await gravarProposta(tx, ctx, seqCliente, {
            tipo: "cancelar",
            servicoId: null,
            profissionalId: null,
            inicio: null,
            duracaoMin: null,
            precoCentavos: null,
            nomeCifrado: null,
            alvoId: alvo.id,
            pagaAoReservar: false,
          });
        } else {
          const profissionalId = profissionalPedido ?? alvo.profissional_id;
          // O destino tem de fazer o serviço (ativo) e a duração do serviço tem de ser a do
          // agendamento (o dono pode ter mudado): senão, não remarca.
          const servico = await servicoDoProfissionalNaTransacao(
            tx,
            alvo.servico_id,
            profissionalId,
          );
          if (servico === null || servico.duracaoMin !== alvo.minutos) {
            return { ok: false, motivo: "indisponivel" };
          }
          if (
            !(await horarioLivreNaTransacao(
              tx,
              ctx.empresaId,
              profissionalId,
              alvo.minutos,
              destino.inicio,
            ))
          ) {
            return { ok: false, motivo: "indisponivel" };
          }
          gravada = await gravarProposta(tx, ctx, seqCliente, {
            tipo: "remarcar",
            servicoId: alvo.servico_id,
            profissionalId,
            inicio: destino.inicio,
            duracaoMin: alvo.minutos,
            // O preço original do agendamento (R10/R13): remarcar não muda o que foi combinado.
            precoCentavos: alvo.preco_centavos,
            nomeCifrado: null,
            alvoId: alvo.id,
            pagaAoReservar: false,
          });
        }
        return gravada.ok
          ? { ok: true, propostaId: gravada.propostaId, resumo: gravada.resumo }
          : { ok: false, motivo: "dado_invalido" };
      },
      true,
    );
  }

  return {
    async servicosDaSecretaria(ctx) {
      if (!contextoSao(ctx)) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          if (!(await leituraValida(tx, ctx))) {
            return [];
          }
          const { rows } = await tx.query<{
            servico_id: string;
            servico_nome: string;
            duracao_min: number;
            preco_centavos: number | null;
            prof_id: string;
            prof_nome: string;
          }>(
            `SELECT s.id AS servico_id, s.nome AS servico_nome, s.duracao_min,
                    CASE WHEN COALESCE(sc.informar_precos, true) THEN s.preco_centavos END
                      AS preco_centavos,
                    p.id AS prof_id, p.nome AS prof_nome
               FROM public.servicos s
               JOIN public.profissionais_servicos ps
                 ON ps.empresa_id = s.empresa_id AND ps.servico_id = s.id
               JOIN public.profissionais p
                 ON p.empresa_id = ps.empresa_id AND p.id = ps.profissional_id AND p.ativo
               LEFT JOIN public.secretaria_config sc ON sc.empresa_id = s.empresa_id
              WHERE s.empresa_id = $1 AND s.ativo
              ORDER BY lower(s.nome), s.id, lower(p.nome), p.id`,
            [ctx.empresaId],
          );
          const porServico = new Map<
            string,
            {
              id: string;
              nome: string;
              duracaoMin: number;
              precoCentavos: number | null;
              profissionais: Array<{ id: string; nome: string }>;
            }
          >();
          for (const l of rows) {
            let s = porServico.get(l.servico_id);
            if (s === undefined) {
              s = {
                id: l.servico_id,
                nome: l.servico_nome,
                duracaoMin: l.duracao_min,
                precoCentavos: l.preco_centavos,
                profissionais: [],
              };
              porServico.set(l.servico_id, s);
            }
            s.profissionais.push({ id: l.prof_id, nome: l.prof_nome });
          }
          return [...porServico.values()];
        },
        false,
      );
    },

    async horariosDaSecretaria(ctx, servicoIdBruto, diaBruto, profissionalIdBruto) {
      const servicoId = lerUuid(servicoIdBruto);
      const dia = lerDia(diaBruto);
      const profissionalId =
        profissionalIdBruto === undefined ? undefined : lerUuid(profissionalIdBruto);
      if (servicoId === null || dia === null || profissionalId === null || !contextoSao(ctx)) {
        return [];
      }
      const profissionais = await naSecretaria(
        ctx.empresaId,
        async (tx) => {
          if (!(await leituraValida(tx, ctx))) {
            return [];
          }
          const { rows } = await tx.query<{ id: string; nome: string }>(
            `SELECT p.id, p.nome
               FROM public.servicos s
               JOIN public.profissionais_servicos ps
                 ON ps.empresa_id = s.empresa_id AND ps.servico_id = s.id
               JOIN public.profissionais p
                 ON p.empresa_id = ps.empresa_id AND p.id = ps.profissional_id AND p.ativo
              WHERE s.empresa_id = $1 AND s.id = $2 AND s.ativo
                AND ($3::uuid IS NULL OR p.id = $3::uuid)
              ORDER BY lower(p.nome), p.id`,
            [ctx.empresaId, servicoId, profissionalId ?? null],
          );
          return rows;
        },
        false,
      );
      const livres: HorarioDaSecretaria[] = [];
      for (const prof of profissionais) {
        // A grade do link público (R12): só `livre` ou não, nunca o motivo.
        const grade = await gradeDoDia(ctx.empresaId, {
          servicoId,
          profissionalId: prof.id,
          dia,
        });
        for (const h of grade) {
          if (h.livre) {
            livres.push({
              profissionalId: prof.id,
              profissionalNome: prof.nome,
              inicio: h.inicio,
              rotulo: h.rotulo,
            });
          }
        }
      }
      livres.sort(
        (x, y) =>
          x.inicio.getTime() - y.inicio.getTime() ||
          x.profissionalNome.localeCompare(y.profissionalNome) ||
          x.profissionalId.localeCompare(y.profissionalId),
      );
      return livres.slice(0, MAX_HORARIOS_POR_CHAMADA);
    },

    async proporMarcacao(ctx, vez, dados, seqCliente) {
      const servicoId = lerUuid(dados.servicoId);
      const profissionalId = lerUuid(dados.profissionalId);
      const nome = lerTextoObrigatorio(dados.nomeCliente, CLIENTE_NOME_MAX);
      if (
        servicoId === null ||
        profissionalId === null ||
        nome === null ||
        !ehMinutoInteiro(dados.inicio) ||
        !inicioSao(dados.inicio) ||
        !contextoSao(ctx) ||
        !seqValido(seqCliente)
      ) {
        return { ok: false, motivo: "dado_invalido" };
      }
      if (!vezCombina(ctx, vez)) {
        throw new ErroSecretariaAgenda("vez_perdida");
      }
      const inicio = dados.inicio;

      // Cofre ANTES de comEmpresa, nunca dentro: a chave nasce em autocommit (veja chaves.ts).
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      let nomeCifrado: Buffer;
      try {
        nomeCifrado = cifrador.cifrar("propostas_agendamento.cliente_nome", nome);
      } catch (erro) {
        throw new ErroSecretariaAgenda("erro_interno", { cause: erro });
      }

      return naSecretaria(
        ctx.empresaId,
        async (tx): Promise<ResultadoProposta> => {
          await travarVez(tx, vez);
          if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
            return { ok: false, motivo: "dado_invalido" };
          }
          const conversa = await conversaValida(tx, ctx);
          if (conversa === null) {
            return { ok: false, motivo: "dado_invalido" };
          }
          // Pré-checagem do limite de 4 (a confirmação confere de novo, sob trava).
          if (
            conversa.clienteId !== null &&
            (await futurosDaSecretaria(tx, ctx.empresaId, conversa.clienteId)) >=
              LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE
          ) {
            return { ok: false, motivo: "limite_agendamentos" };
          }
          const servico = await servicoDoProfissionalNaTransacao(tx, servicoId, profissionalId);
          if (servico === null) {
            return { ok: false, motivo: "indisponivel" };
          }
          // Serviço pago ao reservar: sem a opção de cobrança, a secretária não marca (vale também
          // com orçamento aceito). Com ela, a conta do ambiente tem de estar ligada e o cliente com
          // menos de 2 reservas abertas. Só leitura aqui: a confirmação confere de novo, sob trava.
          if (servico.cobrarOnline) {
            if (cobranca === undefined) {
              return { ok: false, motivo: "exige_pagamento" };
            }
            if (!(await conexaoLigadaSemTrava(tx, ctx.empresaId, cobranca.ambiente))) {
              return { ok: false, motivo: "pagamento_indisponivel" };
            }
            if (
              conversa.clienteId !== null &&
              (await propostosDoClienteNaTransacao(tx, ctx.empresaId, conversa.clienteId)) >=
                LIMITE_PROPOSTOS_POR_CLIENTE
            ) {
              return { ok: false, motivo: "limite_reservas" };
            }
          }
          if (
            !(await horarioLivreNaTransacao(
              tx,
              ctx.empresaId,
              profissionalId,
              servico.duracaoMin,
              inicio,
            ))
          ) {
            return { ok: false, motivo: "indisponivel" };
          }
          // O valor vem do serviço, ou do orçamento ACEITO deste cliente para este serviço (o
          // backend escolhe: o modelo não tem campo de preço, de desconto nem de orçamento).
          const aceito = await lerOrcamentoAceito(tx, ctx.empresaId, {
            id: null,
            telefoneIndice: ctx.telefoneIndice,
            servicoId,
            valorCentavos: null,
            semConfirmada: true,
            travar: false,
          });
          const gravada = await gravarProposta(tx, ctx, seqCliente, {
            tipo: "marcar",
            servicoId,
            profissionalId,
            inicio,
            duracaoMin: servico.duracaoMin,
            // O preço do serviço (R4, R13) ou, havendo, o valor do orçamento aceito.
            precoCentavos: aceito === undefined ? servico.precoCentavos : aceito.valor_centavos,
            nomeCifrado,
            alvoId: null,
            orcamentoId: aceito === undefined ? null : aceito.id,
            pagaAoReservar: servico.cobrarOnline,
          });
          if (!gravada.ok) {
            return { ok: false, motivo: "dado_invalido" };
          }
          return servico.cobrarOnline
            ? {
                ok: true,
                propostaId: gravada.propostaId,
                resumo: gravada.resumo,
                pagaAoReservar: true,
              }
            : { ok: true, propostaId: gravada.propostaId, resumo: gravada.resumo };
        },
        true,
      );
    },

    proporRemarcacao(ctx, vez, agendamentoId, destino, seqCliente) {
      return proporAlteracao(ctx, vez, agendamentoId, destino, seqCliente);
    },

    proporCancelamento(ctx, vez, agendamentoId, seqCliente) {
      return proporAlteracao(ctx, vez, agendamentoId, null, seqCliente);
    },

    async confirmarProposta(ctx, vez, propostaIdBruto) {
      const propostaId = lerUuid(propostaIdBruto);
      if (propostaId === null || !contextoSao(ctx)) {
        return { ok: false, motivo: "nao_encontrada" };
      }
      if (!vezCombina(ctx, vez)) {
        throw new ErroSecretariaAgenda("vez_perdida");
      }
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "nao_encontrada" };
      }

      // Passo A (só leitura, sem ator): se a proposta é de marcar e ainda está aberta, o cliente
      // pode precisar nascer. Nome (da proposta) e telefone (da conversa) são decifrados AQUI,
      // fora da transação de gravação, e cifrados de novo para os campos de `clientes` e do
      // agendamento. Falha ao decifrar: erro fechado, nunca texto parcial.
      const previa = await naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            tipo: TipoProposta;
            estado: string;
            cliente_nome: Buffer | null;
            telefone: Buffer;
          }>(
            `SELECT pr.tipo, pr.estado, pr.cliente_nome, cv.telefone
               FROM public.propostas_agendamento pr
               JOIN public.conversas cv
                 ON cv.empresa_id = pr.empresa_id AND cv.id = pr.conversa_id
              WHERE pr.empresa_id = $1 AND pr.id = $2 AND pr.conversa_id = $3
                AND cv.telefone_indice = $4`,
            [ctx.empresaId, propostaId, ctx.conversaId, ctx.telefoneIndice],
          );
          return rows[0] ?? null;
        },
        false,
      );
      if (previa === null) {
        return { ok: false, motivo: "nao_encontrada" };
      }
      let cliente: ClienteCifrado | null = null;
      let nomeAgendamento: Buffer | null = null;
      if (previa.tipo === "marcar" && previa.estado === "aberta" && previa.cliente_nome !== null) {
        try {
          const nome = cifrador.decifrar("propostas_agendamento.cliente_nome", previa.cliente_nome);
          const telefone = cifrador.decifrar("conversas.telefone", previa.telefone);
          cliente = prepararCliente(cifrador, { nome, telefone });
          nomeAgendamento = cifrador.cifrar("agendamentos.cliente_nome", nome);
        } catch (erro) {
          throw new ErroSecretariaAgenda("dado_ilegivel", { cause: erro });
        }
        if (cliente === null) {
          throw new ErroSecretariaAgenda("erro_interno");
        }
      }

      return naSecretaria(
        ctx.empresaId,
        async (tx): Promise<ResultadoConfirmacao> => {
          // 0. A vez do turno (e a conversa `ativa`), com a linha da conversa travada: antes de
          // tudo, para a proposta e a agenda nunca mudarem sem ela.
          await travarVez(tx, vez);

          // 1. A proposta, travada.
          const { rows } = await tx.query<{
            id: string;
            tipo: TipoProposta;
            estado: string;
            servico_id: string | null;
            profissional_id: string | null;
            inicio: Date | null;
            duracao_min: number | null;
            preco_centavos: number | null;
            agendamento_alvo_id: string | null;
            agendamento_id: string | null;
            orcamento_id: string | null;
            paga_ao_reservar: boolean;
            vencida: boolean;
          }>(
            `SELECT pr.id, pr.tipo, pr.estado, pr.servico_id, pr.profissional_id, pr.inicio,
                    pr.duracao_min, pr.preco_centavos, pr.agendamento_alvo_id, pr.agendamento_id,
                    pr.orcamento_id, pr.paga_ao_reservar, pr.expira_em <= clock_timestamp() AS vencida
               FROM public.propostas_agendamento pr
              WHERE pr.empresa_id = $1 AND pr.id = $2 AND pr.conversa_id = $3
                FOR UPDATE`,
            [ctx.empresaId, propostaId, ctx.conversaId],
          );
          const p = rows[0];
          if (p === undefined) {
            return { ok: false, motivo: "nao_encontrada" };
          }
          if (p.estado === "confirmada") {
            // Lê o estado atual da reserva, sem travar nada (§3.4): o gatilho trava agendamento e
            // depois proposta; travar ao contrário aqui poderia fechar um ciclo.
            const agendamentoId = p.agendamento_id ?? p.agendamento_alvo_id ?? "";
            const pagamento =
              p.tipo === "marcar" && agendamentoId !== ""
                ? await pagamentoDaReserva(tx, ctx.empresaId, agendamentoId)
                : undefined;
            return {
              ok: true,
              repetido: true,
              tipo: p.tipo,
              agendamentoId,
              resumo: await resumoDaProposta(tx, ctx.empresaId, p.id),
              ...(pagamento === undefined ? {} : { pagamento }),
            };
          }
          if (p.estado !== "aberta") {
            return { ok: false, motivo: "vencida" };
          }
          if (p.vencida) {
            await tx.query(
              "UPDATE public.propostas_agendamento SET estado = 'vencida' WHERE empresa_id = $1 AND id = $2",
              [ctx.empresaId, p.id],
            );
            return { ok: false, motivo: "vencida" };
          }

          /** A proposta não se cumpre: vira `indisponivel` (e a transação termina limpa). */
          const recusar = async (
            motivo: Extract<ResultadoConfirmacao, { ok: false }>["motivo"],
          ): Promise<ResultadoConfirmacao> => {
            await tx.query(
              "UPDATE public.propostas_agendamento SET estado = 'indisponivel' WHERE empresa_id = $1 AND id = $2",
              [ctx.empresaId, p.id],
            );
            return { ok: false, motivo };
          };

          // 2. Travas, nesta ordem (depois da conversa e da proposta): empresa, cliente, trava do
          // cliente, profissional, alvo.
          if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
            return recusar("indisponivel");
          }
          const conversa = await conversaValida(tx, ctx);
          if (conversa === null) {
            return { ok: false, motivo: "nao_encontrada" };
          }

          // 3. O que for gravado daqui até a recusa é desfeito junto com ela (o cliente novo, a
          // remarcação pela metade): uma confirmação recusada não deixa cadastro de ninguém.
          await tx.query("SAVEPOINT confirmacao_secretaria");
          try {
            let clienteId: string;
            if (p.tipo === "marcar") {
              if (cliente === null || nomeAgendamento === null) {
                throw new ErroSecretariaAgenda("erro_interno");
              }
              clienteId = (await acharOuCriarClienteNaTransacao(tx, ctx.empresaId, cliente)).id;
            } else if (conversa.clienteId !== null) {
              clienteId = conversa.clienteId;
            } else {
              await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
              return recusar("indisponivel");
            }
            await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
              CLASSE_TRAVA_CLIENTE,
              clienteId,
            ]);

            let agendamentoId: string;
            if (p.tipo === "marcar") {
              // 4. Limite de 4 futuros da secretária, depois a forma de pagamento: o serviço é lido
              // sem trava e, se cobra, a conta e o limite de reservas do cliente são conferidos antes
              // do profissional (§3.2, passo 1). A mudança desde a proposta é `pagamento_mudou`.
              if (
                (await futurosDaSecretaria(tx, ctx.empresaId, clienteId)) >=
                LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE
              ) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("limite_agendamentos");
              }
              const profissionalId = p.profissional_id;
              const servicoId = p.servico_id;
              if (
                profissionalId === null ||
                servicoId === null ||
                p.inicio === null ||
                p.duracao_min === null ||
                p.preco_centavos === null
              ) {
                throw new ErroSecretariaAgenda("erro_interno");
              }
              const antes = await servicoDoProfissionalNaTransacao(tx, servicoId, profissionalId);
              if (antes === null) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("indisponivel");
              }
              if (antes.cobrarOnline && cobranca === undefined) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("exige_pagamento");
              }
              if (antes.cobrarOnline !== p.paga_ao_reservar) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("pagamento_mudou");
              }
              let conexaoId: string | null = null;
              if (antes.cobrarOnline && cobranca !== undefined) {
                if (
                  (await propostosDoClienteNaTransacao(tx, ctx.empresaId, clienteId)) >=
                  LIMITE_PROPOSTOS_POR_CLIENTE
                ) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("limite_reservas");
                }
                conexaoId = await conexaoLigadaNaTransacao(tx, ctx.empresaId, cobranca.ambiente);
                if (conexaoId === null) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("pagamento_indisponivel");
                }
              }
              // Horário livre (R3) e o INSERT, onde R1 é a barreira final.
              await tx.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
                profissionalId,
              ]);
              // O preço congelado veio de um orçamento aceito: ele precisa continuar aceito, com
              // o mesmo valor (o dono pode ter cancelado entre a proposta e o "sim"). Travado
              // aqui, o cancelamento espera esta transação terminar.
              if (p.orcamento_id !== null) {
                const vivo = await lerOrcamentoAceito(tx, ctx.empresaId, {
                  id: p.orcamento_id,
                  telefoneIndice: null,
                  servicoId: null,
                  valorCentavos: p.preco_centavos,
                  semConfirmada: false,
                  travar: true,
                });
                if (vivo === undefined) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("indisponivel");
                }
              }
              // Segunda leitura, sob a trava do profissional: a forma de pagamento não pode ter mudado
              // entre a primeira leitura e aqui.
              const servico = await servicoDoProfissionalNaTransacao(tx, servicoId, profissionalId);
              if (
                servico === null ||
                servico.duracaoMin !== p.duracao_min ||
                servico.cobrarOnline !== antes.cobrarOnline ||
                !(await horarioLivreNaTransacao(
                  tx,
                  ctx.empresaId,
                  profissionalId,
                  p.duracao_min,
                  p.inicio,
                ))
              ) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("indisponivel");
              }
              // Serviço que cobra nasce `proposto` (ocupa o horário até pagar ou ser liberado); os
              // outros nascem `confirmado`, como sempre.
              const novo = await tx.query<{ id: string }>(
                `INSERT INTO public.agendamentos
                   (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
                    preco_centavos, origem, cliente_id)
                 VALUES ($1, $2, $3,
                         tstzrange($4::timestamptz,
                                   $4::timestamptz + make_interval(mins => $5::int), '[)'),
                         $6, $7, $8, 'secretaria', $9)
                 RETURNING id`,
                [
                  ctx.empresaId,
                  profissionalId,
                  servicoId,
                  p.inicio,
                  p.duracao_min,
                  antes.cobrarOnline ? "proposto" : "confirmado",
                  nomeAgendamento,
                  // O preço que o cliente viu na proposta (veio do serviço ou do orçamento).
                  p.preco_centavos,
                  clienteId,
                ],
              );
              const id = novo.rows[0]?.id;
              if (id === undefined) {
                throw new Error("sem_id");
              }
              if (conexaoId !== null) {
                await criarCobrancaNaTransacao(tx, {
                  empresaId: ctx.empresaId,
                  agendamentoId: id,
                  conexaoId,
                  valorCentavos: p.preco_centavos,
                });
              }
              agendamentoId = id;
            } else {
              const alvoId = p.agendamento_alvo_id;
              if (alvoId === null) {
                throw new ErroSecretariaAgenda("erro_interno");
              }
              if (p.tipo === "remarcar") {
                if (
                  p.profissional_id === null ||
                  p.servico_id === null ||
                  p.inicio === null ||
                  p.duracao_min === null
                ) {
                  throw new ErroSecretariaAgenda("erro_interno");
                }
                // Profissional de destino e depois a linha do alvo (ordem fixa).
                await tx.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
                  p.profissional_id,
                ]);
              }
              const alvo = await tx.query<{
                servico_id: string;
                // Bytes cifrados, copiados como estão para o agendamento novo (nada é decifrado).
                cliente_nome: Buffer;
                cliente_id: string | null;
                preco_centavos: number;
                status: string;
                origem: string;
                minutos: number;
                no_prazo: boolean;
                futuro: boolean;
              }>(
                `SELECT a.servico_id, a.cliente_nome, a.cliente_id, a.preco_centavos, a.status,
                        a.origem,
                        (extract(epoch FROM upper(a.periodo) - lower(a.periodo)) / 60)::int
                          AS minutos,
                        lower(a.periodo) >= clock_timestamp()
                          + make_interval(mins => e.antecedencia_min) AS no_prazo,
                        lower(a.periodo) > clock_timestamp() AS futuro
                   FROM public.agendamentos a
                   JOIN public.empresas e ON e.id = a.empresa_id
                  WHERE a.empresa_id = $1 AND a.id = $2
                    FOR UPDATE OF a`,
                [ctx.empresaId, alvoId],
              );
              const a = alvo.rows[0];
              if (a === undefined || a.cliente_id !== clienteId) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("indisponivel");
              }
              // Desistir de reserva ainda não paga (`proposto`, lido sob a trava): sem prazo e sem
              // devolução. O resto (confirmado) segue as regras de sempre.
              const desistindoDeProposto = p.tipo === "cancelar" && a.status === "proposto";
              if (!a.futuro || (a.status !== "confirmado" && !desistindoDeProposto)) {
                await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                return recusar("ja_alterado");
              }
              if (!desistindoDeProposto) {
                // Pago (depois de travar a linha, antes do prazo): a empresa decide a devolução.
                if (
                  p.tipo === "cancelar" &&
                  (await cobrancaDoAgendamentoNaTransacao(tx, ctx.empresaId, alvoId))?.paga === true
                ) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("pago_fale_com_a_empresa");
                }
                if (!a.no_prazo) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("fora_do_prazo");
                }
              }
              if (p.tipo === "cancelar") {
                // R10: só muda o estado (sem justificativa); a linha e o histórico ficam. O UPDATE
                // repete o status LIDO sob a trava, nunca uma lista de status.
                const feito = await tx.query(
                  `UPDATE public.agendamentos SET status = 'cancelado'
                    WHERE empresa_id = $1 AND id = $2 AND status = $3`,
                  [ctx.empresaId, alvoId, a.status],
                );
                if (!feito.rowCount) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("ja_alterado");
                }
                agendamentoId = alvoId;
              } else {
                const profissionalId = p.profissional_id as string;
                const servico = await servicoDoProfissionalNaTransacao(
                  tx,
                  a.servico_id,
                  profissionalId,
                );
                if (
                  servico === null ||
                  servico.duracaoMin !== a.minutos ||
                  !(await horarioLivreNaTransacao(
                    tx,
                    ctx.empresaId,
                    profissionalId,
                    a.minutos,
                    p.inicio as Date,
                  ))
                ) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("indisponivel");
                }
                const encerrado = await tx.query(
                  `UPDATE public.agendamentos SET status = 'remarcado'
                    WHERE empresa_id = $1 AND id = $2 AND status = 'confirmado'`,
                  [ctx.empresaId, alvoId],
                );
                if (!encerrado.rowCount) {
                  await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
                  return recusar("ja_alterado");
                }
                const novo = await tx.query<{ id: string }>(
                  `INSERT INTO public.agendamentos
                     (empresa_id, profissional_id, servico_id, periodo, cliente_nome,
                      preco_centavos, origem, cliente_id, remarcado_de_id)
                   VALUES ($1, $2, $3,
                           tstzrange($4::timestamptz,
                                     $4::timestamptz + make_interval(mins => $5::int), '[)'),
                           $6, $7, $8, $9, $10)
                   RETURNING id`,
                  [
                    ctx.empresaId,
                    profissionalId,
                    a.servico_id,
                    p.inicio,
                    a.minutos,
                    a.cliente_nome,
                    a.preco_centavos,
                    a.origem,
                    a.cliente_id,
                    alvoId,
                  ],
                );
                const id = novo.rows[0]?.id;
                if (id === undefined) {
                  throw new Error("sem_id");
                }
                agendamentoId = id;
              }
            }

            // 8. Sucesso: a proposta vira confirmada e a conversa ganha o cliente.
            await tx.query(
              `UPDATE public.propostas_agendamento
                  SET estado = 'confirmada', agendamento_id = $3
                WHERE empresa_id = $1 AND id = $2`,
              [ctx.empresaId, p.id, p.tipo === "cancelar" ? null : agendamentoId],
            );
            await tx.query(
              `UPDATE public.conversas
                  SET cliente_id = COALESCE(cliente_id, $3), trocas_sem_resolver = 0,
                      desfecho = COALESCE(desfecho, 'resolvido')
                WHERE empresa_id = $1 AND id = $2`,
              [ctx.empresaId, ctx.conversaId, clienteId],
            );
            // Marcar com cobrança: o que a secretária diz da reserva (lida depois de a proposta virar
            // confirmada, para a conta de teste aparecer). Remarcar e cancelar não mudam.
            const pagamento =
              p.tipo === "marcar"
                ? await pagamentoDaReserva(tx, ctx.empresaId, agendamentoId)
                : undefined;
            return {
              ok: true,
              repetido: false,
              tipo: p.tipo,
              agendamentoId,
              resumo: await resumoDaProposta(tx, ctx.empresaId, p.id),
              ...(pagamento === undefined ? {} : { pagamento }),
            };
          } catch (erro) {
            if (erro instanceof ErroSecretariaAgenda) {
              throw erro;
            }
            // 7. Recusa do banco (R1 ou trigger): desfaz, a proposta vira indisponível. Uma CHECK
            // violada (23514 com restrição) é bug do código, não recusa. Serviço que passou a
            // cobrar online: o motivo é `exige_pagamento` (o cliente e o agendamento não ficam).
            if (ehRecusaDoBanco(erro)) {
              await tx.query("ROLLBACK TO SAVEPOINT confirmacao_secretaria");
              return recusar(motivoDaRecusaDoBanco(erro));
            }
            throw erro;
          }
        },
        true,
      );
    },

    async agendamentosDoCliente(ctx) {
      if (!contextoSao(ctx)) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          // O cliente é o do telefone da conversa, achado pelo índice cego (sem decifrar nada).
          const { rows } = await tx.query<{
            id: string;
            servico_nome: string;
            profissional_nome: string;
            inicio: Date;
            dia: string;
            rotulo: string;
            pode_alterar: boolean;
          }>(
            `SELECT a.id, s.nome AS servico_nome, p.nome AS profissional_nome,
                    lower(a.periodo) AS inicio,
                    to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD') AS dia,
                    to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS rotulo,
                    lower(a.periodo) >= clock_timestamp()
                      + make_interval(mins => e.antecedencia_min) AS pode_alterar
               FROM public.conversas cv
               JOIN public.clientes c
                 ON c.empresa_id = cv.empresa_id AND c.telefone_indice = cv.telefone_indice
               JOIN public.agendamentos a
                 ON a.empresa_id = c.empresa_id AND a.cliente_id = c.id
               JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
               JOIN public.profissionais p
                 ON p.empresa_id = a.empresa_id AND p.id = a.profissional_id
               JOIN public.empresas e ON e.id = a.empresa_id
              WHERE cv.empresa_id = $1 AND cv.id = $2 AND cv.telefone_indice = $3
                AND a.status = 'confirmado' AND lower(a.periodo) > clock_timestamp()
              ORDER BY lower(a.periodo), a.id`,
            [ctx.empresaId, ctx.conversaId, ctx.telefoneIndice],
          );
          return rows.map((l) => ({
            id: l.id,
            servicoNome: l.servico_nome,
            profissionalNome: l.profissional_nome,
            inicio: l.inicio,
            dia: l.dia,
            rotulo: l.rotulo,
            podeAlterar: l.pode_alterar,
          }));
        },
        false,
      );
    },

    async reservasDoCliente(ctx) {
      if (!contextoSao(ctx)) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const janela = Date.now() - JANELA_RESERVA_CLIENTE_MS;
          const visiveis: ReservaDoCliente[] = [];
          for (const lida of await reservasDaConversa(tx, ctx)) {
            const situacao = situacaoDaReserva(lida.fatos);
            if (!SITUACOES_DO_CLIENTE.includes(situacao)) {
              continue;
            }
            // Vencida só se a cobrança chegou a ter endereço (sem ele, ninguém pode ter pago).
            if (situacao === "vencida" && lida.checkoutUrl === null) {
              continue;
            }
            // Vencida e devolvida só nas últimas 24 h.
            if (
              (situacao === "vencida" || situacao === "devolvida") &&
              lida.criadoEm.getTime() < janela
            ) {
              continue;
            }
            visiveis.push({ ...paraPagamento(lida), agendamentoId: lida.agendamentoId });
            if (visiveis.length === MAX_RESERVAS_DO_CLIENTE) {
              break;
            }
          }
          return visiveis;
        },
        false,
      );
    },

    async reservasSemPagamento(ctx) {
      if (!contextoSao(ctx)) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const janela = Date.now() - JANELA_RESERVA_CLIENTE_MS;
          const confirmadoEm = await ultimoConfirmadoDoCliente(tx, ctx);
          const lista: ReservaSemPagamentoDaConversa[] = [];
          for (const lida of await reservasDaConversa(tx, ctx)) {
            const situacao = situacaoDaReserva(lida.fatos);
            if (situacao === "aguardando" || situacao === "abrindo" || situacao === "teste") {
              lista.push({ situacao, dia: lida.dia, hora: lida.hora });
              continue;
            }
            if (situacao !== "vencida" && situacao !== "devolvida") {
              continue;
            }
            // As duas só nas últimas 24 h e antes de um atendimento confirmado criado depois delas.
            if (lida.criadoEm.getTime() < janela) {
              continue;
            }
            if (confirmadoEm !== null && confirmadoEm.getTime() > lida.criadoEm.getTime()) {
              continue;
            }
            lista.push({ situacao, dia: lida.dia, hora: lida.hora });
          }
          return lista;
        },
        false,
      );
    },

    async temOutraReservaMorta(ctx, cobrancaId) {
      if (!contextoSao(ctx)) {
        return false;
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const janela = Date.now() - JANELA_RESERVA_CLIENTE_MS;
          for (const lida of await reservasDaConversa(tx, ctx)) {
            if (lida.cobrancaId === cobrancaId || lida.criadoEm.getTime() < janela) {
              continue;
            }
            const situacao = situacaoDaReserva(lida.fatos);
            if (situacao === "cancelada" || situacao === "vencida") {
              return true;
            }
          }
          return false;
        },
        false,
      );
    },

    async propostaAberta(ctx) {
      if (!contextoSao(ctx)) {
        return null;
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            tipo: TipoProposta;
            seq_mensagem_cliente: number;
            criada_em: Date;
            expira_em: Date;
          }>(
            `SELECT id, tipo, seq_mensagem_cliente, criada_em, expira_em
               FROM public.propostas_agendamento
              WHERE empresa_id = $1 AND conversa_id = $2 AND estado = 'aberta'`,
            [ctx.empresaId, ctx.conversaId],
          );
          const l = rows[0];
          return l === undefined
            ? null
            : {
                id: l.id,
                tipo: l.tipo,
                seqMensagemCliente: l.seq_mensagem_cliente,
                criadaEm: l.criada_em,
                expiraEm: l.expira_em,
              };
        },
        false,
      );
    },
  };
}

const padrao = (): SecretariaAgenda =>
  criarSecretariaAgenda({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

/** Serviços da secretária, com o cofre e o pool da aplicação. */
export const servicosDaSecretaria: SecretariaAgenda["servicosDaSecretaria"] = (ctx) =>
  padrao().servicosDaSecretaria(ctx);

/** Horários livres da secretária, com o pool da aplicação. */
export const horariosDaSecretaria: SecretariaAgenda["horariosDaSecretaria"] = (
  ctx,
  servicoId,
  dia,
  profissionalId,
) => padrao().horariosDaSecretaria(ctx, servicoId, dia, profissionalId);

/** Propõe marcar, com o cofre e o pool da aplicação. */
export const proporMarcacao: SecretariaAgenda["proporMarcacao"] = (ctx, vez, dados, seqCliente) =>
  padrao().proporMarcacao(ctx, vez, dados, seqCliente);

/** Propõe remarcar, com o pool da aplicação. */
export const proporRemarcacao: SecretariaAgenda["proporRemarcacao"] = (
  ctx,
  vez,
  agendamentoId,
  destino,
  seqCliente,
) => padrao().proporRemarcacao(ctx, vez, agendamentoId, destino, seqCliente);

/** Propõe cancelar, com o pool da aplicação. */
export const proporCancelamento: SecretariaAgenda["proporCancelamento"] = (
  ctx,
  vez,
  agendamentoId,
  seqCliente,
) => padrao().proporCancelamento(ctx, vez, agendamentoId, seqCliente);

/** Confirma a proposta aberta, com o cofre e o pool da aplicação. */
export const confirmarProposta: SecretariaAgenda["confirmarProposta"] = (ctx, vez, propostaId) =>
  padrao().confirmarProposta(ctx, vez, propostaId);

/** Futuros do cliente da conversa, com o pool da aplicação. */
export const agendamentosDoCliente: SecretariaAgenda["agendamentosDoCliente"] = (ctx) =>
  padrao().agendamentosDoCliente(ctx);

/** A proposta aberta da conversa, com o pool da aplicação. */
export const propostaAberta: SecretariaAgenda["propostaAberta"] = (ctx) =>
  padrao().propostaAberta(ctx);

export const reservasDoCliente: SecretariaAgenda["reservasDoCliente"] = (ctx) =>
  padrao().reservasDoCliente(ctx);
