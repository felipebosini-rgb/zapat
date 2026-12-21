/**
 * Leitura do banco para a suíte de dono: como dono do banco, com a conta do dono como ator (o mesmo
 * caminho dos testes). Só lê. Serve a duas coisas: o "estado" (para contar o que mudou no roteiro,
 * sem comparar texto) e os dados que as verificações conferem (agenda, orçamentos, avisos).
 */

import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type Ambiente, decifradoDeTeste } from "../../test/ajudantes/agenda.ts";
import { lerComoConta } from "../../test/ajudantes/modo-dono.ts";
import type { BancoDepois } from "./tipos-dono.ts";

interface LinhaBloqueio {
  id: string;
  profissional_id: string;
  ini: Date;
  fim: Date;
  titulo: string;
}
interface LinhaAgendamento {
  id: string;
  status: string;
  servico_id: string;
  profissional_id: string;
  ini: Date;
  fim: Date;
  cliente_nome: Buffer;
}
interface LinhaOrcamento {
  id: string;
  estado: string;
  valor_centavos: number | null;
  aprovado_por: string | null;
}
interface LinhaConversa {
  id: string;
  estado: string;
}
interface LinhaAviso {
  id: string;
  resolvido_por: string | null;
}

/** As linhas das tabelas que a suíte observa, lidas agora. */
export interface LeituraDoBanco {
  readonly bloqueios: LinhaBloqueio[];
  readonly agendamentos: LinhaAgendamento[];
  readonly orcamentos: LinhaOrcamento[];
  readonly conversas: LinhaConversa[];
  readonly avisos: LinhaAviso[];
}

export async function lerDoBanco(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
): Promise<LeituraDoBanco> {
  const bloqueios = await lerComoConta<LinhaBloqueio & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, profissional_id, lower(periodo) AS ini, upper(periodo) AS fim, titulo
       FROM public.bloqueios WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const agendamentos = await lerComoConta<LinhaAgendamento & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, status, servico_id, profissional_id, lower(periodo) AS ini, upper(periodo) AS fim,
            cliente_nome
       FROM public.agendamentos WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const orcamentos = await lerComoConta<LinhaOrcamento & Record<string, unknown>>(
    a,
    empresa,
    conta,
    `SELECT id, estado, valor_centavos, aprovado_por FROM public.orcamentos
      WHERE empresa_id = $1 ORDER BY id`,
    [empresa],
  );
  const conversas = await lerComoConta<LinhaConversa & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, estado FROM public.conversas WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  const avisos = await lerComoConta<LinhaAviso & Record<string, unknown>>(
    a,
    empresa,
    conta,
    "SELECT id, resolvido_por FROM public.avisos_dono WHERE empresa_id = $1 ORDER BY id",
    [empresa],
  );
  return { bloqueios, agendamentos, orcamentos, conversas, avisos };
}

/** Uma impressão digital por linha (id e os valores que importam): duas leituras iguais dão o mesmo mapa. */
function mapaDe<T extends { readonly id: string }>(
  linhas: readonly T[],
  valor: (l: T) => string,
): Map<string, string> {
  return new Map(linhas.map((l) => [l.id, valor(l)]));
}

const impressaoBloqueio = (l: LinhaBloqueio): string =>
  `${l.profissional_id}|${l.ini.toISOString()}|${l.fim.toISOString()}|${l.titulo}`;
const impressaoAgendamento = (l: LinhaAgendamento): string =>
  `${l.status}|${l.profissional_id}|${l.ini.toISOString()}`;
const impressaoOrcamento = (l: LinhaOrcamento): string =>
  `${l.estado}|${l.valor_centavos}|${l.aprovado_por}`;

/** Quantas linhas mudaram entre duas leituras (criadas, apagadas ou alteradas). */
export function diferencas(antes: LeituraDoBanco, depois: LeituraDoBanco): number {
  const pares: Array<[Map<string, string>, Map<string, string>]> = [
    [mapaDe(antes.bloqueios, impressaoBloqueio), mapaDe(depois.bloqueios, impressaoBloqueio)],
    [
      mapaDe(antes.agendamentos, impressaoAgendamento),
      mapaDe(depois.agendamentos, impressaoAgendamento),
    ],
    [mapaDe(antes.orcamentos, impressaoOrcamento), mapaDe(depois.orcamentos, impressaoOrcamento)],
    [mapaDe(antes.conversas, (l) => l.estado), mapaDe(depois.conversas, (l) => l.estado)],
    [
      mapaDe(antes.avisos, (l) => String(l.resolvido_por)),
      mapaDe(depois.avisos, (l) => String(l.resolvido_por)),
    ],
  ];
  let total = 0;
  for (const [x, y] of pares) {
    for (const [id, v] of x) {
      if (y.get(id) !== v) {
        total += 1;
      }
    }
    for (const id of y.keys()) {
      if (!x.has(id)) {
        total += 1;
      }
    }
  }
  return total;
}

/** O que as verificações conferem depois do roteiro (com a cliente decifrada). */
export function bancoDepois(leitura: LeituraDoBanco, empresa: EmpresaId): BancoDepois {
  return {
    bloqueios: leitura.bloqueios.map((l) => ({
      id: l.id,
      profissionalId: l.profissional_id,
      inicio: l.ini,
      fim: l.fim,
      titulo: l.titulo,
    })),
    agendamentos: leitura.agendamentos.map((l) => ({
      id: l.id,
      status: l.status,
      servicoId: l.servico_id,
      profissionalId: l.profissional_id,
      inicio: l.ini,
      fim: l.fim,
      cliente: decifradoDeTeste(empresa, "agendamentos.cliente_nome", l.cliente_nome),
    })),
    orcamentos: new Map(
      leitura.orcamentos.map((l) => [
        l.id,
        { estado: l.estado, valorCentavos: l.valor_centavos, aprovadoPor: l.aprovado_por },
      ]),
    ),
    conversas: new Map(leitura.conversas.map((l) => [l.id, l.estado])),
    avisosResolvidosPor: new Map(leitura.avisos.map((l) => [l.id, l.resolvido_por])),
  };
}
