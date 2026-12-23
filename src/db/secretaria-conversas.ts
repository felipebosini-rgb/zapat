import { lerTextoObrigatorio, lerTextoOpcional } from "../dominio/agenda.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  CANAIS,
  type Canal,
  CONTEXTO_EMPRESA_MAX,
  type ContextoConversa,
  canalCombinaComTelefone,
  type Desfecho,
  ESFORCOS,
  type Esforco,
  type EstadoConversa,
  ehUmDe,
  HISTORICO_BLOCOS_MAX_BYTES,
  MENSAGEM_TEXTO_MAX,
  MOTIVOS_CHAMADA,
  MOTIVOS_DONO,
  MOTIVOS_SUBIDA,
  type MotivoChamada,
  type MotivoDono,
  type MotivoSubida,
  microcentavosDeNano,
  RESUMO_AVISO_MAX,
  VEZ_VALIDADE_MINUTOS,
} from "../dominio/secretaria.ts";
import { normalizarTelefone } from "../dominio/telefone.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { ErroEmpresaInexistente } from "./clientes.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";

/**
 * Conversas da secretária (fatia 1.5a): a janela de 24 horas de um telefone com a empresa num
 * canal, as mensagens (o que foi DITO), o histórico do modelo (o que vai para a API, só cresce), as
 * chamadas ao modelo (custo), a vez do turno, a cota do plano (R11) e os avisos ao dono.
 *
 * Todo texto pessoal (telefone, mensagens, blocos do histórico, resumo do aviso) vai cifrado
 * (padrão da 1.3c), com o cofre obtido ANTES de `comEmpresa` e a leitura decifrada FORA da
 * transação; dado que não decifra é erro fechado (`ErroSecretaria("dado_ilegivel")`, nunca texto
 * parcial). Toda gravação da secretária usa `ATOR_SECRETARIA`; só `liberarConversa` usa a conta do
 * dono. Nenhum erro nem log leva texto de conversa.
 *
 * Travas consultivas (docs/banco.md, "Secretária"): 7301 = cliente (compartilhada com o link, em
 * `secretaria-agenda.ts`), 7302 = abrir a conversa de um telefone e atribuir o `seq` das mensagens
 * e do histórico, 7303 = contar a cota do mês de uma empresa. Ordem: 7302, depois 7303.
 *
 * A VEZ do turno é um arrendamento gravado na conversa (`turno_id`, `turno_desde`): a chamada ao
 * modelo leva segundos e não dá para segurar uma transação aberta. Quem a perde (passou de 3
 * minutos e outro a pegou, ou ela expirou) não grava mais nada: toda gravação do turno confere o
 * `turno_id` e recusa com `ErroSecretaria("vez_perdida")`.
 */

export class ErroSecretaria extends Error {
  readonly codigo: "dado_ilegivel" | "vez_perdida" | "dado_invalido" | "erro_interno";
  constructor(
    codigo: "dado_ilegivel" | "vez_perdida" | "dado_invalido" | "erro_interno",
    opcoes?: { cause?: unknown },
  ) {
    super(codigo, opcoes);
    this.name = "ErroSecretaria";
    this.codigo = codigo;
  }
}

const CLASSE_TRAVA_CONVERSA = 7302;
const CLASSE_TRAVA_COTA = 7303;

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

export interface Conversa {
  readonly id: string;
  readonly empresaId: EmpresaId;
  readonly canal: Canal;
  readonly teste: boolean;
  /** HMAC-SHA256 do telefone (o mesmo de `clientes.telefone_indice`). */
  readonly telefoneIndice: Buffer;
  readonly clienteId: string | null;
  readonly iniciadaPor: string | null;
  readonly abertaEm: Date;
  readonly janelaFim: Date;
  readonly estado: EstadoConversa;
  readonly motivoDono: MotivoDono | null;
  readonly modeloAtual: string;
  readonly subiuEm: Date | null;
  readonly motivoSubida: MotivoSubida | null;
  readonly recusasSeguidas: number;
  readonly trocasSemResolver: number;
  readonly mensagensCliente: number;
  /** Nano-dólar (bilionésimo de dólar), inteiro (R13). */
  readonly custoNanoUsd: bigint;
  /** Microcentavo de real (milionésimo de centavo), inteiro (R13). */
  readonly custoMicrocentavos: bigint;
  readonly alertaCustoEm: Date | null;
  readonly contaNaCota: boolean;
  readonly excedente: boolean;
  /** O texto da parte da empresa no prompt, CONGELADO na abertura. */
  readonly contextoEmpresa: string;
  readonly versaoPrompt: string;
  readonly desfecho: Desfecho | null;
  /**
   * Orçamentos ligados para esta conversa, CONGELADO na abertura (fatia 2.1a): decide quais
   * ferramentas e qual seção do prompt a conversa tem. Sem UPDATE para o app.
   */
  readonly orcamentosLigados: boolean;
}

/** O contexto que a agenda da secretária recebe, montado da conversa (nunca do modelo). */
export function contextoDe(conversa: Conversa): ContextoConversa {
  return {
    empresaId: conversa.empresaId,
    conversaId: conversa.id,
    telefoneIndice: conversa.telefoneIndice,
    clienteId: conversa.clienteId,
  };
}

export interface EntradaConversa {
  readonly empresaId: EmpresaId;
  readonly canal: Canal;
  /** Qualquer formato aceito por `normalizarTelefone`. Simulador: só o prefixo `+99900`; WhatsApp: nunca. */
  readonly telefone: string;
  /** Conta do dono ou administrador que abriu o teste (simulador). */
  readonly iniciadaPor?: ContaId | null;
  /** ID do modelo no começo da conversa (o padrão da configuração). */
  readonly modeloInicial: string;
  /** A parte da empresa no prompt, congelada na abertura (até 12.000 caracteres). */
  readonly contextoEmpresa: string;
  /** Hash da parte fixa e das ferramentas na abertura. */
  readonly versaoPrompt: string;
  /** Orçamentos ligados (fatia 2.1a), congelado na abertura. Ausente: desligado, como antes. */
  readonly orcamentosLigados?: boolean;
}

export type ResultadoAbertura =
  | { readonly ok: true; readonly conversa: Conversa; readonly criada: boolean }
  | { readonly ok: false; readonly motivo: "dado_invalido" | "empresa_inativa" };

/** A vez do turno: quem a tem pode gravar; o `turnoId` é a prova. */
export interface Vez {
  readonly empresaId: EmpresaId;
  readonly conversaId: string;
  readonly turnoId: string;
}

export type ResultadoMensagem =
  | { readonly ok: true; readonly id: string; readonly seq: number }
  | { readonly ok: false; readonly motivo: "dado_invalido" | "duplicada" };

export interface MensagemPendente {
  readonly id: string;
  readonly seq: number;
  readonly texto: string;
}

export interface MensagemDaConversa {
  readonly id: string;
  readonly seq: number;
  readonly autor: "cliente" | "secretaria";
  readonly texto: string;
  readonly criadaEm: Date;
}

export interface EstruturaDaMensagem {
  readonly seq: number;
  readonly autor: "cliente" | "secretaria";
  readonly criadaEm: Date;
}

/**
 * O papel de uma mensagem do histórico. `system` é o aviso das guardas de saída (a API aceita
 * `{role: "system"}` dentro de `messages` no Haiku 5.5 e no Sonnet 5.5).
 */
export type PapelHistorico = "user" | "assistant" | "system";

export interface BlocoHistorico {
  readonly seq: number;
  readonly papel: PapelHistorico;
  /** O JSON dos blocos de conteúdo, exatamente como foi anexado (nunca alterado). */
  readonly blocos: readonly unknown[];
}

export interface UsoDaChamada {
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita5m: number;
  readonly cacheEscrita1h: number;
}

export interface ChamadaRegistrada {
  readonly modelo: string;
  readonly esforco: Esforco;
  readonly motivo: MotivoChamada;
  readonly motivoSubida: MotivoSubida | null;
  readonly uso: UsoDaChamada;
  /** Nano-dólar (inteiro). Os microcentavos saem daqui e do câmbio (arredondando para cima). */
  readonly custoNanoUsd: bigint;
  readonly cambioCentavosPorDolar: number;
  readonly stopReason: string | null;
  /** Código fixo (minúsculas e `_`), nunca mensagem. */
  readonly erro: string | null;
  readonly duracaoMs: number;
}

export interface TotaisDeCusto {
  readonly custoNanoUsd: bigint;
  readonly custoMicrocentavos: bigint;
  /** `true` só na chamada que cruzou o alerta pela primeira vez. */
  readonly alertaCruzado: boolean;
}

/** `recusasSeguidas` e `trocasSemResolver` são valores novos; `mais*` somam. */
export interface AjusteContadores {
  readonly maisMensagensCliente?: number;
  readonly recusasSeguidas?: number;
  readonly trocasSemResolver?: number;
  readonly maisTrocasSemResolver?: number;
}

export type ResultadoChamarDono =
  | { readonly ok: true; readonly avisoId: string | null; readonly jaChamado: boolean }
  | { readonly ok: false; readonly motivo: "dado_invalido" };

export interface ConversaDeTeste {
  readonly id: string;
  readonly abertaEm: Date;
  readonly janelaFim: Date;
  readonly estado: EstadoConversa;
  readonly motivoDono: MotivoDono | null;
  readonly mensagensCliente: number;
  readonly iniciadaPor: string | null;
}

export interface ChamadaDaConversa {
  readonly id: string;
  readonly criadaEm: Date;
  readonly modelo: string;
  readonly esforco: Esforco;
  readonly motivo: MotivoChamada;
  readonly motivoSubida: MotivoSubida | null;
  readonly tokensEntrada: number;
  readonly tokensSaida: number;
  readonly tokensCacheLeitura: number;
  readonly tokensCacheEscrita5m: number;
  readonly tokensCacheEscrita1h: number;
  readonly custoNanoUsd: bigint;
  readonly custoMicrocentavos: bigint;
  readonly cambioCentavosPorDolar: number;
  readonly stopReason: string | null;
  readonly erro: string | null;
  readonly duracaoMs: number;
}

export interface CustoDaConversa {
  readonly custoNanoUsd: bigint;
  readonly custoMicrocentavos: bigint;
  readonly chamadas: readonly ChamadaDaConversa[];
}

export interface UsoDoMes {
  /** Primeiro dia do mês, "AAAA-MM-01", no fuso da empresa. */
  readonly mes: string;
  readonly cota: number | null;
  readonly conversasNaCota: number;
  readonly excedentes: number;
  readonly conversasDeTeste: number;
  readonly custoNanoUsd: bigint;
  readonly custoMicrocentavos: bigint;
  readonly chamadas: number;
}

export interface SecretariaConversas {
  /**
   * Acha a conversa do telefone no canal que ainda está na janela de 24 h, ou abre outra (com o
   * contexto congelado e, se conta na cota, a contagem do mês). Duas primeiras mensagens
   * simultâneas do mesmo telefone dão uma conversa só.
   */
  abrirOuAcharConversa(entrada: EntradaConversa): Promise<ResultadoAbertura>;
  lerConversa(empresaId: EmpresaId, conversaId: string): Promise<Conversa | null>;
  /**
   * Grava a mensagem do cliente (nunca se perde): `seq` sem buraco nem repetição, atribuído sob
   * trava. `idExterno` (id da mensagem na Meta, a partir da 1.4) repetido: `duplicada` (R6).
   */
  gravarMensagemCliente(
    empresaId: EmpresaId,
    conversaId: string,
    texto: string,
    idExterno?: string,
  ): Promise<ResultadoMensagem>;
  /** Quem ganhou a vez grava a resposta da secretária. Sem a vez: `vez_perdida`. */
  gravarMensagemSecretaria(
    vez: Vez,
    texto: string,
  ): Promise<{ readonly id: string; readonly seq: number }>;
  /**
   * Pega a vez do turno: só um processo ganha; a vez expira em 3 minutos. `null` = outro tem a
   * vez (a mensagem já está gravada e será tratada pelo turno em andamento).
   */
  pegarVez(empresaId: EmpresaId, conversaId: string): Promise<Vez | null>;
  /** Solta a vez, só se ainda for a sua. */
  soltarVez(vez: Vez): Promise<boolean>;
  /** As mensagens do cliente ainda não tratadas, em ordem. */
  pendentesDoCliente(empresaId: EmpresaId, conversaId: string): Promise<MensagemPendente[]>;
  /** Marca as mensagens do cliente como tratadas (só com a vez). Devolve quantas. */
  marcarProcessadas(vez: Vez, mensagemIds: readonly string[]): Promise<number>;
  /** Os últimos `seq` de cada autor (0 = nenhuma), para o "sim na mensagem seguinte" (R5). */
  ultimasSeqs(
    empresaId: EmpresaId,
    conversaId: string,
  ): Promise<{ readonly cliente: number; readonly secretaria: number }>;
  /**
   * A ordem das mensagens da conversa (sem texto, sem decifrar): `seq`, autor e instante de
   * gravação. Base das três conferências do "sim" (R5): a proposta foi mostrada e a resposta é a
   * seguinte.
   */
  seqsDasMensagens(empresaId: EmpresaId, conversaId: string): Promise<EstruturaDaMensagem[]>;
  /**
   * O que o histórico do modelo tem por último ficou sem resposta e já saiu da fila: a primeira
   * pendente (`primeiraSeq`) chegou depois da última linha dele, e a secretária não disse nada depois
   * dessa linha. Compara a HORA do banco, não a ordem das mensagens (o cliente pode escrever de novo
   * enquanto a secretária responde). Sem histórico, sem a mensagem ou de outra empresa: `false`.
   */
  ficouSemResposta(empresaId: EmpresaId, conversaId: string, primeiraSeq: number): Promise<boolean>;
  /** O histórico do modelo, decifrado fora da transação, em ordem. */
  lerHistorico(empresaId: EmpresaId, conversaId: string): Promise<BlocoHistorico[]>;
  /** Acrescenta ao histórico (só cresce), com a vez. Devolve o `seq`. */
  anexarHistorico(
    vez: Vez,
    papel: PapelHistorico,
    blocos: readonly unknown[],
  ): Promise<{ readonly seq: number }>;
  /**
   * Registra uma chamada ao modelo (M9) e soma o custo na conversa. `alertaMicrocentavos`: ao
   * cruzar esse valor pela primeira vez, marca `alerta_custo_em`.
   */
  registrarChamada(
    vez: Vez,
    chamada: ChamadaRegistrada,
    alertaMicrocentavos?: bigint,
  ): Promise<TotaisDeCusto>;
  /**
   * Soma o custo de uma chamada que já saiu quando a vez do turno acabou no meio dela: o
   * `registrarChamada` recusa (`vez_perdida`) e o custo ficaria de fora do teto (M8). Não confere o
   * turno, não marca alerta e só grava números (nenhum texto de conversa).
   */
  registrarChamadaTardia(vez: Vez, chamada: ChamadaRegistrada): Promise<TotaisDeCusto>;
  /** Sobe o modelo (M5: uma vez e não desce). `false` se já tinha subido ou o modelo é o mesmo. */
  subirModelo(vez: Vez, modelo: string, motivo: MotivoSubida): Promise<boolean>;
  atualizarContadores(vez: Vez, ajuste: AjusteContadores): Promise<void>;
  /** A conversa passa a "precisa do dono" (R8) e o aviso nasce, com o resumo cifrado. */
  chamarDono(
    vez: Vez,
    dados: { readonly motivo: MotivoDono; readonly resumo?: string | null },
  ): Promise<ResultadoChamarDono>;
  /** O dono libera: volta a `ativa` e o aviso é resolvido (ator: a conta da sessão). */
  liberarConversa(empresaId: EmpresaId, conversaId: string, contaId: ContaId): Promise<boolean>;
  transcricao(empresaId: EmpresaId, conversaId: string): Promise<MensagemDaConversa[]>;
  conversasDeTeste(empresaId: EmpresaId, limite?: number): Promise<ConversaDeTeste[]>;
  /** Administrador: custo da conversa e das chamadas. */
  custoDaConversa(empresaId: EmpresaId, conversaId: string): Promise<CustoDaConversa | null>;
  /** Administrador: uso do mês corrente (fuso da empresa). */
  usoDoMes(empresaId: EmpresaId): Promise<UsoDoMes | null>;
  /** Mensagens de teste do cliente hoje (fuso da empresa): base do limite diário do simulador. */
  mensagensDeTesteHoje(empresaId: EmpresaId): Promise<number>;
}

export interface OpcoesSecretariaConversas {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

interface LinhaConversa {
  id: string;
  empresa_id: EmpresaId;
  canal: Canal;
  teste: boolean;
  telefone_indice: Buffer;
  cliente_id: string | null;
  iniciada_por: string | null;
  aberta_em: Date;
  janela_fim: Date;
  estado: EstadoConversa;
  motivo_dono: MotivoDono | null;
  modelo_atual: string;
  subiu_em: Date | null;
  motivo_subida: MotivoSubida | null;
  recusas_seguidas: number;
  trocas_sem_resolver: number;
  mensagens_cliente: number;
  custo_nano_usd: string;
  custo_microcentavos: string;
  alerta_custo_em: Date | null;
  conta_na_cota: boolean;
  excedente: boolean;
  contexto_empresa: string;
  versao_prompt: string;
  desfecho: Desfecho | null;
  orcamentos_ligados: boolean;
}

// bigint volta como texto (sem perder precisão): vira BigInt aqui.
const COLUNAS_CONVERSA = `id, empresa_id, canal, teste, telefone_indice, cliente_id, iniciada_por,
  aberta_em, janela_fim, estado, motivo_dono, modelo_atual, subiu_em, motivo_subida,
  recusas_seguidas, trocas_sem_resolver, mensagens_cliente, custo_nano_usd::text AS custo_nano_usd,
  custo_microcentavos::text AS custo_microcentavos, alerta_custo_em, conta_na_cota, excedente,
  contexto_empresa, versao_prompt, desfecho, orcamentos_ligados`;

function paraConversa(l: LinhaConversa): Conversa {
  return {
    id: l.id,
    empresaId: l.empresa_id,
    canal: l.canal,
    teste: l.teste,
    telefoneIndice: l.telefone_indice,
    clienteId: l.cliente_id,
    iniciadaPor: l.iniciada_por,
    abertaEm: l.aberta_em,
    janelaFim: l.janela_fim,
    estado: l.estado,
    motivoDono: l.motivo_dono,
    modeloAtual: l.modelo_atual,
    subiuEm: l.subiu_em,
    motivoSubida: l.motivo_subida,
    recusasSeguidas: l.recusas_seguidas,
    trocasSemResolver: l.trocas_sem_resolver,
    mensagensCliente: l.mensagens_cliente,
    custoNanoUsd: BigInt(l.custo_nano_usd),
    custoMicrocentavos: BigInt(l.custo_microcentavos),
    alertaCustoEm: l.alerta_custo_em,
    contaNaCota: l.conta_na_cota,
    excedente: l.excedente,
    contextoEmpresa: l.contexto_empresa,
    versaoPrompt: l.versao_prompt,
    desfecho: l.desfecho,
    orcamentosLigados: l.orcamentos_ligados,
  };
}

async function lerLinhaConversa(
  tx: Transacao,
  empresaId: EmpresaId,
  conversaId: string,
): Promise<Conversa | null> {
  const { rows } = await tx.query<LinhaConversa>(
    `SELECT ${COLUNAS_CONVERSA} FROM public.conversas WHERE empresa_id = $1 AND id = $2`,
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

/** Primeiro dia do mês corrente no fuso da empresa, "AAAA-MM-DD", pelo relógio do banco. */
const MES_CORRENTE = `date_trunc('month', clock_timestamp() AT TIME ZONE e.fuso_horario)::date`;

/**
 * O próximo `seq` de uma tabela da conversa, sob a trava 7302 (sem buraco nem repetição). Exportado
 * (fatia 2.1a) para quem grava mensagem na conversa FORA deste módulo (a aprovação do dono e a
 * mensagem com foto) pegar o `seq` da mesma forma, com a mesma trava. O SQL e a chave da trava
 * (`7302`, `<tabela>:<conversa>`) são os de sempre.
 */
export async function proximoSeqNaTransacao(
  tx: Transacao,
  tabela: "mensagens" | "historico_modelo",
  empresaId: EmpresaId,
  conversaId: string,
): Promise<number> {
  await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
    CLASSE_TRAVA_CONVERSA,
    `${tabela}:${conversaId}`,
  ]);
  const { rows } = await tx.query<{ seq: number }>(
    `SELECT COALESCE(max(seq), 0) + 1 AS seq FROM public.${tabela}
      WHERE empresa_id = $1 AND conversa_id = $2`,
    [empresaId, conversaId],
  );
  return rows[0]?.seq ?? 1;
}

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarSecretariaConversas({
  comEmpresa,
  cofre,
}: OpcoesSecretariaConversas): SecretariaConversas {
  /** O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. `null` = empresa inexistente. */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroSecretaria("erro_interno", { cause: erro });
    }
  }

  /** Roda a transação da secretária; erro inesperado vira `erro_interno` (sem texto). */
  async function naSecretaria<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    atorId: ContaId | null = ATOR_SECRETARIA,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, atorId === null ? {} : { atorId });
    } catch (erro) {
      if (erro instanceof ErroSecretaria) {
        throw erro;
      }
      throw new ErroSecretaria("erro_interno", { cause: erro });
    }
  }

  /**
   * Transação de quem tem a vez: confere o `turno_id` e a validade (3 minutos) da vez e trava a
   * linha da conversa (sem bloquear a gravação de mensagens novas). Sem a vez: `vez_perdida`.
   */
  async function comVez<T>(vez: Vez, fn: (tx: Transacao) => Promise<T>): Promise<T> {
    return naSecretaria(vez.empresaId, async (tx) => {
      const { rowCount } = await tx.query(
        `SELECT 1 FROM public.conversas
          WHERE empresa_id = $1 AND id = $2 AND turno_id = $3
            AND turno_desde > clock_timestamp() - make_interval(mins => $4::int)
            FOR NO KEY UPDATE`,
        [vez.empresaId, vez.conversaId, vez.turnoId, VEZ_VALIDADE_MINUTOS],
      );
      if (!rowCount) {
        throw new ErroSecretaria("vez_perdida");
      }
      return fn(tx);
    });
  }

  function cifrar(
    cifrador: CifradorEmpresa,
    campo: Parameters<CifradorEmpresa["cifrar"]>[0],
    texto: string,
  ): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroSecretaria("erro_interno", { cause: erro });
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
        throw new ErroSecretaria("dado_ilegivel", { cause: erro });
      }
      throw erro;
    }
  }

  /** Cota do plano (R11): conta o mês (já com a conversa nova), marca excedente e cria os avisos. */
  async function contarCota(
    tx: Transacao,
    empresaId: EmpresaId,
    conversaId: string,
  ): Promise<void> {
    const { rows: meses } = await tx.query<{ mes: string; cota: number | null }>(
      `SELECT to_char(${MES_CORRENTE}, 'YYYY-MM-DD') AS mes, e.cota_conversas_mes AS cota
         FROM public.empresas e WHERE e.id = $1`,
      [empresaId],
    );
    const ref = meses[0];
    if (ref === undefined) {
      return;
    }
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM public.conversas c JOIN public.empresas e ON e.id = c.empresa_id
        WHERE c.empresa_id = $1 AND c.conta_na_cota
          AND (c.aberta_em AT TIME ZONE e.fuso_horario) >= $2::date
          AND (c.aberta_em AT TIME ZONE e.fuso_horario) < ($2::date + interval '1 month')`,
      [empresaId, ref.mes],
    );
    const n = rows[0]?.n ?? 0;
    const cota = ref.cota;
    if (cota === null) {
      return;
    }
    // Passou de 100 %: segue atendendo; o excedente fica registrado para a fatura seguinte.
    if (n > cota) {
      await tx.query(
        "UPDATE public.conversas SET excedente = true WHERE empresa_id = $1 AND id = $2",
        [empresaId, conversaId],
      );
    }
    // Avisos de 80 % e 100 %, um de cada por mês (a restrição única desfaz a repetição).
    const avisos: Array<"cota_80" | "cota_100"> = [];
    if (n * 100 >= cota * 80) {
      avisos.push("cota_80");
    }
    if (n >= cota) {
      avisos.push("cota_100");
    }
    for (const tipo of avisos) {
      await tx.query(
        `INSERT INTO public.avisos_dono (empresa_id, tipo, referencia_mes)
         VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING`,
        [empresaId, tipo, ref.mes],
      );
    }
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
      throw new ErroSecretaria("dado_invalido");
    }
    return microcentavosDeNano(c.custoNanoUsd, c.cambioCentavosPorDolar);
  }

  /** Grava a chamada e soma o custo na conversa (dentro da transação de quem chama). */
  async function gravarChamadaNaTransacao(
    tx: Transacao,
    vez: Vez,
    c: ChamadaRegistrada,
    micro: bigint,
    alertaMicrocentavos: bigint | undefined,
  ): Promise<TotaisDeCusto> {
    await tx.query(
      `INSERT INTO public.chamadas_modelo
           (empresa_id, conversa_id, turno_id, modelo, esforco, motivo, motivo_subida,
            tokens_entrada, tokens_saida, tokens_cache_leitura, tokens_cache_escrita_5m,
            tokens_cache_escrita_1h, custo_nano_usd, cambio_centavos_por_dolar,
            custo_microcentavos, stop_reason, erro, duracao_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::bigint, $14,
                 $15::bigint, $16, $17, $18)`,
      [
        vez.empresaId,
        vez.conversaId,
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
      ],
    );
    const { rows } = await tx.query<{
      nano: string;
      micro: string;
      alertou: boolean;
    }>(
      `UPDATE public.conversas
            SET custo_nano_usd = custo_nano_usd + $3::bigint,
                custo_microcentavos = custo_microcentavos + $4::bigint
          WHERE empresa_id = $1 AND id = $2
        RETURNING custo_nano_usd::text AS nano, custo_microcentavos::text AS micro,
                  (alerta_custo_em IS NULL) AS alertou`,
      [vez.empresaId, vez.conversaId, c.custoNanoUsd.toString(), micro.toString()],
    );
    const l = rows[0];
    if (l === undefined) {
      throw new Error("sem_linha");
    }
    const total = BigInt(l.micro);
    let alertaCruzado = false;
    if (alertaMicrocentavos !== undefined && l.alertou && total >= alertaMicrocentavos) {
      await tx.query(
        `UPDATE public.conversas SET alerta_custo_em = clock_timestamp()
            WHERE empresa_id = $1 AND id = $2 AND alerta_custo_em IS NULL`,
        [vez.empresaId, vez.conversaId],
      );
      alertaCruzado = true;
    }
    return { custoNanoUsd: BigInt(l.nano), custoMicrocentavos: total, alertaCruzado };
  }

  return {
    async abrirOuAcharConversa(entrada) {
      const e164 = normalizarTelefone(entrada.telefone);
      const contexto = lerTextoObrigatorio(entrada.contextoEmpresa, CONTEXTO_EMPRESA_MAX, true);
      if (
        e164 === null ||
        !ehUmDe(CANAIS, entrada.canal) ||
        !canalCombinaComTelefone(entrada.canal, e164) ||
        contexto === null ||
        typeof entrada.modeloInicial !== "string" ||
        entrada.modeloInicial.length < 1 ||
        entrada.modeloInicial.length > 100 ||
        typeof entrada.versaoPrompt !== "string" ||
        entrada.versaoPrompt.length < 1 ||
        entrada.versaoPrompt.length > 100
      ) {
        return { ok: false, motivo: "dado_invalido" };
      }
      let iniciadaPor: string | null = null;
      if (entrada.iniciadaPor !== undefined && entrada.iniciadaPor !== null) {
        try {
          iniciadaPor = parseContaId(entrada.iniciadaPor);
        } catch {
          return { ok: false, motivo: "dado_invalido" };
        }
      }
      const contextoEmpresa = contexto;
      const empresaId = entrada.empresaId;
      const canal = entrada.canal;
      const teste = canal === "simulador";

      // Cofre ANTES de comEmpresa, nunca dentro.
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const telefoneCifrado = cifrar(cifrador, "conversas.telefone", e164);
      const indice = cifrador.indiceTelefone(e164);

      return naSecretaria(empresaId, async (tx): Promise<ResultadoAbertura> => {
        // Duas primeiras mensagens simultâneas do mesmo telefone: uma abre, a outra acha.
        await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
          CLASSE_TRAVA_CONVERSA,
          `abrir:${empresaId}:${indice.toString("hex")}:${canal}`,
        ]);
        const ativa = await tx.query(
          "SELECT 1 FROM public.empresas WHERE id = $1 AND ativo FOR SHARE",
          [empresaId],
        );
        if (!ativa.rowCount) {
          return { ok: false, motivo: "empresa_inativa" };
        }
        const existente = await tx.query<{ id: string }>(
          `SELECT id FROM public.conversas
            WHERE empresa_id = $1 AND telefone_indice = $2 AND canal = $3
              AND janela_fim > clock_timestamp()
            ORDER BY janela_fim DESC LIMIT 1`,
          [empresaId, indice, canal],
        );
        const achada = existente.rows[0];
        if (achada !== undefined) {
          const conversa = await lerLinhaConversa(tx, empresaId, achada.id);
          if (conversa === null) {
            throw new Error("conversa_sumiu");
          }
          return { ok: true, conversa, criada: false };
        }

        if (!teste) {
          // A contagem do mês de uma empresa é uma fila só (7303), antes de inserir.
          await tx.query(
            `SELECT pg_advisory_xact_lock($1::int,
                      hashtext($2::text || ':' || to_char(${MES_CORRENTE}, 'YYYY-MM')))
               FROM public.empresas e WHERE e.id = $3::uuid`,
            [CLASSE_TRAVA_COTA, empresaId, empresaId],
          );
        }
        const novo = await tx.query<{ id: string }>(
          `WITH t AS (SELECT clock_timestamp() AS agora)
           INSERT INTO public.conversas
             (empresa_id, canal, teste, telefone, telefone_indice, iniciada_por, aberta_em,
              janela_fim, modelo_atual, conta_na_cota, contexto_empresa, versao_prompt,
              orcamentos_ligados)
           SELECT $1, $2, $3, $4, $5, $6, t.agora, t.agora + interval '24 hours', $7, $8, $9, $10,
                  $11
             FROM t
           RETURNING id`,
          [
            empresaId,
            canal,
            teste,
            telefoneCifrado,
            indice,
            iniciadaPor,
            entrada.modeloInicial,
            !teste,
            contextoEmpresa,
            entrada.versaoPrompt,
            entrada.orcamentosLigados === true,
          ],
        );
        const id = novo.rows[0]?.id;
        if (id === undefined) {
          throw new Error("sem_id");
        }
        if (!teste) {
          await contarCota(tx, empresaId, id);
        }
        const conversa = await lerLinhaConversa(tx, empresaId, id);
        if (conversa === null) {
          throw new Error("conversa_sumiu");
        }
        return { ok: true, conversa, criada: true };
      });
    },

    async lerConversa(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      return naSecretaria(empresaId, (tx) => lerLinhaConversa(tx, empresaId, conversaId), null);
    },

    async gravarMensagemCliente(empresaId, conversaIdBruto, texto, idExterno) {
      const conversaId = lerUuid(conversaIdBruto);
      const limpo = lerTextoObrigatorio(texto, MENSAGEM_TEXTO_MAX, true);
      const externo = idExterno === undefined ? null : lerTextoOpcional(idExterno, 200, false);
      if (conversaId === null || limpo === null || externo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrado = cifrar(cifrador, "mensagens.texto", limpo);
      return naSecretaria(empresaId, async (tx): Promise<ResultadoMensagem> => {
        const seq = await proximoSeqNaTransacao(tx, "mensagens", empresaId, conversaId);
        await tx.query("SAVEPOINT mensagem_cliente");
        try {
          const { rows } = await tx.query<{ id: string }>(
            `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto, id_externo)
             VALUES ($1, $2, $3, 'cliente', $4, $5) RETURNING id`,
            [empresaId, conversaId, seq, cifrado, externo],
          );
          const id = rows[0]?.id;
          if (id === undefined) {
            throw new Error("sem_id");
          }
          return { ok: true, id, seq };
        } catch (erro) {
          const codigo = codigoPg(erro);
          if (codigo === "23505" || codigo === "23503") {
            await tx.query("ROLLBACK TO SAVEPOINT mensagem_cliente");
            // 23505: o id da Meta já foi gravado (R6). 23503: conversa que não é desta empresa.
            return { ok: false, motivo: codigo === "23505" ? "duplicada" : "dado_invalido" };
          }
          throw erro;
        }
      });
    },

    async gravarMensagemSecretaria(vez, texto) {
      const limpo = lerTextoObrigatorio(texto, MENSAGEM_TEXTO_MAX, true);
      if (limpo === null) {
        throw new ErroSecretaria("dado_invalido");
      }
      const cifrador = await cifradorDaEmpresa(vez.empresaId);
      if (cifrador === null) {
        throw new ErroSecretaria("dado_invalido");
      }
      const cifrado = cifrar(cifrador, "mensagens.texto", limpo);
      return comVez(vez, async (tx) => {
        const seq = await proximoSeqNaTransacao(tx, "mensagens", vez.empresaId, vez.conversaId);
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto)
           VALUES ($1, $2, $3, 'secretaria', $4) RETURNING id`,
          [vez.empresaId, vez.conversaId, seq, cifrado],
        );
        const id = rows[0]?.id;
        if (id === undefined) {
          throw new Error("sem_id");
        }
        return { id, seq };
      });
    },

    async pegarVez(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      return naSecretaria(empresaId, async (tx) => {
        // Um UPDATE atômico: só um ganha; quem perde espera o outro e reavalia o WHERE.
        const { rows } = await tx.query<{ turno_id: string }>(
          `UPDATE public.conversas
              SET turno_id = uuidv7(), turno_desde = clock_timestamp()
            WHERE empresa_id = $1 AND id = $2
              AND (turno_id IS NULL
                   OR turno_desde < clock_timestamp() - make_interval(mins => $3::int))
          RETURNING turno_id`,
          [empresaId, conversaId, VEZ_VALIDADE_MINUTOS],
        );
        const turnoId = rows[0]?.turno_id;
        return turnoId === undefined ? null : { empresaId, conversaId, turnoId };
      });
    },

    async soltarVez(vez) {
      return naSecretaria(vez.empresaId, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.conversas SET turno_id = NULL, turno_desde = NULL
            WHERE empresa_id = $1 AND id = $2 AND turno_id = $3`,
          [vez.empresaId, vez.conversaId, vez.turnoId],
        );
        return (rowCount ?? 0) > 0;
      });
    },

    async pendentesDoCliente(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ id: string; seq: number; texto: Buffer }>(
            `SELECT id, seq, texto FROM public.mensagens
              WHERE empresa_id = $1 AND conversa_id = $2 AND autor = 'cliente'
                AND processada_em IS NULL
              ORDER BY seq`,
            [empresaId, conversaId],
          );
          return rows;
        },
        null,
      );
      // Decifra FORA da transação: uma linha ilegível não destrói a conexão.
      return linhas.map((l) => ({
        id: l.id,
        seq: l.seq,
        texto: decifrar(cifrador, "mensagens.texto", l.texto),
      }));
    },

    async marcarProcessadas(vez, mensagemIds) {
      const ids = mensagemIds.map((i) => lerUuid(i));
      if (ids.some((i) => i === null)) {
        throw new ErroSecretaria("dado_invalido");
      }
      return comVez(vez, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.mensagens SET processada_em = clock_timestamp()
            WHERE empresa_id = $1 AND conversa_id = $2 AND autor = 'cliente'
              AND processada_em IS NULL AND id = ANY($3::uuid[])`,
          [vez.empresaId, vez.conversaId, ids],
        );
        return rowCount ?? 0;
      });
    },

    async ultimasSeqs(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return { cliente: 0, secretaria: 0 };
      }
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ cliente: number; secretaria: number }>(
            `SELECT COALESCE(max(seq) FILTER (WHERE autor = 'cliente'), 0) AS cliente,
                    COALESCE(max(seq) FILTER (WHERE autor = 'secretaria'), 0) AS secretaria
               FROM public.mensagens WHERE empresa_id = $1 AND conversa_id = $2`,
            [empresaId, conversaId],
          );
          return { cliente: rows[0]?.cliente ?? 0, secretaria: rows[0]?.secretaria ?? 0 };
        },
        null,
      );
    },

    async seqsDasMensagens(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return [];
      }
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            seq: number;
            autor: "cliente" | "secretaria";
            criado_em: Date;
          }>(
            `SELECT seq, autor, criado_em FROM public.mensagens
              WHERE empresa_id = $1 AND conversa_id = $2 ORDER BY seq`,
            [empresaId, conversaId],
          );
          return rows.map((l) => ({ seq: l.seq, autor: l.autor, criadaEm: l.criado_em }));
        },
        null,
      );
    },

    async ficouSemResposta(empresaId, conversaIdBruto, primeiraSeq) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null || !Number.isInteger(primeiraSeq)) {
        return false;
      }
      const resultado = await naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ sim: boolean }>(
            `SELECT p.criado_em > h.criado_em AND NOT EXISTS (
                      SELECT 1 FROM public.mensagens r
                       WHERE r.empresa_id = $1 AND r.conversa_id = $2
                         AND r.autor = 'secretaria' AND r.criado_em > h.criado_em) AS sim
               FROM public.mensagens p,
                    (SELECT criado_em FROM public.historico_modelo
                      WHERE empresa_id = $1 AND conversa_id = $2 ORDER BY seq DESC LIMIT 1) h
              WHERE p.empresa_id = $1 AND p.conversa_id = $2 AND p.seq = $3`,
            [empresaId, conversaId, primeiraSeq],
          );
          return rows[0]?.sim === true;
        },
        null,
      );
      return resultado;
    },

    async lerHistorico(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            seq: number;
            papel: PapelHistorico;
            blocos: Buffer;
          }>(
            `SELECT seq, papel, blocos FROM public.historico_modelo
              WHERE empresa_id = $1 AND conversa_id = $2 ORDER BY seq`,
            [empresaId, conversaId],
          );
          return rows;
        },
        null,
      );
      return linhas.map((l) => {
        const json = decifrar(cifrador, "historico_modelo.blocos", l.blocos);
        let blocos: unknown;
        try {
          blocos = JSON.parse(json);
        } catch (erro) {
          throw new ErroSecretaria("dado_ilegivel", { cause: erro });
        }
        if (!Array.isArray(blocos)) {
          throw new ErroSecretaria("dado_ilegivel");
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
        throw new ErroSecretaria("dado_invalido");
      }
      const json = JSON.stringify(blocos);
      if (Buffer.byteLength(json, "utf8") > HISTORICO_BLOCOS_MAX_BYTES) {
        throw new ErroSecretaria("dado_invalido");
      }
      const cifrador = await cifradorDaEmpresa(vez.empresaId);
      if (cifrador === null) {
        throw new ErroSecretaria("dado_invalido");
      }
      const cifrado = cifrar(cifrador, "historico_modelo.blocos", json);
      return comVez(vez, async (tx) => {
        const seq = await proximoSeqNaTransacao(
          tx,
          "historico_modelo",
          vez.empresaId,
          vez.conversaId,
        );
        await tx.query(
          `INSERT INTO public.historico_modelo (empresa_id, conversa_id, seq, papel, blocos)
           VALUES ($1, $2, $3, $4, $5)`,
          [vez.empresaId, vez.conversaId, seq, papel, cifrado],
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
      return naSecretaria(vez.empresaId, (tx) =>
        gravarChamadaNaTransacao(tx, vez, c, micro, undefined),
      );
    },

    async subirModelo(vez, modelo, motivo) {
      if (!ehUmDe(MOTIVOS_SUBIDA, motivo) || modelo.length < 1 || modelo.length > 100) {
        throw new ErroSecretaria("dado_invalido");
      }
      return comVez(vez, async (tx) => {
        const { rowCount } = await tx.query(
          `UPDATE public.conversas
              SET modelo_atual = $3, subiu_em = clock_timestamp(), motivo_subida = $4
            WHERE empresa_id = $1 AND id = $2 AND subiu_em IS NULL AND modelo_atual <> $3`,
          [vez.empresaId, vez.conversaId, modelo, motivo],
        );
        return (rowCount ?? 0) > 0;
      });
    },

    async atualizarContadores(vez, ajuste) {
      const valores = [
        ajuste.maisMensagensCliente,
        ajuste.recusasSeguidas,
        ajuste.trocasSemResolver,
        ajuste.maisTrocasSemResolver,
      ];
      if (valores.some((v) => v !== undefined && !ehInteiroNaoNegativo(v))) {
        throw new ErroSecretaria("dado_invalido");
      }
      await comVez(vez, async (tx) => {
        await tx.query(
          `UPDATE public.conversas
              SET mensagens_cliente = mensagens_cliente + COALESCE($3::int, 0),
                  recusas_seguidas = COALESCE($4::int, recusas_seguidas),
                  trocas_sem_resolver = COALESCE($5::int, trocas_sem_resolver)
                                        + COALESCE($6::int, 0)
            WHERE empresa_id = $1 AND id = $2`,
          [
            vez.empresaId,
            vez.conversaId,
            ajuste.maisMensagensCliente ?? null,
            ajuste.recusasSeguidas ?? null,
            ajuste.trocasSemResolver ?? null,
            ajuste.maisTrocasSemResolver ?? null,
          ],
        );
      });
    },

    async chamarDono(vez, dados) {
      const resumo =
        dados.resumo === undefined || dados.resumo === null
          ? null
          : lerTextoOpcional(dados.resumo, RESUMO_AVISO_MAX, true);
      if (!ehUmDe(MOTIVOS_DONO, dados.motivo) || resumo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      let resumoCifrado: Buffer | null = null;
      if (resumo !== null) {
        const cifrador = await cifradorDaEmpresa(vez.empresaId);
        if (cifrador === null) {
          return { ok: false, motivo: "dado_invalido" };
        }
        resumoCifrado = cifrar(cifrador, "avisos_dono.resumo", resumo);
      }
      return comVez(vez, async (tx): Promise<ResultadoChamarDono> => {
        const { rowCount } = await tx.query(
          `UPDATE public.conversas
              SET estado = 'precisa_do_dono', motivo_dono = $3, desfecho = 'chamou_dono'
            WHERE empresa_id = $1 AND id = $2 AND estado = 'ativa'`,
          [vez.empresaId, vez.conversaId, dados.motivo],
        );
        if (!rowCount) {
          // Já estava chamado: nada novo (um aviso aberto por conversa).
          return { ok: true, avisoId: null, jaChamado: true };
        }
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.avisos_dono (empresa_id, tipo, conversa_id, motivo, resumo)
           VALUES ($1, 'precisa_do_dono', $2, $3, $4) RETURNING id`,
          [vez.empresaId, vez.conversaId, dados.motivo, resumoCifrado],
        );
        return { ok: true, avisoId: rows[0]?.id ?? null, jaChamado: false };
      });
    },

    async liberarConversa(empresaId, conversaIdBruto, contaId) {
      const conversaId = lerUuid(conversaIdBruto);
      let conta: ContaId;
      try {
        conta = parseContaId(contaId);
      } catch {
        throw new ErroSecretaria("dado_invalido");
      }
      // Quem libera é uma pessoa (a conta da sessão); os atores de sistema nunca.
      if (conversaId === null || conta === ATOR_SECRETARIA || conta === ATOR_LINK_PUBLICO) {
        throw new ErroSecretaria("dado_invalido");
      }
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rowCount } = await tx.query(
            `UPDATE public.conversas SET estado = 'ativa', motivo_dono = NULL
              WHERE empresa_id = $1 AND id = $2 AND estado = 'precisa_do_dono'`,
            [empresaId, conversaId],
          );
          await tx.query(
            `UPDATE public.avisos_dono SET resolvido_em = clock_timestamp(), resolvido_por = $3
              WHERE empresa_id = $1 AND conversa_id = $2 AND tipo = 'precisa_do_dono'
                AND resolvido_em IS NULL`,
            [empresaId, conversaId, conta],
          );
          return (rowCount ?? 0) > 0;
        },
        conta,
      );
    },

    async transcricao(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return [];
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            seq: number;
            autor: "cliente" | "secretaria";
            texto: Buffer;
            criado_em: Date;
          }>(
            `SELECT id, seq, autor, texto, criado_em FROM public.mensagens
              WHERE empresa_id = $1 AND conversa_id = $2 ORDER BY seq`,
            [empresaId, conversaId],
          );
          return rows;
        },
        null,
      );
      return linhas.map((l) => ({
        id: l.id,
        seq: l.seq,
        autor: l.autor,
        texto: decifrar(cifrador, "mensagens.texto", l.texto),
        criadaEm: l.criado_em,
      }));
    },

    async conversasDeTeste(empresaId, limite = 20) {
      const n = Number.isInteger(limite) ? Math.min(Math.max(limite, 1), 100) : 20;
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            id: string;
            aberta_em: Date;
            janela_fim: Date;
            estado: EstadoConversa;
            motivo_dono: MotivoDono | null;
            mensagens_cliente: number;
            iniciada_por: string | null;
          }>(
            `SELECT id, aberta_em, janela_fim, estado, motivo_dono, mensagens_cliente, iniciada_por
               FROM public.conversas
              WHERE empresa_id = $1 AND teste
              ORDER BY aberta_em DESC, id DESC LIMIT $2`,
            [empresaId, n],
          );
          return rows.map((l) => ({
            id: l.id,
            abertaEm: l.aberta_em,
            janelaFim: l.janela_fim,
            estado: l.estado,
            motivoDono: l.motivo_dono,
            mensagensCliente: l.mensagens_cliente,
            iniciadaPor: l.iniciada_por,
          }));
        },
        null,
      );
    },

    async custoDaConversa(empresaId, conversaIdBruto) {
      const conversaId = lerUuid(conversaIdBruto);
      if (conversaId === null) {
        return null;
      }
      return naSecretaria(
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
            esforco: Esforco;
            motivo: MotivoChamada;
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
               FROM public.chamadas_modelo
              WHERE empresa_id = $1 AND conversa_id = $2 ORDER BY criado_em, id`,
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

    async usoDoMes(empresaId) {
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            mes: string;
            cota: number | null;
            na_cota: number;
            excedentes: number;
            de_teste: number;
            nano: string;
            micro: string;
            chamadas: number;
          }>(
            `WITH m AS (
               SELECT e.id, e.fuso_horario, e.cota_conversas_mes AS cota, ${MES_CORRENTE} AS mes
                 FROM public.empresas e WHERE e.id = $1),
             c AS (
               SELECT cv.* FROM public.conversas cv, m
                WHERE cv.empresa_id = m.id
                  AND (cv.aberta_em AT TIME ZONE m.fuso_horario) >= m.mes::timestamp
                  AND (cv.aberta_em AT TIME ZONE m.fuso_horario) < (m.mes + interval '1 month'))
             SELECT to_char(m.mes, 'YYYY-MM-DD') AS mes, m.cota,
                    (SELECT count(*)::int FROM c WHERE c.conta_na_cota) AS na_cota,
                    (SELECT count(*)::int FROM c WHERE c.excedente) AS excedentes,
                    (SELECT count(*)::int FROM c WHERE c.teste) AS de_teste,
                    (SELECT COALESCE(sum(c.custo_nano_usd), 0)::text FROM c) AS nano,
                    (SELECT COALESCE(sum(c.custo_microcentavos), 0)::text FROM c) AS micro,
                    (SELECT count(*)::int FROM public.chamadas_modelo ch
                      WHERE ch.empresa_id = m.id AND ch.conversa_id IN (SELECT id FROM c)) AS chamadas
               FROM m`,
            [empresaId],
          );
          const l = rows[0];
          return l === undefined
            ? null
            : {
                mes: l.mes,
                cota: l.cota,
                conversasNaCota: l.na_cota,
                excedentes: l.excedentes,
                conversasDeTeste: l.de_teste,
                custoNanoUsd: BigInt(l.nano),
                custoMicrocentavos: BigInt(l.micro),
                chamadas: l.chamadas,
              };
        },
        null,
      );
    },

    async mensagensDeTesteHoje(empresaId) {
      return naSecretaria(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{ n: number }>(
            `SELECT count(*)::int AS n
               FROM public.mensagens m
               JOIN public.conversas c ON c.empresa_id = m.empresa_id AND c.id = m.conversa_id
               JOIN public.empresas e ON e.id = m.empresa_id
              WHERE m.empresa_id = $1 AND m.autor = 'cliente' AND c.teste
                AND (m.criado_em AT TIME ZONE e.fuso_horario)::date
                    = (clock_timestamp() AT TIME ZONE e.fuso_horario)::date`,
            [empresaId],
          );
          return rows[0]?.n ?? 0;
        },
        null,
      );
    },
  };
}

const padrao = (): SecretariaConversas =>
  criarSecretariaConversas({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const abrirOuAcharConversa: SecretariaConversas["abrirOuAcharConversa"] = (entrada) =>
  padrao().abrirOuAcharConversa(entrada);
export const lerConversa: SecretariaConversas["lerConversa"] = (empresaId, conversaId) =>
  padrao().lerConversa(empresaId, conversaId);
export const gravarMensagemCliente: SecretariaConversas["gravarMensagemCliente"] = (
  empresaId,
  conversaId,
  texto,
  idExterno,
) => padrao().gravarMensagemCliente(empresaId, conversaId, texto, idExterno);
export const gravarMensagemSecretaria: SecretariaConversas["gravarMensagemSecretaria"] = (
  vez,
  texto,
) => padrao().gravarMensagemSecretaria(vez, texto);
export const pegarVez: SecretariaConversas["pegarVez"] = (empresaId, conversaId) =>
  padrao().pegarVez(empresaId, conversaId);
export const soltarVez: SecretariaConversas["soltarVez"] = (vez) => padrao().soltarVez(vez);
export const pendentesDoCliente: SecretariaConversas["pendentesDoCliente"] = (
  empresaId,
  conversaId,
) => padrao().pendentesDoCliente(empresaId, conversaId);
export const marcarProcessadas: SecretariaConversas["marcarProcessadas"] = (vez, ids) =>
  padrao().marcarProcessadas(vez, ids);
export const ultimasSeqs: SecretariaConversas["ultimasSeqs"] = (empresaId, conversaId) =>
  padrao().ultimasSeqs(empresaId, conversaId);
export const lerHistorico: SecretariaConversas["lerHistorico"] = (empresaId, conversaId) =>
  padrao().lerHistorico(empresaId, conversaId);
export const anexarHistorico: SecretariaConversas["anexarHistorico"] = (vez, papel, blocos) =>
  padrao().anexarHistorico(vez, papel, blocos);
export const registrarChamada: SecretariaConversas["registrarChamada"] = (
  vez,
  chamada,
  alertaMicrocentavos,
) => padrao().registrarChamada(vez, chamada, alertaMicrocentavos);
export const subirModelo: SecretariaConversas["subirModelo"] = (vez, modelo, motivo) =>
  padrao().subirModelo(vez, modelo, motivo);
export const atualizarContadores: SecretariaConversas["atualizarContadores"] = (vez, ajuste) =>
  padrao().atualizarContadores(vez, ajuste);
export const chamarDono: SecretariaConversas["chamarDono"] = (vez, dados) =>
  padrao().chamarDono(vez, dados);
export const liberarConversa: SecretariaConversas["liberarConversa"] = (
  empresaId,
  conversaId,
  contaId,
) => padrao().liberarConversa(empresaId, conversaId, contaId);
export const transcricao: SecretariaConversas["transcricao"] = (empresaId, conversaId) =>
  padrao().transcricao(empresaId, conversaId);
export const conversasDeTeste: SecretariaConversas["conversasDeTeste"] = (empresaId, limite) =>
  padrao().conversasDeTeste(empresaId, limite);
export const custoDaConversa: SecretariaConversas["custoDaConversa"] = (empresaId, conversaId) =>
  padrao().custoDaConversa(empresaId, conversaId);
export const usoDoMes: SecretariaConversas["usoDoMes"] = (empresaId) =>
  padrao().usoDoMes(empresaId);
export const mensagensDeTesteHoje: SecretariaConversas["mensagensDeTesteHoje"] = (empresaId) =>
  padrao().mensagensDeTesteHoje(empresaId);
export const registrarChamadaTardia: SecretariaConversas["registrarChamadaTardia"] = (
  vez,
  chamada,
) => padrao().registrarChamadaTardia(vez, chamada);
export const seqsDasMensagens: SecretariaConversas["seqsDasMensagens"] = (empresaId, conversaId) =>
  padrao().seqsDasMensagens(empresaId, conversaId);
export const ficouSemResposta: SecretariaConversas["ficouSemResposta"] = (
  empresaId,
  conversaId,
  primeiraSeq,
) => padrao().ficouSemResposta(empresaId, conversaId, primeiraSeq);
