import { ATOR_PAGAMENTO } from "../dominio/atores.ts";
import type { ContaDoAviso, ConteudoContaMp } from "../dominio/avisos-pagamento.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { AUTOR_SEM_DONO } from "../dominio/mudancas.ts";
import {
  ADIAR_PARADA_H,
  type AmbienteMp,
  DIAS_GUARDA_CHAVE,
  RESERVA_TAREFA_S,
  VALIDADE_AUTORIZACAO_MIN,
} from "../dominio/pagamento.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { gerarCodigoLink, gerarToken, pareceCodigoLink, sha256 } from "../seguranca/token.ts";
import type { CifradorEmpresa, Cofre } from "./chaves.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import { ErroPagamentos } from "./pagamentos.ts";

/**
 * A conexão com a conta do Mercado Pago (fatia B1, PR B, etapa 1): ligar, trocar, desligar, guardar
 * as chaves cifradas e renovar. Só banco, sem rede: quem troca código e renova com o MP é a camada de
 * cima, que chama estas funções com as credenciais já lidas.
 *
 * Ordem das travas (nunca voltar atrás): empresa, autorização, conexões (por id), chaves, cobranças,
 * devoluções, avisos_email.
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
  /** Nome da conta, decifrado. `null` se o MP não informou ou se a conta foi ligada sem nome. */
  readonly rotulo: string | null;
  /** Validade da chave de acesso. `null` sem chave. */
  readonly expiraEm: Date | null;
}

/** A conta autorizada no MP e ainda não confirmada: o que a tela mostra. Nunca as chaves. */
export interface ContaPendente {
  /** Id da autorização mostrada: confirmar e descartar só valem para ela. */
  readonly pedido: string;
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly rotulo: string | null;
  readonly confirmarAte: Date;
}

export type ResultadoConfirmacao =
  | { readonly tipo: "ligada"; readonly conexaoId: string; readonly trocou: boolean }
  | { readonly tipo: "ja_confirmada" }
  | { readonly tipo: "expirada" };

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
  /**
   * Guarda a conta que o MP autorizou, à espera da confirmação (15 min, prazo do banco). A última a
   * voltar substitui a outra da empresa. `false`: a tentativa não existe, não foi usada, já foi
   * guardada ou não é desta pessoa e sessão; nada muda.
   */
  guardarAutorizada(
    empresaId: EmpresaId,
    dados: {
      readonly contaId: ContaId;
      readonly sessaoHash: Uint8Array;
      readonly estado: string;
      readonly credencial: CredencialMp;
      readonly rotulo: string | null;
    },
  ): Promise<boolean>;
  /** A conta à espera desta pessoa nesta sessão, dentro do prazo. Só leitura. */
  pendenciaDaSessao(
    empresaId: EmpresaId,
    dados: { readonly contaId: ContaId; readonly sessaoHash: Uint8Array },
  ): Promise<ContaPendente | null>;
  /**
   * Confirma a conta mostrada (`pedido`): só aqui a conexão muda, na mesma transação. Espera de outro
   * `ambiente` (o da configuração é o de quem chama): `expirada`, sem tocar na linha.
   */
  confirmarAutorizada(
    empresaId: EmpresaId,
    dados: {
      readonly contaId: ContaId;
      readonly sessaoHash: Uint8Array;
      readonly pedido: string;
      readonly ambiente: AmbienteMp;
    },
  ): Promise<ResultadoConfirmacao>;
  /** "Não é esta": apaga as chaves da espera mostrada. `false` se não havia o que descartar. */
  descartarAutorizada(
    empresaId: EmpresaId,
    dados: { readonly contaId: ContaId; readonly sessaoHash: Uint8Array; readonly pedido: string },
  ): Promise<boolean>;
  /** A tarefa do laço (ator: pagamento): apaga as chaves da espera que passou do prazo. */
  vencerAutorizada(empresaId: EmpresaId, autorizacaoId: string): Promise<boolean>;
  /**
   * Liga a conta (ator: a pessoa). Troca a anterior para `encerrando`. Mesma conta: revive a linha.
   * Liga sem conferência: só os testes a chamam (a confirmação usa `ligarNaTransacao`).
   */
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
  /**
   * A conta como está agora, para o aviso (sem ator: só leitura). Nunca lê a chave de acesso nem a de
   * renovação. `null` se a conexão não existe nesta empresa.
   */
  contaParaAviso(empresaId: EmpresaId, conexaoId: string): Promise<ContaDoAviso | null>;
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

/**
 * Decifra o nome da conta. O nome é informativo: a tela mostra o número, e um nome ilegível vira `null`
 * ("sem nome"). Só `ErroCifra` cai aqui; outro erro sobe. As chaves nunca passam por esta função: elas
 * falham fechado.
 */
function decifrarRotulo(
  cifrador: CifradorEmpresa,
  campo: "mp_autorizacoes.conta_rotulo" | "mp_conexoes.rotulo",
  valor: Buffer | null,
): string | null {
  if (valor === null) {
    return null;
  }
  try {
    return cifrador.decifrar(campo, valor);
  } catch (erro) {
    if (erro instanceof ErroCifra) {
      return null;
    }
    throw erro;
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

/** O que a confirmação e a espera acabam por fazer: o desfecho gravado na autorização. */
type Desfecho = "confirmada" | "descartada" | "vencida";

/** A autorização travada pela confirmação, com o que ela precisa para ligar (ou para não ligar). */
interface LinhaAutorizacaoTravada {
  readonly mp_usuario: string | null;
  readonly ambiente: AmbienteMp | null;
  readonly acesso: Buffer | null;
  readonly renovacao: Buffer | null;
  readonly conta_rotulo: Buffer | null;
  readonly desfecho: string | null;
  readonly vencida: boolean;
  readonly validade_s: number | null;
}

/** Uma espera viva desta pessoa, como a tela a lê (sem as chaves). */
interface LinhaPendente {
  readonly id: string;
  readonly mp_usuario: string | null;
  readonly ambiente: AmbienteMp | null;
  readonly conta_rotulo: Buffer | null;
  readonly confirmar_ate: Date;
}

/** Encerra a autorização e apaga as chaves e o nome na mesma gravação (o CHECK exige os dois). */
async function resolverAutorizacao(
  tx: Transacao,
  empresaId: EmpresaId,
  id: string,
  desfecho: Desfecho,
): Promise<void> {
  await tx.query(
    `UPDATE public.mp_autorizacoes
        SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL,
            resolvida_em = clock_timestamp(), desfecho = $3
      WHERE empresa_id = $1 AND id = $2`,
    [empresaId, id, desfecho],
  );
}

/** O prazo acabou enquanto a confirmação esperava uma trava: a transação foi toda desfeita. */
function prazoAcabouAoConfirmar(erro: unknown): boolean {
  const e = erro as { code?: string; constraint?: string } | null;
  return e?.code === "23514" && e.constraint === "mp_autorizacoes_confirmar_no_prazo";
}

/** Nome do dono que fez a mudança, como o aviso mostra. Quem não é dono ativo: `AUTOR_SEM_DONO`. */
async function nomeDoAutor(tx: Transacao, contaId: ContaId): Promise<string> {
  const { rows } = await tx.query<{ nome: string }>(
    "SELECT nome FROM app.donos_da_empresa() WHERE conta_id = $1",
    [contaId],
  );
  return rows[0]?.nome ?? AUTOR_SEM_DONO;
}

/**
 * Um aviso por dono ativo, na transação da mudança. `menos`: donos que já têm um que serve. O
 * `ON CONFLICT` faz a mesma chave não gravar duas vezes (a recusa que se repete, por exemplo).
 */
async function avisarDonos(
  tx: Transacao,
  empresaId: EmpresaId,
  chave: string,
  conteudo: ConteudoContaMp,
  menos: readonly string[] = [],
): Promise<void> {
  await tx.query(
    `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo, chave)
     SELECT $1::uuid, d.conta_id, 'pagamento', $2::jsonb, $3::text
       FROM app.donos_da_empresa() d
      WHERE d.conta_id <> ALL ($4::uuid[])
     ON CONFLICT (empresa_id, conta_id, chave) WHERE tipo = 'pagamento' DO NOTHING`,
    [empresaId, JSON.stringify(conteudo), chave, [...menos]],
  );
}

/** A conta a ligar, em cifra (`mp_chaves.*` e `mp_conexoes.rotulo`) e em claro (mp_usuario, ambiente). */
interface ContaParaLigar {
  readonly mpUsuario: string;
  readonly ambiente: AmbienteMp;
  readonly acessoCifrado: Buffer;
  readonly renovacaoCifrada: Buffer;
  readonly expiraEmSegundos: number;
  /** `null` = nome desconhecido: a mesma conta mantém o que já tinha. */
  readonly rotuloCifrado: Buffer | null;
}

/** A ligação, com a empresa já travada (NO KEY UPDATE) por quem chama. */
async function ligarNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  contaId: ContaId,
  conta: ContaParaLigar,
): Promise<{
  readonly conexaoId: string;
  readonly trocou: boolean;
  /** Número da conta que saiu (ligada, ou sem acesso se não havia ligada). `null`: nenhuma saiu. */
  readonly anterior: string | null;
}> {
  const conexoes = await travarConexoes(tx, empresaId);

  // A conta que sai, lida da lista travada: a ligada, se houver; senão a sem acesso. A mesma conta
  // não conta (ela revive abaixo, não troca).
  const outra = (c: LinhaConexaoTravada): boolean =>
    !(c.mp_usuario === conta.mpUsuario && c.ambiente === conta.ambiente);
  const saiu =
    conexoes.find((c) => c.estado === "ligada" && outra(c)) ??
    conexoes.find((c) => c.estado === "sem_acesso" && outra(c));

  // As outras contas saem antes (o índice único só aceita uma ligada). Guardam a chave
  // mais 30 dias, para um pagamento ou aviso tardio ainda poder ser devolvido.
  const { rowCount: trocadas } = await tx.query(
    `UPDATE public.mp_conexoes
        SET estado = 'encerrando',
            apagar_chave_em = clock_timestamp() + make_interval(days => $4::integer)
      WHERE empresa_id = $1 AND estado IN ('ligada', 'sem_acesso')
        AND NOT (mp_usuario = $2 AND ambiente = $3)`,
    [empresaId, conta.mpUsuario, conta.ambiente, DIAS_GUARDA_CHAVE],
  );

  // A mesma conta (mesmo usuário e ambiente, em qualquer estado) revive a mesma linha.
  const mesma = conexoes.find(
    (c) => c.mp_usuario === conta.mpUsuario && c.ambiente === conta.ambiente,
  );
  let conexaoId: string;
  if (mesma !== undefined) {
    conexaoId = mesma.id;
    await tx.query(
      `UPDATE public.mp_conexoes
          SET estado = 'ligada', ligada_por = $3::uuid, ligada_em = clock_timestamp(),
              problema = NULL, apagar_chave_em = NULL,
              rotulo = coalesce($4::bytea, rotulo)
        WHERE empresa_id = $1 AND id = $2`,
      [empresaId, conexaoId, contaId, conta.rotuloCifrado],
    );
  } else {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO public.mp_conexoes
         (empresa_id, mp_usuario, ambiente, estado, ligada_por, ligada_em, rotulo)
       VALUES ($1, $2, $3, 'ligada', $4::uuid, clock_timestamp(), $5::bytea)
       RETURNING id`,
      [empresaId, conta.mpUsuario, conta.ambiente, contaId, conta.rotuloCifrado],
    );
    const id = rows[0]?.id;
    if (id === undefined) {
      throw new ErroPagamentos("estado_inconsistente");
    }
    conexaoId = id;
  }

  // Chave: atualiza (versão nova) ou insere. A espera é a de `esperaDaChaveS`.
  const espera = esperaDaChaveS(conta.expiraEmSegundos);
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
      conta.acessoCifrado,
      conta.renovacaoCifrada,
      conta.expiraEmSegundos,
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
        conta.acessoCifrado,
        conta.renovacaoCifrada,
        conta.expiraEmSegundos,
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

  return { conexaoId, trocou: (trocadas ?? 0) > 0, anterior: saiu?.mp_usuario ?? null };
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
            // Sem aviso: quem liga assim são só os testes. A confirmação é a que grava o aviso.
            const ligada = await ligarNaTransacao(tx, empresaId, contaId, {
              mpUsuario: credencial.mpUsuario,
              ambiente: credencial.ambiente,
              acessoCifrado,
              renovacaoCifrada,
              expiraEmSegundos: credencial.expiraEmSegundos,
              rotuloCifrado: null,
            });
            return { conexaoId: ligada.conexaoId, trocou: ligada.trocou };
          },
          { atorId: contaId },
        );
      });
    },

    guardarAutorizada(empresaId, dados) {
      // Formato errado: nem vai ao banco (o estado não pode bater com nenhuma linha).
      if (!pareceCodigoLink(dados.estado) || !ehHashDeSessao(dados.sessaoHash)) {
        return Promise.resolve(false);
      }
      return executar(async () => {
        if (!ehCredencialValida(dados.credencial)) {
          throw new ErroPagamentos("dado_incoerente");
        }
        const { credencial } = dados;
        const cifrador = await cofre.daEmpresa(empresaId);
        const acessoCifrado = cifrador.cifrar("mp_autorizacoes.acesso", credencial.acesso);
        const renovacaoCifrada = cifrador.cifrar("mp_autorizacoes.renovacao", credencial.renovacao);
        const rotuloCifrado =
          dados.rotulo === null
            ? null
            : cifrador.cifrar("mp_autorizacoes.conta_rotulo", dados.rotulo);
        return comEmpresa(
          empresaId,
          async (tx) => {
            await travarEmpresa(tx, empresaId, "NO KEY UPDATE");
            // Só a tentativa desta pessoa, desta sessão, usada e ainda sem chaves. Sem ela, nada muda:
            // a espera de outra pessoa ou de outra sessão não é tocada.
            const { rows } = await tx.query<{ id: string }>(
              `SELECT id FROM public.mp_autorizacoes
                WHERE empresa_id = $1 AND estado_hash = $2::bytea AND sessao_hash = $3::bytea
                  AND conta_id = $4::uuid AND usada_em IS NOT NULL AND autorizada_em IS NULL
                  FOR UPDATE`,
              [empresaId, sha256(dados.estado), Buffer.from(dados.sessaoHash), dados.contaId],
            );
            const propria = rows[0];
            if (propria === undefined) {
              return false;
            }
            // Qualquer espera com chaves (outra aba, outro dono, ou a que já passou do prazo) sai agora:
            // o índice único só aceita uma por empresa.
            await tx.query(
              `UPDATE public.mp_autorizacoes
                  SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL,
                      resolvida_em = clock_timestamp(), desfecho = 'substituida'
                WHERE empresa_id = $1 AND acesso IS NOT NULL`,
              [empresaId],
            );
            // autorizada_em e confirmar_ate não entram aqui: o gatilho os grava com o relógio do banco.
            await tx.query(
              `UPDATE public.mp_autorizacoes
                  SET mp_usuario = $3, ambiente = $4, acesso = $5::bytea, renovacao = $6::bytea,
                      chave_expira_em = clock_timestamp() + make_interval(secs => $7::integer),
                      conta_rotulo = $8::bytea
                WHERE empresa_id = $1 AND id = $2`,
              [
                empresaId,
                propria.id,
                credencial.mpUsuario,
                credencial.ambiente,
                acessoCifrado,
                renovacaoCifrada,
                credencial.expiraEmSegundos,
                rotuloCifrado,
              ],
            );
            return true;
          },
          { atorId: dados.contaId },
        );
      });
    },

    pendenciaDaSessao(empresaId, dados) {
      if (!ehHashDeSessao(dados.sessaoHash)) {
        return Promise.resolve(null);
      }
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(empresaId, async (tx) => {
          // Nunca as chaves: só o que a tela mostra.
          const { rows } = await tx.query<LinhaPendente>(
            `SELECT id, mp_usuario, ambiente, conta_rotulo, confirmar_ate
               FROM public.mp_autorizacoes
              WHERE empresa_id = $1 AND conta_id = $2::uuid AND sessao_hash = $3::bytea
                AND acesso IS NOT NULL AND confirmar_ate > clock_timestamp()`,
            [empresaId, dados.contaId, Buffer.from(dados.sessaoHash)],
          );
          const l = rows[0];
          if (l === undefined) {
            return null;
          }
          if (l.mp_usuario === null || l.ambiente === null) {
            throw new ErroPagamentos("estado_inconsistente");
          }
          return {
            pedido: l.id,
            mpUsuario: l.mp_usuario,
            ambiente: l.ambiente,
            rotulo: decifrarRotulo(cifrador, "mp_autorizacoes.conta_rotulo", l.conta_rotulo),
            confirmarAte: l.confirmar_ate,
          };
        });
      });
    },

    confirmarAutorizada(empresaId, dados) {
      const id = lerUuid(dados.pedido);
      if (id === null || !ehHashDeSessao(dados.sessaoHash)) {
        return Promise.resolve({ tipo: "expirada" });
      }
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        try {
          return await comEmpresa(
            empresaId,
            async (tx): Promise<ResultadoConfirmacao> => {
              await travarEmpresa(tx, empresaId, "NO KEY UPDATE");
              const { rows } = await tx.query<LinhaAutorizacaoTravada>(
                `SELECT mp_usuario, ambiente, acesso, renovacao, conta_rotulo, desfecho,
                        confirmar_ate <= clock_timestamp() AS vencida,
                        floor(extract(epoch FROM chave_expira_em - clock_timestamp()))::integer
                          AS validade_s
                   FROM public.mp_autorizacoes
                  WHERE empresa_id = $1 AND id = $2::uuid AND conta_id = $3::uuid
                    AND sessao_hash = $4::bytea
                    FOR UPDATE`,
                [empresaId, id, dados.contaId, Buffer.from(dados.sessaoHash)],
              );
              const l = rows[0];
              if (l === undefined) {
                return { tipo: "expirada" };
              }
              // Conta de outro ambiente não é vista aqui, nem a já confirmada. A linha não muda: se a
              // configuração voltar dentro do prazo, dá para confirmar; senão, o laço apaga as chaves.
              if (l.ambiente !== dados.ambiente) {
                return { tipo: "expirada" };
              }
              if (l.desfecho === "confirmada") {
                return { tipo: "ja_confirmada" };
              }
              if (l.acesso === null || l.renovacao === null) {
                return { tipo: "expirada" };
              }
              if (l.mp_usuario === null || l.ambiente === null || l.validade_s === null) {
                throw new ErroPagamentos("estado_inconsistente");
              }
              if (l.vencida) {
                await resolverAutorizacao(tx, empresaId, id, "vencida");
                return { tipo: "expirada" };
              }
              // Validade que resta em segundos inteiros: zero ou menos não serve para uma chave. Não é
              // "vencida": o gatilho só aceita essa depois de confirmar_ate, e aqui ainda não passou.
              if (l.validade_s <= 0) {
                await resolverAutorizacao(tx, empresaId, id, "descartada");
                return { tipo: "expirada" };
              }
              // Nome ilegível: a conta liga sem nome; a mesma conta mantém o que já tinha.
              const rotulo = decifrarRotulo(
                cifrador,
                "mp_autorizacoes.conta_rotulo",
                l.conta_rotulo,
              );
              const ligada = await ligarNaTransacao(tx, empresaId, dados.contaId, {
                mpUsuario: l.mp_usuario,
                ambiente: l.ambiente,
                acessoCifrado: cifrador.cifrar(
                  "mp_chaves.acesso",
                  cifrador.decifrar("mp_autorizacoes.acesso", l.acesso),
                ),
                renovacaoCifrada: cifrador.cifrar(
                  "mp_chaves.renovacao",
                  cifrador.decifrar("mp_autorizacoes.renovacao", l.renovacao),
                ),
                expiraEmSegundos: l.validade_s,
                rotuloCifrado:
                  rotulo === null ? null : cifrador.cifrar("mp_conexoes.rotulo", rotulo),
              });
              // Depois de ligar: o gatilho procura a conexão desta conta nesta mesma transação.
              await resolverAutorizacao(tx, empresaId, id, "confirmada");
              // O aviso sai na mesma transação: se ele falha, a ligação também volta.
              const conteudo: ConteudoContaMp =
                ligada.anterior === null
                  ? {
                      evento: "ligada",
                      conexaoId: ligada.conexaoId,
                      contaNumero: l.mp_usuario,
                      autorNome: await nomeDoAutor(tx, dados.contaId),
                    }
                  : {
                      evento: "trocada",
                      conexaoId: ligada.conexaoId,
                      contaNumero: l.mp_usuario,
                      autorNome: await nomeDoAutor(tx, dados.contaId),
                      contaAnterior: ligada.anterior,
                    };
              await avisarDonos(
                tx,
                empresaId,
                `${conteudo.evento}:${ligada.conexaoId}:${id}`,
                conteudo,
              );
              return { tipo: "ligada", conexaoId: ligada.conexaoId, trocou: ligada.trocou };
            },
            { atorId: dados.contaId },
          );
        } catch (erro) {
          // O prazo acabou enquanto a confirmação esperava uma trava: tudo foi desfeito.
          if (prazoAcabouAoConfirmar(erro)) {
            return { tipo: "expirada" };
          }
          throw erro;
        }
      });
    },

    descartarAutorizada(empresaId, dados) {
      const id = lerUuid(dados.pedido);
      if (id === null || !ehHashDeSessao(dados.sessaoHash)) {
        return Promise.resolve(false);
      }
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            // Só a linha: não toca em conexão, então não trava a empresa. Vale também depois do prazo.
            const { rowCount } = await tx.query(
              `UPDATE public.mp_autorizacoes
                  SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL,
                      resolvida_em = clock_timestamp(), desfecho = 'descartada'
                WHERE empresa_id = $1 AND id = $2::uuid AND conta_id = $3::uuid
                  AND sessao_hash = $4::bytea AND acesso IS NOT NULL`,
              [empresaId, id, dados.contaId, Buffer.from(dados.sessaoHash)],
            );
            return (rowCount ?? 0) > 0;
          },
          { atorId: dados.contaId },
        ),
      );
    },

    vencerAutorizada(empresaId, autorizacaoId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            const { rowCount } = await tx.query(
              `UPDATE public.mp_autorizacoes
                  SET acesso = NULL, renovacao = NULL, conta_rotulo = NULL,
                      resolvida_em = clock_timestamp(), desfecho = 'vencida'
                WHERE empresa_id = $1 AND id = $2::uuid AND acesso IS NOT NULL
                  AND confirmar_ate <= clock_timestamp()`,
              [empresaId, autorizacaoId],
            );
            return (rowCount ?? 0) > 0;
          },
          { atorId: ATOR_PAGAMENTO },
        ),
      );
    },

    desligar(empresaId, contaId) {
      return executar(() =>
        comEmpresa(
          empresaId,
          async (tx) => {
            await travarEmpresa(tx, empresaId, "SHARE");
            await travarConexoes(tx, empresaId);
            const { rows } = await tx.query<{
              id: string;
              mp_usuario: string;
              versao: number | null;
            }>(
              `UPDATE public.mp_conexoes
                  SET estado = 'encerrando',
                      apagar_chave_em = clock_timestamp() + make_interval(days => $2::integer)
                WHERE empresa_id = $1 AND estado IN ('ligada', 'sem_acesso')
                RETURNING id, mp_usuario,
                  (SELECT k.versao FROM public.mp_chaves k
                    WHERE k.empresa_id = mp_conexoes.empresa_id AND k.conexao_id = mp_conexoes.id)
                    AS versao`,
              [empresaId, DIAS_GUARDA_CHAVE],
            );
            if (rows.length === 0) {
              return false;
            }
            // Um aviso por conexão desligada. A versão da chave no nome: religar e desligar de novo
            // gera outro aviso; sem chave (versão nula), vale 0.
            const autorNome = await nomeDoAutor(tx, contaId);
            for (const c of rows) {
              await avisarDonos(tx, empresaId, `desligada:${c.id}:${c.versao ?? 0}`, {
                evento: "desligada",
                conexaoId: c.id,
                contaNumero: c.mp_usuario,
                autorNome,
              });
            }
            return true;
          },
          { atorId: contaId },
        ),
      );
    },

    situacao(empresaId) {
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(empresaId, async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            mp_usuario: string;
            ambiente: AmbienteMp;
            estado: "ligada" | "sem_acesso";
            problema: string | null;
            ligada_em: Date;
            rotulo: Buffer | null;
            expira_em: Date | null;
          }>(
            `SELECT m.id, m.mp_usuario, m.ambiente, m.estado, m.problema, m.ligada_em,
                    m.rotulo, c.expira_em
               FROM public.mp_conexoes m
               LEFT JOIN public.mp_chaves c ON c.empresa_id = m.empresa_id AND c.conexao_id = m.id
              WHERE m.empresa_id = $1 AND m.estado IN ('ligada', 'sem_acesso')
              ORDER BY (m.estado = 'ligada') DESC, m.ligada_em DESC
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
            rotulo: decifrarRotulo(cifrador, "mp_conexoes.rotulo", l.rotulo),
            expiraEm: l.expira_em,
          };
        });
      });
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
              // Só quando a conta estava ligada: encerrando ou sem acesso não gera aviso de problema.
              if (conexao.estado === "ligada") {
                await avisarDonos(tx, empresaId, `problema:${conexaoId}:${reserva.versao}-r`, {
                  evento: "problema",
                  conexaoId,
                  contaNumero: conexao.mp_usuario,
                });
              }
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
              // Quem já tem um aviso de recusa pendente (que o envio ainda não pegou) não recebe outro.
              // A condição `tentativas = 0` fica nesta consulta: se o envio pega a linha agora, esta
              // espera, relê, e a linha deixa de contar.
              const { rows: pendentes } = await tx.query<{ conta_id: string }>(
                `SELECT conta_id FROM public.avisos_email
                  WHERE empresa_id = $1 AND tipo = 'pagamento' AND starts_with(chave, $2)
                    AND estado = 'pendente' AND tentativas = 0
                  ORDER BY id
                    FOR UPDATE`,
                [empresaId, `problema:${conexaoId}:`],
              );
              await tx.query(
                `UPDATE public.mp_conexoes SET estado = 'sem_acesso', problema = 'sem_acesso'
                  WHERE empresa_id = $1 AND id = $2`,
                [empresaId, conexaoId],
              );
              await avisarDonos(
                tx,
                empresaId,
                `problema:${conexaoId}:${versao}-s`,
                { evento: "problema", conexaoId, contaNumero: conexao.mp_usuario },
                pendentes.map((p) => p.conta_id),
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

    contaParaAviso(empresaId, conexaoId) {
      const id = lerUuid(conexaoId);
      if (id === null) {
        return Promise.resolve(null);
      }
      return executar(async () => {
        const cifrador = await cofre.daEmpresa(empresaId);
        return comEmpresa(empresaId, async (tx) => {
          const { rows } = await tx.query<{
            estado: ContaDoAviso["estado"];
            problema: string | null;
            rotulo: Buffer | null;
            expira_em: Date | null;
          }>(
            `SELECT m.estado, m.problema, m.rotulo, c.expira_em
               FROM public.mp_conexoes m
               LEFT JOIN public.mp_chaves c ON c.empresa_id = m.empresa_id AND c.conexao_id = m.id
              WHERE m.empresa_id = $1 AND m.id = $2`,
            [empresaId, id],
          );
          const l = rows[0];
          if (l === undefined) {
            return null;
          }
          return {
            estado: l.estado,
            problema: l.problema,
            expiraEm: l.expira_em,
            rotulo: decifrarRotulo(cifrador, "mp_conexoes.rotulo", l.rotulo),
          };
        });
      });
    },
  };
}
