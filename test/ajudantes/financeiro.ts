import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  type Cenario as CenarioAgenda,
  cenarioBasico,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  inserirAgendamento,
  type OpcoesEmpresa,
  sp,
} from "./agenda.ts";

/**
 * Ferramentas dos testes do financeiro (fatia 2.5a). Os INSERT diretos passam pelo papel da
 * aplicação (`zapat_app`, via `comEmpresa` com ator), como o serviço faz. Quem prepara dado como
 * dono usa `comoDonoAtor` (o dono também está sujeito à RLS e a `exigir_ator`).
 */

export { diaDeHoje };

/** Campos de um INSERT direto em `public.lancamentos`. `undefined` vira NULL (o banco decide). */
export interface CamposLancamento {
  readonly tipo?: string | null;
  readonly valor?: number | string | null;
  readonly data?: string | null;
  readonly forma?: string | null;
  readonly categoriaPadrao?: string | null;
  readonly categoriaId?: string | null;
  readonly descricao?: Buffer | null;
  readonly origem?: string | null;
  readonly estornoDe?: string | null;
  readonly agendamentoId?: string | null;
  readonly contaFixaId?: string | null;
  readonly referenciaMes?: string | null;
  readonly contaAvulsaId?: string | null;
  readonly vez?: number | null;
  readonly taxaDe?: string | null;
  readonly taxaBp?: number | null;
  readonly autorId?: string | null;
}

export const SQL_INSERIR_LANCAMENTO = `
  INSERT INTO public.lancamentos
    (empresa_id, tipo, valor_centavos, data, forma, categoria_padrao, categoria_id, descricao,
     origem, estorno_de, agendamento_id, conta_fixa_id, referencia_mes, conta_avulsa_id, vez,
     taxa_de, taxa_bp, autor_id)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
  RETURNING id`;

export function valoresLancamento(empresa: EmpresaId, c: CamposLancamento): unknown[] {
  return [
    empresa,
    c.tipo ?? null,
    c.valor ?? null,
    c.data ?? null,
    c.forma ?? null,
    c.categoriaPadrao ?? null,
    c.categoriaId ?? null,
    c.descricao ?? null,
    c.origem ?? null,
    c.estornoDe ?? null,
    c.agendamentoId ?? null,
    c.contaFixaId ?? null,
    c.referenciaMes ?? null,
    c.contaAvulsaId ?? null,
    c.vez ?? null,
    c.taxaDe ?? null,
    c.taxaBp ?? null,
    c.autorId ?? null,
  ];
}

/** Entrada manual de R$ 10,00 no Pix, hoje, em "outras entradas": o ponto de partida dos testes. */
export function manual(c: CamposLancamento = {}): CamposLancamento {
  const tipo = c.tipo ?? "entrou";
  return {
    tipo,
    valor: 1000,
    data: diaDeHoje(),
    forma: "pix",
    categoriaPadrao:
      c.categoriaId === undefined || c.categoriaId === null
        ? tipo === "entrou"
          ? "outras_entradas"
          : "outras_saidas"
        : null,
    origem: "manual",
    ...c,
  };
}

/** Desfazer: só o original e (opcionalmente) o motivo; o banco copia o resto. */
export function desfazendo(original: string, c: CamposLancamento = {}): CamposLancamento {
  return { estornoDe: original, ...c };
}

/** INSERT direto como `zapat_app`, com empresa e ator. Devolve o id. */
export async function inserirLancamento(
  a: Ambiente,
  empresa: EmpresaId,
  c: CamposLancamento,
  ator: string = a.ator,
): Promise<string> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const r = await tx.query<{ id: string }>(
        SQL_INSERIR_LANCAMENTO,
        valoresLancamento(empresa, c),
      );
      return r.rows[0]?.id ?? "";
    },
    { atorId: ator as typeof a.ator },
  );
}

/** Entrada no cartão e a taxa dela, no mesmo INSERT-par (como o serviço grava). Devolve os dois ids. */
export async function inserirEntradaComTaxa(
  a: Ambiente,
  empresa: EmpresaId,
  o: {
    valor: number;
    bp: number;
    taxa: number;
    forma?: "cartao_debito" | "cartao_credito";
    data?: string;
  },
): Promise<{ entrada: string; taxa: string }> {
  const forma = o.forma ?? "cartao_credito";
  const data = o.data ?? diaDeHoje();
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const e = await tx.query<{ id: string }>(
        SQL_INSERIR_LANCAMENTO,
        valoresLancamento(empresa, manual({ valor: o.valor, forma, data })),
      );
      const entrada = e.rows[0]?.id ?? "";
      const t = await tx.query<{ id: string }>(
        SQL_INSERIR_LANCAMENTO,
        valoresLancamento(empresa, {
          tipo: "saiu",
          valor: o.taxa,
          data,
          forma,
          categoriaPadrao: "taxa_cartao",
          origem: "taxa_cartao",
          taxaDe: entrada,
          taxaBp: o.bp,
        }),
      );
      return { entrada, taxa: t.rows[0]?.id ?? "" };
    },
    { atorId: a.ator },
  );
}

export interface LinhaLancamento {
  readonly id: string;
  readonly empresa_id: string;
  readonly tipo: string;
  readonly valor_centavos: number;
  readonly data: string;
  readonly forma: string;
  readonly categoria_padrao: string | null;
  readonly categoria_id: string | null;
  readonly descricao: Buffer | null;
  readonly origem: string;
  readonly estorno_de: string | null;
  readonly agendamento_id: string | null;
  readonly conta_fixa_id: string | null;
  readonly referencia_mes: string | null;
  readonly conta_avulsa_id: string | null;
  readonly vez: number | null;
  readonly taxa_de: string | null;
  readonly taxa_bp: number | null;
  readonly autor_id: string;
  readonly criado_em: Date;
}

/** Todas as linhas de `lancamentos` da empresa, como dono (sem passar pelo serviço), na ordem de inserção. */
export async function lancamentosDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaLancamento[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaLancamento>(
      `SELECT id, empresa_id, tipo, valor_centavos, data::text AS data, forma, categoria_padrao,
              categoria_id, descricao, origem, estorno_de, agendamento_id, conta_fixa_id,
              referencia_mes::text AS referencia_mes, conta_avulsa_id, vez, taxa_de, taxa_bp,
              autor_id, criado_em
         FROM public.lancamentos ORDER BY id`,
    );
    return rows;
  });
}

/** Soma (com sinal trocado nos estornos) de tudo que a empresa tem, por SQL puro. */
export async function somaLiquidaPorSql(a: Ambiente, empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ s: string }>(
      `SELECT coalesce(sum(CASE WHEN estorno_de IS NULL THEN valor_centavos ELSE -valor_centavos END), 0)::text AS s
         FROM public.lancamentos`,
    );
    return Number(rows[0]?.s ?? "NaN");
  });
}

export async function semearCategoria(
  a: Ambiente,
  empresa: EmpresaId,
  o: { tipo: "entrou" | "saiu"; nome: string; ativa?: boolean },
): Promise<string> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.categorias_financeiras (empresa_id, tipo, nome, ativa)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [empresa, o.tipo, o.nome, o.ativa ?? true],
    );
    return rows[0]?.id ?? "";
  });
}

export async function semearContaFixa(
  a: Ambiente,
  empresa: EmpresaId,
  o: {
    nome?: string;
    categoriaPadrao?: string;
    dia?: number;
    valorAproximado?: number | null;
    ativa?: boolean;
    inicioMes?: string;
  } = {},
): Promise<string> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.contas_fixas
         (empresa_id, nome, categoria_padrao, dia_vencimento, valor_aproximado_centavos, ativa, inicio_mes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        empresa,
        o.nome ?? "Aluguel da sala",
        o.categoriaPadrao ?? "aluguel",
        o.dia ?? 5,
        o.valorAproximado === undefined ? 150000 : o.valorAproximado,
        o.ativa ?? true,
        o.inicioMes ?? "2026-01-01",
      ],
    );
    return rows[0]?.id ?? "";
  });
}

export async function semearContaAvulsa(
  a: Ambiente,
  empresa: EmpresaId,
  o: {
    descricao?: string;
    valor?: number;
    vencimento?: string;
    categoriaPadrao?: string;
    cancelada?: boolean;
  } = {},
): Promise<string> {
  const descricao = cifradoDeTeste(
    empresa,
    "contas_avulsas.descricao",
    o.descricao ?? "Conserto do ar",
  );
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.contas_avulsas
         (empresa_id, descricao, categoria_padrao, valor_centavos, vencimento, cancelada_em)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::boolean THEN now() END) RETURNING id`,
      [
        empresa,
        descricao,
        o.categoriaPadrao ?? "outras_saidas",
        o.valor ?? 20000,
        o.vencimento ?? diaDeHoje(10),
        o.cancelada ?? false,
      ],
    );
    return rows[0]?.id ?? "";
  });
}

/** Um agendamento confirmado em `dia` (AAAA-MM-DD, horário de São Paulo), das `ini` às `fim`. */
export async function semearAtendimento(
  a: Ambiente,
  c: CenarioAgenda,
  o: { dia?: string; ini?: string; fim?: string; preco?: number; cliente?: string } = {},
): Promise<string> {
  const dia = o.dia ?? diaDeHoje();
  return inserirAgendamento(a, {
    empresa: c.empresa,
    profissional: c.profissional,
    servico: c.servico,
    inicio: sp(dia, o.ini ?? "10:00"),
    fim: sp(dia, o.fim ?? "10:30"),
    cliente: o.cliente ?? "Maria da Silva",
    preco: o.preco ?? 5000,
  });
}

/** A empresa básica da agenda (São Paulo, um serviço de R$ 50,00 e uma profissional). */
export async function cenarioFinanceiro(
  a: Ambiente,
  o: OpcoesEmpresa = {},
): Promise<CenarioAgenda> {
  return cenarioBasico(a, o);
}

/** Linhas de `public.auditoria` da empresa para uma tabela, da mais antiga para a mais nova. */
export async function auditoriaDe(
  a: Ambiente,
  empresa: EmpresaId,
  tabela: string,
): Promise<
  {
    ator_id: string | null;
    registro_id: string;
    acao: string;
    antes: Record<string, unknown> | null;
    depois: Record<string, unknown> | null;
  }[]
> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query(
      `SELECT ator_id, registro_id, acao, antes, depois
         FROM public.auditoria WHERE tabela = $1 ORDER BY id`,
      [tabela],
    );
    return rows;
  });
}
