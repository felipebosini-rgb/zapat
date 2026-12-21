import { lerDia, lerTextoObrigatorio } from "../dominio/agenda.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  CATEGORIAS_PADRAO,
  type CategoriaEscolhida,
  type CategoriaPadrao,
  type ConfigTaxas,
  DESCRICAO_CONTA_MAX,
  ehCategoriaPadrao,
  ehTipo,
  NOME_CATEGORIA_MAX,
  NOME_CONTA_FIXA_MAX,
  type Solicitante,
  TAXA_MAXIMA_BP,
  type Tipo,
  valorValido,
} from "../dominio/financeiro.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import {
  type CategoriaLida,
  criarBaseFinanceiro,
  type ErroPg,
  exigirAcesso,
} from "./financeiro.ts";

/**
 * Cadastros do financeiro (fatia 2.5a): categorias do dono, contas fixas (molde), contas avulsas
 * ("Conta para pagar") e as taxas do cartão. Mesma regra do serviço de lançamentos: toda função
 * recebe `quem` (R15), a empresa vem só dele e `exigirAcesso` é a primeira linha; o cofre vem
 * ANTES de `comEmpresa`; as recusas são resultados tipados; nada se apaga (desativa, cancela).
 */

// ---------------------------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------------------------

export interface CategoriaDoDono {
  readonly id: string;
  readonly tipo: Tipo;
  readonly nome: string;
  readonly ativa: boolean;
}

export type MotivoCategoria =
  "tipo" | "nome" | "nome_reservado" | "nome_repetido" | "nao_encontrado";
export type ResultadoCategoria =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly motivo: MotivoCategoria };

export interface ContaFixaLida {
  readonly id: string;
  readonly nome: string;
  readonly categoria: CategoriaLida;
  readonly diaVencimento: number;
  readonly valorAproximadoCentavos: number | null;
  readonly ativa: boolean;
  /** "AAAA-MM-DD" (dia 1): o mês em que o molde passou a valer. */
  readonly inicioMes: string;
}

export interface DadosContaFixa {
  readonly nome: string;
  /** Só categoria de saída. */
  readonly categoria: CategoriaEscolhida;
  /** De 1 a 31 (em mês curto, vale o último dia). */
  readonly diaVencimento: number;
  /** Opcional: o valor aproximado, para o aviso do mês. */
  readonly valorAproximadoCentavos?: number | null;
  /**
   * Só ao criar (a edição ignora): em que mês a conta passa a valer, no fuso da empresa. Padrão
   * `este_mes`. Outro valor: `comeca`.
   */
  readonly comeca?: "este_mes" | "mes_que_vem";
}

export type MotivoContaFixa =
  "nome" | "nome_repetido" | "categoria" | "dia" | "valor" | "comeca" | "nao_encontrado";
export type ResultadoContaFixa =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly motivo: MotivoContaFixa };

export type SituacaoContaAvulsa = "aberta" | "atrasada" | "paga" | "cancelada";

export interface ContaAvulsaLida {
  readonly id: string;
  readonly descricao: string;
  readonly categoria: CategoriaLida;
  readonly valorCentavos: number;
  /** "AAAA-MM-DD". */
  readonly vencimento: string;
  readonly situacao: SituacaoContaAvulsa;
  /** O pagamento ativo (não desfeito), se a conta está paga. */
  readonly pagamento: {
    readonly lancamentoId: string;
    readonly centavos: number;
    readonly data: string;
  } | null;
}

export interface DadosContaAvulsa {
  /** Obrigatória, até 120 caracteres, sem caractere de controle. */
  readonly descricao: string;
  /** Só categoria de saída. */
  readonly categoria: CategoriaEscolhida;
  /** O valor previsto, em centavos. */
  readonly valorCentavos: number;
  /** "AAAA-MM-DD". */
  readonly vencimento: string;
  /**
   * Chave do pedido (toque duplo): um UUID gerado pelo servidor ao abrir o formulário. O banco grava
   * uma conta só por pedido e o repetido devolve a conta que já existe (`repetida`). Opcional: sem
   * ele não há proteção. Só vale na criação (a edição ignora). Não UUID: `pedido`.
   */
  readonly pedido?: string;
}

export type MotivoContaAvulsa =
  | "descricao"
  | "pedido"
  | "categoria"
  | "valor"
  | "vencimento"
  | "nao_encontrado"
  | "conta_paga"
  | "conta_cancelada";
export type ResultadoContaAvulsa =
  | {
      readonly ok: true;
      readonly id: string;
      /** Só na criação: o mesmo `pedido` já tinha criado esta conta (toque duplo). */
      readonly repetida?: boolean;
    }
  | { readonly ok: false; readonly motivo: MotivoContaAvulsa };

export interface DadosTaxas {
  /** Pontos-base (1,99 % = 199), de 0 a 2000; `null` = em branco (nada é descontado). */
  readonly debitoBp: number | null;
  readonly creditoBp: number | null;
}

export type ResultadoSalvarTaxas =
  | {
      readonly ok: true;
      readonly taxas: ConfigTaxas;
      /** `false`: salvar o mesmo que já estava (a auditoria não grava). */
      readonly alterada: boolean;
    }
  | { readonly ok: false; readonly campo: "debito" | "credito" };

export interface FinanceiroCadastros {
  listarCategorias(quem: Solicitante): Promise<CategoriaDoDono[]>;
  criarCategoria(
    quem: Solicitante,
    dados: { tipo: Tipo; nome: string },
  ): Promise<ResultadoCategoria>;
  renomearCategoria(quem: Solicitante, id: string, nome: string): Promise<ResultadoCategoria>;
  ativarCategoria(quem: Solicitante, id: string, ativa: boolean): Promise<ResultadoCategoria>;

  listarContasFixas(quem: Solicitante): Promise<ContaFixaLida[]>;
  /** O `inicio_mes` é o mês corrente no fuso da empresa (ou o seguinte, com `comeca`). */
  criarContaFixa(quem: Solicitante, dados: DadosContaFixa): Promise<ResultadoContaFixa>;
  editarContaFixa(
    quem: Solicitante,
    id: string,
    dados: DadosContaFixa,
  ): Promise<ResultadoContaFixa>;
  ativarContaFixa(quem: Solicitante, id: string, ativa: boolean): Promise<ResultadoContaFixa>;

  /** Com a descrição decifrada e a situação derivada dos lançamentos. */
  listarContasAvulsas(
    quem: Solicitante,
    filtro?: { situacao?: SituacaoContaAvulsa },
  ): Promise<ContaAvulsaLida[]>;
  criarContaAvulsa(quem: Solicitante, dados: DadosContaAvulsa): Promise<ResultadoContaAvulsa>;
  /** Só conta aberta (nem paga, nem cancelada). */
  editarContaAvulsa(
    quem: Solicitante,
    id: string,
    dados: DadosContaAvulsa,
  ): Promise<ResultadoContaAvulsa>;
  /** `true` = "Não vou pagar"; `false` = reabrir. Conta paga não se cancela (desfaça o pagamento antes). */
  cancelarContaAvulsa(
    quem: Solicitante,
    id: string,
    cancelar: boolean,
  ): Promise<ResultadoContaAvulsa>;

  lerTaxas(quem: Solicitante): Promise<ConfigTaxas>;
  salvarTaxas(quem: Solicitante, dados: DadosTaxas): Promise<ResultadoSalvarTaxas>;
}

export interface OpcoesFinanceiroCadastros {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

// ---------------------------------------------------------------------------------------------
// Validações
// ---------------------------------------------------------------------------------------------

/** Os rótulos das categorias prontas, em minúsculas: o dono não cria uma categoria com esses nomes. */
const NOMES_RESERVADOS: ReadonlySet<string> = new Set(
  Object.values(CATEGORIAS_PADRAO).map((c) => c.rotulo.toLowerCase()),
);

function lerNomeDeCategoria(
  nome: unknown,
):
  | { readonly ok: true; readonly nome: string }
  | { readonly ok: false; readonly motivo: "nome" | "nome_reservado" } {
  const limpo = lerTextoObrigatorio(nome, NOME_CATEGORIA_MAX);
  if (limpo === null) {
    return { ok: false, motivo: "nome" };
  }
  return NOMES_RESERVADOS.has(limpo.toLowerCase())
    ? { ok: false, motivo: "nome_reservado" }
    : { ok: true, nome: limpo };
}

type SaidaEscolhida =
  | { readonly padrao: CategoriaPadrao; readonly id?: undefined }
  | { readonly id: string; readonly padrao?: undefined };

/** Categoria de SAÍDA: pronta (chave) ou do dono (id, conferida no banco). */
function lerCategoriaDeSaida(valor: unknown): SaidaEscolhida | null {
  if (typeof valor !== "object" || valor === null) {
    return null;
  }
  const v = valor as { padrao?: unknown; id?: unknown };
  if ((v.padrao !== undefined ? 1 : 0) + (v.id !== undefined ? 1 : 0) !== 1) {
    return null;
  }
  if (v.padrao !== undefined) {
    return ehCategoriaPadrao(v.padrao) && CATEGORIAS_PADRAO[v.padrao].tipo === "saiu"
      ? { padrao: v.padrao }
      : null;
  }
  const id = lerUuid(v.id);
  return id === null ? null : { id };
}

function rotuloDe(padrao: string | null, id: string | null, nome: string | null): CategoriaLida {
  if (id !== null) {
    return { chave: id, rotulo: nome ?? "" };
  }
  return {
    chave: padrao ?? "",
    rotulo: padrao !== null && ehCategoriaPadrao(padrao) ? CATEGORIAS_PADRAO[padrao].rotulo : "",
  };
}

function ehTaxaValida(bp: unknown): bp is number | null {
  return (
    bp === null ||
    (typeof bp === "number" && Number.isSafeInteger(bp) && bp >= 0 && bp <= TAXA_MAXIMA_BP)
  );
}

const nao = <M extends string>(motivo: M) => ({ ok: false, motivo }) as const;

// ---------------------------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------------------------

/**
 * Trecho SQL do primeiro dia do mês de início de uma conta fixa: o mês do `instante` no `fuso`,
 * mais um mês quando `mesQueVem` é verdadeiro. No INSERT o instante é `clock_timestamp()`; o teste
 * da virada de mês/ano passa instantes fixos.
 */
export function sqlInicioMes(instante: string, mesQueVem: string, fuso: string): string {
  return `(date_trunc('month', ${instante} AT TIME ZONE ${fuso})
             + CASE WHEN ${mesQueVem} THEN interval '1 month' ELSE interval '0' END)::date`;
}

export function criarFinanceiroCadastros(opcoes: OpcoesFinanceiroCadastros): FinanceiroCadastros {
  const { cifradorDaEmpresa, cifrar, decifrar, naEmpresa } = criarBaseFinanceiro(opcoes);

  /** A categoria do dono existe, está ativa (ou é a que a conta já usa) e é de saída. */
  async function saidaDoDonoValida(
    tx: Transacao,
    empresa: EmpresaId,
    id: string,
    atual: string | null = null,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ tipo: string; ativa: boolean }>(
      "SELECT tipo, ativa FROM public.categorias_financeiras WHERE empresa_id = $1 AND id = $2",
      [empresa, id],
    );
    const c = rows[0];
    return c !== undefined && c.tipo === "saiu" && (c.ativa || id === atual);
  }

  const mapearNomeRepetido =
    <R>(constraint: string, resultado: R) =>
    (e: ErroPg): R | undefined =>
      e.code === "23505" && e.constraint === constraint ? resultado : undefined;

  return {
    // -------------------------------------------------------------------------------- categorias
    async listarCategorias(quem) {
      const empresa = exigirAcesso(quem);
      return naEmpresa(empresa, quem, async (tx) => {
        const { rows } = await tx.query<CategoriaDoDono>(
          `SELECT id, tipo, nome, ativa FROM public.categorias_financeiras
            WHERE empresa_id = $1 ORDER BY lower(nome), id`,
          [empresa],
        );
        return rows;
      });
    },

    async criarCategoria(quem, dados) {
      const empresa = exigirAcesso(quem);
      if (!ehTipo(dados.tipo)) {
        return nao("tipo");
      }
      const lido = lerNomeDeCategoria(dados.nome);
      if (!lido.ok) {
        return lido;
      }
      const nome = lido.nome;
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoCategoria> => {
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.categorias_financeiras (empresa_id, tipo, nome)
             VALUES ($1, $2, $3) RETURNING id`,
            [empresa, dados.tipo, nome],
          );
          return { ok: true, id: rows[0]?.id ?? "" };
        },
        mapearNomeRepetido("categorias_financeiras_nome_idx", nao("nome_repetido")),
      );
    },

    async renomearCategoria(quem, id, nomeNovo) {
      const empresa = exigirAcesso(quem);
      const categoriaId = lerUuid(id);
      if (categoriaId === null) {
        return nao("nao_encontrado");
      }
      const lido = lerNomeDeCategoria(nomeNovo);
      if (!lido.ok) {
        return lido;
      }
      const nome = lido.nome;
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoCategoria> => {
          const { rows } = await tx.query<{ id: string }>(
            `UPDATE public.categorias_financeiras SET nome = $3
              WHERE empresa_id = $1 AND id = $2 RETURNING id`,
            [empresa, categoriaId, nome],
          );
          return rows[0] === undefined ? nao("nao_encontrado") : { ok: true, id: rows[0].id };
        },
        mapearNomeRepetido("categorias_financeiras_nome_idx", nao("nome_repetido")),
      );
    },

    async ativarCategoria(quem, id, ativa) {
      const empresa = exigirAcesso(quem);
      const categoriaId = lerUuid(id);
      if (categoriaId === null || typeof ativa !== "boolean") {
        return nao("nao_encontrado");
      }
      return naEmpresa(empresa, quem, async (tx): Promise<ResultadoCategoria> => {
        const { rows } = await tx.query<{ id: string }>(
          `UPDATE public.categorias_financeiras SET ativa = $3
            WHERE empresa_id = $1 AND id = $2 RETURNING id`,
          [empresa, categoriaId, ativa],
        );
        return rows[0] === undefined ? nao("nao_encontrado") : { ok: true, id: rows[0].id };
      });
    },

    // ---------------------------------------------------------------------------- contas fixas
    async listarContasFixas(quem) {
      const empresa = exigirAcesso(quem);
      const linhas = await naEmpresa(empresa, quem, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          nome: string;
          categoria_padrao: string | null;
          categoria_id: string | null;
          categoria_nome: string | null;
          dia_vencimento: number;
          valor_aproximado_centavos: number | null;
          ativa: boolean;
          inicio_mes: string;
        }>(
          `SELECT cf.id, cf.nome, cf.categoria_padrao, cf.categoria_id, c.nome AS categoria_nome,
                  cf.dia_vencimento, cf.valor_aproximado_centavos, cf.ativa,
                  to_char(cf.inicio_mes, 'YYYY-MM-DD') AS inicio_mes
             FROM public.contas_fixas cf
             LEFT JOIN public.categorias_financeiras c
                    ON c.empresa_id = cf.empresa_id AND c.id = cf.categoria_id
            WHERE cf.empresa_id = $1 ORDER BY cf.dia_vencimento, lower(cf.nome), cf.id`,
          [empresa],
        );
        return rows;
      });
      return linhas.map(
        (l): ContaFixaLida => ({
          id: l.id,
          nome: l.nome,
          categoria: rotuloDe(l.categoria_padrao, l.categoria_id, l.categoria_nome),
          diaVencimento: l.dia_vencimento,
          valorAproximadoCentavos: l.valor_aproximado_centavos,
          ativa: l.ativa,
          inicioMes: l.inicio_mes,
        }),
      );
    },

    async criarContaFixa(quem, d) {
      const empresa = exigirAcesso(quem);
      const lido = lerContaFixa(d);
      if (!lido.ok) {
        return lido;
      }
      const { nome, categoria, dia, valor, mesQueVem } = lido;
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoContaFixa> => {
          if (categoria.id !== undefined && !(await saidaDoDonoValida(tx, empresa, categoria.id))) {
            return nao("categoria");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.contas_fixas
               (empresa_id, nome, categoria_padrao, categoria_id, dia_vencimento,
                valor_aproximado_centavos, inicio_mes)
             SELECT $1, $2, $3, $4, $5, $6,
                    ${sqlInicioMes("clock_timestamp()", "$7::boolean", "e.fuso_horario")}
               FROM public.empresas e WHERE e.id = $1
             RETURNING id`,
            [empresa, nome, categoria.padrao ?? null, categoria.id ?? null, dia, valor, mesQueVem],
          );
          return { ok: true, id: rows[0]?.id ?? "" };
        },
        mapearNomeRepetido("contas_fixas_nome_idx", nao("nome_repetido")),
      );
    },

    async editarContaFixa(quem, id, d) {
      const empresa = exigirAcesso(quem);
      const contaId = lerUuid(id);
      if (contaId === null) {
        return nao("nao_encontrado");
      }
      const lido = lerContaFixa(d);
      if (!lido.ok) {
        return lido;
      }
      const { nome, categoria, dia, valor } = lido;
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoContaFixa> => {
          const atual = await tx.query<{ categoria_id: string | null }>(
            "SELECT categoria_id FROM public.contas_fixas WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
            [empresa, contaId],
          );
          if (atual.rows[0] === undefined) {
            return nao("nao_encontrado");
          }
          if (
            categoria.id !== undefined &&
            !(await saidaDoDonoValida(tx, empresa, categoria.id, atual.rows[0].categoria_id))
          ) {
            return nao("categoria");
          }
          await tx.query(
            `UPDATE public.contas_fixas
                SET nome = $3, categoria_padrao = $4, categoria_id = $5, dia_vencimento = $6,
                    valor_aproximado_centavos = $7
              WHERE empresa_id = $1 AND id = $2`,
            [empresa, contaId, nome, categoria.padrao ?? null, categoria.id ?? null, dia, valor],
          );
          return { ok: true, id: contaId };
        },
        mapearNomeRepetido("contas_fixas_nome_idx", nao("nome_repetido")),
      );
    },

    async ativarContaFixa(quem, id, ativa) {
      const empresa = exigirAcesso(quem);
      const contaId = lerUuid(id);
      if (contaId === null || typeof ativa !== "boolean") {
        return nao("nao_encontrado");
      }
      return naEmpresa(empresa, quem, async (tx): Promise<ResultadoContaFixa> => {
        const { rows } = await tx.query<{ id: string }>(
          "UPDATE public.contas_fixas SET ativa = $3 WHERE empresa_id = $1 AND id = $2 RETURNING id",
          [empresa, contaId, ativa],
        );
        return rows[0] === undefined ? nao("nao_encontrado") : { ok: true, id: rows[0].id };
      });
    },

    // -------------------------------------------------------------------------- contas avulsas
    async listarContasAvulsas(quem, filtro) {
      const empresa = exigirAcesso(quem);
      const cifrador = await cifradorDaEmpresa(empresa);
      const linhas = await naEmpresa(empresa, quem, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          descricao: Buffer;
          categoria_padrao: string | null;
          categoria_id: string | null;
          categoria_nome: string | null;
          valor_centavos: number;
          vencimento: string;
          cancelada: boolean;
          atrasada: boolean;
          pagamento_id: string | null;
          pago_centavos: number | null;
          pago_em: string | null;
        }>(
          `SELECT c.id, c.descricao, c.categoria_padrao, c.categoria_id, cat.nome AS categoria_nome,
                  c.valor_centavos, to_char(c.vencimento, 'YYYY-MM-DD') AS vencimento,
                  c.cancelada_em IS NOT NULL AS cancelada,
                  (c.vencimento < (clock_timestamp() AT TIME ZONE e.fuso_horario)::date) AS atrasada,
                  p.id AS pagamento_id, p.valor_centavos AS pago_centavos,
                  to_char(p.data, 'YYYY-MM-DD') AS pago_em
             FROM public.contas_avulsas c
             JOIN public.empresas e ON e.id = c.empresa_id
             LEFT JOIN public.categorias_financeiras cat
                    ON cat.empresa_id = c.empresa_id AND cat.id = c.categoria_id
             LEFT JOIN LATERAL (
               SELECT l.id, l.valor_centavos, l.data FROM public.lancamentos l
                WHERE l.empresa_id = c.empresa_id AND l.origem = 'conta_avulsa'
                  AND l.conta_avulsa_id = c.id AND l.estorno_de IS NULL
                  AND NOT EXISTS (SELECT 1 FROM public.lancamentos x
                                   WHERE x.empresa_id = l.empresa_id AND x.estorno_de = l.id)) p
                    ON true
            WHERE c.empresa_id = $1 ORDER BY c.vencimento, c.id`,
          [empresa],
        );
        return rows;
      });
      const lidas = linhas.map((l): ContaAvulsaLida => {
        const paga = l.pagamento_id !== null && l.pago_centavos !== null && l.pago_em !== null;
        const situacao: SituacaoContaAvulsa = paga
          ? "paga"
          : l.cancelada
            ? "cancelada"
            : l.atrasada
              ? "atrasada"
              : "aberta";
        return {
          id: l.id,
          descricao: decifrar(cifrador, "contas_avulsas.descricao", l.descricao),
          categoria: rotuloDe(l.categoria_padrao, l.categoria_id, l.categoria_nome),
          valorCentavos: l.valor_centavos,
          vencimento: l.vencimento,
          situacao,
          pagamento:
            paga && l.pagamento_id !== null && l.pago_centavos !== null && l.pago_em !== null
              ? { lancamentoId: l.pagamento_id, centavos: l.pago_centavos, data: l.pago_em }
              : null,
        };
      });
      const situacao = filtro?.situacao;
      return situacao === undefined ? lidas : lidas.filter((c) => c.situacao === situacao);
    },

    async criarContaAvulsa(quem, d) {
      const empresa = exigirAcesso(quem);
      const lido = lerContaAvulsa(d);
      if (!lido.ok) {
        return lido;
      }
      const { descricao, categoria, valor, vencimento, pedido } = lido;
      const cifrado = cifrar(
        await cifradorDaEmpresa(empresa),
        "contas_avulsas.descricao",
        descricao,
      );
      const criada = await naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoContaAvulsa> => {
          // Reenvio do mesmo pedido: a conta que já existe vale, mesmo que o tipo tenha sido parado.
          if (pedido !== null) {
            const { rows: ja } = await tx.query<{ id: string }>(
              "SELECT id FROM public.contas_avulsas WHERE empresa_id = $1 AND pedido = $2",
              [empresa, pedido],
            );
            if (ja[0] !== undefined) {
              return { ok: true, id: ja[0].id, repetida: true };
            }
          }
          if (categoria.id !== undefined && !(await saidaDoDonoValida(tx, empresa, categoria.id))) {
            return nao("categoria");
          }
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.contas_avulsas
               (empresa_id, descricao, categoria_padrao, categoria_id, valor_centavos, vencimento,
                pedido)
             VALUES ($1, $2, $3, $4, $5, $6::date, $7) RETURNING id`,
            [
              empresa,
              cifrado,
              categoria.padrao ?? null,
              categoria.id ?? null,
              valor,
              vencimento,
              pedido,
            ],
          );
          return { ok: true, id: rows[0]?.id ?? "" };
        },
        // Pedido repetido: a transação abortou; o id da conta que já existe é lido logo abaixo.
        (e) =>
          e.code === "23505" && e.constraint === "contas_avulsas_pedido_key"
            ? ({ ok: true, id: "", repetida: true } as const)
            : undefined,
      );
      if (!criada.ok || criada.repetida !== true || pedido === null) {
        return criada;
      }
      const existente = await naEmpresa(empresa, quem, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          "SELECT id FROM public.contas_avulsas WHERE empresa_id = $1 AND pedido = $2",
          [empresa, pedido],
        );
        return rows[0]?.id;
      });
      return existente === undefined
        ? nao("nao_encontrado")
        : { ok: true, id: existente, repetida: true };
    },

    async editarContaAvulsa(quem, id, d) {
      const empresa = exigirAcesso(quem);
      const contaId = lerUuid(id);
      if (contaId === null) {
        return nao("nao_encontrado");
      }
      const lido = lerContaAvulsa(d);
      if (!lido.ok) {
        return lido;
      }
      const { descricao, categoria, valor, vencimento } = lido;
      const cifrado = cifrar(
        await cifradorDaEmpresa(empresa),
        "contas_avulsas.descricao",
        descricao,
      );
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoContaAvulsa> => {
          const atual = await tx.query<{ cancelada: boolean; categoria_id: string | null }>(
            `SELECT cancelada_em IS NOT NULL AS cancelada, categoria_id
               FROM public.contas_avulsas WHERE empresa_id = $1 AND id = $2 FOR UPDATE`,
            [empresa, contaId],
          );
          const conta = atual.rows[0];
          if (conta === undefined) {
            return nao("nao_encontrado");
          }
          if (conta.cancelada) {
            return nao("conta_cancelada");
          }
          if (
            categoria.id !== undefined &&
            !(await saidaDoDonoValida(tx, empresa, categoria.id, conta.categoria_id))
          ) {
            return nao("categoria");
          }
          await tx.query(
            `UPDATE public.contas_avulsas
                SET descricao = $3, categoria_padrao = $4, categoria_id = $5, valor_centavos = $6,
                    vencimento = $7::date
              WHERE empresa_id = $1 AND id = $2`,
            [
              empresa,
              contaId,
              cifrado,
              categoria.padrao ?? null,
              categoria.id ?? null,
              valor,
              vencimento,
            ],
          );
          return { ok: true, id: contaId };
        },
        // Paga: o banco recusa (a trava da linha enxerga o pagamento que acabou de ser confirmado).
        (e) => (e.constraint === "contas_avulsas_paga" ? nao("conta_paga") : undefined),
      );
    },

    async cancelarContaAvulsa(quem, id, cancelar) {
      const empresa = exigirAcesso(quem);
      const contaId = lerUuid(id);
      if (contaId === null || typeof cancelar !== "boolean") {
        return nao("nao_encontrado");
      }
      return naEmpresa(
        empresa,
        quem,
        async (tx): Promise<ResultadoContaAvulsa> => {
          const { rows } = await tx.query<{ id: string }>(
            `UPDATE public.contas_avulsas
                SET cancelada_em = CASE WHEN $3::boolean THEN coalesce(cancelada_em, now()) END
              WHERE empresa_id = $1 AND id = $2 RETURNING id`,
            [empresa, contaId, cancelar],
          );
          return rows[0] === undefined ? nao("nao_encontrado") : { ok: true, id: rows[0].id };
        },
        (e) => (e.constraint === "contas_avulsas_paga" ? nao("conta_paga") : undefined),
      );
    },

    // ------------------------------------------------------------------------------------ taxas
    async lerTaxas(quem) {
      const empresa = exigirAcesso(quem);
      return naEmpresa(empresa, quem, (tx) => lerConfig(tx, empresa));
    },

    async salvarTaxas(quem, d) {
      const empresa = exigirAcesso(quem);
      if (!ehTaxaValida(d.debitoBp)) {
        return { ok: false, campo: "debito" };
      }
      if (!ehTaxaValida(d.creditoBp)) {
        return { ok: false, campo: "credito" };
      }
      const novas: ConfigTaxas = { debitoBp: d.debitoBp, creditoBp: d.creditoBp };
      return naEmpresa(empresa, quem, async (tx): Promise<ResultadoSalvarTaxas> => {
        const antes = await tx.query<{ debito: number | null; credito: number | null }>(
          `SELECT taxa_debito_bp AS debito, taxa_credito_bp AS credito
             FROM public.financeiro_config WHERE empresa_id = $1 FOR UPDATE`,
          [empresa],
        );
        const anterior: ConfigTaxas =
          antes.rows[0] === undefined
            ? { debitoBp: null, creditoBp: null }
            : { debitoBp: antes.rows[0].debito, creditoBp: antes.rows[0].credito };
        const alterada =
          anterior.debitoBp !== novas.debitoBp || anterior.creditoBp !== novas.creditoBp;
        // Sem linha e tudo em branco: não há o que gravar (nem o que auditar).
        if (antes.rows[0] === undefined && !alterada) {
          return { ok: true, taxas: novas, alterada: false };
        }
        await tx.query(
          `INSERT INTO public.financeiro_config (empresa_id, taxa_debito_bp, taxa_credito_bp)
           VALUES ($1, $2, $3)
           ON CONFLICT (empresa_id) DO UPDATE
             SET taxa_debito_bp = EXCLUDED.taxa_debito_bp,
                 taxa_credito_bp = EXCLUDED.taxa_credito_bp`,
          [empresa, novas.debitoBp, novas.creditoBp],
        );
        return { ok: true, taxas: novas, alterada };
      });
    },
  };
}

async function lerConfig(tx: Transacao, empresa: EmpresaId): Promise<ConfigTaxas> {
  const { rows } = await tx.query<{ debito: number | null; credito: number | null }>(
    `SELECT taxa_debito_bp AS debito, taxa_credito_bp AS credito
       FROM public.financeiro_config WHERE empresa_id = $1`,
    [empresa],
  );
  const l = rows[0];
  return l === undefined
    ? { debitoBp: null, creditoBp: null }
    : { debitoBp: l.debito, creditoBp: l.credito };
}

type ContaFixaLidaDaEntrada =
  | {
      readonly ok: true;
      readonly nome: string;
      readonly categoria: SaidaEscolhida;
      readonly dia: number;
      readonly valor: number | null;
      readonly mesQueVem: boolean;
    }
  | { readonly ok: false; readonly motivo: "nome" | "categoria" | "dia" | "valor" | "comeca" };

function lerContaFixa(d: DadosContaFixa): ContaFixaLidaDaEntrada {
  const nome = lerTextoObrigatorio(d.nome, NOME_CONTA_FIXA_MAX);
  if (nome === null) {
    return nao("nome");
  }
  const categoria = lerCategoriaDeSaida(d.categoria);
  if (categoria === null) {
    return nao("categoria");
  }
  if (!Number.isInteger(d.diaVencimento) || d.diaVencimento < 1 || d.diaVencimento > 31) {
    return nao("dia");
  }
  const valor = d.valorAproximadoCentavos ?? null;
  if (valor !== null && !valorValido(valor)) {
    return nao("valor");
  }
  if (d.comeca !== undefined && d.comeca !== "este_mes" && d.comeca !== "mes_que_vem") {
    return nao("comeca");
  }
  return {
    ok: true,
    nome,
    categoria,
    dia: d.diaVencimento,
    valor,
    mesQueVem: d.comeca === "mes_que_vem",
  };
}

type ContaAvulsaLidaDaEntrada =
  | {
      readonly ok: true;
      readonly descricao: string;
      readonly categoria: SaidaEscolhida;
      readonly valor: number;
      readonly vencimento: string;
      readonly pedido: string | null;
    }
  | {
      readonly ok: false;
      readonly motivo: "descricao" | "categoria" | "valor" | "vencimento" | "pedido";
    };

function lerContaAvulsa(d: DadosContaAvulsa): ContaAvulsaLidaDaEntrada {
  const descricao = lerTextoObrigatorio(d.descricao, DESCRICAO_CONTA_MAX);
  if (descricao === null) {
    return nao("descricao");
  }
  const categoria = lerCategoriaDeSaida(d.categoria);
  if (categoria === null) {
    return nao("categoria");
  }
  if (!valorValido(d.valorCentavos)) {
    return nao("valor");
  }
  const vencimento = lerDia(d.vencimento);
  if (vencimento === null) {
    return nao("vencimento");
  }
  const pedido = d.pedido === undefined ? null : lerUuid(d.pedido);
  if (d.pedido !== undefined && pedido === null) {
    return nao("pedido");
  }
  return { ok: true, descricao, categoria, valor: d.valorCentavos, vencimento, pedido };
}

// ---------------------------------------------------------------------------------------------
// Funções padrão, ligadas ao pool da aplicação e ao cofre da aplicação
// ---------------------------------------------------------------------------------------------

let padrao: FinanceiroCadastros | undefined;
const cadastrosPadrao = (): FinanceiroCadastros =>
  (padrao ??= criarFinanceiroCadastros({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() }));

export const listarCategorias: FinanceiroCadastros["listarCategorias"] = (quem) =>
  cadastrosPadrao().listarCategorias(quem);
export const criarCategoria: FinanceiroCadastros["criarCategoria"] = (quem, dados) =>
  cadastrosPadrao().criarCategoria(quem, dados);
export const renomearCategoria: FinanceiroCadastros["renomearCategoria"] = (quem, id, nome) =>
  cadastrosPadrao().renomearCategoria(quem, id, nome);
export const ativarCategoria: FinanceiroCadastros["ativarCategoria"] = (quem, id, ativa) =>
  cadastrosPadrao().ativarCategoria(quem, id, ativa);
export const listarContasFixas: FinanceiroCadastros["listarContasFixas"] = (quem) =>
  cadastrosPadrao().listarContasFixas(quem);
export const criarContaFixa: FinanceiroCadastros["criarContaFixa"] = (quem, dados) =>
  cadastrosPadrao().criarContaFixa(quem, dados);
export const editarContaFixa: FinanceiroCadastros["editarContaFixa"] = (quem, id, dados) =>
  cadastrosPadrao().editarContaFixa(quem, id, dados);
export const ativarContaFixa: FinanceiroCadastros["ativarContaFixa"] = (quem, id, ativa) =>
  cadastrosPadrao().ativarContaFixa(quem, id, ativa);
export const listarContasAvulsas: FinanceiroCadastros["listarContasAvulsas"] = (quem, filtro) =>
  cadastrosPadrao().listarContasAvulsas(quem, filtro);
export const criarContaAvulsa: FinanceiroCadastros["criarContaAvulsa"] = (quem, dados) =>
  cadastrosPadrao().criarContaAvulsa(quem, dados);
export const editarContaAvulsa: FinanceiroCadastros["editarContaAvulsa"] = (quem, id, dados) =>
  cadastrosPadrao().editarContaAvulsa(quem, id, dados);
export const cancelarContaAvulsa: FinanceiroCadastros["cancelarContaAvulsa"] = (
  quem,
  id,
  cancelar,
) => cadastrosPadrao().cancelarContaAvulsa(quem, id, cancelar);
export const lerTaxas: FinanceiroCadastros["lerTaxas"] = (quem) => cadastrosPadrao().lerTaxas(quem);
export const salvarTaxas: FinanceiroCadastros["salvarTaxas"] = (quem, dados) =>
  cadastrosPadrao().salvarTaxas(quem, dados);
