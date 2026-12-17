import { lerTextoOpcional } from "../dominio/agenda.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../dominio/atores.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  ehUmDe,
  INFORMACOES_NEGOCIO_MAX,
  lerNomeAtendente,
  TONS,
  type Tom,
} from "../dominio/secretaria.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao } from "./com-empresa.ts";

/**
 * Configuração da secretária de uma empresa (`public.secretaria_config`): nome da atendente, tom,
 * se informa preços e as informações do negócio. É o dono (ou o administrador atuando) quem
 * configura, com a conta da sessão como ator (auditoria: quem, quando, o quê). A secretária nunca
 * reconfigura a si mesma: o ator de sistema dela é recusado aqui e pelo trigger do banco.
 * O texto do negócio fica em claro (não é dado pessoal e precisa aparecer na auditoria).
 */

export interface ConfigSecretaria {
  /** `null` = ainda não configurada (o simulador pede para configurar antes). */
  readonly nomeAtendente: string | null;
  readonly tom: Tom;
  readonly informarPrecos: boolean;
  readonly informacoesNegocio: string | null;
  /** Sobe a cada mudança de verdade. 0 = a empresa ainda não tem configuração gravada. */
  readonly versao: number;
}

/** Os padrões de quem nunca configurou (os mesmos do banco). */
export const CONFIG_SECRETARIA_PADRAO: ConfigSecretaria = {
  nomeAtendente: null,
  tom: "informal",
  informarPrecos: true,
  informacoesNegocio: null,
  versao: 0,
};

export interface DadosConfigSecretaria {
  /** Vazio ou `null` = sem nome (não configurada). */
  readonly nomeAtendente: string | null;
  readonly tom: string;
  readonly informarPrecos: boolean;
  /** Vazio ou `null` = sem informações. Até 4.000 caracteres, sem caractere de controle além de quebra de linha. */
  readonly informacoesNegocio: string | null;
}

export type ResultadoSalvarConfig =
  | {
      readonly ok: true;
      readonly config: ConfigSecretaria;
      /** `false`: salvar o mesmo que já estava (a versão não sobe e a auditoria não grava). */
      readonly alterada: boolean;
    }
  | {
      readonly ok: false;
      readonly campo: "nome_atendente" | "tom" | "informar_precos" | "informacoes_negocio";
    };

/** Erro da configuração: o código é fixo e nunca leva texto. */
export class ErroSecretariaConfig extends Error {
  readonly codigo: "ator_invalido" | "erro_interno";
  constructor(codigo: "ator_invalido" | "erro_interno", opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroSecretariaConfig";
    this.codigo = codigo;
  }
}

/** O que o prompt precisa saber da empresa (só leitura) e a data e hora locais de agora. */
export interface DadosDaEmpresaParaSecretaria {
  readonly nome: string;
  readonly endereco: string | null;
  readonly fusoHorario: string;
  readonly antecedenciaMin: number;
  /** A empresa está ativa? Empresa inativa não conversa. */
  readonly ativa: boolean;
  /** Agora no fuso da empresa, calculado no PostgreSQL: dia da semana (0 = domingo), "DD/MM/AAAA", "HH:MM". */
  readonly agoraLocal: {
    readonly diaDaSemana: number;
    readonly data: string;
    readonly hora: string;
  };
}

export interface SecretariaConfig {
  /** Nome, endereço, fuso e antecedência da empresa, e a hora local de agora (para o prompt). */
  lerDadosDaEmpresa(empresaId: EmpresaId): Promise<DadosDaEmpresaParaSecretaria | null>;
  /** A configuração da empresa, ou os padrões se ainda não há (versão 0). */
  lerConfigSecretaria(empresaId: EmpresaId): Promise<ConfigSecretaria>;
  /**
   * Grava (cria ou atualiza) a configuração. `atorId` é a conta de quem está configurando (o
   * administrador atuando conta como ele mesmo). Recusa de validação: `{ ok: false, campo }`.
   */
  salvarConfigSecretaria(
    empresaId: EmpresaId,
    atorId: ContaId,
    dados: DadosConfigSecretaria,
  ): Promise<ResultadoSalvarConfig>;
}

export interface OpcoesSecretariaConfig {
  readonly comEmpresa: ComEmpresa;
}

interface LinhaConfig {
  nome_atendente: string | null;
  tom: Tom;
  informar_precos: boolean;
  informacoes_negocio: string | null;
  versao: number;
}

const COLUNAS = "nome_atendente, tom, informar_precos, informacoes_negocio, versao";

function paraConfig(l: LinhaConfig): ConfigSecretaria {
  return {
    nomeAtendente: l.nome_atendente,
    tom: l.tom,
    informarPrecos: l.informar_precos,
    informacoesNegocio: l.informacoes_negocio,
    versao: l.versao,
  };
}

export function criarSecretariaConfig({ comEmpresa }: OpcoesSecretariaConfig): SecretariaConfig {
  return {
    async lerDadosDaEmpresa(empresaId) {
      const linha = await comEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{
          nome: string;
          endereco: string | null;
          fuso_horario: string;
          antecedencia_min: number;
          ativo: boolean;
          dow: number;
          data: string;
          hora: string;
        }>(
          `SELECT e.nome, e.endereco, e.fuso_horario, e.antecedencia_min, e.ativo,
                  extract(dow FROM (clock_timestamp() AT TIME ZONE e.fuso_horario))::int AS dow,
                  to_char(clock_timestamp() AT TIME ZONE e.fuso_horario, 'DD/MM/YYYY') AS data,
                  to_char(clock_timestamp() AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hora
             FROM public.empresas e WHERE e.id = $1`,
          [empresaId],
        );
        return rows[0] ?? null;
      });
      return linha === null
        ? null
        : {
            nome: linha.nome,
            endereco: linha.endereco,
            fusoHorario: linha.fuso_horario,
            antecedenciaMin: linha.antecedencia_min,
            ativa: linha.ativo,
            agoraLocal: { diaDaSemana: linha.dow, data: linha.data, hora: linha.hora },
          };
    },

    async lerConfigSecretaria(empresaId) {
      const linha = await comEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<LinhaConfig>(
          `SELECT ${COLUNAS} FROM public.secretaria_config WHERE empresa_id = $1`,
          [empresaId],
        );
        return rows[0] ?? null;
      });
      return linha === null ? CONFIG_SECRETARIA_PADRAO : paraConfig(linha);
    },

    async salvarConfigSecretaria(empresaId, atorId, dados) {
      // Quem configura é uma pessoa: os atores de sistema nunca (o banco também recusa).
      if (atorId === ATOR_SECRETARIA || atorId === ATOR_LINK_PUBLICO) {
        throw new ErroSecretariaConfig("ator_invalido");
      }
      const nomeBruto = typeof dados.nomeAtendente === "string" ? dados.nomeAtendente.trim() : null;
      const nome = nomeBruto === null || nomeBruto === "" ? null : lerNomeAtendente(nomeBruto);
      if (nomeBruto !== null && nomeBruto !== "" && nome === null) {
        return { ok: false, campo: "nome_atendente" };
      }
      if (!ehUmDe(TONS, dados.tom)) {
        return { ok: false, campo: "tom" };
      }
      if (typeof dados.informarPrecos !== "boolean") {
        return { ok: false, campo: "informar_precos" };
      }
      const informacoes = lerTextoOpcional(dados.informacoesNegocio, INFORMACOES_NEGOCIO_MAX, true);
      if (informacoes === undefined) {
        return { ok: false, campo: "informacoes_negocio" };
      }
      const tom: Tom = dados.tom;

      try {
        return await comEmpresa(
          empresaId,
          async (tx): Promise<ResultadoSalvarConfig> => {
            // Trava a linha (se existe) para comparar a versão antes e depois.
            const antes = await tx.query<{ versao: number }>(
              "SELECT versao FROM public.secretaria_config WHERE empresa_id = $1 FOR UPDATE",
              [empresaId],
            );
            const { rows } = await tx.query<LinhaConfig>(
              `INSERT INTO public.secretaria_config
                 (empresa_id, nome_atendente, tom, informar_precos, informacoes_negocio)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (empresa_id) DO UPDATE
                 SET nome_atendente = EXCLUDED.nome_atendente, tom = EXCLUDED.tom,
                     informar_precos = EXCLUDED.informar_precos,
                     informacoes_negocio = EXCLUDED.informacoes_negocio
               RETURNING ${COLUNAS}`,
              [empresaId, nome, tom, dados.informarPrecos, informacoes],
            );
            const depois = rows[0];
            if (depois === undefined) {
              throw new Error("sem_linha");
            }
            return {
              ok: true,
              config: paraConfig(depois),
              alterada: antes.rows[0]?.versao !== depois.versao,
            };
          },
          { atorId },
        );
      } catch (erro) {
        throw new ErroSecretariaConfig("erro_interno", { cause: erro });
      }
    },
  };
}

const padrao = (): SecretariaConfig => criarSecretariaConfig({ comEmpresa: comEmpresaPadrao });

/** A configuração da secretária, com o pool da aplicação. */
export const lerConfigSecretaria: SecretariaConfig["lerConfigSecretaria"] = (empresaId) =>
  padrao().lerConfigSecretaria(empresaId);

/** Salva a configuração da secretária, com o pool da aplicação. */
export const salvarConfigSecretaria: SecretariaConfig["salvarConfigSecretaria"] = (
  empresaId,
  atorId,
  dados,
) => padrao().salvarConfigSecretaria(empresaId, atorId, dados);

/** Dados da empresa para o prompt, com o pool da aplicação. */
export const lerDadosDaEmpresa: SecretariaConfig["lerDadosDaEmpresa"] = (empresaId) =>
  padrao().lerDadosDaEmpresa(empresaId);
