import type { ArmazenamentoFotos } from "../armazenamento/fotos.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type EstadoOrcamento,
  lerDescontoMaximo,
  lerLimiteDono,
  lerMotivoCancelamento,
  lerPerguntas,
  lerValidadeDias,
  lerValorCentavos,
  type OrigemOrcamento,
  TIPOS_PRECO,
  type TipoFoto,
  type TipoPreco,
  textoNaoOrcar,
  textoValorAprovado,
  VALIDADE_DIAS_PADRAO,
} from "../dominio/orcamentos.ts";
import { ehUmDe, type Tom } from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type CampoCifrado, ErroCifra, exigirBytes } from "../seguranca/cifra.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { ErroEmpresaInexistente } from "./erros-plataforma.ts";
import { proximoSeqNaTransacao } from "./secretaria-conversas.ts";
import { criarSecretariaOrcamentos } from "./secretaria-orcamentos.ts";

/**
 * Orçamentos do lado do DONO (fatia 2.1a, PR A): o que ele faz pelo painel (e, na 2.1b, pelo Modo
 * Dono): ver, aprovar com valor e validade, "não vou orçar", cancelar, regras de dinheiro e fotos.
 * Nenhuma rota chama isto ainda (as telas são do PR C).
 *
 * Toda gravação usa a CONTA da sessão (`ContaId`) como ator, e os atores de sistema (secretária e
 * link) são recusados como conta, como em `liberarConversa`. Quem confere o papel (dono, ou
 * administrador atuando na empresa) é a rota, ANTES de chamar. Na auditoria a autora da aprovação
 * é a conta do dono; o cliente vê a mensagem como vinda da secretária (é ela quem fala no canal).
 *
 * O cofre vem ANTES de `comEmpresa`; texto e foto decifrados FORA da transação; dado que não
 * decifra aparece como "indisponível" sem derrubar a página. Nenhum erro nem log leva texto de
 * conversa, descrição, resposta nem foto, e nenhum erro do banco é lido por mensagem.
 *
 * Travas: a aprovação pega a linha do orçamento (`FOR UPDATE`) e depois a `7302` (para o `seq` da
 * mensagem). Ela não pega a linha da conversa nem a `7304`. A secretária, ao responder, pega a
 * conversa e depois o orçamento, e nunca a `7302` na mesma transação: sem ciclo de espera.
 */

export class ErroOrcamentosPainel extends Error {
  readonly codigo: "erro_interno" | "dado_ilegivel" | "ator_invalido";
  constructor(
    codigo: "erro_interno" | "dado_ilegivel" | "ator_invalido",
    opcoes?: { cause?: unknown },
  ) {
    super(codigo, opcoes);
    this.name = "ErroOrcamentosPainel";
    this.codigo = codigo;
  }
}

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

export type FiltroOrcamentos = "esperando" | "enviados" | "aceitos" | "encerrados";

export interface OrcamentoDaLista {
  readonly id: string;
  readonly criadoEm: Date;
  readonly origem: OrigemOrcamento;
  /** `null` = pedido especial. */
  readonly servico: string | null;
  /** O estado de verdade: `enviado` com o prazo vencido sai como `vencido`. */
  readonly estado: EstadoOrcamento;
  readonly valorCentavos: number | null;
  /** "DD/MM", o último dia em que vale. */
  readonly validoAteRotulo: string | null;
  readonly fotos: number;
  /** Selo "teste" (conversa do simulador). */
  readonly teste: boolean;
}

export interface FotoDoOrcamento {
  readonly id: string;
  readonly tipoMime: TipoFoto;
  readonly tamanhoBytes: number;
  readonly criadaEm: Date;
  /** Passou dos 12 meses: a rota responde 404. */
  readonly vencida: boolean;
}

export interface RespostaDoOrcamento {
  readonly pergunta: string;
  readonly resposta: string;
}

export const INDISPONIVEL = "indisponível";

export interface OrcamentoDetalhe {
  readonly id: string;
  readonly criadoEm: Date;
  readonly origem: OrigemOrcamento;
  readonly estado: EstadoOrcamento;
  readonly teste: boolean;
  readonly conversaId: string;
  /** A conversa de origem continua esperando o dono (R8): a tela mostra o botão de liberar. */
  readonly conversaCalada: boolean;
  readonly servico: { readonly id: string; readonly nome: string } | null;
  readonly tipoPreco: TipoPreco | null;
  readonly precoTabelaCentavos: number | null;
  readonly percentualPedido: number | null;
  readonly valorCentavos: number | null;
  readonly validoAteRotulo: string | null;
  readonly enviadoEm: Date | null;
  /** `null` num `enviado` = aprovado pela regra (desconto), não por uma pessoa. */
  readonly aprovadoPor: string | null;
  readonly entregue: boolean;
  readonly entregueEm: Date | null;
  readonly respondidoEm: Date | null;
  readonly canceladoEm: Date | null;
  /** "indisponível" quando não decifra; `null` quando não há (desconto pela regra). */
  readonly descricao: string | null;
  readonly respostas: readonly RespostaDoOrcamento[];
  readonly motivoCancelamento: string | null;
  readonly fotos: readonly FotoDoOrcamento[];
}

export interface DadosAprovacao {
  readonly valorCentavos: number;
  readonly validadeDias: number;
}

export type ResultadoAprovacao =
  | {
      readonly ok: true;
      /** A mensagem com o valor foi gravada numa conversa aberta do cliente. */
      readonly entregue: boolean;
      readonly validoAteRotulo: string;
    }
  | { readonly ok: false; readonly motivo: "nao_encontrado" | "ja_decidido" | "dado_invalido" };

export type ResultadoDecisao =
  | { readonly ok: true; readonly entregue: boolean }
  | { readonly ok: false; readonly motivo: "nao_encontrado" | "ja_decidido" | "dado_invalido" };

export interface RegrasDeOrcamento {
  readonly descontoMaximoPct: number;
  /** Acima deste valor todo desconto vai ao dono; `null` = sem limite. */
  readonly limiteDonoCentavos: number | null;
  readonly validadeDias: number;
}

export type ResultadoSalvarRegras =
  | { readonly ok: true; readonly regras: RegrasDeOrcamento }
  | {
      readonly ok: false;
      readonly campo: "desconto_maximo_pct" | "limite_dono_centavos" | "validade_dias";
    };

export interface DadosRegrasDoServico {
  readonly tipoPreco: TipoPreco;
  /** `null` = usa o desconto máximo da empresa. */
  readonly descontoMaximoPct: number | null;
  readonly perguntas: readonly string[];
}

export type ResultadoRegrasDoServico =
  | { readonly ok: true; readonly cobrancaDesligada?: true }
  | {
      readonly ok: false;
      readonly motivo: "nao_encontrado" | "tipo_preco" | "desconto_maximo" | "perguntas";
    };

export interface FotoLida {
  readonly bytes: Buffer;
  readonly tipoMime: TipoFoto;
}

export interface OrcamentosPainel {
  /** Chama `vencerOrcamentos` antes, para a lista nunca mostrar como "enviado" o que já venceu. */
  listarOrcamentos(
    empresaId: EmpresaId,
    filtro: FiltroOrcamentos,
    limite?: number,
  ): Promise<OrcamentoDaLista[]>;
  lerOrcamento(empresaId: EmpresaId, orcamentoId: string): Promise<OrcamentoDetalhe | null>;
  aprovarOrcamento(
    empresaId: EmpresaId,
    orcamentoId: string,
    conta: ContaId,
    dados: DadosAprovacao,
  ): Promise<ResultadoAprovacao>;
  naoOrcar(
    empresaId: EmpresaId,
    orcamentoId: string,
    conta: ContaId,
    motivo?: string | null,
  ): Promise<ResultadoDecisao>;
  cancelarOrcamento(
    empresaId: EmpresaId,
    orcamentoId: string,
    conta: ContaId,
    motivo?: string | null,
  ): Promise<ResultadoDecisao>;
  lerRegras(empresaId: EmpresaId): Promise<RegrasDeOrcamento>;
  salvarRegras(
    empresaId: EmpresaId,
    conta: ContaId,
    dados: RegrasDeOrcamento,
  ): Promise<ResultadoSalvarRegras>;
  salvarRegrasDoServico(
    empresaId: EmpresaId,
    conta: ContaId,
    servicoId: string,
    dados: DadosRegrasDoServico,
  ): Promise<ResultadoRegrasDoServico>;
  contarEsperando(empresaId: EmpresaId): Promise<number>;
  /** Os bytes decifrados da foto, ou `null` (outra empresa, outro orçamento, vencida ou sem arquivo). */
  lerFoto(empresaId: EmpresaId, orcamentoId: string, fotoId: string): Promise<FotoLida | null>;
}

export interface OpcoesOrcamentosPainel {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  readonly armazenamento: ArmazenamentoFotos | null;
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

const REGRAS_PADRAO: RegrasDeOrcamento = {
  descontoMaximoPct: 0,
  limiteDonoCentavos: null,
  validadeDias: VALIDADE_DIAS_PADRAO,
};

const ESTADO_EFETIVO = `CASE WHEN o.estado = 'enviado' AND o.valido_ate <= clock_timestamp()
                             THEN 'vencido' ELSE o.estado END`;
const ROTULO_VALIDADE = `to_char((o.valido_ate AT TIME ZONE e.fuso_horario) - interval '1 day',
                                 'DD/MM')`;

const FILTROS: Readonly<Record<FiltroOrcamentos, string>> = {
  esperando: "('esperando_dono')",
  enviados: "('enviado')",
  aceitos: "('aceito')",
  encerrados: "('recusado', 'vencido', 'cancelado')",
};

/** A conta da sessão é uma pessoa? Os atores de sistema nunca aprovam, cancelam nem configuram. */
function exigirPessoa(conta: unknown): ContaId {
  let id: ContaId;
  try {
    id = parseContaId(conta);
  } catch {
    throw new ErroOrcamentosPainel("ator_invalido");
  }
  if (id === ATOR_SECRETARIA || id === ATOR_LINK_PUBLICO) {
    throw new ErroOrcamentosPainel("ator_invalido");
  }
  return id;
}

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarOrcamentosPainel({
  comEmpresa,
  cofre,
  armazenamento,
}: OpcoesOrcamentosPainel): OrcamentosPainel {
  const secretaria = criarSecretariaOrcamentos({ comEmpresa, cofre, armazenamento });

  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroOrcamentosPainel("erro_interno", { cause: erro });
    }
  }

  /** A transação do painel: o ator é a CONTA da sessão (leituras: sem ator). */
  async function naEmpresa<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    conta?: ContaId,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, conta === undefined ? {} : { atorId: conta });
    } catch (erro) {
      if (erro instanceof ErroOrcamentosPainel) {
        throw erro;
      }
      throw new ErroOrcamentosPainel("erro_interno", { cause: erro });
    }
  }

  function cifrar(cifrador: CifradorEmpresa, campo: CampoCifrado, texto: string): Buffer {
    try {
      return cifrador.cifrar(campo, texto);
    } catch (erro) {
      throw new ErroOrcamentosPainel("erro_interno", { cause: erro });
    }
  }

  /** Decifra para a tela: o que não decifra vira "indisponível", sem derrubar a página. */
  function decifrarOuIndisponivel(
    cifrador: CifradorEmpresa,
    campo: CampoCifrado,
    valor: Buffer,
  ): string {
    try {
      return cifrador.decifrar(campo, valor);
    } catch (erro) {
      if (erro instanceof ErroCifra) {
        return INDISPONIVEL;
      }
      throw erro;
    }
  }

  /**
   * A aprovação e o "não vou orçar" falam o mesmo caminho: trava o orçamento (`FOR UPDATE`), escolhe a
   * conversa de entrega (a do orçamento se a janela de 24 h ainda está aberta; senão, a mais recente
   * do mesmo telefone e canal com janela aberta; senão, nenhuma) e grava a mensagem fixa com o
   * `seq` certo. A mensagem é gravada MESMO com a conversa calada (R8): é ação do dono, e a conversa
   * continua calada.
   */
  async function entregarMensagem(
    tx: Transacao,
    empresaId: EmpresaId,
    o: { id: string; conversa_id: string; telefone_indice: Buffer },
    montarTexto: (tom: Tom) => string,
    cifrador: CifradorEmpresa,
  ): Promise<string | null> {
    const { rows: destinos } = await tx.query<{ id: string }>(
      `SELECT c.id
         FROM public.conversas c
        WHERE c.empresa_id = $1 AND c.telefone_indice = $2
          AND c.canal = (SELECT canal FROM public.conversas WHERE empresa_id = $1 AND id = $3)
          AND c.janela_fim > clock_timestamp()
        ORDER BY (c.id = $3) DESC, c.janela_fim DESC, c.id DESC
        LIMIT 1`,
      [empresaId, o.telefone_indice, o.conversa_id],
    );
    const destino = destinos[0]?.id;
    if (destino === undefined) {
      return null;
    }
    const { rows: tons } = await tx.query<{ tom: Tom }>(
      "SELECT tom FROM public.secretaria_config WHERE empresa_id = $1",
      [empresaId],
    );
    const texto = cifrar(cifrador, "mensagens.texto", montarTexto(tons[0]?.tom ?? "informal"));
    const seq = await proximoSeqNaTransacao(tx, "mensagens", empresaId, destino);
    await tx.query(
      `INSERT INTO public.mensagens (empresa_id, conversa_id, seq, autor, texto)
       VALUES ($1, $2, $3, 'secretaria', $4)`,
      [empresaId, destino, seq, texto],
    );
    return destino;
  }

  async function resolverAviso(
    tx: Transacao,
    empresaId: EmpresaId,
    orcamentoId: string,
    conta: ContaId,
  ): Promise<void> {
    await tx.query(
      `UPDATE public.avisos_dono SET resolvido_em = clock_timestamp(), resolvido_por = $3
        WHERE empresa_id = $1 AND orcamento_id = $2 AND tipo = 'orcamento'
          AND resolvido_em IS NULL`,
      [empresaId, orcamentoId, conta],
    );
  }

  return {
    async listarOrcamentos(empresaId, filtro, limite = 100) {
      if (!Object.hasOwn(FILTROS, filtro)) {
        return [];
      }
      const max = Number.isInteger(limite) && limite >= 1 && limite <= 500 ? limite : 100;
      await secretaria.vencerOrcamentos(empresaId);
      return naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          criado_em: Date;
          origem: OrigemOrcamento;
          servico: string | null;
          estado: EstadoOrcamento;
          valor_centavos: number | null;
          rotulo: string | null;
          fotos: number;
          teste: boolean;
        }>(
          `SELECT o.id, o.criado_em, o.origem, s.nome AS servico, ${ESTADO_EFETIVO} AS estado,
                  o.valor_centavos, ${ROTULO_VALIDADE} AS rotulo,
                  (SELECT count(*)::int FROM public.fotos_orcamento f
                    WHERE f.empresa_id = o.empresa_id AND f.orcamento_id = o.id) AS fotos,
                  o.teste
             FROM public.orcamentos o
             JOIN public.empresas e ON e.id = o.empresa_id
             LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
            WHERE o.empresa_id = $1 AND (${ESTADO_EFETIVO}) IN ${FILTROS[filtro]}
            ORDER BY o.criado_em DESC, o.id DESC
            LIMIT $2`,
          [empresaId, max],
        );
        return rows.map(
          (l): OrcamentoDaLista => ({
            id: l.id,
            criadoEm: l.criado_em,
            origem: l.origem,
            servico: l.servico,
            estado: l.estado,
            valorCentavos: l.valor_centavos,
            validoAteRotulo: l.rotulo,
            fotos: l.fotos,
            teste: l.teste,
          }),
        );
      });
    },

    async lerOrcamento(empresaId, orcamentoIdBruto) {
      const orcamentoId = lerUuid(orcamentoIdBruto);
      if (orcamentoId === null) {
        return null;
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return null;
      }
      const lido = await naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          criado_em: Date;
          origem: OrigemOrcamento;
          estado: EstadoOrcamento;
          teste: boolean;
          conversa_id: string;
          conversa_calada: boolean;
          servico_id: string | null;
          servico_nome: string | null;
          tipo_preco: TipoPreco | null;
          preco_tabela_centavos: number | null;
          percentual_pedido: number | null;
          valor_centavos: number | null;
          rotulo: string | null;
          enviado_em: Date | null;
          aprovado_por: string | null;
          entregue: boolean;
          entregue_em: Date | null;
          respondido_em: Date | null;
          cancelado_em: Date | null;
          descricao: Buffer | null;
          respostas: Buffer | null;
          motivo_cancelamento: Buffer | null;
        }>(
          `SELECT o.id, o.criado_em, o.origem, ${ESTADO_EFETIVO} AS estado, o.teste, o.conversa_id,
                  (c.estado = 'precisa_do_dono') AS conversa_calada,
                  o.servico_id, s.nome AS servico_nome, o.tipo_preco, o.preco_tabela_centavos,
                  o.percentual_pedido::int AS percentual_pedido, o.valor_centavos,
                  ${ROTULO_VALIDADE} AS rotulo, o.enviado_em, o.aprovado_por,
                  (o.entregue_conversa_id IS NOT NULL) AS entregue, o.entregue_em,
                  o.respondido_em, o.cancelado_em, o.descricao, o.respostas,
                  o.motivo_cancelamento
             FROM public.orcamentos o
             JOIN public.empresas e ON e.id = o.empresa_id
             JOIN public.conversas c ON c.empresa_id = o.empresa_id AND c.id = o.conversa_id
             LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
            WHERE o.empresa_id = $1 AND o.id = $2`,
          [empresaId, orcamentoId],
        );
        const o = rows[0];
        if (o === undefined) {
          return null;
        }
        const fotos = await tx.query<{
          id: string;
          tipo_mime: TipoFoto;
          tamanho_bytes: number;
          criado_em: Date;
          vencida: boolean;
        }>(
          `SELECT id, tipo_mime, tamanho_bytes, criado_em, (expira_em <= clock_timestamp()) AS vencida
             FROM public.fotos_orcamento
            WHERE empresa_id = $1 AND orcamento_id = $2
            ORDER BY mensagem_seq, id`,
          [empresaId, orcamentoId],
        );
        return { o, fotos: fotos.rows };
      });
      if (lido === null) {
        return null;
      }
      const { o, fotos } = lido;
      // Decifra FORA da transação; o que não decifra vira "indisponível".
      const descricao =
        o.descricao === null
          ? null
          : decifrarOuIndisponivel(cifrador, "orcamentos.descricao", o.descricao);
      let respostas: RespostaDoOrcamento[] = [];
      if (o.respostas !== null) {
        const json = decifrarOuIndisponivel(cifrador, "orcamentos.respostas", o.respostas);
        respostas = [{ pergunta: INDISPONIVEL, resposta: INDISPONIVEL }];
        if (json !== INDISPONIVEL) {
          try {
            const lista: unknown = JSON.parse(json);
            if (
              Array.isArray(lista) &&
              lista.every(
                (x) =>
                  typeof x === "object" &&
                  x !== null &&
                  typeof (x as { pergunta?: unknown }).pergunta === "string" &&
                  typeof (x as { resposta?: unknown }).resposta === "string",
              )
            ) {
              respostas = (lista as RespostaDoOrcamento[]).map((x) => ({
                pergunta: x.pergunta,
                resposta: x.resposta,
              }));
            }
          } catch {
            // fica "indisponível"
          }
        }
      }
      const motivoCancelamento =
        o.motivo_cancelamento === null
          ? null
          : decifrarOuIndisponivel(
              cifrador,
              "orcamentos.motivo_cancelamento",
              o.motivo_cancelamento,
            );
      return {
        id: o.id,
        criadoEm: o.criado_em,
        origem: o.origem,
        estado: o.estado,
        teste: o.teste,
        conversaId: o.conversa_id,
        conversaCalada: o.conversa_calada,
        servico:
          o.servico_id === null || o.servico_nome === null
            ? null
            : { id: o.servico_id, nome: o.servico_nome },
        tipoPreco: o.tipo_preco,
        precoTabelaCentavos: o.preco_tabela_centavos,
        percentualPedido: o.percentual_pedido,
        valorCentavos: o.valor_centavos,
        validoAteRotulo: o.rotulo,
        enviadoEm: o.enviado_em,
        aprovadoPor: o.aprovado_por,
        entregue: o.entregue,
        entregueEm: o.entregue_em,
        respondidoEm: o.respondido_em,
        canceladoEm: o.cancelado_em,
        descricao,
        respostas,
        motivoCancelamento,
        fotos: fotos.map(
          (f): FotoDoOrcamento => ({
            id: f.id,
            tipoMime: f.tipo_mime,
            tamanhoBytes: f.tamanho_bytes,
            criadaEm: f.criado_em,
            vencida: f.vencida,
          }),
        ),
      };
    },

    async aprovarOrcamento(empresaId, orcamentoIdBruto, contaBruta, dados) {
      const conta = exigirPessoa(contaBruta);
      const orcamentoId = lerUuid(orcamentoIdBruto);
      const valor = lerValorCentavos(dados?.valorCentavos);
      const dias = lerValidadeDias(dados?.validadeDias);
      // Aprovar com R$ 0 não existe (fatia 2.1b): o banco também recusa (`orcamentos_valor_valido_aprovado_positivo`).
      if (orcamentoId === null || valor === null || valor < 1 || dias === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      // Cofre ANTES de comEmpresa, nunca dentro.
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoAprovacao> => {
          // 1. Trava o orçamento: dois cliques ou duas abas dão `ja_decidido` no segundo.
          const { rows } = await tx.query<{
            estado: EstadoOrcamento;
            conversa_id: string;
            telefone_indice: Buffer;
            servico_nome: string | null;
          }>(
            `SELECT o.estado, o.conversa_id, o.telefone_indice, s.nome AS servico_nome
               FROM public.orcamentos o
               LEFT JOIN public.servicos s ON s.empresa_id = o.empresa_id AND s.id = o.servico_id
              WHERE o.empresa_id = $1 AND o.id = $2
                FOR UPDATE OF o`,
            [empresaId, orcamentoId],
          );
          const o = rows[0];
          if (o === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          if (o.estado !== "esperando_dono") {
            return { ok: false, motivo: "ja_decidido" };
          }
          // 2. A validade é contada em dias inteiros do fuso da empresa, só no PostgreSQL: aprovado
          // em 17/12 com 7 dias vale até o fim de 24/12 (`valido_ate` = início de 25/12, exclusivo).
          const { rows: validade } = await tx.query<{ valido_ate: Date; rotulo: string }>(
            `WITH f AS (
               SELECT e.fuso_horario,
                      ((clock_timestamp() AT TIME ZONE e.fuso_horario)::date + $2::int + 1)::timestamp
                        AS fim_local
                 FROM public.empresas e WHERE e.id = $1)
             SELECT f.fim_local AT TIME ZONE f.fuso_horario AS valido_ate,
                    to_char(f.fim_local - interval '1 day', 'DD/MM') AS rotulo
               FROM f`,
            [empresaId, dias],
          );
          const v = validade[0];
          if (v === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          // 3 e 4. A conversa de entrega e a mensagem fixa, com o `seq` pela trava 7302.
          const entregueEm = await entregarMensagem(
            tx,
            empresaId,
            { id: orcamentoId, conversa_id: o.conversa_id, telefone_indice: o.telefone_indice },
            (tom) =>
              textoValorAprovado(tom, {
                servico: o.servico_nome,
                valorCentavos: valor,
                ate: v.rotulo,
              }),
            cifrador,
          );
          // 5. O orçamento passa a `enviado` (o banco confere quem e o quê) e o aviso é resolvido.
          await tx.query(
            `UPDATE public.orcamentos
                SET estado = 'enviado', valor_centavos = $3, valido_ate = $4, aprovado_por = $5,
                    entregue_conversa_id = $6
              WHERE empresa_id = $1 AND id = $2 AND estado = 'esperando_dono'`,
            [empresaId, orcamentoId, valor, v.valido_ate, conta, entregueEm],
          );
          await resolverAviso(tx, empresaId, orcamentoId, conta);
          return { ok: true, entregue: entregueEm !== null, validoAteRotulo: v.rotulo };
        },
        conta,
      );
    },

    async naoOrcar(empresaId, orcamentoIdBruto, contaBruta, motivoBruto) {
      const conta = exigirPessoa(contaBruta);
      const orcamentoId = lerUuid(orcamentoIdBruto);
      const motivo = lerMotivoCancelamento(motivoBruto);
      if (orcamentoId === null || motivo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoDecisao> => {
          const { rows } = await tx.query<{
            estado: EstadoOrcamento;
            conversa_id: string;
            telefone_indice: Buffer;
          }>(
            `SELECT estado, conversa_id, telefone_indice FROM public.orcamentos
              WHERE empresa_id = $1 AND id = $2
                FOR UPDATE`,
            [empresaId, orcamentoId],
          );
          const o = rows[0];
          if (o === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          if (o.estado !== "esperando_dono") {
            return { ok: false, motivo: "ja_decidido" };
          }
          const entregueEm = await entregarMensagem(
            tx,
            empresaId,
            { id: orcamentoId, conversa_id: o.conversa_id, telefone_indice: o.telefone_indice },
            (tom) => textoNaoOrcar(tom),
            cifrador,
          );
          await tx.query(
            `UPDATE public.orcamentos
                SET estado = 'cancelado', cancelado_por = $3, motivo_cancelamento = $4
              WHERE empresa_id = $1 AND id = $2 AND estado = 'esperando_dono'`,
            [
              empresaId,
              orcamentoId,
              conta,
              motivo === null ? null : cifrar(cifrador, "orcamentos.motivo_cancelamento", motivo),
            ],
          );
          await resolverAviso(tx, empresaId, orcamentoId, conta);
          return { ok: true, entregue: entregueEm !== null };
        },
        conta,
      );
    },

    async cancelarOrcamento(empresaId, orcamentoIdBruto, contaBruta, motivoBruto) {
      const conta = exigirPessoa(contaBruta);
      const orcamentoId = lerUuid(orcamentoIdBruto);
      const motivo = lerMotivoCancelamento(motivoBruto);
      if (orcamentoId === null || motivo === undefined) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoDecisao> => {
          const { rows } = await tx.query<{ estado: EstadoOrcamento }>(
            `SELECT estado FROM public.orcamentos
              WHERE empresa_id = $1 AND id = $2
                FOR UPDATE`,
            [empresaId, orcamentoId],
          );
          const o = rows[0];
          if (o === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          // Só o que o cliente pode estar usando: enviado ou aceito. Sem mensagem ao cliente.
          if (o.estado !== "enviado" && o.estado !== "aceito") {
            return { ok: false, motivo: "ja_decidido" };
          }
          await tx.query(
            `UPDATE public.orcamentos
                SET estado = 'cancelado', cancelado_por = $3, motivo_cancelamento = $4
              WHERE empresa_id = $1 AND id = $2 AND estado IN ('enviado', 'aceito')`,
            [
              empresaId,
              orcamentoId,
              conta,
              motivo === null ? null : cifrar(cifrador, "orcamentos.motivo_cancelamento", motivo),
            ],
          );
          return { ok: true, entregue: false };
        },
        conta,
      );
    },

    async lerRegras(empresaId) {
      return naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          desconto: number;
          limite: number | null;
          validade: number;
        }>(
          `SELECT desconto_maximo_pct::int AS desconto, limite_dono_centavos AS limite,
                  validade_dias::int AS validade
             FROM public.regras_orcamento WHERE empresa_id = $1`,
          [empresaId],
        );
        const l = rows[0];
        return l === undefined
          ? REGRAS_PADRAO
          : {
              descontoMaximoPct: l.desconto,
              limiteDonoCentavos: l.limite,
              validadeDias: l.validade,
            };
      });
    },

    async salvarRegras(empresaId, contaBruta, dados) {
      const conta = exigirPessoa(contaBruta);
      const desconto = lerDescontoMaximo(dados?.descontoMaximoPct);
      if (desconto === null) {
        return { ok: false, campo: "desconto_maximo_pct" };
      }
      const limite = lerLimiteDono(dados.limiteDonoCentavos);
      if (limite === undefined) {
        return { ok: false, campo: "limite_dono_centavos" };
      }
      const validade = lerValidadeDias(dados.validadeDias);
      if (validade === null) {
        return { ok: false, campo: "validade_dias" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoSalvarRegras> => {
          await tx.query(
            `INSERT INTO public.regras_orcamento
               (empresa_id, desconto_maximo_pct, limite_dono_centavos, validade_dias)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (empresa_id) DO UPDATE
               SET desconto_maximo_pct = EXCLUDED.desconto_maximo_pct,
                   limite_dono_centavos = EXCLUDED.limite_dono_centavos,
                   validade_dias = EXCLUDED.validade_dias`,
            [empresaId, desconto, limite, validade],
          );
          return {
            ok: true,
            regras: {
              descontoMaximoPct: desconto,
              limiteDonoCentavos: limite,
              validadeDias: validade,
            },
          };
        },
        conta,
      );
    },

    async salvarRegrasDoServico(empresaId, contaBruta, servicoIdBruto, dados) {
      const conta = exigirPessoa(contaBruta);
      const servicoId = lerUuid(servicoIdBruto);
      if (servicoId === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      if (!ehUmDe(TIPOS_PRECO, dados?.tipoPreco)) {
        return { ok: false, motivo: "tipo_preco" };
      }
      const desconto =
        dados.descontoMaximoPct === null ? null : lerDescontoMaximo(dados.descontoMaximoPct);
      if (dados.descontoMaximoPct !== null && desconto === null) {
        return { ok: false, motivo: "desconto_maximo" };
      }
      const perguntas = lerPerguntas(dados.perguntas);
      if (perguntas === null) {
        return { ok: false, motivo: "perguntas" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoRegrasDoServico> => {
          // Lê antes de gravar, com a linha travada: a cobrança online só fica ligada com preço
          // fixo acima de zero, e o aviso "cobrança desligada" sai só quando este salvamento a desliga.
          const antes = await tx.query<{ cobrar_online: boolean }>(
            "SELECT cobrar_online FROM public.servicos WHERE empresa_id = $1 AND id = $2 FOR NO KEY UPDATE",
            [empresaId, servicoId],
          );
          const linhaAntes = antes.rows[0];
          if (linhaAntes === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          const r = await tx.query<{ cobrar_online: boolean }>(
            `UPDATE public.servicos
                SET tipo_preco = $3, desconto_maximo_pct = $4, perguntas_orcamento = $5::text[],
                    cobrar_online = cobrar_online AND $3 = 'fixo' AND preco_centavos > 0
              WHERE empresa_id = $1 AND id = $2
              RETURNING cobrar_online`,
            [empresaId, servicoId, dados.tipoPreco, desconto, perguntas],
          );
          const depois = r.rows[0];
          if (depois === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          return linhaAntes.cobrar_online && !depois.cobrar_online
            ? { ok: true, cobrancaDesligada: true }
            : { ok: true };
        },
        conta,
      );
    },

    async contarEsperando(empresaId) {
      return naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.orcamentos
            WHERE empresa_id = $1 AND estado = 'esperando_dono'`,
          [empresaId],
        );
        return rows[0]?.n ?? 0;
      });
    },

    async lerFoto(empresaId, orcamentoIdBruto, fotoIdBruto) {
      const orcamentoId = lerUuid(orcamentoIdBruto);
      const fotoId = lerUuid(fotoIdBruto);
      if (orcamentoId === null || fotoId === null || armazenamento === null) {
        return null;
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return null;
      }
      // Empresa (RLS e filtro), orçamento e validade de 12 meses, tudo no banco.
      const linha = await naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{ arquivo: string; tipo_mime: TipoFoto }>(
          `SELECT arquivo, tipo_mime FROM public.fotos_orcamento
            WHERE empresa_id = $1 AND orcamento_id = $2 AND id = $3
              AND expira_em > clock_timestamp()`,
          [empresaId, orcamentoId, fotoId],
        );
        return rows[0] ?? null;
      });
      if (linha === null) {
        return null;
      }
      let cifrada: Buffer | null;
      try {
        cifrada = await armazenamento.ler(empresaId, linha.arquivo);
      } catch (erro) {
        throw new ErroOrcamentosPainel("erro_interno", { cause: erro });
      }
      if (cifrada === null) {
        return null;
      }
      try {
        return {
          bytes: exigirBytes(cifrador).decifrarBytes("fotos_orcamento.arquivo", cifrada),
          tipoMime: linha.tipo_mime,
        };
      } catch (erro) {
        if (erro instanceof ErroCifra) {
          throw new ErroOrcamentosPainel("dado_ilegivel", { cause: erro });
        }
        throw erro;
      }
    },
  };
}

const padrao = (): OrcamentosPainel =>
  criarOrcamentosPainel({ comEmpresa: comEmpresaPadrao, cofre: obterCofre(), armazenamento: null });

/** Quantos orçamentos esperam o dono, com o pool da aplicação (início do painel). */
export const contarEsperando: OrcamentosPainel["contarEsperando"] = (empresaId) =>
  padrao().contarEsperando(empresaId);
