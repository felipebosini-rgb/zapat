import { DIAS_LINK_PUBLICO } from "../dominio/agenda.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { AmbienteMp } from "../dominio/pagamento.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { comEmpresa } from "./com-empresa.ts";

/**
 * Vitrine do link público de horários (fatia 1.3b). Roda SEM sessão: a rota acha a empresa por
 * `plataforma.empresaDoLink(codigo)` e, daí em diante, tudo passa por `comEmpresa(empresaId)` com a
 * RLS normal.
 *
 * R12 (docs/banco.md, "Regras para a 1.3b"): este módulo só importa `com-empresa.ts`,
 * `disponibilidade.ts` (que só lê `app.horarios_livres`) e `dominio/*`. NUNCA importa
 * `src/db/agenda.ts`, nunca chama `app.ocupacao` nem `app.motivo_fora_da_agenda`, e nunca recebe
 * `ignorar`, `agora`, duração nem passo. Todo SELECT lista as colunas; nunca `SELECT *`. Não sai
 * daqui descrição de serviço, endereço, título ou descrição de compromisso, cliente nem motivo.
 */

export { DIAS_LINK_PUBLICO } from "../dominio/agenda.ts";
export type { ConsultaGrade, HorarioDaGrade } from "./disponibilidade.ts";
export { gradeDoDia } from "./disponibilidade.ts";

export interface ServicoPublico {
  readonly id: string;
  readonly nome: string;
  readonly duracaoMin: number;
  /** Centavos (R13). `null` quando a empresa não mostra preços no link. */
  readonly precoCentavos: number | null;
}

export interface ProfissionalPublico {
  readonly id: string;
  readonly nome: string;
}

/** Nome da empresa, ou `null` se não existe. Nada além do nome (sem endereço). */
export async function nomeDaEmpresa(empresaId: EmpresaId): Promise<string | null> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ nome: string }>(
      "SELECT e.nome FROM public.empresas e WHERE e.id = $1::uuid",
      [empresaId],
    );
    return rows[0]?.nome ?? null;
  });
}

/**
 * Serviços ativos que algum profissional ativo faz (id, nome, duração e, só se `mostrarPrecos`, o
 * preço). Sem descrição. `mostrarPrecos` vem de `plataforma.empresaDoLink`, nunca da requisição.
 */
export async function servicosDoLink(
  empresaId: EmpresaId,
  mostrarPrecos: boolean,
): Promise<ServicoPublico[]> {
  const mostrar = mostrarPrecos === true;
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{
      id: string;
      nome: string;
      duracao_min: number;
      preco_centavos: number | null;
    }>(
      `SELECT s.id, s.nome, s.duracao_min,
              CASE WHEN $2::boolean AND s.tipo_preco = 'fixo' THEN s.preco_centavos END
                AS preco_centavos
         FROM public.servicos s
        WHERE s.empresa_id = $1::uuid AND s.ativo
          AND EXISTS (
            SELECT 1
              FROM public.profissionais_servicos ps
              JOIN public.profissionais p
                ON p.empresa_id = ps.empresa_id AND p.id = ps.profissional_id AND p.ativo
             WHERE ps.empresa_id = s.empresa_id AND ps.servico_id = s.id)
        ORDER BY lower(s.nome), s.id`,
      [empresaId, mostrar],
    );
    return rows.map((r) => ({
      id: r.id,
      nome: r.nome,
      duracaoMin: r.duracao_min,
      precoCentavos: mostrar ? r.preco_centavos : null,
    }));
  });
}

/** Um serviço que cobra ao reservar: o valor e se a conta do Mercado Pago do ambiente está ligada agora. */
export interface ServicoPagoDoLink {
  readonly valorCentavos: number;
  readonly disponivel: boolean;
}

/**
 * Os serviços do link que cobram ao reservar (`cobrar_online`), com o mesmo filtro de `servicosDoLink`
 * (ativo, com profissional ativo que o faz). `disponivel` = há conta `ligada` do `ambiente` pedido.
 * Nenhum dado da conta sai. O valor sai mesmo com os preços escondidos (decisão do Felipe, DF3): por
 * isso só a página de confirmar o usa, nunca a lista. `servicosDoLink` não muda.
 */
export async function servicosPagosDoLink(
  empresaId: EmpresaId,
  ambiente: AmbienteMp,
): Promise<ReadonlyMap<string, ServicoPagoDoLink>> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ id: string; preco_centavos: number; disponivel: boolean }>(
      `SELECT s.id, s.preco_centavos,
              EXISTS (
                SELECT 1 FROM public.mp_conexoes m
                 WHERE m.empresa_id = s.empresa_id AND m.estado = 'ligada' AND m.ambiente = $2
              ) AS disponivel
         FROM public.servicos s
        WHERE s.empresa_id = $1::uuid AND s.ativo AND s.cobrar_online
          AND EXISTS (
            SELECT 1
              FROM public.profissionais_servicos ps
              JOIN public.profissionais p
                ON p.empresa_id = ps.empresa_id AND p.id = ps.profissional_id AND p.ativo
             WHERE ps.empresa_id = s.empresa_id AND ps.servico_id = s.id)
        ORDER BY lower(s.nome), s.id`,
      [empresaId, ambiente],
    );
    return new Map(
      rows.map((r): [string, ServicoPagoDoLink] => [
        r.id,
        { valorCentavos: r.preco_centavos, disponivel: r.disponivel },
      ]),
    );
  });
}

/**
 * Profissionais ativos que fazem o serviço (id e nome). Lista vazia se o serviço não existe, está
 * inativo ou o id é inválido.
 */
export async function profissionaisDoServico(
  empresaId: EmpresaId,
  servicoId: string,
): Promise<ProfissionalPublico[]> {
  const servico = lerUuid(servicoId);
  if (servico === null) {
    return [];
  }
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ id: string; nome: string }>(
      `SELECT p.id, p.nome
         FROM public.profissionais p
         JOIN public.profissionais_servicos ps
           ON ps.empresa_id = p.empresa_id AND ps.profissional_id = p.id
         JOIN public.servicos s ON s.empresa_id = ps.empresa_id AND s.id = ps.servico_id
        WHERE p.empresa_id = $1::uuid AND p.ativo AND s.ativo AND s.id = $2::uuid
        ORDER BY lower(p.nome), p.id`,
      [empresaId, servico],
    );
    return rows.map((r) => ({ id: r.id, nome: r.nome }));
  });
}

/**
 * Dias "AAAA-MM-DD" que o link mostra: de hoje até hoje + 59 (`DIAS_LINK_PUBLICO` = 60), no fuso da
 * empresa e pelo relógio do banco. Lista vazia se a empresa não existe.
 */
export async function diasDoLink(empresaId: EmpresaId): Promise<string[]> {
  return comEmpresa(empresaId, async (tx) => {
    const { rows } = await tx.query<{ dia: string }>(
      `SELECT to_char(h.hoje + g.n, 'YYYY-MM-DD') AS dia
         FROM (SELECT (clock_timestamp() AT TIME ZONE e.fuso_horario)::date AS hoje
                 FROM public.empresas e WHERE e.id = $1::uuid) h
         CROSS JOIN generate_series(0, $2::int - 1) AS g(n)
        ORDER BY g.n`,
      [empresaId, DIAS_LINK_PUBLICO],
    );
    return rows.map((r) => r.dia);
  });
}
