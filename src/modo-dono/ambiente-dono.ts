/**
 * A montagem do Modo Dono a partir do ambiente (plano 9.6). Sem `ANTHROPIC_API_KEY` devolve `null`
 * (Modo Dono desligado) e o adaptador real NUNCA é montado. O modelo vem de `modeloDoAmbiente`
 * (`secretaria/canal.ts`), o único arquivo que importa `modelo-anthropic.ts` (V8, teste P15).
 * O log leva só ids, códigos e números. Sem rota nem tela aqui: a tela do simulador (PR C) chama
 * `receber` direto, com a conta da sessão.
 */
import { obterCofre } from "../db/chaves.ts";
import { comEmpresa as comEmpresaPadrao } from "../db/com-empresa.ts";
import { criarEntrevistaConfig, type EntrevistaConfig } from "../db/entrevista.ts";
import { criarModoDonoAcoes, type ModoDonoAcoes } from "../db/modo-dono-acoes.ts";
import { criarModoDonoConversas, type ModoDonoConversas } from "../db/modo-dono-conversas.ts";
import { criarSecretariaConfig, type SecretariaConfig } from "../db/secretaria-config.ts";
import { type LogSecretaria, modeloDoAmbiente, type SaidaCanal } from "../secretaria/canal.ts";
import type { ModeloConversa } from "../secretaria/modelo.ts";
import { criarLacoDono, type LacoDono } from "./laco-dono.ts";

export interface OpcoesModoDonoDoAmbiente {
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Para onde vai a resposta. O simulador não faz nada (a página lê as mensagens gravadas). */
  readonly saida?: SaidaCanal;
  /** Só ids e códigos: nunca texto de conversa, entrada de ferramenta, bloco do modelo ou chave. */
  readonly log?: LogSecretaria;
  /** Troca o adaptador real (testes). O padrão é `criarModeloAnthropic`. */
  readonly fabricaDoModelo?: (opcoes: { chave: string }) => ModeloConversa;
  /** Os módulos do banco; o padrão usa o pool e o cofre da aplicação. */
  readonly conversas?: ModoDonoConversas;
  readonly acoes?: ModoDonoAcoes;
  readonly configEmpresa?: SecretariaConfig;
  /** A configuração guiada; o padrão usa o pool da aplicação. */
  readonly entrevista?: EntrevistaConfig;
  /** O link do painel para começar a configuração (o padrão é o caminho relativo). */
  readonly linkDeComecar?: string;
  /** Relógio do turno em milissegundos (testes injetam). */
  readonly relogio?: () => number;
}

const SEM_LOG: LogSecretaria = { info: () => {}, warn: () => {}, error: () => {} };
const SEM_SAIDA: SaidaCanal = { entregar: async () => undefined };

/** O Modo Dono do ambiente, ou `null` se não há chave da API (desligado). */
export function criarModoDonoDoAmbiente(opcoes: OpcoesModoDonoDoAmbiente = {}): LacoDono | null {
  const base = modeloDoAmbiente({
    ...(opcoes.env === undefined ? {} : { env: opcoes.env }),
    ...(opcoes.fabricaDoModelo === undefined ? {} : { fabricaDoModelo: opcoes.fabricaDoModelo }),
  });
  if (base === null) {
    return null;
  }
  const cofre = opcoes.conversas === undefined || opcoes.acoes === undefined ? obterCofre() : null;
  return criarLacoDono({
    modelo: base.criarModelo(),
    saida: opcoes.saida ?? SEM_SAIDA,
    config: base.config,
    conversas:
      opcoes.conversas ??
      criarModoDonoConversas({ comEmpresa: comEmpresaPadrao, cofre: cofre ?? obterCofre() }),
    acoes:
      opcoes.acoes ??
      criarModoDonoAcoes({ comEmpresa: comEmpresaPadrao, cofre: cofre ?? obterCofre() }),
    configEmpresa: opcoes.configEmpresa ?? criarSecretariaConfig({ comEmpresa: comEmpresaPadrao }),
    entrevista: opcoes.entrevista ?? criarEntrevistaConfig({ comEmpresa: comEmpresaPadrao }),
    ...(opcoes.linkDeComecar === undefined ? {} : { linkDeComecar: opcoes.linkDeComecar }),
    log: opcoes.log ?? SEM_LOG,
    agora: opcoes.relogio ?? Date.now,
  });
}
