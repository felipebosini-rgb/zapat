import { lerDia, lerTextoOpcional } from "../dominio/agenda.ts";
import { pct, soma } from "../dominio/dinheiro.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  CATEGORIAS_PADRAO,
  type CategoriaEscolhida,
  type CategoriaPadrao,
  DESCRICAO_LANCAMENTO_MAX,
  DIAS_PARA_TRAS,
  ehCategoriaPadrao,
  ehForma,
  ehTipo,
  empresaDoFinanceiro,
  FORMAS,
  type Forma,
  lerMes,
  type Solicitante,
  somarMeses,
  type Tipo,
  taxaDaForma,
  valorValido,
} from "../dominio/financeiro.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type CampoCifrado, type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { agendamentosDeTeste as agendamentosDeTestePadrao } from "./secretaria-painel.ts";

/**
 * Financeiro simples (fatia 2.5a): lançar, receber atendimento, pagar conta fixa e conta avulsa,
 * desfazer e as consultas (lista e balanço do mês, atendimentos de hoje). Sem rotas nem telas (2.5b).
 *
 * R15 no serviço: o banco não conhece o papel da conta, então TODA função pública recebe `quem`
 * (`Solicitante`) como primeiro argumento, a empresa vem SÓ dele, e a primeira linha é
 * `exigirAcesso`: funcionário, e administrador sem empresa em atuação, recebem
 * `ErroFinanceiro("sem_acesso")` ANTES de qualquer consulta ao banco ou ao cofre.
 *
 * Ordem de toda função que grava: acesso, validação pura, cifrador pelo cofre ANTES de
 * `comEmpresa` (nunca dentro: veja chaves.ts), a transação com a conta como ator, e a leitura
 * decifrada FORA dela. As recusas de negócio são resultados tipados; erro inesperado vira
 * `ErroFinanceiro("erro_interno")` com a causa só em `cause` (o DETAIL do PostgreSQL nunca vai
 * para a tela, e nenhum `.message` do banco é lido: só `code` e `constraint`).
 *
 * Dinheiro: centavos inteiros (R13); a taxa do cartão em pontos-base (`pct`, a mesma conta do
 * banco). Lançamento não se edita nem se apaga (R14): "desfazer" grava um estorno.
 */

/** Erro do financeiro: a mensagem é só o código; a causa, para o log, fica em `cause`. */
export class ErroFinanceiro extends Error {
  readonly codigo: "sem_acesso" | "dado_ilegivel" | "erro_interno";
  constructor(
    codigo: "sem_acesso" | "dado_ilegivel" | "erro_interno",
    opcoes?: { cause?: unknown },
  ) {
    super(codigo, opcoes);
    this.name = "ErroFinanceiro";
    this.codigo = codigo;
  }
}

/** R15: a empresa do financeiro de quem pede, ou `sem_acesso` (antes de qualquer consulta). */
export function exigirAcesso(quem: Solicitante): EmpresaId {
  const empresa = empresaDoFinanceiro(quem);
  if (empresa === null) {
    throw new ErroFinanceiro("sem_acesso");
  }
  return empresa;
}

export interface ErroPg {
  readonly code?: string;
  readonly constraint?: string;
}

/** Só `code` e `constraint` do erro do banco: a mensagem e o DETAIL nunca são lidos. */
export function lerErroPg(erro: unknown): ErroPg {
  if (typeof erro !== "object" || erro === null) {
    return {};
  }
  const e = erro as { code?: unknown; constraint?: unknown };
  return {
    ...(typeof e.code === "string" ? { code: e.code } : {}),
    ...(typeof e.constraint === "string" ? { constraint: e.constraint } : {}),
  };
}

/** Texto de um `bigint` do banco para número, com checagem de inteiro seguro. */
export function inteiroSeguro(texto: string): number {
  const n = Number(texto);
  if (!Number.isSafeInteger(n)) {
    throw new ErroFinanceiro("erro_interno", { cause: new RangeError("inteiro fora do seguro") });
  }
  return n;
}

export interface OpcoesBase {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

/** Peças comuns às duas fábricas (cofre, cifra e a transação com o ator). */
export function criarBaseFinanceiro({ comEmpresa, cofre }: OpcoesBase) {
  /** O cifrador da empresa. Chame ANTES de `comEmpresa`, nunca dentro. */
  async function cifradorDaEmpresa(empresa: EmpresaId): Promise<CifradorEmpresa> {
    try {
      return await cofre.daEmpresa(empresa);
    } catch (erro) {
      throw new ErroFinanceiro("erro_interno", { cause: erro });
    }
  }

  function cifrar(cifrador: CifradorEmpresa, campo: CampoCifrado, texto: string): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroFinanceiro("erro_interno", { cause: erro });
    }
  }

  /** Decifra FORA da transação; o que não decifra é `dado_ilegivel` (sem texto na mensagem). */
  function decifrar(cifrador: CifradorEmpresa, campo: CampoCifrado, valor: Buffer): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        throw new ErroFinanceiro("dado_ilegivel", { cause: erro });
      }
      throw new ErroFinanceiro("erro_interno", { cause: erro });
    }
  }

  /**
   * A transação da empresa com a conta como ator (auditoria e `autor_id`). `mapear` traduz as
   * recusas do banco (por `code` e `constraint`) em resultado tipado; o que sobrar vira
   * `erro_interno`.
   */
  async function naEmpresa<T>(
    empresa: EmpresaId,
    quem: Solicitante,
    fn: (tx: Transacao) => Promise<T>,
    mapear?: (erro: ErroPg) => T | undefined,
  ): Promise<T> {
    try {
      return await comEmpresa(empresa, fn, { atorId: quem.contaId });
    } catch (erro) {
      if (erro instanceof ErroFinanceiro) {
        throw erro;
      }
      const tipado = mapear?.(lerErroPg(erro));
      if (tipado !== undefined) {
        return tipado;
      }
      throw new ErroFinanceiro("erro_interno", { cause: erro });
    }
  }

  return { cifradorDaEmpresa, cifrar, decifrar, naEmpresa };
}

/** O "hoje" da empresa e a data aceita, lidos na mesma transação (relógio e fuso do banco). */
export interface DiaDaEmpresa {
  readonly hoje: string;
  /** A data pedida (ou o hoje, se não pediu) e se ela está dentro de hoje menos 366 dias até hoje. */
  readonly data: string;
  readonly dataOk: boolean;
}

export async function lerDiaDaEmpresa(
  tx: Transacao,
  empresa: EmpresaId,
  data: string | null,
): Promise<DiaDaEmpresa> {
  const { rows } = await tx.query<{ hoje: string; data: string; data_ok: boolean }>(
    `SELECT to_char(h.hoje, 'YYYY-MM-DD') AS hoje,
            to_char(coalesce($1::date, h.hoje), 'YYYY-MM-DD') AS data,
            ($1::date IS NULL OR $1::date BETWEEN h.hoje - ${DIAS_PARA_TRAS} AND h.hoje) AS data_ok
       FROM (SELECT (clock_timestamp() AT TIME ZONE e.fuso_horario)::date AS hoje
               FROM public.empresas e WHERE e.id = $2) h`,
    [data, empresa],
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new ErroFinanceiro("erro_interno", { cause: new Error("empresa_sem_linha") });
  }
  return { hoje: linha.hoje, data: linha.data, dataOk: linha.data_ok };
}

// ---------------------------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------------------------

export type MotivoLancar =
  | "valor"
  | "forma"
  | "categoria"
  | "data"
  | "descricao"
  | "nao_encontrado"
  | "ja_recebido"
  | "ja_pago"
  | "agendamento_nao_confirmado"
  | "agendamento_futuro"
  | "agendamento_de_teste"
  | "conta_cancelada"
  // Fatia 2.5b-1: limites do "Paguei" da conta fixa e do "Recebido".
  | "conta_desativada"
  | "conta_nao_comecou"
  | "mes_adiantado"
  | "antes_do_atendimento"
  // Chave do pedido (toque duplo em "Entrou/Saiu"): `pedido` não é um UUID; `ja_lancado` é o repetido.
  | "pedido"
  | "ja_lancado";

export interface TaxaGravada {
  readonly lancamentoId: string;
  readonly centavos: number;
  readonly bp: number;
}

export type ResultadoLancar =
  | { readonly ok: true; readonly lancamentoId: string; readonly taxa: TaxaGravada | null }
  | { readonly ok: false; readonly motivo: MotivoLancar };

export type MotivoDesfazer =
  | "nao_encontrado"
  | "ja_desfeito"
  | "e_um_desfazer"
  | "desfaca_a_entrada"
  // Acréscimo ao contrato do plano: o motivo (texto livre opcional) pode ser recusado.
  | "descricao";

export type ResultadoDesfazer =
  | { readonly ok: true; readonly estornoId: string; readonly taxaEstornoId: string | null }
  | { readonly ok: false; readonly motivo: MotivoDesfazer };

export interface DadosLancar {
  readonly tipo: Tipo;
  readonly valorCentavos: number;
  readonly forma: Forma;
  readonly categoria: CategoriaEscolhida;
  /** "AAAA-MM-DD" no calendário da empresa; padrão: hoje. De hoje menos 366 dias até hoje. */
  readonly data?: string;
  readonly descricao?: string | null;
  /**
   * Chave do pedido: um UUID gerado pelo servidor ao abrir o formulário e devolvido com ele. O banco
   * recusa o segundo lançamento com o mesmo número na empresa (`ja_lancado`), então o toque duplo
   * grava uma vez só, até com pedidos simultâneos. Opcional: sem ele, não há proteção. Não UUID: `pedido`.
   */
  readonly pedido?: string;
}

export interface DadosReceberAtendimento {
  readonly agendamentoId: string;
  readonly forma: Forma;
  /** Padrão: o preço do agendamento. */
  readonly valorCentavos?: number;
  readonly data?: string;
}

export interface DadosPagarContaFixa {
  readonly contaFixaId: string;
  /** "AAAA-MM" da conta; padrão: o mês corrente da empresa. */
  readonly mes?: string;
  readonly valorCentavos: number;
  readonly forma: Forma;
  readonly data?: string;
}

export interface DadosPagarContaAvulsa {
  readonly contaId: string;
  readonly forma: Forma;
  /** Padrão: o valor previsto da conta. */
  readonly valorCentavos?: number;
  readonly data?: string;
}

export type EstadoDoLancamento = "normal" | "desfeito" | "desfazer";

/** Categoria como se mostra: `chave` é a chave da pronta ou o id da criada pelo dono. */
export interface CategoriaLida {
  readonly chave: string;
  readonly rotulo: string;
}

export interface LancamentoLido {
  readonly id: string;
  readonly tipo: Tipo;
  readonly valorCentavos: number;
  /** "AAAA-MM-DD", o dia local em que o dinheiro entrou ou saiu. */
  readonly data: string;
  readonly forma: Forma;
  readonly categoria: CategoriaLida;
  readonly descricao: string | null;
  readonly origem: string;
  /** "desfeito": o original que ganhou um estorno; "desfazer": a própria linha de estorno. */
  readonly estado: EstadoDoLancamento;
  readonly estornoDe: string | null;
  readonly agendamentoId: string | null;
  readonly contaFixaId: string | null;
  readonly referenciaMes: string | null;
  readonly contaAvulsaId: string | null;
  readonly taxaDe: string | null;
  readonly taxaBp: number | null;
  readonly autorId: string;
  readonly criadoEm: Date;
}

export interface FixaPaga {
  readonly contaFixaId: string;
  readonly nome: string;
  readonly vencimentoDia: number;
  readonly valorAproximadoCentavos: number | null;
  readonly pagamentoId: string;
  readonly pagoCentavos: number;
  /** "AAAA-MM-DD": o dia em que o dinheiro saiu (pode ser do mês seguinte ao da conta). */
  readonly pagoEm: string;
}

export interface FixaPorPagar {
  readonly contaFixaId: string;
  readonly nome: string;
  readonly vencimentoDia: number;
  readonly valorAproximadoCentavos: number | null;
}

export interface ContaAvulsaAberta {
  readonly id: string;
  readonly descricao: string;
  readonly categoria: CategoriaLida;
  readonly valorCentavos: number;
  readonly vencimento: string;
  readonly atrasada: boolean;
}

export interface ResumoDoMes {
  readonly entrouCentavos: number;
  readonly saiuCentavos: number;
  readonly sobrouCentavos: number;
  readonly retiradaCentavos: number;
  readonly ficouCentavos: number;
}

export interface BalancoDoMes extends ResumoDoMes {
  /** "AAAA-MM". */
  readonly mes: string;
  readonly entrouPorForma: Readonly<Record<Forma, number>>;
  /** Do maior para o menor, sem a retirada do dono e sem categoria zerada. */
  readonly saiuPorCategoria: readonly { chave: string; rotulo: string; centavos: number }[];
  readonly fixas: {
    readonly pagas: readonly FixaPaga[];
    readonly porPagar: readonly FixaPorPagar[];
  };
  readonly contasParaPagar: readonly ContaAvulsaAberta[];
  readonly mesAnterior: ResumoDoMes;
}

export interface AtendimentoDoDia {
  readonly agendamentoId: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly profissionalNome: string;
  readonly servicoNome: string;
  readonly clienteNome: string;
  readonly precoCentavos: number;
  /** Veio do simulador da secretária: aparece com o selo "teste" e não pode ser recebido. */
  readonly teste: boolean;
  readonly recebido: {
    readonly lancamentoId: string;
    readonly centavos: number;
    readonly forma: Forma;
  } | null;
}

export interface Financeiro {
  lancar(quem: Solicitante, dados: DadosLancar): Promise<ResultadoLancar>;
  receberAtendimento(quem: Solicitante, dados: DadosReceberAtendimento): Promise<ResultadoLancar>;
  pagarContaFixa(quem: Solicitante, dados: DadosPagarContaFixa): Promise<ResultadoLancar>;
  pagarContaAvulsa(quem: Solicitante, dados: DadosPagarContaAvulsa): Promise<ResultadoLancar>;
  desfazer(
    quem: Solicitante,
    lancamentoId: string,
    motivo?: string | null,
  ): Promise<ResultadoDesfazer>;
  /** Os lançamentos do mês ("AAAA-MM"; padrão: o mês corrente da empresa), os mais novos primeiro. */
  lancamentosDoMes(quem: Solicitante, mes?: string): Promise<LancamentoLido[]>;
  balancoDoMes(quem: Solicitante, mes?: string): Promise<BalancoDoMes>;
  /** Os atendimentos confirmados que começam no dia ("AAAA-MM-DD"; padrão: hoje) no fuso da empresa. */
  atendimentosDoDia(quem: Solicitante, dia?: string): Promise<AtendimentoDoDia[]>;
}

export interface OpcoesFinanceiro extends OpcoesBase {
  /** Dos ids dados, os agendamentos que nasceram no simulador da secretária (`secretaria-painel.ts`). */
  readonly agendamentosDeTeste: (
    empresaId: EmpresaId,
    ids: readonly string[],
  ) => Promise<Set<string>>;
}

// ---------------------------------------------------------------------------------------------
// Validações puras
// ---------------------------------------------------------------------------------------------

type CategoriaLidaDaEntrada =
  | { readonly padrao: CategoriaPadrao; readonly id?: undefined }
  | { readonly id: string; readonly padrao?: undefined };

/** A categoria escolhida, validada contra o tipo. A criada pelo dono é conferida no banco (ativa, do tipo). */
function lerCategoriaEscolhida(valor: unknown, tipo: Tipo): CategoriaLidaDaEntrada | null {
  if (typeof valor !== "object" || valor === null) {
    return null;
  }
  const v = valor as { padrao?: unknown; id?: unknown };
  const tem = (v.padrao !== undefined ? 1 : 0) + (v.id !== undefined ? 1 : 0);
  if (tem !== 1) {
    return null;
  }
  if (v.padrao !== undefined) {
    return ehCategoriaPadrao(v.padrao) && CATEGORIAS_PADRAO[v.padrao].tipo === tipo
      ? { padrao: v.padrao }
      : null;
  }
  const id = lerUuid(v.id);
  return id === null ? null : { id };
}

function rotuloDaPadrao(chave: string | null): string {
  return chave !== null && ehCategoriaPadrao(chave)
    ? CATEGORIAS_PADRAO[chave].rotulo
    : (chave ?? "");
}

const MOTIVOS_ESTORNO: Readonly<Record<string, MotivoDesfazer>> = {
  lancamentos_estorno_de_key: "ja_desfeito",
  lancamentos_estorno_de_original: "e_um_desfazer",
  lancamentos_taxa_com_a_entrada: "desfaca_a_entrada",
  lancamentos_estorno_de_fk: "nao_encontrado",
};

/** Origem do lançamento que está sendo gravado: decide o motivo de "já existe um ativo". */
type OrigemDaGravacao = "manual" | "atendimento" | "conta_fixa" | "conta_avulsa";

function mapearLancar(origem: OrigemDaGravacao) {
  return (e: ErroPg): ResultadoLancar | undefined => {
    switch (e.constraint) {
      case "lancamentos_vinculo_ativo":
        return { ok: false, motivo: origem === "atendimento" ? "ja_recebido" : "ja_pago" };
      case "lancamentos_atendimento_vez_key":
        return { ok: false, motivo: "ja_recebido" };
      case "lancamentos_conta_fixa_vez_key":
      case "lancamentos_conta_avulsa_vez_key":
        return { ok: false, motivo: "ja_pago" };
      case "lancamentos_conta_indisponivel":
        return { ok: false, motivo: "conta_cancelada" };
      case "lancamentos_pedido_key":
        return { ok: false, motivo: "ja_lancado" };
      case "lancamentos_categoria_fk":
        return { ok: false, motivo: "categoria" };
      case "lancamentos_agendamento_fk":
      case "lancamentos_conta_fixa_fk":
      case "lancamentos_conta_avulsa_fk":
        return { ok: false, motivo: "nao_encontrado" };
      default:
        return undefined;
    }
  };
}

const recusa = (motivo: MotivoLancar): ResultadoLancar => ({ ok: false, motivo });

// ---------------------------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------------------------

interface LinhaBalanco {
  mes: string;
  tipo: Tipo;
  forma: Forma;
  categoria_padrao: string | null;
  categoria_id: string | null;
  centavos: string;
}

const COLUNAS_LANCAMENTO = `l.id, l.tipo, l.valor_centavos, to_char(l.data, 'YYYY-MM-DD') AS data,
  l.forma, l.categoria_padrao, l.categoria_id, cf.nome AS categoria_nome, l.descricao, l.origem,
  l.estorno_de, l.agendamento_id, l.conta_fixa_id,
  to_char(l.referencia_mes, 'YYYY-MM-DD') AS referencia_mes, l.conta_avulsa_id, l.taxa_de,
  l.taxa_bp, l.autor_id, l.criado_em,
  CASE WHEN l.estorno_de IS NOT NULL THEN 'desfazer'
       WHEN EXISTS (SELECT 1 FROM public.lancamentos e
                     WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id) THEN 'desfeito'
       ELSE 'normal' END AS estado`;

interface LinhaLancamento {
  id: string;
  tipo: Tipo;
  valor_centavos: number;
  data: string;
  forma: Forma;
  categoria_padrao: string | null;
  categoria_id: string | null;
  categoria_nome: string | null;
  descricao: Buffer | null;
  origem: string;
  estorno_de: string | null;
  agendamento_id: string | null;
  conta_fixa_id: string | null;
  referencia_mes: string | null;
  conta_avulsa_id: string | null;
  taxa_de: string | null;
  taxa_bp: number | null;
  autor_id: string;
  criado_em: Date;
  estado: EstadoDoLancamento;
}

export const ATIVO_SEM_ESTORNO = `l.estorno_de IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.lancamentos e
                   WHERE e.empresa_id = l.empresa_id AND e.estorno_de = l.id)`;

export function criarFinanceiro(opcoes: OpcoesFinanceiro): Financeiro {
  const { cifradorDaEmpresa, cifrar, decifrar, naEmpresa } = criarBaseFinanceiro(opcoes);
  /** O selo "teste" vem de outro serviço: falha dele vira `erro_interno` do financeiro. */
  async function agendamentosDeTeste(
    empresa: EmpresaId,
    ids: readonly string[],
  ): Promise<ReadonlySet<string>> {
    try {
      return await opcoes.agendamentosDeTeste(empresa, ids);
    } catch (erro) {
      throw new ErroFinanceiro("erro_interno", { cause: erro });
    }
  }

  /** O mês pedido ("AAAA-MM", validado) ou o corrente da empresa, como "AAAA-MM-01". */
  async function resolverMes(
    tx: Transacao,
    empresa: EmpresaId,
    mesIni: string | null,
  ): Promise<string> {
    const { rows } = await tx.query<{ ini: string }>(
      `SELECT to_char(coalesce($1::date,
                date_trunc('month', clock_timestamp() AT TIME ZONE e.fuso_horario)::date),
              'YYYY-MM-DD') AS ini
         FROM public.empresas e WHERE e.id = $2`,
      [mesIni, empresa],
    );
    const ini = rows[0]?.ini;
    if (ini === undefined) {
      throw new ErroFinanceiro("erro_interno", { cause: new Error("empresa_sem_linha") });
    }
    return ini;
  }

  function lerMesOuFalhar(mes: string | undefined): string | null {
    if (mes === undefined) {
      return null;
    }
    const ini = lerMes(mes);
    if (ini === null) {
      throw new RangeError('mes deve ser "AAAA-MM"');
    }
    return ini;
  }

  /** Confere (no banco) que a categoria criada pelo dono existe, está ativa e é do tipo. */
  async function categoriaDoDonoValida(
    tx: Transacao,
    empresa: EmpresaId,
    id: string,
    tipo: Tipo,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ tipo: string; ativa: boolean }>(
      "SELECT tipo, ativa FROM public.categorias_financeiras WHERE empresa_id = $1 AND id = $2",
      [empresa, id],
    );
    const linha = rows[0];
    return linha?.ativa === true && linha.tipo === tipo;
  }

  /** A taxa do cartão, na mesma transação da entrada. Sem taxa, taxa zero ou taxa que arredonda a 0: nada. */
  async function gravarTaxa(
    tx: Transacao,
    empresa: EmpresaId,
    entrada: { id: string; valor: number; forma: Forma; data: string },
  ): Promise<TaxaGravada | null> {
    if (entrada.forma !== "cartao_debito" && entrada.forma !== "cartao_credito") {
      return null;
    }
    const { rows } = await tx.query<{ debito: number | null; credito: number | null }>(
      `SELECT taxa_debito_bp AS debito, taxa_credito_bp AS credito
         FROM public.financeiro_config WHERE empresa_id = $1`,
      [empresa],
    );
    const linha = rows[0];
    const bp = taxaDaForma(
      linha === undefined ? null : { debitoBp: linha.debito, creditoBp: linha.credito },
      entrada.forma,
    );
    if (bp === null || bp <= 0) {
      return null;
    }
    const centavos = pct(entrada.valor, bp);
    if (centavos <= 0) {
      return null;
    }
    const gravada = await tx.query<{ id: string }>(
      `INSERT INTO public.lancamentos
         (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, origem, taxa_de, taxa_bp)
       VALUES ($1, 'saiu', $2, $3::date, $4, 'taxa_cartao', 'taxa_cartao', $5, $6)
       RETURNING id`,
      [empresa, centavos, entrada.data, entrada.forma, entrada.id, bp],
    );
    return { lancamentoId: gravada.rows[0]?.id ?? "", centavos, bp };
  }

  /** Valida a data opcional (só o formato; o intervalo é conferido no banco, com o "hoje" da empresa). */
  function lerDataOpcional(data: string | undefined | null): string | null | undefined {
    if (data === undefined || data === null) {
      return null;
    }
    return lerDia(data) ?? undefined;
  }

  return {
    async lancar(quem, d) {
      const empresa = exigirAcesso(quem);
      if (!ehTipo(d.tipo)) {
        return recusa("categoria");
      }
      if (!valorValido(d.valorCentavos)) {
        return recusa("valor");
      }
      if (!ehForma(d.forma)) {
        return recusa("forma");
      }
      const categoria = lerCategoriaEscolhida(d.categoria, d.tipo);
      if (categoria === null) {
        return recusa("categoria");
      }
      const data = lerDataOpcional(d.data);
      if (data === undefined) {
        return recusa("data");
      }
      const descricao = lerTextoOpcional(d.descricao, DESCRICAO_LANCAMENTO_MAX);
      if (descricao === undefined) {
        return recusa("descricao");
      }
      const pedido = d.pedido === undefined ? null : lerUuid(d.pedido);
      if (d.pedido !== undefined && pedido === null) {
        return recusa("pedido");
      }
      const cifrado =
        descricao === null
          ? null
          : cifrar(await cifradorDaEmpresa(empresa), "lancamentos.descricao", descricao);

      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoLancar> => {
          const dia = await lerDiaDaEmpresa(tx, empresa, data);
          if (!dia.dataOk) {
            return recusa("data");
          }
          if (
            categoria.id !== undefined &&
            !(await categoriaDoDonoValida(tx, empresa, categoria.id, d.tipo))
          ) {
            return recusa("categoria");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.lancamentos
               (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, categoria_id,
                descricao, origem, pedido)
             VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, 'manual', $9)
             RETURNING id`,
            [
              empresa,
              d.tipo,
              d.valorCentavos,
              dia.data,
              d.forma,
              categoria.padrao ?? null,
              categoria.id ?? null,
              cifrado,
              pedido,
            ],
          );
          const lancamentoId = rows[0]?.id ?? "";
          const taxa =
            d.tipo === "entrou"
              ? await gravarTaxa(tx, empresa, {
                  id: lancamentoId,
                  valor: d.valorCentavos,
                  forma: d.forma,
                  data: dia.data,
                })
              : null;
          return { ok: true, lancamentoId, taxa };
        },
        mapearLancar("manual"),
      );
    },

    async receberAtendimento(quem, d) {
      const empresa = exigirAcesso(quem);
      const agendamentoId = lerUuid(d.agendamentoId);
      if (agendamentoId === null) {
        return recusa("nao_encontrado");
      }
      if (!ehForma(d.forma)) {
        return recusa("forma");
      }
      if (d.valorCentavos !== undefined && !valorValido(d.valorCentavos)) {
        return recusa("valor");
      }
      const data = lerDataOpcional(d.data);
      if (data === undefined) {
        return recusa("data");
      }
      // Dinheiro de teste não é real. A pergunta usa a própria transação, então vem antes (e fora)
      // da gravação; "não existe" também sai daqui sem estar na lista de teste.
      if ((await agendamentosDeTeste(empresa, [agendamentoId])).has(agendamentoId)) {
        return recusa("agendamento_de_teste");
      }
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoLancar> => {
          const achado = await tx.query<{
            status: string;
            preco_centavos: number;
            futuro: boolean;
            dia_atendimento: string;
          }>(
            `SELECT a.status, a.preco_centavos,
                    ((lower(a.periodo) AT TIME ZONE e.fuso_horario)::date
                       > (clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS futuro,
                    to_char((lower(a.periodo) AT TIME ZONE e.fuso_horario)::date, 'YYYY-MM-DD')
                      AS dia_atendimento
               FROM public.agendamentos a JOIN public.empresas e ON e.id = a.empresa_id
              WHERE a.empresa_id = $1 AND a.id = $2`,
            [empresa, agendamentoId],
          );
          const ag = achado.rows[0];
          if (ag === undefined) {
            return recusa("nao_encontrado");
          }
          if (ag.status !== "confirmado") {
            return recusa("agendamento_nao_confirmado");
          }
          if (ag.futuro) {
            return recusa("agendamento_futuro");
          }
          const valor = d.valorCentavos ?? ag.preco_centavos;
          if (!valorValido(valor)) {
            return recusa("valor");
          }
          const dia = await lerDiaDaEmpresa(tx, empresa, data);
          if (!dia.dataOk) {
            return recusa("data");
          }
          // O dinheiro não entra antes do atendimento (comparação de texto "AAAA-MM-DD", segura).
          // Sem data, `dia.data` é hoje, e um atendimento que não é futuro já é de hoje ou antes.
          if (dia.data < ag.dia_atendimento) {
            return recusa("antes_do_atendimento");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.lancamentos
               (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, origem,
                agendamento_id)
             VALUES ($1, 'entrou', $2, $3::date, $4, 'atendimentos', 'atendimento', $5)
             RETURNING id`,
            [empresa, valor, dia.data, d.forma, agendamentoId],
          );
          const lancamentoId = rows[0]?.id ?? "";
          const taxa = await gravarTaxa(tx, empresa, {
            id: lancamentoId,
            valor,
            forma: d.forma,
            data: dia.data,
          });
          return { ok: true, lancamentoId, taxa };
        },
        mapearLancar("atendimento"),
      );
    },

    async pagarContaFixa(quem, d) {
      const empresa = exigirAcesso(quem);
      const contaFixaId = lerUuid(d.contaFixaId);
      if (contaFixaId === null) {
        return recusa("nao_encontrado");
      }
      if (!valorValido(d.valorCentavos)) {
        return recusa("valor");
      }
      if (!ehForma(d.forma)) {
        return recusa("forma");
      }
      const mes = d.mes === undefined ? null : lerMes(d.mes);
      if (d.mes !== undefined && mes === null) {
        return recusa("data");
      }
      const data = lerDataOpcional(d.data);
      if (data === undefined) {
        return recusa("data");
      }
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoLancar> => {
          // FOR SHARE: se "parar de cobrar" está em andamento, o pagamento espera e relê a linha já
          // desativada; se o pagamento trava primeiro, desativar espera. Dois pagamentos ao mesmo
          // tempo seguem compatíveis (trava compartilhada): quem decide é o índice da `vez`.
          const molde = await tx.query<{
            categoria_padrao: string | null;
            categoria_id: string | null;
            ativa: boolean;
            inicio_mes: string;
          }>(
            `SELECT categoria_padrao, categoria_id, ativa,
                    to_char(inicio_mes, 'YYYY-MM-DD') AS inicio_mes
               FROM public.contas_fixas WHERE empresa_id = $1 AND id = $2
                FOR SHARE`,
            [empresa, contaFixaId],
          );
          const m = molde.rows[0];
          if (m === undefined) {
            return recusa("nao_encontrado");
          }
          if (!m.ativa) {
            return recusa("conta_desativada");
          }
          const dia = await lerDiaDaEmpresa(tx, empresa, data);
          if (!dia.dataOk) {
            return recusa("data");
          }
          // "Mês atual" no fuso da empresa, lido do banco na mesma transação (nunca `new Date()`).
          const atual = `${dia.hoje.slice(0, 7)}-01`;
          const referencia = mes ?? atual;
          if (referencia < m.inicio_mes) {
            return recusa("conta_nao_comecou");
          }
          if (referencia > somarMeses(atual, 1)) {
            return recusa("mes_adiantado");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.lancamentos
               (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, categoria_id,
                origem, conta_fixa_id, referencia_mes)
             VALUES ($1, 'saiu', $2, $3::date, $4, $5, $6, 'conta_fixa', $7, $8::date)
             RETURNING id`,
            [
              empresa,
              d.valorCentavos,
              dia.data,
              d.forma,
              m.categoria_padrao,
              m.categoria_id,
              contaFixaId,
              referencia,
            ],
          );
          return { ok: true, lancamentoId: rows[0]?.id ?? "", taxa: null };
        },
        mapearLancar("conta_fixa"),
      );
    },

    async pagarContaAvulsa(quem, d) {
      const empresa = exigirAcesso(quem);
      const contaId = lerUuid(d.contaId);
      if (contaId === null) {
        return recusa("nao_encontrado");
      }
      if (!ehForma(d.forma)) {
        return recusa("forma");
      }
      if (d.valorCentavos !== undefined && !valorValido(d.valorCentavos)) {
        return recusa("valor");
      }
      const data = lerDataOpcional(d.data);
      if (data === undefined) {
        return recusa("data");
      }
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoLancar> => {
          const conta = await tx.query<{
            valor_centavos: number;
            categoria_padrao: string | null;
            categoria_id: string | null;
            cancelada: boolean;
          }>(
            `SELECT valor_centavos, categoria_padrao, categoria_id,
                    cancelada_em IS NOT NULL AS cancelada
               FROM public.contas_avulsas WHERE empresa_id = $1 AND id = $2`,
            [empresa, contaId],
          );
          const c = conta.rows[0];
          if (c === undefined) {
            return recusa("nao_encontrado");
          }
          if (c.cancelada) {
            return recusa("conta_cancelada");
          }
          const dia = await lerDiaDaEmpresa(tx, empresa, data);
          if (!dia.dataOk) {
            return recusa("data");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.lancamentos
               (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, categoria_id,
                origem, conta_avulsa_id)
             VALUES ($1, 'saiu', $2, $3::date, $4, $5, $6, 'conta_avulsa', $7)
             RETURNING id`,
            [
              empresa,
              d.valorCentavos ?? c.valor_centavos,
              dia.data,
              d.forma,
              c.categoria_padrao,
              c.categoria_id,
              contaId,
            ],
          );
          return { ok: true, lancamentoId: rows[0]?.id ?? "", taxa: null };
        },
        mapearLancar("conta_avulsa"),
      );
    },

    async desfazer(quem, lancamentoId, motivo) {
      const empresa = exigirAcesso(quem);
      const id = lerUuid(lancamentoId);
      if (id === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      const texto = lerTextoOpcional(motivo, DESCRICAO_LANCAMENTO_MAX);
      if (texto === undefined) {
        return { ok: false, motivo: "descricao" };
      }
      const cifrado =
        texto === null
          ? null
          : cifrar(await cifradorDaEmpresa(empresa), "lancamentos.descricao", texto);
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoDesfazer> => {
          // O banco copia tudo do original (tipo, valor, data, forma, categoria, vínculos, vez);
          // daqui só vão o original e o motivo.
          const estorno = await tx.query<{ id: string }>(
            `INSERT INTO public.lancamentos (empresa_id, estorno_de, descricao)
             VALUES ($1, $2, $3) RETURNING id`,
            [empresa, id, cifrado],
          );
          const taxa = await tx.query<{ id: string }>(
            `SELECT x.id FROM public.lancamentos x
               JOIN public.lancamentos t ON t.empresa_id = x.empresa_id AND t.id = x.estorno_de
              WHERE x.empresa_id = $1 AND t.origem = 'taxa_cartao' AND t.taxa_de = $2`,
            [empresa, id],
          );
          return {
            ok: true,
            estornoId: estorno.rows[0]?.id ?? "",
            taxaEstornoId: taxa.rows[0]?.id ?? null,
          };
        },
        (e) => {
          const motivoDoBanco =
            e.constraint === undefined ? undefined : MOTIVOS_ESTORNO[e.constraint];
          return motivoDoBanco === undefined ? undefined : { ok: false, motivo: motivoDoBanco };
        },
      );
    },

    async lancamentosDoMes(quem, mes) {
      const empresa = exigirAcesso(quem);
      const mesIni = lerMesOuFalhar(mes);
      const cifrador = await cifradorDaEmpresa(empresa);
      const linhas = await naEmpresa(empresa, quem, async (tx) => {
        const ini = await resolverMes(tx, empresa, mesIni);
        const { rows } = await tx.query<LinhaLancamento>(
          `SELECT ${COLUNAS_LANCAMENTO}
             FROM public.lancamentos l
             LEFT JOIN public.categorias_financeiras cf
                    ON cf.empresa_id = l.empresa_id AND cf.id = l.categoria_id
            WHERE l.empresa_id = $2 AND l.data >= $1::date
              AND l.data < ($1::date + interval '1 month')::date
            ORDER BY l.data DESC, l.id DESC`,
          [ini, empresa],
        );
        return rows;
      });
      // Decifra FORA da transação: uma linha ilegível não derruba nem destrói a conexão.
      return linhas.map(
        (l): LancamentoLido => ({
          id: l.id,
          tipo: l.tipo,
          valorCentavos: l.valor_centavos,
          data: l.data,
          forma: l.forma,
          categoria:
            l.categoria_id !== null
              ? { chave: l.categoria_id, rotulo: l.categoria_nome ?? "" }
              : { chave: l.categoria_padrao ?? "", rotulo: rotuloDaPadrao(l.categoria_padrao) },
          descricao:
            l.descricao === null ? null : decifrar(cifrador, "lancamentos.descricao", l.descricao),
          origem: l.origem,
          estado: l.estado,
          estornoDe: l.estorno_de,
          agendamentoId: l.agendamento_id,
          contaFixaId: l.conta_fixa_id,
          referenciaMes: l.referencia_mes,
          contaAvulsaId: l.conta_avulsa_id,
          taxaDe: l.taxa_de,
          taxaBp: l.taxa_bp,
          autorId: l.autor_id,
          criadoEm: l.criado_em,
        }),
      );
    },

    async balancoDoMes(quem, mes) {
      const empresa = exigirAcesso(quem);
      const mesIni = lerMesOuFalhar(mes);
      const cifrador = await cifradorDaEmpresa(empresa);
      const lido = await naEmpresa(empresa, quem, async (tx) => {
        const ini = await resolverMes(tx, empresa, mesIni);
        // Uma consulta, num só retrato do banco, agrupa o mês e o anterior. O estorno entra com o
        // sinal trocado NO MESMO grupo do original (mesmo tipo, forma e categoria): original e
        // estorno somam zero em todo recorte.
        const grupos = await tx.query<LinhaBalanco>(
          `WITH l AS (
             SELECT to_char(date_trunc('month', l.data), 'YYYY-MM-DD') AS mes, l.tipo, l.forma,
                    l.categoria_padrao, l.categoria_id,
                    CASE WHEN l.estorno_de IS NULL THEN l.valor_centavos ELSE -l.valor_centavos END AS v
               FROM public.lancamentos l
              WHERE l.empresa_id = $2
                AND l.data >= ($1::date - interval '1 month')::date
                AND l.data <  ($1::date + interval '1 month')::date)
           SELECT mes, tipo, forma, categoria_padrao, categoria_id, sum(v)::bigint::text AS centavos
             FROM l GROUP BY 1, 2, 3, 4, 5`,
          [ini, empresa],
        );
        const nomes = await tx.query<{ id: string; nome: string }>(
          "SELECT id, nome FROM public.categorias_financeiras WHERE empresa_id = $1",
          [empresa],
        );
        const fixas = await tx.query<{
          id: string;
          nome: string;
          valor_aproximado_centavos: number | null;
          dia: number;
          pagamento_id: string | null;
          pago_centavos: number | null;
          pago_em: string | null;
        }>(
          `SELECT cf.id, cf.nome, cf.valor_aproximado_centavos,
                  least(cf.dia_vencimento,
                        extract(day FROM ($1::date + interval '1 month - 1 day'))::int) AS dia,
                  p.id AS pagamento_id, p.valor_centavos AS pago_centavos,
                  to_char(p.data, 'YYYY-MM-DD') AS pago_em
             FROM public.contas_fixas cf
             LEFT JOIN LATERAL (
               SELECT l.id, l.valor_centavos, l.data FROM public.lancamentos l
                WHERE l.empresa_id = cf.empresa_id AND l.origem = 'conta_fixa'
                  AND l.conta_fixa_id = cf.id AND l.referencia_mes = $1::date
                  AND ${ATIVO_SEM_ESTORNO}) p ON true
            WHERE cf.empresa_id = $2
              AND ((cf.ativa AND cf.inicio_mes <= $1::date) OR p.id IS NOT NULL)
            ORDER BY dia, cf.nome`,
          [ini, empresa],
        );
        const avulsas = await tx.query<{
          id: string;
          descricao: Buffer;
          valor_centavos: number;
          vencimento: string;
          categoria_padrao: string | null;
          categoria_id: string | null;
          categoria_nome: string | null;
          atrasada: boolean;
        }>(
          `SELECT c.id, c.descricao, c.valor_centavos, to_char(c.vencimento, 'YYYY-MM-DD') AS vencimento,
                  c.categoria_padrao, c.categoria_id, cf.nome AS categoria_nome,
                  (c.vencimento < (clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS atrasada
             FROM public.contas_avulsas c
             JOIN public.empresas e ON e.id = c.empresa_id
             LEFT JOIN public.categorias_financeiras cf
                    ON cf.empresa_id = c.empresa_id AND cf.id = c.categoria_id
            WHERE c.empresa_id = $2 AND c.cancelada_em IS NULL
              AND c.vencimento < ($1::date + interval '1 month')::date
              AND NOT EXISTS (
                SELECT 1 FROM public.lancamentos l
                 WHERE l.empresa_id = c.empresa_id AND l.origem = 'conta_avulsa'
                   AND l.conta_avulsa_id = c.id AND ${ATIVO_SEM_ESTORNO})
            ORDER BY c.vencimento, c.id`,
          [ini, empresa],
        );
        return {
          ini,
          grupos: grupos.rows,
          nomes: nomes.rows,
          fixas: fixas.rows,
          avulsas: avulsas.rows,
        };
      });

      // Tudo daqui para baixo roda fora da transação.
      const nomeDa = new Map(lido.nomes.map((n) => [n.id, n.nome]));
      const partes = lido.grupos.map((g) => ({ ...g, valor: inteiroSeguro(g.centavos) }));
      const anterior = anteriorDe(lido.ini);

      const resumir = (mesDoGrupo: string): ResumoDoMes => {
        const doMes = partes.filter((g) => g.mes === mesDoGrupo);
        const entrou = soma(doMes.filter((g) => g.tipo === "entrou").map((g) => g.valor));
        const saidas = doMes.filter((g) => g.tipo === "saiu");
        const retirada = soma(
          saidas.filter((g) => g.categoria_padrao === "retirada_dono").map((g) => g.valor),
        );
        const saiu = soma(
          saidas.filter((g) => g.categoria_padrao !== "retirada_dono").map((g) => g.valor),
        );
        return {
          entrouCentavos: entrou,
          saiuCentavos: saiu,
          sobrouCentavos: entrou - saiu,
          retiradaCentavos: retirada,
          ficouCentavos: entrou - saiu - retirada,
        };
      };

      const doMes = partes.filter((g) => g.mes === lido.ini);
      const entrouPorForma = Object.fromEntries(FORMAS.map((f) => [f, 0])) as Record<Forma, number>;
      for (const forma of FORMAS) {
        entrouPorForma[forma] = soma(
          doMes.filter((g) => g.tipo === "entrou" && g.forma === forma).map((g) => g.valor),
        );
      }
      const porCategoria = new Map<string, { rotulo: string; valores: number[] }>();
      for (const g of doMes) {
        if (g.tipo !== "saiu" || g.categoria_padrao === "retirada_dono") {
          continue;
        }
        const chave = g.categoria_id ?? g.categoria_padrao ?? "";
        const rotulo =
          g.categoria_id !== null
            ? (nomeDa.get(g.categoria_id) ?? "")
            : rotuloDaPadrao(g.categoria_padrao);
        const atual = porCategoria.get(chave) ?? { rotulo, valores: [] };
        atual.valores.push(g.valor);
        porCategoria.set(chave, atual);
      }
      const saiuPorCategoria = [...porCategoria.entries()]
        .map(([chave, v]) => ({ chave, rotulo: v.rotulo, centavos: soma(v.valores) }))
        .filter((c) => c.centavos !== 0)
        .sort((x, y) => y.centavos - x.centavos || x.rotulo.localeCompare(y.rotulo, "pt-BR"));

      const pagas: FixaPaga[] = [];
      const porPagar: FixaPorPagar[] = [];
      for (const f of lido.fixas) {
        const base = {
          contaFixaId: f.id,
          nome: f.nome,
          vencimentoDia: f.dia,
          valorAproximadoCentavos: f.valor_aproximado_centavos,
        };
        if (f.pagamento_id !== null && f.pago_centavos !== null && f.pago_em !== null) {
          pagas.push({
            ...base,
            pagamentoId: f.pagamento_id,
            pagoCentavos: f.pago_centavos,
            pagoEm: f.pago_em,
          });
        } else {
          porPagar.push(base);
        }
      }

      const contasParaPagar = lido.avulsas.map(
        (c): ContaAvulsaAberta => ({
          id: c.id,
          descricao: decifrar(cifrador, "contas_avulsas.descricao", c.descricao),
          categoria:
            c.categoria_id !== null
              ? { chave: c.categoria_id, rotulo: c.categoria_nome ?? "" }
              : { chave: c.categoria_padrao ?? "", rotulo: rotuloDaPadrao(c.categoria_padrao) },
          valorCentavos: c.valor_centavos,
          vencimento: c.vencimento,
          atrasada: c.atrasada,
        }),
      );

      return {
        mes: lido.ini.slice(0, 7),
        ...resumir(lido.ini),
        entrouPorForma,
        saiuPorCategoria,
        fixas: { pagas, porPagar },
        contasParaPagar,
        mesAnterior: resumir(anterior),
      };
    },

    async atendimentosDoDia(quem, dia) {
      const empresa = exigirAcesso(quem);
      let diaPedido: string | null = null;
      if (dia !== undefined) {
        diaPedido = lerDia(dia);
        if (diaPedido === null) {
          throw new RangeError('dia deve ser "AAAA-MM-DD"');
        }
      }
      const cifrador = await cifradorDaEmpresa(empresa);
      const linhas = await naEmpresa(empresa, quem, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          inicio: Date;
          fim: Date;
          profissional_nome: string;
          servico_nome: string;
          cliente_nome: Buffer;
          preco_centavos: number;
          recebimento_id: string | null;
          recebido_centavos: number | null;
          recebido_forma: Forma | null;
        }>(
          `WITH j AS (SELECT coalesce($1::date, (clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS dia,
                             e.fuso_horario AS fuso
                        FROM public.empresas e WHERE e.id = $2)
           SELECT a.id, lower(a.periodo) AS inicio, upper(a.periodo) AS fim,
                  p.nome AS profissional_nome, s.nome AS servico_nome, a.cliente_nome,
                  a.preco_centavos, r.id AS recebimento_id, r.valor_centavos AS recebido_centavos,
                  r.forma AS recebido_forma
             FROM public.agendamentos a CROSS JOIN j
             JOIN public.profissionais p ON p.empresa_id = a.empresa_id AND p.id = a.profissional_id
             JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
             LEFT JOIN LATERAL (
               SELECT l.id, l.valor_centavos, l.forma FROM public.lancamentos l
                WHERE l.empresa_id = a.empresa_id AND l.origem = 'atendimento'
                  AND l.agendamento_id = a.id AND ${ATIVO_SEM_ESTORNO}) r ON true
            WHERE a.empresa_id = $2 AND a.status = 'confirmado'
              AND lower(a.periodo) >= (j.dia::timestamp AT TIME ZONE j.fuso)
              AND lower(a.periodo) <  ((j.dia + 1)::timestamp AT TIME ZONE j.fuso)
            ORDER BY lower(a.periodo), a.id`,
          [diaPedido, empresa],
        );
        return rows;
      });
      // Fora da transação: o selo "teste" (outra consulta) e o nome do cliente decifrado.
      const teste = await agendamentosDeTeste(
        empresa,
        linhas.map((l) => l.id),
      );
      return linhas.map(
        (l): AtendimentoDoDia => ({
          agendamentoId: l.id,
          inicio: l.inicio,
          fim: l.fim,
          profissionalNome: l.profissional_nome,
          servicoNome: l.servico_nome,
          clienteNome: decifrar(cifrador, "agendamentos.cliente_nome", l.cliente_nome),
          precoCentavos: l.preco_centavos,
          teste: teste.has(l.id),
          recebido:
            l.recebimento_id === null || l.recebido_centavos === null || l.recebido_forma === null
              ? null
              : {
                  lancamentoId: l.recebimento_id,
                  centavos: l.recebido_centavos,
                  forma: l.recebido_forma,
                },
        }),
      );
    },
  };
}

/** "2026-12-01" vira "2026-11-01". */
function anteriorDe(ini: string): string {
  return somarMeses(ini, -1);
}

// ---------------------------------------------------------------------------------------------
// Funções padrão, ligadas ao pool da aplicação e ao cofre da aplicação
// ---------------------------------------------------------------------------------------------

let padrao: Financeiro | undefined;
const financeiroPadrao = (): Financeiro =>
  (padrao ??= criarFinanceiro({
    comEmpresa: comEmpresaPadrao,
    cofre: obterCofre(),
    agendamentosDeTeste: agendamentosDeTestePadrao,
  }));

export const lancar: Financeiro["lancar"] = (quem, dados) => financeiroPadrao().lancar(quem, dados);
export const receberAtendimento: Financeiro["receberAtendimento"] = (quem, dados) =>
  financeiroPadrao().receberAtendimento(quem, dados);
export const pagarContaFixa: Financeiro["pagarContaFixa"] = (quem, dados) =>
  financeiroPadrao().pagarContaFixa(quem, dados);
export const pagarContaAvulsa: Financeiro["pagarContaAvulsa"] = (quem, dados) =>
  financeiroPadrao().pagarContaAvulsa(quem, dados);
export const desfazer: Financeiro["desfazer"] = (quem, id, motivo) =>
  financeiroPadrao().desfazer(quem, id, motivo);
export const lancamentosDoMes: Financeiro["lancamentosDoMes"] = (quem, mes) =>
  financeiroPadrao().lancamentosDoMes(quem, mes);
export const balancoDoMes: Financeiro["balancoDoMes"] = (quem, mes) =>
  financeiroPadrao().balancoDoMes(quem, mes);
export const atendimentosDoDia: Financeiro["atendimentosDoDia"] = (quem, dia) =>
  financeiroPadrao().atendimentosDoDia(quem, dia);
