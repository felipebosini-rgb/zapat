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
 * O `...0002` é da secretária (fatia 1.5a): o mesmo literal está em
 * `db/migracoes/20261223000001_secretaria.sql` (trigger `agendamentos_2_ator_secretaria` e
 * `secretaria_config_ator`); o teste S3 confere que os dois combinam.
 */

/** "O cliente, pelo link público": quem grava as marcações, cancelamentos e remarcações do link. */
export const ATOR_LINK_PUBLICO: ContaId = parseContaId("00000000-0000-4000-8000-000000000001");

/**
 * "A secretária": quem grava conversas, mensagens, histórico, chamadas, propostas, agendamentos e
 * avisos feitos por ela, seja no simulador ou no WhatsApp (a origem do agendamento é quem marcou,
 * não o canal). Nunca configura a si mesma (trigger `secretaria_config_ator`).
 */
export const ATOR_SECRETARIA: ContaId = parseContaId("00000000-0000-4000-8000-000000000002");

/**
 * "O aviso de mudança": quem atualiza a fila `avisos_email` (reserva do envio e resultado). Não é
 * conta e o banco não o conhece: nenhuma migração cita o literal, e `app.exigir_ator` só exige que
 * exista um ator. Por isso a fronteira é o teste estático `test/avisos-fronteira.test.ts` (AV-F):
 * o literal e `ATOR_AVISOS` só aparecem aqui e em `src/db/avisos-email.ts`. Veja docs/banco.md,
 * "Atores de sistema". (Fatia 2.1c-1, PR B, D21.)
 */
export const ATOR_AVISOS: ContaId = parseContaId("00000000-0000-4000-8000-000000000003");

/**
 * "O pagamento online": quem confirma, expira e libera os horários que exigem pagamento (fatia B1,
 * etapa 1). É o único ator que pode levar um agendamento de `proposto` a `confirmado` ou
 * `expirado`, e o único que grava pagamentos e devoluções. O mesmo literal está em
 * `db/migracoes/20270110000001_cobranca_na_reserva.sql` (gatilhos `agendamento_transicao`,
 * `agendamento_pagamento`, `so_pagamento` e as tabelas novas); o teste P-A confere que os dois
 * combinam.
 */
export const ATOR_PAGAMENTO: ContaId = parseContaId("00000000-0000-4000-8000-000000000004");
