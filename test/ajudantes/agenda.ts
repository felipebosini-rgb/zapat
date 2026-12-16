import type pg from "pg";
import { obterCofre } from "../../src/db/chaves.ts";
import { type ComEmpresa, criarComEmpresa } from "../../src/db/com-empresa.ts";
import { criarPool } from "../../src/db/pool.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import { type EmpresaId, parseEmpresaId } from "../../src/dominio/empresa-id.ts";
import type { DiaSemana } from "../../src/dominio/horarios.ts";
import type { CampoCifrado, CifradorEmpresa } from "../../src/seguranca/cifra.ts";
import { abrirApp, abrirDono, reiniciarDados, urlAppTeste } from "./banco.ts";

/** Ferramentas dos testes da agenda (fatia 1.3a). Tudo que grava leva o ator, como a aplicação. */

export type SemanaTeste = Partial<Record<DiaSemana, ReadonlyArray<readonly [string, string]>>>;

/** Todos os dias, 09:00 a 12:00 e 13:00 a 18:00 (pausa de 12:00 às 13:00). */
export const SEMANA_PADRAO: SemanaTeste = Object.fromEntries(
  ([0, 1, 2, 3, 4, 5, 6] as const).map((d) => [
    d,
    [
      ["09:00", "12:00"],
      ["13:00", "18:00"],
    ] as const,
  ]),
);

export interface Ambiente {
  readonly dono: pg.Client;
  readonly pool: pg.Pool;
  readonly comEmpresa: ComEmpresa;
  readonly ator: ContaId;
}

export async function abrirAmbiente(maxPool = 4): Promise<Ambiente> {
  const dono = await abrirDono();
  const pool = criarPool(urlAppTeste(), maxPool);
  const { rows } = await dono.query<{ id: string }>("SELECT uuidv7() AS id");
  return { dono, pool, comEmpresa: criarComEmpresa(pool), ator: parseContaId(rows[0]?.id) };
}

export async function fecharAmbiente(a: Ambiente): Promise<void> {
  await a.pool.end();
  await a.dono.end();
}

export async function limparTudo(a: Ambiente): Promise<void> {
  await reiniciarDados(a.dono);
}

/** Executa como dono, com empresa e ator definidos (o dono também está sujeito a RLS e a exigir_ator). */
export async function comoDonoAtor<T>(
  dono: pg.Client,
  empresa: EmpresaId,
  ator: ContaId,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  await dono.query("BEGIN");
  try {
    await dono.query(
      "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
      [empresa, ator],
    );
    const r = await fn(dono);
    await dono.query("COMMIT");
    return r;
  } catch (erro) {
    await dono.query("ROLLBACK");
    throw erro;
  }
}

// ---------------------------------------------------------------------------------------------
// Criptografia por campo (fatia 1.3c): agendamentos.cliente_nome, observacao e motivo_cancelamento
// são bytea cifrado. O teste que insere direto no banco cifra com a MESMA chave da aplicação (o
// cofre da aplicação, `obterCofre()`), para a camada TS conseguir ler o que o teste gravou.
// ---------------------------------------------------------------------------------------------

const cifradoresDeTeste = new Map<EmpresaId, CifradorEmpresa>();

/**
 * Obtém (e cria, se preciso) a chave da empresa no cofre da aplicação e guarda o cifrador no
 * Map do teste, para `cifradoDeTeste` ser síncrono. Chame depois de a empresa existir no banco e
 * ANTES de qualquer `comEmpresa`/transação do teste (regra do cofre).
 */
export async function prepararCifra(empresa: EmpresaId): Promise<CifradorEmpresa> {
  const cifrador = await obterCofre().daEmpresa(empresa);
  cifradoresDeTeste.set(empresa, cifrador);
  return cifrador;
}

/** Cifra um texto para gravar direto no banco (a empresa precisa ter passado por `prepararCifra`). */
export function cifradoDeTeste(empresa: EmpresaId, campo: CampoCifrado, texto: string): Buffer {
  const cifrador = cifradoresDeTeste.get(empresa);
  if (cifrador === undefined) {
    throw new Error("empresa sem cifrador de teste: chame prepararCifra(empresa) antes");
  }
  return cifrador.cifrar(campo, texto);
}

/** Decifra um valor lido direto do banco (a empresa precisa ter passado por `prepararCifra`). */
export function decifradoDeTeste(empresa: EmpresaId, campo: CampoCifrado, valor: Buffer): string {
  const cifrador = cifradoresDeTeste.get(empresa);
  if (cifrador === undefined) {
    throw new Error("empresa sem cifrador de teste: chame prepararCifra(empresa) antes");
  }
  return cifrador.decifrar(campo, valor);
}

export interface OpcoesEmpresa {
  readonly nome?: string;
  /** Não cria a chave da empresa (testes do primeiro uso do cofre). Padrão: cria. */
  readonly semCifra?: boolean;
  readonly fuso?: string;
  readonly antecedenciaMin?: number;
  readonly semana?: SemanaTeste;
}

/** Cria a empresa com fuso, antecedência e semana de funcionamento (como dono). */
export async function semearEmpresa(a: Ambiente, o: OpcoesEmpresa = {}): Promise<EmpresaId> {
  const { rows } = await a.dono.query<{ id: string }>("SELECT uuidv7() AS id");
  const id = parseEmpresaId(rows[0]?.id);
  await comoDonoAtor(a.dono, id, a.ator, async (c) => {
    await c.query(
      "INSERT INTO public.empresas (id, nome, fuso_horario, antecedencia_min) VALUES ($1, $2, $3, $4)",
      [id, o.nome ?? "Salão da Ju", o.fuso ?? "America/Sao_Paulo", o.antecedenciaMin ?? 60],
    );
    for (const [dia, intervalos] of Object.entries(o.semana ?? SEMANA_PADRAO)) {
      for (const [inicio, fim] of intervalos ?? []) {
        await c.query(
          `INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim)
           VALUES ($1, $2, $3, $4)`,
          [id, Number(dia), inicio, fim],
        );
      }
    }
  });
  if (o.semCifra !== true) {
    await prepararCifra(id);
  }
  return id;
}

export interface OpcoesServico {
  readonly nome?: string;
  readonly duracaoMin?: number;
  readonly precoCentavos?: number;
  readonly ativo?: boolean;
}

export async function semearServico(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesServico = {},
): Promise<string> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos, ativo)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [empresa, o.nome ?? "Corte", o.duracaoMin ?? 30, o.precoCentavos ?? 5000, o.ativo ?? true],
    );
    return rows[0]?.id ?? "";
  });
}

export interface OpcoesProfissional {
  readonly nome?: string;
  readonly ativo?: boolean;
  /** Serviços que ele faz. */
  readonly servicos?: readonly string[];
}

export async function semearProfissional(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesProfissional = {},
): Promise<string> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      "INSERT INTO public.profissionais (empresa_id, nome, ativo) VALUES ($1, $2, $3) RETURNING id",
      [empresa, o.nome ?? "Ju", o.ativo ?? true],
    );
    const id = rows[0]?.id ?? "";
    for (const s of o.servicos ?? []) {
      await c.query(
        `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
         VALUES ($1, $2, $3)`,
        [empresa, id, s],
      );
    }
    return id;
  });
}

export interface Cenario {
  readonly empresa: EmpresaId;
  readonly servico: string;
  readonly profissional: string;
}

/** Empresa de São Paulo, um serviço de 30 min (R$ 50,00) e uma profissional que o faz. */
export async function cenarioBasico(a: Ambiente, o: OpcoesEmpresa = {}): Promise<Cenario> {
  await limparTudo(a);
  const empresa = await semearEmpresa(a, o);
  const servico = await semearServico(a, empresa);
  const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
  return { empresa, servico, profissional };
}

export interface LinhaAgendamento {
  readonly empresa: EmpresaId;
  readonly profissional: string;
  readonly servico: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly cliente?: string;
  readonly observacao?: string | null;
  readonly preco?: number;
}

/** SQL do INSERT direto em agendamentos (sem passar pela camada TS), para testes do banco. */
export const SQL_INSERIR_AGENDAMENTO = `
  INSERT INTO public.agendamentos
    (empresa_id, profissional_id, servico_id, periodo, cliente_nome, observacao, preco_centavos)
  VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, $8)
  RETURNING id`;

/** Valores do INSERT acima, com nome e observação já cifrados (síncrono: usa o Map do teste). */
export function valoresAgendamento(l: LinhaAgendamento): unknown[] {
  return [
    l.empresa,
    l.profissional,
    l.servico,
    l.inicio,
    l.fim,
    cifradoDeTeste(l.empresa, "agendamentos.cliente_nome", l.cliente ?? "Cliente Teste"),
    l.observacao == null
      ? null
      : cifradoDeTeste(l.empresa, "agendamentos.observacao", l.observacao),
    l.preco ?? 5000,
  ];
}

/** INSERT direto como zapat_app (com empresa e ator). Devolve o id. */
export async function inserirAgendamento(a: Ambiente, l: LinhaAgendamento): Promise<string> {
  return a.comEmpresa(
    l.empresa,
    async (tx) => {
      const r = await tx.query<{ id: string }>(SQL_INSERIR_AGENDAMENTO, valoresAgendamento(l));
      return r.rows[0]?.id ?? "";
    },
    { atorId: a.ator },
  );
}

export async function inserirBloqueio(
  a: Ambiente,
  o: {
    empresa: EmpresaId;
    profissional: string;
    inicio: Date;
    fim: Date;
    titulo?: string;
    descricao?: string | null;
  },
): Promise<string> {
  return a.comEmpresa(
    o.empresa,
    async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo, descricao)
         VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), $5, $6) RETURNING id`,
        [o.empresa, o.profissional, o.inicio, o.fim, o.titulo ?? "Dentista", o.descricao ?? null],
      );
      return r.rows[0]?.id ?? "";
    },
    { atorId: a.ator },
  );
}

/** Pares de agendamentos ativos do mesmo profissional que se sobrepõem. Deve ser sempre 0 (R1). */
export async function paresSobrepostos(a: Ambiente, empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM public.agendamentos x
         JOIN public.agendamentos y
           ON y.empresa_id = x.empresa_id AND y.profissional_id = x.profissional_id AND y.id > x.id
        WHERE x.status IN ('proposto', 'confirmado') AND y.status IN ('proposto', 'confirmado')
          AND x.periodo && y.periodo`,
    );
    return rows[0]?.n ?? -1;
  });
}

export async function contarAgendamentos(
  a: Ambiente,
  empresa: EmpresaId,
  filtro = "true",
): Promise<number> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.agendamentos WHERE ${filtro}`,
    );
    return rows[0]?.n ?? -1;
  });
}

// ---------------------------------------------------------------------------------------------
// Tempo. São Paulo não tem horário de verão desde 2019: UTC-3 fixo nas datas de 2027.
// ---------------------------------------------------------------------------------------------

/** Instante da hora local de São Paulo ("2027-01-05", "10:30") em 2027 (UTC-3). */
export function sp(dia: string, hora: string): Date {
  return new Date(`${dia}T${hora}:00-03:00`);
}

/** Dia "AAAA-MM-DD" de hoje (no relógio de São Paulo, UTC-3) mais n dias. */
export function diaDeHoje(maisDias = 0): string {
  const base = new Date(Date.now() - 3 * 3_600_000);
  base.setUTCDate(base.getUTCDate() + maisDias);
  return base.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// Conexões avulsas como zapat_app, para concorrência determinística
// ---------------------------------------------------------------------------------------------

/** Conexão zapat_app com BEGIN e o contexto (empresa e ator) já definidos. A transação fica aberta. */
export async function abrirTransacaoApp(empresa: EmpresaId, ator: ContaId): Promise<pg.Client> {
  const c = await abrirApp();
  await c.query("BEGIN");
  await c.query(
    "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
    [empresa, ator],
  );
  return c;
}

export async function pidDe(c: pg.Client): Promise<number> {
  const { rows } = await c.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  return rows[0]?.pid ?? 0;
}

/**
 * Espera (até o limite) existir alguma sessão bloqueada pela sessão `pidBloqueador`, consultando
 * `pg_blocking_pids` de uma conexão separada. Falha se ninguém ficar esperando: é a prova de que
 * a segunda operação realmente esbarrou na trava da primeira, em vez de rodar antes ou depois.
 */
export async function esperarBloqueioPor(
  observador: pg.Client,
  pidBloqueador: number,
  limiteMs = 10_000,
): Promise<number> {
  const fim = Date.now() + limiteMs;
  while (Date.now() < fim) {
    const { rows } = await observador.query<{ pid: number }>(
      "SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))",
      [pidBloqueador],
    );
    const bloqueada = rows[0];
    if (bloqueada !== undefined) {
      return bloqueada.pid;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`ninguém ficou bloqueado pela sessão ${pidBloqueador}`);
}

/** Roda a promessa e devolve o erro que ela lançar (ou falha se resolver). */
export async function erroDe(p: Promise<unknown>): Promise<{
  code?: string;
  message: string;
  constraint?: string;
}> {
  try {
    await p;
  } catch (e) {
    const x = e as { code?: string; message?: string; constraint?: string };
    return {
      message: x.message ?? "",
      ...(x.code === undefined ? {} : { code: x.code }),
      ...(x.constraint === undefined ? {} : { constraint: x.constraint }),
    };
  }
  throw new Error("esperava um erro, mas a operação funcionou");
}
