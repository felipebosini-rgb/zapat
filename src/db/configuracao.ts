import { antecedenciaValida } from "../dominio/agenda.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { FUSOS } from "../dominio/fusos.ts";
import type { DiaSemana, Intervalo } from "../dominio/horarios.ts";
import type { TipoPreco } from "../dominio/orcamentos.ts";
import type { AmbienteMp } from "../dominio/pagamento.ts";
import { conexaoLigadaSemTrava } from "./cobrancas.ts";
import { comEmpresa, type Transacao } from "./com-empresa.ts";

/**
 * Leitura e escrita da configuração da empresa (dados da empresa, serviços, horários), sempre
 * dentro de `comEmpresa`: a empresa vem da sessão (nunca do corpo nem da URL) e a RLS faz o resto.
 * Escritas levam o `atorId` (conta da sessão) para a auditoria.
 */

export interface DadosEmpresa {
  readonly nome: string;
  readonly endereco: string | null;
  readonly fusoHorario: string;
}

export interface Servico {
  readonly id: string;
  readonly nome: string;
  readonly descricao: string | null;
  readonly duracaoMin: number;
  readonly precoCentavos: number;
  readonly ativo: boolean;
  readonly tipoPreco: TipoPreco;
  readonly cobrarOnline: boolean;
}

export interface DadosServico {
  readonly nome: string;
  readonly descricao: string | null;
  readonly duracaoMin: number;
  readonly precoCentavos: number;
}

/**
 * A escolha do formulário. Ausente (formulário antigo, ou sem a opção na tela) = mantém o que está
 * gravado. `ambiente` é o da configuração do pagamento; `null` = sem pagamento neste ambiente.
 */
export interface PedidoDeCobranca {
  readonly cobrar: boolean;
  readonly ambiente: AmbienteMp | null;
}

export type RecusaDeCobranca = "sem_conta" | "preco_nao_fixo" | "preco_zero";

/** Semana de funcionamento: dia -> intervalos (vazio ou ausente = fechado). */
export type Semana = Readonly<Partial<Record<DiaSemana, readonly Intervalo[]>>>;

interface LinhaServico {
  id: string;
  nome: string;
  descricao: string | null;
  duracao_min: number;
  preco_centavos: number;
  ativo: boolean;
  tipo_preco: TipoPreco;
  cobrar_online: boolean;
}

const COLUNAS_SERVICO =
  "id, nome, descricao, duracao_min, preco_centavos, ativo, tipo_preco, cobrar_online";

function paraServico(l: LinhaServico): Servico {
  return {
    id: l.id,
    nome: l.nome,
    descricao: l.descricao,
    duracaoMin: l.duracao_min,
    precoCentavos: l.preco_centavos,
    ativo: l.ativo,
    tipoPreco: l.tipo_preco,
    cobrarOnline: l.cobrar_online,
  };
}

/**
 * Por que o serviço não pode passar a cobrar ao reservar, ou `null` se pode. Confere, nesta ordem,
 * a conta do ambiente, o tipo de preço e o valor. A conta é lida sem trava: se ela cair logo depois,
 * o serviço fica igual ao que já cobrava quando ela caiu, e o link e a secretária recusam.
 */
async function recusaAoPassarACobrar(
  tx: Transacao,
  empresaId: EmpresaId,
  ambiente: AmbienteMp | null,
  tipoPreco: TipoPreco,
  precoCentavos: number,
): Promise<RecusaDeCobranca | null> {
  if (ambiente === null || !(await conexaoLigadaSemTrava(tx, empresaId, ambiente))) {
    return "sem_conta";
  }
  if (tipoPreco !== "fixo") {
    return "preco_nao_fixo";
  }
  if (precoCentavos <= 0) {
    return "preco_zero";
  }
  return null;
}

/** Violação do índice único de nome por empresa (corrida entre dois pedidos). */
function ehNomeRepetido(erro: unknown): boolean {
  const e = erro as { code?: unknown; constraint?: unknown } | null;
  return e?.code === "23505" && e.constraint === "servicos_empresa_nome_idx";
}

// ---------------------------------------------------------------------------------------------
// Empresa
// ---------------------------------------------------------------------------------------------

export async function lerEmpresa(empresaId: EmpresaId): Promise<DadosEmpresa | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ nome: string; endereco: string | null; fuso: string }>(
      "SELECT nome, endereco, fuso_horario AS fuso FROM public.empresas WHERE id = $1",
      [empresaId],
    );
    const l = rows[0];
    return l ? { nome: l.nome, endereco: l.endereco, fusoHorario: l.fuso } : null;
  });
}

/**
 * Atualiza nome, endereço e fuso. O fuso tem de estar na lista oferecida ou ser o que a empresa já
 * tem (uma empresa criada com outro fuso continua podendo salvar sem trocá-lo). Trocar o fuso com
 * agendamento ativo que ainda não terminou é recusado ("fuso_com_agendamentos"): os instantes
 * gravados continuam certos, mas o dia e o funcionamento mudariam de lugar.
 */
export async function salvarEmpresa(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: DadosEmpresa,
): Promise<"ok" | "fuso_invalido" | "inexistente" | "fuso_com_agendamentos"> {
  return comEmpresa(
    empresaId,
    async (tx) => {
      const { rows } = await tx.query<{ fuso: string }>(
        "SELECT fuso_horario AS fuso FROM public.empresas WHERE id = $1 FOR UPDATE",
        [empresaId],
      );
      const atual = rows[0]?.fuso;
      if (atual === undefined) {
        return "inexistente" as const;
      }
      if (dados.fusoHorario !== atual && !FUSOS.some((f) => f.valor === dados.fusoHorario)) {
        return "fuso_invalido" as const;
      }
      if (dados.fusoHorario !== atual) {
        // A empresa já está travada (FOR UPDATE), então nenhuma marcação nova entra no meio.
        const futuros = await tx.query(
          `SELECT 1 FROM public.agendamentos
            WHERE status IN ('proposto', 'confirmado') AND upper(periodo) > clock_timestamp()
            LIMIT 1`,
        );
        if (futuros.rowCount) {
          return "fuso_com_agendamentos" as const;
        }
      }
      await tx.query(
        "UPDATE public.empresas SET nome = $1, endereco = $2, fuso_horario = $3 WHERE id = $4",
        [dados.nome, dados.endereco, dados.fusoHorario, empresaId],
      );
      return "ok" as const;
    },
    { atorId },
  );
}

/** Antecedência mínima para marcar, em minutos (vale também no painel). null = empresa inexistente. */
export async function lerAntecedencia(empresaId: EmpresaId): Promise<number | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ antecedencia_min: number }>(
      "SELECT antecedencia_min FROM public.empresas WHERE id = $1",
      [empresaId],
    );
    return rows[0]?.antecedencia_min ?? null;
  });
}

/** Salva a antecedência mínima (inteiro de 0 a 10080 minutos). Repetir o mesmo valor não audita. */
export async function salvarAntecedencia(
  empresaId: EmpresaId,
  atorId: ContaId,
  minutos: number,
): Promise<"ok" | "invalido" | "inexistente"> {
  if (!antecedenciaValida(minutos)) {
    return "invalido";
  }
  return comEmpresa(
    empresaId,
    async (tx) => {
      const r = await tx.query("UPDATE public.empresas SET antecedencia_min = $1 WHERE id = $2", [
        minutos,
        empresaId,
      ]);
      return r.rowCount ? ("ok" as const) : ("inexistente" as const);
    },
    { atorId },
  );
}

// ---------------------------------------------------------------------------------------------
// Serviços (nunca apagados: só desativados)
// ---------------------------------------------------------------------------------------------

/** Ativos primeiro, por nome. */
export async function listarServicos(empresaId: EmpresaId): Promise<Servico[]> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaServico>(
      `SELECT ${COLUNAS_SERVICO} FROM public.servicos ORDER BY ativo DESC, lower(nome), id`,
    );
    return rows.map(paraServico);
  });
}

/** Serviço da empresa pelo id. Id de outra empresa não aparece (RLS): devolve null. */
export async function lerServico(empresaId: EmpresaId, id: string): Promise<Servico | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<LinhaServico>(
      `SELECT ${COLUNAS_SERVICO} FROM public.servicos WHERE id = $1`,
      [id],
    );
    const l = rows[0];
    return l ? paraServico(l) : null;
  });
}

/**
 * Serviços ativos que cobram ao reservar (`cobrar_online`). Desativado não conta: ninguém o marca
 * mais, então desligar a conta não deixa de cobrar nada que ainda seja oferecido.
 */
export async function contarServicosCobrandoOnline(empresaId: EmpresaId): Promise<number> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM public.servicos WHERE ativo AND cobrar_online",
    );
    return rows[0]?.n ?? 0;
  });
}

/**
 * Cria o serviço. Com `cobranca.cobrar`, o serviço nasce cobrando só se a conta do ambiente estiver
 * ligada e o preço for fixo e acima de zero; senão, nada é gravado e o motivo volta.
 */
export async function criarServico(
  empresaId: EmpresaId,
  atorId: ContaId,
  dados: DadosServico,
  cobranca?: PedidoDeCobranca,
): Promise<{ ok: true; id: string } | { ok: false; motivo: "nome_repetido" | RecusaDeCobranca }> {
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        if (cobranca?.cobrar === true) {
          // Serviço novo nasce com preço fixo (padrão da coluna).
          const recusa = await recusaAoPassarACobrar(
            tx,
            empresaId,
            cobranca.ambiente,
            "fixo",
            dados.precoCentavos,
          );
          if (recusa !== null) {
            return { ok: false, motivo: recusa } as const;
          }
        }
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.servicos
             (empresa_id, nome, descricao, duracao_min, preco_centavos, cobrar_online)
           VALUES ($1, $2, $3, $4, $5, $6::boolean)
           ON CONFLICT (empresa_id, lower(nome)) DO NOTHING
           RETURNING id`,
          [
            empresaId,
            dados.nome,
            dados.descricao,
            dados.duracaoMin,
            dados.precoCentavos,
            cobranca?.cobrar === true,
          ],
        );
        const id = rows[0]?.id;
        return id === undefined
          ? ({ ok: false, motivo: "nome_repetido" } as const)
          : ({ ok: true, id } as const);
      },
      { atorId },
    );
  } catch (erro) {
    if (ehNomeRepetido(erro)) {
      return { ok: false, motivo: "nome_repetido" };
    }
    throw erro;
  }
}

/**
 * Salva o serviço. A cobrança online só vale com preço fixo acima de zero: se este salvamento a
 * desliga (estava ligada e o preço vai a zero), devolve `ok_cobranca_desligada`, e a tela avisa.
 * Passar de desligada para ligada (com `cobranca.cobrar`) confere a conta, o tipo e o valor com a
 * linha já travada, e recusa com o motivo sem gravar nada. Quem já cobra não passa pela conta; quem
 * escolhe "Paga no local" (`cobrar: false`) não recebe o aviso de cobrança desligada.
 */
export async function alterarServico(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
  dados: DadosServico,
  cobranca?: PedidoDeCobranca,
): Promise<"ok" | "ok_cobranca_desligada" | "nao_encontrado" | "nome_repetido" | RecusaDeCobranca> {
  try {
    return await comEmpresa(
      empresaId,
      async (tx) => {
        const repetido = await tx.query(
          "SELECT 1 FROM public.servicos WHERE lower(nome) = lower($1) AND id <> $2",
          [dados.nome, id],
        );
        if (repetido.rowCount) {
          return "nome_repetido" as const;
        }
        // Lê antes de gravar, com a linha travada: é disso que sai o aviso de cobrança desligada e
        // a decisão de passar a cobrar (a conta é lida depois do lock, então vale o estado atual).
        const antes = await tx.query<{ cobrar_online: boolean; tipo_preco: TipoPreco }>(
          "SELECT cobrar_online, tipo_preco FROM public.servicos WHERE id = $1 FOR NO KEY UPDATE",
          [id],
        );
        const linhaAntes = antes.rows[0];
        if (linhaAntes === undefined) {
          return "nao_encontrado" as const;
        }
        if (!linhaAntes.cobrar_online && cobranca?.cobrar === true) {
          const recusa = await recusaAoPassarACobrar(
            tx,
            empresaId,
            cobranca.ambiente,
            linhaAntes.tipo_preco,
            dados.precoCentavos,
          );
          if (recusa !== null) {
            return recusa;
          }
        }
        const cobrarPedido = cobranca?.cobrar ?? linhaAntes.cobrar_online;
        const r = await tx.query<{ cobrar_online: boolean }>(
          `UPDATE public.servicos
              SET nome = $1, descricao = $2, duracao_min = $3, preco_centavos = $4,
                  cobrar_online = $6::boolean AND tipo_preco = 'fixo' AND $4 > 0
            WHERE id = $5
            RETURNING cobrar_online`,
          [dados.nome, dados.descricao, dados.duracaoMin, dados.precoCentavos, id, cobrarPedido],
        );
        const depois = r.rows[0];
        if (depois === undefined) {
          return "nao_encontrado" as const;
        }
        return linhaAntes.cobrar_online && !depois.cobrar_online && cobranca?.cobrar !== false
          ? ("ok_cobranca_desligada" as const)
          : ("ok" as const);
      },
      { atorId },
    );
  } catch (erro) {
    if (ehNomeRepetido(erro)) {
      return "nome_repetido";
    }
    throw erro;
  }
}

/** Desativa ou reativa. `false` = serviço não encontrado nesta empresa. Repetir não muda nada. */
export async function definirServicoAtivo(
  empresaId: EmpresaId,
  atorId: ContaId,
  id: string,
  ativo: boolean,
): Promise<boolean> {
  return comEmpresa(
    empresaId,
    async (tx) => {
      const r = await tx.query("UPDATE public.servicos SET ativo = $1 WHERE id = $2", [ativo, id]);
      return (r.rowCount ?? 0) > 0;
    },
    { atorId },
  );
}

// ---------------------------------------------------------------------------------------------
// Horários de funcionamento
// ---------------------------------------------------------------------------------------------

export async function lerHorarios(empresaId: EmpresaId): Promise<Semana> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ dia: number; inicio: string; fim: string }>(
      `SELECT dia_semana AS dia, to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
         FROM public.horarios_funcionamento ORDER BY dia_semana, inicio`,
    );
    const semana: Partial<Record<DiaSemana, Intervalo[]>> = {};
    for (const l of rows) {
      const dia = l.dia as DiaSemana;
      const doDia = semana[dia] ?? [];
      doDia.push({ inicio: l.inicio, fim: l.fim });
      semana[dia] = doDia;
    }
    return semana;
  });
}

/**
 * Substitui a semana inteira numa transação (apaga os intervalos de todos os dias e grava os
 * novos). Trava a linha da empresa antes, para dois salvamentos ao mesmo tempo não se misturarem.
 * Se nada mudou, não escreve (e a auditoria não ganha linhas à toa). Devolve se houve mudança.
 */
export async function substituirHorarios(
  empresaId: EmpresaId,
  atorId: ContaId,
  semana: Semana,
): Promise<boolean> {
  return comEmpresa(
    empresaId,
    async (tx) => {
      await tx.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR UPDATE", [empresaId]);
      const { rows: atuais } = await tx.query<{ dia: number; inicio: string; fim: string }>(
        `SELECT dia_semana AS dia, to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
           FROM public.horarios_funcionamento ORDER BY dia_semana, inicio`,
      );
      const novos: Array<{ dia: number; inicio: string; fim: string }> = [];
      for (const dia of [0, 1, 2, 3, 4, 5, 6] as const) {
        for (const i of semana[dia] ?? []) {
          novos.push({ dia, inicio: i.inicio, fim: i.fim });
        }
      }
      novos.sort(
        (a, b) => a.dia - b.dia || (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0),
      );
      if (JSON.stringify(atuais) === JSON.stringify(novos)) {
        return false;
      }
      await tx.query("DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1", [
        empresaId,
      ]);
      for (const n of novos) {
        await tx.query(
          `INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim)
           VALUES ($1, $2, $3, $4)`,
          [empresaId, n.dia, n.inicio, n.fim],
        );
      }
      return true;
    },
    { atorId },
  );
}
