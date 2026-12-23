import { ATOR_PAGAMENTO } from "../dominio/atores.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  ADIAR_PARADA_H,
  type AmbienteMp,
  DIAS_GUARDA_CHAVE,
  RESERVA_TAREFA_S,
  VALIDADE_AUTORIZACAO_MIN,
} from "../dominio/pagamento.ts";
import { gerarCodigoLink, gerarToken, pareceCodigoLink, sha256 } from "../seguranca/token.ts";
import type { Cofre } from "./chaves.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * A conexão com a conta do Mercado Pago (fatia B1, PR B, etapa 1): ligar, trocar, desligar, guardar
 * as chaves cifradas e renovar. Só banco, sem rede: quem troca código e renova com o MP é a camada de
 * cima, que chama estas funções com as credenciais já lidas.
 *
 * Ordem das travas (nunca voltar atrás): empresa, conexões (por id), chaves, cobranças, devoluções.
 * Toda hora vem do banco (`clock_timestamp()`), nunca do Node. Erro inesperado vira `ErroPagamentos`
 * com código fixo; a mensagem do banco nunca é lida nem sai.
 *
 * REGRA DO COFRE: `cofre.daEmpresa` roda ANTES de `comEmpresa` (veja `src/db/chaves.ts`). Por isso
 * cada função que cifra ou decifra pega o cifrador primeiro.
 */

/** Dias antes do vencimento em que o laço começa a renovar a chave (a chave dura 180 dias). */
const DIAS_ANTES_DE_RENOVAR = 30;

/**
 * Espera, em minutos, depois de uma renovação que falhou por causa passageira. Curta: quem está pagando
 * não pode esperar uma hora por uma queda de instantes (um 401 nesse meio-tempo ficaria preso).
 */
const ESPERA_PASSAGEIRA_MIN = 5;

/**
 * Validade (60 dias, em segundos) até a qual uma chave ganha espera de fila. É o dobro da folga da
 * fila (30 dias): a espera (metade da validade) e a folga se encontram sem degrau.
 */
const VALIDADE_COM_ESPERA_S = 60 * 24 * 60 * 60;

/**
 * Espera de uma chave nova, em segundos: metade da validade (para baixo, no mínimo 60 s) quando ela
 * dura até 60 dias; `null` (sem espera) acima disso. A fila confere `greatest(expira_em - 30 dias,
 * renovando_ate)`: sem a espera, uma chave de 6 h já nasceria "a renovar" e o laço renovaria sem parar.
 */
function esperaDaChaveS(expiraEmSegundos: number): number | null {
  if (expiraEmSegundos > VALIDADE_COM_ESPERA_S) {
    return null;
  }
  return Math.max(60, Math.floor(expiraEmSegundos / 2));
}

const FORMATO_MP_USUARIO = /^[0-9]{1,20}$/;

/** Credencial que a camada do MP entrega depois de trocar o código ou renovar. Em claro. */
export interface CredencialMp {
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly acesso: string;
  readonly renovacao: string;
  readonly expiraEmSegundos: number;
}

/** Tentativa de ligar a conta: o código de estado (vai ao link) e o verificador PKCE (fica no servidor). */
export interface Autorizacao {
  readonly estado: string;
  readonly verificador: string;
}

export interface SituacaoConexao {
  readonly conexaoId: string;
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly estado: "ligada" | "sem_acesso";
  readonly problema: string | null;
  readonly ligadaEm: Date;
}

export interface ChaveDaConexao {
  readonly acesso: string;
  readonly versao: number;
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly parada: boolean;
  readonly problema: string | null;
}

/** A reserva de uma renovação: a versão lida e o instante da reserva (texto, com microssegundos). */
export interface ReservaRenovacao {
  readonly versao: number;
  readonly reserva: string;
}

export type ResultadoRenovacao =
  | {
      readonly tipo: "reservada";
      readonly renovacao: string;
      readonly versao: number;
      readonly reserva: string;
    }
  | { readonly tipo: "versao_nova" }
  | { readonly tipo: "ocupada" }
  | { readonly tipo: "ainda_nao" }
  | { readonly tipo: "sem_chave" }
  | { readonly tipo: "parada" };

export type ResultadoApagar = "apagada" | "ainda_nao" | "nada_a_fazer";

export interface MpConexoes {
  /** Cria a tentativa de ligar a conta (ator: a pessoa que clicou). Vale 10 minutos, uma vez. */
  iniciarAutorizacao(
    empresaId: EmpresaId,
    dados: { readonly contaId: ContaId; readonly sessaoHash: Uint8Array },
  ): Promise<Autorizacao>;
  /** Consome a tentativa (uma vez só). `null` se não existe, já foi usada, expirou ou não é desta pessoa. */
  consumirAutorizacao(
    empresaId: EmpresaId,
    dados: { readonly contaId: ContaId; readonly sessaoHash: Uint8Array; readonly estado: string },
  ): Promise<{ readonly verificador: string } | null>;
  /** Liga a conta (ator: a pessoa). Troca a anterior para `encerrando`. Mesma conta: revive a linha. */
  ligar(
    empresaId: EmpresaId,
    contaId: ContaId,
    credencial: CredencialMp,
  ): Promise<{ readonly conexaoId: string; readonly trocou: boolean }>;
  /** Desliga (ator: a pessoa): ligada e sem acesso viram `encerrando`. `false` se não havia nenhuma. */
  desligar(empresaId: EmpresaId, contaId: ContaId): Promise<boolean>;
  /** A conta ligada; sem ela, a sem acesso mais recente; senão `null`. Só leitura. */
  situacao(empresaId: EmpresaId): Promise<SituacaoConexao | null>;
  /** A chave de acesso decifrada. `null` se a conexão não existe ou a chave foi apagada. */
  chave(empresaId: EmpresaId, conexaoId: string): Promise<ChaveDaConexao | null>;
  /**
   * Reserva a renovação (ator: pagamento). `versao` nula = a tarefa do laço, que só age quando a chave
   * já venceu para renovar (30 dias antes ou depois da reserva que falhou).
   */
  reservarRenovacao(
    empresaId: EmpresaId,
    conexaoId: string,
    versao: number | null,
  ): Promise<ResultadoRenovacao>;
  /** Grava a renovação se a reserva ainda é a mesma e a credencial é da mesma conta. */
  gravarRenovacao(
    empresaId: EmpresaId,
    conexaoId: string,
    reserva: ReservaRenovacao,
    credencial: CredencialMp,
  ): Promise<boolean>;
  /** Registra uma falha da renovação (passageira: tenta em 5 min; recusada: em 24 h e aviso). */
  falhaRenovacao(
    empresaId: EmpresaId,
    conexaoId: string,
    reserva: ReservaRenovacao,
    tipo: "passageira" | "recusada",
  ): Promise<boolean>;
  /** O MP recusou a chave em uso: a conexão vira `sem_acesso` (ou só ganha o problema, se encerrando). */
  marcarSemAcesso(empresaId: EmpresaId, conexaoId: string, versao: number): Promise<boolean>;
  /** Apaga a chave de uma conta encerrada, quando não há nada pendente dela. */
  apagarChave(empresaId: EmpresaId, conexaoId: string): Promise<ResultadoApagar>;
}

export interface OpcoesMpConexoes {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

interface LinhaConexaoTravada {
  readonly id: string;
  readonly mp_usuario: string;
  readonly ambiente: AmbienteMp;
  readonly estado: string;
}

function ehHashDeSessao(valor: Uint8Array): boolean {
  return valor.length === 32;
}

function ehCredencialValida(credencial: CredencialMp): boolean {
  return (
    FORMATO_MP_USUARIO.test(credencial.mpUsuario) &&
    (credencial.ambiente === "teste" || credencial.ambiente === "producao") &&
    credencial.acesso.length > 0 &&
    credencial.renovacao.length > 0 &&
    Number.isSafeInteger(credencial.expiraEmSegundos) &&
    credencial.expiraEmSegundos > 0
  );
}

/** Erro sem a mensagem do banco; código fixo. Erros do próprio ErroPagamentos passam como estão. */
async function executar<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (erro) {
    if (erro instanceof ErroPagamentos) {
      throw erro;
    }
    throw new ErroPagamentos("erro_interno", { cause: erro });
  }
}

/** Trava a empresa (SHARE para quem só troca de conta; NO KEY UPDATE para ligar, em fila). */
async function travarEmpresa(
  tx: Transacao,
  empresaId: EmpresaId,
  modo: "SHARE" | "NO KEY UPDATE",
): Promise<void> {
  const trava = modo === "SHARE" ? "FOR SHARE" : "FOR NO KEY UPDATE";
  await tx.query(`SELECT 1 FROM public.empresas WHERE id = $1 ${trava}`, [empresaId]);
}

/** Trava todas as conexões da empresa, por id (a ordem é a mesma sempre). */
async function travarConexoes(tx: Transacao, empresaId: EmpresaId): Promise<LinhaConexaoTravada[]> {
  const { rows } = await tx.query<LinhaConexaoTravada>(
    `SELECT id, mp_usuario, ambiente, estado
       FROM public.mp_conexoes
      WHERE empresa_id = $1
      ORDER BY id
        FOR UPDATE`,
    [empresaId],
  );
  return rows;
}

/** Trava uma conexão pelo id. `null` se não existe nesta empresa. */
async function travarConexao(
  tx: Transacao,
  empresaId: EmpresaId,
  conexaoId: string,
): Promise<LinhaConexaoTravada | null> {
  const { rows } = await tx.query<LinhaConexaoTravada>(
    `SELECT id, mp_usuario, ambiente, estado
       FROM public.mp_conexoes
      WHERE empresa_id = $1 AND id = $2
        FOR UPDATE`,
    [empresaId, conexaoId],
  );
  return rows[0] ?? null;
}

/**
 * Acorda o que estava parado DESTA conexão: as conferências (também a que tem aviso ainda não
 * consultado, mesmo sem `conferir_em`: é o aviso que chegou com a conta desligada) e as devoluções
 * pendentes. As falhas não: quem as reabre é a troca de conta (`ligar`).
 */
async function acordarConexao(
  tx: Transacao,
  empresaId: EmpresaId,
  conexaoId: string,
): Promise<void> {
  await tx.query(
    `UPDATE public.cobrancas c
        SET conferir_em = clock_timestamp()
      WHERE c.empresa_id = $1 AND c.conexao_id = $2
        AND (c.conferir_em IS NOT NULL
             OR EXISTS (SELECT 1 FROM public.cobrancas_avisos a
                         WHERE a.empresa_id = c.empresa_id AND a.cobranca_id = c.id
                           AND a.consultado_em IS NULL))`,
    [empresaId, conexaoId],
  );
  await tx.query(
    `UPDATE public.devolucoes d
        SET proxima_em = clock_timestamp()
       FROM public.pagamentos p
       JOIN public.cobrancas c ON c.empresa_id = p.empresa_id AND c.id = p.cobranca_id
      WHERE d.empresa_id = $1 AND c.conexao_id = $2
        AND d.empresa_id = p.empresa_id AND d.pagamento_id = p.id
        AND d.estado = 'pendente'`,
    [empresaId, conexaoId],
  );
}

/** Há outra conta ligada na empresa, além desta? */
async function haOutraLigada(
  tx: Transacao,
  empresaId: EmpresaId,
  conexaoId: string,
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM public.mp_conexoes
      WHERE empresa_id = $1 AND estado = 'ligada' AND id <> $2`,
    [empresaId, conexaoId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Fábrica das conexões do Mercado Pago sobre o `comEmpresa` e o cofre injetados (os testes passam
 * os seus; a aplicação, os padrões).
 */
export function criarMpConexoes({ comEmpresa, cofre }: OpcoesMpConexoes): MpConexoes {
  return {
    iniciarAutorizacao(empresaId, dados) {
      return executar(async () => {
        if (!ehHashDeSessao(dados.sessaoHash)) {
          throw new ErroPagamentos("dado_incoerente");
        }
        const cifrador = await cofre.daEmpresa(empresaId);
        const estado = gerarCodigoLink();
        const verificador = gerarToken();
        const verificadorCifrado = cifrador.cifrar("mp_autorizacoes.verificador", verificador);
        await comEmpresa(
          empresaId,
          async (tx) => {
            // criado_em e expira_em saem do mesmo instante: o CHECK exige expira_em = criado_em + 10 min.
            await tx.query(
              `INSERT INTO public.mp_autorizacoes
                 (empresa_id, conta_id, estado_hash, sessao_hash, verificador, criado_em, expira_em)
               SELECT $1::uuid, $2::uuid, $3::bytea, $4::bytea, $5::bytea, t.agora,
                      t.agora + make_interval(mins => $6::integer)
                 FROM (SELECT clock_timestamp() AS agora) t`,
              [
                empresaId,
                dados.contaId,
                sha256(estado),
                Buffer.from(dados.sessaoHash),
                verificadorCifrado,
                VALIDADE_AUTORIZACAO_MIN,
              ],
            );
          },
          { atorId: dados.contaId },
        );
        return { estado, verificador };
      });
    },

    consumirAutorizacao(empresaId, dados) {
      // Formato errado: nem vai ao banco (o estado não pode bater com nenhuma linha).
      if (!pareceCodigoLink(dados.estado) || !ehHashDeSessao(dados.sessaoHash)) {
        return Promise.resolve(null);
      }
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(
          empresaId,
          async (tx) => {
            const { rows } = await tx.query<{ verificador: Buffer }>(
              `UPDATE public.mp_autorizacoes
                  SET usada_em = clock_timestamp()
                WHERE empresa_id = $1 AND estado_hash = $2::bytea AND sessao_hash = $3::bytea
                  AND conta_id = $4::uuid AND usada_em IS NULL AND expira_em > clock_timestamp()
                RETURNING verificador`,
              [empresaId, sha256(dados.estado), Buffer.from(dados.sessaoHash), dados.contaId],
            );
            const linha = rows[0];
            if (linha === undefined) {
              return null;
            }
            return {
              verificador: cifrador.decifrar("mp_autorizacoes.verificador", linha.verificador),
            };
          },
          { atorId: dados.contaId },
        );
      });
    },

    ligar(empresaId, contaId, credencial) {
      return executar(async () => {
        if (!ehCredencialValida(credencial)) {
          throw new ErroPagamentos("dado_incoerente");
        }
        const cifrador = await cofre.daEmpresa(empresaId);
        const acessoCifrado = cifrador.cifrar("mp_chaves.acesso", credencial.acesso);
        const renovacaoCifrada = cifrador.cifrar("mp_chaves.renovacao", credencial.renovacao);
        return comEmpresa(
          empresaId,
          async (tx) => {
            // Duas ligações da mesma empresa ficam em fila aqui.
            await travarEmpresa(tx, empresaId, "NO KEY UPDATE");
            const conexoes = await travarConexoes(tx, empresaId);

            // As outras contas saem antes (o índice único só aceita uma ligada). Guardam a chave
            // mais 30 dias, para um pagamento ou aviso tardio ainda poder ser devolvido.
            const { rowCount: trocadas } = await tx.query(
              `UPDATE public.mp_conexoes
                  SET estado = 'encerrando',
                      apagar_chave_em = clock_timestamp() + make_interval(days => $4::integer)
                WHERE empresa_id = $1 AND estado IN ('ligada', 'sem_acesso')
                  AND NOT (mp_usuario = $2 AND ambiente = $3)`,
              [empresaId, credencial.mpUsuario, credencial.ambiente, DIAS_GUARDA_CHAVE],
            );

            // A mesma conta (mesmo usuário e ambiente, em qualquer estado) revive a mesma linha.
            const mesma = conexoes.find(
              (c) => c.mp_usuario === credencial.mpUsuario && c.ambiente === credencial.ambiente,
            );
            let conexaoId: string;
            if (mesma !== undefined) {
              conexaoId = mesma.id;
              await tx.query(
                `UPDATE public.mp_conexoes
                    SET estado = 'ligada', ligada_por = $3::uuid, ligada_em = clock_timestamp(),
                        problema = NULL, apagar_chave_em = NULL
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, conexaoId, contaId],
              );
            } else {
              const { rows } = await tx.query<{ id: string }>(
                `INSERT INTO public.mp_conexoes
                   (empresa_id, mp_usuario, ambiente, estado, ligada_por, ligada_em)
                 VALUES ($1, $2, $3, 'ligada', $4::uuid, clock_timestamp())
                 RETURNING id`,
                [empresaId, credencial.mpUsuario, credencial.ambiente, contaId],
              );
              const id = rows[0]?.id;
              if (id === undefined) {
                throw new ErroPagamentos("estado_inconsistente");
              }
              conexaoId = id;
            }

            // Chave: atualiza (versão nova) ou insere. A espera é a de `esperaDaChaveS`.
            const espera = esperaDaChaveS(credencial.expiraEmSegundos);
            const { rowCount: atualizadas } = await tx.query(
              `UPDATE public.mp_chaves
                  SET acesso = $3::bytea, renovacao = $4::bytea,
                      expira_em = clock_timestamp() + make_interval(secs => $5::integer),
                      versao = versao + 1,
                      renovando_ate = CASE WHEN $6::integer IS NULL THEN NULL
                                           ELSE clock_timestamp() + make_interval(secs => $6::integer) END
                WHERE empresa_id = $1 AND conexao_id = $2`,
              [
                empresaId,
                conexaoId,
                acessoCifrado,
                renovacaoCifrada,
                credencial.expiraEmSegundos,
                espera,
              ],
            );
            if ((atualizadas ?? 0) === 0) {
              await tx.query(
                `INSERT INTO public.mp_chaves
                   (conexao_id, empresa_id, acesso, renovacao, expira_em, renovando_ate)
                 VALUES ($1, $2, $3::bytea, $4::bytea,
                         clock_timestamp() + make_interval(secs => $5::integer),
                         CASE WHEN $6::integer IS NULL THEN NULL
                              ELSE clock_timestamp() + make_interval(secs => $6::integer) END)`,
                [
                  conexaoId,
                  empresaId,
                  acessoCifrado,
                  renovacaoCifrada,
                  credencial.expiraEmSegundos,
                  espera,
                ],
              );
            }

            await acordarConexao(tx, empresaId, conexaoId);
            await tx.query(
              `UPDATE public.devolucoes d
                  SET estado = 'pendente', rodada = d.rodada + 1, proxima_em = clock_timestamp()
                 FROM public.pagamentos p
                 JOIN public.cobrancas c ON c.empresa_id = p.empresa_id AND c.id = p.cobranca_id
                WHERE d.empresa_id = $1 AND c.conexao_id = $2
                  AND d.empresa_id = p.empresa_id AND d.pagamento_id = p.id
                  AND d.estado = 'falhou'`,
              [empresaId, conexaoId],
            );

            return { conexaoId, trocou: (trocadas ?? 0) > 0 };
          },
          { atorId: contaId },
        );
      });
    },

    desligar(empresaId, contaId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            await travarEmpresa(tx, empresaId, "SHARE");
            await travarConexoes(tx, empresaId);
            const { rowCount } = await tx.query(
              `UPDATE public.mp_conexoes
                  SET estado = 'encerrando',
                      apagar_chave_em = clock_timestamp() + make_interval(days => $2::integer)
                WHERE empresa_id = $1 AND estado IN ('ligada', 'sem_acesso')`,
              [empresaId, DIAS_GUARDA_CHAVE],
            );
            return (rowCount ?? 0) > 0;
          },
          { atorId: contaId },
        ),
      );
    },

    situacao(empresaId) {
      return executar(() =>
        comEmpresa(empresaId, async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            mp_usuario: string;
            ambiente: AmbienteMp;
            estado: "ligada" | "sem_acesso";
            problema: string | null;
            ligada_em: Date;
          }>(
            `SELECT id, mp_usuario, ambiente, estado, problema, ligada_em
               FROM public.mp_conexoes
              WHERE empresa_id = $1 AND estado IN ('ligada', 'sem_acesso')
              ORDER BY (estado = 'ligada') DESC, ligada_em DESC
              LIMIT 1`,
            [empresaId],
          );
          const l = rows[0];
          if (l === undefined) {
            return null;
          }
          return {
            conexaoId: l.id,
            mpUsuario: l.mp_usuario,
            ambiente: l.ambiente,
            estado: l.estado,
            problema: l.problema,
            ligadaEm: l.ligada_em,
          };
        }),
      );
    },

    chave(empresaId, conexaoId) {
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(empresaId, async (tx) => {
          const { rows } = await tx.query<{
            versao: number;
            acesso: Buffer | null;
            mp_usuario: string;
            ambiente: AmbienteMp;
            estado: string;
            problema: string | null;
          }>(
            `SELECT c.versao, c.acesso, m.mp_usuario, m.ambiente, m.estado, m.problema
               FROM public.mp_chaves c
               JOIN public.mp_conexoes m ON m.empresa_id = c.empresa_id AND m.id = c.conexao_id
              WHERE c.empresa_id = $1 AND c.conexao_id = $2`,
            [empresaId, conexaoId],
          );
          const l = rows[0];
          if (l === undefined || l.acesso === null) {
            return null;
          }
          return {
            acesso: cifrador.decifrar("mp_chaves.acesso", l.acesso),
            versao: l.versao,
            mpUsuario: l.mp_usuario,
            ambiente: l.ambiente,
            parada: l.estado === "sem_acesso" || l.problema === "sem_acesso",
            problema: l.problema,
          };
        });
      });
    },

    reservarRenovacao(empresaId, conexaoId, versao) {
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoRenovacao> => {
            const { rows } = await tx.query<{
              versao: number;
              acesso: Buffer | null;
              renovacao: Buffer | null;
              vencida: boolean;
              ocupada: boolean;
              espera_curta: boolean | null;
              estado: string;
              problema: string | null;
            }>(
              `SELECT c.versao, c.acesso, c.renovacao,
                      greatest(c.expira_em - make_interval(days => $3::integer), c.renovando_ate)
                        <= clock_timestamp() AS vencida,
                      c.renovando_ate > clock_timestamp() AS ocupada,
                      c.renovando_ate <= clock_timestamp() + make_interval(mins => $4::integer)
                        AS espera_curta,
                      m.estado, m.problema
                 FROM public.mp_chaves c
                 JOIN public.mp_conexoes m ON m.empresa_id = c.empresa_id AND m.id = c.conexao_id
                WHERE c.empresa_id = $1 AND c.conexao_id = $2
                  FOR UPDATE OF c`,
              [empresaId, conexaoId, DIAS_ANTES_DE_RENOVAR, ESPERA_PASSAGEIRA_MIN],
            );
            const l = rows[0];
            if (l === undefined || l.acesso === null || l.renovacao === null) {
              return { tipo: "sem_chave" };
            }
            const laco = versao === null;
            if (laco && !l.vencida) {
              return { tipo: "ainda_nao" };
            }
            if (!laco && l.versao !== versao) {
              return { tipo: "versao_nova" };
            }
            // No 401 só a espera curta conta: a da fila (metade da validade) faria uma chave de 6 h que
            // o MP recusou parecer "em uso" por 3 h, sem renovar.
            if (l.ocupada && (laco || l.espera_curta)) {
              return { tipo: "ocupada" };
            }
            if (l.estado === "sem_acesso" || l.problema === "sem_acesso") {
              // O laço só volta a tentar depois de 24 h; quem pediu à mão não grava nada.
              if (laco) {
                await tx.query(
                  `UPDATE public.mp_chaves
                      SET renovando_ate = clock_timestamp() + make_interval(hours => $3::integer)
                    WHERE empresa_id = $1 AND conexao_id = $2`,
                  [empresaId, conexaoId, ADIAR_PARADA_H],
                );
              }
              return { tipo: "parada" };
            }
            const { rows: reservadas } = await tx.query<{ reserva: string }>(
              `UPDATE public.mp_chaves
                  SET renovando_ate = clock_timestamp() + make_interval(secs => $3::integer)
                WHERE empresa_id = $1 AND conexao_id = $2
                RETURNING renovando_ate::text AS reserva`,
              [empresaId, conexaoId, RESERVA_TAREFA_S],
            );
            const reserva = reservadas[0]?.reserva;
            if (reserva === undefined) {
              throw new ErroPagamentos("estado_inconsistente");
            }
            return {
              tipo: "reservada",
              renovacao: cifrador.decifrar("mp_chaves.renovacao", l.renovacao),
              versao: l.versao,
              reserva,
            };
          },
          { atorId: ATOR_PAGAMENTO },
        );
      });
    },

    gravarRenovacao(empresaId, conexaoId, reserva, credencial) {
      return executar(async () => {
        if (!ehCredencialValida(credencial)) {
          throw new ErroPagamentos("dado_incoerente");
        }
        const cifrador = await cofre.daEmpresa(empresaId);
        const acessoCifrado = cifrador.cifrar("mp_chaves.acesso", credencial.acesso);
        const renovacaoCifrada = cifrador.cifrar("mp_chaves.renovacao", credencial.renovacao);
        return comEmpresa(
          empresaId,
          async (tx) => {
            // Empresa antes da conexão (a ordem das travas). SHARE: só corre com a ligação de outra conta
            // (que toma NO KEY UPDATE), para que duas contas `ligada` nunca apareçam juntas.
            await travarEmpresa(tx, empresaId, "SHARE");
            const conexao = await travarConexao(tx, empresaId, conexaoId);
            if (conexao === null) {
              return false;
            }
            const { rows } = await tx.query<{ versao: number; reserva: string | null }>(
              `SELECT versao, renovando_ate::text AS reserva
                 FROM public.mp_chaves
                WHERE empresa_id = $1 AND conexao_id = $2
                  FOR UPDATE`,
              [empresaId, conexaoId],
            );
            const chave = rows[0];
            // A cerca: mesma versão, mesma reserva, e a conta é a mesma. Senão, a chave é de outra vez.
            if (
              chave === undefined ||
              chave.versao !== reserva.versao ||
              chave.reserva !== reserva.reserva ||
              conexao.mp_usuario !== credencial.mpUsuario ||
              conexao.ambiente !== credencial.ambiente
            ) {
              return false;
            }
            const espera = esperaDaChaveS(credencial.expiraEmSegundos);
            await tx.query(
              `UPDATE public.mp_chaves
                  SET acesso = $3::bytea, renovacao = $4::bytea,
                      expira_em = clock_timestamp() + make_interval(secs => $5::integer),
                      versao = versao + 1,
                      renovando_ate = CASE WHEN $6::integer IS NULL THEN NULL
                                           ELSE clock_timestamp() + make_interval(secs => $6::integer) END
                WHERE empresa_id = $1 AND conexao_id = $2`,
              [
                empresaId,
                conexaoId,
                acessoCifrado,
                renovacaoCifrada,
                credencial.expiraEmSegundos,
                espera,
              ],
            );
            // Sem acesso volta a ligada (se outra conta não estiver ligada: então fica como está); a
            // encerrando segue encerrando. Nas duas, o problema sai e as tarefas paradas acordam.
            const sem = conexao.estado === "sem_acesso";
            if (sem && (await haOutraLigada(tx, empresaId, conexaoId))) {
              return true;
            }
            await tx.query(
              `UPDATE public.mp_conexoes
                  SET problema = NULL,
                      estado = CASE WHEN estado = 'sem_acesso' THEN 'ligada' ELSE estado END
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, conexaoId],
            );
            if (sem || conexao.estado === "encerrando") {
              await acordarConexao(tx, empresaId, conexaoId);
            }
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        );
      });
    },

    falhaRenovacao(empresaId, conexaoId, reserva, tipo) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            const conexao = await travarConexao(tx, empresaId, conexaoId);
            if (conexao === null) {
              return false;
            }
            const { rows } = await tx.query<{ versao: number; reserva: string | null }>(
              `SELECT versao, renovando_ate::text AS reserva
                 FROM public.mp_chaves
                WHERE empresa_id = $1 AND conexao_id = $2
                  FOR UPDATE`,
              [empresaId, conexaoId],
            );
            const chave = rows[0];
            if (
              chave === undefined ||
              chave.versao !== reserva.versao ||
              chave.reserva !== reserva.reserva
            ) {
              return false;
            }
            if (tipo === "passageira") {
              await tx.query(
                `UPDATE public.mp_chaves
                    SET renovando_ate = clock_timestamp() + make_interval(mins => $3::integer)
                  WHERE empresa_id = $1 AND conexao_id = $2`,
                [empresaId, conexaoId, ESPERA_PASSAGEIRA_MIN],
              );
            } else {
              await tx.query(
                `UPDATE public.mp_chaves
                    SET renovando_ate = clock_timestamp() + make_interval(hours => $3::integer)
                  WHERE empresa_id = $1 AND conexao_id = $2`,
                [empresaId, conexaoId, ADIAR_PARADA_H],
              );
              await tx.query(
                `UPDATE public.mp_conexoes SET problema = 'renovacao_recusada'
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, conexaoId],
              );
            }
            return true;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    marcarSemAcesso(empresaId, conexaoId, versao) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            const conexao = await travarConexao(tx, empresaId, conexaoId);
            if (conexao === null) {
              return false;
            }
            const { rows } = await tx.query<{ versao: number }>(
              `SELECT versao FROM public.mp_chaves
                WHERE empresa_id = $1 AND conexao_id = $2
                  FOR UPDATE`,
              [empresaId, conexaoId],
            );
            // Versão nova: a conta foi religada depois que a chave antiga falhou. Não se marca nada.
            if (rows[0]?.versao !== versao) {
              return false;
            }
            if (conexao.estado === "ligada") {
              await tx.query(
                `UPDATE public.mp_conexoes SET estado = 'sem_acesso', problema = 'sem_acesso'
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, conexaoId],
              );
              return true;
            }
            if (conexao.estado === "encerrando" || conexao.estado === "sem_acesso") {
              await tx.query(
                "UPDATE public.mp_conexoes SET problema = 'sem_acesso' WHERE empresa_id = $1 AND id = $2",
                [empresaId, conexaoId],
              );
              return true;
            }
            return false;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    apagarChave(empresaId, conexaoId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoApagar> => {
            const { rows } = await tx.query<{
              estado: string;
              vencida: boolean;
            }>(
              `SELECT estado, apagar_chave_em <= clock_timestamp() AS vencida
                 FROM public.mp_conexoes
                WHERE empresa_id = $1 AND id = $2
                  FOR UPDATE`,
              [empresaId, conexaoId],
            );
            const conexao = rows[0];
            if (conexao === undefined || conexao.estado !== "encerrando") {
              return "nada_a_fazer";
            }
            if (!conexao.vencida) {
              return "ainda_nao";
            }
            await tx.query(
              "SELECT 1 FROM public.mp_chaves WHERE empresa_id = $1 AND conexao_id = $2 FOR UPDATE",
              [empresaId, conexaoId],
            );
            // Algo ainda depende da chave: uma cobrança aberta, uma cobrança recém-criada (que pode
            // virar endereço) ou uma devolução pendente ou falha. Adia 24 h.
            const { rows: pendencias } = await tx.query<{ bloqueada: boolean }>(
              `SELECT (
                 EXISTS (SELECT 1 FROM public.cobrancas c
                          WHERE c.empresa_id = $1 AND c.conexao_id = $2
                            AND (c.estado = 'aguardando'
                                 OR (c.estado = 'criando'
                                     AND c.criado_em > clock_timestamp() - interval '1 day')))
                 OR EXISTS (SELECT 1 FROM public.devolucoes d
                              JOIN public.pagamentos p
                                ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
                              JOIN public.cobrancas c
                                ON c.empresa_id = p.empresa_id AND c.id = p.cobranca_id
                             WHERE c.empresa_id = $1 AND c.conexao_id = $2
                               AND d.estado IN ('pendente', 'falhou'))
               ) AS bloqueada`,
              [empresaId, conexaoId],
            );
            if (pendencias[0]?.bloqueada === true) {
              await tx.query(
                `UPDATE public.mp_conexoes
                    SET apagar_chave_em = clock_timestamp() + make_interval(hours => $3::integer)
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, conexaoId, ADIAR_PARADA_H],
              );
              return "ainda_nao";
            }
            await tx.query(
              `UPDATE public.mp_chaves
                  SET acesso = NULL, renovacao = NULL, versao = versao + 1
                WHERE empresa_id = $1 AND conexao_id = $2`,
              [empresaId, conexaoId],
            );
            await tx.query(
              `UPDATE public.mp_conexoes
                  SET estado = 'desligada', apagar_chave_em = NULL
                WHERE empresa_id = $1 AND id = $2`,
              [empresaId, conexaoId],
            );
            return "apagada";
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },
  };
}
