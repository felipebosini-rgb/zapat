import { type ConfigAmbienteSecretaria, lerConfigSecretaria } from "../../src/config.ts";
import type { Respostas } from "../../src/db/respostas.ts";
import type { Conversa } from "../../src/db/secretaria-conversas.ts";
import { criarSecretariaLigar } from "../../src/db/secretaria-ligar.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import {
  criarSecretaria,
  type LogSecretaria,
  type MensagemRecebida,
  type ResultadoReceber,
  type Secretaria as SecretariaDoCanal,
} from "../../src/secretaria/canal.ts";
import type { PedidoModelo } from "../../src/secretaria/modelo.ts";
import { type Ambiente, sp } from "./agenda.ts";
import type { MundoLink } from "./link-marcacao.ts";
import { criarModeloFalso, type ModeloFalso, type Passo } from "./modelo-falso.ts";
import { mundoSecretaria, type Secretaria, telefoneTeste } from "./secretaria.ts";

/** Montagem comum dos testes do laço: mundo, configuração da atendente, modelo falso e secretária. */

export interface LinhaDeLog {
  readonly nivel: "info" | "warn" | "error";
  readonly campos: Record<string, string | number | boolean>;
  readonly msg: string;
}

export interface MundoDoLaco {
  readonly m: MundoLink;
  readonly s: Secretaria;
  readonly secretaria: SecretariaDoCanal;
  readonly modelo: ModeloFalso;
  readonly config: ConfigAmbienteSecretaria;
  /** Mensagens entregues à saída do canal. */
  readonly saidas: Array<{ conversaId: string; texto: string }>;
  readonly logs: LinhaDeLog[];
  /** Relógio injetado (milissegundos); o teste avança à vontade. */
  readonly relogio: { ms: number };
  enviar(texto: string, o?: Partial<MensagemRecebida>): Promise<ResultadoReceber>;
  /** A conversa do telefone (a única do teste), lida do banco. */
  conversa(telefone?: string): Promise<Conversa>;
}

export interface OpcoesMundoDoLaco {
  /** Variáveis de ambiente da secretária (estratégia, teto...). */
  readonly env?: Record<string, string>;
  readonly tom?: "formal" | "informal";
  readonly informarPrecos?: boolean;
  readonly informacoesNegocio?: string | null;
  readonly mundo?: MundoLink;
  /** Troca a saída do canal (por padrão só registra). */
  readonly entregar?: (conversaId: string, texto: string) => Promise<void>;
  /** Como o aviso das guardas volta ao modelo (padrão do laço: `system`). */
  readonly avisoDasGuardas?: "system" | "user";
  /** A situação da secretária (R20); padrão: lida do banco do teste. */
  readonly situacao?: (empresaId: EmpresaId) => Promise<{ readonly atende: boolean }>;
  /** As respostas do negócio (fatia 2.1c-3). Padrão: sem respostas (como os testes antigos). */
  readonly respostas?: Respostas | undefined;
}

export async function montarMundoDoLaco(
  a: Ambiente,
  s: Secretaria,
  roteiro: readonly Passo[],
  o: OpcoesMundoDoLaco = {},
): Promise<MundoDoLaco> {
  const m = o.mundo ?? (await mundoSecretaria(a));
  const salvou = await s.config.salvarConfigSecretaria(m.empresa, a.ator, {
    nomeAtendente: "Ana",
    tom: o.tom ?? "informal",
    informarPrecos: o.informarPrecos ?? true,
    informacoesNegocio: o.informacoesNegocio ?? "Atendemos de segunda a sábado. Aceitamos Pix.",
  });
  if (!salvou.ok) {
    throw new Error("configuração da atendente recusada");
  }
  const config = lerConfigSecretaria(o.env ?? {});
  const modelo = criarModeloFalso(roteiro);
  const saidas: MundoDoLaco["saidas"] = [];
  const logs: LinhaDeLog[] = [];
  const relogio = { ms: 1_000_000 };
  const registrar =
    (nivel: LinhaDeLog["nivel"]): LogSecretaria[typeof nivel] =>
    (campos, msg) => {
      logs.push({ nivel, campos: { ...campos }, msg });
    };
  const secretaria = criarSecretaria({
    modelo,
    saida: {
      entregar: async (conversaId, texto) => {
        saidas.push({ conversaId, texto });
        await o.entregar?.(conversaId, texto);
      },
    },
    config,
    conversas: s.conversas,
    agenda: s.agenda,
    configEmpresa: s.config,
    log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
    relogio: () => relogio.ms,
    ...(o.avisoDasGuardas === undefined ? {} : { avisoDasGuardas: o.avisoDasGuardas }),
    ...(o.respostas === undefined ? {} : { respostas: o.respostas }),
    situacao: o.situacao ?? criarSecretariaLigar({ comEmpresa: a.comEmpresa }).lerSituacao,
  });
  return {
    m,
    s,
    secretaria,
    modelo,
    config,
    saidas,
    logs,
    relogio,
    enviar: (texto, extra = {}) =>
      secretaria.receber({
        empresaId: m.empresa,
        canal: "simulador",
        telefone: telefoneTeste(1),
        texto,
        ...extra,
      }),
    conversa: async (telefone = telefoneTeste(1)) => {
      const r = await s.conversas.abrirOuAcharConversa({
        empresaId: m.empresa,
        canal: "simulador",
        telefone,
        modeloInicial: config.modeloPadrao,
        contextoEmpresa: "x",
        versaoPrompt: "x",
      });
      if (!r.ok) {
        throw new Error("conversa não encontrada");
      }
      return r.conversa;
    },
  };
}

/** O JSON do conteúdo de um resultado de ferramenta numa mensagem do pedido. */
export function resultadosDoPedido(
  pedido: PedidoModelo,
  indiceDaMensagem = -1,
): Array<{ conteudo: Record<string, unknown>; erro: boolean }> {
  const mensagem = pedido.mensagens.at(indiceDaMensagem);
  return (mensagem?.blocos ?? [])
    .filter((b) => b.type === "tool_result")
    .map((b) => ({
      conteudo: JSON.parse(String(b.content)) as Record<string, unknown>,
      erro: b.is_error === true,
    }));
}

/** A entrada pronta de `propor_agendamento` para `dia` `hora` (São Paulo). */
export const proporEm = (m: MundoLink, dia: string, hora: string, nome = "Maria da Silva") => ({
  servico_id: m.servico,
  profissional_id: m.profissional,
  inicio: sp(dia, hora).toISOString(),
  nome_cliente: nome,
});
