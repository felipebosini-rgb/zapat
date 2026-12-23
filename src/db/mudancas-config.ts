// Mudar por mensagem (fatia 2.1c-1, PR A): aplicar, desfazer e ler o histórico das mudanças de
// configuração que o dono pede pelo WhatsApp ou pelo painel. Roda sobre `comEmpresa` (RLS por
// empresa). Nenhum log, nenhum `SELECT *`, nenhum `.message` de erro do banco: só `code` e
// `constraint`. Regra de ordem das travas e da conferência: briefing 3.3.

import { type ContaId, parseContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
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
  type TipoMudanca,
  tipoAceitaItens,
} from "../dominio/mudancas.ts";
import { lerUuid } from "../dominio/uuid.ts";
import type { ComEmpresa, Transacao } from "./com-empresa.ts";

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
      readonly motivo: "ja_alterado" | "nao_encontrado" | "nome_repetido" | "dado_invalido";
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
        | "preco_zerado";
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
}

export interface PaginaDeMudancas {
  readonly mudancas: MudancaDetalhada[];
  readonly proximo: CursorDeMudancas | null;
}

/** Resultado interno da rotina de 3.3: `divergencias` só existe para o desfazer. */
type Conferencia =
  | {
      readonly ok: false;
      readonly motivo:
        | "ja_alterado"
        | "nao_encontrado"
        | "nome_repetido"
        | "dado_invalido"
        | "preco_zerado";
      readonly divergencias: readonly ItemMudanca[];
    }
  /** Os itens EFETIVOS: os da chamada, com o desligamento da cobrança que o sistema acrescentou. */
  | { readonly ok: true; readonly itens: readonly ItemMudanca[] };

type LinhaServico = {
  id: string;
  nome: string;
  duracao_min: number;
  preco_centavos: number;
  tipo_preco: string;
  ativo: boolean;
  desconto_maximo_pct: number | null;
  cobrar_online: boolean;
};
type LinhaRegras = { desconto_maximo_pct: number; limite_dono_centavos: number | null };
type LinhaSecretaria = {
  nome_atendente: string | null;
  tom: string;
  informar_precos: boolean;
  informacoes_negocio: string | null;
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

function ehErroDeBanco(e: unknown, codigo: string, constraint?: string): boolean {
  const x = e as { code?: unknown; constraint?: unknown } | null;
  return (
    x !== null &&
    typeof x === "object" &&
    x.code === codigo &&
    (constraint === undefined || x.constraint === constraint)
  );
}

/**
 * Trava consultiva "mudanças da empresa" (classe 7306, D14): põe em fila as mudanças e os desfazer
 * da mesma empresa entre si, antes de qualquer linha. Não trava linha nenhuma.
 */
const CLASSE_TRAVA_MUDANCAS = 7306;

/** A empresa existe? Leitura simples, sem trava (empresa inexistente: `nao_encontrado`). */
async function empresaExiste(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const r = await tx.query("SELECT 1 FROM public.empresas WHERE id = $1", [empresaId]);
  return r.rows.length === 1;
}

/** Trava 1 (D14): a fila de mudanças e desfazer da empresa, pela trava consultiva 7306. */
async function travarMudancasDaEmpresa(tx: Transacao, empresaId: EmpresaId): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
    CLASSE_TRAVA_MUDANCAS,
    `mudancas:${empresaId}`,
  ]);
}

/**
 * A linha da empresa (D14, passo 3): `FOR NO KEY UPDATE`, e só quando há item de horário ou de
 * endereço, depois das linhas de serviços, regras e secretária. Sem linha: `false`.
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
    if (formaFinal === "fixo" && precoFinal > 0) {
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
 * A rotina de 3.3 sobre uma lista de itens (ordem de D14): empresa existe (leitura simples), trava 1
 * (7306), SAVEPOINT, serviços por id, regras e secretária, linha da empresa (só com horário ou
 * endereço), conferência, D20, gravação. Divergência, nome repetido ou preço zero: `ROLLBACK TO
 * SAVEPOINT` e nada gravado. `aplicando` só escolhe o motivo do D20 (`dado_invalido` em `aplicar`,
 * `preco_zerado` no desfazer).
 */
async function conferirEGravar(
  tx: Transacao,
  empresaId: EmpresaId,
  itens: readonly ItemMudanca[],
  aplicando: boolean,
): Promise<Conferencia> {
  if (!(await empresaExiste(tx, empresaId))) {
    return { ok: false, motivo: "nao_encontrado", divergencias: [] };
  }
  await travarMudancasDaEmpresa(tx, empresaId);
  await tx.query("SAVEPOINT mudancas_itens");
  const recusar = async (
    motivo: "ja_alterado" | "nao_encontrado" | "nome_repetido" | "dado_invalido" | "preco_zerado",
    divergencias: readonly ItemMudanca[] = [],
  ): Promise<Conferencia> => {
    await tx.query("ROLLBACK TO SAVEPOINT mudancas_itens");
    return { ok: false, motivo, divergencias };
  };

  try {
    // Serviços com `antes`, numa consulta só, em ordem de id (a primeira trava de linha).
    const idsServico = itens.flatMap((i) =>
      i.alvo === "servico" && i.antes !== null ? [i.id] : [],
    );
    const servicos = new Map<string, LinhaServico>();
    if (idsServico.length > 0) {
      const r = await tx.query<LinhaServico>(
        `SELECT id, nome, duracao_min, preco_centavos, tipo_preco, ativo, desconto_maximo_pct,
                cobrar_online
           FROM public.servicos WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
        [idsServico],
      );
      for (const linha of r.rows) {
        servicos.set(linha.id, linha);
      }
    }

    // Regras e secretária: as linhas padrão (se faltam) e depois travadas, se o item as usa.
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
        `SELECT nome_atendente, tom, informar_precos, informacoes_negocio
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
        const linha = secretaria ?? {
          nome_atendente: null,
          tom: "informal",
          informar_precos: true,
          informacoes_negocio: null,
        };
        const antes = item.antes as Record<string, unknown>;
        const banco: Record<string, unknown> = {
          nomeAtendente: linha.nome_atendente,
          tom: linha.tom,
          informarPrecos: linha.informar_precos,
          informacoesNegocio: linha.informacoes_negocio,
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

    // Cobrança na reserva (etapa 3): depois do D20, o item que tira o preço fixo acima de zero
    // com a cobrança ligada ganha o desligamento. Gravação e retorno usam os itens efetivos.
    const efetivos = acrescentarDesligamentoDaCobranca(itens, servicos);

    // Gravação: serviços (atualiza e cria), depois vínculos, horários, regras, secretaria, empresa.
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
             informacoes_negocio = CASE WHEN $8::boolean THEN $9::text ELSE informacoes_negocio END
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
          ],
        );
      } else if (item.alvo === "empresa") {
        await tx.query("UPDATE public.empresas SET endereco = $2 WHERE id = $1", [
          empresaId,
          item.depois.endereco,
        ]);
      }
    }
    await tx.query("RELEASE SAVEPOINT mudancas_itens");
    return { ok: true, itens: efetivos };
  } catch (e) {
    if (ehErroDeBanco(e, "23505", NOME_DA_TRAVA_DO_SERVICO)) {
      return await recusar("nome_repetido");
    }
    if (ehErroDeBanco(e, "23503")) {
      return await recusar("nao_encontrado");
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

function mudancaDe(linha: LinhaMudanca): MudancaDetalhada {
  const itens = lerItens(linha.itens);
  if (itens === null) {
    throw new ErroMudancas("dado_invalido");
  }
  return {
    id: linha.id,
    origem: linha.origem,
    tipo: linha.tipo,
    contaId: linha.conta_id,
    autorNome: linha.autor_nome,
    dinheiro: linha.dinheiro,
    resumo: linha.resumo,
    criadoEm: linha.criado_em,
    itens,
    linhas: descreverItens(itens),
    desfazId: linha.desfaz_id,
    desfeita:
      linha.desfeita_id === null || linha.desfeita_em === null
        ? null
        : { id: linha.desfeita_id, em: linha.desfeita_em },
  };
}

/** Colunas da mudança com a linha que a desfez (ordem fixa, sem `SELECT *`). */
const SQL_MUDANCA = `
  SELECT m.id, m.origem, m.tipo, m.conta_id, m.autor_nome, m.dinheiro, m.resumo,
         m.criado_em, m.itens, m.desfaz_id,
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
      // Passo 2: a rotina de 3.3 (travas, conferência, gravação).
      const conferido = await conferirEGravar(tx, p.empresaId, itens, true);
      if (!conferido.ok) {
        if (conferido.motivo === "preco_zerado") {
          // Só o desfazer recebe `preco_zerado` (D20); `aplicar` recebe `dado_invalido`.
          throw new ErroMudancas("erro_interno");
        }
        return { ok: false, motivo: conferido.motivo };
      }
      // Passo 3: o nome do autor e os donos ativos (para os avisos). Vale o que foi gravado.
      const efetivos = conferido.itens;
      const { nome, donos } = await autorDe(tx, p.contaId);
      const dinheiro = mexeEmDinheiro(efetivos);
      const r = await tx.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'modo_dono', $2, $3, $4, $5, $6::jsonb, $7, $8)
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
        ],
      );
      const mudancaId = String(r.rows[0]?.id);
      if (dinheiro) {
        for (const dono of donos) {
          await tx.query(
            "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
            [p.empresaId, mudancaId, dono],
          );
        }
      }
      return { ok: true, mudancaId, avisos: dinheiro ? donos.length : 0 };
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
          if (original.origem === "desfazer") {
            return { ok: false, motivo: "nao_e_mudanca" };
          }
          const ja = await tx.query("SELECT 1 FROM public.mudancas_config WHERE desfaz_id = $1", [
            mudancaId,
          ]);
          if (ja.rows.length > 0) {
            return { ok: false, motivo: "ja_desfeita" };
          }
          const itens = lerItens(original.itens);
          if (itens === null) {
            throw new ErroMudancas("dado_invalido");
          }
          const invertidos = inverterItens(itens);
          const conferido = await conferirEGravar(tx, empresaId, invertidos, false);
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
