// Mudar por mensagem (fatia 2.1c-1, PR A): aplicar, desfazer e ler o histórico das mudanças de
// configuração que o dono pede pelo WhatsApp ou pelo painel. Roda sobre `comEmpresa` (RLS por
// empresa). Nenhum log, nenhum `SELECT *`, nenhum `.message` de erro do banco: só `code` e
// `constraint`. Regra de ordem das travas e da conferência: briefing 3.3.
//
// Fatia 2.1c-2 PR B, etapa 2: profissionais, perguntas, equipe e ligar/desligar a secretária; o
// e-mail único da entrevista (`aviso_na_ligacao`); leitura tolerante (`legivel`). A trava 7306 e os
// efeitos de ligar vêm de `ligacao-comum.ts`, que o painel também usa.

import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { minimoCompleto } from "../dominio/ligar-secretaria.ts";
import {
  AUTOR_SEM_DONO,
  type CamposServico,
  descreverItens,
  type ItemMudanca,
  inverterItens,
  type LinhaDaMudanca,
  lerItens,
  mexeEmDinheiro,
  resumoDoDesfazer,
  type ServicoDoProfissional,
  TIPOS_MUDANCA,
  type TipoMudanca,
  tipoAceitaItens,
} from "../dominio/mudancas.ts";
import { podeCobrarAoReservar, type TipoPreco } from "../dominio/orcamentos.ts";
import type { TextoDaResposta } from "../dominio/respostas.ts";
import { lerUuid } from "../dominio/uuid.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";
import {
  efeitosDeLigar,
  ehMinimoRecusado,
  lerMinimo,
  travarMudancasDaEmpresa,
} from "./ligacao-comum.ts";

/** Itens de uma mudança, o resumo (caracteres) e os textos de erro: mesmo teto do Modo Dono. */
const RESUMO_MUDANCA_MAX = 4000;
export const MUDANCAS_POR_PAGINA = 50;

export type CodigoErroMudancas = "dado_invalido" | "erro_interno";

export class ErroMudancas extends Error {
  readonly codigo: CodigoErroMudancas;
  constructor(codigo: CodigoErroMudancas, opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroMudancas";
    this.codigo = codigo;
  }
}

export interface OpcoesMudancasConfig {
  readonly comEmpresa: ComEmpresa;
}

export interface MudancasConfig {
  aplicar(
    tx: Transacao,
    p: {
      readonly empresaId: EmpresaId;
      readonly contaId: ContaId;
      readonly acaoId: string;
      readonly tipo: TipoMudanca;
      readonly itens: readonly ItemMudanca[];
      readonly resumo: string;
      /** Ausente, não confere (só o Modo Dono manda). Lista: os serviços que o resumo avisou. */
      readonly cobrancasAvisadas?: readonly string[];
    },
  ): Promise<ResultadoAplicar>;
  desfazer(empresaId: EmpresaId, contaId: ContaId, mudancaId: string): Promise<ResultadoDesfazer>;
  listar(empresaId: EmpresaId, cursor?: CursorDeMudancas): Promise<PaginaDeMudancas>;
  ler(empresaId: EmpresaId, mudancaId: string): Promise<MudancaDetalhada | null>;
}

export type ResultadoAplicar =
  | { readonly ok: true; readonly mudancaId: string; readonly avisos: number }
  | {
      readonly ok: false;
      readonly motivo:
        | "ja_alterado"
        | "nao_encontrado"
        | "nome_repetido"
        | "dado_invalido"
        | "minimo_incompleto"
        | "lista_cheia";
    };

export type ResultadoDesfazer =
  | { readonly ok: true; readonly mudancaId: string }
  | { readonly ok: false; readonly motivo: "ja_alterado"; readonly atual: LinhaDaMudanca[] }
  | {
      readonly ok: false;
      readonly motivo:
        | "ja_desfeita"
        | "nao_e_mudanca"
        | "nome_repetido"
        | "nao_encontrado"
        | "preco_zerado"
        | "minimo_incompleto"
        | "tem_agendamento"
        | "versao_nova"
        | "lista_cheia";
    };

export interface CursorDeMudancas {
  readonly criadoEm: Date;
  readonly id: string;
}

export interface MudancaDetalhada {
  readonly id: string;
  readonly origem: "modo_dono" | "desfazer";
  readonly tipo: TipoMudanca;
  readonly contaId: string;
  readonly autorNome: string;
  readonly dinheiro: boolean;
  readonly resumo: string;
  readonly criadoEm: Date;
  readonly itens: ItemMudanca[];
  readonly linhas: LinhaDaMudanca[];
  /** A mudança que esta desfaz (só no desfazer). */
  readonly desfazId: string | null;
  /** Quem desfez esta mudança e quando, ou `null`. */
  readonly desfeita: { readonly id: string; readonly em: Date } | null;
  /** `false` se o tipo ou os itens não são de uma versão que esta leitura conhece (sem itens nem linhas). */
  readonly legivel: boolean;
  /** O aviso de dinheiro desta mudança foi para o e-mail da primeira ligação (não saiu agora). */
  readonly avisoNaLigacao: boolean;
}

export interface PaginaDeMudancas {
  readonly mudancas: MudancaDetalhada[];
  readonly proximo: CursorDeMudancas | null;
}

/** Motivos da conferência (interna): `divergencias` só vem com `ja_alterado`. */
type MotivoDaConferencia =
  | "ja_alterado"
  | "nao_encontrado"
  | "nome_repetido"
  | "dado_invalido"
  | "preco_zerado"
  | "minimo_incompleto"
  | "tem_agendamento"
  | "lista_cheia";

type Conferencia =
  | {
      readonly ok: false;
      readonly motivo: MotivoDaConferencia;
      readonly divergencias: readonly ItemMudanca[];
    }
  /** Os itens EFETIVOS: os da chamada, com o desligamento da cobrança que o sistema acrescentou. */
  | {
      readonly ok: true;
      readonly itens: readonly ItemMudanca[];
      readonly avisosLigada: number;
    };

type LinhaServico = {
  id: string;
  nome: string;
  duracao_min: number;
  preco_centavos: number;
  tipo_preco: TipoPreco;
  ativo: boolean;
  desconto_maximo_pct: number | null;
  perguntas_orcamento: string[];
  cobrar_online: boolean;
};
type LinhaProfissional = { id: string; ativo: boolean };
type LinhaRegras = { desconto_maximo_pct: number; limite_dono_centavos: number | null };
type LinhaSecretaria = {
  nome_atendente: string | null;
  tom: string;
  informar_precos: boolean;
  informacoes_negocio: string | null;
  ligada: boolean;
  primeira_ligacao_em: Date | null;
};
type LinhaMudanca = {
  id: string;
  origem: "modo_dono" | "desfazer";
  tipo: TipoMudanca;
  conta_id: string;
  autor_nome: string;
  dinheiro: boolean;
  resumo: string;
  criado_em: Date;
  itens: unknown;
  desfaz_id: string | null;
  desfeita_id: string | null;
  desfeita_em: Date | null;
  aviso_na_ligacao: boolean;
};

/** Campo do serviço (como está em `ItemMudanca`) e a coluna de `servicos`. */
const COLUNA_DO_CAMPO = {
  nome: "nome",
  duracaoMin: "duracao_min",
  precoCentavos: "preco_centavos",
  tipoPreco: "tipo_preco",
  ativo: "ativo",
  descontoMaximoPct: "desconto_maximo_pct",
  cobrarOnline: "cobrar_online",
} as const;

const NOME_DA_TRAVA_DO_SERVICO = "servicos_empresa_nome_idx";
const NOME_DA_TRAVA_DO_PROFISSIONAL = "profissionais_empresa_nome_idx";

/** Os campos de um registro que o item mexe (só os que estão em `antes`). */
function escolher(
  obj: Record<string, unknown>,
  chaves: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(chaves.map((k) => [k, obj[k]]));
}

function mesmoValor(a: unknown, b: unknown): boolean {
  return a === b;
}

function mesmosIntervalos(
  a: readonly { inicio: string; fim: string }[],
  b: readonly { inicio: string; fim: string }[],
): boolean {
  return (
    a.length === b.length && a.every((x, i) => x.inicio === b[i]?.inicio && x.fim === b[i]?.fim)
  );
}

/** Os dois conjuntos têm os mesmos ids (a ordem não conta). */
function mesmoConjunto(a: readonly string[], b: readonly string[]): boolean {
  const dois = new Set(b);
  return new Set(a).size === dois.size && a.every((x) => dois.has(x));
}

function listaIgual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function semRepetir(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function ehErroDeBanco(e: unknown, codigo: string, constraint?: string): boolean {
  const x = e as { code?: unknown; constraint?: unknown } | null;
  return (
    x !== null &&
    typeof x === "object" &&
    x.code === codigo &&
    (constraint === undefined || x.constraint === constraint)
  );
}

function ehTipoDeMudanca(tipo: string): tipo is TipoMudanca {
  return (TIPOS_MUDANCA as readonly string[]).includes(tipo);
}

export type ItemResposta = Extract<ItemMudanca, { alvo: "resposta" }>;

/**
 * `ja_alterado` traz a divergência (o que o banco tem agora) quando há; `criar` com id que já existe
 * não tem divergência para mostrar (`null`).
 */
export type ResultadoItemResposta =
  | { readonly ok: true }
  | { readonly ok: false; readonly motivo: "lista_cheia" | "nao_encontrado" }
  | {
      readonly ok: false;
      readonly motivo: "ja_alterado";
      readonly divergencia: ItemResposta | null;
    };

/**
 * Uma resposta guardada, gravada dentro da transação de quem chama (que já segura a trava 7306).
 * Criar: o id não pode existir. Trocar: a resposta tem de estar ativa e com a pergunta e o texto
 * iguais aos de `antes`. Desativar ou reativar: `ativa` tem de ser igual a `antes.ativa`. Em todos, a
 * gravação põe `alterada_por` (criar põe `criada_por`). O teto de 4.000 letras (o gatilho do banco,
 * `respostas_guardadas_teto`) vira `lista_cheia`. Toda recusa volta ao SAVEPOINT e nada fica gravado.
 */
export async function aplicarItemResposta(
  tx: Transacao,
  empresaId: EmpresaId,
  item: ItemResposta,
  contaId: ContaId,
): Promise<ResultadoItemResposta> {
  await tx.query("SAVEPOINT resposta_item");
  const recusar = async (
    r: Exclude<ResultadoItemResposta, { readonly ok: true }>,
  ): Promise<ResultadoItemResposta> => {
    await tx.query("ROLLBACK TO SAVEPOINT resposta_item");
    return r;
  };
  try {
    if (item.antes === null) {
      const depois = item.depois as TextoDaResposta;
      const existe = await tx.query("SELECT 1 FROM public.respostas_guardadas WHERE id = $1", [
        item.id,
      ]);
      if (existe.rows.length > 0) {
        return await recusar({ ok: false, motivo: "ja_alterado", divergencia: null });
      }
      await tx.query(
        `INSERT INTO public.respostas_guardadas (id, empresa_id, pergunta, texto, criada_por)
         VALUES ($1, $2, $3, $4, $5)`,
        [item.id, empresaId, depois.pergunta, depois.texto, contaId],
      );
    } else {
      const r = await tx.query<{ pergunta: string; texto: string; ativa: boolean }>(
        `SELECT pergunta, texto, ativa FROM public.respostas_guardadas
          WHERE id = $1 FOR NO KEY UPDATE`,
        [item.id],
      );
      const linha = r.rows[0];
      if (!linha) {
        return await recusar({ ok: false, motivo: "nao_encontrado" });
      }
      if ("ativa" in item.antes) {
        const ativaAntes = item.antes.ativa;
        const ativaDepois = (item.depois as { readonly ativa: boolean }).ativa;
        if (linha.ativa !== ativaAntes) {
          return await recusar({
            ok: false,
            motivo: "ja_alterado",
            divergencia: {
              alvo: "resposta",
              id: item.id,
              nome: item.nome,
              antes: { ativa: ativaAntes },
              depois: { ativa: linha.ativa },
            },
          });
        }
        await tx.query(
          "UPDATE public.respostas_guardadas SET ativa = $2, alterada_por = $3 WHERE id = $1",
          [item.id, ativaDepois, contaId],
        );
      } else {
        const antes = item.antes as TextoDaResposta;
        const depois = item.depois as TextoDaResposta;
        // Trocar uma resposta desativada deixaria o dono achando que ela vale: recusa.
        if (!linha.ativa) {
          return await recusar({
            ok: false,
            motivo: "ja_alterado",
            divergencia: {
              alvo: "resposta",
              id: item.id,
              nome: item.nome,
              antes: { ativa: true },
              depois: { ativa: false },
            },
          });
        }
        if (linha.pergunta !== antes.pergunta || linha.texto !== antes.texto) {
          return await recusar({
            ok: false,
            motivo: "ja_alterado",
            divergencia: {
              alvo: "resposta",
              id: item.id,
              nome: item.nome,
              antes,
              depois: { pergunta: linha.pergunta, texto: linha.texto },
            },
          });
        }
        await tx.query(
          "UPDATE public.respostas_guardadas SET pergunta = $2, texto = $3, alterada_por = $4 WHERE id = $1",
          [item.id, depois.pergunta, depois.texto, contaId],
        );
      }
    }
    await tx.query("RELEASE SAVEPOINT resposta_item");
    return { ok: true };
  } catch (e) {
    if (ehErroDeBanco(e, "23514", "respostas_guardadas_teto")) {
      return await recusar({ ok: false, motivo: "lista_cheia" });
    }
    throw e;
  }
}

/** A empresa existe? Leitura simples, sem trava (empresa inexistente: `nao_encontrado`). */
async function empresaExiste(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const r = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1", [empresaId]);
  return r.rows.length === 1;
}

/**
 * A linha da empresa (D14): `FOR NO KEY UPDATE`, e só quando há item de horário ou de
 * endereço, por último entre as travas. Sem linha: `false`.
 */
async function travarLinhaDaEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const r = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1 FOR NO KEY UPDATE", [
    empresaId,
  ]);
  return r.rows.length === 1;
}

/**
 * D20 (e D15 de `aplicar`, a mesma condição, uma função só): o item deixa o serviço a R$ 0,00 numa
 * forma de cobrança que não é `sob_orcamento`? O resultado é o item sobre a linha do banco, já
 * travada e conferida. Item sem preço nem forma não conta; serviço criado não entra aqui.
 */
function deixaPrecoZero(item: ItemMudanca, servicos: ReadonlyMap<string, LinhaServico>): boolean {
  if (item.alvo !== "servico" || item.antes === null) {
    return false;
  }
  const depois = item.depois as CamposServico;
  if (!("precoCentavos" in depois) && !("tipoPreco" in depois)) {
    return false;
  }
  const linha = servicos.get(item.id);
  if (!linha) {
    return false;
  }
  const precoFinal = depois.precoCentavos ?? linha.preco_centavos;
  const formaFinal = depois.tipoPreco ?? linha.tipo_preco;
  return precoFinal === 0 && formaFinal !== "sob_orcamento";
}

/** Serviços (id e nome, ativo) pelos ids, numa consulta só, sem trava (conferência de serviço novo na lista). */
async function servicosPorId(
  tx: Transacao,
  ids: readonly string[],
): Promise<Map<string, { nome: string; ativo: boolean }>> {
  const mapa = new Map<string, { nome: string; ativo: boolean }>();
  if (ids.length === 0) {
    return mapa;
  }
  const r = await tx.query<{ id: string; nome: string; ativo: boolean }>(
    "SELECT id, nome, ativo FROM public.servicos WHERE id = ANY($1::uuid[])",
    [ids],
  );
  for (const linha of r.rows) {
    mapa.set(linha.id, { nome: linha.nome, ativo: linha.ativo });
  }
  return mapa;
}

/** Os vínculos atuais dos profissionais (só depois de travados), com o nome de cada serviço. */
async function vinculosDos(
  tx: Transacao,
  ids: readonly string[],
): Promise<Map<string, ServicoDoProfissional[]>> {
  const mapa = new Map<string, ServicoDoProfissional[]>();
  for (const id of ids) {
    mapa.set(id, []);
  }
  if (ids.length === 0) {
    return mapa;
  }
  const r = await tx.query<{ profissional_id: string; servico_id: string; nome: string }>(
    `SELECT ps.profissional_id, ps.servico_id, s.nome
       FROM public.profissionais_servicos ps
       JOIN public.servicos s ON s.id = ps.servico_id
      WHERE ps.profissional_id = ANY($1::uuid[])
      ORDER BY lower(s.nome), s.id`,
    [ids],
  );
  for (const linha of r.rows) {
    mapa.get(linha.profissional_id)?.push({ id: linha.servico_id, nome: linha.nome });
  }
  return mapa;
}

/** Os serviços que um item de profissional põe na lista (criado, ou vínculos depois). */
function servicosDepois(item: ItemMudanca): readonly ServicoDoProfissional[] {
  if (item.alvo !== "profissional" || !("servicos" in item.depois)) {
    return [];
  }
  return item.depois.servicos;
}

/** Os serviços que um item de profissional acrescenta à lista (todos, se é criado). */
function servicosAcrescentados(item: ItemMudanca): readonly ServicoDoProfissional[] {
  if (item.alvo !== "profissional") {
    return [];
  }
  const novos = servicosDepois(item);
  if (item.antes === null || !("servicos" in item.antes)) {
    return novos;
  }
  const antigos = new Set(item.antes.servicos.map((s) => s.id));
  return novos.filter((s) => !antigos.has(s.id));
}

/**
 * Um serviço acrescentado à lista de um profissional: não existe (`nao_encontrado`) ou, ao aplicar,
 * está desativado (`ja_alterado`). No desfazer, o desativado não impede.
 */
function motivoDoServicoAcrescentado(
  ids: readonly string[],
  servicos: ReadonlyMap<string, { nome: string; ativo: boolean }>,
  aplicando: boolean,
): MotivoDaConferencia | null {
  if (ids.some((id) => !servicos.has(id))) {
    return "nao_encontrado";
  }
  if (aplicando && ids.some((id) => servicos.get(id)?.ativo === false)) {
    return "ja_alterado";
  }
  return null;
}

/**
 * Entrevista em andamento e secretária nunca ligada: o e-mail de dinheiro desta mudança fica para a
 * primeira ligação (um e-mail só, com o preço final). Uma consulta, na transação, depois da gravação
 * e sob a trava 7306. Sem linha de `secretaria_config` conta como nunca ligada.
 */
async function entrevistaSemLigar(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const r = await tx.query<{ n: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM public.entrevista_config
                     WHERE empresa_id = $1 AND situacao = 'em_andamento')
            AND NOT COALESCE(
              (SELECT c.primeira_ligacao_em IS NOT NULL
                 FROM public.secretaria_config c WHERE c.empresa_id = $1),
              false) AS n`,
    [empresaId],
  );
  return r.rows[0]?.n === true;
}

/**
 * Cobrança na reserva (etapa 3 da B1): o item tira o serviço do preço fixo acima de zero (preço ou
 * forma) e a cobrança está ligada na linha travada. Acrescenta o desligamento ao item (antes
 * ligada, depois desligada), para o histórico, o e-mail e o desfazer mostrarem a linha a mais.
 * O item que já traz `cobrarOnline` (vindo do desfazer) fica como está; a conferência já passou.
 */
function acrescentarDesligamentoDaCobranca(
  itens: readonly ItemMudanca[],
  servicos: ReadonlyMap<string, LinhaServico>,
): ItemMudanca[] {
  return itens.map((item): ItemMudanca => {
    if (item.alvo !== "servico" || item.antes === null) {
      return item;
    }
    const antes = item.antes as CamposServico;
    const depois = item.depois as CamposServico;
    if (!("precoCentavos" in depois) && !("tipoPreco" in depois)) {
      return item;
    }
    if ("cobrarOnline" in antes || "cobrarOnline" in depois) {
      return item;
    }
    const linha = servicos.get(item.id);
    if (!linha?.cobrar_online) {
      return item;
    }
    const precoFinal = depois.precoCentavos ?? linha.preco_centavos;
    const formaFinal = depois.tipoPreco ?? linha.tipo_preco;
    if (podeCobrarAoReservar(formaFinal, precoFinal)) {
      return item;
    }
    return {
      ...item,
      antes: { ...antes, cobrarOnline: true },
      depois: { ...depois, cobrarOnline: false },
    } as ItemMudanca;
  });
}

/**
 * Os serviços em que o desligamento da cobrança entrou agora: o item efetivo traz `cobrarOnline` e a
 * entrada não trazia. Os itens saem na mesma ordem, por isso o índice liga um ao outro.
 */
function desligadosAgora(
  itens: readonly ItemMudanca[],
  efetivos: readonly ItemMudanca[],
): string[] {
  return efetivos.flatMap((item, i) => {
    const entrada = itens[i];
    if (item.alvo !== "servico" || entrada?.alvo !== "servico") {
      return [];
    }
    const jaTinha = "cobrarOnline" in (entrada.depois as CamposServico);
    return !jaTinha && "cobrarOnline" in (item.depois as CamposServico) ? [item.id] : [];
  });
}

/**
 * A rotina de 3.3 sobre uma lista de itens (ordem de D14, estendida): empresa existe (leitura
 * simples), trava 1 (7306), SAVEPOINT, serviços por id (com as perguntas), profissionais por id e os
 * vínculos deles, regras e secretária, equipe, linha da empresa (só com horário ou endereço),
 * conferência, D20, mínimo da secretária, gravação e efeitos de ligar. Divergência, nome repetido,
 * preço zero ou mínimo: `ROLLBACK TO SAVEPOINT` e nada gravado. `aplicando` escolhe o motivo do D20
 * (`dado_invalido` em `aplicar`, `preco_zerado` no desfazer) e o que o desfazer deixa passar.
 */
async function conferirEGravar(
  tx: Transacao,
  empresaId: EmpresaId,
  atorId: ContaId,
  itens: readonly ItemMudanca[],
  aplicando: boolean,
  cobrancasAvisadas?: readonly string[],
): Promise<Conferencia> {
  if (!(await empresaExiste(tx, empresaId))) {
    return { ok: false, motivo: "nao_encontrado", divergencias: [] };
  }
  await travarMudancasDaEmpresa(tx, empresaId);
  await tx.query("SAVEPOINT mudancas_itens");
  const recusar = async (
    motivo: MotivoDaConferencia,
    divergencias: readonly ItemMudanca[] = [],
  ): Promise<Conferencia> => {
    await tx.query("ROLLBACK TO SAVEPOINT mudancas_itens");
    return { ok: false, motivo, divergencias };
  };

  try {
    // 1. Serviços: os com `antes` e os das perguntas, numa consulta só, em ordem de id.
    const idsServico = semRepetir([
      ...itens.flatMap((i) => (i.alvo === "servico" && i.antes !== null ? [i.id] : [])),
      ...itens.flatMap((i) => (i.alvo === "servico_perguntas" ? [i.id] : [])),
    ]);
    const servicos = new Map<string, LinhaServico>();
    if (idsServico.length > 0) {
      const r = await tx.query<LinhaServico>(
        `SELECT id, nome, duracao_min, preco_centavos, tipo_preco, ativo, desconto_maximo_pct,
                perguntas_orcamento,
                cobrar_online
           FROM public.servicos WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
        [idsServico],
      );
      for (const linha of r.rows) {
        servicos.set(linha.id, linha);
      }
    }

    // 2. Profissionais com `antes`: uma consulta, depois dos serviços; e só então os vínculos deles.
    const idsProfissional = semRepetir(
      itens.flatMap((i) => (i.alvo === "profissional" && i.antes !== null ? [i.id] : [])),
    );
    const profissionais = new Map<string, LinhaProfissional>();
    if (idsProfissional.length > 0) {
      const r = await tx.query<LinhaProfissional>(
        `SELECT id, ativo FROM public.profissionais
          WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
        [idsProfissional],
      );
      for (const linha of r.rows) {
        profissionais.set(linha.id, linha);
      }
    }
    const idsDeVinculo = semRepetir(
      itens.flatMap((i) =>
        i.alvo === "profissional" && i.antes !== null && "servicos" in i.antes ? [i.id] : [],
      ),
    );
    const vinculos = await vinculosDos(tx, idsDeVinculo);
    const servicosNovos = await servicosPorId(
      tx,
      semRepetir(itens.flatMap((i) => servicosAcrescentados(i).map((s) => s.id))),
    );

    // 3. Regras e secretária: as linhas padrão (se faltam) e depois travadas, se o item as usa.
    const temRegras = itens.some((i) => i.alvo === "regras");
    const temSecretaria = itens.some((i) => i.alvo === "secretaria");
    if (temRegras) {
      await tx.query(
        "INSERT INTO public.regras_orcamento (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
        [empresaId],
      );
    }
    if (temSecretaria) {
      await tx.query(
        "INSERT INTO public.secretaria_config (empresa_id) VALUES ($1) ON CONFLICT (empresa_id) DO NOTHING",
        [empresaId],
      );
    }
    let regras: LinhaRegras | null = null;
    if (temRegras) {
      const r = await tx.query<LinhaRegras>(
        "SELECT desconto_maximo_pct, limite_dono_centavos FROM public.regras_orcamento WHERE empresa_id = $1 FOR NO KEY UPDATE",
        [empresaId],
      );
      regras = r.rows[0] ?? null;
    }
    let secretaria: LinhaSecretaria | null = null;
    if (temSecretaria) {
      const r = await tx.query<LinhaSecretaria>(
        `SELECT nome_atendente, tom, informar_precos, informacoes_negocio, ligada, primeira_ligacao_em
           FROM public.secretaria_config WHERE empresa_id = $1 FOR NO KEY UPDATE`,
        [empresaId],
      );
      secretaria = r.rows[0] ?? null;
    }

    // Conferência: só os campos que a operação grava, comparando valores.
    const divergencias: ItemMudanca[] = [];
    const idsEquipe = itens.flatMap((i) => (i.alvo === "servico_equipe" ? i.depois : []));
    if (idsEquipe.length > 0) {
      const r = await tx.query<{ id: string; ativo: boolean }>(
        "SELECT id, ativo FROM public.profissionais WHERE id = ANY($1::uuid[])",
        [idsEquipe],
      );
      if (new Set(r.rows.map((x) => x.id)).size !== new Set(idsEquipe).size) {
        return await recusar("nao_encontrado");
      }
      // D39: quem saiu da equipe depois do resumo não entra num serviço novo.
      if (r.rows.some((x) => !x.ativo)) {
        return await recusar("ja_alterado");
      }
    }
    // A linha da empresa (D14): por último entre as travas, só com horário ou endereço.
    // Horário e endereço são lidos depois dela.
    if (itens.some((i) => i.alvo === "horario" || i.alvo === "empresa")) {
      if (!(await travarLinhaDaEmpresa(tx, empresaId))) {
        return await recusar("nao_encontrado");
      }
    }
    for (const item of itens) {
      if (item.alvo === "servico" && item.antes === null) {
        const existe = await tx.query("SELECT 1 FROM public.servicos WHERE id = $1", [item.id]);
        if (existe.rows.length > 0) {
          return await recusar("ja_alterado");
        }
        const mesmoNome = await tx.query(
          "SELECT 1 FROM public.servicos WHERE lower(nome) = lower($1)",
          [item.depois.nome],
        );
        if (mesmoNome.rows.length > 0) {
          return await recusar("nome_repetido");
        }
      } else if (item.alvo === "servico" && item.antes !== null) {
        const linha = servicos.get(item.id);
        if (!linha) {
          return await recusar("nao_encontrado");
        }
        const antes = item.antes as Record<string, unknown>;
        const chaves = Object.keys(antes) as Array<keyof typeof COLUNA_DO_CAMPO>;
        const diferem = chaves.filter(
          (k) => !mesmoValor(antes[k], linha[COLUNA_DO_CAMPO[k]] as unknown),
        );
        if (diferem.length > 0) {
          divergencias.push({
            alvo: "servico",
            id: item.id,
            nome: item.nome,
            antes: escolher(antes, diferem) as never,
            depois: Object.fromEntries(diferem.map((k) => [k, linha[COLUNA_DO_CAMPO[k]]])) as never,
          });
        }
      } else if (item.alvo === "servico_perguntas") {
        const linha = servicos.get(item.id);
        if (!linha) {
          return await recusar("nao_encontrado");
        }
        if (!listaIgual(linha.perguntas_orcamento, item.antes)) {
          divergencias.push({
            alvo: "servico_perguntas",
            id: item.id,
            nome: item.nome,
            antes: item.antes,
            depois: [...linha.perguntas_orcamento],
          });
        }
      } else if (item.alvo === "profissional" && item.antes === null) {
        const existe = await tx.query("SELECT 1 FROM public.profissionais WHERE id = $1", [
          item.id,
        ]);
        if (existe.rows.length > 0) {
          return await recusar("ja_alterado");
        }
        const mesmoNome = await tx.query(
          "SELECT 1 FROM public.profissionais WHERE lower(nome) = lower($1)",
          [item.depois.nome],
        );
        if (mesmoNome.rows.length > 0) {
          return await recusar("nome_repetido");
        }
        const motivo = motivoDoServicoAcrescentado(
          servicosAcrescentados(item).map((s) => s.id),
          servicosNovos,
          aplicando,
        );
        if (motivo !== null) {
          return await recusar(motivo);
        }
      } else if (item.alvo === "profissional" && item.antes !== null && "ativo" in item.antes) {
        const prof = profissionais.get(item.id);
        if (!prof) {
          return await recusar("nao_encontrado");
        }
        if (prof.ativo !== item.antes.ativo) {
          divergencias.push({
            alvo: "profissional",
            id: item.id,
            nome: item.nome,
            antes: { ativo: item.antes.ativo },
            depois: { ativo: prof.ativo },
          });
        }
      } else if (item.alvo === "profissional" && item.antes !== null && "servicos" in item.antes) {
        const prof = profissionais.get(item.id);
        if (!prof) {
          return await recusar("nao_encontrado");
        }
        if (aplicando && !prof.ativo) {
          return await recusar("ja_alterado");
        }
        const atuais = vinculos.get(item.id) ?? [];
        if (
          !mesmoConjunto(
            item.antes.servicos.map((s) => s.id),
            atuais.map((s) => s.id),
          )
        ) {
          divergencias.push({
            alvo: "profissional",
            id: item.id,
            nome: item.nome,
            antes: item.antes,
            depois: { servicos: atuais },
          });
        }
        const motivo = motivoDoServicoAcrescentado(
          servicosAcrescentados(item).map((s) => s.id),
          servicosNovos,
          aplicando,
        );
        if (motivo !== null) {
          return await recusar(motivo);
        }
      } else if (item.alvo === "horario") {
        const r = await tx.query<{ inicio: string; fim: string }>(
          `SELECT to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
             FROM public.horarios_funcionamento WHERE dia_semana = $1 ORDER BY inicio`,
          [item.dia],
        );
        if (!mesmosIntervalos(item.antes, r.rows)) {
          divergencias.push({ alvo: "horario", dia: item.dia, antes: item.antes, depois: r.rows });
        }
      } else if (item.alvo === "regras") {
        const linha = regras ?? { desconto_maximo_pct: 0, limite_dono_centavos: null };
        const antes = item.antes as Record<string, unknown>;
        const banco: Record<string, unknown> = {
          descontoMaximoPct: linha.desconto_maximo_pct,
          limiteDonoCentavos: linha.limite_dono_centavos,
        };
        const diferem = Object.keys(antes).filter((k) => !mesmoValor(antes[k], banco[k]));
        if (diferem.length > 0) {
          divergencias.push({
            alvo: "regras",
            antes: escolher(antes, diferem) as never,
            depois: escolher(banco, diferem) as never,
          });
        }
      } else if (item.alvo === "secretaria") {
        const linha: LinhaSecretaria = secretaria ?? {
          nome_atendente: null,
          tom: "informal",
          informar_precos: true,
          informacoes_negocio: null,
          ligada: false,
          primeira_ligacao_em: null,
        };
        const antes = item.antes as Record<string, unknown>;
        const banco: Record<string, unknown> = {
          nomeAtendente: linha.nome_atendente,
          tom: linha.tom,
          informarPrecos: linha.informar_precos,
          informacoesNegocio: linha.informacoes_negocio,
          ligada: linha.ligada,
        };
        const diferem = Object.keys(antes).filter((k) => !mesmoValor(antes[k], banco[k]));
        if (diferem.length > 0) {
          divergencias.push({
            alvo: "secretaria",
            antes: escolher(antes, diferem) as never,
            depois: escolher(banco, diferem) as never,
          });
        }
      } else if (item.alvo === "empresa") {
        const r = await tx.query<{ endereco: string | null }>(
          "SELECT endereco FROM public.empresas WHERE id = $1",
          [empresaId],
        );
        const atual = r.rows[0]?.endereco ?? null;
        if (!mesmoValor(item.antes.endereco, atual)) {
          divergencias.push({
            alvo: "empresa",
            antes: item.antes,
            depois: { endereco: atual },
          });
        }
      }
    }
    if (divergencias.length > 0) {
      return await recusar("ja_alterado", divergencias);
    }
    // D20 (o D15 de `aplicar` é a mesma condição): depois da conferência, nenhum serviço pode ficar
    // a R$ 0,00 numa forma que não seja sob orçamento. `aplicar` recusa com `dado_invalido`; o
    // desfazer, com `preco_zerado`. Divergência tem precedência (já foi recusada acima).
    if (itens.some((item) => deixaPrecoZero(item, servicos))) {
      return await recusar(aplicando ? "dado_invalido" : "preco_zerado");
    }
    // Ligar: o mínimo é relido agora, antes da gravação; o gatilho do banco confere de novo no UPDATE
    // (corrida com o painel vira `minimo_incompleto` no `catch`).
    const ligando = itens.find((i) => i.alvo === "secretaria" && i.depois.ligada === true);
    if (ligando !== undefined && !minimoCompleto(await lerMinimo(tx))) {
      return await recusar("minimo_incompleto");
    }
    // Só se passa de desligada para ligada aqui: a divergência já garantiu que `ligada` estava false.
    const primeiraLigacao = (secretaria?.primeira_ligacao_em ?? null) === null;

    // Cobrança na reserva (etapa 3): depois do D20, o item que tira o preço fixo acima de zero
    // com a cobrança ligada ganha o desligamento. Gravação e retorno usam os itens efetivos.
    const efetivos = acrescentarDesligamentoDaCobranca(itens, servicos);
    // O resumo avisou o desligamento? Se a cobrança foi ligada depois do resumo, o "sim" não desliga
    // em silêncio (R17): `ja_alterado`. Sem a lista (o desfazer), não confere.
    if (cobrancasAvisadas !== undefined) {
      const avisados = new Set(cobrancasAvisadas);
      if (desligadosAgora(itens, efetivos).some((id) => !avisados.has(id))) {
        return await recusar("ja_alterado");
      }
    }

    // Respostas guardadas (PR A): cada item grava pelo seu caminho (o SAVEPOINT é dele); a recusa
    // desta rotina termina tudo, como as outras.
    for (const item of efetivos) {
      if (item.alvo !== "resposta") {
        continue;
      }
      const r = await aplicarItemResposta(tx, empresaId, item, atorId);
      if (!r.ok) {
        return await recusar(
          r.motivo,
          r.motivo === "ja_alterado" && r.divergencia !== null ? [r.divergencia] : [],
        );
      }
    }

    // Gravação: serviços (atualiza e cria), perguntas, equipe, profissionais, horários, regras,
    // secretária, empresa.
    for (const item of efetivos) {
      if (item.alvo !== "servico") {
        continue;
      }
      if (item.antes === null) {
        const novo = item.depois;
        await tx.query(
          `INSERT INTO public.servicos (id, empresa_id, nome, descricao, duracao_min, preco_centavos, tipo_preco)
           VALUES ($1, $2, $3, NULL, $4, $5, $6)`,
          [item.id, empresaId, novo.nome, novo.duracaoMin, novo.precoCentavos, novo.tipoPreco],
        );
      } else {
        const d = item.depois as Record<string, unknown>;
        const mexe = (k: string): boolean => Object.hasOwn(d, k);
        await tx.query(
          `UPDATE public.servicos SET
             nome = CASE WHEN $2::boolean THEN $3::text ELSE nome END,
             duracao_min = CASE WHEN $4::boolean THEN $5::int ELSE duracao_min END,
             preco_centavos = CASE WHEN $6::boolean THEN $7::int ELSE preco_centavos END,
             tipo_preco = CASE WHEN $8::boolean THEN $9::text ELSE tipo_preco END,
             ativo = CASE WHEN $10::boolean THEN $11::boolean ELSE ativo END,
             desconto_maximo_pct = CASE WHEN $12::boolean THEN $13::int ELSE desconto_maximo_pct END,
             cobrar_online = CASE WHEN $14::boolean THEN $15::boolean ELSE cobrar_online END
           WHERE id = $1`,
          [
            item.id,
            mexe("nome"),
            d.nome ?? null,
            mexe("duracaoMin"),
            d.duracaoMin ?? null,
            mexe("precoCentavos"),
            d.precoCentavos ?? null,
            mexe("tipoPreco"),
            d.tipoPreco ?? null,
            mexe("ativo"),
            d.ativo ?? null,
            mexe("descontoMaximoPct"),
            d.descontoMaximoPct ?? null,
            mexe("cobrarOnline"),
            d.cobrarOnline ?? null,
          ],
        );
      }
    }
    for (const item of efetivos) {
      if (item.alvo !== "servico_perguntas") {
        continue;
      }
      await tx.query("UPDATE public.servicos SET perguntas_orcamento = $2::text[] WHERE id = $1", [
        item.id,
        item.depois,
      ]);
    }
    for (const item of efetivos) {
      if (item.alvo !== "servico_equipe") {
        continue;
      }
      for (const profissional of item.depois) {
        await tx.query(
          "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
          [empresaId, profissional, item.id],
        );
      }
    }
    for (const item of efetivos) {
      if (item.alvo !== "profissional") {
        continue;
      }
      if (item.antes === null) {
        await tx.query(
          "INSERT INTO public.profissionais (id, empresa_id, nome) VALUES ($1, $2, $3)",
          [item.id, empresaId, item.depois.nome],
        );
        const novos = item.depois.servicos.map((s) => s.id);
        if (novos.length > 0) {
          await tx.query(
            `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
             SELECT $1, $2, s FROM unnest($3::uuid[]) AS s`,
            [empresaId, item.id, novos],
          );
        }
      } else if ("ativo" in item.antes) {
        const d = item.depois as { ativo: boolean };
        await tx.query("UPDATE public.profissionais SET ativo = $2 WHERE id = $1", [
          item.id,
          d.ativo,
        ]);
      } else if (item.alvo === "profissional" && item.antes !== null && "servicos" in item.antes) {
        // Vínculos: só o que saiu é apagado e só o que entrou é criado (o que ficou não muda de linha).
        const antigos = item.antes.servicos.map((s) => s.id);
        const novos = servicosDepois(item).map((s) => s.id);
        const saiu = antigos.filter((id) => !novos.includes(id));
        const entrou = novos.filter((id) => !antigos.includes(id));
        if (saiu.length > 0) {
          await tx.query(
            `DELETE FROM public.profissionais_servicos
              WHERE empresa_id = $1 AND profissional_id = $2 AND servico_id = ANY($3::uuid[])`,
            [empresaId, item.id, saiu],
          );
        }
        if (entrou.length > 0) {
          await tx.query(
            `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id)
             SELECT $1, $2, s FROM unnest($3::uuid[]) AS s`,
            [empresaId, item.id, entrou],
          );
        }
      }
    }
    for (const item of efetivos) {
      if (item.alvo !== "horario") {
        continue;
      }
      await tx.query(
        "DELETE FROM public.horarios_funcionamento WHERE empresa_id = $1 AND dia_semana = $2",
        [empresaId, item.dia],
      );
      for (const intervalo of item.depois) {
        await tx.query(
          "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, $3, $4)",
          [empresaId, item.dia, intervalo.inicio, intervalo.fim],
        );
      }
    }
    for (const item of efetivos) {
      if (item.alvo === "regras") {
        const d = item.depois as Record<string, unknown>;
        await tx.query(
          `UPDATE public.regras_orcamento SET
             desconto_maximo_pct = CASE WHEN $2::boolean THEN $3::int ELSE desconto_maximo_pct END,
             limite_dono_centavos = CASE WHEN $4::boolean THEN $5::int ELSE limite_dono_centavos END
           WHERE empresa_id = $1`,
          [
            empresaId,
            Object.hasOwn(d, "descontoMaximoPct"),
            d.descontoMaximoPct ?? null,
            Object.hasOwn(d, "limiteDonoCentavos"),
            d.limiteDonoCentavos ?? null,
          ],
        );
      } else if (item.alvo === "secretaria") {
        const d = item.depois as Record<string, unknown>;
        const mexe = (k: string): boolean => Object.hasOwn(d, k);
        await tx.query(
          `UPDATE public.secretaria_config SET
             nome_atendente = CASE WHEN $2::boolean THEN $3::text ELSE nome_atendente END,
             tom = CASE WHEN $4::boolean THEN $5::text ELSE tom END,
             informar_precos = CASE WHEN $6::boolean THEN $7::boolean ELSE informar_precos END,
             informacoes_negocio = CASE WHEN $8::boolean THEN $9::text ELSE informacoes_negocio END,
             ligada = CASE WHEN $10::boolean THEN $11::boolean ELSE ligada END
           WHERE empresa_id = $1`,
          [
            empresaId,
            mexe("nomeAtendente"),
            d.nomeAtendente ?? null,
            mexe("tom"),
            d.tom ?? null,
            mexe("informarPrecos"),
            d.informarPrecos ?? null,
            mexe("informacoesNegocio"),
            d.informacoesNegocio ?? null,
            mexe("ligada"),
            d.ligada ?? null,
          ],
        );
      } else if (item.alvo === "empresa") {
        await tx.query("UPDATE public.empresas SET endereco = $2 WHERE id = $1", [
          empresaId,
          item.depois.endereco,
        ]);
      }
    }
    // Efeitos de ligar (com o conteúdo final da tabela): fila do WhatsApp e, na primeira vez, o aviso.
    let avisosLigada = 0;
    if (ligando !== undefined) {
      avisosLigada = await efeitosDeLigar(tx, {
        empresaId,
        atorId,
        primeira: primeiraLigacao,
      });
    }
    await tx.query("RELEASE SAVEPOINT mudancas_itens");
    return { ok: true, itens: efetivos, avisosLigada };
  } catch (e) {
    if (ehErroDeBanco(e, "23505", NOME_DA_TRAVA_DO_SERVICO)) {
      return await recusar("nome_repetido");
    }
    if (ehErroDeBanco(e, "23505", NOME_DA_TRAVA_DO_PROFISSIONAL)) {
      return await recusar("nome_repetido");
    }
    if (ehErroDeBanco(e, "23503")) {
      return await recusar("nao_encontrado");
    }
    // 23P01 vem do gatilho que recusa desativar profissional com atendimento futuro e do que recusa
    // horários sobrepostos (a conferência não deixa este último chegar aqui).
    if (ehErroDeBanco(e, "23P01")) {
      return await recusar("tem_agendamento");
    }
    if (ehMinimoRecusado(e)) {
      return await recusar("minimo_incompleto");
    }
    throw e;
  }
}

/** Autor da mudança: o nome de quem está na empresa como dono ativo; senão "Axiordos". */
async function autorDe(
  tx: Transacao,
  contaId: ContaId,
): Promise<{ readonly nome: string; readonly donos: readonly ContaId[] }> {
  const r = await tx.query<{ conta_id: string; nome: string }>(
    "SELECT conta_id, nome FROM app.donos_da_empresa()",
  );
  const autor = r.rows.find((x) => x.conta_id === contaId);
  return {
    nome: autor?.nome ?? AUTOR_SEM_DONO,
    donos: r.rows.map((x) => parseContaId(x.conta_id)),
  };
}

/**
 * Leitura tolerante (fatia 2.1c-2, PR B): nunca lança. Tipo fora da lista ou itens que não leem
 * viram `legivel: false`, sem itens nem linhas.
 */
function mudancaDe(linha: LinhaMudanca): MudancaDetalhada {
  const itens = lerItens(linha.itens);
  const legivel = itens !== null && ehTipoDeMudanca(linha.tipo);
  const lidos: ItemMudanca[] = legivel && itens !== null ? itens : [];
  return {
    id: linha.id,
    origem: linha.origem,
    tipo: linha.tipo,
    contaId: linha.conta_id,
    autorNome: linha.autor_nome,
    dinheiro: linha.dinheiro,
    resumo: linha.resumo,
    criadoEm: linha.criado_em,
    itens: lidos,
    linhas: descreverItens(lidos),
    desfazId: linha.desfaz_id,
    desfeita:
      linha.desfeita_id === null || linha.desfeita_em === null
        ? null
        : { id: linha.desfeita_id, em: linha.desfeita_em },
    legivel,
    avisoNaLigacao: linha.aviso_na_ligacao,
  };
}

/** Colunas da mudança com a linha que a desfez (ordem fixa, sem `SELECT *`). */
const SQL_MUDANCA = `
  SELECT m.id, m.origem, m.tipo, m.conta_id, m.autor_nome, m.dinheiro, m.resumo,
         m.criado_em, m.itens, m.desfaz_id, m.aviso_na_ligacao,
         d.id AS desfeita_id, d.criado_em AS desfeita_em
    FROM public.mudancas_config m
    LEFT JOIN public.mudancas_config d ON d.desfaz_id = m.id`;

export function criarMudancasConfig({ comEmpresa }: OpcoesMudancasConfig): MudancasConfig {
  return {
    async aplicar(tx, p) {
      // Passo 1: entrada (sem tocar no banco).
      const itens = lerItens(p.itens);
      const resumo = p.resumo;
      if (
        itens === null ||
        !tipoAceitaItens(p.tipo, itens) ||
        lerUuid(p.acaoId) === null ||
        resumo.length < 1 ||
        [...resumo].length > RESUMO_MUDANCA_MAX
      ) {
        return { ok: false, motivo: "dado_invalido" };
      }
      // Passo 2: a rotina de 3.3 (travas, conferência, gravação, efeitos de ligar).
      const conferido = await conferirEGravar(
        tx,
        p.empresaId,
        p.contaId,
        itens,
        true,
        p.cobrancasAvisadas,
      );
      if (!conferido.ok) {
        if (conferido.motivo === "preco_zerado" || conferido.motivo === "tem_agendamento") {
          // Só o desfazer recebe `preco_zerado` (D20) e `tem_agendamento` (o gatilho de desativar
          // profissional, que aplicar nunca chama). Aqui não acontecem: é erro de código.
          throw new ErroMudancas("erro_interno");
        }
        return { ok: false, motivo: conferido.motivo };
      }
      // Passo 3: o nome do autor e os donos ativos (para os avisos). Vale o que foi gravado.
      const efetivos = conferido.itens;
      const { nome, donos } = await autorDe(tx, p.contaId);
      const dinheiro = mexeEmDinheiro(efetivos);
      // O e-mail de dinheiro durante a entrevista (nunca ligada) fica para a primeira ligação.
      const avisoNaLigacao = dinheiro && (await entrevistaSemLigar(tx, p.empresaId));
      const r = await tx.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo,
            aviso_na_ligacao)
         VALUES ($1, 'modo_dono', $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
         RETURNING id`,
        [
          p.empresaId,
          lerUuid(p.acaoId),
          p.contaId,
          nome,
          p.tipo,
          JSON.stringify(efetivos),
          dinheiro,
          resumo,
          avisoNaLigacao,
        ],
      );
      const mudancaId = String(r.rows[0]?.id);
      const avisosDaMudanca = dinheiro && !avisoNaLigacao ? donos : [];
      for (const dono of avisosDaMudanca) {
        await tx.query(
          "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
          [p.empresaId, mudancaId, dono],
        );
      }
      return { ok: true, mudancaId, avisos: conferido.avisosLigada + avisosDaMudanca.length };
    },

    async desfazer(empresaId, contaId, mudancaId) {
      if (lerUuid(mudancaId) === null) {
        return { ok: false, motivo: "nao_encontrado" };
      }
      return comEmpresa(
        empresaId,
        async (tx): Promise<ResultadoDesfazer> => {
          // Trava 1 antes de ler a mudança (D14): dois desfazer, ou um desfazer e uma mudança, ficam
          // em fila e nenhum lê o que o outro ainda não gravou.
          if (!(await empresaExiste(tx, empresaId))) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          await travarMudancasDaEmpresa(tx, empresaId);
          const r = await tx.query<LinhaMudanca>(`${SQL_MUDANCA} WHERE m.id = $1`, [mudancaId]);
          const original = r.rows[0];
          if (!original) {
            return { ok: false, motivo: "nao_encontrado" };
          }
          // Uma versão mais nova gravou esta mudança: não se desfaz sem saber o que ela significa.
          const itens = lerItens(original.itens);
          if (itens === null || !ehTipoDeMudanca(original.tipo)) {
            return { ok: false, motivo: "versao_nova" };
          }
          if (original.origem === "desfazer") {
            return { ok: false, motivo: "nao_e_mudanca" };
          }
          const ja = await tx.query("SELECT 1 FROM public.mudancas_config WHERE desfaz_id = $1", [
            mudancaId,
          ]);
          if (ja.rows.length > 0) {
            return { ok: false, motivo: "ja_desfeita" };
          }
          const invertidos = inverterItens(itens);
          const conferido = await conferirEGravar(tx, empresaId, contaId, invertidos, false);
          if (!conferido.ok) {
            if (conferido.motivo === "dado_invalido") {
              throw new ErroMudancas("dado_invalido");
            }
            if (conferido.motivo === "ja_alterado") {
              return {
                ok: false,
                motivo: "ja_alterado",
                atual: descreverItens([...conferido.divergencias]),
              };
            }
            return { ok: false, motivo: conferido.motivo };
          }
          const efetivos = conferido.itens;
          const { nome } = await autorDe(tx, contaId);
          const dinheiro = mexeEmDinheiro(efetivos);
          const nova = await tx.query<{ id: string }>(
            `INSERT INTO public.mudancas_config
               (empresa_id, origem, desfaz_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
             VALUES ($1, 'desfazer', $2, $3, $4, $5, $6::jsonb, $7, $8)
             RETURNING id`,
            [
              empresaId,
              mudancaId,
              contaId,
              nome,
              original.tipo,
              JSON.stringify(efetivos),
              dinheiro,
              resumoDoDesfazer(efetivos),
            ],
          );
          return { ok: true, mudancaId: String(nova.rows[0]?.id) };
        },
        { atorId: contaId },
      );
    },

    async listar(empresaId, cursor) {
      return comEmpresa(empresaId, async (tx) => {
        const r = await tx.query<LinhaMudanca>(
          `${SQL_MUDANCA}
            WHERE ($1::timestamptz IS NULL
                   OR (m.criado_em, m.id) < ($1::timestamptz, $2::uuid))
            ORDER BY m.criado_em DESC, m.id DESC
            LIMIT $3`,
          [cursor?.criadoEm ?? null, cursor?.id ?? null, MUDANCAS_POR_PAGINA + 1],
        );
        const mais = r.rows.length > MUDANCAS_POR_PAGINA;
        const pagina = r.rows.slice(0, MUDANCAS_POR_PAGINA).map(mudancaDe);
        const ultima = pagina[pagina.length - 1];
        return {
          mudancas: pagina,
          proximo: mais && ultima ? { criadoEm: ultima.criadoEm, id: ultima.id } : null,
        };
      });
    },

    async ler(empresaId, mudancaId) {
      if (lerUuid(mudancaId) === null) {
        return null;
      }
      return comEmpresa(empresaId, async (tx) => {
        const r = await tx.query<LinhaMudanca>(`${SQL_MUDANCA} WHERE m.id = $1`, [mudancaId]);
        const linha = r.rows[0];
        return linha ? mudancaDe(linha) : null;
      });
    },
  };
}
