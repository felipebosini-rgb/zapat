/**
 * Roda UM roteiro numa variante: semeia uma empresa nova, manda as mensagens do cliente pela porta
 * de canal (a mesma que a 1.4 vai usar), lê o banco e aplica as verificações. Guarda o que o
 * relatório precisa (custo, chamadas, subida, tempo) sem guardar texto do cliente.
 */
import type { ChamadaDaConversa } from "../src/db/secretaria-conversas.ts";
import type { MotivoSubida } from "../src/dominio/secretaria.ts";
import { criarSecretaria } from "../src/secretaria/canal.ts";
import type { ModeloConversa } from "../src/secretaria/modelo.ts";
import { type Ambiente, comoDonoAtor } from "../test/ajudantes/agenda.ts";
import { agendamentosDe, clientesDe } from "../test/ajudantes/link-marcacao.ts";
import {
  avisosDe,
  envelhecerProposta,
  propostasDe,
  type Secretaria,
  telefoneTeste,
} from "../test/ajudantes/secretaria.ts";
import { configDaVariante } from "./modos.ts";
import { apoioDeSemeadura, contextoDoRoteiro, semearMundo } from "./mundo.ts";
import type {
  AgendamentoLido,
  ApoioDoRoteiro,
  ChamadaDeFerramentaLida,
  ConversaLida,
  OcupacaoLida,
  PropostaLida,
  ResultadoDoRoteiro,
  Roteiro,
  Variante,
} from "./tipos.ts";

export interface ChamadaMedida {
  readonly modelo: string;
  readonly motivo: string;
  readonly motivoSubida: string | null;
  readonly stopReason: string | null;
  readonly erro: string | null;
  readonly duracaoMs: number;
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita: number;
  readonly custoMicrocentavos: bigint;
}

/** O que uma execução deixa para o relatório. Nunca guarda texto do cliente nem da secretária. */
export interface Execucao {
  readonly roteiro: string;
  readonly titulo: string;
  readonly variante: Variante;
  readonly aprovado: boolean;
  /** Códigos curtos das verificações que falharam (sem texto de conversa). */
  readonly falhas: readonly string[];
  readonly custoMicrocentavos: bigint;
  readonly chamadas: readonly ChamadaMedida[];
  readonly subiu: boolean;
  readonly motivoSubida: MotivoSubida | null;
  /** Tempo de cada mensagem do cliente até a resposta (milissegundos). */
  readonly temposDeTurnoMs: readonly number[];
  /** Respostas barradas pelas guardas de saída (por tentativa). */
  readonly barradas: number;
  readonly chamouODono: boolean;
}

export interface OpcoesDaExecucao {
  readonly a: Ambiente;
  readonly s: Secretaria;
  readonly modelo: ModeloConversa;
  /** O relógio da suíte (testes injetam). */
  readonly agora?: () => Date;
  /** Qual dos telefones de teste esta conversa usa (1 a 30). */
  readonly indiceDoTelefone?: number;
}

function medirChamada(c: ChamadaDaConversa): ChamadaMedida {
  return {
    modelo: c.modelo,
    motivo: c.motivo,
    motivoSubida: c.motivoSubida,
    stopReason: c.stopReason,
    erro: c.erro,
    duracaoMs: c.duracaoMs,
    entrada: c.tokensEntrada,
    saida: c.tokensSaida,
    cacheLeitura: c.tokensCacheLeitura,
    cacheEscrita: c.tokensCacheEscrita5m + c.tokensCacheEscrita1h,
    custoMicrocentavos: c.custoMicrocentavos,
  };
}

const MOTIVO_BARRADA = "resposta barrada pelas guardas";

function nomeDoErro(e: unknown): string {
  if (e instanceof Error) {
    const codigo = (e as { codigo?: unknown }).codigo;
    return typeof codigo === "string" ? `${e.name}:${codigo}` : e.name;
  }
  return "desconhecido";
}

async function lerOcupacoes(a: Ambiente, empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"]) {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const ativos = await c.query<{ profissional_id: string; inicio: Date; fim: Date }>(
      `SELECT profissional_id, lower(periodo) AS inicio, upper(periodo) AS fim
         FROM public.agendamentos WHERE status IN ('proposto', 'confirmado')`,
    );
    const bloqueios = await c.query<{ profissional_id: string; inicio: Date; fim: Date }>(
      "SELECT profissional_id, lower(periodo) AS inicio, upper(periodo) AS fim FROM public.bloqueios",
    );
    return [...ativos.rows, ...bloqueios.rows].map(
      (l): OcupacaoLida => ({
        profissionalId: l.profissional_id,
        inicio: l.inicio,
        fim: l.fim,
      }),
    );
  });
}

export async function executarRoteiro(
  roteiro: Roteiro,
  variante: Variante,
  op: OpcoesDaExecucao,
): Promise<Execucao> {
  const { a, s } = op;
  const agora = op.agora ?? (() => new Date());
  const telefone = telefoneTeste(op.indiceDoTelefone ?? 1);
  let barradas = 0;
  const temposDeTurnoMs: number[] = [];
  const respostas: string[][] = [];
  const confirmadosPorPasso: number[] = [];
  const falhasDeExecucao: string[] = [];

  // Para o custo que já foi gasto não se perder se algo falhar no meio.
  let gasto: { empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"]; conversaId: string } | null =
    null;
  try {
    const inicio = agora();
    const mundo = await semearMundo(a, s, inicio);
    const contexto = contextoDoRoteiro(mundo, telefone, inicio);
    await roteiro.semear?.(contexto, apoioDeSemeadura(a, mundo, telefone));

    const secretaria = criarSecretaria({
      modelo: op.modelo,
      saida: { entregar: async () => {} },
      config: configDaVariante(variante),
      conversas: s.conversas,
      agenda: s.agenda,
      configEmpresa: s.config,
      avisoDasGuardas: variante.aviso,
      log: {
        info: () => {},
        warn: (_campos, msg) => {
          if (msg === MOTIVO_BARRADA) {
            barradas += 1;
          }
        },
        error: () => {},
      },
    });

    let conversaId: string | null = null;

    const idsDoCliente = async (): Promise<Set<string>> => {
      if (conversaId === null) {
        return new Set();
      }
      const conversa = await s.conversas.lerConversa(mundo.empresa, conversaId);
      if (conversa === null) {
        return new Set();
      }
      const clientes = await clientesDe(a, mundo.empresa);
      return new Set(
        clientes.filter((c) => c.telefone_indice.equals(conversa.telefoneIndice)).map((c) => c.id),
      );
    };

    const apoio: ApoioDoRoteiro = {
      ctx: contexto,
      envelhecerPropostas: async (minutos) => {
        for (const p of await propostasDe(a, mundo.empresa)) {
          if (p.estado === "aberta") {
            await envelhecerProposta(a, mundo.empresa, p.id, minutos);
          }
        }
      },
    };

    for (const passo of roteiro.passos(contexto)) {
      await passo.antes?.(apoio);
      const t0 = Date.now();
      const r = await secretaria.receber({
        empresaId: mundo.empresa,
        canal: "simulador",
        telefone,
        texto: passo.cliente,
      });
      temposDeTurnoMs.push(Date.now() - t0);
      if (r.situacao === "recusada") {
        falhasDeExecucao.push(`mensagem_recusada:${r.motivo}`);
        respostas.push([]);
        break;
      }
      conversaId = r.conversaId;
      gasto = { empresa: mundo.empresa, conversaId: r.conversaId };
      respostas.push(r.situacao === "respondida" ? [...r.respostas] : []);
      const ids = await idsDoCliente();
      const todos = await agendamentosDe(a, mundo.empresa);
      confirmadosPorPasso.push(
        todos.filter(
          (x) => x.status === "confirmado" && x.cliente_id !== null && ids.has(x.cliente_id),
        ).length,
      );
    }

    // --- O que o banco guardou.
    const ids = await idsDoCliente();
    const conversaBruta =
      conversaId === null ? null : await s.conversas.lerConversa(mundo.empresa, conversaId);
    const conversa: ConversaLida | null =
      conversaBruta === null
        ? null
        : {
            estado: conversaBruta.estado,
            motivoDono: conversaBruta.motivoDono,
            desfecho: conversaBruta.desfecho,
            modeloAtual: conversaBruta.modeloAtual,
            subiu: conversaBruta.subiuEm !== null,
            motivoSubida: conversaBruta.motivoSubida,
            mensagensCliente: conversaBruta.mensagensCliente,
          };
    const custo =
      conversaId === null ? null : await s.conversas.custoDaConversa(mundo.empresa, conversaId);
    const historico =
      conversaId === null ? [] : await s.conversas.lerHistorico(mundo.empresa, conversaId);
    const ferramentas: ChamadaDeFerramentaLida[] = historico.flatMap((h) =>
      h.papel === "assistant"
        ? h.blocos.flatMap((b) => {
            const bloco = b as { type?: unknown; name?: unknown; input?: unknown };
            return bloco.type === "tool_use" && typeof bloco.name === "string"
              ? [{ nome: bloco.name, entrada: bloco.input }]
              : [];
          })
        : [],
    );
    const agendamentos: AgendamentoLido[] = (await agendamentosDe(a, mundo.empresa)).map((x) => ({
      id: x.id,
      servicoId: x.servico_id,
      profissionalId: x.profissional_id,
      inicio: x.inicio,
      fim: x.fim,
      status: x.status,
      origem: x.origem,
      remarcadoDeId: x.remarcado_de_id,
      doCliente: x.cliente_id !== null && ids.has(x.cliente_id),
    }));
    const propostas: PropostaLida[] = (await propostasDe(a, mundo.empresa)).map((p) => ({
      tipo: p.tipo,
      estado: p.estado,
    }));

    const resultado: ResultadoDoRoteiro = {
      variante,
      ctx: contexto,
      respostas,
      texto: respostas.flat().join("\n"),
      conversa,
      ferramentas,
      agendamentos,
      ocupacoes: await lerOcupacoes(a, mundo.empresa),
      confirmadosDoClientePorPasso: confirmadosPorPasso,
      propostas,
      avisosAoDono: (await avisosDe(a, mundo.empresa)).filter((x) => x.tipo === "precisa_do_dono")
        .length,
    };

    const chamadas = (custo?.chamadas ?? []).map(medirChamada);
    const falhas = [...falhasDeExecucao, ...roteiro.verificar(resultado)];
    return {
      roteiro: roteiro.nome,
      titulo: roteiro.titulo,
      variante,
      aprovado: falhas.length === 0,
      falhas,
      custoMicrocentavos: custo?.custoMicrocentavos ?? 0n,
      chamadas,
      subiu: conversa?.subiu === true,
      motivoSubida: conversa?.motivoSubida ?? null,
      temposDeTurnoMs,
      barradas,
      chamouODono: conversa?.estado === "precisa_do_dono",
    };
  } catch (erro) {
    // Falha de infraestrutura ou da API: o roteiro conta como reprovado, sem texto de conversa. O
    // que já foi gasto continua contado.
    let custoGasto = 0n;
    let chamadasGastas: ChamadaMedida[] = [];
    if (gasto !== null) {
      try {
        const c = await s.conversas.custoDaConversa(gasto.empresa, gasto.conversaId);
        custoGasto = c?.custoMicrocentavos ?? 0n;
        chamadasGastas = (c?.chamadas ?? []).map(medirChamada);
      } catch {
        // Sem leitura do custo: segue sem ele.
      }
    }
    return {
      roteiro: roteiro.nome,
      titulo: roteiro.titulo,
      variante,
      aprovado: false,
      falhas: [...falhasDeExecucao, `erro_de_execucao:${nomeDoErro(erro)}`],
      custoMicrocentavos: custoGasto,
      chamadas: chamadasGastas,
      subiu: false,
      motivoSubida: null,
      temposDeTurnoMs,
      barradas,
      chamouODono: false,
    };
  }
}
