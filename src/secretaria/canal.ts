/**
 * A porta de canal (plano 6): o único ponto de entrada da secretária. Ela recebe um texto e devolve
 * texto; a 1.4 só liga o WhatsApp aqui (`SaidaCanal.entregar`). O simulador do painel (PR C) usa a
 * mesma porta, com a saída sem efeito (a página lê as mensagens gravadas).
 */

import { type ArmazenamentoFotos, criarArmazenamentoDeDisco } from "../armazenamento/fotos.ts";
import {
  type ConfigAmbienteSecretaria,
  lerChaveAnthropic,
  lerConfigSecretaria,
  lerFotosDir,
} from "../config.ts";
import { obterCofre } from "../db/chaves.ts";
import { comEmpresa as comEmpresaPadrao } from "../db/com-empresa.ts";
import { criarRespostas, type Respostas } from "../db/respostas.ts";
import { criarSecretariaAgenda, type SecretariaAgenda } from "../db/secretaria-agenda.ts";
import { criarSecretariaConfig, type SecretariaConfig } from "../db/secretaria-config.ts";
import { criarSecretariaConversas, type SecretariaConversas } from "../db/secretaria-conversas.ts";
import { criarSecretariaLigar } from "../db/secretaria-ligar.ts";
import {
  criarSecretariaOrcamentos,
  type SecretariaOrcamentos,
} from "../db/secretaria-orcamentos.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { Canal } from "../dominio/secretaria.ts";
import type { CobrancaDaConversa } from "./cobranca.ts";
import { criarLaco, type LogSecretaria } from "./laco.ts";
import type { ModeloConversa } from "./modelo.ts";
import { criarModeloAnthropic } from "./modelo-anthropic.ts";

export type { LogSecretaria } from "./laco.ts";

export interface MensagemRecebida {
  readonly empresaId: EmpresaId;
  readonly canal: Canal;
  /** Qualquer formato aceito por `normalizarTelefone`. Simulador: só o prefixo reservado dos testes. */
  readonly telefone: string;
  /** Até 4.000 caracteres; o backend valida. */
  readonly texto: string;
  /** Id da mensagem na Meta (R6, a partir da 1.4): repetido não gera outra resposta. */
  readonly idExterno?: string;
  /** Conta do dono ou administrador que abriu o teste (simulador). */
  readonly iniciadaPor?: ContaId;
  /**
   * Uma foto que o cliente mandou (orçamentos, fatia 2.1a). O tipo vem do CONTEÚDO dos bytes, nunca de
   * `tipoMime` (que só acompanha o que o canal disse). Só vale em conversa com orçamentos ligados; o
   * modelo nunca vê a imagem. `texto` vira a legenda (vazio: "(foto)").
   */
  readonly foto?: { readonly bytes: Uint8Array; readonly tipoMime: string };
}

export interface SaidaCanal {
  /**
   * Simulador: não faz nada (a página lê as mensagens gravadas). WhatsApp (1.4): envia, com a
   * espera de "digitação". A mensagem já está gravada quando isto é chamado.
   */
  entregar(conversaId: string, texto: string): Promise<void>;
}

/** O que acontece com a mensagem. */
export type ResultadoReceber =
  | {
      readonly situacao: "respondida";
      readonly conversaId: string;
      readonly respostas: readonly string[];
    }
  /** Outro processo tem a vez do turno: a mensagem já está gravada e será tratada por ele. */
  | { readonly situacao: "na_fila"; readonly conversaId: string }
  /** A conversa precisa do dono (R8): a secretária não chama o modelo nem responde. */
  | { readonly situacao: "calada"; readonly conversaId: string }
  | {
      readonly situacao: "recusada";
      readonly motivo:
        | "desligada"
        | "dado_invalido"
        | "limite_simulador"
        /** A empresa ainda não deu nome à atendente (o simulador leva à configuração). */
        | "nao_configurada"
        /** Desligada ou sem o mínimo (R20): no WhatsApp, o cliente não recebe resposta. */
        | "nao_ligada"
        /** O id externo (R6) já foi tratado. */
        | "duplicada";
    };

export interface Secretaria {
  receber(m: MensagemRecebida): Promise<ResultadoReceber>;
}

export interface OpcoesSecretaria {
  readonly modelo: ModeloConversa;
  readonly saida: SaidaCanal;
  readonly config: ConfigAmbienteSecretaria;
  /** O banco da secretária; o padrão usa o pool e o cofre da aplicação. */
  readonly conversas?: SecretariaConversas;
  readonly agenda?: SecretariaAgenda;
  readonly configEmpresa?: SecretariaConfig;
  /**
   * A situação da secretária (ligada e com o mínimo, R20). Padrão: o banco da aplicação. Só o canal
   * `whatsapp` consulta; o simulador nunca chama.
   */
  readonly situacao?: (empresaId: EmpresaId) => Promise<{ readonly atende: boolean }>;
  /**
   * Os orçamentos (fatia 2.1a). Ausente com `conversas` e `agenda` injetadas (testes): orçamentos
   * desligados, em vez de montar um módulo com outro pool. Ausente sem injeção: montado aqui.
   */
  readonly orcamentos?: SecretariaOrcamentos;
  /**
   * As respostas do negócio (fatia 2.1c-3). Mesma regra dos orçamentos: ausente com `conversas` e
   * `agenda` injetadas, não há respostas; ausente sem injeção, montado aqui com o pool e o cofre.
   */
  readonly respostas?: Respostas;
  /** Onde moram as fotos (só para o módulo montado aqui). `null` = sem armazenamento. */
  readonly armazenamento?: ArmazenamentoFotos | null;
  /** Só ids e códigos: nunca texto de conversa, entrada de ferramenta, bloco do modelo ou chave. */
  readonly log?: LogSecretaria;
  /** Relógio do turno em milissegundos (testes injetam). */
  readonly relogio?: () => number;
  /** Como o aviso das guardas volta ao modelo (padrão `system`; `user` só para a suíte comparar). */
  readonly avisoDasGuardas?: "system" | "user";
  /**
   * O pagamento online da conversa (B1, PR C2). Ausente: a conversa não tem pagamento ligado, e serviço
   * pago segue recusado (`exige_pagamento`), como antes. Presente: a agenda aceita a reserva na conta
   * do `ambiente`, e a conversa abre, confere e entrega os links.
   */
  readonly cobranca?: CobrancaDaConversa;
}

const SEM_LOG: LogSecretaria = { info: () => {}, warn: () => {}, error: () => {} };

/** Monta a secretária. Os módulos do banco ausentes usam o pool e o cofre da aplicação. */
export function criarSecretaria(opcoes: OpcoesSecretaria): Secretaria {
  const cofre = opcoes.conversas === undefined || opcoes.agenda === undefined ? obterCofre() : null;
  const conversas =
    opcoes.conversas ??
    criarSecretariaConversas({ comEmpresa: comEmpresaPadrao, cofre: cofre ?? obterCofre() });
  const agenda =
    opcoes.agenda ??
    criarSecretariaAgenda({
      comEmpresa: comEmpresaPadrao,
      cofre: cofre ?? obterCofre(),
      ...(opcoes.cobranca === undefined
        ? {}
        : { cobranca: { ambiente: opcoes.cobranca.ambiente } }),
    });
  const configEmpresa =
    opcoes.configEmpresa ?? criarSecretariaConfig({ comEmpresa: comEmpresaPadrao });
  const situacao =
    opcoes.situacao ?? criarSecretariaLigar({ comEmpresa: comEmpresaPadrao }).lerSituacao;
  const orcamentos =
    opcoes.orcamentos ??
    (opcoes.conversas === undefined && opcoes.agenda === undefined
      ? criarSecretariaOrcamentos({
          comEmpresa: comEmpresaPadrao,
          cofre: cofre ?? obterCofre(),
          armazenamento: opcoes.armazenamento ?? null,
        })
      : undefined);
  const respostas =
    opcoes.respostas ??
    (opcoes.conversas === undefined && opcoes.agenda === undefined
      ? criarRespostas({ comEmpresa: comEmpresaPadrao, cofre: cofre ?? obterCofre() })
      : undefined);
  return criarLaco({
    modelo: opcoes.modelo,
    saida: opcoes.saida,
    config: opcoes.config,
    conversas,
    agenda,
    configEmpresa,
    situacao,
    ...(opcoes.cobranca === undefined ? {} : { cobranca: opcoes.cobranca }),
    ...(orcamentos === undefined ? {} : { orcamentos }),
    ...(respostas === undefined ? {} : { respostas }),
    log: opcoes.log ?? SEM_LOG,
    agora: opcoes.relogio ?? Date.now,
    ...(opcoes.avisoDasGuardas === undefined ? {} : { avisoDasGuardas: opcoes.avisoDasGuardas }),
  });
}

export interface OpcoesSecretariaDoAmbiente {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly saida: SaidaCanal;
  readonly log?: LogSecretaria;
  /** Troca o adaptador real (testes). O padrão é `criarModeloAnthropic`. */
  readonly fabricaDoModelo?: (opcoes: { chave: string }) => ModeloConversa;
  /** O pagamento online da conversa (ver `OpcoesSecretaria.cobranca`). */
  readonly cobranca?: CobrancaDaConversa;
}

/** O que o ambiente sabe do modelo: a configuração e a hora de montar o adaptador (só uma vez). */
export interface ModeloDoAmbiente {
  readonly config: ConfigAmbienteSecretaria;
  /** Monta o adaptador com a chave do ambiente. Só aqui a fábrica (e o SDK) é chamada. */
  readonly criarModelo: () => ModeloConversa;
}

/**
 * O modelo do ambiente, para quem monta um cérebro (a secretária e o Modo Dono): sem
 * `ANTHROPIC_API_KEY` devolve `null` e o adaptador real NUNCA é montado. É a única porta para
 * `modelo-anthropic.ts` (teste P15): nenhum outro arquivo o importa.
 */
export function modeloDoAmbiente(opcoes: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fabricaDoModelo?: (opcoes: { chave: string }) => ModeloConversa;
}): ModeloDoAmbiente | null {
  const env = opcoes.env ?? process.env;
  const chave = lerChaveAnthropic(env);
  if (chave === null) {
    return null;
  }
  const config = lerConfigSecretaria(env);
  const fabrica = opcoes.fabricaDoModelo ?? criarModeloAnthropic;
  return { config, criarModelo: () => fabrica({ chave }) };
}

/**
 * A secretária do ambiente: sem `ANTHROPIC_API_KEY` devolve `null` (secretária desligada) e o
 * adaptador real NUNCA é montado, então nenhuma chamada à API é possível. O resto do sistema sobe
 * normalmente sem a chave.
 */
export function criarSecretariaDoAmbiente(opcoes: OpcoesSecretariaDoAmbiente): Secretaria | null {
  const env = opcoes.env ?? process.env;
  const base = modeloDoAmbiente({
    env,
    ...(opcoes.fabricaDoModelo === undefined ? {} : { fabricaDoModelo: opcoes.fabricaDoModelo }),
  });
  if (base === null) {
    return null;
  }
  const pastaDasFotos = lerFotosDir(env);
  return criarSecretaria({
    modelo: base.criarModelo(),
    saida: opcoes.saida,
    config: base.config,
    armazenamento: pastaDasFotos === null ? null : criarArmazenamentoDeDisco(pastaDasFotos),
    ...(opcoes.log === undefined ? {} : { log: opcoes.log }),
    ...(opcoes.cobranca === undefined ? {} : { cobranca: opcoes.cobranca }),
  });
}
