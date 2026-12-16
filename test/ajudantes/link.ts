import type pg from "pg";
import { criarPlataforma, type Plataforma } from "../../src/db/plataforma.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { gerarCodigoLink } from "../../src/seguranca/token.ts";
import { type Ambiente, sp } from "./agenda.ts";
import { comoDono, criarConta } from "./banco.ts";
import { abrirSessaoDe, type SessaoDeTeste } from "./plataforma.ts";

/** Ferramentas dos testes do link público de horários (fatia 1.3b, banco). */

/** Plataforma sobre o pool de zapat_app do ambiente (o caminho da aplicação). */
export function plataformaDe(a: Ambiente): Plataforma {
  return criarPlataforma(a.pool);
}

export interface OpcoesLinkSemeado {
  readonly codigo?: string;
  readonly ativo?: boolean;
  readonly mostrarPrecos?: boolean;
}

/** Insere o link direto em plataforma.links_agendamento, como dono (a tabela não tem RLS). */
export async function semearLink(
  dono: pg.Client,
  empresa: EmpresaId,
  o: OpcoesLinkSemeado = {},
): Promise<string> {
  const codigo = o.codigo ?? gerarCodigoLink();
  await dono.query(
    `INSERT INTO plataforma.links_agendamento (empresa_id, codigo, ativo, mostrar_precos)
     VALUES ($1, $2, $3, $4)`,
    [empresa, codigo, o.ativo ?? true, o.mostrarPrecos ?? false],
  );
  return codigo;
}

/** Conta do papel dado e sessão aberta pelo caminho da aplicação. */
export async function sessaoDe(
  a: Ambiente,
  plat: Plataforma,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<SessaoDeTeste & { contaId: string }> {
  const contaId = await criarConta(
    a.dono,
    papel === "admin_axiordos"
      ? { email, papel }
      : { email, papel, empresaId: empresa as EmpresaId },
  );
  return { ...(await abrirSessaoDe(plat, contaId)), contaId };
}

export interface LinhaAuditoriaLink {
  readonly ator_id: string | null;
  readonly registro_id: string;
  readonly acao: string;
  readonly antes: unknown;
  readonly depois: unknown;
}

/** Linhas de public.auditoria sobre o link da empresa, da mais antiga para a mais nova. */
export async function auditoriaDoLink(
  dono: pg.Client,
  empresa: EmpresaId,
): Promise<LinhaAuditoriaLink[]> {
  return comoDono(dono, empresa, async (c) => {
    const { rows } = await c.query<LinhaAuditoriaLink>(
      `SELECT ator_id, registro_id, acao, antes, depois
         FROM public.auditoria
        WHERE tabela = 'links_agendamento'
        ORDER BY criado_em, id`,
    );
    return rows;
  });
}

/** Soma `n` dias a um dia "AAAA-MM-DD" (aritmética de calendário, sem fuso). */
export function maisDias(dia: string, n: number): string {
  const [ano, mes, d] = dia.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(ano, mes - 1, d + n)).toISOString().slice(0, 10);
}

/** Minutos desde 00:00 de "HH:MM". */
export const minutos = (hora: string): number =>
  Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3));

/** "HH:MM" de minutos desde 00:00. */
export const hora = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Instante da hora local de São Paulo (reexporta `sp` para os testes do link). */
export { sp };

/**
 * Grade esperada (rótulo -> livre) de um dia com a semana padrão (09:00-12:00 e 13:00-18:00),
 * serviço de `duracao` minutos e as faixas ocupadas dadas (hora local, [ini, fim)). Dia futuro,
 * sem antecedência: candidatos de 15 em 15 minutos mais o fim de cada ocupação (encaixe colado).
 */
export function gradeEsperada(
  duracao: number,
  ocupadas: ReadonlyArray<readonly [string, string]>,
): Map<string, boolean> {
  const janelas: ReadonlyArray<readonly [number, number]> = [
    [minutos("09:00"), minutos("12:00")],
    [minutos("13:00"), minutos("18:00")],
  ];
  const faixas = ocupadas.map(([i, f]) => [minutos(i), minutos(f)] as const);
  const cabe = (t: number) =>
    janelas.some(([ab, fe]) => t >= ab && t + duracao <= fe) &&
    !faixas.some(([i, f]) => t < f && t + duracao > i);
  const candidatos = new Set<number>();
  for (const [ab, fe] of janelas) {
    for (let t = ab; t < fe; t += 15) {
      candidatos.add(t);
    }
    for (const [, f] of faixas) {
      // Fora da grade, o fim de uma ocupação só aparece se for um horário livre.
      if (f >= ab && f < fe && cabe(f)) {
        candidatos.add(f);
      }
    }
  }
  return new Map([...candidatos].sort((x, y) => x - y).map((t) => [hora(t), cabe(t)] as const));
}
