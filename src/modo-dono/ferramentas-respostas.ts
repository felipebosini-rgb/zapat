/**
 * As duas ferramentas de respostas guardadas do Modo Dono (PR C, etapa 1): `preparar_resposta` (a
 * resposta a uma pergunta de cliente) e `preparar_mudar_resposta` (trocar ou desativar uma resposta
 * guardada). No molde de `ferramentas-config.ts`: aqui sai a recusa ou a entrada pronta; quem chama
 * `prepararGuardarResposta` ou `prepararMudanca` é `ferramentas-dono.ts`, pelo `preparado`. Nada grava
 * aqui: quem grava é o "sim" do dono (R17). Os textos fixos estão aqui letra por letra; mudar um deles
 * é mudar o teste `TEXTOS_FIXOS_DE_RESPOSTAS`.
 */
import { randomUUID } from "node:crypto";
import type {
  EntradaGuardarResposta,
  EntradaMudanca,
  ModoDonoAcoes,
  MotivoRecusaDono,
} from "../db/modo-dono-acoes.ts";
import { type ContextoDono, FECHO_DO_RESUMO, fechoDaAcao } from "../dominio/modo-dono.ts";
import type { ItemMudanca } from "../dominio/mudancas.ts";
import { textoParaCliente } from "../dominio/respostas.ts";
import { type ConferenciaDaResposta, conferirResposta } from "./conferir-resposta.ts";
import { cabeNoResumo } from "./mudancas-conversa.ts";

/** Até quantas letras do nome de uma pergunta cabem no rótulo (e na frase do nada_muda). */
const ROTULO_PERGUNTA_MAX = 90;

/** O que a ferramenta devolve: recusa (com código e orientação), motivo do banco, ou a entrada pronta. */
export type ResultadoDeResposta =
  | {
      readonly tipo: "recusa";
      readonly codigo: string;
      readonly orientacao: string;
      /** Só em `nada_muda`: a frase que o sistema diz ao dono (acerto 5). */
      readonly frase?: string;
    }
  | { readonly tipo: "motivo"; readonly motivo: MotivoRecusaDono }
  | { readonly tipo: "preparar_resposta"; readonly entrada: EntradaGuardarResposta }
  | { readonly tipo: "preparar_mudanca"; readonly entrada: EntradaMudanca };

// ---------------------------------------------------------------------------------------------
// Textos (letra por letra)
// ---------------------------------------------------------------------------------------------

const PERGUNTA_ILEGIVEL =
  "Não consegui ler essa pergunta. Diga ao dono para ver no painel, em Secretária, Perguntas e respostas.";
const RESPOSTA_DESATIVADA =
  "Essa resposta está desativada. Reativar é só no painel, em Secretária, Perguntas e respostas. Diga isso ao dono.";
const RESUMO_GRANDE =
  "O resumo ficou grande demais para confirmar por mensagem. Peça ao dono um texto menor.";
const FALTA_TEXTO_NOVO = "Falta o texto novo. Pergunte ao dono o que responder.";
const PERGUNTA_DA_RESPOSTA_SO_NO_PAINEL =
  "A pergunta dessa resposta só se acerta no painel, em Secretária, Perguntas e respostas. Diga isso ao dono.";
const RESPOSTA_IGUAL_OUTRA_PERGUNTA =
  "Essa já é a resposta guardada. Para responder este cliente, chame de novo com o mesmo substitui e pergunta_guardada igual à pergunta dele.";
const RESPOSTA_IGUAL_JANELA_ABERTA =
  "Essa já é a resposta guardada para essa mesma pergunta. Diga ao dono para enviar pelo painel, em Secretária, Perguntas e respostas.";
const RESPOSTA_IGUAL_JANELA_FECHADA =
  "Essa já é a resposta guardada para essa mesma pergunta, e o cliente não pode mais receber. Diga isso ao dono.";
const PRECO_NO_TEXTO_DA_RESPOSTA =
  " Se ele quiser mudar o preço de um serviço, ofereça preparar_preco.";
const CONTATO_COM_JANELA_ABERTA =
  " Para mandar só a este cliente, use o painel, em Secretária, Perguntas e respostas, no botão Só desta vez.";
const PERGUNTA_GUARDADA_NAO_SERVE = (frase: string): string =>
  `A pergunta guardada não serve: ${frase} Mande pergunta_guardada com a mesma dúvida, escrita de outro jeito.`;
const TEXTO_RECUSADO_ORIENTACAO = (frase: string): string =>
  `Diga ao dono, com estas palavras: ${frase}`;
const NADA_MUDA_ORIENTACAO = (frase: string): string =>
  `Diga ao dono, com estas palavras: ${frase}`;
const FRASE_JA_DESATIVADA = (p: string): string => `A resposta de "${p}" já está desativada.`;
const FRASE_JA_ASSIM = (p: string): string => `A resposta de "${p}" já está assim.`;

/**
 * Todos os textos fixos desta parte, para o teste que nenhum deles é barrado por
 * `termoQueAfirmaGravou` (os que levam dado entram com um exemplo).
 */
export const TEXTOS_FIXOS_DE_RESPOSTAS: readonly string[] = [
  PERGUNTA_ILEGIVEL,
  RESPOSTA_DESATIVADA,
  RESUMO_GRANDE,
  FALTA_TEXTO_NOVO,
  PERGUNTA_DA_RESPOSTA_SO_NO_PAINEL,
  RESPOSTA_IGUAL_OUTRA_PERGUNTA,
  RESPOSTA_IGUAL_JANELA_ABERTA,
  RESPOSTA_IGUAL_JANELA_FECHADA,
  PRECO_NO_TEXTO_DA_RESPOSTA,
  CONTATO_COM_JANELA_ABERTA,
  PERGUNTA_GUARDADA_NAO_SERVE("Não guardo nomes de pessoas."),
  TEXTO_RECUSADO_ORIENTACAO("Não consigo usar esse texto. Escreva de outro jeito."),
  NADA_MUDA_ORIENTACAO(FRASE_JA_ASSIM("Tem estacionamento?")),
  FRASE_JA_DESATIVADA("Tem estacionamento?"),
  FRASE_JA_ASSIM("Tem estacionamento?"),
];

// ---------------------------------------------------------------------------------------------
// Ajudantes
// ---------------------------------------------------------------------------------------------

const recusa = (codigo: string, orientacao: string): ResultadoDeResposta => ({
  tipo: "recusa",
  codigo,
  orientacao,
});

/** `nada_muda`: a orientação e a frase são as mesmas (molde de `daMontagem`, `ferramentas-config.ts`). */
const nadaMuda = (frase: string): ResultadoDeResposta => ({
  tipo: "recusa",
  codigo: "nada_muda",
  orientacao: NADA_MUDA_ORIENTACAO(frase),
  frase,
});

/** Corta um texto em `max` pontos de código, com "…" no fim quando corta (o rótulo e as frases). */
function cortarPontos(texto: string, max: number): string {
  const pontos = [...texto];
  return pontos.length > max ? `${pontos.slice(0, max).join("")}…` : texto;
}

/** O rótulo da ação: `resposta de "<pergunta guardada cortada>"`. */
export const rotuloDaResposta = (perguntaGuardada: string): string =>
  `resposta de "${cortarPontos(perguntaGuardada, ROTULO_PERGUNTA_MAX)}"`;

/**
 * A recusa do texto da resposta (`texto_recusado`), igual nos dois lugares. O contato só ganha a
 * frase do painel (Só desta vez) quando o cliente ainda recebe; o preço, a do preparar_preco.
 */
function recusaDoTexto(
  conf: Extract<ConferenciaDaResposta, { ok: false }>,
  janelaAberta: boolean | null,
): ResultadoDeResposta {
  let orientacao = TEXTO_RECUSADO_ORIENTACAO(conf.frase);
  if (conf.motivo === "valor") {
    orientacao += PRECO_NO_TEXTO_DA_RESPOSTA;
  }
  if (conf.motivo === "contato" && janelaAberta === true) {
    orientacao += CONTATO_COM_JANELA_ABERTA;
  }
  return recusa("texto_recusado", orientacao);
}

/** O texto de cada campo que a conferência recusou: `texto_recusado` ou `pergunta_recusada`. */
function recusaDaConferencia(
  conf: Extract<ConferenciaDaResposta, { ok: false }>,
  janelaAberta: boolean | null,
): ResultadoDeResposta {
  if (conf.campo === "pergunta") {
    return recusa("pergunta_recusada", PERGUNTA_GUARDADA_NAO_SERVE(conf.frase));
  }
  return recusaDoTexto(conf, janelaAberta);
}

// ---------------------------------------------------------------------------------------------
// preparar_resposta
// ---------------------------------------------------------------------------------------------

/**
 * Prepara a resposta a uma pergunta de cliente, na ordem do plano (6.1): a pergunta, a resposta
 * substituída (se houver), a pergunta guardada, a conferência, o igual, o item, o rótulo e o resumo.
 */
async function prepararResposta(
  acoes: ModoDonoAcoes,
  ctx: ContextoDono,
  e: Record<string, unknown>,
): Promise<ResultadoDeResposta> {
  const p = await acoes.lerPerguntaDoCodigo(ctx, String(e.pergunta));
  if (!p.ok) {
    return { tipo: "motivo", motivo: p.motivo };
  }
  if (!p.legivel) {
    return recusa("pergunta_ilegivel", PERGUNTA_ILEGIVEL);
  }
  const antes =
    typeof e.substitui === "string" ? await acoes.lerRespostaDoCodigo(ctx, e.substitui) : null;
  if (antes !== null && !antes.ok) {
    return { tipo: "motivo", motivo: antes.motivo };
  }
  if (antes?.ok && !antes.ativa) {
    return recusa("resposta_desativada", RESPOSTA_DESATIVADA);
  }
  const guardadaBruta = typeof e.pergunta_guardada === "string" ? e.pergunta_guardada : "";
  const guardada =
    guardadaBruta.trim() !== "" ? guardadaBruta : antes?.ok ? antes.pergunta : p.pergunta;

  const conf = conferirResposta({
    texto: e.resposta,
    perguntaOriginal: p.pergunta,
    perguntaGuardada: guardada,
  });
  if (!conf.ok) {
    return recusaDaConferencia(conf, p.janelaAberta);
  }
  // `guardar` é sempre verdadeiro aqui: a conferência devolve a pergunta guardada conferida.
  const texto = conf.texto;
  const perguntaGuardada = conf.perguntaGuardada ?? guardada;

  if (antes?.ok) {
    if (perguntaGuardada === antes.pergunta && texto === antes.texto) {
      const orientacao =
        p.pergunta !== antes.pergunta
          ? RESPOSTA_IGUAL_OUTRA_PERGUNTA
          : p.janelaAberta
            ? RESPOSTA_IGUAL_JANELA_ABERTA
            : RESPOSTA_IGUAL_JANELA_FECHADA;
      return recusa("resposta_igual", orientacao);
    }
  }

  const depois = { pergunta: perguntaGuardada, texto };
  const item: ItemMudanca = antes?.ok
    ? {
        alvo: "resposta",
        id: antes.id,
        nome: perguntaGuardada,
        antes: { pergunta: antes.pergunta, texto: antes.texto },
        depois,
      }
    : { alvo: "resposta", id: randomUUID(), nome: perguntaGuardada, antes: null, depois };

  const enviar = p.janelaAberta;
  const textoDoCliente = textoParaCliente(p.pergunta, texto);
  const guardaPergunta = perguntaGuardada !== p.pergunta;
  // Com outra pergunta na resposta que sai, o dono precisa ler de qual pergunta ela é (PR C, correção 1, C3).
  const trocaAntes = !antes?.ok
    ? ""
    : antes.pergunta !== perguntaGuardada
      ? `Hoje, para "${antes.pergunta}", eu respondo: "${antes.texto}". Vou trocar por esta.`
      : `Hoje eu respondo: "${antes.texto}". Vou trocar por esta.`;
  const resumoSemFecho = enviar
    ? [
        `Um cliente perguntou: "${p.pergunta}"`,
        `Vou responder: "${textoDoCliente}"`,
        guardaPergunta ? `Guardo para a pergunta: "${perguntaGuardada}".` : "",
        trocaAntes,
      ]
        .filter((parte) => parte !== "")
        .join(" ")
    : [
        `Um cliente perguntou: "${p.pergunta}" O cliente não vai receber, porque já passaram 24 horas da última mensagem dele. A resposta é: "${texto}".`,
        guardaPergunta ? `Guardo para a pergunta: "${perguntaGuardada}".` : "",
        trocaAntes,
        "Guardo para os próximos?",
      ]
        .filter((parte) => parte !== "")
        .join(" ");

  if (!cabeNoResumo(resumoSemFecho, fechoDaAcao("guardar_resposta", enviar))) {
    return recusa("resumo_grande", RESUMO_GRANDE);
  }
  return {
    tipo: "preparar_resposta",
    entrada: {
      perguntaId: p.id,
      enviar,
      itens: [item],
      resumo: resumoSemFecho,
      rotulo: rotuloDaResposta(perguntaGuardada),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// preparar_mudar_resposta
// ---------------------------------------------------------------------------------------------

/** Prepara trocar o texto de uma resposta guardada ou desativá-la (ainda não grava). */
async function prepararMudarResposta(
  acoes: ModoDonoAcoes,
  ctx: ContextoDono,
  e: Record<string, unknown>,
): Promise<ResultadoDeResposta> {
  const r = await acoes.lerRespostaDoCodigo(ctx, String(e.resposta));
  if (!r.ok) {
    return { tipo: "motivo", motivo: r.motivo };
  }
  const p = cortarPontos(r.pergunta, ROTULO_PERGUNTA_MAX);
  const desativar = e.acao === "desativar";
  if (!r.ativa) {
    if (desativar) {
      return nadaMuda(FRASE_JA_DESATIVADA(p));
    }
    return recusa("resposta_desativada", RESPOSTA_DESATIVADA);
  }

  let item: ItemMudanca;
  let resumoSemFecho: string;
  if (desativar) {
    item = {
      alvo: "resposta",
      id: r.id,
      nome: r.pergunta,
      antes: { ativa: true },
      depois: { ativa: false },
    };
    resumoSemFecho = `Desativo a resposta de "${r.pergunta}": "${r.texto}". Quando perguntarem, volto a consultar você.`;
  } else {
    const novo = typeof e.texto === "string" ? e.texto : "";
    if (novo.trim() === "") {
      return recusa("falta_campo", FALTA_TEXTO_NOVO);
    }
    const conf = conferirResposta({
      texto: novo,
      perguntaOriginal: r.pergunta,
      perguntaGuardada: r.pergunta,
    });
    if (!conf.ok) {
      // Esta ferramenta não tem `pergunta_guardada`: a pergunta recusada é a da própria resposta, que só
      // se acerta no painel (PR C, correção 1, C2).
      if (conf.campo === "pergunta") {
        return recusa("pergunta_recusada", PERGUNTA_DA_RESPOSTA_SO_NO_PAINEL);
      }
      return recusaDoTexto(conf, null);
    }
    if (conf.texto === r.texto) {
      return nadaMuda(FRASE_JA_ASSIM(p));
    }
    item = {
      alvo: "resposta",
      id: r.id,
      nome: r.pergunta,
      antes: { pergunta: r.pergunta, texto: r.texto },
      depois: { pergunta: r.pergunta, texto: conf.texto },
    };
    resumoSemFecho = `Troco a resposta de "${r.pergunta}": hoje é "${r.texto}", passa a ser "${conf.texto}".`;
  }

  if (!cabeNoResumo(resumoSemFecho, FECHO_DO_RESUMO)) {
    return recusa("resumo_grande", RESUMO_GRANDE);
  }
  return {
    tipo: "preparar_mudanca",
    entrada: {
      tipo: "mudar_resposta",
      itens: [item],
      resumo: resumoSemFecho,
      rotulo: rotuloDaResposta(r.pergunta),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------------------------

/** Executa uma das duas ferramentas de respostas (já conferidas pelo Zod). Nunca grava. */
export async function executarFerramentaDeResposta(
  acoes: ModoDonoAcoes,
  ctx: ContextoDono,
  nome: "preparar_resposta" | "preparar_mudar_resposta",
  e: Record<string, unknown>,
): Promise<ResultadoDeResposta> {
  return nome === "preparar_resposta"
    ? prepararResposta(acoes, ctx, e)
    : prepararMudarResposta(acoes, ctx, e);
}
