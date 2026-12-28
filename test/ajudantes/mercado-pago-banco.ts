import { createHash, randomBytes } from "node:crypto";
import type { Cofre } from "../../src/db/chaves.ts";
import { criarCofre } from "../../src/db/chaves.ts";
import type { CredencialMp } from "../../src/db/mp-conexoes.ts";
import { ATOR_PAGAMENTO } from "../../src/dominio/atores.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { provedorDoAmbiente } from "../../src/seguranca/chave-mestra.ts";
import { type Ambiente, comoDonoAtor } from "./agenda.ts";
import { cifradoFalso, inserirPagamento, type Mundo } from "./pagamento.ts";

/** Ferramentas das conexões, conferências e devoluções do Mercado Pago no banco (fatia B1, PR B). Sem rede. */

/** Uma conta nova (uuid v7, como as contas da plataforma). */
export async function novaConta(a: Ambiente): Promise<ContaId> {
  const { rows } = await a.dono.query<{ id: string }>("SELECT uuidv7() AS id");
  return parseContaId(rows[0]?.id);
}

/**
 * Cofre com a chave mestra do ambiente de testes: a mesma que `semearEmpresa` usa para criar a chave
 * da empresa. Outra chave não decifraria o que já foi criado.
 */
export function cofreDeTeste(a: Ambiente): Cofre {
  return criarCofre({ executor: a.pool, provedor: provedorDoAmbiente(process.env) });
}

let sequenciaCredencial = 0;

/** Credencial em claro, com tokens únicos. Mesmo `mpUsuario` = mesma conta. */
export function credencialDeTeste(o: Partial<CredencialMp> = {}): CredencialMp {
  sequenciaCredencial += 1;
  return {
    mpUsuario: "1234567890",
    ambiente: "producao",
    acesso: `APP_USR-${randomBytes(24).toString("base64url")}-${sequenciaCredencial}`,
    renovacao: `TG-${randomBytes(24).toString("base64url")}-${sequenciaCredencial}`,
    expiraEmSegundos: 15_552_000,
    ...o,
  };
}

/** Hash de sessão de teste (32 bytes). */
export function sessaoDeTeste(): Buffer {
  return createHash("sha256").update(randomBytes(16)).digest();
}

/** Como dono: a conexão vence (apagar_chave_em no passado). */
export async function vencerApagar(
  a: Ambiente,
  empresa: EmpresaId,
  conexaoId: string,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      "UPDATE public.mp_conexoes SET apagar_chave_em = now() - interval '1 minute' WHERE empresa_id = $1 AND id = $2",
      [empresa, conexaoId],
    ),
  );
}

/** Como ator de pagamento: a chave passa a vencer daqui a `dias` (para o laço). */
export function chaveVenceEm(
  a: Ambiente,
  empresa: EmpresaId,
  conexaoId: string,
  dias: number,
): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `UPDATE public.mp_chaves SET expira_em = clock_timestamp() + make_interval(days => $3::integer)
          WHERE empresa_id = $1 AND conexao_id = $2`,
        [empresa, conexaoId, dias],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Como ator de pagamento: a conferência da cobrança vence agora (ou em `segundosDepois`). */
export function prepararConferencia(
  a: Ambiente,
  empresa: EmpresaId,
  cobrancaId: string,
  segundosDepois = -1,
): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `UPDATE public.cobrancas
            SET conferir_em = clock_timestamp() + make_interval(secs => $3::integer)
          WHERE empresa_id = $1 AND id = $2`,
        [empresa, cobrancaId, segundosDepois],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Como ator de pagamento: a reserva da conferência já passou (outro processo pode tomá-la). */
export function expirarReservaConferencia(
  a: Ambiente,
  empresa: EmpresaId,
  cobrancaId: string,
): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `UPDATE public.cobrancas SET conferindo_ate = clock_timestamp() - interval '1 second'
          WHERE empresa_id = $1 AND id = $2`,
        [empresa, cobrancaId],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/**
 * Como ator de pagamento: um pagamento que o MP mandou devolver (destino `devolver`) e a devolução
 * pendente dele, na mesma transação. Devolve os dois ids.
 */
export function semearDevolucao(
  a: Ambiente,
  empresa: EmpresaId,
  cobrancaId: string,
  valorCentavos = 8000,
): Promise<{ readonly pagamentoId: string; readonly devolucaoId: string }> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const pagamentoId = await inserirPagamento(tx, empresa, cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos,
      });
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, 'valor_diferente', $3)
         RETURNING id`,
        [empresa, pagamentoId, valorCentavos],
      );
      return { pagamentoId, devolucaoId: rows[0]?.id ?? "" };
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Como ator de pagamento: a devolução volta a valer agora (proxima_em no passado). */
export function devolucaoVencida(
  a: Ambiente,
  empresa: EmpresaId,
  devolucaoId: string,
): Promise<void> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      await tx.query(
        `UPDATE public.devolucoes SET proxima_em = clock_timestamp() - interval '1 second',
                enviando_ate = NULL
          WHERE empresa_id = $1 AND id = $2`,
        [empresa, devolucaoId],
      );
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Mundo de pagamento com a conexão trocada pela que `ligar` devolveu (que tem chave). */
export function comConexao(m: Mundo, conexaoId: string): Mundo {
  return { ...m, conexao: conexaoId };
}

/**
 * Uma tentativa de ligar no passo pedido, gravada pelo app com SQL direto (chaves de mentira, no
 * formato cifrado): para provar o gatilho e os CHECKs sem passar pelas funções de `mp-conexoes`.
 */
export async function autorizacaoNoPasso(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  passo: "criada" | "usada" | "autorizada",
  o: { mpUsuario?: string; ambiente?: "teste" | "producao" } = {},
): Promise<string> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.mp_autorizacoes
           (empresa_id, conta_id, estado_hash, sessao_hash, verificador, expira_em)
         VALUES ($1, $2, $3, $4, $5, now() + interval '5 minutes')
         RETURNING id`,
        [empresa, conta, sessaoDeTeste(), sessaoDeTeste(), cifradoFalso()],
      );
      const id = rows[0]?.id ?? "";
      if (passo !== "criada") {
        await tx.query(
          "UPDATE public.mp_autorizacoes SET usada_em = clock_timestamp() WHERE id = $1",
          [id],
        );
      }
      if (passo === "autorizada") {
        await tx.query(
          `UPDATE public.mp_autorizacoes
              SET mp_usuario = $2, ambiente = $3, acesso = $4, renovacao = $5,
                  conta_rotulo = $6, chave_expira_em = clock_timestamp() + interval '180 days'
            WHERE id = $1`,
          [
            id,
            o.mpUsuario ?? "222",
            o.ambiente ?? "producao",
            cifradoFalso(),
            cifradoFalso(),
            cifradoFalso(),
          ],
        );
      }
      return id;
    },
    { atorId: conta },
  );
}

/** Como dono: a espera fica `segundos` mais velha (autorizada_em e confirmar_ate juntos, pelo CHECK). */
export async function recuarEspera(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
  segundos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.mp_autorizacoes DISABLE TRIGGER mp_autorizacoes_2_transicao");
    await c.query(
      `UPDATE public.mp_autorizacoes
          SET autorizada_em = autorizada_em - make_interval(secs => $3::double precision),
              confirmar_ate = confirmar_ate - make_interval(secs => $3::double precision)
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, segundos],
    );
    await c.query("ALTER TABLE public.mp_autorizacoes ENABLE TRIGGER mp_autorizacoes_2_transicao");
  });
}

/** Como dono: a chave de acesso da espera vence daqui a `segundos` (negativo: já venceu). */
export async function vencerChaveDaEspera(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
  segundos = -1,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query("ALTER TABLE public.mp_autorizacoes DISABLE TRIGGER mp_autorizacoes_2_transicao");
    await c.query(
      `UPDATE public.mp_autorizacoes
          SET chave_expira_em = clock_timestamp() + make_interval(secs => $3::double precision)
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, segundos],
    );
    await c.query("ALTER TABLE public.mp_autorizacoes ENABLE TRIGGER mp_autorizacoes_2_transicao");
  });
}
