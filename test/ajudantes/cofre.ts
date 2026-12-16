import { randomBytes } from "node:crypto";
import type pg from "pg";
import type { Executor } from "../../src/db/plataforma.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type ProvedorChaveMestra, provedorDoAmbiente } from "../../src/seguranca/chave-mestra.ts";

/** Chave mestra aleatória em base64 padrão (só para teste; nunca vai ao repositório). */
export const chaveMestraNova = (): string => randomBytes(32).toString("base64");

/** Provedor de teste com uma chave (e, opcionalmente, a anterior). */
export function provedorDeTeste(chave = chaveMestraNova(), anterior?: string): ProvedorChaveMestra {
  return provedorDoAmbiente({
    CHAVE_MESTRA: chave,
    ...(anterior === undefined ? {} : { CHAVE_MESTRA_ANTERIOR: anterior }),
  });
}

export interface LinhaDoCofre {
  readonly empresa_id: string;
  readonly versao: number;
  readonly chave_cifrada: Buffer;
  readonly mestra_id: string;
  readonly criada_em: Date;
  readonly recifrada_em: Date | null;
}

/** As linhas de `plataforma.chaves_empresa` (lidas como dono; o app não tem acesso à tabela). */
export async function linhasDoCofre(
  dono: pg.Client,
  empresaId?: EmpresaId,
): Promise<LinhaDoCofre[]> {
  const { rows } = await dono.query<LinhaDoCofre>(
    `SELECT empresa_id, versao, chave_cifrada, mestra_id, criada_em, recifrada_em
       FROM plataforma.chaves_empresa
      WHERE $1::uuid IS NULL OR empresa_id = $1
      ORDER BY empresa_id, versao`,
    [empresaId ?? null],
  );
  return rows;
}

/** Executor que conta (e guarda) o texto das consultas que passam por ele. */
export function contador(executor: Executor): Executor & { readonly textos: string[] } {
  const textos: string[] = [];
  return {
    textos,
    query(texto, valores) {
      textos.push(texto);
      return executor.query(texto, valores);
    },
  };
}
