/**
 * O laço do dono (plano 7 e 9): recebe a mensagem do DONO (conta achada pelo banco, nunca pelo
 * texto), pega a vez da conversa, resolve o "sim" ANTES de qualquer chamada ao modelo, chama o
 * modelo com as 25 ferramentas e entrega a resposta. Quem manda é o backend:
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
import type { EntrevistaConfig } from "../db/entrevista.ts";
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
  BLOCOS_OPCIONAIS,
  type Bloco,
  type BlocoOpcional,
  blocoDaFala,
  type Entrevista,
  ehAgoraNao,
  ehComecar,
  ehPular,
  estadoDosBlocos,
  type FotoDaConfiguracao,
  linhaDaEntrevista,
  mudancaResolveBloco,
  perguntaDoBloco,
  proximoPasso,
  TEXTO_FIM,
  TEXTO_OFERTA,
  TEXTO_PULAR_OBRIGATORIO,
  TEXTO_RESUMO_ANTERIOR_DESCARTADO,
  textoDaAbertura,
  textoDoConvite,
  textoDoTetoDaEntrevista,
} from "../dominio/entrevista.ts";
import {
  AVISO_AFIRMA_QUE_GRAVOU,
  AVISO_FILA_DESCARTADA,
  AVISO_RESUMO_DESCARTADO,
  ErroModoDono,
  ESPERA_DO_RESUMO_DA_FILA_MS,
  escolherDaFila,
  type FilaDaAcao,
  JANELA_DO_PRECO_MAX,
  PROXIMO_PASSO_NA_FILA,
  PROXIMO_PASSO_REPETIDO,
  TEXTO_ACAO_INTERROMPIDA,
  TEXTO_ACAO_VENCIDA,
  TEXTO_ERRO_DO_MODELO_DONO,
  TEXTO_FILA_DESCARTADA,
  TEXTO_GUARDA_DONO,
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_LIMITE_DO_TURNO_DONO,
  TEXTO_PEDIDO_JA_FEITO,
  TEXTO_PEDIDO_SEM_RESUMO,
  TEXTO_RESPOSTA_DONO_NAO_ENVIADA,
  TEXTO_SIM_CEDO,
  TEXTO_SO_DESTA_VEZ_CEDO,
  TURNO_DONO_MAX_MS,
  textoDoTeto,
} from "../dominio/modo-dono.ts";
import type { ItemMudanca, TipoMudanca } from "../dominio/mudancas.ts";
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
  jsonCanonico,
  modeloInicial,
  podeSubir,
} from "../secretaria/roteamento.ts";
import { ehSimDoDono, ehSoDestaVezDoDono, sucedeOResumo } from "./confirmacao-dono.ts";
import {
  DEFINICOES_FERRAMENTAS_DONO,
  DEFINICOES_FERRAMENTAS_PREPARACAO,
  ehRecusaNadaMuda,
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
  VERSAO_DO_PROMPT_PREPARACAO,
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
  /**
   * A configuração guiada (fatia 2.1c-2, PR C). Sem ela, o laço é o de sempre: nenhum texto da
   * entrevista, nenhum bloco de linha, nenhum teto da entrevista.
   */
  readonly entrevista?: EntrevistaConfig;
  /** O link do painel para começar a configuração. Padrão: `/painel/secretaria/comecar`. */
  readonly linkDeComecar?: string;
}

/** O que o laço lê da configuração guiada no começo de cada passo. */
interface EstadoDaEntrevista {
  readonly entrevista: Entrevista | null;
  /** A foto da configuração; só lida quando a entrevista está conduzindo. */
  readonly foto: FotoDaConfiguracao | null;
  /** Há entrevista em andamento e sem teto (o laço conduz). */
  readonly conduzindo: boolean;
  /** Conduzindo e a secretária nunca foi ligada: o conjunto de preparação vale. */
  readonly preparacao: boolean;
}

/** Quantas vezes o próximo passo tenta de novo quando o preparo da ligação não dá certo. */
const MAX_VOLTAS_DA_ENTREVISTA = 3;

/** Um bloco é opcional (pode ser resolvido com "pular" ou pela mudança que o responde). */
function ehBlocoOpcional(bloco: Bloco): bloco is BlocoOpcional {
  return (BLOCOS_OPCIONAIS as readonly Bloco[]).includes(bloco);
}

/** Os itens são de `ligar_secretaria` e todos ligam (`depois.ligada` verdadeiro): o resumo é de ligar. */
function ehLigarSecretaria(itens: readonly ItemMudanca[] | null): boolean {
  return (
    itens !== null &&
    itens.length > 0 &&
    itens.every((i) => i.alvo === "secretaria" && i.depois.ligada === true)
  );
}

/** A configuração guiada conduz: a entrevista está em andamento e não atingiu o teto. */
function conduzEntrevista(e: Entrevista | null): boolean {
  return e !== null && e.situacao === "em_andamento" && e.tetoEm === null;
}

/** "Continuar a conversa" dá a abertura (e a pergunta seguinte) só com a entrevista em andamento e sem teto. */
function ehAberturaDoComecar(e: Entrevista | null): boolean {
  return e !== null && e.situacao !== "concluida" && e.tetoEm === null;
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

/** O pedido para comparar com outro: o nome e a entrada com as chaves ordenadas (correção 2 da PR C). */
function chaveDoPedido(nome: string, entrada: unknown): string {
  return `${nome}:${jsonCanonico(entrada)}`;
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
  const linkDeComecar = o.linkDeComecar ?? "/painel/secretaria/comecar";

  /** O estado da configuração guiada da empresa (sem a opção `entrevista`, tudo falso). */
  async function estadoDaEntrevista(empresaId: EmpresaId): Promise<EstadoDaEntrevista> {
    if (o.entrevista === undefined) {
      return { entrevista: null, foto: null, conduzindo: false, preparacao: false };
    }
    const entrevista = await o.entrevista.ler(empresaId);
    if (!conduzEntrevista(entrevista)) {
      return { entrevista, foto: null, conduzindo: false, preparacao: false };
    }
    const foto = await o.entrevista.lerFoto(empresaId);
    return { entrevista, foto, conduzindo: true, preparacao: foto.primeiraLigacaoEm === null };
  }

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
    const estadoEnt = await estadoDaEntrevista(empresaId);
    const { conduzindo, preparacao } = estadoEnt;
    const sistema = montarSistemaDono(conversa.contextoEmpresa, preparacao);
    // O raciocínio da conversa pode ter sido gerado com o conjunto da preparação, e a conversa pode ter
    // passado por ele e voltado ao normal (a versão do prompt volta a coincidir). Com entrevista, o
    // descarte vale sempre; sem ela, só com a versão diferente.
    const descartarRaciocinio =
      estadoEnt.entrevista !== null ||
      conversa.versaoPrompt !== (preparacao ? VERSAO_DO_PROMPT_PREPARACAO : VERSAO_DO_PROMPT_DONO);
    const idsPendentes = pendentes.map((p) => p.id);
    const seqsPendentes = pendentes.map((p) => p.seq);
    const textosPendentes = pendentes.map((p) => p.texto);
    // A janela do preço (3.2), só na preparação: as mensagens do dono desde a última ação confirmada.
    let janela: { readonly seqs: number[]; readonly textos: string[] } | null = null;
    if (preparacao) {
      const desde = await acoes.seqDaUltimaConfirmada(ctx);
      const doDono = (await conversas.transcricao(ctx))
        .filter((m) => m.autor === "dono" && m.seq > desde)
        .slice(-JANELA_DO_PRECO_MAX);
      janela = { seqs: doDono.map((m) => m.seq), textos: doDono.map((m) => m.texto) };
    }
    // O custo que a entrevista desta conversa já gastou: sai do teto comum (3.5). Sem a opção, zero.
    const custoDaEntrevistaNaConversa =
      o.entrevista === undefined ? 0n : await o.entrevista.custoNaConversa(empresaId, conversaId);

    // Estado do turno (a conversa só muda pelo banco; aqui ficam os espelhos).
    const estado = {
      modeloAtual: conversa.modeloAtual,
      subiuEm: conversa.subiuEm,
      custoMicro: conversa.custoMicrocentavos,
      entrevistaMicro: custoDaEntrevistaNaConversa,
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

    /** Prepara `preparar_ligacao { ligar: true }` como pedido do sistema (a oferta). Devolve o resumo ou null. */
    const prepararLigacao = async (): Promise<string | null> => {
      const turnoDaOferta: {
        preparou: boolean;
        resumo: string | null;
        pedidoDeFora: boolean;
        fila: FilaDaAcao;
      } = {
        preparou: false,
        resumo: null,
        pedidoDeFora: false,
        fila: { pedidos: [], seqsDoPedido: seqsPendentes, daFila: true },
      };
      await executarFerramentaDono(
        {
          ctx,
          vez,
          acoes,
          mensagensDoDono: textosPendentes,
          preparacao,
          log: o.log,
          pedirReforco: async () => "nao_disponivel",
          turno: turnoDaOferta,
        },
        "preparar_ligacao",
        { ligar: true },
      );
      return turnoDaOferta.preparou ? turnoDaOferta.resumo : null;
    };

    /**
     * O próximo passo da configuração guiada, entregue pelo sistema (3.3). Lê a entrevista e a foto de
     * NOVO; se não está mais conduzindo, não faz nada. Cada texto vai como mensagem separada, na ordem.
     * Devolve o que foi entregue, para entrar no histórico como `assistant`.
     */
    const seguirEntrevista = async (): Promise<string[]> => {
      const entregues: string[] = [];
      const ent = o.entrevista;
      if (ent === undefined) {
        return entregues;
      }
      for (let volta = 0; volta < MAX_VOLTAS_DA_ENTREVISTA; volta += 1) {
        const e = await ent.ler(empresaId);
        if (e === null || !conduzEntrevista(e)) {
          return entregues;
        }
        const foto = await ent.lerFoto(empresaId);
        const passo = proximoPasso(foto, e);
        if (passo.tipo === "bloco") {
          const pergunta = perguntaDoBloco(passo.bloco, e.ramo);
          await entregar(pergunta);
          entregues.push(pergunta);
          return entregues;
        }
        if (passo.tipo === "fim") {
          if (await ent.concluir(empresaId, vez.contaId)) {
            await entregar(TEXTO_FIM);
            entregues.push(TEXTO_FIM);
          }
          return entregues;
        }
        // Oferta de ligar: marca a oferta (uma vez só, sob a contagem lida) e prepara o ligar. Se o
        // preparo não der certo, relê e tenta o passo seguinte.
        const ofertasAntes = e.ofertasDeLigar === 0 ? 0 : 1;
        if (!(await ent.marcarOferta(empresaId, vez.contaId, ofertasAntes))) {
          continue;
        }
        if (ofertasAntes === 0) {
          await entregar(TEXTO_OFERTA);
          entregues.push(TEXTO_OFERTA);
        }
        const resumo = await prepararLigacao();
        if (resumo !== null) {
          // O resumo já foi gravado pelo preparo; aqui só sai para o canal.
          await mandarParaOCanal(resumo);
          entregues.push(resumo);
          return entregues;
        }
      }
      return entregues;
    };

    /**
     * Acaba o turno sem o modelo. `texto` (ou null, quando só o próximo passo sai) vai primeiro; os
     * `extras` (avisos da fila, D76) depois; `seguir` manda o próximo passo da configuração por último.
     * Tudo entregue antes de gravar o histórico: a `user` (o que o dono disse) e a `assistant` (o que o
     * sistema entregou), na ordem.
     */
    const fimDoTurnoSemModelo = async (
      texto: string | null,
      contadores: { trocasSemResolver?: number } = {},
      extras: readonly string[] = [],
      seguir = false,
    ): Promise<FimDoTurno> => {
      const entregues: string[] = [];
      for (const t of [texto, ...extras]) {
        if (t !== null) {
          await entregar(t);
          entregues.push(t);
        }
      }
      if (seguir) {
        entregues.push(...(await seguirEntrevista()));
      }
      if (entregues.length === 0) {
        // A configuração já não conduz e nada seguia: o histórico precisa de uma resposta do sistema.
        await entregar(TEXTO_ERRO_DO_MODELO_DONO);
        entregues.push(TEXTO_ERRO_DO_MODELO_DONO);
      }
      await anexar("user", [...reparos, ...blocosDasMensagens, ...blocosDoSistema]);
      await anexar(
        "assistant",
        entregues.map((t): BlocoOpaco => ({ type: "text", text: t })),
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
     * virar resumo. O que não vira resumo recebe o aviso de D80. Sem resumo novo, na configuração
     * guiada (`seguir`), o próximo passo sai no fim.
     */
    const avancarFila = async (
      fila: FilaDaAcao,
      textoDoResultado: string,
      seguir: boolean,
    ): Promise<FimDoTurno> => {
      await entregar(textoDoResultado);
      const transcricaoDoTurno = await conversas.transcricao(ctx);
      const textosDoPedido = transcricaoDoTurno
        .filter((m) => m.autor === "dono" && fila.seqsDoPedido.includes(m.seq))
        .map((m) => m.texto);
      // A janela do preço vale a da fila (a mesma chave do primeiro pedido); sem ela, as do pedido.
      const seqsJanela = fila.seqsDaJanela;
      const textosDaJanela =
        seqsJanela === undefined
          ? textosDoPedido
          : transcricaoDoTurno
              .filter((m) => m.autor === "dono" && seqsJanela.includes(m.seq))
              .map((m) => m.texto);
      // A preparação é recalculada com o banco como ficou depois do primeiro pedido.
      const preparacaoAgora = (await estadoDaEntrevista(empresaId)).preparacao;
      let semResumo = false;
      // Acerto 5: a frase de cada pedido `nada_muda`, na ordem, sem repetir frase igual.
      const frasesJaFeitas: string[] = [];
      let resumoDoProximo: { readonly resumo: string; readonly ainda: boolean } | null = null;
      for (const [indice, pedido] of fila.pedidos.entries()) {
        const posteriores = fila.pedidos.slice(indice + 1);
        const turnoDaFila: {
          preparou: boolean;
          resumo: string | null;
          pedidoDeFora: boolean;
          fila: FilaDaAcao;
        } = {
          preparou: false,
          resumo: null,
          pedidoDeFora: false,
          fila: {
            pedidos: posteriores,
            seqsDoPedido: fila.seqsDoPedido,
            daFila: true,
            ...(seqsJanela === undefined ? {} : { seqsDaJanela: seqsJanela }),
          },
        };
        const resultadoDaFila = await executarFerramentaDono(
          {
            ctx,
            vez,
            acoes,
            mensagensDoDono: textosDoPedido,
            mensagensDaJanela: textosDaJanela,
            preparacao: preparacaoAgora,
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
        // Correção 2 da PR C: `nada_muda` quer dizer que o pedido já está gravado: não é pedido sem resumo.
        if (!ehRecusaNadaMuda(resultadoDaFila)) {
          semResumo = true;
        } else if (
          resultadoDaFila.fraseNadaMuda !== undefined &&
          !frasesJaFeitas.includes(resultadoDaFila.fraseNadaMuda)
        ) {
          frasesJaFeitas.push(resultadoDaFila.fraseNadaMuda);
        }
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
      // Correção 4 (achado 3): a fila acabou só em `nada_muda`: nenhum resumo novo e nenhum pedido sem resumo.
      // Acerto 5: diz quais pedidos já estavam feitos, uma frase por linha; sem frase, a genérica.
      if (resumoDoProximo === null && !semResumo) {
        const textoJaFeito =
          frasesJaFeitas.length > 0 ? frasesJaFeitas.join("\n") : TEXTO_PEDIDO_JA_FEITO;
        await entregar(textoJaFeito);
        entregues.push(textoJaFeito);
      }
      if (seguir && resumoDoProximo === null) {
        entregues.push(...(await seguirEntrevista()));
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

    /** Assunto perguntado antes do resumo que a mudança confirmada responde vira resolvido (3.4). */
    const resolverPerguntado = async (
      seqResumo: number,
      tipo: TipoMudanca,
      itens: readonly ItemMudanca[],
    ): Promise<void> => {
      const ent = o.entrevista;
      if (ent === undefined) {
        return;
      }
      const ramo = estadoEnt.entrevista?.ramo ?? null;
      const perguntados = (await conversas.transcricao(ctx))
        .filter((m) => m.autor === "secretaria" && m.seq < seqResumo)
        .map((m) => blocoDaFala(m.texto, ramo))
        .filter((b): b is Bloco => b !== null);
      const perguntado = perguntados.at(-1);
      if (
        perguntado !== undefined &&
        ehBlocoOpcional(perguntado) &&
        mudancaResolveBloco(perguntado, tipo, itens)
      ) {
        await ent.resolver(empresaId, vez.contaId, perguntado);
      }
    };

    // --- R17: a ação da conversa é resolvida ANTES de qualquer chamada ao modelo.
    const blocosDoSistema: BlocoOpaco[] = [];
    // "Quero configurar" com um resumo aberto que cai neste turno: os avisos do descarte saem antes do
    // texto que a resposta der (a abertura, o fim ou o teto).
    const comecaComAbertura = o.entrevista !== undefined && ehComecar(textosPendentes);
    const avisosDoComecar: string[] = [];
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
      // "Só desta vez" (PR C, etapa 1) só vale para a resposta guardada com envio (`aceitaSoDestaVez`).
      // Ele conta como resposta junto com o "sim": a ordem, a espera e o resumo são os mesmos.
      const soDestaVez = acao.aceitaSoDestaVez && ehSoDestaVezDoDono(textosPendentes, acao.itens);
      const respondeu = soDestaVez || ehSimDoDono(textosPendentes, acao.tipo, acao.itens);
      if (
        acao.fila.daFila &&
        acao.resumo !== null &&
        respondeu &&
        seqsPendentes.every(chegouCedo)
      ) {
        return fimDoTurnoSemModelo(soDestaVez ? TEXTO_SO_DESTA_VEZ_CEDO : TEXTO_SIM_CEDO);
      }
      // `aberta`. Um "sim" claro, na mensagem seguinte ao resumo, de um resumo legível. Na ação da
      // fila, os "sim" cedo já ignorados não contam para a ordem (senão o "sim" seguinte nunca vale).
      // Na configuração, um "não/pular" de ligar que o reenvio do resumo já respondeu também não conta
      // (o toque duplo não pode travar o "sim" seguinte).
      const ehLigarConduzido = conduzindo && acao.tipo === "ligar_secretaria";
      const textoDoDono = ehLigarConduzido
        ? new Map(
            (await conversas.transcricao(ctx))
              .filter((m) => m.autor === "dono")
              .map((m) => [m.seq, m.texto] as const),
          )
        : new Map<number, string>();
      const estruturaDoSim = estrutura.filter((m) => {
        if (m.autor !== "dono" || !m.processada) {
          return true;
        }
        if (acao.fila.daFila && chegouCedo(m.seq)) {
          return false;
        }
        const texto = textoDoDono.get(m.seq);
        return !(texto !== undefined && ehAgoraNao([texto]));
      });
      const simClaro =
        acao.resumo !== null &&
        sucedeOResumo(estruturaDoSim, acao.seqResumo, seqsPendentes) &&
        respondeu;
      if (simClaro && acao.venceu) {
        await acoes.vencerAcao(ctx, acao.id);
        return fimDoTurnoSemModelo(TEXTO_ACAO_VENCIDA, {}, extrasDaFila);
      }
      if (simClaro) {
        const r = await acoes.executarAcao(ctx, acao.id, soDestaVez ? "so_desta_vez" : undefined);
        if (r.ok) {
          o.log.info({ ...campos, estado: r.estado }, "ação do dono resolvida pelo sim");
          // Configuração guiada: a mudança confirmada resolve o assunto perguntado, se ela o responde.
          if (conduzindo && r.estado === "confirmada" && acao.itens !== null) {
            // Só as ações de configuração têm itens; o tipo delas é um tipo de mudança.
            await resolverPerguntado(acao.seqResumo, acao.tipo as TipoMudanca, acao.itens);
          }
          if (r.estado === "confirmada" && acao.fila.pedidos.length > 0) {
            return avancarFila(acao.fila, r.texto, conduzindo);
          }
          return fimDoTurnoSemModelo(
            r.texto,
            r.estado === "confirmada" ? { trocasSemResolver: 0 } : {},
            extrasDaFila,
            conduzindo && (r.estado === "confirmada" || r.estado === "falhou"),
          );
        }
        if (r.motivo === "vencida") {
          return fimDoTurnoSemModelo(TEXTO_ACAO_VENCIDA, {}, extrasDaFila);
        }
        // `opcao_invalida` (só desta vez sem resposta com envio; na prática não acontece): o resumo cai
        // e a fila segue o bloco de sempre, logo abaixo (sem repetir os avisos dela). Nunca executa sem a opção.
        if (r.motivo === "opcao_invalida") {
          await acoes.descartarAcao(ctx, acao.id);
          blocosDoSistema.push({ type: "text", text: AVISO_RESUMO_DESCARTADO });
        }
        // `nao_esta_aberta` e `nao_encontrada`: já não há o que executar. Segue como "sim" solto.
        // A fila não anda sem o "sim" que grava (D76): o dono recebe o aviso antes do modelo.
        if (acao.fila.pedidos.length > 0) {
          await entregar(TEXTO_FILA_DESCARTADA);
          blocosDoSistema.push({ type: "text", text: AVISO_FILA_DESCARTADA });
        }
      } else if (
        conduzindo &&
        acao.tipo === "ligar_secretaria" &&
        ehLigarSecretaria(acao.itens) &&
        ehAgoraNao(textosPendentes) &&
        // Recusa só o "não" escrito depois do resumo e fora da espera do "sim" (na ação da fila, como o
        // "sim"): o que chegou antes (toque duplo) não recusa a oferta.
        seqsPendentes.every((s) => s > acao.seqResumo && !(acao.fila.daFila && chegouCedo(s)))
      ) {
        // Configuração guiada: "não" ou "depois" no resumo de ligar descarta a ação e segue a entrevista,
        // sem o modelo e sem outro texto antes do próximo passo. Não resolve assunto nenhum.
        await acoes.descartarAcao(ctx, acao.id);
        // O pedido partiu do dono (ainda não houve oferta): a recusa conta como a primeira oferta, e o
        // próximo passo não repete a oferta.
        if (estadoEnt.entrevista?.ofertasDeLigar === 0 && o.entrevista !== undefined) {
          await o.entrevista.marcarOferta(empresaId, vez.contaId, 0);
        }
        return fimDoTurnoSemModelo(null, {}, extrasDaFila, true);
      } else if (
        conduzindo &&
        acao.tipo === "ligar_secretaria" &&
        ehLigarSecretaria(acao.itens) &&
        ehAgoraNao(textosPendentes) &&
        acao.resumo !== null
      ) {
        // Toque duplo: o "não" foi escrito ANTES deste resumo, ou logo depois dele (dentro da espera do
        // "sim"), então não responde a ele. A ação fica aberta e o resumo sai de novo, sem o modelo e sem
        // descartar; o "sim" seguinte, depois da espera, liga. A fila (se houver) não cai. Se a ação já
        // venceu, não sai resumo: ela vence e a entrevista segue.
        if (acao.venceu) {
          await acoes.vencerAcao(ctx, acao.id);
          return fimDoTurnoSemModelo(TEXTO_ACAO_VENCIDA, {}, extrasDaFila, true);
        }
        return fimDoTurnoSemModelo(acao.resumo, {}, []);
      } else {
        // Comando novo, "não", "sim, mas às 15h", pergunta, resumo ilegível: o resumo anterior cai
        // (vencido, se já passou dos 15 minutos) e o modelo é avisado por um bloco do sistema.
        const caiu = acao.venceu
          ? await acoes.vencerAcao(ctx, acao.id)
          : await acoes.descartarAcao(ctx, acao.id);
        if (caiu) {
          blocosDoSistema.push({ type: "text", text: AVISO_RESUMO_DESCARTADO });
          if (comecaComAbertura) {
            avisosDoComecar.push(TEXTO_RESUMO_ANTERIOR_DESCARTADO);
          }
          if (acao.fila.pedidos.length > 0) {
            if (comecaComAbertura) {
              avisosDoComecar.push(TEXTO_FILA_DESCARTADA);
            } else {
              await entregar(TEXTO_FILA_DESCARTADA);
            }
            blocosDoSistema.push({ type: "text", text: AVISO_FILA_DESCARTADA });
          }
        }
      }
    }

    // --- Configuração guiada sem o modelo (3.4, passos 2 e 3). Só com a opção `entrevista`.
    if (o.entrevista !== undefined) {
      if (ehComecar(textosPendentes)) {
        // Os avisos do que caiu (se houver) vêm antes de qualquer texto desta resposta.
        const e = estadoEnt.entrevista;
        if (e === null) {
          return fimDoTurnoSemModelo(null, {}, [...avisosDoComecar, textoDoConvite(linkDeComecar)]);
        }
        if (!ehAberturaDoComecar(e)) {
          const fim =
            e.situacao === "concluida" ? TEXTO_FIM : textoDoTetoDaEntrevista(linkDeComecar);
          return fimDoTurnoSemModelo(null, {}, [...avisosDoComecar, fim]);
        }
        // A pergunta segue por último.
        return fimDoTurnoSemModelo(
          null,
          { trocasSemResolver: 0 },
          [...avisosDoComecar, textoDaAbertura(conversa.canal)],
          true,
        );
      }
      if (conduzindo && ehPular(textosPendentes)) {
        // O assunto é o da ÚLTIMA fala da secretária antes destas mensagens; sem pergunta, vai ao modelo.
        const menorSeq = Math.min(...seqsPendentes);
        const falas = (await conversas.transcricao(ctx)).filter(
          (m) => m.autor === "secretaria" && m.seq < menorSeq,
        );
        const ultimaFala = falas.at(-1);
        const bloco =
          ultimaFala === undefined
            ? null
            : blocoDaFala(ultimaFala.texto, estadoEnt.entrevista?.ramo ?? null);
        if (bloco !== null && o.entrevista !== undefined) {
          if (ehBlocoOpcional(bloco)) {
            await o.entrevista.resolver(empresaId, vez.contaId, bloco);
            return fimDoTurnoSemModelo(null, { trocasSemResolver: 0 }, [], true);
          }
          // Obrigatório: "pular" não tira o assunto. Se ele já ficou pronto pelo painel, o próximo passo
          // sai; se não, explica e repete a pergunta.
          const foto = await o.entrevista.lerFoto(empresaId);
          const e = estadoEnt.entrevista;
          const pronto =
            e !== null && estadoDosBlocos(foto, e).some((x) => x.bloco === bloco && x.pronto);
          if (!pronto) {
            return fimDoTurnoSemModelo(TEXTO_PULAR_OBRIGATORIO, {}, [], true);
          }
          return fimDoTurnoSemModelo(null, { trocasSemResolver: 0 }, [], true);
        }
      }
    }

    // --- O modelo. Conduzindo, a mensagem do turno leva por último a linha da entrevista (3.4, passo 4),
    // lida de novo: o que o dono acabou de resolver já conta.
    const linhaDoTurno: BlocoOpaco[] = [];
    if (conduzindo) {
      const agora = await estadoDaEntrevista(empresaId);
      if (agora.entrevista !== null && agora.foto !== null) {
        linhaDoTurno.push({
          type: "text",
          text: linhaDaEntrevista(
            agora.entrevista,
            agora.foto,
            proximoPasso(agora.foto, agora.entrevista),
          ),
        });
      }
    }
    await anexar("user", [...reparos, ...blocosDasMensagens, ...blocosDoSistema, ...linhaDoTurno]);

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
      preparacao,
      ...(janela === null ? {} : { mensagensDaJanela: janela.textos }),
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
        ...(conduzindo ? { entrevista: true } : {}),
      };
      estado.motivoSubidaPendente = null;
      try {
        const totais = await conversas.registrarChamada(vez, chamada, config.alertaMicrocentavos);
        // Se a chamada é da entrevista, a diferença de custo também sai do teto comum.
        if (conduzindo) {
          estado.entrevistaMicro += totais.custoMicrocentavos - estado.custoMicro;
        }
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
      ferramentas: preparacao ? DEFINICOES_FERRAMENTAS_PREPARACAO : DEFINICOES_FERRAMENTAS_DONO,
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
        // Configuração guiada: o teto dela (por empresa) vale antes de cada chamada que ela faria.
        if (
          conduzindo &&
          o.entrevista !== undefined &&
          (await o.entrevista.custoDaEntrevista(empresaId)) >= config.tetoEntrevistaMicrocentavos
        ) {
          await o.entrevista.marcarTeto(empresaId, vez.contaId);
          o.log.warn(
            { ...campos, codigo: "teto_entrevista" },
            "configuração guiada no teto de custo",
          );
          await encerrarComTexto(textoDoTetoDaEntrevista(linkDeComecar));
          return { tipo: "encerrado" };
        }
        // M8: o teto vale antes de cada chamada. O texto fixo diz quando o Modo Dono volta. A parte da
        // entrevista não conta aqui (ela tem o teto dela, acima).
        if (estado.custoMicro - estado.entrevistaMicro >= config.tetoMicrocentavos) {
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
        // Correção 2 da PR C: os `preparar_` iguais ao da frente (ou a outro já na fila) desta resposta.
        // Só valem se a primeira preparou; ganham o resultado `repetido` e não são recusa.
        let idsRepetidos = new Set<string>();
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
          if (idsRepetidos.has(idDoUso)) {
            resultados.push({
              type: "tool_result",
              tool_use_id: idDoUso,
              content: JSON.stringify({ repetido: true, proximo_passo: PROXIMO_PASSO_REPETIDO }),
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
          const repetidosDaLeva = new Set<string>();
          if (ehPreparar && !preparouAntes) {
            const seguintes = usos.slice(indiceDoUso + 1).flatMap((u) => {
              const nomeSeguinte = String(u.name);
              return (NOMES_QUE_PREPARAM as readonly string[]).includes(nomeSeguinte) &&
                ehObjetoSimples(u.input)
                ? [{ id: String(u.id), nome: nomeSeguinte, entrada: u.input }]
                : [];
            });
            // Correção 2 da PR C: o igual ao que está rodando, ou a outro seguinte já visto, não entra na fila.
            const vistos = new Set([chaveDoPedido(nome, uso.input)]);
            const unicos: { id: string; nome: string; entrada: Record<string, unknown> }[] = [];
            for (const s of seguintes) {
              const chave = chaveDoPedido(s.nome, s.entrada);
              if (vistos.has(chave)) {
                repetidosDaLeva.add(s.id);
                continue;
              }
              vistos.add(chave);
              unicos.push(s);
            }
            const indices = escolherDaFila(
              unicos.map((s) => ({ nome: s.nome, entrada: s.entrada })),
            );
            escolhidos = unicos.filter((_, i) => indices.includes(i));
            turno.fila = {
              pedidos: escolhidos.map((s) => ({ nome: s.nome, entrada: s.entrada })),
              seqsDoPedido: seqsPendentes,
              daFila: false,
              ...(janela === null || janela.seqs.length === 0 ? {} : { seqsDaJanela: janela.seqs }),
            };
          }
          // `VezPerdidaNoTurnoDono` sobe: a vez acabou no meio do turno e nada mais é gravado.
          const r = await executarFerramentaDono(ambiente, nome, uso.input);
          if (r.erro && ehPreparar) {
            recusadasNaLeva.push({ nome, entrada: uso.input });
          }
          if (ehPreparar && !preparouAntes && turno.preparou) {
            idsNaFila = new Set(escolhidos.map((s) => s.id));
            idsRepetidos = repetidosDaLeva;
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
    // Sem nome da atendente, só entra quem está na configuração guiada (ela pergunta o nome).
    const entrevistaAtual = o.entrevista === undefined ? null : await o.entrevista.ler(empresaId);
    if (configEmpresa.nomeAtendente === null && entrevistaAtual?.situacao !== "em_andamento") {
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
      versaoPrompt: (await estadoDaEntrevista(empresaId)).preparacao
        ? VERSAO_DO_PROMPT_PREPARACAO
        : VERSAO_DO_PROMPT_DONO,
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
