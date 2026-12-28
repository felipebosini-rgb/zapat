import {
  BLOQUEIO_MAX_MINUTOS,
  BLOQUEIO_MIN_MINUTOS,
  CLIENTE_NOME_MAX,
  DESCRICAO_BLOQUEIO_MAX,
  ehMinutoInteiro,
  ehMotivoDaAgenda,
  HORIZONTE_DIAS,
  lerDia,
  lerTextoObrigatorio,
  lerTextoOpcional,
  MOTIVO_CANCELAMENTO_MAX,
  type MotivoRecusa,
  NOME_PROFISSIONAL_MAX,
  OBSERVACAO_MAX,
  type StatusAgendamento,
  somarMinutos,
  TITULO_BLOQUEIO_MAX,
} from "../dominio/agenda.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type FatosDoPagamento,
  type SituacaoVista,
  situacaoDoHorario,
} from "../dominio/selo-pagamento.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type CampoCifrado, type CifradorEmpresa, obterCofre } from "./chaves.ts";
import {
  cobrancaDoAgendamentoNaTransacao,
  pagamentosDosAgendamentosNaTransacao,
} from "./cobrancas.ts";
import { comEmpresa, type Transacao } from "./com-empresa.ts";
import { ErroEmpresaInexistente } from "./plataforma.ts";

/**
 * Agenda: profissionais, agendamentos e compromissos pessoais (bloqueios). Tudo dentro de
 * `comEmpresa(empresa, fn, { atorId })`: a empresa vem da sessão e o ator vai para a auditoria
 * (as tabelas da agenda recusam gravação sem ator, 42501).
 *
 * Quem garante o quê:
 *  - o banco: R1 (restrição de exclusão), funcionamento, compromisso pessoal, profissional ativo,
 *    imutabilidade e "nada se apaga" (R10);
 *  - aqui, na mesma transação e depois das travas: serviço ativo, profissional faz o serviço,
 *    antecedência, passado e horizonte de 180 dias (dependem de "agora").
 *
 * Criptografia por campo (fatia 1.3c): `cliente_nome`, `observacao` e `motivo_cancelamento` são
 * guardados cifrados (bytea). O cifrador da empresa vem do cofre (`chaves.ts`) e é obtido ANTES de
 * `comEmpresa`, nunca dentro (veja a regra de uso lá). A validação de conteúdo continua aqui, no
 * backend, antes de cifrar; o banco só confere o formato. Remarcar copia os bytes sem decifrar.
 * Dado que não decifra: `ErroAgenda("dado_ilegivel")`, com a causa (sem texto) só em `cause`.
 *
 * Ordem fixa das travas (evita deadlock): empresa, profissional de destino, linha do agendamento.
 * Erros viram resultados tipados; erro inesperado vira `ErroAgenda` (a causa original, com o
 * DETAIL do PostgreSQL, fica só em `cause`, para o log, nunca para a tela).
 */

/** Erro inesperado da agenda. A mensagem é só um código; a causa é para o log. */
export class ErroAgenda extends Error {
  readonly codigo: string;
  constructor(codigo: string, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroAgenda";
    this.codigo = codigo;
  }
}

interface ErroPg {
  code?: string;
  constraint?: string;
  message?: string;
}

function lerErroPg(erro: unknown): ErroPg {
  return typeof erro === "object" && erro !== null ? (erro as ErroPg) : {};
}

const RESTRICAO_SEM_SOBREPOSICAO = "agendamentos_sem_sobreposicao";

/**
 * O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`, nunca dentro. Empresa que não
 * existe: `null` (o chamador devolve o mesmo resultado de "não encontrado" de antes). Qualquer
 * outra falha do cofre vira `ErroAgenda("erro_interno")`.
 */
async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
  try {
    return await obterCofre().daEmpresa(empresaId);
  } catch (erro) {
    if (erro instanceof ErroEmpresaInexistente) {
      return null;
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/** Decifra um campo da linha; falha de autenticação ou formato vira `dado_ilegivel`. */
function decifrarCampo(cifrador: CifradorEmpresa, campo: CampoCifrado, valor: Buffer): string {
  try {
    return cifrador.decifrar(campo, valor);
  } catch (erro) {
    if (erro instanceof ErroCifra) {
      throw new ErroAgenda("dado_ilegivel", { cause: erro });
    }
    throw erro;
  }
}

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

export interface Profissional {
  readonly id: string;
  readonly nome: string;
  readonly ativo: boolean;
  /** Serviços que o profissional faz. */
  readonly servicoIds: readonly string[];
}

export interface Agendamento {
  readonly id: string;
  readonly profissionalId: string;
  readonly profissionalNome: string;
  readonly servicoId: string;
  readonly servicoNome: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly status: StatusAgendamento;
  readonly clienteNome: string;
  readonly observacao: string | null;
  readonly precoCentavos: number;
  readonly remarcadoDeId: string | null;
  readonly encerradoEm: Date | null;
  readonly motivoCancelamento: string | null;
  /** De onde veio: o painel, o link público de horários (1.3d) ou a secretária (1.5a). */
  readonly origem: "painel" | "link" | "secretaria";
  /**
   * WhatsApp do cliente cadastrado (E.164), decifrado de `clientes.telefone`. `null` nos
   * agendamentos sem cliente cadastrado (todos os do painel).
   */
  readonly clienteTelefone: string | null;
  /**
   * O que o banco sabe dos pagamentos deste atendimento (o da cadeia de remarcações). Nulo = nunca
   * teve cobrança (serviço que não cobra online, ou de antes da fatia).
   */
  readonly pagamento: FatosDoPagamento | null;
}

export interface Bloqueio {
  readonly id: string;
  readonly profissionalId: string;
  readonly profissionalNome: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly titulo: string;
  readonly descricao: string | null;
}

export interface EventoHistorico {
  readonly acao: "inserir" | "alterar" | "apagar";
  readonly atorId: string | null;
  readonly criadoEm: Date;
  readonly statusAntes: string | null;
  readonly statusDepois: string | null;
}

export interface DetalheAgendamento {
  readonly agendamento: Agendamento;
  /** Agendamento que este substituiu (se veio de uma remarcação). */
  readonly remarcadoDeId: string | null;
  /** Agendamento que substituiu este (se ele foi remarcado). */
  readonly remarcadoParaId: string | null;
  readonly historico: readonly EventoHistorico[];
}

// ---------------------------------------------------------------------------------------------
// Profissionais
// ---------------------------------------------------------------------------------------------

interface LinhaProfissional {
  id: string;
  nome: string;
  ativo: boolean;
  servico_ids: string[] | null;
}

const SELECT_PROFISSIONAL = `
  SELECT p.id, p.nome, p.ativo,
         array(SELECT ps.servico_id::text FROM public.profissionais_servicos ps
                WHERE ps.empresa_id = p.empresa_id AND ps.profissional_id = p.id
                ORDER BY ps.servico_id) AS servico_ids
    FROM public.profissionais p`;

function paraProfissional(l: LinhaProfissional): Profissional {
  return { id: l.id, nome: l.nome, ativo: l.ativo, servicoIds: l.servico_ids ?? [] };
}

/** Ativos primeiro, por nome. */
export async function listarProfissionais(empresaId: EmpresaId): Promise<Profissional[]> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaProfissional>(
      `${SELECT_PROFISSIONAL} ORDER BY p.ativo DESC, lower(p.nome), p.id`,
    );
    return rows.map(paraProfissional);
  });
}

/** Profissional da empresa pelo id. Id de outra empresa não aparece (RLS): devolve null. */
export async function lerProfissional(
  empresaId: EmpresaId,
  id: string,
): Promise<Profissional | null> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return null;
  }
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaProfissional>(`${SELECT_PROFISSIONAL} WHERE p.id = $1`, [
      uuid,
    ]);
    const l = rows[0];
    return l ? paraProfissional(l) : null;
  });
}

function ehNomeRepetido(erro: unknown): boolean {
  const e = lerErroPg(erro);
  return e.code === "23505" && e.constraint === "profissionais_empresa_nome_idx";
}

/** Todos os serviços informados existem na empresa? (RLS: id de outra empresa não aparece.) */
async function servicosExistem(tx: Transacao, ids: readonly string[]): Promise<boolean> {
  if (ids.length === 0) {
    return true;
  }
  const { rows } = await tx.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.servicos WHERE id = ANY($1::uuid[])",
    [ids],
  );
  return rows[0]?.n === ids.length;
}

function lerListaDeIds(ids: readonly string[]): string[] | null {
  const lidos: string[] = [];
  for (const id of ids) {
    const u = lerUuid(id);
    if (u === null) {
      return null;
    }
    if (!lidos.includes(u)) {
      lidos.push(u);
    }
  }
  return lidos;
}

/**
 * Cria o profissional. Sem `servicoIds`, todos os serviços ATIVOS vêm marcados; com a lista,
 * só os dela (qualquer serviço da empresa, ativo ou não).
 */
export async function criarProfissional(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: { readonly nome: string; readonly servicoIds?: readonly string[] },
): Promise<
  | { ok: true; id: string }
  | { ok: false; motivo: "nome_invalido" | "nome_repetido" | "servico_inexistente" }
> {
  const nome = lerTextoObrigatorio(dados.nome, NOME_PROFISSIONAL_MAX);
  if (nome === null) {
    return { ok: false, motivo: "nome_invalido" };
  }
  const lista = dados.servicoIds === undefined ? undefined : lerListaDeIds(dados.servicoIds);
  if (lista === null) {
    return { ok: false, motivo: "servico_inexistente" };
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        if (lista !== undefined && !(await servicosExistem(tx, lista))) {
          return { ok: false, motivo: "servico_inexistente" } as const;
        }
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, $2)
           ON CONFLICT (empresa_id, lower(nome)) DO NOTHING
           RETURNING id`,
          [empresaId, nome],
        );
        const id = rows[0]?.id;
        if (id === undefined) {
          return { ok: false, motivo: "nome_repetido" } as const;
        }
        if (lista === undefined) {
          await tx.query(
            `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
             SELECT $1, $2, s.id FROM public.servicos s WHERE s.ativo ORDER BY s.id`,
            [empresaId, id],
          );
        } else if (lista.length > 0) {
          await tx.query(
            `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
             SELECT $1, $2, s FROM unnest($3::uuid[]) AS s`,
            [empresaId, id, lista],
          );
        }
        return { ok: true, id } as const;
      },
      { atorId },
    );
  } catch (erro) {
    if (ehNomeRepetido(erro)) {
      return { ok: false, motivo: "nome_repetido" };
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

export async function editarProfissional(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
  dados: { readonly nome: string },
): Promise<"ok" | "nao_encontrado" | "nome_invalido" | "nome_repetido"> {
  const nome = lerTextoObrigatorio(dados.nome, NOME_PROFISSIONAL_MAX);
  const uuid = lerUuid(id);
  if (uuid === null) {
    return "nao_encontrado";
  }
  if (nome === null) {
    return "nome_invalido";
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const repetido = await tx.query(
          "SELECT 1 FROM public.profissionais WHERE lower(nome) = lower($1) AND id <> $2",
          [nome, uuid],
        );
        if (repetido.rowCount) {
          return "nome_repetido" as const;
        }
        const r = await tx.query("UPDATE public.profissionais SET nome = $1 WHERE id = $2", [
          nome,
          uuid,
        ]);
        return r.rowCount ? ("ok" as const) : ("nao_encontrado" as const);
      },
      { atorId },
    );
  } catch (erro) {
    if (ehNomeRepetido(erro)) {
      return "nome_repetido";
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/**
 * Edita nome e serviços do profissional numa única transação: se qualquer parte for recusada,
 * nada muda (o nome só é gravado depois de conferir nome repetido e serviços).
 */
export async function editarProfissionalComServicos(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
  dados: { readonly nome: string; readonly servicoIds: readonly string[] },
): Promise<"ok" | "nao_encontrado" | "nome_invalido" | "nome_repetido" | "servico_inexistente"> {
  const nome = lerTextoObrigatorio(dados.nome, NOME_PROFISSIONAL_MAX);
  const uuid = lerUuid(id);
  if (uuid === null) {
    return "nao_encontrado";
  }
  if (nome === null) {
    return "nome_invalido";
  }
  const lista = lerListaDeIds(dados.servicoIds);
  if (lista === null) {
    return "servico_inexistente";
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const trava = await tx.query(
          "SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE",
          [uuid],
        );
        if (!trava.rowCount) {
          return "nao_encontrado" as const;
        }
        const repetido = await tx.query(
          "SELECT 1 FROM public.profissionais WHERE lower(nome) = lower($1) AND id <> $2",
          [nome, uuid],
        );
        if (repetido.rowCount) {
          return "nome_repetido" as const;
        }
        if (!(await servicosExistem(tx, lista))) {
          return "servico_inexistente" as const;
        }
        await tx.query("UPDATE public.profissionais SET nome = $1 WHERE id = $2", [nome, uuid]);
        await tx.query(
          `DELETE FROM public.profissionais_servicos
            WHERE profissional_id = $1 AND NOT (servico_id = ANY($2::uuid[]))`,
          [uuid, lista],
        );
        await tx.query(
          `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
           SELECT $1, $2, s FROM unnest($3::uuid[]) AS s
           ON CONFLICT (empresa_id, profissional_id, servico_id) DO NOTHING`,
          [empresaId, uuid, lista],
        );
        return "ok" as const;
      },
      { atorId },
    );
  } catch (erro) {
    if (ehNomeRepetido(erro)) {
      return "nome_repetido";
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/**
 * Desativa o profissional. Recusa se ele tiver agendamento ativo que ainda não terminou. A linha
 * do profissional é travada antes da conferência (mesma trava da marcação), então uma marcação
 * concorrente ou entra antes (e a conferência a vê) ou espera e leva "profissional_inativo".
 */
export async function desativarProfissional(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
): Promise<"ok" | "nao_encontrado" | "com_agendamento_futuro"> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return "nao_encontrado";
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const { rows } = await tx.query<{ ativo: boolean }>(
          "SELECT ativo FROM public.profissionais WHERE id = $1 FOR UPDATE",
          [uuid],
        );
        const linha = rows[0];
        if (linha === undefined) {
          return "nao_encontrado" as const;
        }
        if (!linha.ativo) {
          return "ok" as const;
        }
        const futuro = await tx.query(
          `SELECT 1 FROM public.agendamentos
            WHERE profissional_id = $1 AND status IN ('proposto', 'confirmado')
              AND upper(periodo) > clock_timestamp() LIMIT 1`,
          [uuid],
        );
        if (futuro.rowCount) {
          return "com_agendamento_futuro" as const;
        }
        await tx.query("UPDATE public.profissionais SET ativo = false WHERE id = $1", [uuid]);
        return "ok" as const;
      },
      { atorId },
    );
  } catch (erro) {
    if (lerErroPg(erro).message === "profissional_com_agendamento_futuro") {
      return "com_agendamento_futuro";
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/** Reativa. `false` = profissional não encontrado nesta empresa. Repetir não muda nada. */
export async function reativarProfissional(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
): Promise<boolean> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return false;
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const r = await tx.query("UPDATE public.profissionais SET ativo = true WHERE id = $1", [
          uuid,
        ]);
        return (r.rowCount ?? 0) > 0;
      },
      { atorId },
    );
  } catch (erro) {
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/**
 * Define (substitui) os serviços que o profissional faz. Trava o profissional antes, para duas
 * trocas simultâneas não se misturarem. Só mexe no que mudou.
 */
export async function definirServicosDoProfissional(
  empresaId: EmpresaId,
  atorId: ContaId,
  profissionalId: string,
  servicoIds: readonly string[],
): Promise<"ok" | "nao_encontrado" | "servico_inexistente"> {
  const uuid = lerUuid(profissionalId);
  const lista = lerListaDeIds(servicoIds);
  if (uuid === null) {
    return "nao_encontrado";
  }
  if (lista === null) {
    return "servico_inexistente";
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const trava = await tx.query(
          "SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE",
          [uuid],
        );
        if (!trava.rowCount) {
          return "nao_encontrado" as const;
        }
        if (!(await servicosExistem(tx, lista))) {
          return "servico_inexistente" as const;
        }
        await tx.query(
          `DELETE FROM public.profissionais_servicos
          WHERE profissional_id = $1 AND NOT (servico_id = ANY($2::uuid[]))`,
          [uuid, lista],
        );
        await tx.query(
          `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
         SELECT $1, $2, s FROM unnest($3::uuid[]) AS s
         ON CONFLICT (empresa_id, profissional_id, servico_id) DO NOTHING`,
          [empresaId, uuid, lista],
        );
        return "ok" as const;
      },
      { atorId },
    );
  } catch (erro) {
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

// ---------------------------------------------------------------------------------------------
// Agendamentos
// ---------------------------------------------------------------------------------------------

export interface DadosMarcacao {
  readonly profissionalId: string;
  readonly servicoId: string;
  /** Instante de início, em minuto inteiro. A duração e o preço vêm do serviço. */
  readonly inicio: Date;
  readonly clienteNome: string;
  readonly observacao?: string | null;
}

export interface OpcoesAgenda {
  /**
   * Relógio de teste. Padrão: relógio do banco (clock_timestamp()). Com AMBIENTE=producao, passar
   * este valor lança ErroAgenda("relogio_injetado_em_producao").
   */
  readonly agora?: Date;
}

export type ResultadoMarcacao =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly motivo: MotivoRecusa };

type Recusa = { readonly ok: false; readonly motivo: MotivoRecusa };

function recusa(motivo: MotivoRecusa): Recusa {
  return { ok: false, motivo };
}

async function agoraDoBanco(tx: Transacao, opcoes: OpcoesAgenda): Promise<Date> {
  if (opcoes.agora !== undefined) {
    // O relógio injetado existe só para teste: em produção seria burlar antecedência e passado.
    if (process.env.AMBIENTE?.trim() === "producao") {
      throw new ErroAgenda("relogio_injetado_em_producao");
    }
    return opcoes.agora;
  }
  const { rows } = await tx.query<{ agora: Date }>("SELECT clock_timestamp() AS agora");
  const agora = rows[0]?.agora;
  if (agora === undefined) {
    throw new ErroAgenda("sem_relogio");
  }
  return agora;
}

/** Empresa travada FOR SHARE (primeira trava da ordem fixa). null = empresa não existe. */
async function travarEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const { rowCount } = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR SHARE", [
    empresaId,
  ]);
  return (rowCount ?? 0) > 0;
}

/** Passado, antecedência e horizonte para um início. Contas de data e hora no PostgreSQL. */
async function conferirTempo(
  tx: Transacao,
  empresaId: EmpresaId,
  inicio: Date,
  agora: Date,
): Promise<MotivoRecusa | null> {
  const { rows } = await tx.query<{ passado: boolean; cedo: boolean; longe: boolean }>(
    `SELECT $1::timestamptz < $2::timestamptz AS passado,
            $1::timestamptz < $2::timestamptz + make_interval(mins => e.antecedencia_min) AS cedo,
            ($1::timestamptz AT TIME ZONE e.fuso_horario)::date
              > ($2::timestamptz AT TIME ZONE e.fuso_horario)::date + $3::int AS longe
       FROM public.empresas e WHERE e.id = $4`,
    [inicio, agora, HORIZONTE_DIAS, empresaId],
  );
  const l = rows[0];
  if (l === undefined) {
    return "dados_invalidos";
  }
  if (l.passado) {
    return "no_passado";
  }
  if (l.cedo) {
    return "antecedencia";
  }
  if (l.longe) {
    return "alem_do_horizonte";
  }
  return null;
}

async function motivoDaAgenda(
  tx: Transacao,
  profissionalId: string,
  inicio: Date,
  fim: Date,
  ignorar: string | null,
): Promise<MotivoRecusa | null> {
  const { rows } = await tx.query<{ motivo: string | null }>(
    `SELECT app.motivo_fora_da_agenda($1::uuid, tstzrange($2::timestamptz, $3::timestamptz, '[)'),
                                      $4::uuid) AS motivo`,
    [profissionalId, inicio, fim, ignorar],
  );
  const motivo = rows[0]?.motivo ?? null;
  if (motivo === null) {
    return null;
  }
  if (!ehMotivoDaAgenda(motivo)) {
    throw new ErroAgenda("motivo_desconhecido");
  }
  return motivo;
}

/** Traduz o que o banco recusa no INSERT (último recurso: a pré-conferência já cobre o normal). */
function recusaDoBanco(erro: unknown): Recusa | null {
  const e = lerErroPg(erro);
  if (e.code === "23P01") {
    if (e.constraint === RESTRICAO_SEM_SOBREPOSICAO) {
      return recusa("ocupado");
    }
    if (e.message === "sobre_bloqueio") {
      return recusa("sobre_bloqueio");
    }
  }
  if (e.code === "23514" && ehMotivoDaAgenda(e.message)) {
    return recusa(e.message as MotivoRecusa);
  }
  return null;
}

/**
 * Marca (confirma) um agendamento. A duração e o preço vêm do serviço (o preço é copiado: mudar
 * o serviço depois não altera o que foi combinado).
 */
export async function marcar(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: DadosMarcacao,
  opcoes: OpcoesAgenda = {},
): Promise<ResultadoMarcacao> {
  const profissionalId = lerUuid(dados.profissionalId);
  const servicoId = lerUuid(dados.servicoId);
  const clienteNome = lerTextoObrigatorio(dados.clienteNome, CLIENTE_NOME_MAX);
  const observacao = lerTextoOpcional(dados.observacao, OBSERVACAO_MAX, true);
  if (
    profissionalId === null ||
    servicoId === null ||
    clienteNome === null ||
    observacao === undefined ||
    !ehMinutoInteiro(dados.inicio)
  ) {
    return recusa("dados_invalidos");
  }
  const inicio = dados.inicio;

  // Antes de comEmpresa, nunca dentro: o cofre usa o pool em autocommit (veja chaves.ts). A chave
  // fica gravada mesmo se a marcação for recusada.
  const cifrador = await cifradorDaEmpresa(empresaId);
  if (cifrador === null) {
    return recusa("dados_invalidos");
  }
  const nomeCifrado = cifrador.cifrar("agendamentos.cliente_nome", clienteNome);
  const observacaoCifrada =
    observacao === null ? null : cifrador.cifrar("agendamentos.observacao", observacao);

  try {
    return await comEmpresa(
      empresaId,
      async (tx): Promise<ResultadoMarcacao> => {
        // Travas, nesta ordem: empresa (SHARE), profissional (UPDATE).
        if (!(await travarEmpresa(tx, empresaId))) {
          return recusa("dados_invalidos");
        }
        const prof = await tx.query<{ ativo: boolean }>(
          "SELECT ativo FROM public.profissionais WHERE id = $1 FOR UPDATE",
          [profissionalId],
        );
        const profissional = prof.rows[0];
        if (profissional === undefined) {
          return recusa("profissional_inexistente");
        }
        const srv = await tx.query<{ duracao_min: number; preco_centavos: number; ativo: boolean }>(
          "SELECT duracao_min, preco_centavos, ativo FROM public.servicos WHERE id = $1",
          [servicoId],
        );
        const servico = srv.rows[0];
        if (servico === undefined) {
          return recusa("servico_inexistente");
        }
        if (!servico.ativo) {
          return recusa("servico_inativo");
        }
        if (!profissional.ativo) {
          return recusa("profissional_inativo");
        }
        const faz = await tx.query(
          "SELECT 1 FROM public.profissionais_servicos WHERE profissional_id = $1 AND servico_id = $2",
          [profissionalId, servicoId],
        );
        if (!faz.rowCount) {
          return recusa("profissional_nao_faz_servico");
        }

        const agora = await agoraDoBanco(tx, opcoes);
        const tempo = await conferirTempo(tx, empresaId, inicio, agora);
        if (tempo !== null) {
          return recusa(tempo);
        }
        const fim = somarMinutos(inicio, servico.duracao_min);
        const motivo = await motivoDaAgenda(tx, profissionalId, inicio, fim, null);
        if (motivo !== null) {
          return recusa(motivo);
        }

        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, observacao,
              preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, $8)
           RETURNING id`,
          [
            empresaId,
            profissionalId,
            servicoId,
            inicio,
            fim,
            nomeCifrado,
            observacaoCifrada,
            servico.preco_centavos,
          ],
        );
        const id = rows[0]?.id;
        if (id === undefined) {
          throw new ErroAgenda("sem_id");
        }
        return { ok: true, id };
      },
      { atorId },
    );
  } catch (erro) {
    if (erro instanceof ErroAgenda) {
      throw erro;
    }
    const r = recusaDoBanco(erro);
    if (r !== null) {
      return r;
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

interface LinhaAgendamento {
  id: string;
  profissional_id: string;
  profissional_nome: string;
  servico_id: string;
  servico_nome: string;
  inicio: Date;
  fim: Date;
  status: StatusAgendamento;
  /** Bytes cifrados (veja `paraAgendamento`). */
  cliente_nome: Buffer;
  observacao: Buffer | null;
  preco_centavos: number;
  remarcado_de_id: string | null;
  encerrado_em: Date | null;
  motivo_cancelamento: Buffer | null;
  origem: "painel" | "link" | "secretaria";
  /** Bytes cifrados de `clientes.telefone`; `null` sem cliente cadastrado. */
  cliente_telefone: Buffer | null;
}

// O LEFT JOIN em clientes traz só o telefone cifrado (a FK composta (empresa_id, cliente_id)
// garante que o cliente é da mesma empresa; sem cliente, a linha segue com telefone nulo).
const SELECT_AGENDAMENTO = `
  SELECT a.id, a.profissional_id, p.nome AS profissional_nome, a.servico_id, s.nome AS servico_nome,
         lower(a.periodo) AS inicio, upper(a.periodo) AS fim, a.status, a.cliente_nome,
         a.observacao, a.preco_centavos, a.remarcado_de_id, a.encerrado_em, a.motivo_cancelamento,
         a.origem, c.telefone AS cliente_telefone
    FROM public.agendamentos a
    JOIN public.profissionais p ON p.empresa_id = a.empresa_id AND p.id = a.profissional_id
    JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
    LEFT JOIN public.clientes c ON c.empresa_id = a.empresa_id AND c.id = a.cliente_id`;

/** Decifra os campos cifrados da linha. Falha: `ErroAgenda("dado_ilegivel")`. */
function paraAgendamento(
  l: LinhaAgendamento,
  cifrador: CifradorEmpresa,
  pagamento: FatosDoPagamento | null,
): Agendamento {
  return {
    id: l.id,
    profissionalId: l.profissional_id,
    profissionalNome: l.profissional_nome,
    servicoId: l.servico_id,
    servicoNome: l.servico_nome,
    inicio: l.inicio,
    fim: l.fim,
    status: l.status,
    clienteNome: decifrarCampo(cifrador, "agendamentos.cliente_nome", l.cliente_nome),
    observacao:
      l.observacao === null
        ? null
        : decifrarCampo(cifrador, "agendamentos.observacao", l.observacao),
    precoCentavos: l.preco_centavos,
    remarcadoDeId: l.remarcado_de_id,
    encerradoEm: l.encerrado_em,
    motivoCancelamento:
      l.motivo_cancelamento === null
        ? null
        : decifrarCampo(cifrador, "agendamentos.motivo_cancelamento", l.motivo_cancelamento),
    origem: l.origem,
    clienteTelefone:
      l.cliente_telefone === null
        ? null
        : decifrarCampo(cifrador, "clientes.telefone", l.cliente_telefone),
    pagamento,
  };
}

export interface DadosRemarcacao {
  readonly agendamentoId: string;
  /** Novo início. A duração e o preço do agendamento original são mantidos. */
  readonly novoInicio: Date;
  /** Profissional de destino. Padrão: o mesmo. */
  readonly profissionalId?: string;
}

export type ResultadoRemarcacao =
  | { readonly ok: true; readonly id: string; readonly anteriorId: string }
  | {
      readonly ok: false;
      readonly motivo: MotivoRecusa | "nao_encontrado" | "ja_alterado" | "ja_comecou";
    };

/**
 * Remarca: encerra o agendamento antigo (status "remarcado") e cria o novo ligado a ele
 * (`remarcadoDeId`), com o mesmo serviço, cliente, duração e preço original, tudo numa transação.
 * Pode trocar o profissional. Só agendamento confirmado que ainda não começou. Se outra operação
 * (cancelar, remarcar) chegou antes, o resultado é `ja_alterado` (a tela responde 409).
 * Trocar de profissional exige que o novo faça o serviço; o serviço, se já foi desativado, não
 * impede a remarcação (o agendamento já existia).
 */
export async function remarcar(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: DadosRemarcacao,
  opcoes: OpcoesAgenda = {},
): Promise<ResultadoRemarcacao> {
  const agendamentoId = lerUuid(dados.agendamentoId);
  const destinoInformado =
    dados.profissionalId === undefined ? undefined : lerUuid(dados.profissionalId);
  if (agendamentoId === null || destinoInformado === null || !ehMinutoInteiro(dados.novoInicio)) {
    return recusa("dados_invalidos");
  }
  const novoInicio = dados.novoInicio;

  try {
    return await comEmpresa(
      empresaId,
      async (tx): Promise<ResultadoRemarcacao> => {
        // Leitura sem trava, só para saber o profissional de destino padrão.
        const previa = await tx.query<{ profissional_id: string }>(
          "SELECT profissional_id FROM public.agendamentos WHERE id = $1",
          [agendamentoId],
        );
        const original = previa.rows[0];
        if (original === undefined) {
          return { ok: false, motivo: "nao_encontrado" };
        }
        const destino = destinoInformado ?? original.profissional_id;

        // Travas, nesta ordem: empresa, profissional de destino, linha do agendamento.
        await travarEmpresa(tx, empresaId);
        const prof = await tx.query<{ ativo: boolean }>(
          "SELECT ativo FROM public.profissionais WHERE id = $1 FOR UPDATE",
          [destino],
        );
        const profissional = prof.rows[0];
        const { rows } = await tx.query<{
          servico_id: string;
          // Bytes cifrados, copiados como estão para o agendamento novo (nada é decifrado aqui).
          cliente_nome: Buffer;
          observacao: Buffer | null;
          preco_centavos: number;
          profissional_id: string;
          status: string;
          inicio: Date;
          minutos: number;
          // O novo agendamento mantém o cliente cadastrado e a origem (o trigger confere).
          cliente_id: string | null;
          origem: string;
        }>(
          `SELECT servico_id, cliente_nome, observacao, preco_centavos, profissional_id, status,
                  cliente_id, origem, lower(periodo) AS inicio,
                  (extract(epoch FROM upper(periodo) - lower(periodo)) / 60)::int AS minutos
             FROM public.agendamentos WHERE id = $1 FOR UPDATE`,
          [agendamentoId],
        );
        const a = rows[0];
        if (a === undefined) {
          return { ok: false, motivo: "nao_encontrado" };
        }
        if (a.status !== "confirmado") {
          return { ok: false, motivo: "ja_alterado" };
        }
        const agora = await agoraDoBanco(tx, opcoes);
        if (a.inicio.getTime() <= agora.getTime()) {
          return { ok: false, motivo: "ja_comecou" };
        }
        if (profissional === undefined) {
          return recusa("profissional_inexistente");
        }
        if (!profissional.ativo) {
          return recusa("profissional_inativo");
        }
        if (destino !== a.profissional_id) {
          const faz = await tx.query(
            "SELECT 1 FROM public.profissionais_servicos WHERE profissional_id = $1 AND servico_id = $2",
            [destino, a.servico_id],
          );
          if (!faz.rowCount) {
            return recusa("profissional_nao_faz_servico");
          }
        }
        const tempo = await conferirTempo(tx, empresaId, novoInicio, agora);
        if (tempo !== null) {
          return recusa(tempo);
        }
        const novoFim = somarMinutos(novoInicio, a.minutos);
        const motivo = await motivoDaAgenda(tx, destino, novoInicio, novoFim, agendamentoId);
        if (motivo !== null) {
          return recusa(motivo);
        }

        const encerrado = await tx.query(
          `UPDATE public.agendamentos SET status = 'remarcado'
            WHERE id = $1 AND status = 'confirmado'`,
          [agendamentoId],
        );
        if (!encerrado.rowCount) {
          return { ok: false, motivo: "ja_alterado" };
        }
        const novo = await tx.query<{ id: string }>(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, observacao,
              preco_centavos, remarcado_de_id, cliente_id, origem)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, $8, $9,
                   $10, $11)
           RETURNING id`,
          [
            empresaId,
            destino,
            a.servico_id,
            novoInicio,
            novoFim,
            a.cliente_nome,
            a.observacao,
            a.preco_centavos,
            agendamentoId,
            a.cliente_id,
            a.origem,
          ],
        );
        const id = novo.rows[0]?.id;
        if (id === undefined) {
          throw new ErroAgenda("sem_id");
        }
        return { ok: true, id, anteriorId: agendamentoId };
      },
      { atorId },
    );
  } catch (erro) {
    if (erro instanceof ErroAgenda) {
      throw erro;
    }
    const r = recusaDoBanco(erro);
    if (r !== null) {
      return r;
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/**
 * Cancela. Só agendamento confirmado (ou proposto) que ainda não começou. A linha fica, com motivo e
 * ator. `visto` é a situação que a pessoa viu ao abrir o horário (padrão: confirmado). Se a situação
 * de agora for outra, nada é gravado: `acabou_de_pagar` quando o cliente pagou depois, senão
 * `situacao_mudou`.
 */
export async function cancelar(
  empresaId: EmpresaId,
  atorId: ContaId,
  agendamentoId: string,
  motivo?: string | null,
  opcoes: OpcoesAgenda & { readonly visto?: SituacaoVista } = {},
): Promise<
  | "ok"
  | "nao_encontrado"
  | "ja_alterado"
  | "ja_comecou"
  | "dados_invalidos"
  | "acabou_de_pagar"
  | "situacao_mudou"
> {
  const uuid = lerUuid(agendamentoId);
  const motivoTexto = lerTextoOpcional(motivo, MOTIVO_CANCELAMENTO_MAX, true);
  if (uuid === null) {
    return "nao_encontrado";
  }
  if (motivoTexto === undefined) {
    return "dados_invalidos";
  }
  // Antes de comEmpresa, nunca dentro (veja chaves.ts). Sem motivo não há o que cifrar.
  let motivoCifrado: Buffer | null = null;
  if (motivoTexto !== null) {
    const cifrador = await cifradorDaEmpresa(empresaId);
    if (cifrador === null) {
      return "nao_encontrado";
    }
    motivoCifrado = cifrador.cifrar("agendamentos.motivo_cancelamento", motivoTexto);
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        // A trava da linha vem antes de tudo que se lê dela. O pagamento que confirma (`resolver`)
        // toma esta mesma linha antes de gravar, então o que se lê depois da trava é definitivo.
        const { rows } = await tx.query<{ status: StatusAgendamento; inicio: Date }>(
          "SELECT status, lower(periodo) AS inicio FROM public.agendamentos WHERE id = $1 FOR UPDATE",
          [uuid],
        );
        const a = rows[0];
        if (a === undefined) {
          return "nao_encontrado" as const;
        }
        // Proposto (aguardando pagamento) também se cancela: a cobrança fica como está, e o
        // pagamento que chegar depois é devolvido (reserva cancelada).
        if (a.status !== "confirmado" && a.status !== "proposto") {
          return "ja_alterado" as const;
        }
        const agora = await agoraDoBanco(tx, opcoes);
        if (a.inicio.getTime() <= agora.getTime()) {
          return "ja_comecou" as const;
        }
        // A cobrança é lida depois da trava: um pagamento que confirmou antes já aparece aqui.
        const houvePagamento =
          a.status === "proposto"
            ? false
            : (await cobrancaDoAgendamentoNaTransacao(tx, empresaId, uuid))?.paga === true;
        const atual = situacaoDoHorario(a.status, houvePagamento);
        const visto = opcoes.visto ?? "confirmado";
        if (atual !== visto) {
          return atual === "pago" ? ("acabou_de_pagar" as const) : ("situacao_mudou" as const);
        }
        // A trava acima segura a linha até o fim da transação. O WHERE com o status lido fica como
        // guarda: se a linha mudasse mesmo assim, o UPDATE não casaria (0 linhas).
        const r = await tx.query(
          `UPDATE public.agendamentos SET status = 'cancelado', motivo_cancelamento = $2
            WHERE id = $1 AND status = $3`,
          [uuid, motivoCifrado, a.status],
        );
        return r.rowCount ? ("ok" as const) : ("ja_alterado" as const);
      },
      { atorId },
    );
  } catch (erro) {
    if (erro instanceof ErroAgenda) {
      throw erro;
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

export async function lerAgendamento(
  empresaId: EmpresaId,
  id: string,
): Promise<Agendamento | null> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return null;
  }
  const cifrador = await cifradorDaEmpresa(empresaId);
  if (cifrador === null) {
    return null;
  }
  const lido = await comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaAgendamento>(`${SELECT_AGENDAMENTO} WHERE a.id = $1`, [
      uuid,
    ]);
    const linha = rows[0];
    if (linha === undefined) {
      return null;
    }
    // Os pagamentos são lidos DEPOIS do agendamento: cada consulta enxerga o que já estava gravado
    // quando ela começou. Assim, um agendamento lido como `confirmado` sempre vem com o pagamento
    // que o confirmou. Na ordem inversa, um pago poderia aparecer como não pago.
    const pagamentos = await pagamentosDosAgendamentosNaTransacao(tx, empresaId, [linha.id]);
    return { linha, pagamento: pagamentos.get(linha.id) ?? null };
  });
  return lido ? paraAgendamento(lido.linha, cifrador, lido.pagamento) : null;
}

/** Detalhe e histórico (da auditoria) de um agendamento. Id de outra empresa: null (RLS). */
export async function detalheAgendamento(
  empresaId: EmpresaId,
  id: string,
): Promise<DetalheAgendamento | null> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return null;
  }
  const cifrador = await cifradorDaEmpresa(empresaId);
  if (cifrador === null) {
    return null;
  }
  const lido = await comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaAgendamento>(`${SELECT_AGENDAMENTO} WHERE a.id = $1`, [
      uuid,
    ]);
    const l = rows[0];
    if (l === undefined) {
      return null;
    }
    const proximo = await tx.query<{ id: string }>(
      "SELECT id FROM public.agendamentos WHERE remarcado_de_id = $1",
      [uuid],
    );
    const hist = await tx.query<{
      acao: "inserir" | "alterar" | "apagar";
      ator_id: string | null;
      criado_em: Date;
      status_antes: string | null;
      status_depois: string | null;
    }>(
      `SELECT acao, ator_id, criado_em, antes ->> 'status' AS status_antes,
              depois ->> 'status' AS status_depois
         FROM public.auditoria
        WHERE tabela = 'agendamentos' AND registro_id = $1
        ORDER BY id`,
      [uuid],
    );
    // Depois de ler o agendamento e o histórico, na mesma transação (ver `lerAgendamento`).
    const pagamentos = await pagamentosDosAgendamentosNaTransacao(tx, empresaId, [l.id]);
    return {
      linha: l,
      pagamento: pagamentos.get(l.id) ?? null,
      remarcadoParaId: proximo.rows[0]?.id ?? null,
      historico: hist.rows.map((h) => ({
        acao: h.acao,
        atorId: h.ator_id,
        criadoEm: h.criado_em,
        statusAntes: h.status_antes,
        statusDepois: h.status_depois,
      })),
    };
  });
  if (lido === null) {
    return null;
  }
  return {
    agendamento: paraAgendamento(lido.linha, cifrador, lido.pagamento),
    remarcadoDeId: lido.linha.remarcado_de_id,
    remarcadoParaId: lido.remarcadoParaId,
    historico: lido.historico,
  };
}

// ---------------------------------------------------------------------------------------------
// Bloqueios (compromissos pessoais)
// ---------------------------------------------------------------------------------------------

export type QuandoBloqueio =
  | { readonly tipo: "instantes"; readonly inicio: Date; readonly fim: Date }
  /** Dia inteiro "AAAA-MM-DD", da meia-noite à meia-noite no fuso da empresa (conta no PostgreSQL). */
  | { readonly tipo: "dia"; readonly dia: string };

export interface DadosBloqueio {
  readonly profissionalId: string;
  readonly quando: QuandoBloqueio;
  readonly titulo: string;
  readonly descricao?: string | null;
}

export type ResultadoBloqueio =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly motivo: "dados_invalidos" | "profissional_inexistente" | "sobre_agendamento";
    };

/** Cria o compromisso pessoal. Recusado se cobrir um agendamento ativo do profissional. */
export async function criarBloqueio(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: DadosBloqueio,
): Promise<ResultadoBloqueio> {
  const profissionalId = lerUuid(dados.profissionalId);
  const titulo = lerTextoObrigatorio(dados.titulo, TITULO_BLOQUEIO_MAX);
  const descricao = lerTextoOpcional(dados.descricao, DESCRICAO_BLOQUEIO_MAX, true);
  if (profissionalId === null || titulo === null || descricao === undefined) {
    return { ok: false, motivo: "dados_invalidos" };
  }
  const q = dados.quando;
  let periodoSql: string;
  let valoresPeriodo: unknown[];
  if (q.tipo === "dia") {
    const dia = lerDia(q.dia);
    if (dia === null) {
      return { ok: false, motivo: "dados_invalidos" };
    }
    periodoSql = `tstzrange(($4::date)::timestamp AT TIME ZONE e.fuso_horario,
                            (($4::date) + 1)::timestamp AT TIME ZONE e.fuso_horario, '[)')`;
    valoresPeriodo = [dia];
  } else {
    if (!ehMinutoInteiro(q.inicio) || !ehMinutoInteiro(q.fim)) {
      return { ok: false, motivo: "dados_invalidos" };
    }
    const minutos = (q.fim.getTime() - q.inicio.getTime()) / 60_000;
    if (minutos < BLOQUEIO_MIN_MINUTOS || minutos > BLOQUEIO_MAX_MINUTOS) {
      return { ok: false, motivo: "dados_invalidos" };
    }
    periodoSql = "tstzrange($4::timestamptz, $5::timestamptz, '[)')";
    valoresPeriodo = [q.inicio, q.fim];
  }
  const proximo = valoresPeriodo.length + 4;

  try {
    return await comEmpresa(
      empresaId,
      async (tx): Promise<ResultadoBloqueio> => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo, descricao)
           SELECT e.id, $2::uuid, ${periodoSql}, $3, $${proximo}
             FROM public.empresas e WHERE e.id = $1
           RETURNING id`,
          [empresaId, profissionalId, titulo, ...valoresPeriodo, descricao],
        );
        const id = rows[0]?.id;
        return id === undefined ? { ok: false, motivo: "dados_invalidos" } : { ok: true, id };
      },
      { atorId },
    );
  } catch (erro) {
    const e = lerErroPg(erro);
    if (e.code === "23P01" && e.message === "bloqueio_sobre_agendamento") {
      return { ok: false, motivo: "sobre_agendamento" };
    }
    if (e.code === "23503") {
      return { ok: false, motivo: "profissional_inexistente" };
    }
    if (e.code === "23514" || e.code === "22008" || e.code === "22007") {
      return { ok: false, motivo: "dados_invalidos" };
    }
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

/** Remove o compromisso pessoal. `false` = não encontrado nesta empresa. */
export async function removerBloqueio(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
): Promise<boolean> {
  const uuid = lerUuid(id);
  if (uuid === null) {
    return false;
  }
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const r = await tx.query("DELETE FROM public.bloqueios WHERE id = $1", [uuid]);
        return (r.rowCount ?? 0) > 0;
      },
      { atorId },
    );
  } catch (erro) {
    throw new ErroAgenda("erro_interno", { cause: erro });
  }
}

// ---------------------------------------------------------------------------------------------
// Agenda do dia
// ---------------------------------------------------------------------------------------------

export interface FiltroAgendaDoDia {
  /** Dia local "AAAA-MM-DD". */
  readonly dia: string;
  readonly profissionalId?: string;
  /**
   * Inclui cancelados e remarcados. Padrão: confirmados e propostos (aguardando pagamento). `expirado`
   * (reserva que não foi paga) nunca aparece na agenda.
   */
  readonly incluirEncerrados?: boolean;
}

/**
 * Agendamentos e compromissos pessoais que tocam o dia local (da meia-noite à meia-noite no fuso
 * da empresa, calculado no PostgreSQL), por início. Tela interna do painel: aqui aparecem título
 * e cliente; o link público nunca usa esta função (R12), só as funções de disponibilidade.
 */
export async function agendaDoDia(
  empresaId: EmpresaId,
  filtro: FiltroAgendaDoDia,
): Promise<{ agendamentos: Agendamento[]; bloqueios: Bloqueio[] }> {
  const dia = lerDia(filtro.dia);
  const profissional = filtro.profissionalId === undefined ? null : lerUuid(filtro.profissionalId);
  if (dia === null || (filtro.profissionalId !== undefined && profissional === null)) {
    return { agendamentos: [], bloqueios: [] };
  }
  const janela = `(SELECT tstzrange(($1::date)::timestamp AT TIME ZONE e.fuso_horario,
                                    (($1::date) + 1)::timestamp AT TIME ZONE e.fuso_horario, '[)')
                    FROM public.empresas e WHERE e.id = $2)`;
  const cifrador = await cifradorDaEmpresa(empresaId);
  if (cifrador === null) {
    return { agendamentos: [], bloqueios: [] };
  }
  const lido = await comEmpresa(empresaId, async (tx) => {
    // Agendamentos e compromissos primeiro; os pagamentos depois, na mesma transação (ver
    // `lerAgendamento`): quem lê o pagamento enxerga o que o agendamento já mostra como confirmado.
    const ag = await tx.query<LinhaAgendamento>(
      `${SELECT_AGENDAMENTO}
        WHERE a.periodo && ${janela}
          AND ($3::uuid IS NULL OR a.profissional_id = $3::uuid)
          AND (a.status IN ('proposto', 'confirmado')
               OR ($4::boolean AND a.status IN ('cancelado', 'remarcado')))
        ORDER BY lower(a.periodo), a.id`,
      [dia, empresaId, profissional, filtro.incluirEncerrados === true],
    );
    const bl = await tx.query<{
      id: string;
      profissional_id: string;
      profissional_nome: string;
      inicio: Date;
      fim: Date;
      titulo: string;
      descricao: string | null;
    }>(
      `SELECT b.id, b.profissional_id, p.nome AS profissional_nome, lower(b.periodo) AS inicio,
              upper(b.periodo) AS fim, b.titulo, b.descricao
         FROM public.bloqueios b
         JOIN public.profissionais p ON p.empresa_id = b.empresa_id AND p.id = b.profissional_id
        WHERE b.periodo && ${janela}
          AND ($3::uuid IS NULL OR b.profissional_id = $3::uuid)
        ORDER BY lower(b.periodo), b.id`,
      [dia, empresaId, profissional],
    );
    const pagamentos = await pagamentosDosAgendamentosNaTransacao(
      tx,
      empresaId,
      ag.rows.map((l) => l.id),
    );
    return {
      linhas: ag.rows,
      pagamentos,
      bloqueios: bl.rows.map((b) => ({
        id: b.id,
        profissionalId: b.profissional_id,
        profissionalNome: b.profissional_nome,
        inicio: b.inicio,
        fim: b.fim,
        titulo: b.titulo,
        descricao: b.descricao,
      })),
    };
  });
  // Decifra fora da transação: uma linha ilegível não derruba (nem destrói) a conexão.
  return {
    agendamentos: lido.linhas.map((l) =>
      paraAgendamento(l, cifrador, lido.pagamentos.get(l.id) ?? null),
    ),
    bloqueios: lido.bloqueios,
  };
}

// ---------------------------------------------------------------------------------------------
// Apoio das telas do painel (só leitura; a conta de hora local acontece no PostgreSQL)
// ---------------------------------------------------------------------------------------------

/**
 * Quantos agendamentos ativos que ainda não terminaram o profissional tem (os mesmos que impedem
 * desativá-lo).
 */
export async function contarAgendamentosFuturos(
  empresaId: EmpresaId,
  profissionalId: string,
): Promise<number> {
  const uuid = lerUuid(profissionalId);
  if (uuid === null) {
    return 0;
  }
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.agendamentos
        WHERE profissional_id = $1 AND status IN ('proposto', 'confirmado')
          AND upper(periodo) > clock_timestamp()`,
      [uuid],
    );
    return rows[0]?.n ?? 0;
  });
}
