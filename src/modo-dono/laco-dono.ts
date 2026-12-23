/**
 * O laço do dono (plano 7 e 9): recebe a mensagem do DONO (conta achada pelo banco, nunca pelo
 * texto), pega a vez da conversa, resolve o "sim" ANTES de qualquer chamada ao modelo, chama o
 * modelo com as 22 ferramentas e entrega a resposta. Quem manda é o backend:
 *
 *  - R17: o "sim" é conferido pelo sistema (`confirmacao-dono.ts`): a ação guardada no banco é a que
 *    executa, com os dados que o dono viu; o modelo NÃO é chamado no turno do "sim". Qualquer outra
 *    resposta descarta o resumo (comando novo cancela o anterior). Quando uma ferramenta `preparar_`
 *    dá certo, o turno acaba e o dono recebe o resumo escrito pelo SISTEMA (o `preparar*` já o
 *    gravou como mensagem da secretária na mesma transação da ação: aqui ele só é entregue e vai
 *    ao histórico como `assistant`);
 *  - empresa, conta e conversa vêm SEMPRE da conversa (`contextoDonoDe`), nunca do modelo (R2, R16);
 *  - limites por turno: 8 chamadas ao modelo, 12 ferramentas, 3 turnos seguidos, 150 s;
 *  - M7: erro, recusa ou `max_tokens` do Haiku refaz a chamada UMA vez no Sonnet; do Sonnet, texto
 *    fixo ("use o painel": o dono não chama a si mesmo); M8: teto por pessoa e janela de 24 horas,
 *    conferido antes de cada chamada; M9: uma linha em `chamadas_dono` por chamada;
 *  - o histórico do modelo só cresce e sempre alterna `user`/`assistant` (o `system` vem logo depois
 *    de uma `user`); o texto de um turno que acabou sem o modelo entra como `assistant`;
 *  - tudo fica fora de `conversas`: não conta no plano (R11) nem aparece na caixa de clientes;
 *  - o log leva só ids e códigos: nunca texto de conversa, entrada de ferramenta, bloco do modelo,
 *    resumo ou nome de cliente; nada aqui lê `e.message`.
 */
import type { ConfigAmbienteSecretaria } from "../config.ts";
import type { ModoDonoAcoes } from "../db/modo-dono-acoes.ts";
import {
  contextoDonoDe,
  type MensagemPendenteDono,
  type ModoDonoConversas,
  type VezDono,
} from "../db/modo-dono-conversas.ts";
import type { SecretariaConfig } from "../db/secretaria-config.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  AVISO_AFIRMA_QUE_GRAVOU,
  AVISO_FILA_DESCARTADA,
  AVISO_RESUMO_DESCARTADO,
  ErroModoDono,
  ESPERA_DO_RESUMO_DA_FILA_MS,
  escolherDaFila,
  type FilaDaAcao,
  PROXIMO_PASSO_NA_FILA,
  TEXTO_ACAO_INTERROMPIDA,
  TEXTO_ACAO_VENCIDA,
  TEXTO_ERRO_DO_MODELO_DONO,
  TEXTO_FILA_DESCARTADA,
  TEXTO_GUARDA_DONO,
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_LIMITE_DO_TURNO_DONO,
  TEXTO_PEDIDO_SEM_RESUMO,
  TEXTO_RESPOSTA_DONO_NAO_ENVIADA,
  TEXTO_SIM_CEDO,
  TURNO_DONO_MAX_MS,
  textoDoTeto,
} from "../dominio/modo-dono.ts";
import {
  type Canal,
  MAX_CHAMADAS_MODELO_POR_TURNO,
  MAX_FERRAMENTAS_POR_TURNO,
  MAX_TURNOS_SEGUIDOS,
  type MotivoChamada,
  type MotivoSubida,
} from "../dominio/secretaria.ts";
import type { LogSecretaria, SaidaCanal } from "../secretaria/canal.ts";
import {
  type BlocoOpaco,
  ErroModelo,
  type MensagemModelo,
  type ModeloConversa,
  type PapelMensagem,
  type PedidoModelo,
  type RespostaModelo,
  USO_ZERO,
  type UsoModelo,
} from "../secretaria/modelo.ts";
import {
  custoNanoUsd,
  custoNanoUsdMaisCaro,
  custoPiorCasoNanoUsd,
  modeloTemPreco,
} from "../secretaria/precos.ts";
import {
  type ChamadaDeFerramenta,
  ehFerramentaRepetida,
  esforcoDoModelo,
  gatilhoDeMensagem,
  gatilhoDeRecusas,
  modeloInicial,
  podeSubir,
} from "../secretaria/roteamento.ts";
import { ehSimDoDono, sucedeOResumo } from "./confirmacao-dono.ts";
import {
  DEFINICOES_FERRAMENTAS_DONO,
  ehVezPerdidaDono,
  executarFerramentaDono,
  NOMES_QUE_PREPARAM,
  VezPerdidaNoTurnoDono,
} from "./ferramentas-dono.ts";
import { aplicarGuardaDono } from "./guardas-dono.ts";
import {
  blocosDoDono,
  linhaDeContextoDono,
  montarContextoDoDono,
  montarSistemaDono,
  VERSAO_DO_PROMPT_DONO,
} from "./prompt-dono.ts";

/** Uma mensagem do dono, já com a conta achada pelo banco (R16). */
export interface MensagemDono {
  readonly empresaId: EmpresaId;
  /** A conta do dono (achada pelo número, ou a da sessão no simulador): nunca do texto. */
  readonly contaId: ContaId;
  readonly canal: Canal;
  /** Até 4.000 caracteres; o backend valida. */
  readonly texto: string;
  /** Id da mensagem na Meta (R6, a partir da 1.4): repetido não gera outra resposta. */
  readonly idExterno?: string;
  /** Índice cego do telefone pessoal (32 bytes): obrigatório no WhatsApp, proibido no simulador. */
  readonly telefoneIndice?: Buffer;
}

export type ResultadoReceberDono =
  | {
      readonly situacao: "respondida";
      readonly conversaDonoId: string;
      readonly respostas: readonly string[];
    }
  /** Outro processo tem a vez do turno: a mensagem já está gravada e será tratada por ele. */
  | { readonly situacao: "na_fila"; readonly conversaDonoId: string }
  | {
      readonly situacao: "recusada";
      readonly motivo:
        | "desligada"
        | "nao_configurada"
        | "dado_invalido"
        | "limite_simulador"
        | "duplicada"
        /** A conta não é dona ativa da empresa (nem administrador no simulador). */
        | "sem_permissao";
    };

export interface LacoDono {
  receber(m: MensagemDono): Promise<ResultadoReceberDono>;
}

export interface OpcoesLacoDono {
  readonly modelo: ModeloConversa;
  readonly saida: SaidaCanal;
  /** A mesma configuração da secretária (modelos, esforço, câmbio, `maxTokens`, teto e alerta). */
  readonly config: ConfigAmbienteSecretaria;
  readonly conversas: ModoDonoConversas;
  readonly acoes: ModoDonoAcoes;
  readonly configEmpresa: SecretariaConfig;
  readonly log: LogSecretaria;
  /** Milissegundos desde qualquer origem fixa (o turno desiste aos 150 s). */
  readonly agora: () => number;
  /**
   * Espera, a partir da criação de uma ação da fila, dentro da qual um "sim" não vale (D75).
   * Padrão: `ESPERA_DO_RESUMO_DA_FILA_MS`. Só os testes e a suíte passam outro valor.
   */
  readonly esperaDoResumoDaFilaMs?: number;
}

type Campos = Record<string, string | number | boolean>;

/** Como um turno terminou: `parar` impede o laço externo de pegar mais mensagens. */
interface FimDoTurno {
  readonly parar: boolean;
}

function textoDosBlocos(blocos: readonly BlocoOpaco[]): string {
  return blocos
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n")
    .trim();
}

function usosDeFerramenta(blocos: readonly BlocoOpaco[]): BlocoOpaco[] {
  return blocos.filter((b) => b.type === "tool_use");
}

function ehObjetoSimples(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/**
 * D90: a recusada é a mesma `preparar_` da aceita, corrigida: mesmo nome, todo campo dela existe na
 * aceita com o mesmo valor, e o único dado a mais da aceita é o `profissional`. Outro campo faltando
 * (as horas, o serviço, o texto) pode ser outro pedido do dono, e avisa. Valor igual é comparado por
 * `JSON.stringify` de cada campo.
 */
function ehCorrecaoDaMesma(
  recusada: { nome: string; entrada: unknown },
  aceita: { nome: string; entrada: unknown },
): boolean {
  const antes = recusada.entrada;
  const depois = aceita.entrada;
  if (recusada.nome !== aceita.nome || !ehObjetoSimples(antes) || !ehObjetoSimples(depois)) {
    return false;
  }
  return (
    Object.entries(antes).every(
      ([campo, valor]) =>
        Object.hasOwn(depois, campo) && JSON.stringify(valor) === JSON.stringify(depois[campo]),
    ) &&
    Object.keys(depois).every((campo) => campo === "profissional" || Object.hasOwn(antes, campo))
  );
}

/** Monta o laço do dono. Nada aqui importa o SDK: só a porta do modelo. */
export function criarLacoDono(o: OpcoesLacoDono): LacoDono {
  const { conversas, acoes, config } = o;
  const esperaDoResumo = o.esperaDoResumoDaFilaMs ?? ESPERA_DO_RESUMO_DA_FILA_MS;

  // -------------------------------------------------------------------------------------------
  // Um turno
  // -------------------------------------------------------------------------------------------

  async function executarTurno(
    vez: VezDono,
    pendentes: readonly MensagemPendenteDono[],
    respostas: string[],
  ): Promise<FimDoTurno> {
    const empresaId = vez.empresaId;
    const conversaId = vez.conversaDonoId;
    const campos: Campos = { empresaId, conversaId };
    const inicio = o.agora();

    const conversa = await conversas.lerConversaDono(empresaId, conversaId);
    if (conversa === null) {
      return { parar: true };
    }
    const dados = await o.configEmpresa.lerDadosDaEmpresa(empresaId);
    if (dados === null) {
      o.log.error(campos, "empresa sem dados para o turno do dono");
      return { parar: true };
    }
    const ctx = contextoDonoDe(conversa);
    const sistema = montarSistemaDono(conversa.contextoEmpresa);
    const descartarRaciocinio = conversa.versaoPrompt !== VERSAO_DO_PROMPT_DONO;
    const idsPendentes = pendentes.map((p) => p.id);
    const seqsPendentes = pendentes.map((p) => p.seq);
    const textosPendentes = pendentes.map((p) => p.texto);

    // Estado do turno (a conversa só muda pelo banco; aqui ficam os espelhos).
    const estado = {
      modeloAtual: conversa.modeloAtual,
      subiuEm: conversa.subiuEm,
      custoMicro: conversa.custoMicrocentavos,
      recusas: conversa.recusasSeguidas,
      trocas: conversa.trocasSemResolver,
      motivoSubidaPendente: null as MotivoSubida | null,
      chamadas: 0,
      ferramentas: 0,
    };
    // Respostas barradas neste turno (cada uma deixa um aviso `system` no histórico).
    let barradas = 0;
    const turno: {
      preparou: boolean;
      resumo: string | null;
      pedidoDeFora: boolean;
      fila?: FilaDaAcao;
    } = {
      preparou: false,
      resumo: null,
      pedidoDeFora: false,
    };
    const chamadasDeFerramenta: ChamadaDeFerramenta[] = [];

    // --- Histórico: repara o que ficou pela metade.
    const historico = await conversas.lerHistorico(ctx);
    const mensagens: MensagemModelo[] = historico.map((h) => ({
      papel: h.papel,
      blocos: h.blocos as BlocoOpaco[],
    }));

    const anexar = async (papel: PapelMensagem, blocos: readonly BlocoOpaco[]) => {
      await conversas.anexarHistorico(vez, papel, blocos);
      mensagens.push({ papel, blocos });
    };

    // Um aviso `system` não pode ser seguido por `user`: se o turno anterior acabou com o aviso por
    // último, fecha com um texto neutro (o dono NÃO recebeu nada).
    const fecharAvisoPendente = async (texto: string): Promise<void> => {
      if (mensagens.at(-1)?.papel === "system") {
        await anexar("assistant", [{ type: "text", text: texto }]);
      }
    };
    await fecharAvisoPendente(TEXTO_RESPOSTA_DONO_NAO_ENVIADA);

    const ultima = mensagens.at(-1);
    const reparos: BlocoOpaco[] =
      ultima?.papel === "assistant"
        ? usosDeFerramenta(ultima.blocos)
            .filter((b) => typeof b.id === "string")
            .map((b) => ({
              type: "tool_result",
              tool_use_id: String(b.id),
              content: JSON.stringify({ erro: "interrompido" }),
              is_error: true,
            }))
        : [];

    const linha = linhaDeContextoDono(dados.agoraLocal, dados.fusoHorario);
    const blocosDasMensagens = pendentes.flatMap((p): BlocoOpaco[] =>
      blocosDoDono(linha, p.texto).map((text): BlocoOpaco => ({ type: "text", text })),
    );

    // --- Auxiliares do turno.
    const mandarParaOCanal = async (texto: string): Promise<void> => {
      respostas.push(texto);
      try {
        await o.saida.entregar(conversaId, texto);
      } catch (erro) {
        // A mensagem já está gravada; só o envio falhou. Nunca se registra o texto.
        o.log.error(
          { ...campos, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "entrega da resposta ao dono falhou",
        );
      }
    };

    /** Grava a resposta da secretária e a entrega. */
    const entregar = async (texto: string): Promise<void> => {
      await conversas.gravarMensagemSecretaria(vez, texto);
      await mandarParaOCanal(texto);
    };

    /**
     * Acaba o turno com um texto fixo, sem o modelo. Mantém a alternância do histórico: a `assistant`
     * com o texto entregue entra depois da `user` (e fecha um aviso `system`, se houver).
     */
    const encerrarComTexto = async (texto: string): Promise<void> => {
      await entregar(texto);
      if (mensagens.at(-1)?.papel !== "assistant") {
        await anexar("assistant", [{ type: "text", text: texto }]);
      }
    };

    const fimDoTurnoSemModelo = async (
      texto: string,
      contadores: { trocasSemResolver?: number } = {},
      extras: readonly string[] = [],
    ): Promise<FimDoTurno> => {
      // A ação (se houve) já foi resolvida: o dono recebe o texto primeiro; o histórico fica com a
      // `user` (o que o dono disse) e a `assistant` (o que o sistema entregou), para o modelo saber
      // o que aconteceu no turno seguinte. Os `extras` (avisos da fila, D76) saem depois do texto.
      await entregar(texto);
      for (const extra of extras) {
        await entregar(extra);
      }
      await anexar("user", [...reparos, ...blocosDasMensagens]);
      await anexar(
        "assistant",
        [texto, ...extras].map((t): BlocoOpaco => ({ type: "text", text: t })),
      );
      await conversas.atualizarContadores(vez, {
        maisMensagensDono: pendentes.length,
        ...contadores,
      });
      await conversas.marcarProcessadas(vez, idsPendentes);
      return { parar: false };
    };

    /**
     * D74: a ação foi confirmada e tinha pedidos na fila. Sem chamar o modelo: o resultado do primeiro
     * sai ANTES de o próximo resumo ganhar `seq`; cada pedido da fila é preparado de novo, na ordem,
     * com o banco como ficou depois do primeiro e com as mensagens ORIGINAIS do dono (R18), até um
     * virar resumo. O que não vira resumo recebe o aviso de D80.
     */
    const avancarFila = async (fila: FilaDaAcao, textoDoResultado: string): Promise<FimDoTurno> => {
      await entregar(textoDoResultado);
      const textosDoPedido = (await conversas.transcricao(ctx))
        .filter((m) => m.autor === "dono" && fila.seqsDoPedido.includes(m.seq))
        .map((m) => m.texto);
      let semResumo = false;
      let resumoDoProximo: { readonly resumo: string; readonly ainda: boolean } | null = null;
      for (const [indice, pedido] of fila.pedidos.entries()) {
        const posteriores = fila.pedidos.slice(indice + 1);
        const turnoDaFila: {
          preparou: boolean;
          resumo: string | null;
          pedidoDeFora: boolean;
          fila?: FilaDaAcao;
        } = {
          preparou: false,
          resumo: null,
          pedidoDeFora: false,
          fila: { pedidos: posteriores, seqsDoPedido: fila.seqsDoPedido, daFila: true },
        };
        await executarFerramentaDono(
          {
            ctx,
            vez,
            acoes,
            mensagensDoDono: textosDoPedido,
            log: o.log,
            pedirReforco: async () => "nao_disponivel",
            turno: turnoDaFila,
          },
          pedido.nome,
          pedido.entrada,
        );
        if (turnoDaFila.preparou && turnoDaFila.resumo !== null) {
          resumoDoProximo = { resumo: turnoDaFila.resumo, ainda: posteriores.length > 0 };
          break;
        }
        semResumo = true;
      }
      // Entrega na ordem: o resumo (gravado pelo `preparar*`), o aviso de pedido sem resumo, e o
      // aviso de que há mais pedidos depois deste resumo (D83).
      const entregues: string[] = [textoDoResultado];
      if (resumoDoProximo !== null) {
        await mandarParaOCanal(resumoDoProximo.resumo);
        entregues.push(resumoDoProximo.resumo);
      }
      if (semResumo) {
        await entregar(TEXTO_PEDIDO_SEM_RESUMO);
        entregues.push(TEXTO_PEDIDO_SEM_RESUMO);
      }
      if (resumoDoProximo?.ainda) {
        await entregar(TEXTO_HA_MAIS_PEDIDOS);
        entregues.push(TEXTO_HA_MAIS_PEDIDOS);
      }
      await anexar("user", [...reparos, ...blocosDasMensagens]);
      await anexar(
        "assistant",
        entregues.map((t): BlocoOpaco => ({ type: "text", text: t })),
      );
      await conversas.atualizarContadores(vez, {
        maisMensagensDono: pendentes.length,
        trocasSemResolver: 0,
      });
      await conversas.marcarProcessadas(vez, idsPendentes);
      return { parar: false };
    };

    // --- R17: a ação da conversa é resolvida ANTES de qualquer chamada ao modelo.
    const blocosDoSistema: BlocoOpaco[] = [];
    const acao = await acoes.acaoDaConversa(ctx);
    if (acao !== null) {
      // D76: a fila cai junto com a ação quando ela não é confirmada; o dono recebe o aviso no turno.
      const extrasDaFila = acao.fila.pedidos.length > 0 ? [TEXTO_FILA_DESCARTADA] : [];
      if (acao.estado === "executando") {
        // Um turno anterior caiu entre consumir o "sim" e gravar o resultado: ninguém sabe se gravou.
        await acoes.interromperAcao(ctx, acao.id);
        o.log.warn({ ...campos, codigo: "acao_interrompida" }, "ação do dono interrompida");
        return fimDoTurnoSemModelo(TEXTO_ACAO_INTERROMPIDA, {}, extrasDaFila);
      }
      // D75: um "sim" de ação da fila que chegou antes da espera (contada da criação da ação) não
      // vale. Mensagem que não está na estrutura conta como cedo. A ação continua aberta.
      const estrutura = await conversas.estruturaDasMensagens(ctx);
      const limiteDoSim = acao.criadaEm.getTime() + esperaDoResumo;
      const chegouCedo = (seq: number): boolean => {
        const mensagem = estrutura.find((m) => m.seq === seq);
        return mensagem === undefined || mensagem.criadaEm.getTime() < limiteDoSim;
      };
      if (
        acao.fila.daFila &&
        acao.resumo !== null &&
        ehSimDoDono(textosPendentes, acao.tipo) &&
        seqsPendentes.every(chegouCedo)
      ) {
        return fimDoTurnoSemModelo(TEXTO_SIM_CEDO);
      }
      // `aberta`. Um "sim" claro, na mensagem seguinte ao resumo, de um resumo legível. Na ação da
      // fila, os "sim" cedo já ignorados não contam para a ordem (senão o "sim" seguinte nunca vale).
      const estruturaDoSim = acao.fila.daFila
        ? estrutura.filter((m) => !(m.autor === "dono" && m.processada && chegouCedo(m.seq)))
        : estrutura;
      const simClaro =
        acao.resumo !== null &&
        sucedeOResumo(estruturaDoSim, acao.seqResumo, seqsPendentes) &&
        ehSimDoDono(textosPendentes, acao.tipo);
      if (simClaro && acao.venceu) {
        await acoes.vencerAcao(ctx, acao.id);
        return fimDoTurnoSemModelo(TEXTO_ACAO_VENCIDA, {}, extrasDaFila);
      }
      if (simClaro) {
        const r = await acoes.executarAcao(ctx, acao.id);
        if (r.ok) {
          o.log.info({ ...campos, estado: r.estado }, "ação do dono resolvida pelo sim");
          if (r.estado === "confirmada" && acao.fila.pedidos.length > 0) {
            return avancarFila(acao.fila, r.texto);
          }
          return fimDoTurnoSemModelo(
            r.texto,
            r.estado === "confirmada" ? { trocasSemResolver: 0 } : {},
            extrasDaFila,
          );
        }
        if (r.motivo === "vencida") {
          return fimDoTurnoSemModelo(TEXTO_ACAO_VENCIDA, {}, extrasDaFila);
        }
        // `nao_esta_aberta` e `nao_encontrada`: já não há o que executar. Segue como "sim" solto.
        // A fila não anda sem o "sim" que grava (D76): o dono recebe o aviso antes do modelo.
        if (acao.fila.pedidos.length > 0) {
          await entregar(TEXTO_FILA_DESCARTADA);
          blocosDoSistema.push({ type: "text", text: AVISO_FILA_DESCARTADA });
        }
      } else {
        // Comando novo, "não", "sim, mas às 15h", pergunta, resumo ilegível: o resumo anterior cai
        // (vencido, se já passou dos 15 minutos) e o modelo é avisado por um bloco do sistema.
        const caiu = acao.venceu
          ? await acoes.vencerAcao(ctx, acao.id)
          : await acoes.descartarAcao(ctx, acao.id);
        if (caiu) {
          blocosDoSistema.push({ type: "text", text: AVISO_RESUMO_DESCARTADO });
          if (acao.fila.pedidos.length > 0) {
            await entregar(TEXTO_FILA_DESCARTADA);
            blocosDoSistema.push({ type: "text", text: AVISO_FILA_DESCARTADA });
          }
        }
      }
    }

    await anexar("user", [...reparos, ...blocosDasMensagens, ...blocosDoSistema]);

    // --- Contadores.
    estado.trocas += 1;
    await conversas.atualizarContadores(vez, {
      maisMensagensDono: pendentes.length,
      maisTrocasSemResolver: 1,
    });

    const subir = async (motivo: MotivoSubida): Promise<boolean> => {
      if (!podeSubir(config, estado)) {
        return false;
      }
      const subiu = await conversas.subirModelo(vez, config.modeloReforco, motivo);
      if (subiu) {
        estado.modeloAtual = config.modeloReforco;
        estado.subiuEm = new Date(o.agora());
        estado.motivoSubidaPendente = motivo;
      }
      return subiu;
    };

    const ambiente = {
      ctx,
      vez,
      acoes,
      mensagensDoDono: textosPendentes,
      log: o.log,
      pedirReforco: async (): Promise<"subiu" | "ja_em_reforco" | "nao_disponivel"> => {
        if (estado.modeloAtual === config.modeloReforco || estado.subiuEm !== null) {
          return "ja_em_reforco";
        }
        return (await subir("pedir_reforco")) ? "subiu" : "nao_disponivel";
      },
      turno,
    };

    // --- Gatilhos que dependem da mensagem (M2): repetição e irritação do dono, 8 trocas.
    const primeiraPendente = Math.min(...seqsPendentes);
    const anteriores = (await conversas.transcricao(ctx))
      .filter((m) => m.autor === "dono" && m.seq < primeiraPendente)
      .map((m) => m.texto);
    const gatilho = gatilhoDeMensagem({
      pendentes: textosPendentes,
      anteriores,
      trocasSemResolver: estado.trocas,
    });
    if (gatilho !== null) {
      await subir(gatilho);
    }

    // --- Registro de uma chamada (M9) e custo (M8).
    const registrar = async (
      pedido: PedidoModelo,
      motivo: MotivoChamada,
      resposta: RespostaModelo | null,
      erro: string | null,
      duracaoMs: number,
    ): Promise<void> => {
      const uso: UsoModelo = resposta?.uso ?? USO_ZERO;
      let custo = 0n;
      if (resposta !== null) {
        // Modelo que respondeu e não está na tabela: cobra o maior preço da tabela (e avisa, só com
        // o código). Erro no cálculo: cobra o pior caso (saída no máximo, entrada informada), nunca 0.
        const custoDe = (modeloDaResposta: string, usoDaTentativa: UsoModelo): bigint => {
          if (modeloTemPreco(modeloDaResposta)) {
            return custoNanoUsd(modeloDaResposta, usoDaTentativa);
          }
          o.log.warn(
            { ...campos, codigo: "modelo_sem_preco" },
            "modelo da resposta fora da tabela de preços",
          );
          return custoNanoUsdMaisCaro(usoDaTentativa);
        };
        try {
          custo = custoDe(resposta.modeloQueRespondeu, uso);
          for (const d of resposta.tentativasDescartadas ?? []) {
            custo += custoDe(d.modelo, d.uso);
          }
        } catch (e) {
          o.log.error(
            { ...campos, tipo: e instanceof Error ? e.name : "desconhecido" },
            "custo da chamada não calculado; cobrado o pior caso",
          );
          custo = custoPiorCasoNanoUsd(uso, pedido.maxTokens);
          for (const d of resposta.tentativasDescartadas ?? []) {
            custo += custoPiorCasoNanoUsd(d.uso, pedido.maxTokens);
          }
        }
      }
      const chamada = {
        modelo: (resposta?.modeloQueRespondeu || pedido.modelo).slice(0, 100),
        esforco: pedido.esforco,
        motivo,
        motivoSubida: estado.motivoSubidaPendente,
        uso,
        custoNanoUsd: custo,
        cambioCentavosPorDolar: config.cambioCentavosPorDolar,
        stopReason: resposta === null ? null : resposta.paradaPor,
        erro,
        duracaoMs: Math.max(0, Math.round(duracaoMs)),
      };
      estado.motivoSubidaPendente = null;
      try {
        const totais = await conversas.registrarChamada(vez, chamada, config.alertaMicrocentavos);
        estado.custoMicro = totais.custoMicrocentavos;
        if (totais.alertaCruzado) {
          o.log.warn(campos, "conversa do dono cruzou o alerta de custo");
        }
      } catch (e) {
        if (ehVezPerdidaDono(e)) {
          // A chamada já saiu e custou: soma o custo sem conferir o turno, e o turno acaba em silêncio.
          try {
            await conversas.registrarChamadaTardia(vez, chamada);
          } catch (e2) {
            o.log.error(
              { ...campos, codigo: e2 instanceof ErroModoDono ? e2.codigo : "inesperado" },
              "custo da chamada tardia não registrado",
            );
          }
          throw new VezPerdidaNoTurnoDono();
        }
        throw e;
      }
    };

    const montarPedido = (modelo: string): PedidoModelo => ({
      modelo,
      sistema,
      ferramentas: DEFINICOES_FERRAMENTAS_DONO,
      mensagens: [...mensagens],
      esforco: esforcoDoModelo(config, modelo),
      maxTokens: config.maxTokens,
      // O que sobra do turno: a chamada (e as novas tentativas dela) nunca passa dos 150 s.
      prazoMs: Math.max(1, TURNO_DONO_MAX_MS - (o.agora() - inicio)),
      ...(descartarRaciocinio ? { descartarRaciocinioInvalido: true } : {}),
    });

    type Obtida =
      | { readonly tipo: "resposta"; readonly resposta: RespostaModelo }
      | { readonly tipo: "encerrado" };

    const valida = (r: RespostaModelo): boolean => {
      const usos = usosDeFerramenta(r.blocos);
      if (r.paradaPor === "tool_use") {
        return usos.length > 0 && usos.every((u) => typeof u.id === "string");
      }
      if (r.paradaPor === "end_turn") {
        return usos.length === 0 && textoDosBlocos(r.blocos) !== "";
      }
      return false;
    };

    /** Uma chamada ao modelo com teto, limites e M7. Devolve a resposta aceita ou `encerrado`. */
    const obterResposta = async (): Promise<Obtida> => {
      let aposErroDoHaiku = false;
      for (let tentativa = 0; tentativa < 2; tentativa += 1) {
        // M8: o teto vale antes de cada chamada. O texto fixo diz quando o Modo Dono volta.
        if (estado.custoMicro >= config.tetoMicrocentavos) {
          await conversas.marcarTeto(vez);
          o.log.warn({ ...campos, codigo: "teto_custo" }, "conversa do dono no teto de custo");
          await encerrarComTexto(textoDoTeto(conversa.janelaFim, dados.fusoHorario));
          return { tipo: "encerrado" };
        }
        if (estado.chamadas >= MAX_CHAMADAS_MODELO_POR_TURNO) {
          o.log.warn({ ...campos, codigo: "laco" }, "turno do dono passou do limite de chamadas");
          await encerrarComTexto(TEXTO_LIMITE_DO_TURNO_DONO);
          return { tipo: "encerrado" };
        }
        if (o.agora() - inicio > TURNO_DONO_MAX_MS) {
          o.log.warn({ ...campos, codigo: "tempo" }, "turno do dono passou do tempo limite");
          await encerrarComTexto(TEXTO_ERRO_DO_MODELO_DONO);
          return { tipo: "encerrado" };
        }

        const modelo = estado.modeloAtual;
        const motivo: MotivoChamada = aposErroDoHaiku
          ? "erro_haiku"
          : modelo === config.modeloReforco
            ? "reforco"
            : "padrao";
        const pedido = montarPedido(modelo);
        estado.chamadas += 1;

        const t0 = o.agora();
        let resposta: RespostaModelo | null = null;
        let codigoDoErro: string | null = null;
        let semRetentativa = false;
        try {
          resposta = await o.modelo.responder(pedido);
        } catch (e) {
          if (e instanceof ErroModelo) {
            codigoDoErro = e.codigo;
            semRetentativa = e.codigo === "autenticacao" || e.codigo === "requisicao_invalida";
          } else {
            codigoDoErro = "desconhecido";
          }
        }
        const duracao = o.agora() - t0;

        if (resposta !== null) {
          if (resposta.paradaPor === "refusal") {
            codigoDoErro = "recusa_do_modelo";
          } else if (resposta.paradaPor === "max_tokens") {
            codigoDoErro = "max_tokens";
          } else if (!valida(resposta)) {
            codigoDoErro = "resposta_invalida";
          }
        }

        await registrar(pedido, motivo, resposta, codigoDoErro, duracao);

        if (codigoDoErro === null && resposta !== null) {
          return { tipo: "resposta", resposta };
        }

        // M7.
        o.log.warn(
          { ...campos, modelo, codigo: codigoDoErro ?? "desconhecido" },
          "chamada ao modelo falhou",
        );
        if (semRetentativa) {
          o.log.error(
            { ...campos, codigo: codigoDoErro ?? "desconhecido" },
            "erro do modelo sem nova tentativa",
          );
          await encerrarComTexto(TEXTO_ERRO_DO_MODELO_DONO);
          return { tipo: "encerrado" };
        }
        const eraOReforco = modelo === config.modeloReforco;
        if (eraOReforco || tentativa === 1 || !(await subir("erro_modelo"))) {
          await encerrarComTexto(TEXTO_ERRO_DO_MODELO_DONO);
          return { tipo: "encerrado" };
        }
        aposErroDoHaiku = true;
      }
      await encerrarComTexto(TEXTO_ERRO_DO_MODELO_DONO);
      return { tipo: "encerrado" };
    };

    // --- O laço de chamadas.
    for (;;) {
      const obtida = await obterResposta();
      if (obtida.tipo === "encerrado") {
        break;
      }
      const { resposta } = obtida;

      if (resposta.paradaPor === "tool_use") {
        await anexar("assistant", resposta.blocos);
        const usos = usosDeFerramenta(resposta.blocos);
        const resultados: BlocoOpaco[] = [];
        let estouro = false;
        let estouroDeTempo = false;
        let recusasAntes = estado.recusas;
        let gatilhoDeFerramenta: MotivoSubida | null = null;
        // N5 (rodada 3, D70): um `preparar_` recusado nesta resposta e outro preparado nela avisam.
        // D90: as recusadas guardam nome e entrada; a aceita é a que deu certo nesta resposta.
        const recusadasNaLeva: { nome: string; entrada: unknown }[] = [];
        let aceitaNaLeva: { nome: string; entrada: unknown } | null = null;
        // D74: os `preparar_` seguintes que couberam na fila. Não são executados: ganham o resultado
        // `na_fila` e saem junto com a ação preparada.
        let idsNaFila = new Set<string>();
        for (const [indiceDoUso, uso] of usos.entries()) {
          const idDoUso = String(uso.id);
          if (idsNaFila.has(idDoUso)) {
            resultados.push({
              type: "tool_result",
              tool_use_id: idDoUso,
              content: JSON.stringify({ na_fila: true, proximo_passo: PROXIMO_PASSO_NA_FILA }),
            });
            continue;
          }
          const semTempo = o.agora() - inicio > TURNO_DONO_MAX_MS;
          if (estado.ferramentas >= MAX_FERRAMENTAS_POR_TURNO || semTempo) {
            estouroDeTempo = estouroDeTempo || semTempo;
            estouro = true;
            // D80: o `preparar_` que o limite do turno barrou também é pedido sem resumo.
            if ((NOMES_QUE_PREPARAM as readonly string[]).includes(String(uso.name))) {
              recusadasNaLeva.push({ nome: String(uso.name), entrada: uso.input });
            }
            resultados.push({
              type: "tool_result",
              tool_use_id: idDoUso,
              content: JSON.stringify({ erro: "limite_do_turno" }),
              is_error: true,
            });
            continue;
          }
          estado.ferramentas += 1;
          const nome = String(uso.name);
          const chamada: ChamadaDeFerramenta = { nome, entrada: uso.input };
          if (gatilhoDeFerramenta === null && ehFerramentaRepetida(chamada, chamadasDeFerramenta)) {
            gatilhoDeFerramenta = "ferramenta_repetida";
          }
          chamadasDeFerramenta.push(chamada);
          // D74: a primeira `preparar_` que vai rodar nesta resposta leva, para a fila, os `preparar_`
          // seguintes que cabem. Os que ficam de fora caem em `um_pedido_por_vez` (D80).
          const ehPreparar = (NOMES_QUE_PREPARAM as readonly string[]).includes(nome);
          const preparouAntes = turno.preparou;
          let escolhidos: { id: string; nome: string; entrada: Record<string, unknown> }[] = [];
          if (ehPreparar && !preparouAntes) {
            const seguintes = usos.slice(indiceDoUso + 1).flatMap((u) => {
              const nomeSeguinte = String(u.name);
              return (NOMES_QUE_PREPARAM as readonly string[]).includes(nomeSeguinte) &&
                ehObjetoSimples(u.input)
                ? [{ id: String(u.id), nome: nomeSeguinte, entrada: u.input }]
                : [];
            });
            const indices = escolherDaFila(
              seguintes.map((s) => ({ nome: s.nome, entrada: s.entrada })),
            );
            escolhidos = seguintes.filter((_, i) => indices.includes(i));
            turno.fila = {
              pedidos: escolhidos.map((s) => ({ nome: s.nome, entrada: s.entrada })),
              seqsDoPedido: seqsPendentes,
              daFila: false,
            };
          }
          // `VezPerdidaNoTurnoDono` sobe: a vez acabou no meio do turno e nada mais é gravado.
          const r = await executarFerramentaDono(ambiente, nome, uso.input);
          if (r.erro && ehPreparar) {
            recusadasNaLeva.push({ nome, entrada: uso.input });
          }
          if (ehPreparar && !preparouAntes && turno.preparou) {
            idsNaFila = new Set(escolhidos.map((s) => s.id));
            aceitaNaLeva = { nome, entrada: uso.input };
          }
          estado.recusas = r.erro ? estado.recusas + 1 : 0;
          resultados.push({
            type: "tool_result",
            tool_use_id: idDoUso,
            content: r.conteudo,
            ...(r.erro ? { is_error: true } : {}),
          });
        }
        await anexar("user", resultados);
        if (estado.recusas !== recusasAntes) {
          await conversas.atualizarContadores(vez, { recusasSeguidas: estado.recusas });
          recusasAntes = estado.recusas;
        }
        // Uma `preparar_` deu certo: o dono recebe o resumo escrito pelo SISTEMA e o turno acaba. O
        // texto que o modelo escreveu junto, se houver, não vai ao dono. A mensagem já foi gravada
        // por `preparar*` (mesma transação da ação, `seq_resumo`): só entra no histórico e sai.
        // Vale mesmo se o limite do turno estourou na mesma leva (a ação já está aberta).
        if (turno.preparou && turno.resumo !== null) {
          await mandarParaOCanal(turno.resumo);
          // D90: recusada que a aceita corrige (mesmo nome, cada campo dela igual na aceita) é o modelo
          // se corrigindo, não outro pedido: não avisa. Qualquer outro caso avisa, como antes.
          const aceita = aceitaNaLeva;
          const todasCorrigidas =
            aceita !== null && recusadasNaLeva.every((r) => ehCorrecaoDaMesma(r, aceita));
          const recusouPrepararNaLeva = recusadasNaLeva.length > 0 && !todasCorrigidas;
          if (recusouPrepararNaLeva) {
            turno.pedidoDeFora = true;
          }
          // D80 e D83: o pedido que não virou resumo e o que ficou na fila são avisados depois do
          // resumo, gravados como mensagens da secretária. O "sim" continua sendo do resumo (R17).
          const blocos: BlocoOpaco[] = [{ type: "text", text: turno.resumo }];
          if (turno.pedidoDeFora) {
            await entregar(TEXTO_PEDIDO_SEM_RESUMO);
            blocos.push({ type: "text", text: TEXTO_PEDIDO_SEM_RESUMO });
          }
          if (idsNaFila.size > 0) {
            await entregar(TEXTO_HA_MAIS_PEDIDOS);
            blocos.push({ type: "text", text: TEXTO_HA_MAIS_PEDIDOS });
          }
          await anexar("assistant", blocos);
          break;
        }
        if (estouro) {
          await encerrarComTexto(
            estouroDeTempo ? TEXTO_ERRO_DO_MODELO_DONO : TEXTO_LIMITE_DO_TURNO_DONO,
          );
          break;
        }
        const g = gatilhoDeRecusas(estado.recusas) ?? gatilhoDeFerramenta;
        if (g !== null) {
          await subir(g);
        }
        continue;
      }

      // end_turn: guarda de saída, gravação e entrega. A resposta só entra no histórico depois da
      // guarda: a barrada NÃO fica nele (o aviso `system` não pode seguir uma `assistant`).
      const texto = textoDosBlocos(resposta.blocos);
      const guarda = aplicarGuardaDono(texto);
      if (guarda.ok) {
        await anexar("assistant", resposta.blocos);
        await entregar(guarda.texto);
        break;
      }
      barradas += 1;
      o.log.warn(
        { ...campos, motivo: "afirma_que_gravou", termo: guarda.termo, tentativa: barradas },
        "resposta do dono barrada pela guarda",
      );
      if (barradas >= 2) {
        await encerrarComTexto(TEXTO_GUARDA_DONO);
        break;
      }
      await anexar("system", [{ type: "text", text: AVISO_AFIRMA_QUE_GRAVOU }]);
    }

    // --- Fim do turno. Todo caminho que sai com o aviso por último já entregou um texto fixo
    // (`encerrarComTexto`, que o grava como `assistant`); isto é só rede de segurança.
    await fecharAvisoPendente(TEXTO_RESPOSTA_DONO_NAO_ENVIADA);
    await conversas.marcarProcessadas(vez, idsPendentes);
    return { parar: false };
  }

  // -------------------------------------------------------------------------------------------
  // Entrada
  // -------------------------------------------------------------------------------------------

  async function receber(m: MensagemDono): Promise<ResultadoReceberDono> {
    const { empresaId } = m;
    const dados = await o.configEmpresa.lerDadosDaEmpresa(empresaId);
    if (dados === null || !dados.ativa) {
      return { situacao: "recusada", motivo: "desligada" };
    }
    const configEmpresa = await o.configEmpresa.lerConfigSecretaria(empresaId);
    if (configEmpresa.nomeAtendente === null) {
      return { situacao: "recusada", motivo: "nao_configurada" };
    }
    // Limite do simulador do dono: separado das 100 do simulador de cliente (protege o custo).
    if (
      m.canal === "simulador" &&
      (await conversas.mensagensDoDonoHoje(empresaId)) >= config.simuladorPorDia
    ) {
      return { situacao: "recusada", motivo: "limite_simulador" };
    }

    const aberta = await conversas.abrirOuAcharConversaDono({
      empresaId,
      contaId: m.contaId,
      canal: m.canal,
      ...(m.telefoneIndice === undefined ? {} : { telefoneIndice: m.telefoneIndice }),
      modeloInicial: modeloInicial(config),
      contextoEmpresa: montarContextoDoDono(dados, configEmpresa.nomeAtendente),
      versaoPrompt: VERSAO_DO_PROMPT_DONO,
    });
    if (!aberta.ok) {
      return {
        situacao: "recusada",
        motivo:
          aberta.motivo === "empresa_inativa"
            ? "desligada"
            : aberta.motivo === "sem_permissao"
              ? "sem_permissao"
              : "dado_invalido",
      };
    }
    const ctx = contextoDonoDe(aberta.conversa);
    const conversaDonoId = ctx.conversaDonoId;

    // A mensagem nunca se perde: grava antes de pegar a vez.
    const gravada = await conversas.gravarMensagemDono(ctx, m.texto, m.idExterno);
    if (!gravada.ok) {
      return {
        situacao: "recusada",
        motivo: gravada.motivo === "duplicada" ? "duplicada" : "dado_invalido",
      };
    }

    let vez: VezDono | null = await conversas.pegarVez(ctx);
    if (vez === null) {
      return { situacao: "na_fila", conversaDonoId };
    }

    const respostas: string[] = [];
    let turnos = 0;
    let parar = false;
    try {
      for (;;) {
        // Até 3 turnos seguidos enquanto houver mensagens pendentes.
        while (turnos < MAX_TURNOS_SEGUIDOS && !parar) {
          const pendentes = await conversas.pendentesDoDono(ctx);
          if (pendentes.length === 0) {
            break;
          }
          turnos += 1;
          parar = (await executarTurno(vez, pendentes, respostas)).parar;
        }
        await conversas.soltarVez(vez);
        vez = null;
        if (parar || turnos >= MAX_TURNOS_SEGUIDOS) {
          break;
        }
        // Uma mensagem pode ter chegado entre a última conferência e a vez solta: não fica sem tratar.
        const sobras = await conversas.pendentesDoDono(ctx);
        if (sobras.length === 0) {
          break;
        }
        vez = await conversas.pegarVez(ctx);
        if (vez === null) {
          break;
        }
      }
    } catch (erro) {
      if (vez !== null) {
        await conversas.soltarVez(vez).catch(() => false);
      }
      if (ehVezPerdidaDono(erro)) {
        o.log.warn(
          { empresaId, conversaId: conversaDonoId },
          "vez perdida no meio do turno do dono",
        );
        return { situacao: "respondida", conversaDonoId, respostas };
      }
      o.log.error(
        {
          empresaId,
          conversaId: conversaDonoId,
          tipo: erro instanceof Error ? erro.name : "desconhecido",
          codigo: erro instanceof ErroModoDono ? erro.codigo : "inesperado",
        },
        "turno do dono falhou",
      );
      throw erro;
    }
    return { situacao: "respondida", conversaDonoId, respostas };
  }

  return { receber };
}
