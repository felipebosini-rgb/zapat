/**
 * Conferência de uma resposta guardada antes de gravar (PR A de "responda assim sempre", etapa 3a).
 *
 * Confere primeiro o texto e depois a pergunta; em cada um, nesta ordem, para na primeira recusa:
 *  1. vazia ou longa (e a leitura recusar, caractere de controle): `texto_recusado`;
 *  2. valor (número, R$, porcentagem, ou a guarda de preço): `valor`;
 *  3. contato (telefone, CPF, CNPJ, e-mail), só quando vai guardar;
 *  4. `texto_recusado`: fecho do resumo ("responda sim") e as outras recusas da guarda (R7).
 *
 * `perguntaGuardada: null` quer dizer "só desta vez": nada será guardado, então a pergunta não é
 * conferida e o contato no texto passa.
 *
 * Não importa `src/db/*`. A secretária do cliente (`src/secretaria/`) não pode importar este arquivo.
 */

import {
  lerPerguntaDaResposta,
  lerTextoDaResposta,
  RESPOSTA_PERGUNTA_MAX,
  RESPOSTA_TEXTO_MAX,
  temContato,
  textoTemValor,
} from "../dominio/respostas.ts";
import { aplicarGuardas, type MotivoBarrado } from "../secretaria/guardas-saida.ts";
import { textoTemFecho } from "./mudancas-conversa.ts";

export type MotivoDaResposta = "vazia" | "longa" | "valor" | "contato" | "texto_recusado";

export type ConferenciaDaResposta =
  | { ok: true; texto: string; perguntaGuardada: string | null }
  | { ok: false; campo: "texto" | "pergunta"; motivo: MotivoDaResposta; frase: string };

const FRASE_VALOR_FINAL =
  "Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles.";

const FRASE_CONTATO =
  "Não guardo telefone, documento nem e-mail numa resposta. Se for o contato do negócio, coloque nas informações do negócio.";
const FRASE_RECUSADO = "Não consigo usar esse texto. Escreva de outro jeito.";

const FRASES: Readonly<Record<Campo, Record<MotivoDaResposta, string>>> = {
  texto: {
    vazia: "Escreva a resposta.",
    longa: `A resposta passou de ${RESPOSTA_TEXTO_MAX} letras. Encurte, por favor.`,
    valor: `Isso tem um número ou uma palavra que parece preço. ${FRASE_VALOR_FINAL} Escreva a resposta sem ele.`,
    contato: FRASE_CONTATO,
    texto_recusado: FRASE_RECUSADO,
  },
  pergunta: {
    vazia: "Escreva a pergunta.",
    longa: `A pergunta passou de ${RESPOSTA_PERGUNTA_MAX} letras. Encurte, por favor.`,
    valor: `Isso tem um número ou uma palavra que parece preço. ${FRASE_VALOR_FINAL} Escreva a pergunta sem ele.`,
    contato: FRASE_CONTATO,
    texto_recusado: FRASE_RECUSADO,
  },
};

type Campo = "texto" | "pergunta";

type Conferido = { ok: true; valor: string } | { ok: false; motivo: MotivoDaResposta };

/** Motivos da guarda de saída que são preço (R4). Os outros (R7, negação) são texto recusado. */
const MOTIVOS_DE_PRECO: ReadonlySet<MotivoBarrado> = new Set<MotivoBarrado>([
  "valor_fora_da_tabela",
  "valor_com_precos_desligados",
  "valor_minimo_sem_a_partir_de",
  "percentual",
]);

const recusa = (motivo: MotivoDaResposta): { ok: false; motivo: MotivoDaResposta } => ({
  ok: false,
  motivo,
});

/** Os motivos da guarda de saída com a conversa de orçamentos desligada e ligada. Vazio = passa. */
function motivosDaGuarda(texto: string): MotivoBarrado[] {
  return [false, true].flatMap((orcamentosLigados) => {
    const r = aplicarGuardas({
      texto,
      informarPrecos: true,
      precosCentavos: [],
      resumoDaProposta: null,
      orcamentosLigados,
    });
    return r.ok ? [] : [r.motivo];
  });
}

/**
 * Passos 2 a 4 sobre o texto já na forma canônica. `contato` só entra quando a resposta vai ser
 * guardada.
 */
function conferirConteudo(canonico: string, guardar: boolean): Conferido {
  const motivos = motivosDaGuarda(canonico);
  if (textoTemValor(canonico) || motivos.some((m) => MOTIVOS_DE_PRECO.has(m))) {
    return recusa("valor");
  }
  if (guardar && temContato(canonico)) {
    return recusa("contato");
  }
  if (textoTemFecho(canonico) || motivos.length > 0) {
    return recusa("texto_recusado");
  }
  return { ok: true, valor: canonico };
}

/** Passo 1 e 2 a 4 do texto da resposta. Espaços das pontas saem antes da leitura. */
function conferirTexto(bruto: unknown, guardar: boolean): Conferido {
  if (typeof bruto !== "string" || bruto.trim() === "") {
    return recusa("vazia");
  }
  const aparado = bruto.trim();
  if ([...aparado].length > RESPOSTA_TEXTO_MAX) {
    return recusa("longa");
  }
  const canonico = lerTextoDaResposta(aparado);
  if (canonico === null) {
    return recusa("texto_recusado");
  }
  return conferirConteudo(canonico, guardar);
}

/** Igual ao texto, mas a pergunta é uma linha só: quebras de linha viram espaço. */
function conferirPergunta(bruto: unknown): Conferido {
  if (typeof bruto !== "string") {
    return recusa("vazia");
  }
  const aparado = bruto.replace(/\r\n|\r|\n/gu, " ").trim();
  if (aparado === "") {
    return recusa("vazia");
  }
  if ([...aparado].length > RESPOSTA_PERGUNTA_MAX) {
    return recusa("longa");
  }
  const canonico = lerPerguntaDaResposta(aparado);
  if (canonico === null) {
    return recusa("texto_recusado");
  }
  return conferirConteudo(canonico, true);
}

export function conferirResposta(e: {
  texto: unknown;
  perguntaGuardada: unknown | null;
}): ConferenciaDaResposta {
  const guardar = e.perguntaGuardada !== null;

  const texto = conferirTexto(e.texto, guardar);
  if (!texto.ok) {
    return { ok: false, campo: "texto", motivo: texto.motivo, frase: FRASES.texto[texto.motivo] };
  }

  if (!guardar) {
    return { ok: true, texto: texto.valor, perguntaGuardada: null };
  }

  const pergunta = conferirPergunta(e.perguntaGuardada);
  if (!pergunta.ok) {
    return {
      ok: false,
      campo: "pergunta",
      motivo: pergunta.motivo,
      frase: FRASES.pergunta[pergunta.motivo],
    };
  }
  return { ok: true, texto: texto.valor, perguntaGuardada: pergunta.valor };
}
