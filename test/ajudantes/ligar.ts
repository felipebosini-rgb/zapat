import type pg from "pg";
import type { ComEmpresa, Resultado, Transacao } from "../../src/db/com-empresa.ts";
import { criarSecretariaConfig } from "../../src/db/secretaria-config.ts";
import { criarSecretariaLigar, type SecretariaLigar } from "../../src/db/secretaria-ligar.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type Ambiente, comoDonoAtor } from "./agenda.ts";

/**
 * Ajudantes da ligação da secretária (fatia 2.1c-2, PR A). `ligarSecretaria` passa pelo caminho da
 * aplicação (o mesmo do painel); `forcarLigadaComoDono` contorna a aplicação (só para montar um
 * cenário: o gatilho do banco continua valendo, e nenhum aviso é gravado).
 */

/** A classe da trava de mudanças (a mesma de `db/mudancas-config.ts`). */
const CLASSE_TRAVA_MUDANCAS = 7306;

/** O módulo de ligação sobre o comEmpresa do teste (não o do pool padrão). */
export function ligacaoDe(a: Ambiente): SecretariaLigar {
  return criarSecretariaLigar({ comEmpresa: a.comEmpresa });
}

/**
 * Liga a secretária pelo caminho da aplicação. Dá nome à atendente se a empresa ainda não tem (o
 * mínimo pede). Falha se a empresa não tem o mínimo.
 */
export async function ligarSecretaria(a: Ambiente, empresa: EmpresaId): Promise<void> {
  const config = criarSecretariaConfig({ comEmpresa: a.comEmpresa });
  if ((await config.lerConfigSecretaria(empresa)).nomeAtendente === null) {
    await config.salvarConfigSecretaria(empresa, a.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: null,
    });
  }
  const r = await ligacaoDe(a).ligar(empresa, a.ator);
  if (!r.ok) {
    throw new Error("a empresa de teste não tem o mínimo para ligar");
  }
}

/** Liga a secretária como dono do banco, sem passar pela aplicação (nenhum aviso é gravado). */
export async function forcarLigadaComoDono(a: Ambiente, empresa: EmpresaId): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.secretaria_config SET ligada = true WHERE empresa_id = $1", [empresa]),
  );
}

export interface LinhaAvisoLigada {
  readonly conta_id: string;
  readonly estado: string;
  readonly tentativas: number;
  readonly conteudo: unknown;
  readonly erro: string | null;
}

/** Os avisos da primeira ligação da empresa (lidos como dono do banco, com a empresa no contexto). */
export async function avisosLigadaDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaAvisoLigada[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaAvisoLigada>(
      `SELECT conta_id, estado, tentativas, conteudo, erro
         FROM public.avisos_email
        WHERE tipo = 'ligada'
        ORDER BY criado_em, id`,
    );
    return rows;
  });
}

/** Dá nome à atendente (o primeiro item do mínimo), sem ligar. */
export async function darNomeAtendente(a: Ambiente, empresa: EmpresaId): Promise<void> {
  const config = criarSecretariaConfig({ comEmpresa: a.comEmpresa });
  const salvou = await config.salvarConfigSecretaria(empresa, a.ator, {
    nomeAtendente: "Ana",
    tom: "informal",
    informarPrecos: true,
    informacoesNegocio: null,
  });
  if (!salvou.ok) {
    throw new Error("nome da atendente recusado");
  }
}

/** Quando uma consulta é a que o gancho espera: o texto e os valores dela. */
export type Casa = (texto: string, valores?: readonly unknown[]) => boolean;

/**
 * Um `comEmpresa` que, logo depois da PRIMEIRA consulta que `casa` aceita (uma vez só, em qualquer
 * transação deste `comEmpresa`), roda `gancho` com a transação ainda aberta e só então devolve o
 * resultado à aplicação. É como se outra sessão tivesse agido nesse ponto da leitura.
 */
export function comEmpresaComGancho(
  a: Ambiente,
  casa: Casa,
  gancho: (tx: Transacao, empresa: EmpresaId) => Promise<void>,
): ComEmpresa {
  let usado = false;
  return (empresaId, fn, opcoes) =>
    a.comEmpresa(
      empresaId,
      (tx) =>
        fn({
          async query<L extends pg.QueryResultRow = pg.QueryResultRow>(
            texto: string,
            valores?: readonly unknown[],
          ): Promise<Resultado<L>> {
            const resultado = await tx.query<L>(texto, valores);
            if (!usado && casa(texto, valores)) {
              usado = true;
              await gancho(tx, empresaId);
            }
            return resultado;
          },
        }),
      opcoes,
    );
}

/**
 * A trava da empresa (7306) segurada pela PRIMEIRA transação que a pegar: o `comEmpresa` anota o id
 * da sessão e espera `soltar()`. Quem vier depois fica bloqueado até lá (`esperarBloqueioPor`).
 * Chame `soltar()` sempre (num `finally`), senão a transação fica aberta.
 */
export function travaQueSeSegura(a: Ambiente): {
  readonly comEmpresa: ComEmpresa;
  readonly pid: Promise<number>;
  soltar(): void;
} {
  let liberar: () => void = () => undefined;
  const solta = new Promise<void>((r) => {
    liberar = r;
  });
  let anotarPid: (pid: number) => void = () => undefined;
  const pid = new Promise<number>((r) => {
    anotarPid = r;
  });
  // A trava 7306 (a de mudanças e de ligação). As outras classes (7305, a conversa do dono) não contam.
  const casa: Casa = (texto, valores) =>
    texto.includes("pg_advisory_xact_lock") && valores?.[0] === CLASSE_TRAVA_MUDANCAS;
  const comEmpresa = comEmpresaComGancho(a, casa, async (tx) => {
    const { rows } = await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    anotarPid(rows[0]?.pid ?? 0);
    await solta;
  });
  return { comEmpresa, pid, soltar: () => liberar() };
}
