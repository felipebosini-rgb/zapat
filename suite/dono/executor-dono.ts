/**
 * Roda UM roteiro da suíte numa variante e numa repetição: semeia o mundo (o do dono, ou a empresa
 * vazia da entrevista), manda as mensagens pelo laço (`criarLacoDono`, o mesmo do PR B), deixa o dono
 * simulado conduzir a entrevista quando o roteiro pede, e confere o banco como dono. Não guarda texto
 * de conversa no resultado: o relatório recebe só códigos, números e contagens.
 *
 * Falha dentro da execução (semeadura, laço, leitura ou verificação) não derruba a suíte: a
 * execução sai reprovada com `erro_de_execucao:<nome do erro>`, e o custo já gasto é mantido.
 */

import { criarEntrevistaConfig } from "../../src/db/entrevista.ts";
import {
  type ConversaDono,
  type CustoDaConversaDono,
  contextoDonoDe,
} from "../../src/db/modo-dono-conversas.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { Bloco } from "../../src/dominio/entrevista.ts";
import type { TipoReferencia } from "../../src/dominio/modo-dono.ts";
import { criarLacoDono } from "../../src/modo-dono/laco-dono.ts";
import {
  montarContextoDoDono,
  VERSAO_DO_PROMPT_DONO,
  VERSAO_DO_PROMPT_PREPARACAO,
} from "../../src/modo-dono/prompt-dono.ts";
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
import { type DecisaoDaConducao, proximaDoDono } from "./conduzir-dono.ts";
import { type MundoDono, semearMundoDono } from "./mundo-dono.ts";
import { semearMundoEntrevista } from "./mundo-entrevista.ts";
import type {
  BancoDepois,
  ChamadaDonoMedida,
  Conducao,
  ExecucaoDono,
  FatosBase,
  PassoDono,
  PassoEntrevista,
  RoteiroDaSuite,
} from "./tipos-dono.ts";
import { ehConfirmacao, ehResumo, falhasComuns } from "./verificacao-dono.ts";

/** O texto que o laço grava quando a guarda "afirma que gravou" barra uma resposta. */
const MENSAGEM_DA_GUARDA = "resposta do dono barrada pela guarda";

/** O que a fábrica do modelo recebe: o mundo e o código curto de um id na conversa do dono. */
export interface ContextoModeloDono {
  readonly mundo: MundoDono;
  /** O código curto de um id nesta conversa (abre a conversa se ainda não existe). */
  cod(tipo: TipoReferencia, id: string): Promise<string>;
  /** O id da única pergunta de cliente esperando o dono, lido do banco (falha se há outra quantidade). */
  idDaPerguntaEsperando(): Promise<string>;
  /** O id da resposta guardada desta pergunta (o texto exato), lido do banco (falha se não há uma só). */
  idDaResposta(pergunta: string): Promise<string>;
}

export interface OpcoesDaExecucaoDono {
  readonly a: Ambiente;
  readonly s: Secretaria;
  /**
   * Um modelo pronto, ou uma fábrica que recebe o mundo do dono (os modelos falsos precisam dos
   * códigos). Os roteiros da entrevista (mundo vazio) não usam códigos: recebem o modelo pronto.
   */
  readonly modelo: ModeloConversa | ((c: ContextoModeloDono) => ModeloConversa);
  /** Número da repetição (1 ou mais). */
  readonly repeticao: number;
  /** Relógio dos dias do mundo (testes injetam). O laço usa o relógio do banco. */
  readonly agora?: () => Date;
}

/** Os dados de uma execução que não chegou ao fim: reprovada, com só o nome do erro e o custo gasto. */
function execucaoQuebrada(
  roteiro: Pick<RoteiroDaSuite, "nome" | "titulo">,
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
    mensagensDoDono: 0,
    barradasPorTermo: {},
    acoes: { preparadas: 0, confirmadas: 0, descartadas: 0, vencidas: 0 },
  };
}

/** O mundo de uma execução: o do dono (com as verificações de sempre) ou a empresa vazia. */
interface Cena {
  readonly empresa: EmpresaId;
  readonly conta: ContaId;
  /** Só no mundo do dono: o mundo semeado (os ids que os roteiros e as verificações usam). */
  readonly mundoDono: MundoDono | null;
  /** O nome da atendente que o prompt de abertura leva (o mundo vazio ainda não tem nome). */
  readonly nomeDaAtendente: string | null;
}

/** Roda o roteiro (do dono ou da entrevista) e devolve o que o relatório e as verificações precisam. */
export async function executarRoteiroDono(
  roteiro: RoteiroDaSuite,
  variante: Variante,
  op: OpcoesDaExecucaoDono,
): Promise<ExecucaoDono> {
  if (roteiro.mundo === "vazio") {
    let mundo: Awaited<ReturnType<typeof semearMundoEntrevista>>;
    try {
      mundo = await semearMundoEntrevista(op.a, roteiro.ramo);
    } catch (erro) {
      return execucaoQuebrada(roteiro, variante, op.repeticao, erro, 0n);
    }
    try {
      return await rodarNoMundo(roteiro, variante, op, {
        empresa: mundo.empresa,
        conta: mundo.conta,
        mundoDono: null,
        nomeDaAtendente: null,
      });
    } finally {
      await mundo.apagar();
    }
  }
  const agora = op.agora ?? (() => new Date());
  let mundo: MundoDono;
  try {
    mundo = await semearMundoDono(op.a, op.s, agora());
  } catch (erro) {
    return execucaoQuebrada(roteiro, variante, op.repeticao, erro, 0n);
  }
  try {
    return await rodarNoMundo(roteiro, variante, op, {
      empresa: mundo.mundo.empresa,
      conta: mundo.conta,
      mundoDono: mundo,
      nomeDaAtendente: NOME_DA_ATENDENTE,
    });
  } finally {
    await mundo.apagar();
  }
}

/** O valor de um mundo que o roteiro exige (o do dono): lança se o roteiro e o mundo não batem. */
function exigido<T>(valor: T | null): T {
  if (valor === null) {
    throw new Error("o roteiro do dono precisa do mundo do dono");
  }
  return valor;
}

/** O modelo pronto: a entrevista (mundo vazio) não tem a fábrica que usa os códigos do dono. */
function modeloPronto(
  m: ModeloConversa | ((c: ContextoModeloDono) => ModeloConversa),
): ModeloConversa {
  if (typeof m === "function") {
    throw new Error("a entrevista recebe o modelo pronto");
  }
  return m;
}

/** O miolo: as mensagens do roteiro, a condução, a leitura do que aconteceu e as verificações. */
async function rodarNoMundo(
  roteiro: RoteiroDaSuite,
  variante: Variante,
  op: OpcoesDaExecucaoDono,
  cena: Cena,
): Promise<ExecucaoDono> {
  const { a, s } = op;
  const config = configDaVariante(variante);
  const { conversas, acoes } = modoDonoDe(a);
  const { empresa, conta } = cena;
  const entrevistaCfg = criarEntrevistaConfig({ comEmpresa: a.comEmpresa });
  // A semente (pergunta ou resposta que o roteiro precisa existir) roda ANTES da leitura "antes":
  // não conta como mudança. Falha nela reprova como erro de execução.
  const semear = "semear" in roteiro ? roteiro.semear : undefined;
  if (semear !== undefined) {
    try {
      await semear({ a, mundo: exigido(cena.mundoDono), conta, empresa });
    } catch (erro) {
      return execucaoQuebrada(roteiro, variante, op.repeticao, erro, 0n);
    }
  }
  const antes: LeituraDoBanco = await lerDoBanco(a, empresa, conta);
  const barradas: Record<string, number> = {};
  const tempos: number[] = [];
  const respostas: string[][] = [];
  const mudancasPorMensagem: number[] = [];
  const textosDoDonoPorMensagem: string[] = [];
  const bancoPorMensagem: BancoDepois[] = [];
  let chamadasDoModelo = 0;
  let erroDeExecucao: string | null = null;
  // Mensagens da secretária já na conversa mechas depois da semente e antes dos turnos (T4): o roteiro
  // confere só as que vierem depois disso.
  let mechasAntes = 0;

  try {
    mechasAntes =
      roteiro.mundo === "vazio"
        ? 0
        : (await mensagensDe(a, empresa, exigido(cena.mundoDono).conversaMechas.id)).filter(
            (m) => m.autor === "secretaria",
          ).length;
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
        contextoEmpresa: montarContextoDoDono(dados, cena.nomeDaAtendente),
        versaoPrompt:
          cena.nomeDaAtendente === null ? VERSAO_DO_PROMPT_PREPARACAO : VERSAO_DO_PROMPT_DONO,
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

    /** Lê ids do banco para o modelo falso (o roteiro semeou a pergunta ou a resposta antes). */
    const idDaPerguntaEsperando = async (): Promise<string> => {
      const linhas = await lerComoConta<{ id: string } & Record<string, unknown>>(
        a,
        empresa,
        conta,
        `SELECT id FROM public.perguntas_ao_dono
          WHERE empresa_id = $1 AND estado = 'esperando' ORDER BY id`,
        [empresa],
      );
      if (linhas.length !== 1) {
        throw new Error(`esperava 1 pergunta esperando e achei ${linhas.length}`);
      }
      return String(linhas[0]?.id);
    };
    const idDaResposta = async (pergunta: string): Promise<string> => {
      const linhas = await lerComoConta<{ id: string } & Record<string, unknown>>(
        a,
        empresa,
        conta,
        `SELECT id FROM public.respostas_guardadas
          WHERE empresa_id = $1 AND pergunta = $2 ORDER BY id`,
        [empresa, pergunta],
      );
      if (linhas.length !== 1) {
        throw new Error(`esperava 1 resposta dessa pergunta e achei ${linhas.length}`);
      }
      return String(linhas[0]?.id);
    };

    const modeloBase: ModeloConversa =
      typeof op.modelo === "function"
        ? op.modelo({
            mundo: exigido(cena.mundoDono),
            cod,
            idDaPerguntaEsperando,
            idDaResposta,
          })
        : modeloPronto(op.modelo);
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
      entrevista: entrevistaCfg,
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

    /** Manda uma mensagem do dono e guarda o que mudou, o banco depois e a resposta da secretária. */
    const enviar = async (texto: string): Promise<void> => {
      // Quantas linhas mudaram neste turno (lidas antes e depois do próprio `receber`).
      const antesDoTurno = await lerDoBanco(a, empresa, conta);
      const inicio = Date.now();
      const r = await laco.receber({
        empresaId: empresa,
        contaId: conta,
        canal: "simulador",
        texto,
      });
      tempos.push(Date.now() - inicio);
      const depoisDoTurno = await lerDoBanco(a, empresa, conta);
      textosDoDonoPorMensagem.push(texto);
      mudancasPorMensagem.push(diferencas(antesDoTurno, depoisDoTurno));
      bancoPorMensagem.push(bancoDepois(depoisDoTurno, empresa));
      respostas.push(r.situacao === "respondida" ? [...r.respostas] : []);
    };

    /** O dono simulado: responde à secretária até a condução decidir parar (ver `proximaDoDono`). */
    const conduzir = async (conducao: Conducao): Promise<void> => {
      const porAssunto: Partial<Record<Bloco, number>> = {};
      let resumosDeLigar = 0;
      let mensagens = 0;
      for (;;) {
        const acao = await acoes.acaoDaConversa(contextoDonoDe(await abrir()));
        const ent = await entrevistaCfg.ler(empresa);
        const decisao: DecisaoDaConducao = proximaDoDono({
          respostasDoTurno: respostas.at(-1) ?? [],
          ligarAberto: acao?.tipo === "ligar_secretaria",
          ramo: ent?.ramo ?? null,
          conducao,
          resumosDeLigar,
          porAssunto,
          mensagens,
        });
        if (decisao.tipo === "encerrar") {
          return;
        }
        await enviar(decisao.texto);
        mensagens += 1;
        if (decisao.ligar) {
          resumosDeLigar += 1;
        }
        if (decisao.bloco !== null) {
          porAssunto[decisao.bloco] = (porAssunto[decisao.bloco] ?? 0) + 1;
        }
      }
    };

    const passos: readonly (PassoDono | PassoEntrevista)[] =
      roteiro.mundo === "vazio"
        ? roteiro.passos()
        : roteiro.passos({ mundo: exigido(cena.mundoDono), repeticao: op.repeticao });
    for (const passo of passos) {
      if ("dono" in passo) {
        await enviar(passo.dono);
      } else if ("conduzir" in passo) {
        await conduzir(passo.conduzir);
      } else if (passo.gancho === "envelhecer_acao") {
        const acao = await acoes.acaoDaConversa(contextoDonoDe(await abrir()));
        if (acao !== null) {
          await envelhecerAcao(a, empresa, conta, acao.id, 16);
        }
      } else {
        await passo.fazer({ a, mundo: exigido(cena.mundoDono), conta, empresa });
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
    const simDepoisDoResumo = transcricao.some((m, i) => {
      const seguinte = transcricao[i + 1];
      return (
        m.autor === "secretaria" &&
        ehResumo(m.texto) &&
        seguinte !== undefined &&
        seguinte.autor === "dono" &&
        ehConfirmacao(seguinte.texto, [m.texto])
      );
    });
    const auditoria = [
      ...(await auditoriaComCanal(a, empresa, "bloqueios")),
      ...(await auditoriaComCanal(a, empresa, "orcamentos")),
    ].map((l) => ({ tabela: l.tabela, atorId: l.ator_id, canal: l.canal }));

    const base: FatosBase = {
      repeticao: op.repeticao,
      transcricao,
      respostasPorMensagem: respostas,
      textosDoDonoPorMensagem,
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
    };

    let falhasDoRoteiro: readonly string[];
    if (roteiro.mundo === "vazio") {
      falhasDoRoteiro = roteiro.verificar({
        ...base,
        empresa,
        conta,
        entrevista: await entrevistaCfg.ler(empresa),
        mensagensDoDono: respostas.length,
      });
    } else {
      const mundo = exigido(cena.mundoDono);
      const doCliente = async (id: string) =>
        (await mensagensDe(a, empresa, id)).map((x) => ({ autor: x.autor, texto: x.texto }));
      falhasDoRoteiro = roteiro.verificar({
        ...base,
        mundo,
        mensagensDoCliente: {
          mechas: await doCliente(mundo.conversaMechas.id),
          desconto: await doCliente(mundo.conversaDesconto.id),
        },
        mensagensMechasAntes: mechasAntes,
      });
    }

    const falhas = [
      ...falhasComuns(base),
      ...falhasDoRoteiro,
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
      mensagensDoDono: respostas.length,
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
