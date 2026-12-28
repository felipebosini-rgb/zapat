import { createHmac, randomBytes } from "node:crypto";
import type { ConfigMercadoPago } from "../../src/config.ts";
import type { Cofre } from "../../src/db/chaves.ts";
import { criarConferencias } from "../../src/db/conferencias.ts";
import { criarDevolucoes } from "../../src/db/devolucoes.ts";
import type { Executor } from "../../src/db/erros-plataforma.ts";
import { criarFilaPagamentos } from "../../src/db/fila-pagamentos.ts";
import { criarMpConexoes, type MpConexoes } from "../../src/db/mp-conexoes.ts";
import { criarPagamentos } from "../../src/db/pagamentos.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { AmbienteMp } from "../../src/dominio/pagamento.ts";
import {
  type AcessoMp,
  type CamposLog,
  criarAcessoMp,
  type LogPagamento,
} from "../../src/pagamento/acesso.ts";
import { criarConferencia } from "../../src/pagamento/conferencia.ts";
import { criarDevolucao } from "../../src/pagamento/devolucao.ts";
import { criarMercadoPagoFalso, type MercadoPagoFalso } from "../../src/pagamento/falso.ts";
import { criarLacoPagamentos, type LacoPagamentos } from "../../src/pagamento/laco.ts";
import { criarPagamentoOnline, type PagamentoOnline } from "../../src/pagamento/online.ts";
import type { CredencialMp, ProvedorPagamento } from "../../src/pagamento/provedor.ts";
import type { Ambiente } from "./agenda.ts";
import { cofreDeTeste } from "./mercado-pago-banco.ts";

/**
 * Ferramentas da camada de pagamento online (fatia B1, PR B, etapa 3a): o log que se confere campo a
 * campo, as peças montadas sobre o banco de teste e o Mercado Pago falso, e uma conta ligada com chave
 * de verdade (a chave passa pelo cofre, como no app). Sem rede.
 */

/** Uma linha do log capturado. */
export interface LinhaLog {
  readonly nivel: "info" | "warn" | "error";
  readonly campos: CamposLog;
  readonly msg: string;
}

export interface LogCapturado extends LogPagamento {
  readonly linhas: LinhaLog[];
}

/** Log que guarda tudo, para a varredura de segredos. */
export function logCapturado(): LogCapturado {
  const linhas: LinhaLog[] = [];
  const guardar =
    (nivel: LinhaLog["nivel"]) =>
    (campos: CamposLog, msg: string): void => {
      linhas.push({ nivel, campos: { ...campos }, msg });
    };
  return {
    linhas,
    info: guardar("info"),
    warn: guardar("warn"),
    error: guardar("error"),
  };
}

/** Texto de todo o log (para procurar um segredo). */
export function textoDoLog(linhas: readonly LinhaLog[]): string {
  return JSON.stringify(linhas);
}

/**
 * A configuração do Mercado Pago que o painel de teste usa para o `ambiente` dado (modo real, como o
 * painel em produção). O segredo do aviso é o do falso, para `cabecalhosDoAviso` bater.
 */
export function configDeTeste(ambiente: AmbienteMp): ConfigMercadoPago {
  return {
    modo: "real",
    ambiente,
    clientId: "cliente-de-teste",
    clientSecret: "segredo-do-cliente-de-teste",
    segredoAviso: CONFIG_FALSA.segredoAviso,
  };
}

/** O Mercado Pago falso de produção (a conexão da empresa de teste é de produção). */
export function mpFalsoDeProducao(): MercadoPagoFalso {
  return criarMercadoPagoFalso({ ambiente: "producao" });
}

/** Configuração do falso, como `lerConfigMercadoPago` devolve em modo falso. */
export const CONFIG_FALSA: ConfigMercadoPago = {
  modo: "falso",
  ambiente: "teste",
  segredoAviso: "segredo-de-teste",
};

/** O `Executor` da fila: o pool do ambiente (o app roda assim). */
export function executorDe(a: Ambiente): Executor {
  return {
    query: (texto, valores) => a.pool.query(texto, valores),
  };
}

/** Liga a conta `mpUsuario` do falso para a empresa, com chave, e devolve o id da conexão. */
export async function ligarComChave(
  a: Ambiente,
  mp: MercadoPagoFalso,
  empresa: EmpresaId,
  mpUsuario = "1234567890",
): Promise<{ conexaoId: string; credencial: CredencialMp }> {
  const credencial = mp.controle.credencial(mpUsuario);
  const conexoes = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre: cofreDeTeste(a) });
  const { conexaoId } = await conexoes.ligar(empresa, a.ator, credencial);
  return { conexaoId, credencial };
}

/** As peças de pagamento sobre o banco de teste e o provedor dado (como `criarPagamentoOnline` monta). */
export interface Pecas {
  readonly conexoes: MpConexoes;
  readonly acesso: AcessoMp;
  readonly conferencia: ReturnType<typeof criarConferencia>;
  readonly devolucao: ReturnType<typeof criarDevolucao>;
  readonly laco: LacoPagamentos;
  readonly pagamentos: ReturnType<typeof criarPagamentos>;
  readonly conferencias: ReturnType<typeof criarConferencias>;
  readonly devolucoes: ReturnType<typeof criarDevolucoes>;
  readonly fila: ReturnType<typeof criarFilaPagamentos>;
}

export function pecasDePagamento(
  a: Ambiente,
  provedor: ProvedorPagamento,
  log: LogPagamento,
  o: {
    prazoMs?: number;
    intervaloMs?: number;
    simultaneas?: number;
    /** Ambiente da configuração (o do painel). Padrão: produção, como as contas de `ligarComChave`. */
    ambiente?: AmbienteMp;
  } = {},
): Pecas {
  const cofre: Cofre = cofreDeTeste(a);
  const conexoes = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre });
  const pagamentos = criarPagamentos({ comEmpresa: a.comEmpresa });
  const conferencias = criarConferencias({ comEmpresa: a.comEmpresa });
  const devolucoes = criarDevolucoes({ comEmpresa: a.comEmpresa });
  const fila = criarFilaPagamentos({ executor: executorDe(a) });
  const acesso = criarAcessoMp({ conexoes, provedor, ambiente: o.ambiente ?? "producao" });
  const conferencia = criarConferencia({
    conferencias,
    pagamentos,
    acesso,
    provedor,
    log,
    ...(o.prazoMs === undefined ? {} : { prazoMs: o.prazoMs }),
  });
  const devolucao = criarDevolucao({
    devolucoes,
    acesso,
    provedor,
    log,
    ...(o.prazoMs === undefined ? {} : { prazoMs: o.prazoMs }),
  });
  const laco = criarLacoPagamentos({
    fila,
    pagamentos,
    conferencia,
    devolucao,
    acesso,
    conexoes,
    log,
    ...(o.intervaloMs === undefined ? {} : { intervaloMs: o.intervaloMs }),
    ...(o.simultaneas === undefined ? {} : { simultaneas: o.simultaneas }),
  });
  return {
    conexoes,
    acesso,
    conferencia,
    devolucao,
    laco,
    pagamentos,
    conferencias,
    devolucoes,
    fila,
  };
}

/**
 * O pagamento online de verdade, sobre o banco de teste e o provedor dado. `urlBase` é a do painel do
 * teste da web (a mesma do servidor), para os endereços de volta baterem com as rotas de verdade.
 */
export function pagamentoOnlineDeTeste(
  a: Ambiente,
  provedor: ProvedorPagamento,
  log: LogPagamento,
  relogio: () => Date = () => new Date(),
  urlBase = "https://painel.teste.exemplo",
  ambiente: AmbienteMp = "producao",
): PagamentoOnline {
  return criarPagamentoOnline({
    config: configDeTeste(ambiente),
    urlBase,
    comEmpresa: a.comEmpresa,
    cofre: cofreDeTeste(a),
    executor: executorDe(a),
    provedor,
    relogio,
    log,
  });
}

/**
 * Os cabeçalhos de um aviso que o MP assinaria (o mesmo texto que `assinaturaValida` confere, com o
 * segredo da configuração de teste). `agora` é o relógio do aviso; por padrão, o de agora.
 */
export function cabecalhosDoAviso(
  mpPagamento: string,
  o: { agora?: Date; requestId?: string; segredo?: string } = {},
): Record<string, string> {
  const agora = o.agora ?? new Date();
  const ts = String(Math.floor(agora.getTime() / 1000));
  const requestId = o.requestId ?? randomBytes(8).toString("hex");
  const texto = `id:${mpPagamento.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const v1 = createHmac("sha256", o.segredo ?? CONFIG_FALSA.segredoAviso)
    .update(texto)
    .digest("hex");
  return { "x-signature": `ts=${ts},v1=${v1}`, "x-request-id": requestId };
}

/**
 * O falso que autoriza a conta escolhida: guarda o desafio do último endereço de autorização. O
 * `codigoDe` devolve o código que o MP daria se o dono autorizasse essa conta no último endereço.
 */
export function falsoComEscolha(mp: MercadoPagoFalso): {
  readonly provedor: ProvedorPagamento;
  codigoDe(mpUsuario: string): string;
} {
  let desafio = "";
  const provedor: ProvedorPagamento = {
    ...mp,
    urlDeAutorizacao(p) {
      desafio = p.desafio;
      return mp.urlDeAutorizacao(p);
    },
  };
  return {
    provedor,
    codigoDe: (mpUsuario) => mp.controle.codigoPara(mpUsuario, desafio),
  };
}

/**
 * Inicia a ligação da conta escolhida pela fachada e devolve o `state` do endereço e o `code` que a
 * volta do MP traria para essa conta (o código sai depois do endereço, que guarda o desafio).
 */
export async function iniciarVolta(
  online: PagamentoOnline,
  escolha: ReturnType<typeof falsoComEscolha>,
  empresa: EmpresaId,
  d: { readonly conta: ContaId; readonly sessao: Buffer; readonly mpUsuario: string },
): Promise<{ readonly estado: string; readonly codigo: string }> {
  const { url } = await online.iniciarLigacao(empresa, { contaId: d.conta, sessaoHash: d.sessao });
  const estado = new URL(url).searchParams.get("state") ?? "";
  return { estado, codigo: escolha.codigoDe(d.mpUsuario) };
}
