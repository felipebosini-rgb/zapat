/**
 * A montagem das mudanças de configuração que a conversa do dono pede (fatia 2.1c-1, PR C). Puro:
 * sem banco, sem modelo, sem relógio. Recebe a configuração lida e a entrada já conferida, e devolve
 * "nada muda" (com a frase que o dono ouve) ou a mudança pronta para `prepararMudanca`: itens,
 * resumo sem o fecho e rótulo. Quem escreve `antes` e `depois` é o backend; o modelo só aponta
 * códigos e copia números (R18). O "sim" e a gravação ficam em `src/db/modo-dono-acoes.ts`.
 *
 * Os textos ao dono estão aqui letra por letra (briefing prC, seção 3.4.8). Mudar um texto é mudar
 * um teste da seção 4.
 */
import type {
  AtendimentoNaSemana,
  ConfiguracaoDoDono,
  EntradaMudanca,
  ServicoDaConfiguracao,
} from "../db/modo-dono-acoes.ts";
import { formatarReais, lerPreco } from "../dominio/dinheiro.ts";
import { listaComE } from "../dominio/entrevista.ts";
import { DIAS_NA_TELA, type DiaSemana, type Intervalo, NOMES_DIAS } from "../dominio/horarios.ts";
import { FECHO_DO_RESUMO, RESUMO_ACAO_MAX, RESUMO_ACAO_MAX_BYTES } from "../dominio/modo-dono.ts";
import type {
  CamposRegras,
  CamposSecretaria,
  CamposServico,
  ItemMudanca,
  ServicoDoProfissional,
} from "../dominio/mudancas.ts";
import { podeCobrarAoReservar, rotuloDoPreco, type TipoPreco } from "../dominio/orcamentos.ts";
import type { Tom } from "../dominio/secretaria.ts";
import { contemTermo, normalizarComSeparadores, normalizarTexto } from "../secretaria/texto.ts";
import { conferirValorDoDono, podeSerPreco, valoresEscritosPeloDono } from "./valor-do-dono.ts";

/** O que a montagem devolve: nada muda (a frase para o dono), ou a mudança pronta. */
export type ResultadoMontagem =
  | { readonly tipo: "nada_muda"; readonly frase: string }
  | { readonly tipo: "mudanca"; readonly entrada: EntradaMudanca };

// ---------------------------------------------------------------------------------------------
// Textos e formas
// ---------------------------------------------------------------------------------------------

/** O preço de tabela dito do jeito do tipo; sem rótulo (sob orçamento), "sob orçamento". */
export function dizerPreco(tipo: TipoPreco, centavos: number): string {
  return rotuloDoPreco(tipo, centavos) ?? "sob orçamento";
}

/** "fechado" sem intervalo; senão "HH:MM às HH:MM" unidos por " e ". */
export function dizerHorario(intervalos: readonly Intervalo[]): string {
  return intervalos.length === 0
    ? "fechado"
    : intervalos.map((i) => `${i.inicio} às ${i.fim}`).join(" e ");
}

const ORDEM_DE_INICIO = (a: Intervalo, b: Intervalo): number =>
  a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0;

/** Os intervalos de um dia em ordem de início, sem mudar o original. */
function emOrdem(intervalos: readonly Intervalo[]): Intervalo[] {
  return [...intervalos].sort(ORDEM_DE_INICIO);
}

/** Dois horários são o mesmo (mesmos intervalos, na mesma ordem). */
function mesmoHorario(a: readonly Intervalo[], b: readonly Intervalo[]): boolean {
  return (
    a.length === b.length && a.every((x, i) => x.inicio === b[i]?.inicio && x.fim === b[i]?.fim)
  );
}

// ---------------------------------------------------------------------------------------------
// 3.4.1 Resumo que cabe
// ---------------------------------------------------------------------------------------------

/**
 * Cabe no limite de pontos e de bytes com o fecho (o do resumo, por padrão; o da resposta com envio,
 * `FECHO_DA_RESPOSTA`, na PR C etapa 1)? Nunca corta: quem não cabe é recusado.
 */
export function cabeNoResumo(resumoSemFecho: string, fecho: string = FECHO_DO_RESUMO): boolean {
  const completo = `${resumoSemFecho} ${fecho}`;
  return (
    [...completo].length <= RESUMO_ACAO_MAX &&
    Buffer.byteLength(completo, "utf8") <= RESUMO_ACAO_MAX_BYTES
  );
}

// ---------------------------------------------------------------------------------------------
// 3.4.2 Marca de repetição ("todo sábado", "em todos")
// ---------------------------------------------------------------------------------------------

const DIA = "(?:domingo|segunda|terca|quarta|quinta|sexta|sabado)";
const DIAS = "(?:domingos|segundas|tercas|quartas|quintas|sextas|sabados)";
const MARCAS_DE_REPETICAO: readonly RegExp[] = [
  /(?:^| )(?:todos|todas|sempre)(?: |$)/u,
  new RegExp(`(?:^| )(?:todo|toda) (?:dia|semana|${DIA})(?: |$)`, "u"),
  new RegExp(`(?:^| )${DIAS}(?: |$)`, "u"),
  new RegExp(`(?:^| )de ${DIA}(?: feira)? a ${DIA}(?: |$)`, "u"),
  /(?:^| )(?:a partir de agora|a partir de hoje|de agora em diante|daqui pra frente|daqui para frente)(?: |$)/u,
];

/** Alguma mensagem do turno diz que vale sempre (D44)? */
export function temMarcaDeRepeticao(mensagens: readonly string[]): boolean {
  return mensagens.some((mensagem) => {
    const normalizado = normalizarTexto(mensagem);
    return MARCAS_DE_REPETICAO.some((marca) => marca.test(normalizado));
  });
}

// ---------------------------------------------------------------------------------------------
// 3.4.3 Número que não é preço (D43)
// ---------------------------------------------------------------------------------------------

const UNI =
  "(?:m|min|mins|minuto|minutos|minutinho|minutinhos|h|hs|hr|hrs|hora|horas|dia|dias|semana|semanas|ano|anos|mês|mes|meses|por\\s+cento|porcento|pct|%)";

/** Um número com ponto ou vírgula no meio ("1.200,50"), como no leitor de valor. */
const NUMERO_DO_TEXTO = /\d+(?:[.,]\d+)*/gu;

// Regras 7 e 8 (A2, M8). A regra 7 está invertida desde a rodada 3 (D67): ver `ehAumentoOuReducao`.
const MOEDA = "(?:R\\$\\s*)?";
// 7a. sinal: "+" antes (com ou sem espaço), "-" COLADO ao número e precedido de espaço ou começo, "mais" ou "menos" antes
const R7_SINAL = new RegExp(
  `(?:\\+\\s*|(?:^|\\s)-|(?:^|[^\\p{L}])(?:mais|menos)\\s+)${MOEDA}$`,
  "iu",
);
// 8. dia do mês: "a partir do dia 10"
const R8_DIA = /(?:^|[^\p{L}])dia\s+$/iu;

export type AssuntoDoNumero = "preco" | "regra";

const VERBOS_SEM_DESCONTO =
  "aument\\p{L}*|sobe|sobem|subir|subiu|subi|suba|subindo|baixa|baixar|baixe|baixou|baixei|abaixa|abaixar|abaixe|abaixou|abaixei|desce|descer|desça|diminu\\p{L}*|reduz\\p{L}*|tira|tirar|tire|tirei|tirou|acrescent\\p{L}*|adiciona|adicionar|adicione|soma|somar|some|somei|reajust\\p{L}*|arredond\\p{L}*|encarec\\p{L}*|baratei\\p{L}*";
const NOMES_SEM_DESCONTO =
  "aumento|aumentos|reajuste|reajustes|acréscimo|acrescimo|redução|reducao|diferença|diferenca|a\\s+mais|a\\s+menos|mais\\s+car[oa]s?|mais\\s+barat[oa]s?";
const palavraInteira = (lista: string): RegExp =>
  new RegExp(`(?:^|[^\\p{L}])(?:${lista})(?!\\p{L})`, "iu");
// No desconto máximo e no limite, "desconto" é o assunto, não a variação.
const R7_VERBO: Readonly<Record<AssuntoDoNumero, RegExp>> = {
  preco: palavraInteira(`${VERBOS_SEM_DESCONTO}|descont\\p{L}*|abat\\p{L}*`),
  regra: palavraInteira(VERBOS_SEM_DESCONTO),
};
const R7_NOME: Readonly<Record<AssuntoDoNumero, RegExp>> = {
  preco: palavraInteira(`${NOMES_SEM_DESCONTO}|desconto|descontos|abatimento`),
  regra: palavraInteira(NOMES_SEM_DESCONTO),
};
// Marca de valor final, COLADA ao número (só "R$" pode ficar no meio).
const PARA = "(?:para|pra|pro|p\\/?)";
const R7_PARA = new RegExp(`(?:^|[^\\p{L}])${PARA}\\s+${MOEDA}$`, "iu");
const R7_FINAL = new RegExp(
  `(?:^|[^\\p{L}])(?:${PARA}|fica|ficar|fique|ficam|ficou|ficando|custa|custar|custe|custando|vale|valer|valendo|vira|virar|acima\\s+de|(?:passa|passar|passe|vai|ir|chega|chegar|sai|sair|deixa|deixar|deixe|põe|poe|coloca|colocar|coloque|bota|botar)\\s+(?:a|para|pra|em|por))(?:\\s+(?:a|em|por|ser|custar|custando|valer|valendo|ficar|só|somente|apenas))*\\s+${MOEDA}$`,
  "iu",
);
// 7d ampliada: o que vem DEPOIS do número e diz que ele é a diferença.
const DEPOIS_COMUM = "a\\s+mais|a\\s+menos|em\\s+cima|pra\\s+cima|para\\s+cima";
const DEPOIS_DE = "aumento|reajuste|acréscimo|acrescimo|redução|reducao|diferença|diferenca";
const depoisDoNumero = (resto: string): RegExp =>
  new RegExp(`^\\s*(?:reais|real|conto|contos|pila|pilas)?\\s*(?:${resto})(?!\\p{L})`, "iu");
const R7_DEPOIS: Readonly<Record<AssuntoDoNumero, RegExp>> = {
  preco: depoisDoNumero(
    `${DEPOIS_COMUM}|mais\\s+car[oa]s?|mais\\s+barat[oa]s?|de\\s+(?:${DEPOIS_DE}|desconto|abatimento)`,
  ),
  regra: depoisDoNumero(`${DEPOIS_COMUM}|de\\s+(?:${DEPOIS_DE})`),
};

/**
 * Palavras de recheio (D85): não contam como palavra para cortar a frase. "R$" também é recheio.
 * "vai ser" fica de fora da lista, porque também anuncia valor final.
 */
const RECHEIO = /^(?:r\$|uns|umas|só|somente|apenas|de|em|coisa|tipo|são|seria|coloca|bota)$/iu;

/**
 * O trecho da frase que termina no número. Ponto, ponto e vírgula, dois-pontos, exclamação,
 * interrogação e quebra de linha cortam a frase, mas só quando há uma palavra (que não é recheio)
 * entre o sinal e o número ("aumenta: corte 55" corta; "aumenta o corte: 55" não). Vírgula nunca corta.
 * Uma passada só (O2): `candidato` é o fim do último sinal que corta; `corte`, o fim do último
 * sinal antes da última palavra que não é recheio.
 */
export function trechoDaFrase(antes: string): string {
  let candidato = 0;
  let corte = 0;
  for (const a of antes.matchAll(/\p{L}+\$?|[.;:!?\n]/gu)) {
    const i = a.index ?? 0;
    if (/^\p{L}/u.test(a[0])) {
      if (!RECHEIO.test(a[0])) {
        corte = candidato;
      }
    } else if (!(/\d/u.test(antes[i - 1] ?? "") && /\d/u.test(antes[i + 1] ?? ""))) {
      // "1.200" e "10:30": sinal entre dois dígitos é do número, não corta.
      candidato = i + 1;
    }
  }
  return antes.slice(corte);
}

/**
 * Regra 7 (D67). `antes` é tudo o que o dono escreveu no turno até o número; `depois`, o que vem
 * logo depois dele. Verdadeiro = o número é aumento ou redução, não o valor final.
 */
export function ehAumentoOuReducao(
  antes: string,
  depois: string,
  assunto: AssuntoDoNumero,
): boolean {
  if (R7_SINAL.test(antes) || R7_DEPOIS[assunto].test(depois)) {
    return true;
  }
  const trecho = trechoDaFrase(antes);
  if (R7_NOME[assunto].test(trecho)) {
    return !R7_PARA.test(antes);
  }
  if (R7_VERBO[assunto].test(trecho)) {
    return !R7_FINAL.test(antes);
  }
  return false;
}

/** Tudo o que o dono escreveu no turno antes da posição `inicio` da mensagem `k`. */
function antesNoTurno(mensagens: readonly string[], k: number, inicio: number): string {
  const antes = (mensagens[k] ?? "").slice(0, inicio);
  return k === 0 ? antes : `${mensagens.slice(0, k).join("\n")}\n${antes}`;
}

/** A ocorrência, com o texto antes e o depois, é quantidade, faixa, hora ou duração? */
function naoEhPreco(antes: string, depois: string): boolean {
  return (
    // 1. quantidade: "os 3 cortes", "as 2 por 80" (artigo no plural antes, palavra depois que não é "reais")
    (/(?:^|[^\p{L}])(?:os|as|uns|umas|dos|das|nos|nas)\s+$/iu.test(antes) &&
      /^\s+\p{L}/u.test(depois) &&
      !/^\s+(?:reais|real)(?!\p{L})/iu.test(depois)) ||
    // 2. começo de faixa com unidade: "30 a 40 min", "10 a 15 por cento"
    new RegExp(`^\\s+(?:a|à|até|ate)\\s+\\d+(?:[.,]\\d+)*\\s*${UNI}(?!\\p{L})`, "iu").test(
      depois,
    ) ||
    // 3. começo de faixa de horas: "9 às 14", "8h às 12h"
    /^\s*(?:h|hs|horas?)?\s+(?:às|as)\s+\d/iu.test(depois) ||
    // 4. fim de faixa de horas: "das 9 às 14"
    /\d\s*(?:h|hs|horas?)?\s+(?:às|as)\s+$/iu.test(antes) ||
    // 5. "1 hora e 30"
    /\d\s*(?:h|hs|hr|hrs|hora|horas)\s+e\s+$/iu.test(antes) ||
    // 6. unidade curta ou diminutivo: "30 m", "30 minutinhos"
    /^\s*(?:m|minutinho|minutinhos)(?!\p{L})/iu.test(depois) ||
    // 8. dia do mês: "a partir do dia 10"
    R8_DIA.test(antes)
  );
}

/**
 * Percorre as ocorrências de `centavos` que podem ser preço e diz se TODAS passam em `ehNaoPreco`.
 * Sem nenhuma ocorrência que possa ser preço, falso. É o laço de D43 e da regra 7 do limite (D68).
 */
function todasAsOcorrenciasSao(
  centavos: number,
  mensagens: readonly string[],
  ehNaoPreco: (k: number, mensagem: string, inicio: number, fim: number) => boolean,
): boolean {
  let achados = 0;
  for (const [k, mensagem] of mensagens.entries()) {
    for (const achado of mensagem.matchAll(NUMERO_DO_TEXTO)) {
      const inicio = achado.index ?? 0;
      const fim = inicio + achado[0].length;
      const lido = lerPreco(achado[0]);
      if (!lido.ok || lido.centavos !== centavos || !podeSerPreco(mensagem, inicio, fim)) {
        continue;
      }
      if (!ehNaoPreco(k, mensagem, inicio, fim)) {
        return false;
      }
      achados++;
    }
  }
  return achados > 0;
}

/** Teto de ocorrências do mesmo número no turno (D86): a partir da 51ª, a conferência recusa. */
const TETO_DE_OCORRENCIAS = 50;

/** O trecho lido é o valor `centavos`? */
function mesmoValor(trecho: string, centavos: number): boolean {
  const lido = lerPreco(trecho);
  return lido.ok && lido.centavos === centavos;
}

/**
 * Mais de `TETO_DE_OCORRENCIAS` ocorrências do mesmo número nas mensagens do turno? Para de contar
 * na 51ª, sem varrer o resto (O2). `mesmo` diz se o trecho lido é o número conferido.
 */
function passouOTeto(mensagens: readonly string[], mesmo: (trecho: string) => boolean): boolean {
  let n = 0;
  for (const mensagem of mensagens) {
    for (const achado of mensagem.matchAll(NUMERO_DO_TEXTO)) {
      if (mesmo(achado[0])) {
        n++;
        if (n > TETO_DE_OCORRENCIAS) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Chamado DEPOIS de `conferirValorDoDono` dar certo: há pelo menos uma ocorrência desse valor que
 * pode ser preço, e TODAS as que podem ser preço são, na verdade, quantidade, faixa, hora ou duração,
 * ou aumento e redução (regra 7, D67). Mais de 50 ocorrências do valor também recusam (D86).
 */
export function soNumeroQueNaoEhPreco(centavos: number, mensagens: readonly string[]): boolean {
  if (passouOTeto(mensagens, (t) => mesmoValor(t, centavos))) {
    return true;
  }
  return todasAsOcorrenciasSao(
    centavos,
    mensagens,
    (k, mensagem, inicio, fim) =>
      naoEhPreco(mensagem.slice(0, inicio), mensagem.slice(fim)) ||
      ehAumentoOuReducao(antesNoTurno(mensagens, k, inicio), mensagem.slice(fim), "preco"),
  );
}

/** O limite do dono (D68): todas as ocorrências desse valor são aumento ou redução, não o valor final. Mais de 50 também recusam (D86). */
export function soValorQueEAumento(centavos: number, mensagens: readonly string[]): boolean {
  if (passouOTeto(mensagens, (t) => mesmoValor(t, centavos))) {
    return true;
  }
  return todasAsOcorrenciasSao(centavos, mensagens, (k, mensagem, inicio, fim) =>
    ehAumentoOuReducao(antesNoTurno(mensagens, k, inicio), mensagem.slice(fim), "regra"),
  );
}

/** A porcentagem do desconto (D68): o número seguido de %, por cento ou porcento é aumento ou redução. Mais de 50 ocorrências do número também recusam (D86). */
const MARCA_DE_PCT = /^\s*(?:%|por\s+cento(?!\p{L})|porcento(?!\p{L}))/iu;
export function soPorcentagemQueEAumento(
  percentual: number,
  mensagens: readonly string[],
): boolean {
  if (passouOTeto(mensagens, (t) => /^\d{1,3}$/u.test(t) && Number(t) === percentual)) {
    return true;
  }
  let achados = 0;
  for (const [k, mensagem] of mensagens.entries()) {
    for (const achado of mensagem.matchAll(NUMERO_DO_TEXTO)) {
      const inicio = achado.index ?? 0;
      const fim = inicio + achado[0].length;
      const marca = MARCA_DE_PCT.exec(mensagem.slice(fim));
      if (!/^\d{1,3}$/u.test(achado[0]) || Number(achado[0]) !== percentual || marca === null) {
        continue;
      }
      const depois = mensagem.slice(fim + marca[0].length);
      if (!ehAumentoOuReducao(antesNoTurno(mensagens, k, inicio), depois, "regra")) {
        return false;
      }
      achados++;
    }
  }
  return achados > 0;
}

export type MotivoPrecoDoDono =
  "valor_nao_escrito" | "valor_ilegivel" | "preco_zero" | "valor_alto" | "numero_nao_e_preco";

export type ResultadoPrecoDoDono =
  | { readonly ok: true; readonly centavos: number }
  | { readonly ok: false; readonly motivo: MotivoPrecoDoDono };

/** O preço que o modelo copiou, conferido contra o texto do dono (R18) e fora de quantidades (D43). */
export function conferirPrecoDoDono(
  valor: string,
  mensagens: readonly string[],
): ResultadoPrecoDoDono {
  const base = conferirValorDoDono(valor, mensagens);
  if (!base.ok) {
    return base.motivo === "valor_zero"
      ? { ok: false, motivo: "preco_zero" }
      : { ok: false, motivo: base.motivo };
  }
  if (soNumeroQueNaoEhPreco(base.centavos, mensagens)) {
    return { ok: false, motivo: "numero_nao_e_preco" };
  }
  return { ok: true, centavos: base.centavos };
}

// ---------------------------------------------------------------------------------------------
// 3.4.5 e 3.4.6 Texto com valor e texto com fecho
// ---------------------------------------------------------------------------------------------

/**
 * `textoTemValor` foi para `dominio/respostas.ts` (PR A de respostas guardadas): a secretária do
 * cliente não pode importar daqui (EN-F1). Esta reexportação mantém os imports de sempre.
 */
export { textoTemValor } from "../dominio/respostas.ts";

const VALOR_NO_TEXTO =
  /R\$\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:reais|real)(?!\p{L})|\d+(?:[.,]\d+)*\s*(?:%|por\s*cento|porcento)|\d+(?:\.\d+)*,\d{2}(?!\d)/giu;

/** Os valores escritos no texto (R$, reais, porcentagem, vírgula e duas casas), sem espaços e em minúsculas. */
export function valoresDoTexto(texto: string | null): string[] {
  return [...(texto ?? "").matchAll(VALOR_NO_TEXTO)].map((a) =>
    a[0].replace(/\s+/gu, "").toLowerCase(),
  );
}

/** O texto resultante tem algum valor, ou mais vezes o mesmo valor, que o atual não tinha? */
export function textoGanhaValor(atual: string | null, resultado: string | null): boolean {
  const sobra = valoresDoTexto(atual);
  for (const valor of valoresDoTexto(resultado)) {
    const i = sobra.indexOf(valor);
    if (i === -1) {
      return true;
    }
    sobra.splice(i, 1);
  }
  return false;
}

/**
 * O texto traz o fecho do resumo ("responda sim")? (D54.) "Só desta vez" não entra aqui: num texto de
 * informações do negócio ele é legítimo ("Remarcação sem taxa só desta vez no ano").
 */
export function textoTemFecho(texto: string): boolean {
  return contemTermo(normalizarTexto(texto), "responda sim");
}

/**
 * O texto de uma resposta a cliente traz um fecho: o do resumo ou o "só desta vez" da resposta guardada
 * (PR C, correção 1). Só a conferência da resposta usa esta função.
 */
export function textoTemFechoDaResposta(texto: string): boolean {
  return textoTemFecho(texto) || contemTermo(normalizarTexto(texto), "so desta vez");
}

// ---------------------------------------------------------------------------------------------
// 3.4.7 Atendimentos fora do novo horário (D55)
// ---------------------------------------------------------------------------------------------

/** Une os intervalos que se encostam ou se sobrepõem (09:00 a 12:00 com 12:00 a 18:00 vira 09:00 a 18:00). */
function unirIntervalos(intervalos: readonly Intervalo[]): Intervalo[] {
  const uniao: Intervalo[] = [];
  for (const atual of emOrdem(intervalos)) {
    const ultimo = uniao[uniao.length - 1];
    if (ultimo !== undefined && atual.inicio <= ultimo.fim) {
      if (atual.fim > ultimo.fim) {
        uniao[uniao.length - 1] = { inicio: ultimo.inicio, fim: atual.fim };
      }
    } else {
      uniao.push({ inicio: atual.inicio, fim: atual.fim });
    }
  }
  return uniao;
}

/**
 * Quantos atendimentos dos dias que mudam não cabem inteiros no novo horário. Dia fechado: todos
 * contam. Dia fora de `novos`: nunca conta.
 */
export function contarForaDoHorario(
  atendimentos: readonly AtendimentoNaSemana[],
  novos: ReadonlyMap<DiaSemana, readonly Intervalo[]>,
): number {
  let fora = 0;
  for (const atendimento of atendimentos) {
    const intervalos = novos.get(atendimento.dia);
    if (intervalos === undefined) {
      continue;
    }
    const cabe =
      atendimento.mesmoDia &&
      unirIntervalos(intervalos).some(
        (i) => i.inicio <= atendimento.inicio && atendimento.fim <= i.fim,
      );
    if (!cabe) {
      fora++;
    }
  }
  return fora;
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: preço
// ---------------------------------------------------------------------------------------------

/** Uma linha do pedido de preço: o serviço atual e o preço e a forma FINAIS (o que o pedido quer). */
export interface LinhaDePreco {
  readonly servico: ServicoDaConfiguracao;
  readonly precoCentavos: number;
  readonly tipoPreco: TipoPreco;
}

const FRASE_DA_EPOCA = "Quem já marcou mantém o preço da época.";

/** "já está em R$ 50,00" (fixo), "já está a partir de R$ 180,00", "já está sob orçamento" (B2). */
function jaEsta(tipo: TipoPreco, centavos: number): string {
  if (tipo === "fixo") {
    return `já está em ${dizerPreco(tipo, centavos)}`;
  }
  if (tipo === "a_partir_de") {
    return `já está ${dizerPreco(tipo, centavos)}`;
  }
  return "já está sob orçamento";
}

export function montarPreco(
  linhas: readonly LinhaDePreco[],
  informacoesNegocio: string | null,
): ResultadoMontagem {
  const mudam = linhas.filter(
    (l) => l.precoCentavos !== l.servico.precoCentavos || l.tipoPreco !== l.servico.tipoPreco,
  );
  if (mudam.length === 0) {
    const primeira = linhas[0];
    // Dois serviços ou mais: a frase diz quais (acerto 5). Sem nenhuma linha (não chega aqui pela
    // ferramenta), fica a frase genérica de antes.
    const frase =
      linhas.length === 1 && primeira !== undefined
        ? `${primeira.servico.nome} ${jaEsta(primeira.servico.tipoPreco, primeira.servico.precoCentavos)}. Nada muda.`
        : linhas.length === 0
          ? "Esses preços já estão assim. Nada muda."
          : `Os preços de ${listaComE(linhas.map((l) => l.servico.nome))} já estão assim. Nada muda.`;
    return { tipo: "nada_muda", frase };
  }
  const itens: ItemMudanca[] = mudam.map((l) => {
    const antes: CamposServico = {
      ...(l.precoCentavos !== l.servico.precoCentavos
        ? { precoCentavos: l.servico.precoCentavos }
        : {}),
      ...(l.tipoPreco !== l.servico.tipoPreco ? { tipoPreco: l.servico.tipoPreco } : {}),
    };
    const depois: CamposServico = {
      ...(l.precoCentavos !== l.servico.precoCentavos ? { precoCentavos: l.precoCentavos } : {}),
      ...(l.tipoPreco !== l.servico.tipoPreco ? { tipoPreco: l.tipoPreco } : {}),
    };
    return { alvo: "servico", id: l.servico.id, nome: l.servico.nome, antes, depois };
  });
  const partes = mudam.map(
    (l) =>
      `${l.servico.nome} de ${dizerPreco(l.servico.tipoPreco, l.servico.precoCentavos)} para ${dizerPreco(l.tipoPreco, l.precoCentavos)}`,
  );
  let resumo =
    mudam.length === 1
      ? `Mudar o preço de ${partes[0]}. ${FRASE_DA_EPOCA}`
      : `Mudar ${mudam.length} preços: ${partes.join("; ")}. ${FRASE_DA_EPOCA}`;
  for (const l of linhas) {
    if (!mudam.includes(l)) {
      resumo += ` ${l.servico.nome} ${jaEsta(l.servico.tipoPreco, l.servico.precoCentavos)} e não muda.`;
    }
  }
  // D45: o texto de informações ainda cita o preço antigo; o "sim" não muda o texto.
  const citados = valoresEscritosPeloDono(informacoesNegocio === null ? [] : [informacoesNegocio]);
  const jaAvisados = new Set<number>();
  for (const l of mudam) {
    const antigo = l.servico.precoCentavos;
    if (l.servico.tipoPreco !== "sob_orcamento" && citados.has(antigo) && !jaAvisados.has(antigo)) {
      jaAvisados.add(antigo);
      resumo += ` O texto de informações ainda cita ${formatarReais(antigo)} e não muda com este sim; ajuste esse texto no painel.`;
    }
  }
  // PR G (etapa 2): o serviço que cobra ao reservar e sai do preço fixo acima de zero deixa de cobrar.
  // O resumo avisa (depois de tudo, logo antes do fecho), e o "sim" só desliga a cobrança com o aviso.
  const perdem = mudam.filter(
    (l) => l.servico.cobrarOnline === true && !podeCobrarAoReservar(l.tipoPreco, l.precoCentavos),
  );
  if (perdem.length > 0) {
    const nomes = listaComE(perdem.map((l) => l.servico.nome));
    resumo +=
      perdem.length === 1
        ? ` ${nomes} deixa de cobrar ao reservar e passa a ser pago no local, porque só serviço de preço fixo cobra ao reservar.`
        : ` ${nomes} deixam de cobrar ao reservar e passam a ser pagos no local, porque só serviço de preço fixo cobra ao reservar.`;
  }
  const cobrancasAvisadas = perdem.map((l) => l.servico.id);
  const primeiraMudanca = mudam[0];
  const rotulo =
    mudam.length === 1 && primeiraMudanca !== undefined
      ? `${primeiraMudanca.servico.nome}: ${dizerPreco(primeiraMudanca.tipoPreco, primeiraMudanca.precoCentavos)}`
      : `${mudam.length} preços`;
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_preco",
      itens,
      resumo,
      rotulo,
      ...(cobrancasAvisadas.length > 0 ? { cobrancasAvisadas } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: serviço novo
// ---------------------------------------------------------------------------------------------

/** Quem faz o serviço novo: a lista pedida, o único profissional ativo, ou ninguém ainda. */
export type QuemFaz =
  | { readonly tipo: "lista"; readonly ids: readonly string[]; readonly nomes: readonly string[] }
  | { readonly tipo: "unico"; readonly id: string; readonly nome: string }
  | { readonly tipo: "nenhum" };

export interface EntradaServicoNovo {
  /** Gerado pelo backend (`randomUUID`), não pelo modelo. */
  readonly id: string;
  readonly nome: string;
  readonly duracaoMin: number;
  readonly tipoPreco: TipoPreco;
  readonly precoCentavos: number;
  readonly quemFaz: QuemFaz;
}

export function montarServicoNovo(e: EntradaServicoNovo): ResultadoMontagem {
  const base = `Cadastrar o serviço ${e.nome}: ${e.duracaoMin} min, ${dizerPreco(e.tipoPreco, e.precoCentavos)}.`;
  let resumo: string;
  let itens: ItemMudanca[];
  const servico: ItemMudanca = {
    alvo: "servico",
    id: e.id,
    nome: e.nome,
    antes: null,
    depois: {
      nome: e.nome,
      duracaoMin: e.duracaoMin,
      precoCentavos: e.precoCentavos,
      tipoPreco: e.tipoPreco,
    },
  };
  switch (e.quemFaz.tipo) {
    case "lista":
      resumo = `${base} Quem faz: ${e.quemFaz.nomes.join(", ")}.`;
      itens = [
        servico,
        {
          alvo: "servico_equipe",
          id: e.id,
          nome: e.nome,
          antes: [],
          depois: e.quemFaz.ids,
          nomes: e.quemFaz.nomes,
        },
      ];
      break;
    case "unico":
      resumo = `${base} Quem faz: ${e.quemFaz.nome}, o único profissional ativo.`;
      itens = [
        servico,
        {
          alvo: "servico_equipe",
          id: e.id,
          nome: e.nome,
          antes: [],
          depois: [e.quemFaz.id],
          nomes: [e.quemFaz.nome],
        },
      ];
      break;
    case "nenhum":
      resumo = `${base} Ainda sem profissional: escolha quem faz no painel.`;
      itens = [servico];
      break;
  }
  return {
    tipo: "mudanca",
    entrada: { tipo: "criar_servico", itens, resumo, rotulo: `Serviço novo: ${e.nome}` },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: mudar serviço (nome, duração, situação)
// ---------------------------------------------------------------------------------------------

export interface PedidoDeServico {
  /** Nome final, se o pedido traz nome. */
  readonly nome?: string;
  readonly duracaoMin?: number;
  readonly ativo?: boolean;
}

export function montarServico(
  atual: ServicoDaConfiguracao,
  pedido: PedidoDeServico,
): ResultadoMontagem {
  const mudaNome = pedido.nome !== undefined && pedido.nome !== atual.nome;
  const mudaDuracao = pedido.duracaoMin !== undefined && pedido.duracaoMin !== atual.duracaoMin;
  const mudaAtivo = pedido.ativo !== undefined && pedido.ativo !== atual.ativo;
  if (!mudaNome && !mudaDuracao && !mudaAtivo) {
    return { tipo: "nada_muda", frase: `O serviço ${atual.nome} já está assim. Nada muda.` };
  }
  const antes: CamposServico = {
    ...(mudaNome ? { nome: atual.nome } : {}),
    ...(mudaDuracao ? { duracaoMin: atual.duracaoMin } : {}),
    ...(mudaAtivo ? { ativo: atual.ativo } : {}),
  };
  const depois: CamposServico = {
    ...(mudaNome && pedido.nome !== undefined ? { nome: pedido.nome } : {}),
    ...(mudaDuracao && pedido.duracaoMin !== undefined ? { duracaoMin: pedido.duracaoMin } : {}),
    ...(mudaAtivo && pedido.ativo !== undefined ? { ativo: pedido.ativo } : {}),
  };
  const partes: string[] = [];
  if (mudaNome && pedido.nome !== undefined) {
    partes.push(`nome de ${atual.nome} para ${pedido.nome}`);
  }
  if (mudaDuracao && pedido.duracaoMin !== undefined) {
    partes.push(`duração de ${atual.duracaoMin} min para ${pedido.duracaoMin} min`);
  }
  if (mudaAtivo) {
    partes.push(
      pedido.ativo === true
        ? "situação de desativado para ativo"
        : "situação de ativo para desativado",
    );
  }
  let resumo = `Mudar o serviço ${atual.nome}: ${partes.join("; ")}.`;
  if (mudaAtivo && pedido.ativo === true) {
    resumo += ` Ele volta com o preço ${dizerPreco(atual.tipoPreco, atual.precoCentavos)}.`;
  } else if (mudaAtivo) {
    resumo += " Quem já marcou continua marcado.";
  }
  const nomeFinal = pedido.nome !== undefined && mudaNome ? pedido.nome : atual.nome;
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_servico",
      itens: [{ alvo: "servico", id: atual.id, nome: atual.nome, antes, depois }],
      resumo,
      rotulo: `${nomeFinal}: serviço atualizado`,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: horário de funcionamento
// ---------------------------------------------------------------------------------------------

/** Nome do dia como aparece no texto de informações (D45). */
export const NOME_DO_DIA_NO_TEXTO: Readonly<Record<DiaSemana, string>> = {
  0: "domingo",
  1: "segunda",
  2: "terca",
  3: "quarta",
  4: "quinta",
  5: "sexta",
  6: "sabado",
};

export interface PedidoDeDia {
  readonly dia: DiaSemana;
  readonly intervalos: readonly Intervalo[];
}

/** Os dias pedidos cujo horário muda (na ordem da tela, segunda a domingo). */
export function diasQueMudamNoHorario(
  semana: ConfiguracaoDoDono["semana"],
  pedidos: readonly PedidoDeDia[],
): DiaSemana[] {
  return DIAS_NA_TELA.filter((dia) => {
    const pedido = pedidos.find((p) => p.dia === dia);
    return pedido !== undefined && !mesmoHorario(emOrdem(semana[dia]), emOrdem(pedido.intervalos));
  });
}

/** Um dia cujo horário muda: o horário de antes e o de depois, em ordem de início. */
interface MudancaDeDia {
  readonly dia: DiaSemana;
  readonly antes: readonly Intervalo[];
  readonly depois: readonly Intervalo[];
}

function mudancasDoHorario(
  semana: ConfiguracaoDoDono["semana"],
  pedidos: readonly PedidoDeDia[],
): MudancaDeDia[] {
  return diasQueMudamNoHorario(semana, pedidos).map((dia) => {
    const pedido = pedidos.find((p) => p.dia === dia);
    return {
      dia,
      antes: emOrdem(semana[dia]),
      depois: emOrdem(pedido?.intervalos ?? []),
    };
  });
}

function itensDoHorario(mudam: readonly MudancaDeDia[]): ItemMudanca[] {
  return mudam.map((m) => ({ alvo: "horario", dia: m.dia, antes: m.antes, depois: m.depois }));
}

/**
 * Os avisos de atendimento fora do novo horário e de texto de informações (sem o espaço de antes).
 * Iguais em `montarHorario` e `montarSemana`.
 */
function avisosDoHorario(
  mudam: readonly MudancaDeDia[],
  atendimentos: readonly AtendimentoNaSemana[],
  informacoesNegocio: string | null,
): string[] {
  const avisos: string[] = [];
  const novos = new Map<DiaSemana, readonly Intervalo[]>(mudam.map((m) => [m.dia, m.depois]));
  const fora = contarForaDoHorario(atendimentos, novos);
  if (fora === 1) {
    avisos.push("1 atendimento já marcado fica fora do novo horário e continua marcado.");
  } else if (fora > 1) {
    avisos.push(
      `${fora} atendimentos já marcados ficam fora do novo horário e continuam marcados.`,
    );
  }
  // D45: o texto de informações cita o dia que muda; o "sim" não muda o texto.
  if (
    informacoesNegocio !== null &&
    mudam.some((m) => contemTermo(normalizarTexto(informacoesNegocio), NOME_DO_DIA_NO_TEXTO[m.dia]))
  ) {
    avisos.push(
      "O texto de informações cita esse dia e não muda com este sim; peça depois para trocar.",
    );
  }
  return avisos;
}

function rotuloDoHorario(mudam: readonly MudancaDeDia[]): string {
  const primeiro = mudam[0];
  return mudam.length === 1 && primeiro !== undefined
    ? `${NOMES_DIAS[primeiro.dia]}: ${dizerHorario(primeiro.depois)}`
    : `${mudam.length} dias da semana`;
}

const FRASE_HORARIO_IGUAL = "Esse já é o horário de funcionamento. Nada muda.";

export function montarHorario(
  semana: ConfiguracaoDoDono["semana"],
  pedidos: readonly PedidoDeDia[],
  atendimentos: readonly AtendimentoNaSemana[],
  informacoesNegocio: string | null,
): ResultadoMontagem {
  const mudam = mudancasDoHorario(semana, pedidos);
  if (mudam.length === 0) {
    return { tipo: "nada_muda", frase: FRASE_HORARIO_IGUAL };
  }
  let resumo = `Mudar o horário de toda semana: ${mudam
    .map((m) => `${NOMES_DIAS[m.dia]} de ${dizerHorario(m.antes)} para ${dizerHorario(m.depois)}`)
    .join("; ")}.`;
  resumo += avisosDoHorario(mudam, atendimentos, informacoesNegocio)
    .map((aviso) => ` ${aviso}`)
    .join("");
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_horario",
      itens: itensDoHorario(mudam),
      resumo,
      rotulo: rotuloDoHorario(mudam),
    },
  };
}

/**
 * A semana inteira (preparar_semana): o resumo lista os 7 dias como ficam depois do "sim", na ordem
 * da tela. Os avisos vêm numa linha nova. Mesmos itens e rótulo de `montarHorario`.
 */
export function montarSemana(
  semana: ConfiguracaoDoDono["semana"],
  pedidos: readonly PedidoDeDia[],
  atendimentos: readonly AtendimentoNaSemana[],
  informacoesNegocio: string | null,
): ResultadoMontagem {
  const mudam = mudancasDoHorario(semana, pedidos);
  if (mudam.length === 0) {
    return { tipo: "nada_muda", frase: FRASE_HORARIO_IGUAL };
  }
  const linhas = DIAS_NA_TELA.map((dia) => {
    const pedido = pedidos.find((p) => p.dia === dia);
    const depois = pedido !== undefined ? emOrdem(pedido.intervalos) : emOrdem(semana[dia]);
    return `${NOMES_DIAS[dia]}: ${dizerHorario(depois)}.`;
  });
  let resumo = ["Horário de funcionamento:", ...linhas].join("\n");
  const avisos = avisosDoHorario(mudam, atendimentos, informacoesNegocio);
  if (avisos.length > 0) {
    resumo += `\n${avisos.join(" ")}`;
  }
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_horario",
      itens: itensDoHorario(mudam),
      resumo,
      rotulo: rotuloDoHorario(mudam),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: desconto
// ---------------------------------------------------------------------------------------------

const FRASE_DO_ZERO = " Quando o desconto zerar o preço, eu pergunto a você.";

/** O valor acima do qual o dono decide, dito do jeito do texto. */
function dizerLimite(centavos: number | null): string {
  return centavos === null ? "sem limite" : formatarReais(centavos);
}

export type PedidoDeDesconto =
  | {
      readonly tipo: "geral";
      readonly regras: ConfiguracaoDoDono["regras"];
      /** Porcentagem nova, se o pedido traz porcentagem. */
      readonly pctNova?: number;
      /** Limite novo (null = sem limite), se o pedido traz limite. */
      readonly limiteNovo?: number | null;
    }
  | {
      readonly tipo: "servico";
      readonly servico: ServicoDaConfiguracao;
      readonly pctNova: number;
    };

export function montarDesconto(p: PedidoDeDesconto): ResultadoMontagem {
  if (p.tipo === "servico") {
    const atual = p.servico.descontoMaximoPct;
    if (atual === p.pctNova) {
      return {
        tipo: "nada_muda",
        frase: `O desconto do serviço ${p.servico.nome} já está assim. Nada muda.`,
      };
    }
    // Sem desconto próprio, o serviço usa o da empresa: a frase diz isso (B2, português).
    const de =
      atual === null
        ? `${p.servico.nome}, que hoje é o da empresa, para`
        : `${p.servico.nome} de ${atual} % para`;
    const resumo = `Mudar o desconto máximo de ${de} ${p.pctNova} %.${p.pctNova === 100 ? FRASE_DO_ZERO : ""}`;
    return {
      tipo: "mudanca",
      entrada: {
        tipo: "mudar_desconto",
        itens: [
          {
            alvo: "servico",
            id: p.servico.id,
            nome: p.servico.nome,
            antes: { descontoMaximoPct: atual },
            depois: { descontoMaximoPct: p.pctNova },
          },
        ],
        resumo,
        rotulo: `${p.servico.nome}: desconto máximo ${p.pctNova} %`,
      },
    };
  }
  const mudaPct = p.pctNova !== undefined && p.pctNova !== p.regras.descontoMaximoPct;
  const mudaLimite = p.limiteNovo !== undefined && p.limiteNovo !== p.regras.limiteDonoCentavos;
  if (!mudaPct && !mudaLimite) {
    // A frase diz o que foi pedido (acerto 5): só porcentagem, só limite, ou os dois.
    const pediuPct = p.pctNova !== undefined;
    const pediuLimite = p.limiteNovo !== undefined;
    const frase =
      pediuPct && pediuLimite
        ? "As regras de desconto da empresa já estão assim. Nada muda."
        : pediuPct
          ? "O desconto máximo da empresa já está assim. Nada muda."
          : "O valor acima do qual você decide já está assim. Nada muda.";
    return { tipo: "nada_muda", frase };
  }
  const frases: string[] = [];
  const antes: CamposRegras = {
    ...(mudaPct ? { descontoMaximoPct: p.regras.descontoMaximoPct } : {}),
    ...(mudaLimite ? { limiteDonoCentavos: p.regras.limiteDonoCentavos } : {}),
  };
  const depois: CamposRegras = {
    ...(mudaPct && p.pctNova !== undefined ? { descontoMaximoPct: p.pctNova } : {}),
    ...(mudaLimite && p.limiteNovo !== undefined ? { limiteDonoCentavos: p.limiteNovo } : {}),
  };
  if (mudaPct && p.pctNova !== undefined) {
    frases.push(
      `Mudar o desconto máximo da empresa de ${p.regras.descontoMaximoPct} % para ${p.pctNova} %.${p.pctNova === 100 ? FRASE_DO_ZERO : ""}`,
    );
  }
  if (mudaLimite && p.limiteNovo !== undefined) {
    frases.push(
      `Mudar o valor acima do qual o dono decide de ${dizerLimite(p.regras.limiteDonoCentavos)} para ${dizerLimite(p.limiteNovo)}.`,
    );
  }
  let rotulo: string;
  if (mudaPct && mudaLimite) {
    rotulo = "Regras de desconto";
  } else if (mudaPct) {
    rotulo = `Desconto máximo da empresa: ${p.pctNova} %`;
  } else {
    rotulo = `Valor que exige o dono: ${dizerLimite(p.limiteNovo ?? null)}`;
  }
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_desconto",
      itens: [{ alvo: "regras", antes, depois }],
      resumo: frases.join(" "),
      rotulo,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: texto de informações
// ---------------------------------------------------------------------------------------------

export type ModoDoTexto = "acrescentar" | "trocar" | "tirar";

/**
 * O texto de informações depois da mudança. Trocar corta por `indexOf` (sem `replace`, que
 * interpreta "$&" no texto do dono). Vazio vira null.
 */
export function textoResultante(
  atual: string | null,
  modo: ModoDoTexto,
  trecho: string | undefined,
  textoNovo: string | undefined,
): string | null {
  const novo = textoNovo?.trim() ?? "";
  if (modo === "acrescentar") {
    return atual === null ? novo : `${atual}\n${novo}`;
  }
  if (atual === null || trecho === undefined) {
    return atual;
  }
  const inicio = atual.indexOf(trecho);
  const antes = atual.slice(0, inicio);
  const depois = atual.slice(inicio + trecho.length);
  if (modo === "trocar") {
    return antes + novo + depois;
  }
  // Só a junção (B2): o espaço ou a linha em branco que o trecho deixa para trás sai; o resto do
  // texto (espaços de tabela, por exemplo) fica como está.
  let depoisAjustado = depois;
  if (/[ \t]$/.test(antes) && /^[ \t]/.test(depoisAjustado)) {
    depoisAjustado = depoisAjustado.replace(/^[ \t]+/, "");
  } else if ((antes === "" || antes.endsWith("\n")) && depoisAjustado.startsWith("\n")) {
    depoisAjustado = depoisAjustado.slice(1);
  }
  const sem = (antes + depoisAjustado).trim();
  return sem === "" ? null : sem;
}

export function montarInformacao(
  atual: string | null,
  resultado: string | null,
  modo: ModoDoTexto,
  trecho: string | undefined,
  textoNovo: string | undefined,
): ResultadoMontagem {
  if (resultado === atual) {
    return {
      tipo: "nada_muda",
      frase: "O texto de informações já está assim. Nada muda.",
    };
  }
  const novo = textoNovo?.trim() ?? "";
  let resumo: string;
  if (modo === "acrescentar") {
    resumo = `Acrescentar ao texto de informações: "${novo}".`;
  } else if (modo === "trocar") {
    resumo = `Trocar no texto de informações "${trecho}" por "${novo}".`;
  } else {
    resumo = `Tirar do texto de informações: "${trecho}".`;
  }
  resumo += " Conversas já abertas só veem a mudança na próxima janela, em até 24 horas.";
  const itens: ItemMudanca[] = [
    {
      alvo: "secretaria",
      antes: { informacoesNegocio: atual },
      depois: { informacoesNegocio: resultado },
    },
  ];
  return {
    tipo: "mudanca",
    entrada: { tipo: "mudar_informacao", itens, resumo, rotulo: "Informações do negócio" },
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4.8 Montagem: atendimento (nome, tom, endereço, quanto custa)
// ---------------------------------------------------------------------------------------------

export interface PedidoDeAtendimento {
  readonly nome?: string;
  readonly tom?: Tom;
  /** O endereço novo (texto já conferido). */
  readonly endereco?: string;
  readonly dizerQuantoCusta?: boolean;
}

export interface AtualDoAtendimento {
  readonly nomeAtendente: string | null;
  readonly tom: Tom;
  readonly informarPrecos: boolean;
  readonly endereco: string | null;
}

const SIM_OU_NAO = (valor: boolean): string => (valor ? "sim" : "não");
const ENDERECO_TEXTO = (valor: string | null): string =>
  valor === null ? "sem endereço" : `"${valor}"`;

export function montarAtendimento(
  atual: AtualDoAtendimento,
  pedido: PedidoDeAtendimento,
): ResultadoMontagem {
  const mudaNome = pedido.nome !== undefined && pedido.nome !== atual.nomeAtendente;
  const mudaTom = pedido.tom !== undefined && pedido.tom !== atual.tom;
  const mudaPrecos =
    pedido.dizerQuantoCusta !== undefined && pedido.dizerQuantoCusta !== atual.informarPrecos;
  const mudaEndereco = pedido.endereco !== undefined && pedido.endereco !== atual.endereco;
  if (!mudaNome && !mudaTom && !mudaPrecos && !mudaEndereco) {
    // Só os campos pedidos, na ordem do texto (acerto 5). Um campo: "já está"; mais: "já estão".
    const pedidos = [
      ...(pedido.nome !== undefined ? ["o nome da atendente"] : []),
      ...(pedido.tom !== undefined ? ["o tom"] : []),
      ...(pedido.endereco !== undefined ? ["o endereço"] : []),
      ...(pedido.dizerQuantoCusta !== undefined ? ["a regra de dizer quanto custa"] : []),
    ];
    const lista = listaComE(pedidos);
    const dita = lista.charAt(0).toUpperCase() + lista.slice(1);
    const verbo = pedidos.length > 1 ? "já estão" : "já está";
    return { tipo: "nada_muda", frase: `${dita} ${verbo} assim. Nada muda.` };
  }
  const partes: string[] = [];
  if (mudaNome) {
    partes.push(`nome da atendente de ${atual.nomeAtendente ?? "sem nome"} para ${pedido.nome}`);
  }
  if (mudaTom) {
    partes.push(`tom de ${atual.tom} para ${pedido.tom}`);
  }
  if (mudaEndereco) {
    partes.push(
      `endereço de ${ENDERECO_TEXTO(atual.endereco)} para ${ENDERECO_TEXTO(pedido.endereco ?? null)}`,
    );
  }
  if (mudaPrecos) {
    partes.push(
      `dizer quanto custa de ${SIM_OU_NAO(atual.informarPrecos)} para ${SIM_OU_NAO(pedido.dizerQuantoCusta ?? atual.informarPrecos)}`,
    );
  }
  const resumo = `Mudar o atendimento: ${partes.join("; ")}. Conversas já abertas só veem a mudança na próxima janela, em até 24 horas.`;
  const itens: ItemMudanca[] = [];
  if (mudaNome || mudaTom || mudaPrecos) {
    const antes: CamposSecretaria = {
      ...(mudaNome ? { nomeAtendente: atual.nomeAtendente } : {}),
      ...(mudaTom ? { tom: atual.tom } : {}),
      ...(mudaPrecos ? { informarPrecos: atual.informarPrecos } : {}),
    };
    const depois: CamposSecretaria = {
      ...(mudaNome && pedido.nome !== undefined ? { nomeAtendente: pedido.nome } : {}),
      ...(mudaTom && pedido.tom !== undefined ? { tom: pedido.tom } : {}),
      ...(mudaPrecos && pedido.dizerQuantoCusta !== undefined
        ? { informarPrecos: pedido.dizerQuantoCusta }
        : {}),
    };
    itens.push({ alvo: "secretaria", antes, depois });
  }
  if (mudaEndereco) {
    itens.push({
      alvo: "empresa",
      antes: { endereco: atual.endereco },
      depois: { endereco: pedido.endereco ?? null },
    });
  }
  return {
    tipo: "mudanca",
    entrada: { tipo: "mudar_atendimento", itens, resumo, rotulo: "Atendimento atualizado" },
  };
}

// ---------------------------------------------------------------------------------------------
// Tamanho do texto de informações e pergunta de dia ambíguo (3.6)
// ---------------------------------------------------------------------------------------------

/** As perguntas de `dia_ambiguo` (3.6), por dia. */
const PERGUNTA_DO_DIA: Readonly<Record<DiaSemana, string>> = {
  0: "Só neste domingo ou em todos?",
  1: "Só nesta segunda ou em todas?",
  2: "Só nesta terça ou em todas?",
  3: "Só nesta quarta ou em todas?",
  4: "Só nesta quinta ou em todas?",
  5: "Só nesta sexta ou em todas?",
  6: "Só neste sábado ou em todos?",
};

/** A pergunta de `dia_ambiguo`: um dia, a pergunta desse dia; dois ou mais, "nesta semana". */
export function perguntaDeDiaAmbiguo(dias: readonly DiaSemana[]): string {
  const unico = dias.length === 1 ? dias[0] : undefined;
  return unico === undefined ? "Só nesta semana ou em todas?" : PERGUNTA_DO_DIA[unico];
}

// ---------------------------------------------------------------------------------------------
// Configuração guiada (PR C, etapa 1): minutos escritos, serviços iniciais, equipe, perguntas e
// ligação. Puro, como o resto do arquivo.
// ---------------------------------------------------------------------------------------------

const RE_HORA_E_MEIA = /(?<![\p{L}\d])(?:(\d{1,2}|uma|um)\s*)?(?:horas?|h)\s*e\s*meia(?!\p{L})/giu;
const RE_MEIA_HORA = /(?<!\p{L})meia\s+hora(?!\p{L})/giu;
/**
 * Hora e minutos juntos (correção 3 da PR C, sugestão 8). Três formas, cada uma com a sua regra:
 *  - com "e" ("1h e 30", "1 hora e 30"): vale; "reais", "às" ou "as" depois do número exclui (é preço
 *    ou horário);
 *  - colada ("1h30", "1h30 às vezes"): vale; só "reais" depois do número exclui;
 *  - com espaço ("1h 30"): só vale se depois dos minutos vier "min", "minutos" ou "m" (sem isso, o 30 pode
 *    ser o preço: "corte 1h 45" é 60). "m" sozinho vale minuto, mas "m²" é área e não conta. "1h 50,00" e "1h 2h" também são 60 e 120.
 * Os minutos ficam no grupo 2 (com "e"), 3 (colada) ou 4 (com espaço).
 */
const RE_HORA_COMPOSTA =
  /(?<![\p{L}\d])(\d{1,2}|uma|um)\s*(?:horas?|h)(?:\s*e\s*([0-5]?\d)(?!\d)(?!\s*(?:reais|real|às|as)(?!\p{L}))|(?=\d)([0-5]?\d)(?!\d)(?!\s*(?:reais|real)(?!\p{L}))|\s+([0-5]?\d)(?!\d)(?=\s*(?:minutinhos|minutinho|minutos|minuto|mins|min|m(?![\p{L}\d²³]))(?!\p{L})))(?:\s*(?:minutinhos|minutinho|minutos|minuto|mins|min|m(?![\p{L}\d²³]))(?!\p{L}))?/giu;
const RE_HORA_SIMPLES = /(?<![\p{L}\d])(\d{1,2}|uma|um)\s*(?:horas?|h)(?!\p{L})/giu;
const RE_MINUTO_SIMPLES =
  /(?<![\p{L}\d])(\d{1,3})\s*(?:minutinhos|minutinho|minutos|minuto|mins|min|m(?![\p{L}\d²³]))(?!\p{L})/giu;

/** "uma" e "um" valem 1 hora; o resto é o número escrito. */
const valorDeHora = (texto: string): number =>
  texto === "uma" || texto === "um" ? 1 : Number(texto);

/**
 * Anota os minutos de cada achado de `re` e apaga o trecho (vira espaços), para que o trecho
 * consumido por uma regra não conte de novo na seguinte.
 */
function colherMinutos(
  texto: string,
  re: RegExp,
  minutosDe: (achado: RegExpMatchArray) => number,
  achados: Set<number>,
): string {
  for (const achado of texto.matchAll(re)) {
    achados.add(minutosDe(achado));
  }
  return texto.replace(re, (trecho) => " ".repeat(trecho.length));
}

/**
 * As durações que o dono escreveu COM unidade, em minutos (cada mensagem lida separada). "30" sem
 * unidade, preço e dia não contam. "1 hora e 30" e "1h30" são 90; "1h 30" só é 90 com "min" ou "minutos"
 * depois (senão o 30 pode ser o preço: "corte 1h 45" é 60). "1h 30m" e "45m" também contam (o "m" sem letra
 * depois); "3 m²" é área e não conta. O trecho dessa hora composta não conta de
 * novo. Um número logo depois da hora que vem antes de "reais" é preço, não minuto: "barba 1h 30 reais"
 * é 60.
 */
export function minutosEscritos(mensagens: readonly string[]): ReadonlySet<number> {
  const achados = new Set<number>();
  for (const mensagem of mensagens) {
    // Com separadores: a vírgula e o ponto e vírgula separam ("corte 1h, 30 min" não é 1h30).
    let texto = normalizarComSeparadores(mensagem);
    texto = colherMinutos(
      texto,
      RE_HORA_E_MEIA,
      (m) => (m[1] === undefined ? 1 : valorDeHora(m[1])) * 60 + 30,
      achados,
    );
    texto = colherMinutos(texto, RE_MEIA_HORA, () => 30, achados);
    texto = colherMinutos(
      texto,
      RE_HORA_COMPOSTA,
      (m) => valorDeHora(m[1] ?? "") * 60 + Number(m[2] ?? m[3] ?? m[4]),
      achados,
    );
    texto = colherMinutos(texto, RE_HORA_SIMPLES, (m) => valorDeHora(m[1] ?? "") * 60, achados);
    colherMinutos(texto, RE_MINUTO_SIMPLES, (m) => Number(m[1]), achados);
  }
  return achados;
}

/** Uma linha de serviço novo do pedido inicial (a duração pode ser sugestão). */
export interface LinhaDeServicoInicial {
  readonly id: string;
  readonly nome: string;
  readonly duracaoMin: number;
  /** A duração não foi dita pelo dono: o resumo diz "(sugestão)". */
  readonly duracaoSugerida: boolean;
  readonly tipoPreco: TipoPreco;
  readonly precoCentavos: number;
}

/**
 * Cadastra 1 a 10 serviços de uma vez (`criar_servicos`). Cada serviço vem com o item `servico_equipe`
 * logo depois, se há quem faça. Resumo: um cabeçalho e uma linha por serviço.
 */
export function montarServicosIniciais(
  linhas: readonly LinhaDeServicoInicial[],
  quemFaz: QuemFaz,
): ResultadoMontagem {
  const ids =
    quemFaz.tipo === "lista" ? quemFaz.ids : quemFaz.tipo === "unico" ? [quemFaz.id] : null;
  const nomes =
    quemFaz.tipo === "lista" ? quemFaz.nomes : quemFaz.tipo === "unico" ? [quemFaz.nome] : null;
  const itens: ItemMudanca[] = [];
  const resumoDeCadaServico: string[] = [];
  for (const l of linhas) {
    itens.push({
      alvo: "servico",
      id: l.id,
      nome: l.nome,
      antes: null,
      depois: {
        nome: l.nome,
        duracaoMin: l.duracaoMin,
        precoCentavos: l.precoCentavos,
        tipoPreco: l.tipoPreco,
      },
    });
    if (ids !== null && nomes !== null) {
      itens.push({ alvo: "servico_equipe", id: l.id, nome: l.nome, antes: [], depois: ids, nomes });
    }
    const duracao = `${l.duracaoMin} min${l.duracaoSugerida ? " (sugestão)" : ""}`;
    const quem = nomes === null ? "" : ` Quem faz: ${nomes.join(", ")}.`;
    resumoDeCadaServico.push(
      `${l.nome}: ${duracao}, ${dizerPreco(l.tipoPreco, l.precoCentavos)}.${quem}`,
    );
  }
  const cabecalho =
    linhas.length === 1 ? "Vou criar 1 serviço:" : `Vou criar ${linhas.length} serviços:`;
  const primeiro = linhas[0];
  const rotulo =
    linhas.length === 1 && primeiro !== undefined
      ? `Serviço novo: ${primeiro.nome}`
      : `${linhas.length} serviços novos`;
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "criar_servicos",
      itens,
      resumo: [cabecalho, ...resumoDeCadaServico].join("\n"),
      rotulo,
    },
  };
}

/** Uma pessoa do pedido de equipe: nova (sem id ainda) ou já na equipe, com os serviços ativos e os ocultos. */
export type PessoaDaEquipe =
  | {
      readonly tipo: "nova";
      readonly id: string;
      readonly nome: string;
      readonly servicos: readonly ServicoDoProfissional[];
    }
  | {
      readonly tipo: "existente";
      readonly id: string;
      readonly nome: string;
      /** Só os serviços ativos, como estão. */
      readonly antes: readonly ServicoDoProfissional[];
      /** Só os serviços ativos, como ficam. */
      readonly depois: readonly ServicoDoProfissional[];
      /** Vínculos com serviço desativado: não aparecem no resumo, e ficam como estão. */
      readonly ocultos: readonly ServicoDoProfissional[];
    };

/** Ordem dos serviços nas listas: nome em minúsculas, depois o id. */
function emOrdemDeServico(lista: readonly ServicoDoProfissional[]): ServicoDoProfissional[] {
  return [...lista].sort((a, b) => {
    const na = a.nome.toLowerCase();
    const nb = b.nome.toLowerCase();
    if (na !== nb) {
      return na < nb ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

const listaDeServicos = (lista: readonly ServicoDoProfissional[]): string =>
  lista.length === 0 ? "nenhum serviço" : lista.map((s) => s.nome).join(", ");

const mesmosServicos = (
  a: readonly ServicoDoProfissional[],
  b: readonly ServicoDoProfissional[],
): boolean => a.length === b.length && a.every((s, i) => s.id === b[i]?.id);

/**
 * A equipe (`mudar_equipe`): uma linha por pessoa nova ou que muda; quem não muda sai do resumo.
 * Os vínculos ocultos entram no item (antes e depois), mas não no texto.
 */
export function montarEquipe(pessoas: readonly PessoaDaEquipe[]): ResultadoMontagem {
  const itens: ItemMudanca[] = [];
  const linhas: string[] = [];
  for (const p of pessoas) {
    if (p.tipo === "nova") {
      const servicos = emOrdemDeServico(p.servicos);
      itens.push({
        alvo: "profissional",
        id: p.id,
        nome: p.nome,
        antes: null,
        depois: { nome: p.nome, servicos },
      });
      linhas.push(`${p.nome} (novo): ${listaDeServicos(servicos)}.`);
      continue;
    }
    const antes = emOrdemDeServico(p.antes);
    const depois = emOrdemDeServico(p.depois);
    if (mesmosServicos(antes, depois)) {
      continue;
    }
    itens.push({
      alvo: "profissional",
      id: p.id,
      nome: p.nome,
      antes: { servicos: emOrdemDeServico([...antes, ...p.ocultos]) },
      depois: { servicos: emOrdemDeServico([...depois, ...p.ocultos]) },
    });
    linhas.push(`${p.nome}: antes ${listaDeServicos(antes)}, agora ${listaDeServicos(depois)}.`);
  }
  if (itens.length === 0) {
    return { tipo: "nada_muda", frase: "A equipe já está assim. Nada muda." };
  }
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "mudar_equipe",
      itens,
      resumo: ["Quem atende:", ...linhas].join("\n"),
      rotulo: "equipe atualizada",
    },
  };
}

const mesmasPerguntas = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((p, i) => p === b[i]);

/**
 * As perguntas antes do orçamento (`mudar_perguntas`): a mesma lista vale para todos os serviços
 * dados. Só os que mudam entram no resumo e nos itens.
 */
export function montarPerguntas(
  servicos: readonly ServicoDaConfiguracao[],
  perguntas: readonly string[],
): ResultadoMontagem {
  const mudam = servicos.filter((s) => !mesmasPerguntas(s.perguntasDoOrcamento, perguntas));
  if (mudam.length === 0) {
    return {
      tipo: "nada_muda",
      frase: `As perguntas antes do orçamento de ${listaComE(servicos.map((s) => s.nome))} já estão assim. Nada muda.`,
    };
  }
  const itens: ItemMudanca[] = mudam.map((s) => ({
    alvo: "servico_perguntas",
    id: s.id,
    nome: s.nome,
    antes: [...s.perguntasDoOrcamento],
    depois: [...perguntas],
  }));
  const nomes = listaComE(mudam.map((s) => s.nome));
  let resumo: string;
  if (perguntas.length === 0) {
    resumo = `Antes do orçamento de ${nomes}, não vou mais fazer perguntas.`;
  } else {
    const linhas = perguntas.map((p) => (/[?.!]$/u.test(p) ? p : `${p}.`));
    resumo = [`Antes do orçamento de ${nomes}, vou perguntar:`, ...linhas].join("\n");
    if (mudam.some((s) => s.perguntasDoOrcamento.length > 0)) {
      resumo += "\nElas entram no lugar das perguntas atuais.";
    }
  }
  return {
    tipo: "mudanca",
    entrada: { tipo: "mudar_perguntas", itens, resumo, rotulo: "perguntas do orçamento" },
  };
}

/** Ligar ou desligar a secretária (`ligar_secretaria`). Igual ao que já está: nada muda. */
export function montarLigacao(ligada: boolean, ligar: boolean): ResultadoMontagem {
  if (ligada === ligar) {
    return {
      tipo: "nada_muda",
      frase: ligar ? "Eu já estou ligada. Nada muda." : "Eu já estou desligada. Nada muda.",
    };
  }
  return {
    tipo: "mudanca",
    entrada: {
      tipo: "ligar_secretaria",
      itens: [{ alvo: "secretaria", antes: { ligada }, depois: { ligada: ligar } }],
      resumo: ligar
        ? "Vou começar a responder os seus clientes. Posso ligar?"
        : "Vou parar de responder os seus clientes. O que chegar enquanto eu estiver desligada não será respondido por mim, nem depois.",
      rotulo: ligar ? "secretária ligada" : "secretária desligada",
    },
  };
}
