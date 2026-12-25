/**
 * O laço do agente (plano 9): recebe a mensagem do cliente, pega a vez da conversa, chama o modelo
 * com as ferramentas, executa o que ele pede e entrega a resposta. Quem manda é o backend:
 *
 *  - o modelo só PEDE; as travas ficam na agenda (R1, R3, R4, R10), na confirmação de três
 *    condições (R5, `conferirConfirmacao`) e nas guardas de saída (R4, R5, R7);
 *  - empresa, telefone e cliente vêm SEMPRE da conversa (`contextoDe`), nunca do modelo (R2);
 *  - limites por turno: 8 chamadas ao modelo, 12 ferramentas, 3 turnos seguidos, 150 s;
 *  - M7: erro, recusa ou `max_tokens` do Haiku refaz a chamada UMA vez no Sonnet; do Sonnet, chama
 *    o dono; M8: teto de custo antes de cada chamada; M9: uma linha em `chamadas_modelo` por chamada;
 *  - R8: conversa que precisa do dono fica calada, sem chamar o modelo;
 *  - orçamentos (fatia 2.1a): só conversa com `orcamentos_ligados` (decisão congelada na abertura)
 *    recebe as 4 ferramentas novas, a seção do prompt, os blocos do sistema (foto e novidades) e os
 *    valores liberados na guarda da R4; as outras ficam exatamente como eram;
 *  - cobrança (B1, PR C2): a reserva que o turno abriu sai como texto pronto logo depois das
 *    ferramentas, sem chamar o modelo de novo, e o histórico guarda a marca no lugar do endereço; as
 *    reservas que esperam pagamento vão num bloco do sistema e nas linhas do fim da resposta; a segunda
 *    barrada por pagamento ou endereço sai com texto pronto e a conversa segue (não chama o dono);
 *  - o log leva só ids e códigos: nunca texto de conversa, entrada de ferramenta, bloco do modelo
 *    ou chave; nada aqui lê `e.message` para decidir coisa alguma.
 */
import type { ConfigAmbienteSecretaria } from "../config.ts";
import { ErroRespostas, type Respostas } from "../db/respostas.ts";
import type {
  PagamentoDaReserva,
  PropostaAberta,
  ReservaDoCliente,
  SecretariaAgenda,
} from "../db/secretaria-agenda.ts";
import type { SecretariaConfig } from "../db/secretaria-config.ts";
import {
  type Conversa,
  contextoDe,
  ErroSecretaria,
  type MensagemPendente,
  type SecretariaConversas,
  type Vez,
} from "../db/secretaria-conversas.ts";
import type { OrcamentoDoCliente, SecretariaOrcamentos } from "../db/secretaria-orcamentos.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { conferirFoto } from "../dominio/orcamentos.ts";
import type { TextoDaResposta } from "../dominio/respostas.ts";
import {
  type ContextoConversa,
  LIMITE_MENSAGENS_CLIENTE_POR_CONVERSA,
  MAX_CHAMADAS_MODELO_POR_TURNO,
  MAX_FERRAMENTAS_POR_TURNO,
  MAX_TURNOS_SEGUIDOS,
  type MotivoChamada,
  type MotivoDono,
  type MotivoSubida,
  type Tom,
} from "../dominio/secretaria.ts";
import type { MensagemRecebida, ResultadoReceber, SaidaCanal, Secretaria } from "./canal.ts";
import {
  type CobrancaDaConversa,
  entradaDaGuardaDaReserva,
  linhaDePagamento,
  MARCA_DO_LINK,
  semTextosDoSistema,
  TEXTO_CONFERINDO_PAGAMENTO,
  TEXTO_SEM_CONTATO,
  TEXTO_SEM_ENDERECO,
  textoDaReserva,
  trocarLinkDePagamento,
} from "./cobranca.ts";
import { ehSimClaro } from "./confirmacao.ts";
import {
  DEFINICOES_FERRAMENTAS,
  DEFINICOES_ORCAMENTO,
  ehVezPerdida,
  executarFerramenta,
  PALAVRAS_EXTRAS_DO_ACEITE,
  type ResultadoFerramenta,
  VezPerdidaNoTurno,
} from "./ferramentas.ts";
import {
  AVISO_AO_MODELO,
  AVISO_DA_ESTIMATIVA_SEM_MOEDA,
  AVISO_DA_GRATUIDADE,
  AVISO_DO_HORARIO_COM_PONTO,
  aplicarGuardas,
  barradaSoPelaEstimativa,
  barradaSoPelaGratuidade,
  citaHoraComPonto,
  type EntradaGuardas,
  extrairEnderecos,
  type MotivoBarrado,
  type ReservaSemPagamento,
  textoMostraAProposta,
  tirarGratuidades,
  valoresCitados,
} from "./guardas-saida.ts";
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
} from "./modelo.ts";
import {
  custoNanoUsd,
  custoNanoUsdMaisCaro,
  custoPiorCasoNanoUsd,
  modeloTemPreco,
} from "./precos.ts";
import {
  blocoDeFotos,
  blocoDeNovidades,
  blocoDeReservas,
  blocoDeRespostas,
  blocosDoCliente,
  linhaDeContexto,
  MENSAGEM_FIXA,
  montarContextoDaConversa,
  montarSistema,
  VERSAO_DO_PROMPT,
} from "./prompt.ts";
import {
  type ChamadaDeFerramenta,
  ehFerramentaRepetida,
  esforcoDoModelo,
  gatilhoDeMensagem,
  gatilhoDeRecusas,
  modeloInicial,
  podeSubir,
} from "./roteamento.ts";

/** O que o log recebe: só ids, códigos e números. */
export interface LogSecretaria {
  info(campos: Record<string, string | number | boolean>, msg: string): void;
  warn(campos: Record<string, string | number | boolean>, msg: string): void;
  error(campos: Record<string, string | number | boolean>, msg: string): void;
}

export interface OpcoesLaco {
  readonly modelo: ModeloConversa;
  readonly saida: SaidaCanal;
  readonly config: ConfigAmbienteSecretaria;
  readonly conversas: SecretariaConversas;
  readonly agenda: SecretariaAgenda;
  readonly configEmpresa: SecretariaConfig;
  /**
   * Ligada e com o mínimo (R20). Só o canal `whatsapp` consulta: no simulador nunca é chamada.
   */
  readonly situacao: (empresaId: EmpresaId) => Promise<{ readonly atende: boolean }>;
  /** Os orçamentos (fatia 2.1a). Ausente: orçamentos desligados para todas as conversas. */
  readonly orcamentos?: SecretariaOrcamentos;
  /**
   * As respostas do negócio (fatia 2.1c-3). Ausente: a conversa não lê respostas, nem no contexto nem
   * nos avisos, e a conferência do "sim" não olha as entregas (como antes).
   */
  readonly respostas?: Respostas;
  /**
   * A cobrança da conversa (B1, PR C2). Ausente: a conversa não tem pagamento ligado e tudo é como antes
   * (serviço pago segue recusado, sem reservas no contexto nem no texto).
   */
  readonly cobranca?: CobrancaDaConversa;
  readonly log: LogSecretaria;
  /** Milissegundos desde qualquer origem fixa (o turno desiste aos 150 s). */
  readonly agora: () => number;
  /**
   * Como o aviso das guardas volta ao modelo. `system` (padrão): mensagem `{role: "system"}` logo
   * depois da última mensagem `user`, SEM a resposta barrada no histórico. `user`: o comportamento
   * do PR B (a resposta barrada fica no histórico e o aviso vai como `user` com o prefixo "[aviso
   * do sistema]"); existe só para a suíte comparar os dois.
   */
  readonly avisoDasGuardas?: "system" | "user";
}

/** O turno inteiro desiste aos 150 s (menos que os 3 minutos da vez). */
export const TURNO_MAX_MS = 150_000;

export { MENSAGEM_FIXA };

/**
 * R20: a secretária foi desligada (ou ficou sem o mínimo) no meio do turno. Nada mais é gravado
 * nem entregue: o turno para e as mensagens pendentes são marcadas como processadas (sem resposta).
 */
class DesligadaNoTurno extends Error {
  constructor() {
    super("desligada_no_turno");
    this.name = "DesligadaNoTurno";
  }
}

/**
 * O que entra no histórico quando o turno anterior acabou com o aviso `system` por último e o
 * cliente NÃO recebeu a mensagem fixa (queda do processo, vez perdida). Neutro: não afirma nada
 * ao cliente nem ao modelo sobre o que foi dito.
 */
export const TEXTO_RESPOSTA_NAO_ENVIADA = "(resposta anterior não enviada)";

/**
 * O que entra no histórico quando a secretária foi desligada (ou ficou sem o mínimo) com a mensagem
 * do cliente ainda sem resposta. Neutro: diz que a mensagem anterior não deve ser respondida agora, para
 * que, ligada de novo, a mensagem nova seja a única pendente que o modelo responde (R20).
 */
export const TEXTO_NAO_RESPONDIDA_DESLIGADA =
  "(mensagem anterior sem resposta: a secretária estava desligada. Não responder agora.)";

/**
 * R20: o resultado de uma ferramenta grava um compromisso com o cliente (o horário confirmado, ou o
 * aceite de um orçamento). Só o resultado sem erro conta. O conteúdo é JSON lido com cuidado (`unknown`).
 */
function ehCompromissoGravado(nome: string, r: ResultadoFerramenta): boolean {
  if (r.erro) {
    return false;
  }
  if (nome === "confirmar_agendamento") {
    return true;
  }
  if (nome !== "responder_orcamento") {
    return false;
  }
  try {
    const lido: unknown = JSON.parse(r.conteudo);
    return (
      typeof lido === "object" &&
      lido !== null &&
      (lido as { resposta?: unknown }).resposta === "aceito"
    );
  } catch {
    return false;
  }
}

const RESUMOS_DO_SISTEMA: Readonly<Record<string, string>> = {
  teto_custo: "A conversa atingiu o teto de custo; a secretária parou de responder.",
  laco: "A secretária passou do limite de chamadas ou de ferramentas num mesmo turno.",
  conversa_longa: "A conversa passou do limite de mensagens do cliente.",
  erro_modelo: "O modelo falhou e a secretária não conseguiu responder.",
  tempo: "O turno passou do tempo limite e a secretária parou de responder.",
  guarda: "A resposta da secretária foi barrada duas vezes pelas conferências de saída.",
};

type Campos = Record<string, string | number | boolean>;

/** Como um turno terminou: `parar` impede o laço externo de pegar mais mensagens. */
interface FimDoTurno {
  readonly parar: boolean;
}

function ehErroDoModelo(e: unknown): e is ErroModelo {
  return e instanceof ErroModelo;
}

/** Texto das respostas de texto do modelo. */
function textoDosBlocos(blocos: readonly BlocoOpaco[]): string {
  return blocos
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n")
    .trim();
}

/**
 * O resumo canônico de uma proposta, lido do resultado de `propor_*` no histórico do modelo (o
 * backend o montou e o devolveu: o modelo não o escreve). A última ocorrência do id; `null` se não há.
 */
function resumoDaPropostaNoHistorico(
  historico: readonly { readonly papel: string; readonly blocos: readonly unknown[] }[],
  propostaId: string,
): string | null {
  let resumo: string | null = null;
  for (const mensagem of historico) {
    if (mensagem.papel !== "user") {
      continue;
    }
    for (const bloco of mensagem.blocos) {
      if (typeof bloco !== "object" || bloco === null) {
        continue;
      }
      const { type, content, is_error: comErro } = bloco as Record<string, unknown>;
      if (type !== "tool_result" || comErro === true || typeof content !== "string") {
        continue;
      }
      try {
        const lido: unknown = JSON.parse(content);
        if (typeof lido === "object" && lido !== null) {
          const { proposta_id: id, resumo: r } = lido as Record<string, unknown>;
          if (id === propostaId && typeof r === "string") {
            resumo = r;
          }
        }
      } catch {
        // Resultado que não é JSON não é de proposta.
      }
    }
  }
  return resumo;
}

function usosDeFerramenta(blocos: readonly BlocoOpaco[]): BlocoOpaco[] {
  return blocos.filter((b) => b.type === "tool_use");
}

/** A mensagem da transcrição que o "desde" das novidades usa (só o autor, a ordem e a hora). */
export interface MensagemDaTranscricao {
  readonly autor: "cliente" | "secretaria";
  readonly seq: number;
  readonly criadaEm: Date;
}

/** O aviso que vem antes das novidades quando o turno anterior só entregou o link de pagamento. */
export const AVISO_DO_LINK_ANTERIOR =
  "[atualização do sistema: na mensagem anterior o cliente só recebeu o link de pagamento. Conte agora a ele o que vem a seguir, se ainda não contou.]";

/** Prefixo dos blocos que o sistema põe no histórico (os endereços deles são permitidos à resposta). */
const PREFIXO_DO_SISTEMA = "[atualização do sistema:";

/**
 * O "desde" das novidades de orçamento e de resposta do negócio (B1, PR C2, §6.7). Normalmente é a hora
 * da última mensagem do cliente antes das pendentes. Se a última mensagem do histórico é o link de
 * pagamento (`depoisDoLink`), o turno anterior só entregou o link: o que foi dito ao modelo nele não
 * chegou ao cliente, então o `desde` recua um grupo, para antes do grupo de mensagens do cliente que o
 * link respondeu. Sem essa mensagem antes, `null` (tudo é novidade, como na primeira vez).
 */
export function desdeDasNovidades(
  transcricao: readonly MensagemDaTranscricao[],
  primeiraDoTurno: number,
  depoisDoLink: boolean,
): Date | null {
  const antes = transcricao.filter((m) => m.seq < primeiraDoTurno);
  const ultimaDoCliente = (ate: number): Date | null =>
    antes.filter((m) => m.autor === "cliente" && m.seq < ate).at(-1)?.criadaEm ?? null;
  if (!depoisDoLink) {
    return ultimaDoCliente(Number.POSITIVE_INFINITY);
  }
  let i = antes.length - 1;
  // A mensagem da secretária que trouxe o link fica para trás.
  while (i >= 0 && antes[i]?.autor === "secretaria") {
    i -= 1;
  }
  // O grupo: as mensagens do cliente que o link respondeu, da última para trás, sem mensagem da
  // secretária entre elas.
  let primeiroDoGrupo: number | null = null;
  while (i >= 0 && antes[i]?.autor === "cliente") {
    primeiroDoGrupo = antes[i]?.seq ?? null;
    i -= 1;
  }
  if (primeiroDoGrupo === null) {
    return ultimaDoCliente(Number.POSITIVE_INFINITY);
  }
  return ultimaDoCliente(primeiroDoGrupo);
}

/** Uma mensagem do histórico do modelo que é o link de pagamento (o texto leva a marca, nunca o endereço). */
function ehMensagemDoLink(m: {
  readonly papel: string;
  readonly blocos: readonly BlocoOpaco[];
}): boolean {
  return (
    m.papel === "assistant" &&
    m.blocos.some((b) => b.type === "text" && String(b.text ?? "").includes(MARCA_DO_LINK))
  );
}

/**
 * A entrada da guarda da R4, montada na hora (`end_turn`) só com dados do banco (nunca do modelo):
 *  - `precosCentavos`: só serviços de tipo FIXO (o número interno de "sob orçamento" nunca é preço);
 *  - `precosMinimosCentavos`: os mínimos dos serviços "a partir de";
 *  - `valoresLiberadosCentavos` e `percentuaisLiberados`: os orçamentos deste cliente (mesmo telefone,
 *    mesma empresa, enviado e válido, ou aceito), só em conversa com orçamentos ligados;
 *  - `orcamentosLigados`: a guarda também lê a estimativa sem "R$" (R18), só em conversa ligada.
 * Sem o módulo de orçamentos, a entrada é a de sempre (todos os preços, nada mais).
 */
export async function entradaDasGuardas(a: {
  readonly ctx: ContextoConversa;
  readonly agenda: SecretariaAgenda;
  readonly orcamentos: SecretariaOrcamentos | undefined;
  readonly ligados: boolean;
  readonly texto: string;
  readonly resumoDaProposta: string | null;
  /** Para o aviso de uma leitura que falhou em conversa não ligada (só tipo e código vão ao log). */
  readonly log?: LogSecretaria;
}): Promise<EntradaGuardas> {
  const servicos = await a.agenda.servicosDaSecretaria(a.ctx);
  const informarPrecos = servicos.some((s) => s.precoCentavos !== null);
  const comPreco = servicos.flatMap((s) =>
    s.precoCentavos === null ? [] : [{ id: s.id, preco: s.precoCentavos }],
  );
  const entradaDeSempre = (): EntradaGuardas => ({
    texto: a.texto,
    informarPrecos,
    precosCentavos: comPreco.map((s) => s.preco),
    resumoDaProposta: a.resumoDaProposta,
  });
  if (a.orcamentos === undefined) {
    return entradaDeSempre();
  }
  let regras: Awaited<ReturnType<SecretariaOrcamentos["regrasDePreco"]>>;
  try {
    regras = await a.orcamentos.regrasDePreco(a.ctx);
  } catch (erro) {
    // Conversa NÃO ligada: sem ler os tipos, a guarda é a de sempre (como se o módulo não existisse).
    // Ligada: fecha (a resposta não sai sem conferir os preços).
    if (a.ligados || ehVezPerdida(erro)) {
      throw erro;
    }
    a.log?.error(
      { tipo: erro instanceof Error ? erro.name : "desconhecido", codigo: "regras_de_preco" },
      "leitura das regras de preço para a guarda falhou",
    );
    return entradaDeSempre();
  }
  const tipos = new Map(regras.map((r) => [r.servicoId, r.tipoPreco]));
  const liberados = a.ligados
    ? await a.orcamentos.valoresLiberados(a.ctx)
    : { valoresCentavos: [], percentuais: [] };
  return {
    texto: a.texto,
    informarPrecos,
    precosCentavos: comPreco.filter((s) => tipos.get(s.id) === "fixo").map((s) => s.preco),
    resumoDaProposta: a.resumoDaProposta,
    precosMinimosCentavos: comPreco
      .filter((s) => tipos.get(s.id) === "a_partir_de")
      .map((s) => s.preco),
    valoresLiberadosCentavos: liberados.valoresCentavos,
    percentuaisLiberados: liberados.percentuais,
    // R18: com orçamentos ligados, a estimativa sem "R$" ("uns 400") também é barrada.
    ...(a.ligados ? { orcamentosLigados: true } : {}),
  };
}

/**
 * A mensagem do valor que o dono entrega na conversa é gravada ANTES de o banco carimbar `enviado_em`
 * (mesma transação: a mensagem leva a hora do início dela, o carimbo a hora da gravação do orçamento).
 * A diferença é de milissegundos, ou de uma espera por trava; esta folga a cobre sem deixar passar uma
 * mensagem anterior de verdade.
 */
const TOLERANCIA_DA_ENTREGA_MS = 30_000;

/**
 * O texto pronto que sai na segunda barrada, quando o dono não foi chamado neste turno: a conferência
 * do pagamento, ou a resposta sem endereço ou sem contato que o negócio não tem.
 */
function textoProntoDaBarrada(motivo: MotivoBarrado): string {
  if (motivo === "pagamento_afirmado") {
    return TEXTO_CONFERINDO_PAGAMENTO;
  }
  if (motivo === "contato_do_modelo") {
    return TEXTO_SEM_CONTATO;
  }
  return TEXTO_SEM_ENDERECO;
}

/**
 * O aviso ao modelo de uma resposta barrada. Quando o motivo é valor e a barra veio só do "grátis" sem
 * dizer o quê (e a frase sem a gratuidade não cita outro valor nem percentual), o modelo recebe o
 * aviso que manda nomear a comodidade (`AVISO_DA_GRATUIDADE`). Os demais casos seguem como antes.
 */
export function avisoDaBarrada(
  entrada: EntradaGuardas,
  motivo: MotivoBarrado,
  texto: string,
): string {
  if (
    (motivo === "valor_fora_da_tabela" || motivo === "valor_com_precos_desligados") &&
    barradaSoPelaGratuidade(texto)
  ) {
    const semGratuidade = aplicarGuardas({ ...entrada, texto: tirarGratuidades(texto) });
    const outroValor =
      !semGratuidade.ok &&
      (semGratuidade.motivo === "percentual" ||
        semGratuidade.motivo === "valor_fora_da_tabela" ||
        semGratuidade.motivo === "valor_com_precos_desligados" ||
        semGratuidade.motivo === "valor_minimo_sem_a_partir_de");
    if (!outroValor) {
      return AVISO_DA_GRATUIDADE;
    }
  }
  const aviso = barradaSoPelaEstimativa(entrada)
    ? `${AVISO_AO_MODELO[motivo]} ${AVISO_DA_ESTIMATIVA_SEM_MOEDA}`
    : AVISO_AO_MODELO[motivo];
  // Horário com ponto barrado como valor ("Fica 14.30"): o aviso diz como escrever. Se o aviso da
  // estimativa já diz isso, não repete. A guarda não muda (correção 3A, achado 5).
  const valorBarrado =
    motivo === "valor_fora_da_tabela" || motivo === "valor_com_precos_desligados";
  if (valorBarrado && citaHoraComPonto(texto) && !aviso.includes("Se o número for um horário")) {
    return `${aviso}${AVISO_DO_HORARIO_COM_PONTO}`;
  }
  return aviso;
}

/** Monta o laço. Nada aqui importa o SDK: só a porta do modelo. */
export function criarLaco(o: OpcoesLaco): Secretaria {
  const { conversas, agenda, config, cobranca } = o;

  async function tomDaEmpresa(empresaId: Conversa["empresaId"]): Promise<Tom> {
    try {
      return (await o.configEmpresa.lerConfigSecretaria(empresaId)).tom;
    } catch {
      return "informal";
    }
  }

  // -------------------------------------------------------------------------------------------
  // Um turno
  // -------------------------------------------------------------------------------------------

  /** Um turno. Se a secretária for desligada no meio dele, para sem responder (R20). */
  async function executarTurno(
    vez: Vez,
    conversaId: string,
    pendentes: readonly MensagemPendente[],
    respostas: string[],
  ): Promise<FimDoTurno> {
    try {
      return await executarTurnoDeFato(vez, conversaId, pendentes, respostas);
    } catch (erro) {
      if (!(erro instanceof DesligadaNoTurno)) {
        throw erro;
      }
      // Todas as pendentes (não só as deste turno) saem da fila, sem resposta. Mensagem que chegou
      // durante o turno também fica processada; o laço de fora confere se chegou outra depois.
      const todas = await conversas.pendentesDoCliente(vez.empresaId, conversaId);
      await conversas.marcarProcessadas(
        vez,
        todas.map((p) => p.id),
      );
      // O histórico não pode terminar com a mensagem do cliente sem resposta: quando a secretária
      // voltar, essa mensagem não deve parecer pendente. Terminando em `assistant`, nada se acrescenta.
      const historico = await conversas.lerHistorico(vez.empresaId, conversaId);
      const ultimo = historico.at(-1);
      if (ultimo !== undefined && ultimo.papel !== "assistant") {
        await conversas.anexarHistorico(vez, "assistant", [
          { type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA },
        ]);
      }
      o.log.info(
        { empresaId: vez.empresaId, conversaId, codigo: "desligada_no_turno" },
        "secretária desligada no meio do turno",
      );
      return { parar: false };
    }
  }

  async function executarTurnoDeFato(
    vez: Vez,
    conversaId: string,
    pendentes: readonly MensagemPendente[],
    respostas: string[],
  ): Promise<FimDoTurno> {
    const empresaId = vez.empresaId;
    const campos: Campos = { empresaId, conversaId };
    const inicio = o.agora();

    const conversa = await conversas.lerConversa(empresaId, conversaId);
    if (conversa === null || conversa.estado !== "ativa") {
      return { parar: true };
    }
    // R20 (só canal whatsapp): desligada ou sem o mínimo, a secretária não grava nem responde. Depois
    // que um compromisso foi gravado neste turno (horário confirmado ou aceite de orçamento:
    // `gravouCompromisso`), só a leitura da ferramenta conta.
    let gravouCompromisso = false;
    const naoAtende = async (): Promise<boolean> =>
      conversa.canal === "whatsapp" && !(await o.situacao(empresaId)).atende;
    const naoAtendeAntesDaFerramenta = async (): Promise<boolean> => {
      if (!gravouCompromisso) {
        return naoAtende();
      }
      try {
        return await naoAtende();
      } catch {
        return true;
      }
    };
    if (await naoAtende()) {
      throw new DesligadaNoTurno();
    }
    const dados = await o.configEmpresa.lerDadosDaEmpresa(empresaId);
    if (dados === null) {
      o.log.error(campos, "empresa sem dados para o turno");
      return { parar: true };
    }
    const ctx: ContextoConversa = contextoDe(conversa);
    // Orçamentos ligados: decisão congelada na abertura da conversa (nunca muda no meio dela).
    const orcamentos = o.orcamentos;
    const ligados = orcamentos !== undefined && conversa.orcamentosLigados;
    const sistema = montarSistema(conversa.contextoEmpresa);
    const descartarRaciocinio = conversa.versaoPrompt !== VERSAO_DO_PROMPT;
    const idsPendentes = pendentes.map((p) => p.id);
    const seqsPendentes = pendentes.map((p) => p.seq);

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
    const turno = {
      chamouDono: false,
      resumoDaProposta: null as string | null,
      /** A reserva que este turno abriu: o texto do link sai logo depois das ferramentas (C2). */
      reserva: null as { readonly pagamento: PagamentoDaReserva } | null,
      /** `meus_agendamentos` foi lido neste turno: as reservas aguardando saem na entrega (correção 1). */
      mostrarLinhas: false,
      /**
       * Ids das reservas aguardando que o cliente ainda não recebeu o link nesta conversa (começo do
       * turno). Na entrega, só o que ainda aguarda sai (correção 2, achado 1: a lista pode estar velha).
       */
      pendentesDeLink: [] as readonly string[],
      /** As reservas cuja linha do link já saiu neste turno (não repete). */
      linhasEntregues: new Set<string>(),
      confirmouSemPagamento: false,
    };
    const chamadasDeFerramenta: ChamadaDeFerramenta[] = [];

    // --- Histórico: repara o que ficou pela metade e acrescenta a mensagem do cliente.
    const historico = await conversas.lerHistorico(empresaId, conversaId);
    const mensagens: MensagemModelo[] = historico.map((h) => ({
      papel: h.papel,
      blocos: h.blocos as BlocoOpaco[],
    }));

    const anexar = async (papel: PapelMensagem, blocos: readonly BlocoOpaco[]) => {
      await conversas.anexarHistorico(vez, papel, blocos);
      mensagens.push({ papel, blocos });
    };

    // Um aviso `system` não pode ser seguido por `user` (a API pede `assistant` depois dele, ou
    // nada). Se o turno anterior acabou com o aviso por último (a segunda tentativa nem chegou, ou
    // o processo caiu), fecha com um texto neutro: o cliente NÃO recebeu nada (a mensagem fixa só
    // entra no histórico por `encerrarComDono`, que a entrega).
    const fecharAvisoPendente = async (texto: string): Promise<void> => {
      if (mensagens.at(-1)?.papel === "system") {
        await anexar("assistant", [{ type: "text", text: texto }]);
      }
    };
    await fecharAvisoPendente(TEXTO_RESPOSTA_NAO_ENVIADA);

    const ultima = mensagens.at(-1);
    // O turno anterior terminou com o link de pagamento (a marca no histórico): ver `desdeDasNovidades`.
    const depoisDoLink = ultima !== undefined && ehMensagemDoLink(ultima);
    let reparos: BlocoOpaco[] =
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
    // R20 (só canal whatsapp): o turno anterior caiu com a mensagem do cliente sem resposta no histórico
    // e a secretária foi desligada e ligada (`ligar` tirou essa mensagem da fila). Ela não pode parecer
    // pendente ao lado da nova: fecha com o texto neutro, como o caminho do turno parado. "Sem resposta"
    // é pela hora do banco, não pela ordem: a mensagem da pendente chegou depois da última linha do
    // histórico e a secretária não disse nada depois dela. Ordem não serve: o cliente pode escrever de
    // novo enquanto a secretária responde, e a resposta cai entre as duas.
    if (conversa.canal === "whatsapp" && (ultima?.papel === "user" || reparos.length > 0)) {
      const primeira = Math.min(...seqsPendentes);
      if (await conversas.ficouSemResposta(empresaId, conversaId, primeira)) {
        if (reparos.length > 0) {
          await anexar("user", reparos);
        }
        await anexar("assistant", [{ type: "text", text: TEXTO_NAO_RESPONDIDA_DESLIGADA }]);
        reparos = [];
      }
    }

    // Orçamentos ligados: o vencimento é gravado de forma preguiçosa (melhor esforço; só tipo no log)
    // e o modelo fica sabendo, em blocos próprios do sistema, das fotos e do que o dono decidiu.
    const blocosDoSistema: BlocoOpaco[] = [];
    // Novidades de orçamento e de resposta: vão juntas, depois da foto, e antes delas o aviso do link.
    const novidadesDoTurno: BlocoOpaco[] = [];
    // "Desde" = a última mensagem do cliente antes das pendentes: o que o dono decidiu depois dela o
    // modelo ainda não sabe (a hora das linhas do histórico não é exposta; a do cliente é anterior ou
    // igual, então no máximo repete o que já foi dito, nunca deixa de dizer). Lida UMA vez, para os
    // orçamentos e as respostas.
    const primeiraDoTurno = Math.min(...seqsPendentes);
    const transcricaoDoDesde =
      ligados || o.respostas !== undefined
        ? await conversas.transcricao(empresaId, conversaId)
        : [];
    const desde = desdeDasNovidades(transcricaoDoDesde, primeiraDoTurno, depoisDoLink);
    if (ligados) {
      try {
        await orcamentos.vencerOrcamentos(empresaId);
      } catch (erro) {
        o.log.warn(
          { ...campos, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "vencimento dos orçamentos falhou",
        );
      }
      const fotos = await orcamentos.fotosDasMensagens(ctx, seqsPendentes);
      const bloco = blocoDeFotos(
        fotos.reduce((soma, f) => soma + f.quantidade, 0),
        pendentes.length,
      );
      if (bloco !== null) {
        blocosDoSistema.push({ type: "text", text: bloco });
      }
      const novidades = blocoDeNovidades(
        await orcamentos.novidadesParaOModelo(ctx, desde),
        await tomDaEmpresa(empresaId),
        desde !== null,
      );
      if (novidades !== null) {
        novidadesDoTurno.push({ type: "text", text: novidades });
      }
    }
    // Respostas do negócio (fatia 2.1c-3): o que mudou desde `desde` (ou desde a abertura, no primeiro
    // turno) e, só no primeiro turno, as perguntas do telefone que ainda esperam. Falha na leitura: tenta
    // mais uma vez na hora (correção 3A, achado 3). Se falhar de novo, o erro sobe e o turno falha como
    // quando `transcricao` falha: a mensagem do cliente não entra no histórico e fica pendente, e o aviso
    // sai no próximo turno, porque `desde` não andou. Só tipo e código vão ao log.
    if (o.respostas !== undefined) {
      const respostas = o.respostas;
      const lerRespostas = async () => ({
        novidades: await respostas.novidadesDeRespostas(ctx, desde ?? conversa.abertaEm),
        esperando: desde === null ? await respostas.perguntasDoTelefone(ctx) : [],
      });
      let lido: Awaited<ReturnType<typeof lerRespostas>>;
      try {
        lido = await lerRespostas();
      } catch (erro) {
        if (ehVezPerdida(erro)) {
          throw erro;
        }
        o.log.warn(
          {
            ...campos,
            tipo: erro instanceof Error ? erro.name : "desconhecido",
            codigo: erro instanceof ErroRespostas ? erro.codigo : "inesperado",
          },
          "leitura das respostas do negócio falhou; tentando de novo",
        );
        lido = await lerRespostas();
      }
      const bloco = blocoDeRespostas({
        respostas: lido.novidades.respostas,
        entregas: lido.novidades.entregas,
        dispensadas: lido.novidades.dispensadas,
        esperando: lido.esperando,
      });
      if (bloco !== null) {
        novidadesDoTurno.push({ type: "text", text: bloco });
      }
    }
    if (depoisDoLink && novidadesDoTurno.length > 0) {
      blocosDoSistema.push({ type: "text", text: AVISO_DO_LINK_ANTERIOR });
    }
    blocosDoSistema.push(...novidadesDoTurno);

    // Cobrança (C2): as reservas que esperam pagamento, num bloco próprio. Falha na leitura: segue sem.
    if (cobranca !== undefined) {
      try {
        let lista = await agenda.reservasDoCliente(ctx);
        // As `abrindo` são abertas antes, como em `meus_agendamentos`, e a lista é relida (falha: segue assim).
        if (lista.some((r) => r.situacao === "abrindo")) {
          for (const r of lista) {
            if (r.situacao !== "abrindo") {
              continue;
            }
            try {
              await cobranca.abrirPagamento(empresaId, r.cobrancaId);
            } catch (erro) {
              o.log.warn(
                {
                  ...campos,
                  tipo: erro instanceof Error ? erro.name : "desconhecido",
                  codigo: "abertura_falhou",
                },
                "abertura do pagamento falhou",
              );
            }
          }
          lista = await agenda.reservasDoCliente(ctx);
        }
        const aguardando = lista.filter(
          (r) => r.situacao === "aguardando" || r.situacao === "abrindo" || r.situacao === "teste",
        );
        const bloco = blocoDeReservas(
          aguardando.map((r) => ({
            servico: r.servicoNome,
            dia: r.dia,
            hora: r.hora,
            ate: r.reservaRotulo,
          })),
        );
        if (bloco !== null) {
          blocosDoSistema.push({ type: "text", text: bloco });
        }
        // Correção 1, achado 4: a reserva que espera pagamento e cujo endereço não está em nenhuma mensagem
        // da secretária desta conversa sai com a linha no turno (o cliente não pode ficar sem o link).
        const esperam = lista.filter((r) => r.situacao === "aguardando");
        if (esperam.length > 0) {
          const transcricaoDaConversa = await conversas.transcricao(empresaId, conversaId);
          turno.pendentesDeLink = esperam
            .filter(
              (r) =>
                !transcricaoDaConversa.some(
                  (m) =>
                    m.autor === "secretaria" &&
                    m.texto.includes(cobranca.enderecoDaPagina(r.referencia)),
                ),
            )
            .map((r) => r.cobrancaId);
        }
      } catch (erro) {
        o.log.warn(
          {
            ...campos,
            tipo: erro instanceof Error ? erro.name : "desconhecido",
            codigo: "reservas_falhou",
          },
          "leitura das reservas para o contexto falhou",
        );
      }
    }

    const linha = linhaDeContexto(dados.agoraLocal, dados.fusoHorario);
    await anexar("user", [
      ...reparos,
      ...pendentes.flatMap((p): BlocoOpaco[] =>
        blocosDoCliente(
          linha,
          // Correção 1, achado 19: o link de pagamento que o cliente colou vai ao modelo só como rótulo.
          cobranca === undefined
            ? p.texto
            : trocarLinkDePagamento(p.texto, cobranca.enderecoDaPagina("")),
        ).map((text): BlocoOpaco => ({ type: "text", text })),
      ),
      ...blocosDoSistema,
    ]);

    // --- Contadores.
    const mensagensCliente = conversa.mensagensCliente + pendentes.length;
    estado.trocas += 1;
    await conversas.atualizarContadores(vez, {
      maisMensagensCliente: pendentes.length,
      maisTrocasSemResolver: 1,
    });

    // --- Auxiliares do turno.
    /**
     * O texto que sai com as linhas do link (correção 1, achados 3 e 4; correção 2, achado 1): as reservas
     * que esperam pagamento agora e que o cliente ainda não recebeu nesta conversa (`pendentesDeLink`, do
     * começo do turno) e, se o turno leu `meus_agendamentos`, todas as que esperam. A lista é relida aqui,
     * então a reserva cancelada ou paga no turno não sai. Cada uma sai uma vez no turno; quem já tem o
     * endereço no texto que sai não repete. Falha na leitura: sem linhas, só log.
     */
    const comLinhasDoLink = async (texto: string): Promise<string> => {
      if (cobranca === undefined) {
        return texto;
      }
      if (turno.pendentesDeLink.length === 0 && !turno.mostrarLinhas) {
        return texto;
      }
      let agora: readonly ReservaDoCliente[];
      try {
        agora = await agenda.reservasDoCliente(ctx);
      } catch (erro) {
        o.log.warn(
          {
            ...campos,
            tipo: erro instanceof Error ? erro.name : "desconhecido",
            codigo: "reservas_falhou",
          },
          "leitura das reservas para o link falhou",
        );
        return texto;
      }
      const candidatas = agora.filter(
        (r) =>
          r.situacao === "aguardando" &&
          (turno.mostrarLinhas || turno.pendentesDeLink.includes(r.cobrancaId)),
      );
      const linhas: string[] = [];
      for (const r of candidatas) {
        const endereco = cobranca.enderecoDaPagina(r.referencia);
        if (turno.linhasEntregues.has(r.cobrancaId) || texto.includes(endereco)) {
          continue;
        }
        turno.linhasEntregues.add(r.cobrancaId);
        linhas.push(linhaDePagamento(r, endereco));
      }
      return linhas.length === 0 ? texto : `${texto}\n\n${linhas.join("\n")}`;
    };

    const entregar = async (textoDoTurno: string): Promise<void> => {
      if (!gravouCompromisso && (await naoAtende())) {
        throw new DesligadaNoTurno();
      }
      const texto = await comLinhasDoLink(textoDoTurno);
      await conversas.gravarMensagemSecretaria(vez, texto);
      respostas.push(texto);
      try {
        await o.saida.entregar(conversaId, texto);
      } catch (erro) {
        // A mensagem já está gravada; só o envio falhou. Nunca se registra o texto.
        o.log.error(
          { ...campos, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "entrega da resposta falhou",
        );
      }
    };

    /** Chama o dono pelo sistema e avisa o cliente com a mensagem fixa (uma vez só por turno). */
    const encerrarComDono = async (motivo: MotivoDono, chaveDoResumo: string): Promise<void> => {
      if (!gravouCompromisso && (await naoAtende())) {
        throw new DesligadaNoTurno();
      }
      if (!turno.chamouDono) {
        const r = await conversas.chamarDono(vez, {
          motivo,
          resumo: RESUMOS_DO_SISTEMA[chaveDoResumo] ?? null,
        });
        if (r.ok) {
          turno.chamouDono = true;
        }
      }
      const fixa = MENSAGEM_FIXA[await tomDaEmpresa(empresaId)];
      await entregar(fixa);
      // O cliente recebeu a mensagem fixa: se o turno barrou alguma resposta (há aviso `system` no
      // histórico), ela entra como `assistant` (só cresce), salvo se o último item já é uma
      // `assistant`; isso também fecha o aviso pendente. Sem aviso, o histórico fica como está.
      if (
        mensagens.at(-1)?.papel !== "assistant" &&
        (barradas > 0 || mensagens.at(-1)?.papel === "system")
      ) {
        await anexar("assistant", [{ type: "text", text: fixa }]);
      }
    };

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

    /**
     * Outra reserva deste cliente que morreu sem pagamento (vencida ou cancelada, nas últimas 24
     * h): o texto da reserva nova avisa que vale só este link (C2; correção 1, achado 13). Falha na leitura:
     * não há aviso, só log.
     */
    const haOutraMorta = async (cobrancaId: string): Promise<boolean> => {
      try {
        return await agenda.temOutraReservaMorta(ctx, cobrancaId);
      } catch (erro) {
        o.log.warn(
          {
            ...campos,
            tipo: erro instanceof Error ? erro.name : "desconhecido",
            codigo: "reservas_falhou",
          },
          "leitura das reservas para o aviso falhou",
        );
        return false;
      }
    };

    /**
     * Outra reserva deste cliente ainda aguardando pagamento: com ela, "Pague só por este link" seria falso
     * (correção 3, sugestão 2). Falha na leitura conta como "há outra" (sem a frase, só log).
     */
    const haOutraAguardando = async (cobrancaId: string): Promise<boolean> => {
      try {
        const lista = await agenda.reservasDoCliente(ctx);
        return lista.some((r) => r.situacao === "aguardando" && r.cobrancaId !== cobrancaId);
      } catch (erro) {
        o.log.warn(
          {
            ...campos,
            tipo: erro instanceof Error ? erro.name : "desconhecido",
            codigo: "reservas_falhou",
          },
          "leitura das reservas para o aviso de outra reserva falhou",
        );
        return true;
      }
    };

    /**
     * O texto do link da reserva que este turno abriu (C2, §6.4): entregue logo depois das ferramentas,
     * sem chamar o modelo de novo. Com `comHistorico`, o histórico guarda o mesmo texto com a marca no
     * lugar do endereço (em `teste`, sem endereço: o texto igual com a marca no fim).
     */
    const entregarReserva = async (comHistorico: boolean): Promise<void> => {
      const reserva = turno.reserva;
      if (reserva === null) {
        return;
      }
      if (cobranca === undefined) {
        throw new Error("reserva_sem_cobranca");
      }
      const p = reserva.pagamento;
      const tom = await tomDaEmpresa(empresaId);
      // "Pague só por este link" só vale se nenhuma outra reserva do cliente ainda espera pagamento.
      const outraVencida =
        (await haOutraMorta(p.cobrancaId)) && !(await haOutraAguardando(p.cobrancaId));
      const endereco = p.situacao === "teste" ? null : cobranca.enderecoDaPagina(p.referencia);
      const texto = textoDaReserva(tom, p, { endereco, outraVencida });
      await entregar(texto);
      if (comHistorico) {
        const doHistorico =
          p.situacao === "teste"
            ? `${texto} ${MARCA_DO_LINK}`
            : textoDaReserva(tom, p, { endereco: MARCA_DO_LINK, outraVencida });
        await anexar("assistant", [{ type: "text", text: doHistorico }]);
      }
    };

    /**
     * As entradas da C2 para as guardas (§ item 5): os endereços e os contatos permitidos (sempre; são
     * as informações da empresa e os blocos do sistema, crus), a reserva sem
     * pagamento e os valores liberados pelas reservas aguardando e pela proposta aberta (quando a
     * resposta cita valor). Leitura que falha sobe: sem ela a resposta não sai conferida.
     */
    const completarGuardas = async (
      base: EntradaGuardas,
      texto: string,
    ): Promise<EntradaGuardas> => {
      const doSistema = mensagens.flatMap((m) =>
        m.papel === "user"
          ? m.blocos
              .filter(
                (b) =>
                  b.type === "text" &&
                  typeof b.text === "string" &&
                  b.text.startsWith(PREFIXO_DO_SISTEMA),
              )
              .map((b) => String(b.text))
          : [],
      );
      const enderecosPermitidos = [
        ...extrairEnderecos(conversa.contextoEmpresa),
        ...doSistema.flatMap((t) => extrairEnderecos(t)),
      ];
      let reservaSemPagamento: ReservaSemPagamento | undefined;
      const valoresDasReservas: number[] = [];
      if (cobranca !== undefined) {
        // A guarda liga com qualquer reserva que não foi paga, não só com a mais nova (correção 1, achado 7).
        const semPagamento = await agenda.reservasSemPagamento(ctx);
        if (semPagamento.length > 0) {
          reservaSemPagamento = entradaDaGuardaDaReserva({
            reservas: semPagamento,
            confirmados: (await agenda.agendamentosDoCliente(ctx)).map((a) => ({
              dia: a.dia,
              hora: a.rotulo,
            })),
            confirmouNesteTurno: turno.confirmouSemPagamento,
          });
        }
        if (base.informarPrecos) {
          for (const r of await agenda.reservasDoCliente(ctx)) {
            if (r.situacao === "aguardando") {
              valoresDasReservas.push(r.valorCentavos);
            }
          }
        }
      }
      // A proposta aberta e não vencida: o valor que ela disse não pode ser barrado pela guarda (o
      // orçamento devolvido pode vencer com ela). Só se a resposta cita valor.
      const valoresDaProposta: number[] = [];
      // Só com cobrança (correção 1, achado 10): sem Mercado Pago a conversa é a de hoje, sem consulta a mais.
      if (cobranca !== undefined && valoresCitados(texto).length > 0) {
        const aberta = await agenda.propostaAberta(ctx);
        const resumo =
          aberta !== null && aberta.expiraEm.getTime() > Date.now()
            ? resumoDaPropostaNoHistorico(mensagens, aberta.id)
            : null;
        if (resumo !== null && !resumo.includes("a partir de")) {
          valoresDaProposta.push(...valoresCitados(resumo));
        }
      }
      return {
        ...base,
        enderecosPermitidos,
        contatosPermitidos: [conversa.contextoEmpresa, ...doSistema],
        ...(reservaSemPagamento === undefined ? {} : { reservaSemPagamento }),
        valoresLiberadosCentavos: [
          ...(base.valoresLiberadosCentavos ?? []),
          ...valoresDasReservas,
          ...valoresDaProposta,
        ],
      };
    };

    // Um "sim" só se gasta uma vez por turno: ou confirma o horário, ou aceita o orçamento. Quem
    // gastou primeiro guarda a vez; o outro não vale (o cliente respondeu a uma coisa só). Repetir o
    // mesmo uso (confirmar de novo depois de uma falha da agenda) segue valendo.
    let simGastoNoTurno: "horario" | "orcamento" | null = null;

    // R5: as três condições do "sim".
    const conferirConfirmacao = async (proposta: PropostaAberta): Promise<boolean> => {
      if (simGastoNoTurno === "orcamento") {
        return false;
      }
      // O resumo canônico da proposta, como o backend o devolveu ao modelo. Sem ele não há como
      // saber o que o cliente viu: recusa.
      const resumo = resumoDaPropostaNoHistorico(
        await conversas.lerHistorico(empresaId, conversaId),
        proposta.id,
      );
      if (resumo === null) {
        return false;
      }
      const primeira = Math.min(...seqsPendentes);
      const transcricaoDaConversa = await conversas.transcricao(empresaId, conversaId);
      // Respostas do negócio levadas a esta conversa (fatia 2.1c-3, R5): a resposta do dono não é a
      // mensagem que mostrou a proposta. Leitura que falha sobe: sem ela, o "sim" não confirma.
      const entregas = o.respostas === undefined ? [] : await o.respostas.entregasDaConversa(ctx);
      // 1. A proposta foi MOSTRADA: a última mensagem da secretária, depois da proposta e antes da
      //    resposta do cliente, que traz a hora e o dia do resumo. A mensagem fixa de "vou chamar o
      //    responsável" (guarda barrada 2x, teto, tempo...) não tem hora nem dia: não conta, e a
      //    proposta que o cliente nunca viu não vira "sim" depois de o dono liberar a conversa.
      const mostrada = transcricaoDaConversa
        .filter(
          (m) =>
            m.autor === "secretaria" &&
            !entregas.includes(m.seq) &&
            m.seq > proposta.seqMensagemCliente &&
            m.seq < primeira &&
            textoMostraAProposta(semTextosDoSistema(m.texto), resumo),
        )
        .at(-1);
      if (mostrada === undefined) {
        return false;
      }
      // 2. Uma resposta do dono foi entregue depois da proposta mostrada e antes do "sim": o "sim" é
      //    para outra coisa, então não confirma o horário (mostra o resumo de novo).
      if (entregas.some((seq) => seq > mostrada.seq && seq < primeira)) {
        return false;
      }
      // 3. A resposta é a seguinte: as mensagens tratadas agora são as primeiras do cliente depois dela.
      if (!seqsPendentes.every((s) => s > mostrada.seq)) {
        return false;
      }
      if (
        transcricaoDaConversa.some(
          (m) => m.autor === "cliente" && m.seq > mostrada.seq && m.seq < primeira,
        )
      ) {
        return false;
      }
      // Com orçamentos ligados: se, depois da mensagem da proposta, a secretária entregou o valor de
      // um orçamento (o painel), o "sim" é ambíguo (horário ou valor?): não confirma o horário.
      if (ligados && orcamentos !== undefined) {
        const valoresEnviados = (await orcamentos.orcamentosDoCliente(ctx, { estado: "enviado" }))
          .map((o) => o.valorCentavos)
          .filter((v): v is number => v !== null);
        if (
          valoresEnviados.length > 0 &&
          transcricaoDaConversa.some(
            (m) =>
              m.autor === "secretaria" &&
              m.seq > mostrada.seq &&
              m.seq < primeira &&
              valoresCitados(m.texto).some((v) => valoresEnviados.includes(v)),
          )
        ) {
          return false;
        }
      }
      // 4. É um "sim" claro (todas as mensagens tratadas agora).
      if (!pendentes.every((p) => ehSimClaro(p.texto, { tipo: proposta.tipo }))) {
        return false;
      }
      simGastoNoTurno = "horario";
      return true;
    };

    // R5 aplicada ao aceite de um orçamento (tão forte quanto a da proposta de horário). Todas valem:
    //  1. a secretária MOSTROU o valor: uma mensagem dela NESTA conversa, depois do envio do valor
    //     (hora do banco) e antes da resposta do cliente, com o valor do orçamento escrito em reais;
    //  2. a resposta é a seguinte: as mensagens tratadas agora são as primeiras do cliente depois dela,
    //     todas depois do envio, e nenhuma proposta de horário está aberta (o "sim" seria dela);
    //  3. é um "sim" claro, com "aceito", "aceita" e "topo" também valendo;
    //  4. um "sim" aceita no máximo um orçamento por turno, e não vale se já confirmou um horário.
    let aceiteDoTurno = false;
    const conferirAceite = async (orcamento: OrcamentoDoCliente): Promise<boolean> => {
      const enviadoEm = orcamento.enviadoEm;
      const valor = orcamento.valorCentavos;
      if (
        aceiteDoTurno ||
        simGastoNoTurno === "horario" ||
        enviadoEm === null ||
        valor === null ||
        pendentes.length === 0
      ) {
        return false;
      }
      if (
        !pendentes.every((p) => ehSimClaro(p.texto, { palavrasExtras: PALAVRAS_EXTRAS_DO_ACEITE }))
      ) {
        return false;
      }
      const primeira = Math.min(...seqsPendentes);
      const transcricaoDaConversa = await conversas.transcricao(empresaId, conversaId);
      // Respostas do negócio entregues (fatia 2.1c-3, R5): não contam como o valor mostrado.
      const entregas = o.respostas === undefined ? [] : await o.respostas.entregasDaConversa(ctx);
      const horas = new Map(
        transcricaoDaConversa.filter((m) => m.autor === "cliente").map((m) => [m.seq, m.criadaEm]),
      );
      const depoisDoEnvio = enviadoEm.getTime() - TOLERANCIA_DA_ENTREGA_MS;
      if (
        !pendentes.every((p) => {
          const chegou = horas.get(p.seq);
          return chegou !== undefined && chegou.getTime() > enviadoEm.getTime();
        })
      ) {
        return false;
      }
      const mostrada = transcricaoDaConversa
        .filter(
          (m) =>
            m.autor === "secretaria" &&
            !entregas.includes(m.seq) &&
            m.seq < primeira &&
            m.criadaEm.getTime() >= depoisDoEnvio &&
            valoresCitados(semTextosDoSistema(m.texto)).includes(valor),
        )
        .at(-1);
      if (mostrada === undefined) {
        return false;
      }
      if (entregas.some((seq) => seq > mostrada.seq && seq < primeira)) {
        return false;
      }
      if (!seqsPendentes.every((s) => s > mostrada.seq)) {
        return false;
      }
      if (
        transcricaoDaConversa.some(
          (m) => m.autor === "cliente" && m.seq > mostrada.seq && m.seq < primeira,
        )
      ) {
        return false;
      }
      const aberta = await agenda.propostaAberta(ctx);
      if (aberta !== null && aberta.expiraEm.getTime() > Date.now()) {
        return false;
      }
      aceiteDoTurno = true;
      simGastoNoTurno = "orcamento";
      return true;
    };

    const ambiente = {
      ctx,
      vez,
      agenda,
      conversas,
      log: o.log,
      conferirConfirmacao,
      ...(orcamentos === undefined
        ? {}
        : { orcamentos: { modulo: orcamentos, ligados, conferirAceite } }),
      ...(o.respostas === undefined ? {} : { respostas: o.respostas }),
      ...(cobranca === undefined ? {} : { cobranca }),
      pedirReforco: async (): Promise<"subiu" | "ja_em_reforco" | "nao_disponivel"> => {
        if (estado.modeloAtual === config.modeloReforco || estado.subiuEm !== null) {
          return "ja_em_reforco";
        }
        return (await subir("pedir_reforco")) ? "subiu" : "nao_disponivel";
      },
      turno,
    };

    // --- Conversa longa: chama o dono sem chamar o modelo.
    if (mensagensCliente > LIMITE_MENSAGENS_CLIENTE_POR_CONVERSA) {
      await encerrarComDono("conversa_longa", "conversa_longa");
      await conversas.marcarProcessadas(vez, idsPendentes);
      return { parar: true };
    }

    // --- Gatilhos que dependem da mensagem (M2).
    const transcricao = await conversas.transcricao(empresaId, conversaId);
    const primeiraPendente = Math.min(...seqsPendentes);
    const anteriores = transcricao
      .filter((m) => m.autor === "cliente" && m.seq < primeiraPendente)
      .map((m) => m.texto);
    const gatilho = gatilhoDeMensagem({
      pendentes: pendentes.map((p) => p.texto),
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
          o.log.warn(campos, "conversa cruzou o alerta de custo");
        }
      } catch (e) {
        if (ehVezPerdida(e)) {
          // A chamada já saiu e custou: soma o custo sem conferir o turno, e o turno acaba em silêncio.
          try {
            await conversas.registrarChamadaTardia(vez, chamada);
          } catch (e2) {
            o.log.error(
              { ...campos, codigo: e2 instanceof ErroSecretaria ? e2.codigo : "inesperado" },
              "custo da chamada tardia não registrado",
            );
          }
          throw new VezPerdidaNoTurno();
        }
        throw e;
      }
    };

    // As 10 de sempre; mais as 4 dos orçamentos só se a conversa os tem ligados.
    const ferramentasDoPedido = ligados
      ? [...DEFINICOES_FERRAMENTAS, ...DEFINICOES_ORCAMENTO]
      : DEFINICOES_FERRAMENTAS;

    const montarPedido = (modelo: string): PedidoModelo => ({
      modelo,
      sistema,
      ferramentas: ferramentasDoPedido,
      mensagens: [...mensagens],
      esforco: esforcoDoModelo(config, modelo),
      maxTokens: config.maxTokens,
      // O que sobra do turno: a chamada (e as novas tentativas dela) nunca passa dos 150 s.
      prazoMs: Math.max(1, TURNO_MAX_MS - (o.agora() - inicio)),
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
        return usos.length === 0 && (textoDosBlocos(r.blocos) !== "" || turno.chamouDono);
      }
      return false;
    };

    /**
     * Uma chamada ao modelo com teto, limites e M7. Devolve a resposta aceita ou `encerrado`
     * (o dono já foi chamado e o cliente avisado).
     */
    const obterResposta = async (): Promise<Obtida> => {
      let aposErroDoHaiku = false;
      for (let tentativa = 0; tentativa < 2; tentativa += 1) {
        // M8: o teto vale antes de cada chamada.
        if (estado.custoMicro >= config.tetoMicrocentavos) {
          await encerrarComDono("teto_custo", "teto_custo");
          return { tipo: "encerrado" };
        }
        if (estado.chamadas >= MAX_CHAMADAS_MODELO_POR_TURNO) {
          await encerrarComDono("laco", "laco");
          return { tipo: "encerrado" };
        }
        if (o.agora() - inicio > TURNO_MAX_MS) {
          await encerrarComDono("erro_modelo", "tempo");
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

        // R20: antes de cada chamada, se não gravou o horário neste turno e está desligada, não chama.
        if (!gravouCompromisso && (await naoAtende())) {
          throw new DesligadaNoTurno();
        }
        const t0 = o.agora();
        let resposta: RespostaModelo | null = null;
        let codigoDoErro: string | null = null;
        let semRetentativa = false;
        try {
          resposta = await o.modelo.responder(pedido);
        } catch (e) {
          if (ehErroDoModelo(e)) {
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
          await encerrarComDono("erro_modelo", "erro_modelo");
          return { tipo: "encerrado" };
        }
        const eraOReforco = modelo === config.modeloReforco;
        if (eraOReforco || tentativa === 1 || !(await subir("erro_modelo"))) {
          await encerrarComDono("erro_modelo", "erro_modelo");
          return { tipo: "encerrado" };
        }
        aposErroDoHaiku = true;
      }
      await encerrarComDono("erro_modelo", "erro_modelo");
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
        let interrompidas = 0;
        let recusasAntes = estado.recusas;
        let gatilhoDeFerramenta: MotivoSubida | null = null;
        for (const uso of usos) {
          const idDoUso = String(uso.id);
          const semTempo = o.agora() - inicio > TURNO_MAX_MS;
          if (estado.ferramentas >= MAX_FERRAMENTAS_POR_TURNO || semTempo) {
            estouroDeTempo = estouroDeTempo || semTempo;
            estouro = true;
            resultados.push({
              type: "tool_result",
              tool_use_id: idDoUso,
              content: JSON.stringify({ erro: "limite_do_turno" }),
              is_error: true,
            });
            continue;
          }
          // R20: desligada (ou sem o mínimo) antes desta ferramenta: ela não roda.
          if (await naoAtendeAntesDaFerramenta()) {
            interrompidas += 1;
            resultados.push({
              type: "tool_result",
              tool_use_id: idDoUso,
              content: JSON.stringify({ erro: "interrompido" }),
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
          // `VezPerdidaNoTurno` sobe: a vez acabou no meio do turno e nada mais é gravado.
          const r = await executarFerramenta(ambiente, nome, uso.input);
          estado.recusas = r.erro ? estado.recusas + 1 : 0;
          if (r.erro === false && nome === "confirmar_agendamento") {
            estado.trocas = 0;
          }
          if (ehCompromissoGravado(nome, r)) {
            gravouCompromisso = true;
          }
          resultados.push({
            type: "tool_result",
            tool_use_id: idDoUso,
            content: r.conteudo,
            ...(r.erro ? { is_error: true } : {}),
          });
        }
        try {
          await anexar("user", resultados);
        } catch (erro) {
          // A reserva já existe: o texto com o link sai mesmo se o histórico falhou (o cliente não pode
          // ficar com uma reserva sem o texto). O erro que sobe é este, o do histórico; se a entrega
          // também falhar, o dela só vai ao log, com o tipo.
          if (turno.reserva !== null) {
            try {
              await entregarReserva(false);
            } catch (erroDaEntrega) {
              o.log.error(
                {
                  ...campos,
                  tipo: erroDaEntrega instanceof Error ? erroDaEntrega.name : "desconhecido",
                  codigo: "entrega_da_reserva_falhou",
                },
                "entrega do link falhou depois de falha no histórico",
              );
            }
          }
          throw erro;
        }
        // Reserva aberta neste turno: o texto com o link sai antes de qualquer outra gravação ou saída.
        if (turno.reserva !== null) {
          await entregarReserva(true);
        }
        // R20: uma ferramenta foi interrompida e nada foi gravado neste turno: para aqui.
        if (interrompidas > 0 && !gravouCompromisso) {
          throw new DesligadaNoTurno();
        }
        if (estado.recusas !== recusasAntes) {
          await conversas.atualizarContadores(vez, { recusasSeguidas: estado.recusas });
          recusasAntes = estado.recusas;
        }
        if (estouro) {
          await (estouroDeTempo
            ? encerrarComDono("erro_modelo", "tempo")
            : encerrarComDono("laco", "laco"));
          break;
        }
        const g = gatilhoDeRecusas(estado.recusas) ?? gatilhoDeFerramenta;
        if (turno.reserva !== null) {
          // Com a reserva entregue, o turno acaba: o modelo não responde de novo. Se chamou o dono
          // nesta resposta, a mensagem fixa sai também.
          if (turno.chamouDono) {
            await entregar(MENSAGEM_FIXA[await tomDaEmpresa(empresaId)]);
          }
          if (g !== null) {
            await subir(g);
          }
          break;
        }
        if (g !== null) {
          await subir(g);
        }
        continue;
      }

      // end_turn: guardas de saída, gravação e entrega.
      // A resposta só entra no histórico depois das guardas: a barrada NÃO fica nele (o aviso
      // `system` não pode seguir uma `assistant`) e o histórico continua só crescendo.
      if (!gravouCompromisso && (await naoAtende())) {
        throw new DesligadaNoTurno();
      }
      const avisoComoSystem = (o.avisoDasGuardas ?? "system") === "system";
      const texto = textoDosBlocos(resposta.blocos);
      if (texto === "") {
        // Só possível depois de chamar o dono: o cliente ainda precisa ouvir algo.
        await anexar("assistant", resposta.blocos);
        await entregar(MENSAGEM_FIXA[await tomDaEmpresa(empresaId)]);
        break;
      }
      const entradaBase = await entradaDasGuardas({
        ctx,
        agenda,
        orcamentos,
        ligados,
        texto,
        resumoDaProposta: turno.resumoDaProposta,
        log: o.log,
      });
      const entradaGuardas = await completarGuardas(entradaBase, texto);
      const guardas = aplicarGuardas(entradaGuardas);
      if (guardas.ok) {
        await anexar("assistant", resposta.blocos);
        await entregar(guardas.texto);
        break;
      }
      if (!avisoComoSystem) {
        await anexar("assistant", resposta.blocos);
      }
      barradas += 1;
      o.log.warn(
        { ...campos, motivo: guardas.motivo, tentativa: barradas },
        "resposta barrada pelas guardas",
      );
      if (barradas >= 2) {
        // Pagamento afirmado, endereço ou contato inventado na segunda barrada: o sistema responde com um
        // texto pronto e a conversa segue (não chama o dono).
        if (
          guardas.motivo === "pagamento_afirmado" ||
          guardas.motivo === "endereco_do_modelo" ||
          guardas.motivo === "contato_do_modelo"
        ) {
          // O texto é o do motivo desta (segunda) barrada, não o da primeira (decisão A.2, etapa 2b).
          // Dono chamado neste turno: sai a mensagem fixa, não o texto pronto (correção 1, achado 11).
          const pronto = turno.chamouDono
            ? MENSAGEM_FIXA[await tomDaEmpresa(empresaId)]
            : textoProntoDaBarrada(guardas.motivo);
          // Decisão A.2 (etapa 2b): o texto pronto leva a linha das reservas que esperam, mesmo sem
          // `meus_agendamentos` neste turno (a leitura é na entrega). Com o dono chamado, sai só a fixa.
          turno.mostrarLinhas = !turno.chamouDono;
          await entregar(pronto);
          await anexar("assistant", [{ type: "text", text: pronto }]);
          break;
        }
        await encerrarComDono("nao_sei_responder", "guarda");
        break;
      }
      const aviso = avisoDaBarrada(entradaGuardas, guardas.motivo, texto);
      if (avisoComoSystem) {
        await anexar("system", [{ type: "text", text: aviso }]);
      } else {
        await anexar("user", [{ type: "text", text: `[aviso do sistema] ${aviso}` }]);
      }
    }

    // --- Fim do turno. Todo caminho que sai com o aviso por último já avisou o cliente com a
    // mensagem fixa (`encerrarComDono`, que a grava como `assistant`); isto é só rede de segurança.
    await fecharAvisoPendente(TEXTO_RESPOSTA_NAO_ENVIADA);
    await conversas.marcarProcessadas(vez, idsPendentes);
    return { parar: turno.chamouDono };
  }

  // -------------------------------------------------------------------------------------------
  // Entrada
  // -------------------------------------------------------------------------------------------

  async function receber(m: MensagemRecebida): Promise<ResultadoReceber> {
    const { empresaId } = m;
    const dados = await o.configEmpresa.lerDadosDaEmpresa(empresaId);
    if (dados === null || !dados.ativa) {
      return { situacao: "recusada", motivo: "desligada" };
    }
    const configEmpresa = await o.configEmpresa.lerConfigSecretaria(empresaId);
    if (configEmpresa.nomeAtendente === null) {
      return { situacao: "recusada", motivo: "nao_configurada" };
    }
    // R20: no WhatsApp, desligada ou sem o mínimo não grava nada e não chama o modelo.
    if (m.canal === "whatsapp" && !(await o.situacao(empresaId)).atende) {
      return { situacao: "recusada", motivo: "nao_ligada" };
    }
    // Foto (orçamentos): tamanho e tipo pelo CONTEÚDO, antes de abrir ou gravar qualquer coisa.
    const foto = m.foto;
    if (foto !== undefined && (o.orcamentos === undefined || !conferirFoto(foto.bytes).ok)) {
      return { situacao: "recusada", motivo: "dado_invalido" };
    }
    if (
      m.canal === "simulador" &&
      (await conversas.mensagensDeTesteHoje(empresaId)) >= config.simuladorPorDia
    ) {
      return { situacao: "recusada", motivo: "limite_simulador" };
    }

    // Orçamentos ligados: lido do banco agora e congelado na abertura (conversa que já existe mantém).
    let ligadosAgora = false;
    if (o.orcamentos !== undefined) {
      try {
        ligadosAgora = await o.orcamentos.orcamentosLigados(empresaId);
      } catch (erro) {
        // Não leu: segue como desligado (a conversa atende como sempre atendeu), só o tipo do erro vai ao log.
        ligadosAgora = false;
        o.log.error(
          { empresaId, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "falha ao ler se os orçamentos estão ligados; conversa aberta sem eles",
        );
      }
    }
    // Respostas do negócio (fatia 2.1c-3): as ativas agora, congeladas na abertura. Se não leu, abre sem
    // elas (só o tipo do erro vai ao log).
    let respostasAgora: TextoDaResposta[] = [];
    if (o.respostas !== undefined) {
      try {
        respostasAgora = (await o.respostas.respostasAtivas(empresaId)).map((r) => ({
          pergunta: r.pergunta,
          texto: r.texto,
        }));
      } catch (erro) {
        o.log.error(
          { empresaId, tipo: erro instanceof Error ? erro.name : "desconhecido" },
          "falha ao ler as respostas do negócio; conversa aberta sem elas",
        );
      }
    }
    const aberta = await conversas.abrirOuAcharConversa({
      empresaId,
      canal: m.canal,
      telefone: m.telefone,
      ...(m.iniciadaPor === undefined ? {} : { iniciadaPor: m.iniciadaPor }),
      modeloInicial: modeloInicial(config),
      contextoEmpresa: montarContextoDaConversa(
        dados,
        configEmpresa,
        configEmpresa.nomeAtendente,
        ligadosAgora,
        respostasAgora,
      ),
      versaoPrompt: VERSAO_DO_PROMPT,
      ...(ligadosAgora ? { orcamentosLigados: true } : {}),
    });
    if (!aberta.ok) {
      return {
        situacao: "recusada",
        motivo: aberta.motivo === "empresa_inativa" ? "desligada" : "dado_invalido",
      };
    }
    const conversaId = aberta.conversa.id;

    // A foto só vale numa conversa com orçamentos ligados (a decisão congelada na abertura).
    if (foto !== undefined && !aberta.conversa.orcamentosLigados) {
      return { situacao: "recusada", motivo: "dado_invalido" };
    }
    const gravada =
      foto !== undefined && o.orcamentos !== undefined
        ? await o.orcamentos.gravarMensagemComFoto(
            empresaId,
            conversaId,
            m.texto.trim() === "" ? "(foto)" : m.texto,
            { bytes: foto.bytes },
            m.idExterno,
          )
        : await conversas.gravarMensagemCliente(empresaId, conversaId, m.texto, m.idExterno);
    if (!gravada.ok) {
      return {
        situacao: "recusada",
        motivo: gravada.motivo === "duplicada" ? "duplicada" : "dado_invalido",
      };
    }

    // R8: conversa que precisa do dono fica calada, sem chamar o modelo.
    const atual = await conversas.lerConversa(empresaId, conversaId);
    if (atual === null || atual.estado !== "ativa") {
      return { situacao: "calada", conversaId };
    }

    let vez: Vez | null = await conversas.pegarVez(empresaId, conversaId);
    if (vez === null) {
      return { situacao: "na_fila", conversaId };
    }

    const respostas: string[] = [];
    let turnos = 0;
    let parar = false;
    try {
      for (;;) {
        // Até 3 turnos seguidos enquanto houver mensagens pendentes.
        while (turnos < MAX_TURNOS_SEGUIDOS && !parar) {
          const pendentes = await conversas.pendentesDoCliente(empresaId, conversaId);
          if (pendentes.length === 0) {
            break;
          }
          turnos += 1;
          parar = (await executarTurno(vez, conversaId, pendentes, respostas)).parar;
        }
        await conversas.soltarVez(vez);
        const vezSolta = vez;
        vez = null;
        if (parar || turnos >= MAX_TURNOS_SEGUIDOS) {
          break;
        }
        // Uma mensagem pode ter chegado entre a última conferência e a vez solta: não fica sem tratar.
        const sobras = await conversas.pendentesDoCliente(empresaId, vezSolta.conversaId);
        if (sobras.length === 0) {
          break;
        }
        vez = await conversas.pegarVez(empresaId, conversaId);
        if (vez === null) {
          break;
        }
      }
    } catch (erro) {
      if (vez !== null) {
        await conversas.soltarVez(vez).catch(() => false);
      }
      if (erro instanceof VezPerdidaNoTurno || ehVezPerdida(erro)) {
        o.log.warn({ empresaId, conversaId }, "vez perdida no meio do turno");
        return { situacao: "respondida", conversaId, respostas };
      }
      o.log.error(
        {
          empresaId,
          conversaId,
          tipo: erro instanceof Error ? erro.name : "desconhecido",
          codigo: erro instanceof ErroSecretaria ? erro.codigo : "inesperado",
        },
        "turno da secretária falhou",
      );
      throw erro;
    }
    return { situacao: "respondida", conversaId, respostas };
  }

  return { receber };
}
