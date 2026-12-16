import { type ContaId, parseContaId } from "./conta-id.ts";

/**
 * Atores de sistema: identificadores reservados que gravam na agenda sem ser uma conta de pessoa.
 * Não existem em `plataforma.contas`, não fazem login e não têm senha. Não colidem com conta real:
 * toda conta nasce com `uuidv7()` (versão 7), e estes são versão 4, variante 8. A auditoria
 * (`auditoria.ator_id`) não tem chave estrangeira, então o histórico aceita estes ids.
 *
 * O mesmo literal está em `db/migracoes/20261222000001_marcar_pelo_link.sql` (trigger
 * `agendamentos_1_ator_link` e `agendamentos_gestao_valida`): mudar um exige mudar o outro (o teste
 * M2 confere que os dois combinam). Veja docs/banco.md, "Atores de sistema".
 *
 * Reservado e ainda sem uso: `00000000-0000-4000-8000-000000000002`, para a secretária da 1.5.
 */

/** "O cliente, pelo link público": quem grava as marcações, cancelamentos e remarcações do link. */
export const ATOR_LINK_PUBLICO: ContaId = parseContaId("00000000-0000-4000-8000-000000000001");
