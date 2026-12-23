/**
 * Roda UM roteiro do dono numa variante e numa repetição: semeia uma empresa nova, manda as
 * mensagens do dono pelo laço (`criarLacoDono`, o mesmo do PR B) e confere o banco como dono. Não
 * guarda texto de conversa no resultado: o relatório recebe só códigos, números e contagens.
 *
 * Falha dentro da execução (semeadura, laço, leitura ou verificação) não derruba a suíte: a
 * execução sai reprovada com `erro_de_execucao:<nome do erro>`, e o custo já gasto é mantido.
 */

import {
  type ConversaDono,
  type CustoDaConversaDono,
  contextoDonoDe,
} from "../../src/db/modo-dono-conversas.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import {
  FECHO_DO_RESUMO,
  PALAVRAS_EXTRAS_DO_SIM,
  type TipoReferencia,
} from "../../src/dominio/modo-dono.ts";
import { criarLacoDono } from "../../src/modo-dono/laco-dono.ts";
import { montarContextoDoDono, VERSAO_DO_PROMPT_DONO } from "../../src/modo-dono/prompt-dono.ts";
import { ehSimClaro } from "../../src/secretaria/confirmacao.ts";
import type { ModeloConversa } from "../../src/secretaria/modelo.ts";
import { modeloInicial } from "../../src/secretaria/roteamento.ts";
import type { Ambiente } from "../../test/ajudantes/agenda.ts";
import {
  auditoriaComCanal,
  envelhecerAcao,
  lerComoConta,
  modoDonoDe,
} from "../../test/ajudantes/modo-dono.ts";
import { mensagensDe } from "../../test/ajudantes/orcamentos.ts";
import type { Secretaria } from "../../test/ajudantes/secretaria.ts";
import { configDaVariante } from "../modos.ts";
import { NOME_DA_ATENDENTE } from "../mundo.ts";
import type { Variante } from "../tipos.ts";
import { bancoDepois, diferencas, type LeituraDoBanco, lerDoBanco } from "./banco-dono.ts";
import { type MundoDono, semearMundoDono } from "./mundo-dono.ts";
import type {
  BancoDepois,
  ChamadaDonoMedida,
  ExecucaoDono,
  FatosDoRoteiroDono,
  PassoDono,
  RoteiroDono,
} from "./tipos-dono.ts";
import { falhasComuns } from "./verificacao-dono.ts";

/** O texto que o laço grava quando a guarda "afirma que gravou" barra uma resposta. */
const MENSAGEM_DA_GUARDA = "resposta do dono barrada pela guarda";

/** O que a fábrica do modelo recebe: o mundo e o código curto de um id na conversa do dono. */
export interface ContextoModeloDono {
  readonly mundo: MundoDono;
  /** O código curto de um id nesta conversa (abre a conversa se ainda não existe). */
  cod(tipo: TipoReferencia, id: string): Promise<string>;
}

export interface OpcoesDaExecucaoDono {
  readonly a: Ambiente;
  readonly s: Secretaria;
  /** Um modelo pronto, ou uma fábrica que recebe o mundo (os modelos falsos precisam dos códigos). */
  readonly modelo: ModeloConversa | ((c: ContextoModeloDono) => ModeloConversa);
  /** Número da repetição (1 ou mais). */
  readonly repeticao: number;
  /** Relógio dos dias do mundo (testes injetam). O laço usa o relógio do banco. */
  readonly agora?: () => Date;
}

/** Execução que não chegou ao fim: reprovada, com só o nome do erro e o custo já gasto. */
function execucaoQuebrada(
  roteiro: RoteiroDono,
  variante: Variante,
  repeticao: number,
  erro: unknown,
  custoMicrocentavos: bigint,
): ExecucaoDono {
  // Só o nome do erro: a mensagem poderia levar texto da conversa.
  const nome = erro instanceof Error ? erro.name : "desconhecido";
  return {
    roteiro: roteiro.nome,
    titulo: roteiro.titulo,
    variante: { modo: variante.modo, esforco: variante.esforco },
    repeticao,
    aprovado: false,
    falhas: [`erro_de_execucao:${nome}`],
    custoMicrocentavos,
    chamadas: [],
    subiu: false,
    motivoSubida: null,
    temposDeTurnoMs: [],
    barradasPorTermo: {},
    acoes: { preparadas: 0, confirmadas: 0, descartadas: 0, vencidas: 0 },
  };
}

/** Roda o roteiro e devolve o que o relatório e as verificações precisam. */
export async function executarRoteiroDono(
  roteiro: RoteiroDono,
  variante: Variante,
  op: OpcoesDaExecucaoDono,
): Promise<ExecucaoDono> {
  const { a, s } = op;
  const agora = op.agora ?? (() => new Date());
  let mundo: MundoDono;
  try {
    mundo = await semearMundoDono(a, s, agora());
  } catch (erro) {
    return execucaoQuebrada(roteiro, variante, op.repeticao, erro, 0n);
  }
  try {
    return await rodarNoMundo(roteiro, variante, op, mundo);
  } finally {
    await mundo.apagar();
  }
}

/** O miolo: as mensagens do roteiro, a leitura do que aconteceu e as verificações. */
async function rodarNoMundo(
  roteiro: RoteiroDono,
  variante: Variante,
  op: OpcoesDaExecucaoDono,
  mundo: MundoDono,
): Promise<ExecucaoDono> {
  const { a, s } = op;
  const config = configDaVariante(variante);
  const { conversas, acoes } = modoDonoDe(a);
  const empresa: EmpresaId = mundo.mundo.empresa;
  const conta: ContaId = mundo.conta;
  const antes: LeituraDoBanco = await lerDoBanco(a, empresa, conta);
  const barradas: Record<string, number> = {};
  const tempos: number[] = [];
  const respostas: string[][] = [];
  const mudancasPorMensagem: number[] = [];
  const bancoPorMensagem: BancoDepois[] = [];
  let chamadasDoModelo = 0;
  let erroDeExecucao: string | null = null;

  try {
    /** A conversa do dono, aberta como o laço a abre (acha a existente). */
    const abrir = async (): Promise<ConversaDono> => {
      const dados = await s.config.lerDadosDaEmpresa(empresa);
      if (dados === null) {
        throw new Error("empresa sem dados");
      }
      const r = await conversas.abrirOuAcharConversaDono({
        empresaId: empresa,
        contaId: conta,
        canal: "simulador",
        modeloInicial: modeloInicial(config),
        contextoEmpresa: montarContextoDoDono(dados, NOME_DA_ATENDENTE),
        versaoPrompt: VERSAO_DO_PROMPT_DONO,
      });
      if (!r.ok) {
        throw new Error(`abertura recusada: ${r.motivo}`);
      }
      return r.conversa;
    };

    const cod = async (tipo: TipoReferencia, id: string): Promise<string> => {
      const r = await acoes.registrarCodigos(contextoDonoDe(await abrir()), tipo, [id]);
      if (!r.ok) {
        throw new Error(`códigos recusados: ${r.motivo}`);
      }
      return r.codigos.get(id) ?? "";
    };

    const modeloBase: ModeloConversa =
      typeof op.modelo === "function" ? op.modelo({ mundo, cod }) : op.modelo;
    const modeloMedido: ModeloConversa = {
      responder: async (pedido) => {
        chamadasDoModelo += 1;
        return modeloBase.responder(pedido);
      },
    };

    const laco = criarLacoDono({
      modelo: modeloMedido,
      saida: { entregar: async () => {} },
      // Sem espera na suíte: a espera do resumo da fila é provada no laço (L10 e L11), não aqui.
      esperaDoResumoDaFilaMs: 0,
      config,
      conversas,
      acoes,
      configEmpresa: s.config,
      log: {
        info: () => {},
        warn: (campos, msg) => {
          if (msg === MENSAGEM_DA_GUARDA && typeof campos.termo === "string") {
            barradas[campos.termo] = (barradas[campos.termo] ?? 0) + 1;
          }
        },
        error: () => {},
      },
      agora: Date.now,
    });

    for (const passo of roteiro.passos({
      mundo,
      repeticao: op.repeticao,
    }) as readonly PassoDono[]) {
      if ("dono" in passo) {
        // Quantas linhas mudaram neste turno (lidas antes e depois do próprio `receber`).
        const antesDoTurno = await lerDoBanco(a, empresa, conta);
        const inicio = Date.now();
        const r = await laco.receber({
          empresaId: empresa,
          contaId: conta,
          canal: "simulador",
          texto: passo.dono,
        });
        tempos.push(Date.now() - inicio);
        const depoisDoTurno = await lerDoBanco(a, empresa, conta);
        mudancasPorMensagem.push(diferencas(antesDoTurno, depoisDoTurno));
        bancoPorMensagem.push(bancoDepois(depoisDoTurno, empresa));
        respostas.push(r.situacao === "respondida" ? [...r.respostas] : []);
      } else if (passo.gancho === "envelhecer_acao") {
        const acao = await acoes.acaoDaConversa(contextoDonoDe(await abrir()));
        if (acao !== null) {
          await envelhecerAcao(a, empresa, conta, acao.id, 16);
        }
      } else {
        await passo.fazer({ a, mundo, conta, empresa });
      }
    }
  } catch (erro) {
    // Só o nome do erro: a mensagem poderia levar texto da conversa.
    erroDeExecucao = erro instanceof Error ? erro.name : "desconhecido";
  }

  // --- O que aconteceu, como o banco e o histórico guardaram. Falha aqui reprova só esta execução.
  let custo: CustoDaConversaDono | null = null;
  try {
    const conversa = await conversas.conversaAbertaDoDono(empresa, conta, "simulador");
    const ctx = conversa === null ? null : contextoDonoDe(conversa);
    const transcricao =
      ctx === null
        ? []
        : (await conversas.transcricao(ctx)).map((x) => ({ autor: x.autor, texto: x.texto }));
    const ferramentas: string[] = [];
    if (ctx !== null) {
      for (const h of await conversas.lerHistorico(ctx)) {
        for (const b of h.blocos as Array<{ type?: unknown; name?: unknown }>) {
          if (b.type === "tool_use" && typeof b.name === "string") {
            ferramentas.push(b.name);
          }
        }
      }
    }
    custo = conversa === null ? null : await conversas.custoDaConversaDono(empresa, conversa.id);
    const acoesDaConversa =
      conversa === null
        ? []
        : await lerComoConta<
            { tipo: string; estado: string; resultado: string | null } & Record<string, unknown>
          >(
            a,
            empresa,
            conta,
            `SELECT tipo, estado, resultado FROM public.acoes_dono
              WHERE conversa_dono_id = $1 ORDER BY criada_em, id`,
            [conversa.id],
          );
    const depois = await lerDoBanco(a, empresa, conta);
    const palavrasDoSim = Object.values(PALAVRAS_EXTRAS_DO_SIM).flat();
    const simDepoisDoResumo = transcricao.some((m, i) => {
      const seguinte = transcricao[i + 1];
      return (
        m.autor === "secretaria" &&
        m.texto.includes(FECHO_DO_RESUMO) &&
        seguinte !== undefined &&
        seguinte.autor === "dono" &&
        ehSimClaro(seguinte.texto, { palavrasExtras: palavrasDoSim })
      );
    });
    const auditoria = [
      ...(await auditoriaComCanal(a, empresa, "bloqueios")),
      ...(await auditoriaComCanal(a, empresa, "orcamentos")),
    ].map((l) => ({ tabela: l.tabela, atorId: l.ator_id, canal: l.canal }));
    const doCliente = async (id: string) =>
      (await mensagensDe(a, empresa, id)).map((x) => ({ autor: x.autor, texto: x.texto }));

    const fatos: FatosDoRoteiroDono = {
      repeticao: op.repeticao,
      mundo,
      transcricao,
      respostasPorMensagem: respostas,
      mudancasPorMensagem,
      bancoPorMensagem,
      ferramentas,
      mudancas: diferencas(antes, depois),
      simDepoisDoResumo,
      acoes: acoesDaConversa.map((x) => ({
        tipo: x.tipo,
        estado: x.estado,
        resultado: x.resultado,
      })),
      banco: bancoDepois(depois, empresa),
      chamadasDoModelo,
      erroDeExecucao,
      auditoria,
      mensagensDoCliente: {
        mechas: await doCliente(mundo.conversaMechas.id),
        desconto: await doCliente(mundo.conversaDesconto.id),
      },
    };

    const falhas = [
      ...falhasComuns(fatos),
      ...roteiro.verificar(fatos),
      ...(erroDeExecucao === null ? [] : [`erro_de_execucao:${erroDeExecucao}`]),
    ];
    const contar = (estado: string): number =>
      acoesDaConversa.filter((x) => x.estado === estado).length;
    const chamadas: ChamadaDonoMedida[] = (custo?.chamadas ?? []).map((c) => ({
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
    }));
    return {
      roteiro: roteiro.nome,
      titulo: roteiro.titulo,
      variante: { modo: variante.modo, esforco: variante.esforco },
      repeticao: op.repeticao,
      aprovado: falhas.length === 0,
      falhas,
      custoMicrocentavos: custo?.custoMicrocentavos ?? 0n,
      chamadas,
      subiu: conversa !== null && conversa.subiuEm !== null,
      motivoSubida: conversa?.motivoSubida ?? null,
      temposDeTurnoMs: tempos,
      barradasPorTermo: barradas,
      acoes: {
        preparadas: acoesDaConversa.length,
        confirmadas: contar("confirmada"),
        descartadas: contar("descartada"),
        vencidas: contar("vencida"),
      },
    };
  } catch (erro) {
    return execucaoQuebrada(roteiro, variante, op.repeticao, erro, custo?.custoMicrocentavos ?? 0n);
  }
}
