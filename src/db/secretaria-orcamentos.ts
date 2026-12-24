import { type ArmazenamentoFotos, novoNomeDeArquivo } from "../armazenamento/fotos.ts";
import { lerTextoObrigatorio, lerTextoOpcional } from "../dominio/agenda.ts";
import { ATOR_SECRETARIA } from "../dominio/atores.ts";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import {
  conferirFoto,
  contaDoDesconto,
  descontoMaximoEfetivo,
  descontoPrecisaDoDono,
  type EstadoOrcamento,
  FOTOS_POR_CONVERSA_MAX,
  LIMITE_ESPERANDO_POR_TELEFONE,
  lerDescricao,
  lerPercentual,
  lerRespostaDaPergunta,
  type OrigemOrcamento,
  PERGUNTAS_POR_SERVICO_MAX,
  RESPOSTAS_ORCAMENTO,
  type RespostaOrcamento,
  type TipoFoto,
  type TipoPreco,
  VALIDADE_DIAS_PADRAO,
} from "../dominio/orcamentos.ts";
import {
  type ContextoConversa,
  ehUmDe,
  MENSAGEM_TEXTO_MAX,
  VEZ_VALIDADE_MINUTOS,
} from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type CampoCifrado, exigirBytes } from "../seguranca/cifra.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { ErroEmpresaInexistente } from "./erros-plataforma.ts";
import { proximoSeqNaTransacao, type Vez } from "./secretaria-conversas.ts";

/**
 * Orçamentos e descontos do lado da SECRETÁRIA (fatia 2.1a, PR A). O caminho estreito entre o
 * modelo e o dinheiro: nenhuma função recebe empresa, telefone, cliente ou valor "vindos do
 * modelo". Tudo vem do `ContextoConversa` (montado pelo backend a partir da conversa) e do banco: a
 * conversa tem de existir na empresa, com o mesmo índice de telefone, aberta (janela de 24 h) e
 * `ativa` (R8). O telefone do orçamento é sempre o da conversa lida no banco, nunca o do contexto.
 *
 * Quem fala aqui é o `ATOR_SECRETARIA` (um único `comEmpresa(`); o dono aprova, não orça e cancela
 * pelo módulo `orcamentos-painel.ts`, com a conta da sessão. O banco confere a regra de novo
 * (trigger `app.orcamentos_transicao`): mesmo um erro daqui não grava desconto acima do máximo
 * como "enviado" nem aceita orçamento vencido.
 *
 * Travas consultivas (docs/banco.md, "Orçamentos"): `7304` = orçamentos de um telefone
 * (`orc:<empresa>:<índice em hexadecimal>`), tomada em `pedirOrcamento` e `aplicarDesconto` para o
 * limite de 3 e a substituição do desconto. Ordem: a linha da conversa (a vez, `FOR NO KEY
 * UPDATE`), depois `7304`, depois as linhas de `orcamentos`. `responderOrcamento`: conversa (vez) e
 * depois a linha do orçamento (`FOR UPDATE`), nunca a `7302`.
 *
 * O cofre vem ANTES de `comEmpresa` (regra de `chaves.ts`); a cifra é síncrona. Nenhum erro nem log
 * leva texto de conversa, descrição, resposta nem foto, e nenhum erro do banco é lido por
 * mensagem: só `code` e `constraint`.
 */

const CLASSE_TRAVA_ORCAMENTOS = 7304;

/** Erro inesperado: o código é fixo; a causa (sem texto) fica em `cause`. */
export class ErroSecretariaOrcamentos extends Error {
  readonly codigo: "erro_interno" | "dado_ilegivel" | "vez_perdida";
  constructor(
    codigo: "erro_interno" | "dado_ilegivel" | "vez_perdida",
    opcoes?: { cause?: unknown },
  ) {
    super(codigo, opcoes);
    this.name = "ErroSecretariaOrcamentos";
    this.codigo = codigo;
  }
}

// ---------------------------------------------------------------------------------------------
// Tipos de resultado (fechados)
// ---------------------------------------------------------------------------------------------

export interface DadosPedidoOrcamento {
  /** Sem serviço: pedido especial (ex.: "pacote para casamento"). */
  readonly servicoId?: string | null;
  readonly descricao: string;
  /** Na ordem das perguntas do serviço. */
  readonly respostas: readonly string[];
}

export type ResultadoPedidoOrcamento =
  | {
      readonly ok: true;
      readonly orcamentoId: string;
      /** Quantas fotos soltas da conversa foram ligadas ao pedido. */
      readonly fotosLigadas: number;
    }
  | {
      readonly ok: false;
      readonly motivo:
        | "servico_nao_encontrado"
        | "preco_de_tabela"
        | "limite_orcamentos"
        | "dado_invalido";
    }
  | {
      readonly ok: false;
      readonly motivo: "faltam_respostas";
      /** As perguntas do serviço ainda sem resposta, na ordem. */
      readonly faltam: readonly string[];
    };

export type ResultadoDesconto =
  | {
      readonly ok: true;
      /** Dentro da regra: enviado agora, com o valor calculado pelo backend. */
      readonly situacao: "enviado";
      readonly orcamentoId: string;
      readonly precoCentavos: number;
      readonly percentual: number;
      readonly valorCentavos: number;
      readonly validoAte: Date;
      /** "DD/MM", o último dia em que vale, no fuso da empresa. */
      readonly validoAteRotulo: string;
    }
  | {
      readonly ok: true;
      /** Acima do máximo ou do limite: vai ao dono, sem valor. */
      readonly situacao: "esperando_dono";
      readonly orcamentoId: string;
    }
  | {
      readonly ok: false;
      readonly motivo:
        | "sem_desconto"
        | "precos_desligados"
        | "so_preco_fixo"
        | "servico_nao_encontrado"
        | "limite_orcamentos"
        | "dado_invalido";
    };

export type ResultadoResposta =
  | {
      readonly ok: true;
      readonly estado: RespostaOrcamento;
      readonly orcamentoId: string;
      readonly servicoId: string | null;
      readonly servicoNome: string | null;
    }
  | {
      readonly ok: false;
      readonly motivo:
        | "nao_encontrado"
        | "vencido"
        | "ja_respondido"
        | "sem_confirmacao_do_cliente"
        | "dado_invalido";
    };

/** Um orçamento do cliente, como a secretária o enxerga (sem texto do pedido). */
export interface OrcamentoDoCliente {
  readonly id: string;
  readonly origem: OrigemOrcamento;
  /** `null` = pedido especial. */
  readonly servico: string | null;
  /** O id do serviço (`null` = pedido especial); o laço usa para conferir o "sob orçamento" (PR B). */
  readonly servicoId: string | null;
  /** O estado de verdade: `enviado` com o prazo vencido sai como `vencido`. */
  readonly estado: EstadoOrcamento;
  /** Só quando `enviado` (e ainda válido) ou `aceito`. */
  readonly valorCentavos: number | null;
  /** "DD/MM", só quando `enviado` (e ainda válido) ou `aceito`. */
  readonly validoAteRotulo: string | null;
  readonly criadoEm: Date;
  /** Quando o valor foi enviado (hora do banco); `null` enquanto espera o dono (PR B: o aceite). */
  readonly enviadoEm: Date | null;
  /** Já serve a um agendamento confirmado (uma proposta `confirmada` o usa); vale para `aceito`. */
  readonly usado: boolean;
}

/** O corte, feito no banco, das consultas que não podem perder um orçamento por excesso de pedidos. */
export interface FiltroOrcamentosDoCliente {
  readonly id?: string;
  readonly servicoId?: string;
  /** O estado de verdade (`enviado` vencido é `vencido`). */
  readonly estado?: EstadoOrcamento;
  /** Só os que nenhum agendamento confirmado usou. */
  readonly naoUsado?: boolean;
}

/** Para cada serviço ativo: o que a secretária precisa saber do preço (nunca o número interno). */
export interface RegraDePreco {
  readonly servicoId: string;
  readonly nome: string;
  readonly tipoPreco: TipoPreco;
  /** Preço de tabela (fixo) ou mínimo ("a partir de"); `null` em "sob orçamento": nunca se diz. */
  readonly precoCentavos: number | null;
  /** O máximo efetivo (serviço, senão empresa) — só quando maior que 0. */
  readonly descontoMaximoPct: number | null;
  readonly perguntas: readonly string[];
}

export interface ValoresLiberados {
  readonly valoresCentavos: readonly number[];
  readonly percentuais: readonly number[];
}

export type SituacaoDaNovidade =
  "esperando_o_responsavel" | "enviado" | "aceito" | "nao_orcado" | "cancelado";

/** O que mudou pelo dono num orçamento do cliente (a secretária conta isso ao cliente). */
export interface NovidadeDeOrcamento {
  readonly orcamentoId: string;
  readonly servico: string | null;
  readonly situacao: SituacaoDaNovidade;
  readonly valorCentavos: number | null;
  readonly validoAteRotulo: string | null;
  /** O valor foi gravado numa conversa do cliente (ele recebeu a mensagem). */
  readonly entregue: boolean;
}

export interface FotoRecebida {
  readonly bytes: Uint8Array;
}

export type ResultadoMensagemComFoto =
  | {
      readonly ok: true;
      readonly id: string;
      readonly seq: number;
      readonly fotoId: string;
      readonly tipoMime: TipoFoto;
    }
  | {
      readonly ok: false;
      readonly motivo: "dado_invalido" | "limite_fotos" | "duplicada" | "sem_armazenamento";
    };

export interface SecretariaOrcamentos {
  /**
   * A empresa tem orçamentos ligados? Sim com pelo menos um serviço ativo "a partir de" ou "sob
   * orçamento", ou desconto máximo maior que 0 % (da empresa ou de algum serviço ativo). Empresa
   * inexistente: `false`.
   */
  orcamentosLigados(empresaId: EmpresaId): Promise<boolean>;
  regrasDePreco(ctx: ContextoConversa): Promise<RegraDePreco[]>;
  pedirOrcamento(
    ctx: ContextoConversa,
    vez: Vez,
    dados: DadosPedidoOrcamento,
  ): Promise<ResultadoPedidoOrcamento>;
  aplicarDesconto(
    ctx: ContextoConversa,
    vez: Vez,
    servicoId: string,
    percentual: number,
  ): Promise<ResultadoDesconto>;
  /**
   * Os orçamentos do telefone (os 20 mais recentes). Com `filtro`, o corte é feito no SQL, ANTES do
   * limite: quem confere um aceite ou a regra do "sob orçamento" nunca perde um orçamento por excesso
   * de pedidos antigos (PR B).
   */
  orcamentosDoCliente(
    ctx: ContextoConversa,
    filtro?: FiltroOrcamentosDoCliente,
  ): Promise<OrcamentoDoCliente[]>;
  /**
   * A proposta ABERTA desta conversa é uma marcação de serviço "sob orçamento" SEM orçamento aceito
   * ligado a ela? É a corrida da regra do "sob orçamento": a proposta nasceu sem aceite e o modelo
   * tenta confirmá-la. `false` se não é, não existe ou o contexto não vale (quem decide aí é a agenda).
   */
  propostaSobOrcamentoSemAceite(ctx: ContextoConversa, propostaId: string): Promise<boolean>;
  /**
   * `aceiteConferido`: o chamador (o verificador do "sim", R5) confirma que a última mensagem do
   * cliente é um "sim" claro depois do envio do valor. Só o aceite exige; recusar não.
   */
  responderOrcamento(
    ctx: ContextoConversa,
    vez: Vez,
    orcamentoId: string,
    resposta: RespostaOrcamento,
    aceiteConferido: boolean,
  ): Promise<ResultadoResposta>;
  valoresLiberados(ctx: ContextoConversa): Promise<ValoresLiberados>;
  /**
   * `desde` = o instante da última linha do histórico do modelo desta conversa; `null` = conversa
   * nova (traz o que está esperando o dono, enviado e válido, ou aceito).
   */
  novidadesParaOModelo(ctx: ContextoConversa, desde: Date | null): Promise<NovidadeDeOrcamento[]>;
  gravarMensagemComFoto(
    empresaId: EmpresaId,
    conversaId: string,
    texto: string,
    foto: FotoRecebida,
    idExterno?: string,
  ): Promise<ResultadoMensagemComFoto>;
  /** Quantas fotos cada mensagem (`seq`) trouxe; só as que trouxeram. */
  fotosDasMensagens(
    ctx: ContextoConversa,
    seqs: readonly number[],
  ): Promise<Array<{ readonly seq: number; readonly quantidade: number }>>;
  /** Passa a `vencido` os `enviado` cujo prazo passou. Devolve quantos. */
  vencerOrcamentos(empresaId: EmpresaId): Promise<number>;
}

export interface OpcoesSecretariaOrcamentos {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  /** Onde moram as fotos cifradas. `null` = sem armazenamento (produção sem Object Storage). */
  readonly armazenamento: ArmazenamentoFotos | null;
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

interface ErroPg {
  readonly code: string | undefined;
}

/** Só o `code` do erro do banco (nunca a mensagem). */
function lerErroPg(erro: unknown): ErroPg {
  if (typeof erro !== "object" || erro === null) {
    return { code: undefined };
  }
  const { code } = erro as { code?: unknown };
  return { code: typeof code === "string" ? code : undefined };
}

/** O contexto tem a forma certa? (Quem manda é o banco; isto só evita consulta com lixo.) */
function contextoSao(ctx: ContextoConversa): boolean {
  return (
    lerUuid(ctx.conversaId) !== null &&
    Buffer.isBuffer(ctx.telefoneIndice) &&
    ctx.telefoneIndice.length === 32
  );
}

/** A vez é desta conversa e tem forma de vez? (O banco decide se ainda vale: `travarVez`.) */
function vezCombina(ctx: ContextoConversa, vez: Vez): boolean {
  return (
    vez.empresaId === ctx.empresaId &&
    vez.conversaId === ctx.conversaId &&
    lerUuid(vez.turnoId) !== null
  );
}

/**
 * PRIMEIRA coisa de toda gravação: a vez do turno vale (é o `turno_id` da conversa, tem menos de 3
 * minutos no relógio do banco) e a conversa está `ativa` (R8). Trava a linha da conversa com
 * `FOR NO KEY UPDATE`, a mesma de `comVez` e da agenda. Sem a vez: `vez_perdida`, nada gravado.
 */
async function travarVez(tx: Transacao, vez: Vez): Promise<void> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM public.conversas
      WHERE empresa_id = $1 AND id = $2 AND turno_id = $3
        AND turno_desde > clock_timestamp() - make_interval(mins => $4::int)
        AND estado = 'ativa'
        FOR NO KEY UPDATE`,
    [vez.empresaId, vez.conversaId, vez.turnoId, VEZ_VALIDADE_MINUTOS],
  );
  if (!rowCount) {
    throw new ErroSecretariaOrcamentos("vez_perdida");
  }
}

async function travarEmpresaAtiva(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const { rowCount } = await tx.query(
    "SELECT 1 FROM public.empresas WHERE id = $1 AND ativo FOR SHARE",
    [empresaId],
  );
  return (rowCount ?? 0) > 0;
}

interface ConversaDoBanco {
  readonly teste: boolean;
  /** O índice de telefone da conversa, lido do banco (nunca o do contexto). */
  readonly telefoneIndice: Buffer;
}

/**
 * A conversa existe na empresa, com o mesmo índice de telefone, está aberta (janela de 24 h) e
 * `ativa` (R8)? `null` = não vale. É a mesma checagem de `conversaValida` em `secretaria-agenda.ts`
 * (reescrita aqui porque aquele módulo não pode importar nada novo); o teste OA16 roda os mesmos
 * contextos forjados nos dois e exige a mesma resposta.
 */
async function conversaValida(
  tx: Transacao,
  ctx: ContextoConversa,
): Promise<ConversaDoBanco | null> {
  const { rows } = await tx.query<{ teste: boolean; telefone_indice: Buffer }>(
    `SELECT c.teste, c.telefone_indice
       FROM public.conversas c
      WHERE c.empresa_id = $1 AND c.id = $2 AND c.telefone_indice = $3
        AND c.estado = 'ativa' AND c.janela_fim > clock_timestamp()`,
    [ctx.empresaId, ctx.conversaId, ctx.telefoneIndice],
  );
  const l = rows[0];
  return l === undefined ? null : { teste: l.teste, telefoneIndice: l.telefone_indice };
}

/** Pré-condição das LEITURAS: empresa ativa e a mesma conversa que as gravações exigem. */
async function leituraValida(
  tx: Transacao,
  ctx: ContextoConversa,
): Promise<ConversaDoBanco | null> {
  const { rowCount } = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1 AND ativo", [
    ctx.empresaId,
  ]);
  return (rowCount ?? 0) > 0 ? conversaValida(tx, ctx) : null;
}

/**
 * O estado de verdade: `enviado` com o prazo vencido é `vencido`, mesmo antes de alguém gravar; e
 * `aceito` que uma reserva não paga devolveu, com o prazo vencido, também é `vencido` (a proposta
 * nova sairia a preço cheio, então não pode prometer o desconto).
 */
const ESTADO_EFETIVO = `CASE WHEN o.estado = 'enviado' AND o.valido_ate <= clock_timestamp()
                             THEN 'vencido'
                             WHEN o.estado = 'aceito' AND app.orcamento_vencido_na_volta(o.id)
                             THEN 'vencido' ELSE o.estado END`;

/** "DD/MM" do último dia em que o orçamento vale, no fuso da empresa (`valido_ate` é exclusivo). */
const ROTULO_VALIDADE = `to_char((o.valido_ate AT TIME ZONE e.fuso_horario) - interval '1 day',
                                 'DD/MM')`;

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarSecretariaOrcamentos({
  comEmpresa,
  cofre,
  armazenamento,
}: OpcoesSecretariaOrcamentos): SecretariaOrcamentos {
  /** O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. `null` = empresa inexistente. */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroSecretariaOrcamentos("erro_interno", { cause: erro });
    }
  }

  /** Roda a transação (com o ator de sistema da secretária, ou sem ator nas leituras). */
  async function naSecretaria<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    comAtor: boolean,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, comAtor ? { atorId: ATOR_SECRETARIA } : {});
    } catch (erro) {
      if (erro instanceof ErroSecretariaOrcamentos) {
        throw erro;
      }
      throw new ErroSecretariaOrcamentos("erro_interno", { cause: erro });
    }
  }

  function cifrarTexto(cifrador: CifradorEmpresa, campo: CampoCifrado, texto: string): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroSecretariaOrcamentos("erro_interno", { cause: erro });
    }
  }

  /** Quantos orçamentos do telefone estão esperando o dono (sob a trava 7304). */
  async function esperandoDoTelefone(
    tx: Transacao,
    empresaId: EmpresaId,
    telefoneIndice: Buffer,
  ): Promise<number> {
    const { rows } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.orcamentos
        WHERE empresa_id = $1 AND telefone_indice = $2 AND estado = 'esperando_dono'`,
      [empresaId, telefoneIndice],
    );
    return rows[0]?.n ?? 0;
  }

  async function travarOrcamentosDoTelefone(
    tx: Transacao,
    empresaId: EmpresaId,
    telefoneIndice: Buffer,
  ): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
      CLASSE_TRAVA_ORCAMENTOS,
      `orc:${empresaId}:${telefoneIndice.toString("hex")}`,
    ]);
  }

  async function abrirAviso(
    tx: Transacao,
    empresaId: EmpresaId,
    conversaId: string,
    orcamentoId: string,
    motivo: "orcamento" | "desconto",
  ): Promise<void> {
    await tx.query(
      `INSERT INTO public.avisos_dono (empresa_id, tipo, conversa_id, orcamento_id, motivo)
       VALUES ($1, 'orcamento', $2, $3, $4)`,
      [empresaId, conversaId, orcamentoId, motivo],
    );
  }

  return {
    async orcamentosLigados(empresaId) {
      let id: EmpresaId;
      try {
        id = parseEmpresaId(empresaId);
      } catch {
        return false;
      }
      return naSecretaria(
        id,
        async (tx) => {
          const { rows } = await tx.query<{ ligados: boolean }>(
            `SELECT (EXISTS (SELECT 1 FROM public.servicos s
                              WHERE s.empresa_id = $1 AND s.ativo
                                AND (s.tipo_preco <> 'fixo'
                                     OR COALESCE(s.desconto_maximo_pct, 0) > 0))
                     OR EXISTS (SELECT 1 FROM public.regras_orcamento r
                                 WHERE r.empresa_id = $1 AND r.desconto_maximo_pct > 0)) AS ligados`,
            [id],
          );
          return rows[0]?.ligados === true;
        },
        false,
      );
    },

    async regrasDePreco(ctx) {
      if (!contextoSao(ctx)) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          if ((await leituraValida(tx, ctx)) === null) {
            return [];
          }
          const { rows } = await tx.query<{
            id: string;
            nome: string;
            tipo_preco: TipoPreco;
            preco_centavos: number;
            maximo: number;
            perguntas: string[];
          }>(
            `SELECT s.id, s.nome, s.tipo_preco, s.preco_centavos,
                    COALESCE(s.desconto_maximo_pct, r.desconto_maximo_pct, 0)::int AS maximo,
                    s.perguntas_orcamento AS perguntas
               FROM public.servicos s
               LEFT JOIN public.regras_orcamento r ON r.empresa_id = s.empresa_id
              WHERE s.empresa_id = $1 AND s.ativo
              ORDER BY lower(s.nome), s.id`,
            [ctx.empresaId],
          );
          return rows.map(
            (l): RegraDePreco => ({
              servicoId: l.id,
              nome: l.nome,
              tipoPreco: l.tipo_preco,
              // O número interno de "sob orçamento" nunca sai daqui (R18).
              precoCentavos: l.tipo_preco === "sob_orcamento" ? null : l.preco_centavos,
              descontoMaximoPct: l.maximo > 0 ? l.maximo : null,
              perguntas: l.perguntas,
            }),
          );
        },
        false,
      );
    },

    async pedirOrcamento(ctx, vez, dados) {
      const descricao = lerDescricao(dados.descricao);
      const semServico = dados.servicoId === undefined || dados.servicoId === null;
      const servicoId = semServico ? null : lerUuid(dados.servicoId);
      const respostas: string[] = [];
      let respostasSao = Array.isArray(dados.respostas);
      if (respostasSao) {
        for (const r of dados.respostas) {
          const lida = lerRespostaDaPergunta(r);
          if (lida === null) {
            respostasSao = false;
            break;
          }
          respostas.push(lida);
        }
      }
      if (
        descricao === null ||
        !respostasSao ||
        respostas.length > PERGUNTAS_POR_SERVICO_MAX ||
        !contextoSao(ctx)
      ) {
        return { ok: false, motivo: "dado_invalido" };
      }
      if (!semServico && servicoId === null) {
        // Um id que nem tem forma de id: a mesma resposta de um serviço que não existe.
        return { ok: false, motivo: "servico_nao_encontrado" };
      }
      if (!vezCombina(ctx, vez)) {
        throw new ErroSecretariaOrcamentos("vez_perdida");
      }

      // Cofre ANTES de comEmpresa, nunca dentro.
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const descricaoCifrada = cifrarTexto(cifrador, "orcamentos.descricao", descricao);

      return naSecretaria(
        ctx.empresaId,
        async (tx): Promise<ResultadoPedidoOrcamento> => {
          await travarVez(tx, vez);
          if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
            return { ok: false, motivo: "dado_invalido" };
          }
          const conversa = await conversaValida(tx, ctx);
          if (conversa === null) {
            return { ok: false, motivo: "dado_invalido" };
          }

          let servico: {
            id: string;
            tipo_preco: TipoPreco;
            preco_centavos: number;
            perguntas: string[];
          } | null = null;
          if (servicoId !== null) {
            const { rows } = await tx.query<{
              id: string;
              tipo_preco: TipoPreco;
              preco_centavos: number;
              perguntas: string[];
            }>(
              `SELECT id, tipo_preco, preco_centavos, perguntas_orcamento AS perguntas
                 FROM public.servicos
                WHERE empresa_id = $1 AND id = $2 AND ativo
                  FOR SHARE`,
              [ctx.empresaId, servicoId],
            );
            servico = rows[0] ?? null;
            if (servico === null) {
              return { ok: false, motivo: "servico_nao_encontrado" };
            }
            if (servico.tipo_preco === "fixo") {
              return { ok: false, motivo: "preco_de_tabela" };
            }
          }
          const perguntas = servico === null ? [] : servico.perguntas;
          if (respostas.length > perguntas.length) {
            return { ok: false, motivo: "dado_invalido" };
          }
          if (respostas.length < perguntas.length) {
            return {
              ok: false,
              motivo: "faltam_respostas",
              faltam: perguntas.slice(respostas.length),
            };
          }

          await travarOrcamentosDoTelefone(tx, ctx.empresaId, conversa.telefoneIndice);
          if (
            (await esperandoDoTelefone(tx, ctx.empresaId, conversa.telefoneIndice)) >=
            LIMITE_ESPERANDO_POR_TELEFONE
          ) {
            return { ok: false, motivo: "limite_orcamentos" };
          }

          let respostasCifradas: Buffer | null = null;
          if (perguntas.length > 0) {
            // A pergunta é COPIADA para o orçamento: mudar o serviço depois não muda o histórico.
            const json = JSON.stringify(
              perguntas.map((pergunta, i) => ({ pergunta, resposta: respostas[i] })),
            );
            if (Buffer.byteLength(json, "utf8") > 12_000) {
              return { ok: false, motivo: "dado_invalido" };
            }
            respostasCifradas = cifrarTexto(cifrador, "orcamentos.respostas", json);
          }

          const novo = await tx.query<{ id: string }>(
            `INSERT INTO public.orcamentos
               (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
                preco_tabela_centavos, descricao, respostas, estado)
             VALUES ($1, $2, $3, $4, 'pedido', $5, $6, $7, $8, $9, 'esperando_dono')
             RETURNING id`,
            [
              ctx.empresaId,
              ctx.conversaId,
              conversa.telefoneIndice,
              conversa.teste,
              servico === null ? null : servico.id,
              servico === null ? null : servico.tipo_preco,
              servico === null ? null : servico.preco_centavos,
              descricaoCifrada,
              respostasCifradas,
            ],
          );
          const orcamentoId = novo.rows[0]?.id;
          if (orcamentoId === undefined) {
            throw new Error("sem_id");
          }
          await abrirAviso(tx, ctx.empresaId, ctx.conversaId, orcamentoId, "orcamento");
          // Liga as fotos soltas da conversa ao pedido (o dono as vê junto).
          const ligadas = await tx.query(
            `UPDATE public.fotos_orcamento SET orcamento_id = $3
              WHERE empresa_id = $1 AND conversa_id = $2 AND orcamento_id IS NULL`,
            [ctx.empresaId, ctx.conversaId, orcamentoId],
          );
          return { ok: true, orcamentoId, fotosLigadas: ligadas.rowCount ?? 0 };
        },
        true,
      );
    },

    async aplicarDesconto(ctx, vez, servicoIdBruto, percentualBruto) {
      const percentual = lerPercentual(percentualBruto);
      if (percentual === null || !contextoSao(ctx)) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const servicoId = lerUuid(servicoIdBruto);
      if (servicoId === null) {
        return { ok: false, motivo: "servico_nao_encontrado" };
      }
      if (!vezCombina(ctx, vez)) {
        throw new ErroSecretariaOrcamentos("vez_perdida");
      }

      return naSecretaria(
        ctx.empresaId,
        async (tx): Promise<ResultadoDesconto> => {
          await travarVez(tx, vez);
          if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
            return { ok: false, motivo: "dado_invalido" };
          }
          const conversa = await conversaValida(tx, ctx);
          if (conversa === null) {
            return { ok: false, motivo: "dado_invalido" };
          }
          // As regras de dinheiro são lidas AGORA, do banco; o serviço fica travado (preço estável).
          const { rows } = await tx.query<{
            tipo_preco: TipoPreco;
            preco_centavos: number;
            desconto_servico: number | null;
          }>(
            `SELECT tipo_preco, preco_centavos, desconto_maximo_pct::int AS desconto_servico
               FROM public.servicos
              WHERE empresa_id = $1 AND id = $2 AND ativo
                FOR SHARE`,
            [ctx.empresaId, servicoId],
          );
          const servico = rows[0];
          if (servico === undefined) {
            return { ok: false, motivo: "servico_nao_encontrado" };
          }
          if (servico.tipo_preco !== "fixo") {
            return { ok: false, motivo: "so_preco_fixo" };
          }
          const regras = await tx.query<{
            maximo: number;
            limite: number | null;
            validade_dias: number;
          }>(
            `SELECT desconto_maximo_pct::int AS maximo, limite_dono_centavos AS limite,
                    validade_dias::int AS validade_dias
               FROM public.regras_orcamento WHERE empresa_id = $1`,
            [ctx.empresaId],
          );
          const regra = regras.rows[0];
          const maximo = descontoMaximoEfetivo(servico.desconto_servico, regra?.maximo);
          if (maximo <= 0) {
            return { ok: false, motivo: "sem_desconto" };
          }
          const precos = await tx.query<{ informar: boolean }>(
            `SELECT COALESCE((SELECT informar_precos FROM public.secretaria_config
                               WHERE empresa_id = $1), true) AS informar`,
            [ctx.empresaId],
          );
          if (precos.rows[0]?.informar === false) {
            return { ok: false, motivo: "precos_desligados" };
          }

          const conta = contaDoDesconto(servico.preco_centavos, percentual);
          const vaiAoDono = descontoPrecisaDoDono(
            percentual,
            conta.valorCentavos,
            maximo,
            regra?.limite ?? null,
          );
          await travarOrcamentosDoTelefone(tx, ctx.empresaId, conversa.telefoneIndice);

          if (vaiAoDono) {
            if (
              (await esperandoDoTelefone(tx, ctx.empresaId, conversa.telefoneIndice)) >=
              LIMITE_ESPERANDO_POR_TELEFONE
            ) {
              return { ok: false, motivo: "limite_orcamentos" };
            }
            const novo = await tx.query<{ id: string }>(
              `INSERT INTO public.orcamentos
                 (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
                  preco_tabela_centavos, percentual_pedido, estado)
               VALUES ($1, $2, $3, $4, 'desconto', $5, 'fixo', $6, $7, 'esperando_dono')
               RETURNING id`,
              [
                ctx.empresaId,
                ctx.conversaId,
                conversa.telefoneIndice,
                conversa.teste,
                servicoId,
                servico.preco_centavos,
                percentual,
              ],
            );
            const orcamentoId = novo.rows[0]?.id;
            if (orcamentoId === undefined) {
              throw new Error("sem_id");
            }
            await abrirAviso(tx, ctx.empresaId, ctx.conversaId, orcamentoId, "desconto");
            return { ok: true, situacao: "esperando_dono", orcamentoId };
          }

          // Dentro da regra: o novo desconto substitui o anterior (mesmo cliente e serviço). O que
          // já passou do prazo vira `vencido`; o que ainda vale é cancelado pela secretária (o banco
          // só deixa a secretária cancelar um desconto pela regra, sem motivo).
          await tx.query(
            `UPDATE public.orcamentos SET estado = 'vencido'
              WHERE empresa_id = $1 AND telefone_indice = $2 AND servico_id = $3
                AND origem = 'desconto' AND estado = 'enviado' AND aprovado_por IS NULL
                AND valido_ate <= clock_timestamp()`,
            [ctx.empresaId, conversa.telefoneIndice, servicoId],
          );
          await tx.query(
            `UPDATE public.orcamentos SET estado = 'cancelado', cancelado_por = $4
              WHERE empresa_id = $1 AND telefone_indice = $2 AND servico_id = $3
                AND origem = 'desconto' AND estado = 'enviado' AND aprovado_por IS NULL`,
            [ctx.empresaId, conversa.telefoneIndice, servicoId, ATOR_SECRETARIA],
          );
          // A validade é contada em dias inteiros do fuso da empresa, só no PostgreSQL: aprovado em
          // 17/12 com 7 dias vale até o fim de 24/12 (`valido_ate` é o início de 25/12, exclusivo).
          const novo = await tx.query<{ id: string; valido_ate: Date; rotulo: string }>(
            `WITH f AS (
               SELECT e.fuso_horario,
                      ((clock_timestamp() AT TIME ZONE e.fuso_horario)::date + $9::int + 1)::timestamp
                        AS fim_local
                 FROM public.empresas e WHERE e.id = $1)
             INSERT INTO public.orcamentos
               (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
                preco_tabela_centavos, percentual_pedido, estado, valor_centavos, valido_ate)
             SELECT $1, $2, $3, $4, 'desconto', $5, 'fixo', $6, $7, 'enviado', $8,
                    f.fim_local AT TIME ZONE f.fuso_horario
               FROM f
             RETURNING id, valido_ate,
               to_char((SELECT fim_local - interval '1 day' FROM f), 'DD/MM') AS rotulo`,
            [
              ctx.empresaId,
              ctx.conversaId,
              conversa.telefoneIndice,
              conversa.teste,
              servicoId,
              servico.preco_centavos,
              percentual,
              conta.valorCentavos,
              regra?.validade_dias ?? VALIDADE_DIAS_PADRAO,
            ],
          );
          const criado = novo.rows[0];
          if (criado === undefined) {
            throw new Error("sem_id");
          }
          return {
            ok: true,
            situacao: "enviado",
            orcamentoId: criado.id,
            precoCentavos: servico.preco_centavos,
            percentual,
            valorCentavos: conta.valorCentavos,
            validoAte: criado.valido_ate,
            validoAteRotulo: criado.rotulo,
          };
        },
        true,
      );
    },

    async orcamentosDoCliente(ctx, filtro) {
      if (!contextoSao(ctx)) {
        return [];
      }
      const idFiltro = filtro?.id === undefined ? undefined : lerUuid(filtro.id);
      const servicoFiltro = filtro?.servicoId === undefined ? undefined : lerUuid(filtro.servicoId);
      if (idFiltro === null || servicoFiltro === null) {
        // Id que nem é um uuid não casa com nada (e nunca vai ao SQL).
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const conversa = await leituraValida(tx, ctx);
          if (conversa === null) {
            return [];
          }
          const { rows } = await tx.query<{
            id: string;
            origem: OrigemOrcamento;
            servico: string | null;
            servico_id: string | null;
            estado: EstadoOrcamento;
            valor_centavos: number | null;
            rotulo: string | null;
            criado_em: Date;
            enviado_em: Date | null;
            usado: boolean;
          }>(
            `SELECT o.id, o.origem, s.nome AS servico, o.servico_id, ${ESTADO_EFETIVO} AS estado,
                    o.valor_centavos, ${ROTULO_VALIDADE} AS rotulo, o.criado_em, o.enviado_em,
                    EXISTS (SELECT 1 FROM public.propostas_agendamento p
                             WHERE p.empresa_id = o.empresa_id AND p.orcamento_id = o.id
                               AND p.estado = 'confirmada'
                               AND p.orcamento_liberado_em IS NULL) AS usado
               FROM public.orcamentos o
               JOIN public.empresas e ON e.id = o.empresa_id
               LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
              WHERE o.empresa_id = $1 AND o.telefone_indice = $2
                AND ($3::uuid IS NULL OR o.id = $3::uuid)
                AND ($4::uuid IS NULL OR o.servico_id = $4::uuid)
                AND ($5::text IS NULL OR ${ESTADO_EFETIVO} = $5::text)
                AND (NOT $6::boolean OR app.orcamento_livre(o.id))
              ORDER BY o.criado_em DESC, o.id DESC
              LIMIT 20`,
            [
              ctx.empresaId,
              conversa.telefoneIndice,
              idFiltro ?? null,
              servicoFiltro ?? null,
              filtro?.estado ?? null,
              filtro?.naoUsado === true,
            ],
          );
          return rows.map((l): OrcamentoDoCliente => {
            const mostraValor = l.estado === "enviado" || l.estado === "aceito";
            return {
              id: l.id,
              origem: l.origem,
              servico: l.servico,
              servicoId: l.servico_id,
              estado: l.estado,
              valorCentavos: mostraValor ? l.valor_centavos : null,
              validoAteRotulo: mostraValor ? l.rotulo : null,
              criadoEm: l.criado_em,
              enviadoEm: l.enviado_em,
              usado: l.usado,
            };
          });
        },
        false,
      );
    },

    async propostaSobOrcamentoSemAceite(ctx, propostaIdBruto) {
      const propostaId = lerUuid(propostaIdBruto);
      if (propostaId === null || !contextoSao(ctx)) {
        return false;
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          if ((await leituraValida(tx, ctx)) === null) {
            return false;
          }
          const { rows } = await tx.query<{ sem_aceite: boolean }>(
            `SELECT true AS sem_aceite
               FROM public.propostas_agendamento pr
               JOIN public.servicos sv ON sv.empresa_id = pr.empresa_id AND sv.id = pr.servico_id
              WHERE pr.empresa_id = $1 AND pr.conversa_id = $2 AND pr.id = $3
                AND pr.estado = 'aberta' AND pr.tipo = 'marcar'
                AND sv.tipo_preco = 'sob_orcamento' AND pr.orcamento_id IS NULL`,
            [ctx.empresaId, ctx.conversaId, propostaId],
          );
          return rows.length > 0;
        },
        false,
      );
    },

    async responderOrcamento(ctx, vez, orcamentoIdBruto, resposta, aceiteConferido) {
      const orcamentoId = lerUuid(orcamentoIdBruto);
      if (orcamentoId === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      if (!ehUmDe(RESPOSTAS_ORCAMENTO, resposta) || !contextoSao(ctx)) {
        return { ok: false, motivo: "dado_invalido" };
      }
      if (!vezCombina(ctx, vez)) {
        throw new ErroSecretariaOrcamentos("vez_perdida");
      }

      return naSecretaria(
        ctx.empresaId,
        async (tx): Promise<ResultadoResposta> => {
          await travarVez(tx, vez);
          if (!(await travarEmpresaAtiva(tx, ctx.empresaId))) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          const conversa = await conversaValida(tx, ctx);
          if (conversa === null) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          // Só o orçamento do MESMO telefone: outro telefone, outra empresa ou id inexistente dão
          // a mesma resposta. A conversa vem antes da linha do orçamento (ordem de travas).
          const { rows } = await tx.query<{
            estado: EstadoOrcamento;
            vencido: boolean;
            servico_id: string | null;
            servico_nome: string | null;
          }>(
            `SELECT o.estado, (o.valido_ate IS NOT NULL AND o.valido_ate <= clock_timestamp())
                      AS vencido,
                    o.servico_id, s.nome AS servico_nome
               FROM public.orcamentos o
               LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
              WHERE o.empresa_id = $1 AND o.id = $2 AND o.telefone_indice = $3
                FOR UPDATE OF o`,
            [ctx.empresaId, orcamentoId, conversa.telefoneIndice],
          );
          const o = rows[0];
          if (o === undefined || o.estado === "esperando_dono" || o.estado === "cancelado") {
            return { ok: false, motivo: "nao_encontrado" };
          }
          if (o.estado === "aceito" || o.estado === "recusado") {
            return { ok: false, motivo: "ja_respondido" };
          }
          if (o.estado === "vencido" || o.vencido) {
            return { ok: false, motivo: "vencido" };
          }
          if (resposta === "aceito" && aceiteConferido !== true) {
            return { ok: false, motivo: "sem_confirmacao_do_cliente" };
          }
          await tx.query("SAVEPOINT responder_orcamento");
          try {
            await tx.query(
              `UPDATE public.orcamentos SET estado = $3
                WHERE empresa_id = $1 AND id = $2 AND estado = 'enviado'`,
              [ctx.empresaId, orcamentoId, resposta],
            );
          } catch (erro) {
            // O prazo passou entre a conferência e a gravação: o próprio banco recusa o aceite.
            if (lerErroPg(erro).code === "23514") {
              await tx.query("ROLLBACK TO SAVEPOINT responder_orcamento");
              return { ok: false, motivo: "vencido" };
            }
            throw erro;
          }
          return {
            ok: true,
            estado: resposta,
            orcamentoId,
            servicoId: o.servico_id,
            servicoNome: o.servico_nome,
          };
        },
        true,
      );
    },

    async valoresLiberados(ctx) {
      const vazio: ValoresLiberados = { valoresCentavos: [], percentuais: [] };
      if (!contextoSao(ctx)) {
        return vazio;
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const conversa = await leituraValida(tx, ctx);
          if (conversa === null) {
            return vazio;
          }
          // Liberado = da MESMA empresa (RLS e o filtro), do MESMO cliente (o telefone da conversa,
          // lido do banco), `enviado` ainda dentro do prazo (pelo relógio do banco) ou `aceito`,
          // exceto o aceito que uma reserva não paga devolveu com o prazo vencido (sem uso atual).
          const { rows } = await tx.query<{
            valor_centavos: number;
            percentual: number | null;
          }>(
            `SELECT o.valor_centavos,
                    CASE WHEN o.origem = 'desconto' AND o.aprovado_por IS NULL
                         THEN o.percentual_pedido::int END AS percentual
               FROM public.orcamentos o
              WHERE o.empresa_id = $1 AND o.telefone_indice = $2
                AND ((o.estado = 'enviado' AND o.valido_ate > clock_timestamp())
                     OR (o.estado = 'aceito' AND NOT app.orcamento_vencido_na_volta(o.id)))`,
            [ctx.empresaId, conversa.telefoneIndice],
          );
          return {
            valoresCentavos: [...new Set(rows.map((l) => l.valor_centavos))],
            percentuais: [
              ...new Set(rows.flatMap((l) => (l.percentual === null ? [] : [l.percentual]))),
            ],
          };
        },
        false,
      );
    },

    async novidadesParaOModelo(ctx, desde) {
      if (!contextoSao(ctx) || (desde !== null && !(desde instanceof Date))) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          const conversa = await leituraValida(tx, ctx);
          if (conversa === null) {
            return [];
          }
          const { rows } = await tx.query<{
            id: string;
            servico: string | null;
            estado: EstadoOrcamento;
            valor_centavos: number | null;
            rotulo: string | null;
            entregue: boolean;
            decidido_pelo_dono: boolean;
          }>(
            `SELECT o.id, s.nome AS servico, ${ESTADO_EFETIVO} AS estado, o.valor_centavos,
                    ${ROTULO_VALIDADE} AS rotulo, (o.entregue_conversa_id IS NOT NULL) AS entregue,
                    (o.aprovado_por IS NOT NULL AND o.estado IN ('enviado', 'aceito')) AS decidido_pelo_dono
               FROM public.orcamentos o
               JOIN public.empresas e ON e.id = o.empresa_id
               LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
              WHERE o.empresa_id = $1 AND o.telefone_indice = $2
                AND (
                  ($3::timestamptz IS NULL
                   AND (o.estado IN ('esperando_dono', 'aceito')
                        OR (o.estado = 'enviado' AND o.valido_ate > clock_timestamp())))
                  OR ($3::timestamptz IS NOT NULL
                      AND ((o.aprovado_por IS NOT NULL AND o.enviado_em > $3)
                           OR (o.cancelado_por IS NOT NULL AND o.cancelado_por <> $4
                               AND o.cancelado_em > $3)))
                )
              ORDER BY o.criado_em, o.id`,
            [ctx.empresaId, conversa.telefoneIndice, desde, ATOR_SECRETARIA],
          );
          // Só o que o modelo pode repetir ao cliente: "enviado" vale só se ainda estiver na
          // validade (o estado efetivo já resolve isso no banco); `vencido` e `recusado` saem da
          // lista, sem valor, e qualquer estado desconhecido também (nunca cai em "enviado").
          const novidades: NovidadeDeOrcamento[] = [];
          for (const l of rows) {
            let situacao: SituacaoDaNovidade;
            if (l.estado === "esperando_dono") {
              situacao = "esperando_o_responsavel";
            } else if (l.estado === "cancelado") {
              situacao = l.valor_centavos === null ? "nao_orcado" : "cancelado";
            } else if (l.estado === "aceito") {
              situacao = "aceito";
            } else if (l.estado === "enviado") {
              situacao = "enviado";
            } else {
              continue;
            }
            const mostraValor = situacao === "enviado" || situacao === "aceito";
            novidades.push({
              orcamentoId: l.id,
              servico: l.servico,
              situacao,
              valorCentavos: mostraValor ? l.valor_centavos : null,
              validoAteRotulo: mostraValor ? l.rotulo : null,
              entregue: l.entregue,
            });
          }
          return novidades;
        },
        false,
      );
    },

    async gravarMensagemComFoto(empresaId, conversaIdBruto, texto, foto, idExterno) {
      const conversaId = lerUuid(conversaIdBruto);
      const limpo = lerTextoObrigatorio(texto, MENSAGEM_TEXTO_MAX, true);
      const externo = idExterno === undefined ? null : lerTextoOpcional(idExterno, 200, false);
      if (conversaId === null || limpo === null || externo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const bytes = foto?.bytes;
      if (!(bytes instanceof Uint8Array)) {
        return { ok: false, motivo: "dado_invalido" };
      }
      // (1) Tamanho e tipo pelo CONTEÚDO (nunca pelo nome nem pelo cabeçalho do navegador).
      const conferida = conferirFoto(bytes);
      if (!conferida.ok) {
        return { ok: false, motivo: "dado_invalido" };
      }
      if (armazenamento === null) {
        return { ok: false, motivo: "sem_armazenamento" };
      }
      // (2) Cofre antes de tudo e foto cifrada; (3) arquivo gravado com nome aleatório.
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      let fotoCifrada: Buffer;
      try {
        fotoCifrada = exigirBytes(cifrador).cifrarBytes("fotos_orcamento.arquivo", bytes);
      } catch (erro) {
        throw new ErroSecretariaOrcamentos("erro_interno", { cause: erro });
      }
      const textoCifrado = cifrarTexto(cifrador, "mensagens.texto", limpo);
      const arquivo = novoNomeDeArquivo();
      try {
        await armazenamento.gravar(empresaId, arquivo, fotoCifrada);
      } catch (erro) {
        throw new ErroSecretariaOrcamentos("erro_interno", { cause: erro });
      }

      // (4) Numa transação, a mensagem e a linha da foto. Se não gravar, o arquivo (já cifrado e sem
      // linha no banco, então sem nada para vazar) é apagado em melhor esforço.
      const apagarArquivo = async (): Promise<void> => {
        try {
          await armazenamento.apagar(empresaId, arquivo);
        } catch {
          // órfão cifrado: não vaza nada; a limpeza de verdade vem com a anonimização.
        }
      };
      let resultado: ResultadoMensagemComFoto;
      try {
        resultado = await naSecretaria(
          empresaId,
          async (tx): Promise<ResultadoMensagemComFoto> => {
            // A trava 7302 serializa o `seq` e também a conta de fotos da conversa.
            const seq = await proximoSeqNaTransacao(tx, "mensagens", empresaId, conversaId);
            await tx.query("SAVEPOINT mensagem_com_foto");
            let mensagemId: string | undefined;
            try {
              const { rows } = await tx.query<{ id: string }>(
                `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto, id_externo)
                 VALUES ($1, $2, $3, 'cliente', $4, $5) RETURNING id`,
                [empresaId, conversaId, seq, textoCifrado, externo],
              );
              mensagemId = rows[0]?.id;
            } catch (erro) {
              const codigo = lerErroPg(erro).code;
              if (codigo === "23505" || codigo === "23503") {
                await tx.query("ROLLBACK TO SAVEPOINT mensagem_com_foto");
                // 23505: o id da Meta já foi gravado (R6). 23503: conversa que não é desta empresa.
                return { ok: false, motivo: codigo === "23505" ? "duplicada" : "dado_invalido" };
              }
              throw erro;
            }
            if (mensagemId === undefined) {
              throw new Error("sem_id");
            }
            const { rows: contagem } = await tx.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM public.fotos_orcamento
                WHERE empresa_id = $1 AND conversa_id = $2`,
              [empresaId, conversaId],
            );
            if ((contagem[0]?.n ?? 0) >= FOTOS_POR_CONVERSA_MAX) {
              await tx.query("ROLLBACK TO SAVEPOINT mensagem_com_foto");
              return { ok: false, motivo: "limite_fotos" };
            }
            const { rows: criada } = await tx.query<{ id: string }>(
              `INSERT INTO public.fotos_orcamento
                 (empresa_id, conversa_id, mensagem_seq, tipo_mime, tamanho_bytes, arquivo)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [empresaId, conversaId, seq, conferida.tipoMime, bytes.length, arquivo],
            );
            const fotoId = criada[0]?.id;
            if (fotoId === undefined) {
              throw new Error("sem_id");
            }
            return { ok: true, id: mensagemId, seq, fotoId, tipoMime: conferida.tipoMime };
          },
          true,
        );
      } catch (erro) {
        await apagarArquivo();
        throw erro;
      }
      if (!resultado.ok) {
        await apagarArquivo();
      }
      return resultado;
    },

    async fotosDasMensagens(ctx, seqs) {
      if (!contextoSao(ctx)) {
        return [];
      }
      const lista = [...new Set(seqs)].filter(
        (n) => Number.isInteger(n) && n >= 1 && n <= 1_000_000_000,
      );
      if (lista.length === 0) {
        return [];
      }
      return naSecretaria(
        ctx.empresaId,
        async (tx) => {
          if ((await leituraValida(tx, ctx)) === null) {
            return [];
          }
          const { rows } = await tx.query<{ seq: number; quantidade: number }>(
            `SELECT mensagem_seq AS seq, count(*)::int AS quantidade
               FROM public.fotos_orcamento
              WHERE empresa_id = $1 AND conversa_id = $2 AND mensagem_seq = ANY($3::int[])
              GROUP BY mensagem_seq ORDER BY mensagem_seq`,
            [ctx.empresaId, ctx.conversaId, lista],
          );
          return rows;
        },
        false,
      );
    },

    async vencerOrcamentos(empresaId) {
      let id: EmpresaId;
      try {
        id = parseEmpresaId(empresaId);
      } catch {
        return 0;
      }
      return naSecretaria(
        id,
        async (tx) => {
          const { rowCount } = await tx.query(
            `UPDATE public.orcamentos SET estado = 'vencido'
              WHERE empresa_id = $1 AND estado = 'enviado' AND valido_ate <= clock_timestamp()`,
            [id],
          );
          return rowCount ?? 0;
        },
        true,
      );
    },
  };
}

const padrao = (): SecretariaOrcamentos =>
  criarSecretariaOrcamentos({
    comEmpresa: comEmpresaPadrao,
    cofre: obterCofre(),
    armazenamento: null,
  });

/** Orçamentos ligados para a empresa, com o pool da aplicação. */
export const orcamentosLigados: SecretariaOrcamentos["orcamentosLigados"] = (empresaId) =>
  padrao().orcamentosLigados(empresaId);

/** Passa a `vencido` o que passou do prazo, com o pool da aplicação. */
export const vencerOrcamentos: SecretariaOrcamentos["vencerOrcamentos"] = (empresaId) =>
  padrao().vencerOrcamentos(empresaId);
