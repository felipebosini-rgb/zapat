import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { BlocoOpcional, Entrevista, FotoDaConfiguracao } from "../dominio/entrevista.ts";
import type { Ramo } from "../dominio/ramos.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";
import { criarSecretariaLigar } from "./secretaria-ligar.ts";

/**
 * Entrevista guiada (fatia 2.1c-2 PR B, etapa 1): o estado da entrevista em `public.entrevista_config`
 * (uma linha por empresa). Cada gravação é uma transação com `comEmpresa` e o ator (a conta de quem
 * pediu); os atores de sistema são recusados pelo gatilho do banco. Sem log, sem `SELECT *`, sem
 * `.message`.
 */

export interface OpcoesEntrevista {
  readonly comEmpresa: ComEmpresa;
}

export interface EntrevistaConfig {
  /** Quem lê a linha. Nulo: a entrevista ainda não foi iniciada nesta empresa. */
  ler(empresaId: EmpresaId): Promise<Entrevista | null>;
  /** Inicia (ou devolve a que existe, sem mudar nada, nem o ramo). */
  iniciar(empresaId: EmpresaId, atorId: ContaId, ramo: Ramo | null): Promise<Entrevista>;
  /** `false` se não há entrevista. */
  escolherRamo(empresaId: EmpresaId, atorId: ContaId, ramo: Ramo): Promise<boolean>;
  /** Acrescenta o bloco opcional uma vez só; já resolvido devolve `true` sem duplicar. */
  resolver(empresaId: EmpresaId, atorId: ContaId, bloco: BlocoOpcional): Promise<boolean>;
  /** Soma 1 só se a contagem ainda é `deQuantas` (dois toques juntos somam uma vez). */
  marcarOferta(empresaId: EmpresaId, atorId: ContaId, deQuantas: 0 | 1): Promise<boolean>;
  /** Grava `teto_em` uma vez; o primeiro horário não muda. */
  marcarTeto(empresaId: EmpresaId, atorId: ContaId): Promise<boolean>;
  /** `true` só se passou de `em_andamento` para `concluida`. */
  concluir(empresaId: EmpresaId, atorId: ContaId): Promise<boolean>;
  /** A situação da secretária e do mínimo, para decidir o próximo passo. */
  lerFoto(empresaId: EmpresaId): Promise<FotoDaConfiguracao>;
  /** Soma o custo (microcentavos) das chamadas da entrevista. Vazio: 0n. */
  custoDaEntrevista(empresaId: EmpresaId): Promise<bigint>;
  /** Soma o custo das chamadas da entrevista de UMA conversa do dono. Id que não é UUID: 0n. */
  custoNaConversa(empresaId: EmpresaId, conversaDonoId: string): Promise<bigint>;
}

interface LinhaDaEntrevista {
  readonly ramo: Ramo | null;
  readonly situacao: "em_andamento" | "concluida";
  readonly resolvidos: BlocoOpcional[];
  readonly ofertas_de_ligar: number;
  readonly teto_em: Date | null;
  readonly iniciada_por: string;
  readonly iniciada_em: Date;
}

function paraEntrevista(linha: LinhaDaEntrevista): Entrevista {
  return {
    ramo: linha.ramo,
    situacao: linha.situacao,
    resolvidos: [...linha.resolvidos],
    ofertasDeLigar: linha.ofertas_de_ligar,
    tetoEm: linha.teto_em,
    iniciadaPor: linha.iniciada_por,
    iniciadaEm: linha.iniciada_em,
  };
}

const COLUNAS = "ramo, situacao, resolvidos, ofertas_de_ligar, teto_em, iniciada_por, iniciada_em";

export function criarEntrevistaConfig({ comEmpresa }: OpcoesEntrevista): EntrevistaConfig {
  const secretaria = criarSecretariaLigar({ comEmpresa });

  return {
    async ler(empresaId) {
      const { rows } = await comEmpresa(empresaId, (tx) =>
        tx.query<LinhaDaEntrevista>(
          `SELECT ${COLUNAS} FROM public.entrevista_config WHERE empresa_id = $1`,
          [empresaId],
        ),
      );
      const linha = rows[0];
      return linha === undefined ? null : paraEntrevista(linha);
    },

    async iniciar(empresaId, atorId, ramo) {
      const { rows } = await comEmpresa(
        empresaId,
        async (tx) => {
          // Repetir não muda nada: o ON CONFLICT segura a linha que já existe.
          await tx.query(
            `INSERT INTO public.entrevista_config (empresa_id, ramo, iniciada_por)
             VALUES ($1, $2, $3)
             ON CONFLICT (empresa_id) DO NOTHING`,
            [empresaId, ramo, atorId],
          );
          return tx.query<LinhaDaEntrevista>(
            `SELECT ${COLUNAS} FROM public.entrevista_config WHERE empresa_id = $1`,
            [empresaId],
          );
        },
        { atorId },
      );
      return paraEntrevista(rows[0] as LinhaDaEntrevista);
    },

    async escolherRamo(empresaId, atorId, ramo) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query("UPDATE public.entrevista_config SET ramo = $2 WHERE empresa_id = $1", [
            empresaId,
            ramo,
          ]),
        { atorId },
      );
      return (r.rowCount ?? 0) === 1;
    },

    async resolver(empresaId, atorId, bloco) {
      return comEmpresa(
        empresaId,
        async (tx) => {
          // Acrescenta só se ainda não está; a leitura depois diz se a linha existe e já tem o bloco.
          await tx.query(
            `UPDATE public.entrevista_config
                SET resolvidos = array_append(resolvidos, $2)
              WHERE empresa_id = $1 AND NOT ($2 = ANY (resolvidos))`,
            [empresaId, bloco],
          );
          const { rows } = await tx.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM public.entrevista_config
              WHERE empresa_id = $1 AND $2 = ANY (resolvidos)`,
            [empresaId, bloco],
          );
          return (rows[0]?.n ?? 0) > 0;
        },
        { atorId },
      );
    },

    async marcarOferta(empresaId, atorId, deQuantas) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query(
            `UPDATE public.entrevista_config
                SET ofertas_de_ligar = ofertas_de_ligar + 1
              WHERE empresa_id = $1 AND ofertas_de_ligar = $2`,
            [empresaId, deQuantas],
          ),
        { atorId },
      );
      return (r.rowCount ?? 0) === 1;
    },

    async marcarTeto(empresaId, atorId) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query(
            `UPDATE public.entrevista_config SET teto_em = now()
              WHERE empresa_id = $1 AND teto_em IS NULL`,
            [empresaId],
          ),
        { atorId },
      );
      return (r.rowCount ?? 0) === 1;
    },

    async concluir(empresaId, atorId) {
      const r = await comEmpresa(
        empresaId,
        (tx) =>
          tx.query(
            `UPDATE public.entrevista_config SET situacao = 'concluida'
              WHERE empresa_id = $1 AND situacao = 'em_andamento'`,
            [empresaId],
          ),
        { atorId },
      );
      return (r.rowCount ?? 0) === 1;
    },

    async lerFoto(empresaId) {
      const situacao = await secretaria.lerSituacao(empresaId);
      return {
        minimo: situacao.minimo,
        ligada: situacao.ligada,
        primeiraLigacaoEm: situacao.primeiraLigacaoEm,
      };
    },

    async custoDaEntrevista(empresaId) {
      const { rows } = await comEmpresa(empresaId, (tx) =>
        tx.query<{ total: string }>(
          `SELECT coalesce(sum(custo_microcentavos), 0)::text AS total
             FROM public.chamadas_dono
            WHERE empresa_id = $1 AND entrevista`,
          [empresaId],
        ),
      );
      return BigInt(rows[0]?.total ?? "0");
    },

    async custoNaConversa(empresaId, conversaDonoId) {
      const conversaId = lerUuid(conversaDonoId);
      if (conversaId === null) {
        return 0n;
      }
      const { rows } = await comEmpresa(empresaId, (tx) =>
        tx.query<{ total: string }>(
          `SELECT coalesce(sum(custo_microcentavos), 0)::text AS total
             FROM public.chamadas_dono
            WHERE empresa_id = $1 AND conversa_dono_id = $2 AND entrevista`,
          [empresaId, conversaId],
        ),
      );
      return BigInt(rows[0]?.total ?? "0");
    },
  };
}

const padrao = (): EntrevistaConfig => criarEntrevistaConfig({ comEmpresa: comEmpresaPadrao });

/** Leitura da entrevista da empresa, com o pool da aplicação. */
export const ler: EntrevistaConfig["ler"] = (empresaId) => padrao().ler(empresaId);
/** Inicia a entrevista, com o pool da aplicação. */
export const iniciar: EntrevistaConfig["iniciar"] = (empresaId, atorId, ramo) =>
  padrao().iniciar(empresaId, atorId, ramo);
/** Escolhe o ramo, com o pool da aplicação. */
export const escolherRamo: EntrevistaConfig["escolherRamo"] = (empresaId, atorId, ramo) =>
  padrao().escolherRamo(empresaId, atorId, ramo);
/** Marca um assunto opcional como resolvido, com o pool da aplicação. */
export const resolver: EntrevistaConfig["resolver"] = (empresaId, atorId, bloco) =>
  padrao().resolver(empresaId, atorId, bloco);
/** Soma uma oferta de ligar, com o pool da aplicação. */
export const marcarOferta: EntrevistaConfig["marcarOferta"] = (empresaId, atorId, deQuantas) =>
  padrao().marcarOferta(empresaId, atorId, deQuantas);
/** Grava o teto da entrevista, com o pool da aplicação. */
export const marcarTeto: EntrevistaConfig["marcarTeto"] = (empresaId, atorId) =>
  padrao().marcarTeto(empresaId, atorId);
/** Conclui a entrevista, com o pool da aplicação. */
export const concluir: EntrevistaConfig["concluir"] = (empresaId, atorId) =>
  padrao().concluir(empresaId, atorId);
/** Foto da configuração para o próximo passo, com o pool da aplicação. */
export const lerFoto: EntrevistaConfig["lerFoto"] = (empresaId) => padrao().lerFoto(empresaId);
/** Custo da entrevista, com o pool da aplicação. */
export const custoDaEntrevista: EntrevistaConfig["custoDaEntrevista"] = (empresaId) =>
  padrao().custoDaEntrevista(empresaId);
/** Custo da entrevista numa conversa do dono, com o pool da aplicação. */
export const custoNaConversa: EntrevistaConfig["custoNaConversa"] = (empresaId, conversaDonoId) =>
  padrao().custoNaConversa(empresaId, conversaDonoId);
