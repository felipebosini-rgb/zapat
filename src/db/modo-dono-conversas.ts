import { lerTextoObrigatorio, lerTextoOpcional } from "../dominio/agenda.ts";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type AutorDono,
  type ContextoDono,
  ErroModoDono,
  MENSAGEM_DONO_TEXTO_MAX,
  type PapelHistoricoDono,
} from "../dominio/modo-dono.ts";
import {
  CANAIS,
  type Canal,
  CONTEXTO_EMPRESA_MAX,
  ESFORCOS,
  ehUmDe,
  HISTORICO_BLOCOS_MAX_BYTES,
  MOTIVOS_CHAMADA,
  MOTIVOS_SUBIDA,
  type MotivoSubida,
  microcentavosDeNano,
  VEZ_VALIDADE_MINUTOS,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { ErroEmpresaInexistente } from "./erros-plataforma.ts";
import type {
  AjusteContadores,
  ChamadaDaConversa,
  ChamadaRegistrada,
  TotaisDeCusto,
} from "./secretaria-conversas.ts";

/**
 * Conversas do Modo Dono (fatia 2.1b, PR A): a janela de 24 horas de UMA pessoa (o dono, ou o
 * administrador atuando no simulador) com o Modo Dono num canal, as mensagens (o que foi DITO), o
 * histórico do modelo (o que vai para a API, só cresce), as chamadas ao modelo (custo), a vez do
 * turno e o teto de custo. Mora em tabelas PRÓPRIAS (`conversas_dono`, `mensagens_dono`,
 * `historico_dono`, `chamadas_dono`): a conversa do dono nunca toca `conversas`, então não conta na
 * cota do plano (R11), não aparece na caixa de clientes e não é alcançada por nenhuma das 31
 * consultas da secretária. O banco recusa os atores de sistema nelas.
 *
 * É código parecido com `secretaria-conversas.ts` (vez, sequência, histórico, custo), num módulo
 * novo de propósito: o da secretária não é tocado. Todo gravar usa a CONTA da pessoa como ator.
 * Todo texto pessoal (mensagens, blocos do histórico) vai cifrado, com o cofre obtido ANTES de
 * `comEmpresa` e a leitura decifrada FORA da transação; dado que não decifra é erro fechado
 * (`ErroModoDono("dado_ilegivel")`). Nenhum erro nem log leva texto de conversa; nenhum erro do
 * banco é lido por mensagem (só `code`); nunca `SELECT *`.
 *
 * Travas consultivas (classe `7305`, "conversa do dono"): `dono:<empresa>:<conta>:<canal>` para
 * abrir a conversa (duas primeiras mensagens simultâneas dão uma conversa só),
 * `mensagens_dono:<conversa>` e `historico_dono:<conversa>` para o `seq` e `ref:<conversa>` para
 * numerar os códigos (em `modo-dono-acoes.ts`).
 */

export const CLASSE_TRAVA_DONO = 7305;

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

/** Uma chamada ao modelo do Modo Dono. `entrevista`: a chamada foi feita pela entrevista guiada (custo à parte). */
export type ChamadaDoDono = ChamadaRegistrada & { readonly entrevista?: boolean };

export interface ConversaDono {
  readonly id: string;
  readonly empresaId: EmpresaId;
  readonly contaId: ContaId;
  readonly canal: Canal;
  /** HMAC-SHA256 do telefone pessoal (o mesmo de `clientes.telefone_indice`); `null` no simulador. */
  readonly telefoneIndice: Buffer | null;
  readonly abertaEm: Date;
  readonly janelaFim: Date;
  readonly modeloAtual: string;
  readonly subiuEm: Date | null;
  readonly motivoSubida: MotivoSubida | null;
  readonly recusasSeguidas: number;
  readonly trocasSemResolver: number;
  readonly mensagensDono: number;
  /** Nano-dólar (bilionésimo de dólar), inteiro (R13). */
  readonly custoNanoUsd: bigint;
  /** Microcentavo de real (milionésimo de centavo), inteiro (R13). */
  readonly custoMicrocentavos: bigint;
  readonly alertaCustoEm: Date | null;
  readonly tetoEm: Date | null;
  /** O texto da parte da empresa no prompt, CONGELADO na abertura. */
  readonly contextoEmpresa: string;
  readonly versaoPrompt: string;
}

/** O contexto do dono montado da conversa (nunca do modelo). */
export function contextoDonoDe(conversa: ConversaDono): ContextoDono {
  return { empresaId: conversa.empresaId, contaId: conversa.contaId, conversaDonoId: conversa.id };
}

export interface EntradaConversaDono {
  readonly empresaId: EmpresaId;
  /** A pessoa: a conta do dono, ou a do administrador atuando (só no simulador). */
  readonly contaId: ContaId;
  readonly canal: Canal;
  /** Índice cego do telefone pessoal (32 bytes): obrigatório no WhatsApp, proibido no simulador. */
  readonly telefoneIndice?: Buffer | null;
  /** ID do modelo no começo da conversa (o padrão da configuração). */
  readonly modeloInicial: string;
  /** A parte da empresa no prompt, congelada na abertura (até 12.000 caracteres). */
  readonly contextoEmpresa: string;
  /** Hash da parte fixa e das ferramentas na abertura. */
  readonly versaoPrompt: string;
}

export type ResultadoAberturaDono =
  | { readonly ok: true; readonly conversa: ConversaDono; readonly criada: boolean }
  | {
      readonly ok: false;
      readonly motivo: "dado_invalido" | "empresa_inativa" | "sem_permissao";
    };

/** A vez do turno: quem a tem pode gravar; o `turnoId` é a prova. */
export interface VezDono extends ContextoDono {
  readonly turnoId: string;
}

export type ResultadoMensagemDono =
  | { readonly ok: true; readonly id: string; readonly seq: number }
  | { readonly ok: false; readonly motivo: "dado_invalido" | "duplicada" | "encerrada" };

export interface MensagemPendenteDono {
  readonly id: string;
  readonly seq: number;
  readonly texto: string;
}

export interface MensagemDaConversaDono {
  readonly id: string;
  readonly seq: number;
  readonly autor: AutorDono;
  readonly texto: string;
  readonly criadaEm: Date;
}

/** A ordem das mensagens, sem texto: base das conferências do "sim" (R17). */
export interface EstruturaDaMensagemDono {
  readonly seq: number;
  readonly autor: AutorDono;
  readonly criadaEm: Date;
  readonly processada: boolean;
}

export interface BlocoHistoricoDono {
  readonly seq: number;
  readonly papel: PapelHistoricoDono;
  /** O JSON dos blocos de conteúdo, exatamente como foi anexado (nunca alterado). */
  readonly blocos: readonly unknown[];
}

export interface CustoDaConversaDono {
  readonly custoNanoUsd: bigint;
  readonly custoMicrocentavos: bigint;
  readonly chamadas: readonly ChamadaDaConversa[];
}

export interface ModoDonoConversas {
  /**
   * Acha a conversa da pessoa no canal que ainda está na janela de 24 h, ou abre outra (com o
   * contexto congelado). Duas primeiras mensagens simultâneas dão uma conversa só. A conta precisa
   * ser dona ativa da empresa (qualquer canal) ou administrador ativo (só no simulador): senão
   * `sem_permissao`.
   */
  abrirOuAcharConversaDono(entrada: EntradaConversaDono): Promise<ResultadoAberturaDono>;
  lerConversaDono(empresaId: EmpresaId, conversaDonoId: string): Promise<ConversaDono | null>;
  /** A conversa desta pessoa neste canal que ainda está na janela de 24 h, ou `null`. Só lê. */
  conversaAbertaDoDono(
    empresaId: EmpresaId,
    contaId: ContaId,
    canal: Canal,
  ): Promise<ConversaDono | null>;
  /**
   * Grava a mensagem do dono (nunca se perde): `seq` sem buraco nem repetição, atribuído sob
   * trava. `idExterno` (id da mensagem na Meta, 1.4) repetido: `duplicada` (R6).
   */
  gravarMensagemDono(
    ctx: ContextoDono,
    texto: string,
    idExterno?: string,
  ): Promise<ResultadoMensagemDono>;
  /** Quem ganhou a vez grava a resposta da secretária. Sem a vez: `vez_perdida`. */
  gravarMensagemSecretaria(
    vez: VezDono,
    texto: string,
  ): Promise<{ readonly id: string; readonly seq: number }>;
  /** Pega a vez do turno: só um processo ganha; a vez expira em 3 minutos. `null` = outro tem. */
  pegarVez(ctx: ContextoDono): Promise<VezDono | null>;
  /** Solta a vez, só se ainda for a sua. */
  soltarVez(vez: VezDono): Promise<boolean>;
  /** As mensagens do dono ainda não tratadas, em ordem. */
  pendentesDoDono(ctx: ContextoDono): Promise<MensagemPendenteDono[]>;
  /** Marca as mensagens do dono como tratadas (só com a vez). Devolve quantas. */
  marcarProcessadas(vez: VezDono, mensagemIds: readonly string[]): Promise<number>;
  /** A ordem das mensagens da conversa (sem texto, sem decifrar). */
  estruturaDasMensagens(ctx: ContextoDono): Promise<EstruturaDaMensagemDono[]>;
  /** O histórico do modelo, decifrado fora da transação, em ordem. */
  lerHistorico(ctx: ContextoDono): Promise<BlocoHistoricoDono[]>;
  /** Acrescenta ao histórico (só cresce), com a vez. Devolve o `seq`. */
  anexarHistorico(
    vez: VezDono,
    papel: PapelHistoricoDono,
    blocos: readonly unknown[],
  ): Promise<{ readonly seq: number }>;
  /**
   * Registra uma chamada ao modelo (M9) e soma o custo na conversa. `alertaMicrocentavos`: ao
   * cruzar esse valor pela primeira vez, marca `alerta_custo_em`.
   */
  registrarChamada(
    vez: VezDono,
    chamada: ChamadaDoDono,
    alertaMicrocentavos?: bigint,
  ): Promise<TotaisDeCusto>;
  /**
   * Soma o custo de uma chamada que já saiu quando a vez do turno acabou no meio dela: não confere
   * o turno, não marca alerta e só grava números (nenhum texto de conversa).
   */
  registrarChamadaTardia(vez: VezDono, chamada: ChamadaDoDono): Promise<TotaisDeCusto>;
  /** O teto de custo foi atingido: grava `teto_em` uma vez. `false` se já estava gravado. */
  marcarTeto(vez: VezDono): Promise<boolean>;
  /** Sobe o modelo (uma vez e não desce). `false` se já tinha subido ou o modelo é o mesmo. */
  subirModelo(vez: VezDono, modelo: string, motivo: MotivoSubida): Promise<boolean>;
  atualizarContadores(vez: VezDono, ajuste: AjusteDeContadoresDono): Promise<void>;
  transcricao(ctx: ContextoDono): Promise<MensagemDaConversaDono[]>;
  /** Mensagens do dono hoje (fuso da empresa) nas conversas do simulador: o limite diário. */
  mensagensDoDonoHoje(empresaId: EmpresaId): Promise<number>;
  /** Administrador: custo da conversa e das chamadas. */
  custoDaConversaDono(
    empresaId: EmpresaId,
    conversaDonoId: string,
  ): Promise<CustoDaConversaDono | null>;
}

/** Os mesmos ajustes da secretária, trocando "mensagens do cliente" por "mensagens do dono". */
export type AjusteDeContadoresDono = Omit<AjusteContadores, "maisMensagensCliente"> & {
  readonly maisMensagensDono?: number;
};

export interface OpcoesModoDonoConversas {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

interface LinhaConversaDono {
  id: string;
  empresa_id: EmpresaId;
  conta_id: string;
  canal: Canal;
  telefone_indice: Buffer | null;
  aberta_em: Date;
  janela_fim: Date;
  modelo_atual: string;
  subiu_em: Date | null;
  motivo_subida: MotivoSubida | null;
  recusas_seguidas: number;
  trocas_sem_resolver: number;
  mensagens_dono: number;
  custo_nano_usd: string;
  custo_microcentavos: string;
  alerta_custo_em: Date | null;
  teto_em: Date | null;
  contexto_empresa: string;
  versao_prompt: string;
}

// bigint volta como texto (sem perder precisão): vira BigInt aqui.
const COLUNAS_CONVERSA = `id, empresa_id, conta_id, canal, telefone_indice, aberta_em, janela_fim,
  modelo_atual, subiu_em, motivo_subida, recusas_seguidas, trocas_sem_resolver, mensagens_dono,
  custo_nano_usd::text AS custo_nano_usd, custo_microcentavos::text AS custo_microcentavos,
  alerta_custo_em, teto_em, contexto_empresa, versao_prompt`;

function paraConversa(l: LinhaConversaDono): ConversaDono {
  return {
    id: l.id,
    empresaId: l.empresa_id,
    contaId: parseContaId(l.conta_id),
    canal: l.canal,
    telefoneIndice: l.telefone_indice,
    abertaEm: l.aberta_em,
    janelaFim: l.janela_fim,
    modeloAtual: l.modelo_atual,
    subiuEm: l.subiu_em,
    motivoSubida: l.motivo_subida,
    recusasSeguidas: l.recusas_seguidas,
    trocasSemResolver: l.trocas_sem_resolver,
    mensagensDono: l.mensagens_dono,
    custoNanoUsd: BigInt(l.custo_nano_usd),
    custoMicrocentavos: BigInt(l.custo_microcentavos),
    alertaCustoEm: l.alerta_custo_em,
    tetoEm: l.teto_em,
    contextoEmpresa: l.contexto_empresa,
    versaoPrompt: l.versao_prompt,
  };
}

async function lerLinhaConversa(
  tx: Transacao,
  empresaId: EmpresaId,
  conversaId: string,
): Promise<ConversaDono | null> {
  const { rows } = await tx.query<LinhaConversaDono>(
    `SELECT ${COLUNAS_CONVERSA} FROM public.conversas_dono WHERE empresa_id = $1 AND id = $2`,
    [empresaId, conversaId],
  );
  const l = rows[0];
  return l === undefined ? null : paraConversa(l);
}

function codigoPg(erro: unknown): string | undefined {
  if (typeof erro !== "object" || erro === null) {
    return undefined;
  }
  const { code } = erro as { code?: unknown };
  return typeof code === "string" ? code : undefined;
}

const ehInteiroNaoNegativo = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 2_000_000_000;

/**
 * O próximo `seq` de uma tabela da conversa do dono, sob a trava 7305 (sem buraco nem repetição).
 * Exportado para `modo-dono-acoes.ts` reservar o `seq` do resumo pela mesma trava e a mesma conta.
 */
export async function proximoSeqNaTransacao(
  tx: Transacao,
  tabela: "mensagens_dono" | "historico_dono",
  empresaId: EmpresaId,
  conversaDonoId: string,
): Promise<number> {
  await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
    CLASSE_TRAVA_DONO,
    `${tabela}:${conversaDonoId}`,
  ]);
  const { rows } = await tx.query<{ seq: number }>(
    `SELECT COALESCE(max(seq), 0) + 1 AS seq FROM public.${tabela}
      WHERE empresa_id = $1 AND conversa_dono_id = $2`,
    [empresaId, conversaDonoId],
  );
  return rows[0]?.seq ?? 1;
}

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarModoDonoConversas({
  comEmpresa,
  cofre,
}: OpcoesModoDonoConversas): ModoDonoConversas {
  /** O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. `null` = empresa inexistente. */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  /** Roda a transação do Modo Dono com a CONTA como ator; erro inesperado vira `erro_interno`. */
  async function noModoDono<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    atorId: ContaId | null,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, atorId === null ? {} : { atorId });
    } catch (erro) {
      if (erro instanceof ErroModoDono) {
        throw erro;
      }
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  /**
   * Transação de quem tem a vez: confere o `turno_id` e a validade (3 minutos) da vez e trava a
   * linha da conversa (sem bloquear a gravação de mensagens novas). Sem a vez: `vez_perdida`.
   */
  async function comVez<T>(vez: VezDono, fn: (tx: Transacao) => Promise<T>): Promise<T> {
    return noModoDono(
      vez.empresaId,
      async (tx) => {
        const { rowCount } = await tx.query(
          `SELECT 1 FROM public.conversas_dono
            WHERE empresa_id = $1 AND id = $2 AND conta_id = $3 AND turno_id = $4
              AND turno_desde > clock_timestamp() - make_interval(mins => $5::int)
              FOR NO KEY UPDATE`,
          [vez.empresaId, vez.conversaDonoId, vez.contaId, vez.turnoId, VEZ_VALIDADE_MINUTOS],
        );
        if (!rowCount) {
          throw new ErroModoDono("vez_perdida");
        }
        return fn(tx);
      },
      vez.contaId,
    );
  }

  function cifrar(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["cifrar"]>[0],
    texto: string,
  ): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroModoDono("erro_interno", { cause: erro });
    }
  }

  function decifrar(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["decifrar"]>[0],
    valor: Buffer,
  ): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        throw new ErroModoDono("dado_ilegivel", { cause: erro });
      }
      throw erro;
    }
  }

  /** O contexto aponta para uma conversa DESTA pessoa? (A RLS limita à empresa.) */
  async function conversaDaPessoa(
    tx: Transacao,
    ctx: ContextoDono,
    soAberta: boolean,
  ): Promise<boolean> {
    const { rowCount } = await tx.query(
      `SELECT 1 FROM public.conversas_dono
        WHERE empresa_id = $1 AND id = $2 AND conta_id = $3
          AND ($4::boolean = false OR janela_fim > clock_timestamp())`,
      [ctx.empresaId, ctx.conversaDonoId, ctx.contaId, soAberta],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Confere os dados de uma chamada e calcula os microcentavos (inteiros, para cima). */
  function prepararChamada(c: ChamadaRegistrada): bigint {
    const tokens = [
      c.uso.entrada,
      c.uso.saida,
      c.uso.cacheLeitura,
      c.uso.cacheEscrita5m,
      c.uso.cacheEscrita1h,
      c.duracaoMs,
    ];
    if (
      !tokens.every(ehInteiroNaoNegativo) ||
      typeof c.custoNanoUsd !== "bigint" ||
      c.custoNanoUsd < 0n ||
      !Number.isInteger(c.cambioCentavosPorDolar) ||
      c.cambioCentavosPorDolar <= 0 ||
      !ehUmDe(ESFORCOS, c.esforco) ||
      !ehUmDe(MOTIVOS_CHAMADA, c.motivo) ||
      (c.motivoSubida !== null && !ehUmDe(MOTIVOS_SUBIDA, c.motivoSubida)) ||
      c.modelo.length < 1 ||
      c.modelo.length > 100 ||
      (c.stopReason !== null && (c.stopReason.length < 1 || c.stopReason.length > 40)) ||
      (c.erro !== null && !/^[a-z_]{1,40}$/.test(c.erro))
    ) {
      throw new ErroModoDono("dado_invalido");
    }
    return microcentavosDeNano(c.custoNanoUsd, c.cambioCentavosPorDolar);
  }

  /** Grava a chamada e soma o custo na conversa (dentro da transação de quem chama). */
  async function gravarChamadaNaTransacao(
    tx: Transacao,
    vez: VezDono,
    c: ChamadaDoDono,
    micro: bigint,
    alertaMicrocentavos: bigint | undefined,
  ): Promise<TotaisDeCusto> {
    await tx.query(
      `INSERT INTO public.chamadas_dono
           (empresa_id, conversa_dono_id, turno_id, modelo, esforco, motivo, motivo_subida,
            tokens_entrada, tokens_saida, tokens_cache_leitura, tokens_cache_escrita_5m,
            tokens_cache_escrita_1h, custo_nano_usd, cambio_centavos_por_dolar,
            custo_microcentavos, stop_reason, erro, duracao_ms, entrevista)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::bigint, $14,
                 $15::bigint, $16, $17, $18, $19)`,
      [
        vez.empresaId,
        vez.conversaDonoId,
        vez.turnoId,
        c.modelo,
        c.esforco,
        c.motivo,
        c.motivoSubida,
        c.uso.entrada,
        c.uso.saida,
        c.uso.cacheLeitura,
        c.uso.cacheEscrita5m,
        c.uso.cacheEscrita1h,
        c.custoNanoUsd.toString(),
        c.cambioCentavosPorDolar,
        micro.toString(),
        c.stopReason,
        c.erro,
        c.duracaoMs,
        c.entrevista ?? false,
      ],
    );
    const { rows } = await tx.query<{ nano: string; micro: string; alertou: boolean }>(
      `UPDATE public.conversas_dono
            SET custo_nano_usd = custo_nano_usd + $3::bigint,
                custo_microcentavos = custo_microcentavos + $4::bigint
          WHERE empresa_id = $1 AND id = $2
        RETURNING custo_nano_usd::text AS nano, custo_microcentavos::text AS micro,
                  (alerta_custo_em IS NULL) AS alertou`,
      [vez.empresaId, vez.conversaDonoId, c.custoNanoUsd.toString(), micro.toString()],
    );
    const l = rows[0];
    if (l === undefined) {
      throw new Error("sem_linha");
    }
    const total = BigInt(l.micro);
    let alertaCruzado = false;
    // O alerta conta só o que não é entrevista (a entrevista tem teto próprio, da empresa). O total
    // gravado na conversa continua cheio.
    let comum = total;
    if (alertaMicrocentavos !== undefined && l.alertou) {
      const { rows: daEntrevista } = await tx.query<{ total: string }>(
        `SELECT coalesce(sum(custo_microcentavos), 0)::text AS total
           FROM public.chamadas_dono
          WHERE empresa_id = $1 AND conversa_dono_id = $2 AND entrevista`,
        [vez.empresaId, vez.conversaDonoId],
      );
      comum = total - BigInt(daEntrevista[0]?.total ?? "0");
    }
    if (alertaMicrocentavos !== undefined && l.alertou && comum >= alertaMicrocentavos) {
      await tx.query(
        `UPDATE public.conversas_dono SET alerta_custo_em = clock_timestamp()
            WHERE empresa_id = $1 AND id = $2 AND alerta_custo_em IS NULL`,
        [vez.empresaId, vez.conversaDonoId],
      );
      alertaCruzado = true;
    }
    return { custoNanoUsd: BigInt(l.nano), custoMicrocentavos: total, alertaCruzado };
  }

  return {
    async abrirOuAcharConversaDono(entrada) {
      const contexto = lerTextoObrigatorio(entrada.contextoEmpresa, CONTEXTO_EMPRESA_MAX, true);
      const indice = entrada.telefoneIndice ?? null;
      let conta: ContaId;
      try {
        conta = parseContaId(entrada.contaId);
      } catch {
        return { ok: false, motivo: "dado_invalido" };
      }
      if (
        !ehUmDe(CANAIS, entrada.canal) ||
        contexto === null ||
        typeof entrada.modeloInicial !== "string" ||
        entrada.modeloInicial.length < 1 ||
        entrada.modeloInicial.length > 100 ||
        typeof entrada.versaoPrompt !== "string" ||
        entrada.versaoPrompt.length < 1 ||
        entrada.versaoPrompt.length > 100 ||
        (entrada.canal === "simulador" && indice !== null) ||
        (entrada.canal === "whatsapp" && (indice === null || indice.length !== 32))
      ) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const empresaId = entrada.empresaId;
      const canal = entrada.canal;
      const chaveDaPessoa = `dono:${empresaId}:${conta}:${canal}`;

      return noModoDono(
        empresaId,
        async (tx): Promise<ResultadoAberturaDono> => {
          // Duas primeiras mensagens simultâneas da mesma pessoa: uma abre, a outra acha.
          await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
            CLASSE_TRAVA_DONO,
            chaveDaPessoa,
          ]);
          const ativa = await tx.query(
            "SELECT 1 FROM public.empresas WHERE id = $1 AND ativo FOR SHARE",
            [empresaId],
          );
          if (!ativa.rowCount) {
            return { ok: false, motivo: "empresa_inativa" };
          }
          const existente = await tx.query<{ id: string }>(
            `SELECT id FROM public.conversas_dono
              WHERE empresa_id = $1 AND conta_id = $2 AND canal = $3
                AND janela_fim > clock_timestamp()
              ORDER BY janela_fim DESC LIMIT 1`,
            [empresaId, conta, canal],
          );
          const achada = existente.rows[0];
          if (achada !== undefined) {
            const conversa = await lerLinhaConversa(tx, empresaId, achada.id);
            if (conversa === null) {
              throw new Error("conversa_sumiu");
            }
            return { ok: true, conversa, criada: false };
          }
          await tx.query("SAVEPOINT abrir_dono");
          let id: string | undefined;
          try {
            const novo = await tx.query<{ id: string }>(
              `WITH t AS (SELECT clock_timestamp() AS agora)
               INSERT INTO public.conversas_dono
                 (empresa_id, conta_id, canal, telefone_indice, aberta_em, janela_fim,
                  modelo_atual, contexto_empresa, versao_prompt)
               SELECT $1, $2, $3, $4, t.agora, t.agora + interval '24 hours', $5, $6, $7
                 FROM t
               RETURNING id`,
              [
                empresaId,
                conta,
                canal,
                indice,
                entrada.modeloInicial,
                contexto,
                entrada.versaoPrompt,
              ],
            );
            id = novo.rows[0]?.id;
          } catch (erro) {
            // 42501: a conta não é dona ativa desta empresa (nem administrador no simulador).
            if (codigoPg(erro) === "42501") {
              await tx.query("ROLLBACK TO SAVEPOINT abrir_dono");
              return { ok: false, motivo: "sem_permissao" };
            }
            throw erro;
          }
          if (id === undefined) {
            throw new Error("sem_id");
          }
          const conversa = await lerLinhaConversa(tx, empresaId, id);
          if (conversa === null) {
            throw new Error("conversa_sumiu");
          }
          return { ok: true, conversa, criada: true };
        },
        conta,
      );
    },

    async lerConversaDono(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      return noModoDono(empresaId, (tx) => lerLinhaConversa(tx, empresaId, conversaId), null);
    },

    async conversaAbertaDoDono(empresaId, contaIdBruta, canal) {
      let conta: ContaId;
      try {
        conta = parseContaId(contaIdBruta);
      } catch {
        return null;
      }
      if (!ehUmDe(CANAIS, canal)) {
        return null;
      }
      return noModoDono(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ id: string }>(
            `SELECT id FROM public.conversas_dono
              WHERE empresa_id = $1 AND conta_id = $2 AND canal = $3
                AND janela_fim > clock_timestamp()
              ORDER BY janela_fim DESC LIMIT 1`,
            [empresaId, conta, canal],
          );
          const achada = rows[0];
          return achada === undefined ? null : lerLinhaConversa(tx, empresaId, achada.id);
        },
        null,
      );
    },

    async gravarMensagemDono(ctx, texto, idExterno) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      const limpo = lerTextoObrigatorio(texto, MENSAGEM_DONO_TEXTO_MAX, true);
      const externo = idExterno === undefined ? null : lerTextoOpcional(idExterno, 200, false);
      if (conversaId === null || limpo === null || externo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrado = cifrar(cifrador, "mensagens_dono.texto", limpo);
      return noModoDono(
        ctx.empresaId,
        async (tx): Promise<ResultadoMensagemDono> => {
          if (!(await conversaDaPessoa(tx, ctx, false))) {
            return { ok: false, motivo: "dado_invalido" };
          }
          if (!(await conversaDaPessoa(tx, ctx, true))) {
            return { ok: false, motivo: "encerrada" };
          }
          const seq = await proximoSeqNaTransacao(tx, "mensagens_dono", ctx.empresaId, conversaId);
          await tx.query("SAVEPOINT mensagem_dono");
          try {
            const { rows } = await tx.query<{ id: string }>(
              `INSERT INTO public.mensagens_dono
                 (empresa_id, conversa_dono_id, seq, autor, texto, id_externo)
               VALUES ($1, $2, $3, 'dono', $4, $5) RETURNING id`,
              [ctx.empresaId, conversaId, seq, cifrado, externo],
            );
            const id = rows[0]?.id;
            if (id === undefined) {
              throw new Error("sem_id");
            }
            return { ok: true, id, seq };
          } catch (erro) {
            const codigo = codigoPg(erro);
            if (codigo === "23505" || codigo === "23503") {
              await tx.query("ROLLBACK TO SAVEPOINT mensagem_dono");
              // 23505: o id da Meta já foi gravado (R6). 23503: conversa que não é desta empresa.
              return { ok: false, motivo: codigo === "23505" ? "duplicada" : "dado_invalido" };
            }
            throw erro;
          }
        },
        ctx.contaId,
      );
    },

    async gravarMensagemSecretaria(vez, texto) {
      const limpo = lerTextoObrigatorio(texto, MENSAGEM_DONO_TEXTO_MAX, true);
      if (limpo === null) {
        throw new ErroModoDono("dado_invalido");
      }
      const cifrador = await cifradorDaEmpresa(vez.empresaId);
      if (cifrador === null) {
        throw new ErroModoDono("dado_invalido");
      }
      const cifrado = cifrar(cifrador, "mensagens_dono.texto", limpo);
      return comVez(vez, async (tx) => {
        const seq = await proximoSeqNaTransacao(
          tx,
          "mensagens_dono",
          vez.empresaId,
          vez.conversaDonoId,
        );
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.mensagens_dono (empresa_id, conversa_dono_id, seq, autor, texto)
           VALUES ($1, $2, $3, 'secretaria', $4) RETURNING id`,
          [vez.empresaId, vez.conversaDonoId, seq, cifrado],
        );
        const id = rows[0]?.id;
        if (id === undefined) {
          throw new Error("sem_id");
        }
        return { id, seq };
      });
    },

    async pegarVez(ctx) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      if (conversaId === null) {
        return null;
      }
      return noModoDono(
        ctx.empresaId,
        async (tx) => {
          // Um UPDATE atômico: só um ganha; quem perde espera o outro e reavalia o WHERE.
          const { rows } = await tx.query<{ turno_id: string }>(
            `UPDATE public.conversas_dono
                SET turno_id = uuidv7(), turno_desde = clock_timestamp()
              WHERE empresa_id = $1 AND id = $2 AND conta_id = $3
                AND (turno_id IS NULL
                     OR turno_desde < clock_timestamp() - make_interval(mins => $4::int))
            RETURNING turno_id`,
            [ctx.empresaId, conversaId, ctx.contaId, VEZ_VALIDADE_MINUTOS],
          );
          const turnoId = rows[0]?.turno_id;
          return turnoId === undefined
            ? null
            : {
                empresaId: ctx.empresaId,
                contaId: ctx.contaId,
                conversaDonoId: conversaId,
                turnoId,
              };
        },
        ctx.contaId,
      );
    },

    async soltarVez(vez) {
      return noModoDono(
        vez.empresaId,
        async (tx) => {
          const { rowCount } = await tx.query(
            `UPDATE public.conversas_dono SET turno_id = NULL, turno_desde = NULL
              WHERE empresa_id = $1 AND id = $2 AND conta_id = $3 AND turno_id = $4`,
            [vez.empresaId, vez.conversaDonoId, vez.contaId, vez.turnoId],
          );
          return (rowCount ?? 0) > 0;
        },
        vez.contaId,
      );
    },

    async pendentesDoDono(ctx) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await noModoDono(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ id: string; seq: number; texto: Buffer }>(
            `SELECT m.id, m.seq, m.texto
               FROM public.mensagens_dono m
               JOIN public.conversas_dono c
                 ON c.empresa_id = m.empresa_id AND c.id = m.conversa_dono_id
              WHERE m.empresa_id = $1 AND m.conversa_dono_id = $2 AND c.conta_id = $3
                AND m.autor = 'dono' AND m.processada_em IS NULL
              ORDER BY m.seq`,
            [ctx.empresaId, conversaId, ctx.contaId],
          );
          return rows;
        },
        null,
      );
      // Decifra FORA da transação: uma linha ilegível não destrói a conexão.
      return linhas.map((l) => ({
        id: l.id,
        seq: l.seq,
        texto: decifrar(cifrador, "mensagens_dono.texto", l.texto),
      }));
    },

    async marcarProcessadas(vez, mensagemIds) {
      const ids = mensagemIds.map((i) => lerUuid(i));
      if (ids.some((i) => i === null)) {
        throw new ErroModoDono("dado_invalido");
      }
      return comVez(vez, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.mensagens_dono SET processada_em = clock_timestamp()
            WHERE empresa_id = $1 AND conversa_dono_id = $2 AND autor = 'dono'
              AND processada_em IS NULL AND id = ANY($3::uuid[])`,
          [vez.empresaId, vez.conversaDonoId, ids],
        );
        return rowCount ?? 0;
      });
    },

    async estruturaDasMensagens(ctx) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      if (conversaId === null) {
        return [];
      }
      return noModoDono(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            seq: number;
            autor: AutorDono;
            criado_em: Date;
            processada: boolean;
          }>(
            `SELECT m.seq, m.autor, m.criado_em, (m.processada_em IS NOT NULL) AS processada
               FROM public.mensagens_dono m
               JOIN public.conversas_dono c
                 ON c.empresa_id = m.empresa_id AND c.id = m.conversa_dono_id
              WHERE m.empresa_id = $1 AND m.conversa_dono_id = $2 AND c.conta_id = $3
              ORDER BY m.seq`,
            [ctx.empresaId, conversaId, ctx.contaId],
          );
          return rows.map((l) => ({
            seq: l.seq,
            autor: l.autor,
            criadaEm: l.criado_em,
            processada: l.processada,
          }));
        },
        null,
      );
    },

    async lerHistorico(ctx) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await noModoDono(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            seq: number;
            papel: PapelHistoricoDono;
            blocos: Buffer;
          }>(
            `SELECT h.seq, h.papel, h.blocos
               FROM public.historico_dono h
               JOIN public.conversas_dono c
                 ON c.empresa_id = h.empresa_id AND c.id = h.conversa_dono_id
              WHERE h.empresa_id = $1 AND h.conversa_dono_id = $2 AND c.conta_id = $3
              ORDER BY h.seq`,
            [ctx.empresaId, conversaId, ctx.contaId],
          );
          return rows;
        },
        null,
      );
      return linhas.map((l) => {
        const json = decifrar(cifrador, "historico_dono.blocos", l.blocos);
        let blocos: unknown;
        try {
          blocos = JSON.parse(json);
        } catch (erro) {
          throw new ErroModoDono("dado_ilegivel", { cause: erro });
        }
        if (!Array.isArray(blocos)) {
          throw new ErroModoDono("dado_ilegivel");
        }
        return { seq: l.seq, papel: l.papel, blocos };
      });
    },

    async anexarHistorico(vez, papel, blocos) {
      if (
        (papel !== "user" && papel !== "assistant" && papel !== "system") ||
        !Array.isArray(blocos) ||
        blocos.length === 0
      ) {
        throw new ErroModoDono("dado_invalido");
      }
      const json = JSON.stringify(blocos);
      if (Buffer.byteLength(json, "utf8") > HISTORICO_BLOCOS_MAX_BYTES) {
        throw new ErroModoDono("dado_invalido");
      }
      const cifrador = await cifradorDaEmpresa(vez.empresaId);
      if (cifrador === null) {
        throw new ErroModoDono("dado_invalido");
      }
      const cifrado = cifrar(cifrador, "historico_dono.blocos", json);
      return comVez(vez, async (tx) => {
        const seq = await proximoSeqNaTransacao(
          tx,
          "historico_dono",
          vez.empresaId,
          vez.conversaDonoId,
        );
        await tx.query(
          `INSERT INTO public.historico_dono (empresa_id, conversa_dono_id, seq, papel, blocos)
           VALUES ($1, $2, $3, $4, $5)`,
          [vez.empresaId, vez.conversaDonoId, seq, papel, cifrado],
        );
        return { seq };
      });
    },

    async registrarChamada(vez, c, alertaMicrocentavos) {
      const micro = prepararChamada(c);
      return comVez(vez, (tx) => gravarChamadaNaTransacao(tx, vez, c, micro, alertaMicrocentavos));
    },

    async registrarChamadaTardia(vez, c) {
      // O custo de uma chamada que já saiu é do negócio da Axiordos mesmo que a vez tenha vencido:
      // soma na conversa sem conferir o turno (não grava texto nenhum, só números).
      const micro = prepararChamada(c);
      return noModoDono(
        vez.empresaId,
        (tx) => gravarChamadaNaTransacao(tx, vez, c, micro, undefined),
        vez.contaId,
      );
    },

    async marcarTeto(vez) {
      return comVez(vez, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.conversas_dono SET teto_em = clock_timestamp()
            WHERE empresa_id = $1 AND id = $2 AND teto_em IS NULL`,
          [vez.empresaId, vez.conversaDonoId],
        );
        return (rowCount ?? 0) > 0;
      });
    },

    async subirModelo(vez, modelo, motivo) {
      if (!ehUmDe(MOTIVOS_SUBIDA, motivo) || modelo.length < 1 || modelo.length > 100) {
        throw new ErroModoDono("dado_invalido");
      }
      return comVez(vez, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.conversas_dono
              SET modelo_atual = $3, subiu_em = clock_timestamp(), motivo_subida = $4
            WHERE empresa_id = $1 AND id = $2 AND subiu_em IS NULL AND modelo_atual <> $3`,
          [vez.empresaId, vez.conversaDonoId, modelo, motivo],
        );
        return (rowCount ?? 0) > 0;
      });
    },

    async atualizarContadores(vez, ajuste) {
      const valores = [
        ajuste.maisMensagensDono,
        ajuste.recusasSeguidas,
        ajuste.trocasSemResolver,
        ajuste.maisTrocasSemResolver,
      ];
      if (valores.some((v) => v !== undefined && !ehInteiroNaoNegativo(v))) {
        throw new ErroModoDono("dado_invalido");
      }
      await comVez(vez, async (tx) => {
        await tx.query(
          `UPDATE public.conversas_dono
              SET mensagens_dono = mensagens_dono + COALESCE($3::int, 0),
                  recusas_seguidas = COALESCE($4::int, recusas_seguidas),
                  trocas_sem_resolver = COALESCE($5::int, trocas_sem_resolver)
                                        + COALESCE($6::int, 0)
            WHERE empresa_id = $1 AND id = $2`,
          [
            vez.empresaId,
            vez.conversaDonoId,
            ajuste.maisMensagensDono ?? null,
            ajuste.recusasSeguidas ?? null,
            ajuste.trocasSemResolver ?? null,
            ajuste.maisTrocasSemResolver ?? null,
          ],
        );
      });
    },

    async transcricao(ctx) {
      const conversaId = lerUuid(ctx.conversaDonoId);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await noModoDono(
        ctx.empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            seq: number;
            autor: AutorDono;
            texto: Buffer;
            criado_em: Date;
          }>(
            `SELECT m.id, m.seq, m.autor, m.texto, m.criado_em
               FROM public.mensagens_dono m
               JOIN public.conversas_dono c
                 ON c.empresa_id = m.empresa_id AND c.id = m.conversa_dono_id
              WHERE m.empresa_id = $1 AND m.conversa_dono_id = $2 AND c.conta_id = $3
              ORDER BY m.seq`,
            [ctx.empresaId, conversaId, ctx.contaId],
          );
          return rows;
        },
        null,
      );
      return linhas.map((l) => ({
        id: l.id,
        seq: l.seq,
        autor: l.autor,
        texto: decifrar(cifrador, "mensagens_dono.texto", l.texto),
        criadaEm: l.criado_em,
      }));
    },

    async mensagensDoDonoHoje(empresaId) {
      return noModoDono(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ n: number }>(
            `SELECT count(*)::int AS n
               FROM public.mensagens_dono m
               JOIN public.conversas_dono c
                 ON c.empresa_id = m.empresa_id AND c.id = m.conversa_dono_id
               JOIN public.empresas e ON e.id = m.empresa_id
              WHERE m.empresa_id = $1 AND m.autor = 'dono' AND c.canal = 'simulador'
                AND (m.criado_em AT TIME ZONE e.fuso_horario)::date
                    = (clock_timestamp() AT TIME ZONE e.fuso_horario)::date`,
            [empresaId],
          );
          return rows[0]?.n ?? 0;
        },
        null,
      );
    },

    async custoDaConversaDono(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      return noModoDono(
        empresaId,
        async (tx) => {
          const conversa = await lerLinhaConversa(tx, empresaId, conversaId);
          if (conversa === null) {
            return null;
          }
          const { rows } = await tx.query<{
            id: string;
            criado_em: Date;
            modelo: string;
            esforco: ChamadaDaConversa["esforco"];
            motivo: ChamadaDaConversa["motivo"];
            motivo_subida: MotivoSubida | null;
            tokens_entrada: number;
            tokens_saida: number;
            tokens_cache_leitura: number;
            tokens_cache_escrita_5m: number;
            tokens_cache_escrita_1h: number;
            custo_nano_usd: string;
            custo_microcentavos: string;
            cambio_centavos_por_dolar: number;
            stop_reason: string | null;
            erro: string | null;
            duracao_ms: number;
          }>(
            `SELECT id, criado_em, modelo, esforco, motivo, motivo_subida, tokens_entrada,
                    tokens_saida, tokens_cache_leitura, tokens_cache_escrita_5m,
                    tokens_cache_escrita_1h, custo_nano_usd::text AS custo_nano_usd,
                    custo_microcentavos::text AS custo_microcentavos, cambio_centavos_por_dolar,
                    stop_reason, erro, duracao_ms
               FROM public.chamadas_dono
              WHERE empresa_id = $1 AND conversa_dono_id = $2 ORDER BY criado_em, id`,
            [empresaId, conversaId],
          );
          return {
            custoNanoUsd: conversa.custoNanoUsd,
            custoMicrocentavos: conversa.custoMicrocentavos,
            chamadas: rows.map((l) => ({
              id: l.id,
              criadaEm: l.criado_em,
              modelo: l.modelo,
              esforco: l.esforco,
              motivo: l.motivo,
              motivoSubida: l.motivo_subida,
              tokensEntrada: l.tokens_entrada,
              tokensSaida: l.tokens_saida,
              tokensCacheLeitura: l.tokens_cache_leitura,
              tokensCacheEscrita5m: l.tokens_cache_escrita_5m,
              tokensCacheEscrita1h: l.tokens_cache_escrita_1h,
              custoNanoUsd: BigInt(l.custo_nano_usd),
              custoMicrocentavos: BigInt(l.custo_microcentavos),
              cambioCentavosPorDolar: l.cambio_centavos_por_dolar,
              stopReason: l.stop_reason,
              erro: l.erro,
              duracaoMs: l.duracao_ms,
            })),
          };
        },
        null,
      );
    },
  };
}

const padrao = (): ModoDonoConversas =>
  criarModoDonoConversas({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const abrirOuAcharConversaDono: ModoDonoConversas["abrirOuAcharConversaDono"] = (entrada) =>
  padrao().abrirOuAcharConversaDono(entrada);
export const lerConversaDono: ModoDonoConversas["lerConversaDono"] = (empresaId, conversaId) =>
  padrao().lerConversaDono(empresaId, conversaId);
export const conversaAbertaDoDono: ModoDonoConversas["conversaAbertaDoDono"] = (
  empresaId,
  contaId,
  canal,
) => padrao().conversaAbertaDoDono(empresaId, contaId, canal);
export const gravarMensagemDono: ModoDonoConversas["gravarMensagemDono"] = (
  ctx,
  texto,
  idExterno,
) => padrao().gravarMensagemDono(ctx, texto, idExterno);
export const gravarMensagemSecretaria: ModoDonoConversas["gravarMensagemSecretaria"] = (
  vez,
  texto,
) => padrao().gravarMensagemSecretaria(vez, texto);
export const pegarVez: ModoDonoConversas["pegarVez"] = (ctx) => padrao().pegarVez(ctx);
export const soltarVez: ModoDonoConversas["soltarVez"] = (vez) => padrao().soltarVez(vez);
export const pendentesDoDono: ModoDonoConversas["pendentesDoDono"] = (ctx) =>
  padrao().pendentesDoDono(ctx);
export const marcarProcessadas: ModoDonoConversas["marcarProcessadas"] = (vez, ids) =>
  padrao().marcarProcessadas(vez, ids);
export const estruturaDasMensagens: ModoDonoConversas["estruturaDasMensagens"] = (ctx) =>
  padrao().estruturaDasMensagens(ctx);
export const lerHistorico: ModoDonoConversas["lerHistorico"] = (ctx) => padrao().lerHistorico(ctx);
export const anexarHistorico: ModoDonoConversas["anexarHistorico"] = (vez, papel, blocos) =>
  padrao().anexarHistorico(vez, papel, blocos);
export const registrarChamada: ModoDonoConversas["registrarChamada"] = (vez, chamada, alerta) =>
  padrao().registrarChamada(vez, chamada, alerta);
export const registrarChamadaTardia: ModoDonoConversas["registrarChamadaTardia"] = (vez, chamada) =>
  padrao().registrarChamadaTardia(vez, chamada);
export const marcarTeto: ModoDonoConversas["marcarTeto"] = (vez) => padrao().marcarTeto(vez);
export const subirModelo: ModoDonoConversas["subirModelo"] = (vez, modelo, motivo) =>
  padrao().subirModelo(vez, modelo, motivo);
export const atualizarContadores: ModoDonoConversas["atualizarContadores"] = (vez, ajuste) =>
  padrao().atualizarContadores(vez, ajuste);
export const transcricao: ModoDonoConversas["transcricao"] = (ctx) => padrao().transcricao(ctx);
export const mensagensDoDonoHoje: ModoDonoConversas["mensagensDoDonoHoje"] = (empresaId) =>
  padrao().mensagensDoDonoHoje(empresaId);
export const custoDaConversaDono: ModoDonoConversas["custoDaConversaDono"] = (
  empresaId,
  conversaId,
) => padrao().custoDaConversaDono(empresaId, conversaId);
