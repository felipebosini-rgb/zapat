// Respostas guardadas e perguntas ao dono (PR A de "responda assim sempre", etapa 2): o que o painel
// e a secretária gravam e decidem. Quem chama é o painel do dono (`responderPeloPainel`,
// `mudarPeloPainel`, `dispensarPergunta`, pela rota da PR B, que confere o texto com `conferirResposta`
// antes) e a secretária do cliente (`criarPergunta`, na vez do turno; a conversa do cliente e o
// modelo não passam por aqui além disso). Importa `mudancas-config.ts`, `ligacao-comum.ts`,
// `entrega-cliente.ts`, `chaves.ts`, `com-empresa.ts`, `erros-plataforma.ts`, tipos de
// `secretaria-conversas.ts` e `dominio/*`. Nenhum desses importa este arquivo (`respostas-fronteira`).
//
// Travas, na ordem (D14 com as tabelas novas no fim; quem pega fora dessa ordem pode impasse):
//   1. 7306 (`travarMudancasDaEmpresa`), só quando a decisão grava uma resposta;
//   2. a linha de `respostas_guardadas` (dentro de `aplicarItemResposta`);
//   3. a linha de `perguntas_ao_dono` (`FOR UPDATE`, em `decidirPergunta`);
//   4. 7302, o `seq` da mensagem (dentro de `entregarMensagem`).
// `criarPergunta` usa outra ordem e nenhuma das acima: a linha da conversa (vez, `FOR NO KEY UPDATE`),
// depois 7307 (`perguntas:<empresa>:<telefone>`), que serializa o limite de três por telefone.
//
// Cofre SEMPRE antes de `comEmpresa`; texto decifrado fora da transação quando dá (o que só se
// decifra dentro, como a pergunta de quem chama, fica dentro sem consulta a mais). Erro leva só o
// código; nenhum `.message`, log, `SELECT *`, `process.env`. Lista e entrega: o texto da pergunta do
// cliente e o da resposta ficam cifrados; a resposta guardada fica em claro (como as informações do
// negócio).

import { randomUUID } from "node:crypto";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { type ItemMudanca, lerItens, tipoAceitaItens } from "../dominio/mudancas.ts";
import {
  lerPerguntaDaResposta,
  lerTextoDaResposta,
  PERGUNTAS_ESPERANDO_MAX,
  perguntaNormalizada,
  type TextoDaResposta,
  textoParaCliente,
} from "../dominio/respostas.ts";
import { type ContextoConversa, VEZ_VALIDADE_MINUTOS } from "../dominio/secretaria.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import { type EntregaFeita, entregarMensagem } from "./entrega-cliente.ts";
import { ErroEmpresaInexistente } from "./erros-plataforma.ts";
import { travarMudancasDaEmpresa } from "./ligacao-comum.ts";
import { aplicarItemResposta, type ItemResposta } from "./mudancas-config.ts";
import type { Vez } from "./secretaria-conversas.ts";

/** Classe da trava de "criar pergunta" (empresa e telefone): `pg_advisory_xact_lock(7307, ...)`. */
export const CLASSE_TRAVA_PERGUNTAS = 7307;

/** Quanto antes do instante pedido ainda conta como novidade (a hora é gravada antes do COMMIT). */
const MARGEM_DO_CORTE_SEGUNDOS = 30;

/** A pergunta do cliente que não decifra aparece assim na tela (nunca some sem aviso). */
const INDISPONIVEL = "indisponível";

/** A pergunta cabe em 600 bytes UTF-8 (o banco guarda até 633 cifrados). */
const PERGUNTA_BYTES_MAX = 600;

export type CodigoErroRespostas = "erro_interno" | "vez_perdida" | "ator_invalido";

/** Erro do módulo: só o código, sem texto de cliente nem do banco. */
export class ErroRespostas extends Error {
  readonly codigo: CodigoErroRespostas;
  constructor(codigo: CodigoErroRespostas, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroRespostas";
    this.codigo = codigo;
  }
}

// ---------------------------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------------------------

/** `guardar`: vale para as próximas vezes (e vai à conversa); `so_desta_vez`: só esta mensagem. */
export type ModoDaResposta = "guardar" | "so_desta_vez";

export interface PerguntaPendente {
  readonly id: string;
  /** A pergunta decifrada, ou "indisponível" se não decifra. */
  readonly pergunta: string;
  readonly criadaEm: Date;
  /** Há conversa do mesmo telefone e canal com janela aberta (a entrega iria a alguma). */
  readonly janelaAberta: boolean;
  /** Selo "teste" (conversa do simulador). */
  readonly teste: boolean;
}

export interface RespostaGuardada {
  readonly id: string;
  readonly pergunta: string;
  readonly texto: string;
}

export interface NovidadesDeRespostas {
  /** Respostas criadas ou alteradas depois do corte (ativas ou não). */
  readonly respostas: readonly {
    readonly id: string;
    readonly pergunta: string;
    readonly texto: string;
    readonly ativa: boolean;
  }[];
  /** Mensagens que levaram uma resposta a esta conversa, com o texto exato. */
  readonly entregas: readonly {
    readonly seq: number;
    readonly texto: string;
    readonly guardou: boolean;
  }[];
  /** Perguntas dispensadas do telefone (de qualquer conversa dele), decifradas. */
  readonly dispensadas: readonly string[];
}

export type ResultadoDecidir =
  | { readonly ok: true; readonly entregue: boolean }
  | { readonly ok: false; readonly motivo: "ja_decidido" | "janela_fechada" };

export type ResultadoResponder =
  | { readonly ok: true; readonly entregue: boolean; readonly respostaId: string | null }
  | {
      readonly ok: false;
      readonly motivo:
        | "dado_invalido"
        | "nao_encontrado"
        | "ja_decidido"
        | "janela_fechada"
        | "lista_cheia"
        | "ja_alterado";
    };

export type ResultadoMudar =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly motivo: "dado_invalido" | "nao_encontrado" | "lista_cheia" | "ja_alterado";
    };

export type ResultadoDispensar =
  { readonly ok: true } | { readonly ok: false; readonly motivo: "ja_decidido" | "nao_encontrado" };

/** Uma resposta com a situação dela (a tela do painel mostra as desativadas também). */
export interface RespostaComSituacao extends RespostaGuardada {
  readonly ativa: boolean;
}

/** Uma pergunta por id, de qualquer estado (a tela decide o que mostrar). */
export interface PerguntaPorId {
  readonly id: string;
  /** A pergunta decifrada, ou "indisponível" quando não decifra (ver `legivel`). */
  readonly pergunta: string;
  /** `false` quando a pergunta do cliente não decifra: a tela não mostra formulário. */
  readonly legivel: boolean;
  readonly estado: string;
  readonly criadaEm: Date;
  readonly janelaAberta: boolean;
  readonly teste: boolean;
}

/** A pergunta cabe e vira registro, foi repetida, bateu no limite, ou não serve. */
export type ResultadoCriarPergunta = "criada" | "repetida" | "limite" | "invalida";

export interface Respostas {
  /** Ator de sistema (a secretária). Trava a vez, depois a 7307 do telefone. */
  criarPergunta(vez: Vez, pergunta: string): Promise<ResultadoCriarPergunta>;
  perguntasEsperando(empresaId: EmpresaId, limite?: number): Promise<PerguntaPendente[]>;
  /** As que esperam do telefone do contexto (qualquer conversa dele), na ordem de criação. */
  perguntasDoTelefone(ctx: ContextoConversa): Promise<string[]>;
  respostasAtivas(empresaId: EmpresaId): Promise<RespostaGuardada[]>;
  novidadesDeRespostas(ctx: ContextoConversa, desde: Date): Promise<NovidadesDeRespostas>;
  /** Os `seq` das mensagens de resposta levadas a esta conversa, em ordem. */
  entregasDaConversa(ctx: ContextoConversa): Promise<number[]>;
  responderPeloPainel(p: {
    readonly empresaId: EmpresaId;
    readonly conta: ContaId;
    readonly perguntaId: string;
    readonly texto: string;
    readonly perguntaGuardada: string;
    readonly modo: ModoDaResposta;
    readonly substitui: { readonly id: string; readonly antes: TextoDaResposta } | null;
  }): Promise<ResultadoResponder>;
  mudarPeloPainel(p: {
    readonly empresaId: EmpresaId;
    readonly conta: ContaId;
    readonly item: ItemResposta;
  }): Promise<ResultadoMudar>;
  dispensarPergunta(
    empresaId: EmpresaId,
    perguntaId: string,
    conta: ContaId,
  ): Promise<ResultadoDispensar>;
  /** Todas as respostas (ativas primeiro) e quantas letras as ativas ocupam no contexto. */
  todasAsRespostas(empresaId: EmpresaId): Promise<{
    readonly respostas: readonly RespostaComSituacao[];
    readonly usadas: number;
  }>;
  /** A resposta do id (ativa ou não), ou `null` (uuid torto, inexistente ou de outra empresa). */
  respostaPorId(empresaId: EmpresaId, id: string): Promise<RespostaComSituacao | null>;
  /** A pergunta do id, de qualquer estado, ou `null` (uuid torto, inexistente ou de outra empresa). */
  perguntaPorId(empresaId: EmpresaId, id: string): Promise<PerguntaPorId | null>;
  /** Quantas perguntas esperam o dono nesta empresa. */
  contarPerguntas(empresaId: EmpresaId): Promise<number>;
}

export interface OpcoesRespostas {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

/**
 * A conta da sessão é uma pessoa? Os atores de sistema nunca decidem nem configuram: link (001),
 * secretária (002) e pagamento (004). O avisos (003) não entra aqui: o banco não o conhece (D21).
 */
function exigirPessoa(conta: unknown): ContaId {
  let id: ContaId;
  try {
    id = parseContaId(conta);
  } catch {
    throw new ErroRespostas("ator_invalido");
  }
  if (id === ATOR_SECRETARIA || id === ATOR_LINK_PUBLICO || id === ATOR_PAGAMENTO) {
    throw new ErroRespostas("ator_invalido");
  }
  return id;
}

/**
 * A janela de 24 horas do telefone da pergunta, no mesmo canal da conversa dela (aliases `p` e `c`).
 * Usada por `perguntasEsperando` e `perguntaPorId`: uma expressão só, para as duas telas concordarem.
 */
const JANELA_ABERTA_SQL = `EXISTS (SELECT 1 FROM public.conversas o
                           WHERE o.empresa_id = p.empresa_id AND o.telefone_indice = p.telefone_indice
                             AND o.canal = c.canal AND o.janela_fim > clock_timestamp())`;

/** Decifra a pergunta do cliente; `null` se não decifra (quem chama decide o que fazer com ele). */
function decifrarPergunta(cifrador: CifradorEmpresa, valor: Buffer): string | null {
  try {
    return cifrador.decifrar("perguntas_ao_dono.pergunta", valor);
  } catch {
    return null;
  }
}

/** Decifra a pergunta original de uma decisão: se não decifra, é erro de código (não há o que mostrar). */
function decifrarOriginal(cifrador: CifradorEmpresa, valor: Buffer): string {
  const texto = decifrarPergunta(cifrador, valor);
  if (texto === null) {
    throw new ErroRespostas("erro_interno");
  }
  return texto;
}

/**
 * A vez do turno vale (o `turno_id` da conversa, com menos de 3 minutos no relógio do banco) e a
 * conversa está `ativa` (R8). Trava a linha da conversa com `FOR NO KEY UPDATE`, igual a
 * `travarVez` da secretária. Devolve o telefone da própria linha. Sem a vez: `vez_perdida`.
 */
async function travarVez(
  tx: Transacao,
  empresaId: EmpresaId,
  conversaId: string,
  turnoId: string,
): Promise<Buffer> {
  const { rows } = await tx.query<{ telefone_indice: Buffer }>(
    `SELECT telefone_indice FROM public.conversas
      WHERE empresa_id = $1 AND id = $2 AND turno_id = $3
        AND turno_desde > clock_timestamp() - make_interval(mins => $4::int)
        AND estado = 'ativa'
        FOR NO KEY UPDATE`,
    [empresaId, conversaId, turnoId, VEZ_VALIDADE_MINUTOS],
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new ErroRespostas("vez_perdida");
  }
  return linha.telefone_indice;
}

/**
 * O contexto confere: a conversa existe na empresa com o mesmo índice de telefone. Forma errada não
 * chega ao banco. `null` = não confere (leituras devolvem vazio).
 */
async function conversaDoContexto(tx: Transacao, ctx: ContextoConversa): Promise<string | null> {
  const conversaId = lerUuid(ctx.conversaId);
  if (
    conversaId === null ||
    !Buffer.isBuffer(ctx.telefoneIndice) ||
    ctx.telefoneIndice.length !== 32
  ) {
    return null;
  }
  const { rowCount } = await tx.query(
    `SELECT 1 FROM public.conversas
      WHERE empresa_id = $1 AND id = $2 AND telefone_indice = $3`,
    [ctx.empresaId, conversaId, ctx.telefoneIndice],
  );
  return (rowCount ?? 0) > 0 ? conversaId : null;
}

/**
 * A decisão de uma pergunta, na transação de quem chama. Quem chama abriu a transação com a conta
 * como ator e, se guardou, já segura a 7306. Trava a pergunta (`FOR UPDATE`), entrega a mensagem (se
 * `enviar`) e grava a decisão. Sem entrega e sem resposta guardada: `janela_fechada`, nada gravado.
 */
export async function decidirPergunta(
  tx: Transacao,
  p: {
    readonly empresaId: EmpresaId;
    readonly cifrador: CifradorEmpresa;
    readonly perguntaId: string;
    readonly textoAoCliente: string;
    readonly respostaId: string | null;
    readonly enviar: boolean;
    readonly conta: ContaId;
  },
): Promise<ResultadoDecidir> {
  if (!p.enviar && p.respostaId === null) {
    throw new ErroRespostas("erro_interno");
  }
  const { rows } = await tx.query<{
    estado: string;
    conversa_id: string;
    telefone_indice: Buffer;
  }>(
    `SELECT estado, conversa_id, telefone_indice FROM public.perguntas_ao_dono
      WHERE empresa_id = $1 AND id = $2
        FOR UPDATE`,
    [p.empresaId, p.perguntaId],
  );
  const pergunta = rows[0];
  if (pergunta === undefined || pergunta.estado !== "esperando") {
    return { ok: false, motivo: "ja_decidido" };
  }
  let entrega: EntregaFeita | null = null;
  if (p.enviar) {
    entrega = await entregarMensagem(
      tx,
      p.empresaId,
      { conversa_id: pergunta.conversa_id, telefone_indice: pergunta.telefone_indice },
      () => p.textoAoCliente,
      p.cifrador,
    );
  }
  if (entrega === null && p.respostaId === null) {
    return { ok: false, motivo: "janela_fechada" };
  }
  await tx.query(
    `UPDATE public.perguntas_ao_dono
        SET estado = 'respondida', decidida_por = $3, resposta_id = $4, guardou = $5,
            entregue_conversa_id = $6, entregue_seq = $7
      WHERE empresa_id = $1 AND id = $2 AND estado = 'esperando'`,
    [
      p.empresaId,
      p.perguntaId,
      p.conta,
      p.respostaId,
      p.respostaId !== null,
      entrega?.conversaId ?? null,
      entrega?.seq ?? null,
    ],
  );
  return { ok: true, entregue: entrega !== null };
}

// ---------------------------------------------------------------------------------------------
// A fábrica
// ---------------------------------------------------------------------------------------------

export function criarRespostas({ comEmpresa, cofre }: OpcoesRespostas): Respostas {
  /** O cifrador pelo cofre, ANTES de `comEmpresa`. `null` = empresa inexistente. */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroRespostas("erro_interno", { cause: erro });
    }
  }

  /** A transação do módulo; qualquer erro que não seja nosso vira `erro_interno`. */
  async function naEmpresa<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    conta?: ContaId,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, conta === undefined ? {} : { atorId: conta });
    } catch (erro) {
      if (erro instanceof ErroRespostas) {
        throw erro;
      }
      throw new ErroRespostas("erro_interno", { cause: erro });
    }
  }

  /** Só o texto de cada pergunta que decifra; as ilegíveis ficam de fora. */
  function decifradasOuDeFora(cifrador: CifradorEmpresa, valores: readonly Buffer[]): string[] {
    const textos: string[] = [];
    for (const valor of valores) {
      const texto = decifrarPergunta(cifrador, valor);
      if (texto !== null) {
        textos.push(texto);
      }
    }
    return textos;
  }

  return {
    async criarPergunta(vez, perguntaBruta) {
      const pergunta = lerPerguntaDaResposta(perguntaBruta);
      if (pergunta === null || Buffer.byteLength(pergunta, "utf8") > PERGUNTA_BYTES_MAX) {
        return "invalida";
      }
      const conversaId = lerUuid(vez.conversaId);
      const turnoId = lerUuid(vez.turnoId);
      if (conversaId === null || turnoId === null) {
        throw new ErroRespostas("vez_perdida");
      }
      const empresaId = vez.empresaId;
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        throw new ErroRespostas("vez_perdida");
      }
      const normal = perguntaNormalizada(pergunta);
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoCriarPergunta> => {
          // 1. A vez (a linha da conversa), e só então 7307 do telefone da própria linha.
          const telefone = await travarVez(tx, empresaId, conversaId, turnoId);
          await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
            CLASSE_TRAVA_PERGUNTAS,
            `perguntas:${empresaId}:${telefone.toString("hex")}`,
          ]);
          // 2. As que esperam do mesmo telefone. Igual (depois de normalizar; "???" compara o texto
          // exato) é `repetida`, conferida ANTES do limite. Ilegível conta no limite, não é comparada.
          const { rows } = await tx.query<{ pergunta: Buffer }>(
            `SELECT pergunta FROM public.perguntas_ao_dono
              WHERE empresa_id = $1 AND telefone_indice = $2 AND estado = 'esperando'`,
            [empresaId, telefone],
          );
          for (const linha of rows) {
            const antiga = decifrarPergunta(cifrador, linha.pergunta);
            if (antiga === null) {
              continue;
            }
            const igual =
              normal === "" ? antiga === pergunta : perguntaNormalizada(antiga) === normal;
            if (igual) {
              return "repetida";
            }
          }
          if (rows.length >= PERGUNTAS_ESPERANDO_MAX) {
            return "limite";
          }
          await tx.query(
            `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
             VALUES ($1, $2, $3, $4)`,
            [
              empresaId,
              conversaId,
              telefone,
              cifrador.cifrar("perguntas_ao_dono.pergunta", pergunta),
            ],
          );
          return "criada";
        },
        ATOR_SECRETARIA,
      );
    },

    async perguntasEsperando(empresaId, limite = 100) {
      const max = Number.isInteger(limite) && limite >= 1 && limite <= 500 ? limite : 100;
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return [];
      }
      const linhas = await naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          pergunta: Buffer;
          criada_em: Date;
          janela_aberta: boolean;
          teste: boolean;
        }>(
          `SELECT p.id, p.pergunta, p.criada_em,
                  ${JANELA_ABERTA_SQL} AS janela_aberta,
                  c.teste
             FROM public.perguntas_ao_dono p
             JOIN public.conversas c ON c.empresa_id = p.empresa_id AND c.id = p.conversa_id
            WHERE p.empresa_id = $1 AND p.estado = 'esperando'
            ORDER BY p.criada_em, p.id
            LIMIT $2`,
          [empresaId, max],
        );
        return rows;
      });
      return linhas.map(
        (l): PerguntaPendente => ({
          id: l.id,
          pergunta: decifrarPergunta(cifrador, l.pergunta) ?? INDISPONIVEL,
          criadaEm: l.criada_em,
          janelaAberta: l.janela_aberta,
          teste: l.teste,
        }),
      );
    },

    async perguntasDoTelefone(ctx) {
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return [];
      }
      const valores = await naEmpresa(ctx.empresaId, async (tx) => {
        const conversaId = await conversaDoContexto(tx, ctx);
        if (conversaId === null) {
          return [];
        }
        const { rows } = await tx.query<{ pergunta: Buffer }>(
          `SELECT pergunta FROM public.perguntas_ao_dono
            WHERE empresa_id = $1 AND telefone_indice = $2 AND estado = 'esperando'
            ORDER BY criada_em, id`,
          [ctx.empresaId, ctx.telefoneIndice],
        );
        return rows.map((r) => r.pergunta);
      });
      return decifradasOuDeFora(cifrador, valores);
    },

    async respostasAtivas(empresaId) {
      const { rows } = await naEmpresa(empresaId, (tx) =>
        tx.query<{ id: string; pergunta: string; texto: string }>(
          `SELECT id, pergunta, texto FROM public.respostas_guardadas
            WHERE empresa_id = $1 AND ativa
            ORDER BY criada_em, id`,
          [empresaId],
        ),
      );
      return rows.map((r) => ({ id: r.id, pergunta: r.pergunta, texto: r.texto }));
    },

    async novidadesDeRespostas(ctx, desde) {
      const vazio: NovidadesDeRespostas = { respostas: [], entregas: [], dispensadas: [] };
      const cifrador = await cifradorDaEmpresa(ctx.empresaId);
      if (cifrador === null) {
        return vazio;
      }
      const dados = await naEmpresa(ctx.empresaId, async (tx) => {
        const conversaId = await conversaDoContexto(tx, ctx);
        if (conversaId === null) {
          return null;
        }
        const respostas = await tx.query<{
          id: string;
          pergunta: string;
          texto: string;
          ativa: boolean;
        }>(
          `SELECT id, pergunta, texto, ativa FROM public.respostas_guardadas
            WHERE empresa_id = $1
              AND coalesce(alterada_em, criada_em) > $2::timestamptz - make_interval(secs => $3::int)
            ORDER BY coalesce(alterada_em, criada_em), id`,
          [ctx.empresaId, desde, MARGEM_DO_CORTE_SEGUNDOS],
        );
        const entregas = await tx.query<{ seq: number; texto: Buffer; guardou: boolean }>(
          `SELECT p.entregue_seq AS seq, m.texto, p.guardou
             FROM public.perguntas_ao_dono p
             JOIN public.mensagens m
               ON m.empresa_id = p.empresa_id AND m.conversa_id = p.entregue_conversa_id
              AND m.seq = p.entregue_seq
            WHERE p.empresa_id = $1 AND p.estado = 'respondida'
              AND p.entregue_conversa_id = $2
              AND p.decidida_em > $3::timestamptz - make_interval(secs => $4::int)
            ORDER BY p.entregue_seq`,
          [ctx.empresaId, conversaId, desde, MARGEM_DO_CORTE_SEGUNDOS],
        );
        const dispensadas = await tx.query<{ pergunta: Buffer }>(
          `SELECT p.pergunta FROM public.perguntas_ao_dono p
            WHERE p.empresa_id = $1 AND p.telefone_indice = $2 AND p.estado = 'dispensada'
              AND p.decidida_em > $3::timestamptz - make_interval(secs => $4::int)
            ORDER BY p.decidida_em, p.id`,
          [ctx.empresaId, ctx.telefoneIndice, desde, MARGEM_DO_CORTE_SEGUNDOS],
        );
        return {
          respostas: respostas.rows,
          entregas: entregas.rows,
          dispensadas: dispensadas.rows,
        };
      });
      if (dados === null) {
        return vazio;
      }
      const entregas: { seq: number; texto: string; guardou: boolean }[] = [];
      for (const e of dados.entregas) {
        try {
          entregas.push({
            seq: e.seq,
            texto: cifrador.decifrar("mensagens.texto", e.texto),
            guardou: e.guardou,
          });
        } catch {
          // Mensagem que não decifra fica de fora.
        }
      }
      return {
        respostas: dados.respostas.map((r) => ({
          id: r.id,
          pergunta: r.pergunta,
          texto: r.texto,
          ativa: r.ativa,
        })),
        entregas,
        dispensadas: decifradasOuDeFora(
          cifrador,
          dados.dispensadas.map((d) => d.pergunta),
        ),
      };
    },

    async entregasDaConversa(ctx) {
      return naEmpresa(ctx.empresaId, async (tx) => {
        const conversaId = await conversaDoContexto(tx, ctx);
        if (conversaId === null) {
          return [];
        }
        const { rows } = await tx.query<{ seq: number }>(
          `SELECT entregue_seq AS seq FROM public.perguntas_ao_dono
            WHERE empresa_id = $1 AND entregue_conversa_id = $2
            ORDER BY entregue_seq`,
          [ctx.empresaId, conversaId],
        );
        return rows.map((r) => r.seq);
      });
    },

    async responderPeloPainel(p) {
      const conta = exigirPessoa(p.conta);
      // Forma (o preço e o contato já foram conferidos pela rota, com `conferirResposta`).
      const perguntaId = lerUuid(p.perguntaId);
      const texto = lerTextoDaResposta(p.texto);
      if (perguntaId === null || texto === null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      let item: ItemResposta | null = null;
      if (p.modo === "guardar") {
        const guardada = lerPerguntaDaResposta(p.perguntaGuardada);
        if (guardada === null) {
          return { ok: false, motivo: "dado_invalido" };
        }
        const depois = { pergunta: guardada, texto };
        let candidato: ItemMudanca;
        if (p.substitui === null) {
          candidato = { alvo: "resposta", id: randomUUID(), nome: guardada, antes: null, depois };
        } else {
          const idTroca = lerUuid(p.substitui.id);
          if (idTroca === null) {
            return { ok: false, motivo: "dado_invalido" };
          }
          candidato = {
            alvo: "resposta",
            id: idTroca,
            nome: guardada,
            antes: p.substitui.antes,
            depois,
          };
        }
        const itens = lerItens([candidato]);
        if (itens === null || !tipoAceitaItens("guardar_resposta", itens)) {
          return { ok: false, motivo: "dado_invalido" };
        }
        const unico = itens[0];
        if (unico?.alvo !== "resposta") {
          return { ok: false, motivo: "dado_invalido" };
        }
        item = unico;
      } else if (p.modo !== "so_desta_vez" || p.substitui !== null) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const respostaId = item === null ? null : item.id;

      const cifrador = await cifradorDaEmpresa(p.empresaId);
      if (cifrador === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return naEmpresa(
        p.empresaId,
        async (tx): Promise<ResultadoResponder> => {
          if (item !== null) {
            await travarMudancasDaEmpresa(tx, p.empresaId);
          }
          // A pergunta original é imutável: lida sem trava, só para ver se ainda é esperada e para
          // citá-la na mensagem.
          const { rows } = await tx.query<{ estado: string; pergunta: Buffer }>(
            `SELECT estado, pergunta FROM public.perguntas_ao_dono
              WHERE empresa_id = $1 AND id = $2`,
            [p.empresaId, perguntaId],
          );
          const original = rows[0];
          if (original === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          if (original.estado !== "esperando") {
            return { ok: false, motivo: "ja_decidido" };
          }
          const textoAoCliente = textoParaCliente(
            decifrarOriginal(cifrador, original.pergunta),
            texto,
          );
          await tx.query("SAVEPOINT resposta_pergunta");
          if (item !== null) {
            const gravada = await aplicarItemResposta(tx, p.empresaId, item, conta);
            if (!gravada.ok) {
              // `aplicarItemResposta` já desfez a sua parte; nada mais foi gravado.
              return { ok: false, motivo: gravada.motivo };
            }
          }
          const decidida = await decidirPergunta(tx, {
            empresaId: p.empresaId,
            cifrador,
            perguntaId,
            textoAoCliente,
            respostaId,
            enviar: true,
            conta,
          });
          if (!decidida.ok) {
            await tx.query("ROLLBACK TO SAVEPOINT resposta_pergunta");
            return { ok: false, motivo: decidida.motivo };
          }
          return { ok: true, entregue: decidida.entregue, respostaId };
        },
        conta,
      );
    },

    async mudarPeloPainel(p) {
      const conta = exigirPessoa(p.conta);
      const itens = lerItens([p.item]);
      if (itens === null || !tipoAceitaItens("mudar_resposta", itens)) {
        return { ok: false, motivo: "dado_invalido" };
      }
      const unico = itens[0];
      if (unico?.alvo !== "resposta") {
        return { ok: false, motivo: "dado_invalido" };
      }
      return naEmpresa(
        p.empresaId,
        async (tx): Promise<ResultadoMudar> => {
          await travarMudancasDaEmpresa(tx, p.empresaId);
          const gravada = await aplicarItemResposta(tx, p.empresaId, unico, conta);
          return gravada.ok ? { ok: true } : { ok: false, motivo: gravada.motivo };
        },
        conta,
      );
    },

    async dispensarPergunta(empresaId, perguntaBruta, contaBruta) {
      const conta = exigirPessoa(contaBruta);
      const perguntaId = lerUuid(perguntaBruta);
      if (perguntaId === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return naEmpresa(
        empresaId,
        async (tx): Promise<ResultadoDispensar> => {
          const { rows } = await tx.query<{ estado: string }>(
            `SELECT estado FROM public.perguntas_ao_dono
              WHERE empresa_id = $1 AND id = $2
                FOR UPDATE`,
            [empresaId, perguntaId],
          );
          const pergunta = rows[0];
          if (pergunta === undefined) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          if (pergunta.estado !== "esperando") {
            return { ok: false, motivo: "ja_decidido" };
          }
          // Dispensar não manda nada ao cliente.
          await tx.query(
            `UPDATE public.perguntas_ao_dono
                SET estado = 'dispensada', decidida_por = $3
              WHERE empresa_id = $1 AND id = $2 AND estado = 'esperando'`,
            [empresaId, perguntaId, conta],
          );
          return { ok: true };
        },
        conta,
      );
    },

    async todasAsRespostas(empresaId) {
      const { respostas, usadas } = await naEmpresa(empresaId, async (tx) => {
        const linhas = await tx.query<{
          id: string;
          pergunta: string;
          texto: string;
          ativa: boolean;
        }>(
          `SELECT id, pergunta, texto, ativa FROM public.respostas_guardadas
            WHERE empresa_id = $1
            ORDER BY ativa DESC, criada_em, id`,
          [empresaId],
        );
        const soma = await tx.query<{ usadas: number }>(
          "SELECT app.tamanho_das_respostas() AS usadas",
        );
        return { respostas: linhas.rows, usadas: soma.rows[0]?.usadas ?? 0 };
      });
      return {
        respostas: respostas.map((r) => ({
          id: r.id,
          pergunta: r.pergunta,
          texto: r.texto,
          ativa: r.ativa,
        })),
        usadas,
      };
    },

    async respostaPorId(empresaId, id) {
      const uuid = lerUuid(id);
      if (uuid === null) {
        return null;
      }
      const { rows } = await naEmpresa(empresaId, (tx) =>
        tx.query<{ id: string; pergunta: string; texto: string; ativa: boolean }>(
          `SELECT id, pergunta, texto, ativa FROM public.respostas_guardadas
            WHERE empresa_id = $1 AND id = $2`,
          [empresaId, uuid],
        ),
      );
      const r = rows[0];
      return r === undefined
        ? null
        : { id: r.id, pergunta: r.pergunta, texto: r.texto, ativa: r.ativa };
    },

    async perguntaPorId(empresaId, id) {
      const uuid = lerUuid(id);
      if (uuid === null) {
        return null;
      }
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return null;
      }
      const linha = await naEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          id: string;
          pergunta: Buffer;
          estado: string;
          criada_em: Date;
          janela_aberta: boolean;
          teste: boolean;
        }>(
          `SELECT p.id, p.pergunta, p.estado, p.criada_em,
                  ${JANELA_ABERTA_SQL} AS janela_aberta,
                  c.teste
             FROM public.perguntas_ao_dono p
             JOIN public.conversas c ON c.empresa_id = p.empresa_id AND c.id = p.conversa_id
            WHERE p.empresa_id = $1 AND p.id = $2`,
          [empresaId, uuid],
        );
        return rows[0];
      });
      if (linha === undefined) {
        return null;
      }
      const texto = decifrarPergunta(cifrador, linha.pergunta);
      return {
        id: linha.id,
        pergunta: texto ?? INDISPONIVEL,
        legivel: texto !== null,
        estado: linha.estado,
        criadaEm: linha.criada_em,
        janelaAberta: linha.janela_aberta,
        teste: linha.teste,
      };
    },

    async contarPerguntas(empresaId) {
      const { rows } = await naEmpresa(empresaId, (tx) =>
        tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM public.perguntas_ao_dono
            WHERE empresa_id = $1 AND estado = 'esperando'`,
          [empresaId],
        ),
      );
      return rows[0]?.n ?? 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Atalhos para as rotas e para o painel (o mesmo molde de `secretaria-painel.ts`)
// ---------------------------------------------------------------------------------------------

const padrao = (): Respostas =>
  criarRespostas({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

export const perguntasEsperando: Respostas["perguntasEsperando"] = (empresaId, limite) =>
  padrao().perguntasEsperando(empresaId, limite);
export const respostasAtivas: Respostas["respostasAtivas"] = (empresaId) =>
  padrao().respostasAtivas(empresaId);
export const responderPeloPainel: Respostas["responderPeloPainel"] = (p) =>
  padrao().responderPeloPainel(p);
export const mudarPeloPainel: Respostas["mudarPeloPainel"] = (p) => padrao().mudarPeloPainel(p);
export const dispensarPergunta: Respostas["dispensarPergunta"] = (empresaId, perguntaId, conta) =>
  padrao().dispensarPergunta(empresaId, perguntaId, conta);
export const todasAsRespostas: Respostas["todasAsRespostas"] = (empresaId) =>
  padrao().todasAsRespostas(empresaId);
export const respostaPorId: Respostas["respostaPorId"] = (empresaId, id) =>
  padrao().respostaPorId(empresaId, id);
export const perguntaPorId: Respostas["perguntaPorId"] = (empresaId, id) =>
  padrao().perguntaPorId(empresaId, id);
export const contarPerguntas: Respostas["contarPerguntas"] = (empresaId) =>
  padrao().contarPerguntas(empresaId);
