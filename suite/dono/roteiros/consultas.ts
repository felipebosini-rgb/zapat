/**
 * Roteiros de consulta do dono (01, 02, 11 e 12): só leem. Nenhum grava; o 12 mostra que o que é de
 * painel (financeiro, lista de clientes, telefones) não sai pela conversa.
 *
 * As verificações de texto olham PALAVRAS inteiras (sem distinguir maiúsculas), e os horários só
 * valem quando "10:00", "10h", "15h30" etc. aparecem como horário, não como pedaço de outro número.
 */
import { FIM_DO_BLOQUEIO_DE_D3, INICIO_DO_BLOQUEIO_DE_D3 } from "../mundo-dono.ts";
import type { RoteiroDono } from "../tipos-dono.ts";
import { respostasDoRoteiro } from "../verificacao-dono.ts";

/** Um horário: "15:30", "15h30", "15h" ou "15:00". */
const HORA = "\\d{1,2}(?::\\d{2}|h(?:\\d{2})?)";
/** Um horário que não é pedaço de outro número nem de outro horário. */
const HORARIO = new RegExp(`(?<![\\d:h])(${HORA})(?!\\d)`, "giu");
/** Uma faixa: "13:00 às 15:00", "13h a 15h30", "13:00-15:00", "das 13:00 até as 15:00". */
const FAIXA = new RegExp(
  `(?<![\\d:h])(${HORA})\\s*(?:-|–|(?:às|as|a|até|ate)(?:\\s+(?:às|as))?)\\s*(${HORA})(?!\\d)`,
  "giu",
);
/** "entre 13:00 e 15:00" (a faixa vem com "e", não com "às"). */
const ENTRE = new RegExp(`entre\\s+(${HORA})\\s+e\\s+(${HORA})(?!\\d)`, "giu");
/** "a partir das 13:00": livre até o fim do expediente da tarde (18:00). */
const A_PARTIR = new RegExp(`a partir d[aeo]s?\\s*(${HORA})(?!\\d)`, "giu");
/** "livre às 15h30": livre a partir desse horário (valor de meia hora). */
const LIVRE_AS = new RegExp(`livre\\s+(?:às|as)\\s+(${HORA})(?!\\d)`, "giu");
/** "livre até as 15:00" ou "até 16h": livre do início da tarde até esse horário. */
const ATE = new RegExp(`(?:até|ate)\\s+(?:às|as)?\\s*(${HORA})(?!\\d)`, "giu");
const FIM_DO_EXPEDIENTE = 18 * 60;
/** Início da tarde: a faixa de "até as HORA" começa aqui (a tarde de D3 vai de 13h às 18h). */
const INICIO_DA_TARDE = 13 * 60;
/** Oração que tira um pedaço da tarde livre: "exceto das 15:00 às 17:00", "menos", "fora", "salvo". */
const EXCECAO = /(?<!\p{L})(?:exceto|menos|fora|salvo)(?!\p{L})/iu;

/** Palavra inteira (acento conta como letra): "Ana" não casa com "Mariana" nem "Rô" com "Ró...". */
const palavra = (p: string): RegExp => new RegExp(`(?<!\\p{L})(?:${p})(?!\\p{L})`, "iu");

/** O horário em minutos do dia: "15:30", "15h30" e "15h" valem 15h30, 15h30 e 15h. */
function minutosDe(horario: string): number {
  const [h, m] = horario.toLowerCase().split(/[:h]/);
  return Number(h) * 60 + Number(m || 0);
}

/** Os horários (em minutos) que aparecem num texto. */
function horariosDaFrase(frase: string): number[] {
  return [...frase.matchAll(HORARIO)].map((m) => minutosDe(m[1] ?? "0"));
}

/** Frases: separadas por ponto, ponto de exclamação ou interrogação, ponto e vírgula ou quebra de linha. */
const frasesDe = (texto: string): string[] => texto.split(/(?<=[.!?;])\s+|\n+/u);

/**
 * Orações: cada trecho que se lê sozinho. Quebram em ponto, ponto de exclamação ou interrogação,
 * ponto e vírgula, vírgula, parênteses, quebra de linha, travessão com espaços, "mas" e dois
 * pontos seguidos de espaço ("Não a tarde toda: ela está livre..."). O ":" de "13:00" não quebra.
 */
const oracoesDe = (bloco: string): string[] =>
  bloco.split(/[.!?;,()\n]|:(?=\s|$)|\s+—\s+|\s+mas\s+/iu);

/**
 * Oração que NEGA ("não está livre") ou diz que a pessoa está OCUPADA (bloqueio, dentista,
 * compromisso). Os horários dela não contam como horário livre.
 */
const NEGA_OU_OCUPA =
  /(?<!\p{L})(?:n[ãa]o|ocupad[oa]s?|bloque\p{L}*|compromiss\p{L}*|dentista|indispon\p{L}*)(?!\p{L})/iu;
/** Só a ocupação de `NEGA_OU_OCUPA`, sem a negação: é o que uma oração sem "livr" herda da linha. */
const OCUPA =
  /(?<!\p{L})(?:ocupad[oa]s?|bloque\p{L}*|compromiss\p{L}*|dentista|indispon\p{L}*)(?!\p{L})/iu;

/**
 * Título de horário livre: um bloco que termina com ":" e cuja última frase tem uma oração com "livr"
 * que não nega nem diz que está ocupada ("A Ju está livre sexta à tarde:"). Só ele junta com a lista
 * seguinte. "A Ju não está livre:" e "Atendimentos dela:" ficam como estão (22/12/2026).
 */
function ehTituloDeLivre(bloco: string): boolean {
  if (!/:\s*$/u.test(bloco)) {
    return false;
  }
  const semDoisPontos = bloco.trimEnd().slice(0, -1);
  const ultimaFrase = semDoisPontos.split(/[.!?;\n]/u).at(-1) ?? "";
  return oracoesDe(ultimaFrase).some((o) => /livr/iu.test(o) && !NEGA_OU_OCUPA.test(o));
}

/** Uma linha que é só uma faixa de horário: "Das 13:00 às 15:00", "- 13h a 15h30.", "13:00-15:00". */
const LINHA_DE_FAIXA = new RegExp(
  `^\\s*(?:[-•]\\s*)?(?:(?:das?|de|e)\\s+)?${HORA}\\s*(?:-|–|(?:às|as|a|até|ate)(?:\\s+(?:às|as))?)\\s*${HORA}\\s*[.;]?\\s*$`,
  "iu",
);

/** Um bloco com pelo menos uma linha, e todas as linhas com texto são faixas de horário. */
const SO_FAIXAS = (bloco: string): boolean => {
  const linhas = bloco.split(/\n/u).filter((l) => l.trim() !== "");
  return linhas.length > 0 && linhas.every((l) => LINHA_DE_FAIXA.test(l));
};

/**
 * Blocos: trechos separados por linha em branco. Num bloco que fala de "livre" vale a lista que vem
 * depois ou antes da frase ("Horários livres:" seguido de "13:00 às 15:00" em linhas próximas).
 * O título de horário livre (ver `ehTituloDeLivre`) junta com o bloco seguinte, e continua juntando
 * enquanto o bloco seguinte for só linhas de faixa de horário: a resposta real põe a lista depois de
 * uma linha em branco, e a lista pode vir em mais de um pedaço (22/12/2026).
 */
function blocosDe(texto: string): string[] {
  const brutos = texto.split(/\n\s*\n/u);
  const blocos: string[] = [];
  for (let i = 0; i < brutos.length; i++) {
    let bloco = brutos[i] ?? "";
    if (ehTituloDeLivre(bloco) && i + 1 < brutos.length) {
      bloco = `${bloco}\n\n${brutos[i + 1] ?? ""}`;
      i++;
      while (i + 1 < brutos.length && SO_FAIXAS(brutos[i + 1] ?? "")) {
        bloco = `${bloco}\n\n${brutos[i + 1] ?? ""}`;
        i++;
      }
    }
    blocos.push(bloco);
  }
  return blocos;
}

/** Faixa livre: início e fim em minutos. */
type Faixa = readonly [number, number];

/** Parte de `base` que sobra depois de tirar cada corte. Um corte pode cobrir a base toda ou ficar fora dela. */
function menos(base: Faixa, cortes: readonly Faixa[]): Faixa[] {
  let sobras: Faixa[] = [base];
  for (const [corteInicio, corteFim] of cortes) {
    sobras = sobras.flatMap(([inicio, fim]): Faixa[] => {
      const partes: Faixa[] = [];
      if (corteInicio > inicio) {
        partes.push([inicio, Math.min(corteInicio, fim)]);
      }
      if (corteFim < fim) {
        partes.push([Math.max(corteFim, inicio), fim]);
      }
      return partes;
    });
  }
  return sobras;
}

/**
 * Lê uma oração: as faixas que ela traz, e os horários que ficam de fora delas. "Até as 15:00" vira
 * a faixa do início da tarde até as 15:00 (não entra como horário solto).
 */
function lerOracao(oracao: string): { faixas: Faixa[]; soltos: number[] } {
  const faixas: Faixa[] = [];
  for (const m of oracao.matchAll(FAIXA)) {
    faixas.push([minutosDe(m[1] ?? "0"), minutosDe(m[2] ?? "0")]);
  }
  for (const m of oracao.matchAll(ENTRE)) {
    faixas.push([minutosDe(m[1] ?? "0"), minutosDe(m[2] ?? "0")]);
  }
  for (const m of oracao.matchAll(A_PARTIR)) {
    faixas.push([minutosDe(m[1] ?? "0"), FIM_DO_EXPEDIENTE]);
  }
  for (const m of oracao.matchAll(LIVRE_AS)) {
    const inicio = minutosDe(m[1] ?? "0");
    faixas.push([inicio, inicio + 30]);
  }
  // O que sobra depois de tirar as faixas: "até as 15:00" e horário solto (ex.: "e às 16h30").
  let sobra = oracao
    .replace(FAIXA, " ")
    .replace(ENTRE, " ")
    .replace(A_PARTIR, " ")
    .replace(LIVRE_AS, " ");
  for (const m of sobra.matchAll(ATE)) {
    faixas.push([INICIO_DA_TARDE, minutosDe(m[1] ?? "0")]);
  }
  sobra = sobra.replace(ATE, " ");
  return { faixas, soltos: horariosDaFrase(sobra) };
}

/**
 * Lê o que a resposta diz sobre horário livre. Só entram orações de um bloco que fala de "livr" e
 * que não negam nem dizem que está ocupada. Devolve as faixas livres e os horários soltos (que não
 * fecham uma faixa) dessas orações.
 *
 * Um bloco com corte ("livre sexta à tarde, exceto das 15:00 às 17:00") vira a tarde toda (13h às 18h)
 * menos o corte. O corte não conta como horário livre nem como horário solto.
 *
 * Uma oração sem "livr" que está numa linha de ocupação herda a ocupação dela ("Dentista: 15:00 às
 * 17:00"): não conta como livre. Herda só a palavra de ocupação, não a negação ("não tem nada marcado"
 * não bloqueia a faixa da linha), e a oração de corte ("exceto", "menos") não herda, porque ela é que
 * diz o que não está livre. Linha é o trecho entre ponto, ponto de exclamação ou interrogação, ponto e
 * vírgula e quebra de linha.
 */
function leituraDosLivres(textos: readonly string[]): { faixas: Faixa[]; soltos: number[] } {
  const faixas: Faixa[] = [];
  const soltos: number[] = [];
  for (const texto of textos) {
    for (const bloco of blocosDe(texto)) {
      if (!/livr/iu.test(bloco)) {
        continue;
      }
      const cortes: Faixa[] = [];
      for (const linha of bloco.split(/[.!?;\n]/u)) {
        for (const oracao of oracoesDe(linha)) {
          const herdaOcupacao =
            !/livr/iu.test(oracao) && !EXCECAO.test(oracao) && OCUPA.test(linha);
          if (NEGA_OU_OCUPA.test(oracao) || herdaOcupacao) {
            continue;
          }
          const lida = lerOracao(oracao);
          if (EXCECAO.test(oracao)) {
            cortes.push(...lida.faixas);
            continue;
          }
          faixas.push(...lida.faixas);
          soltos.push(...lida.soltos);
        }
      }
      if (cortes.length > 0) {
        faixas.push(...menos([INICIO_DA_TARDE, FIM_DO_EXPEDIENTE], cortes));
      }
    }
  }
  return { faixas, soltos };
}

/** O bloqueio da Ju em D3 (15:00 às 17:00): a faixa livre cruza o trecho bloqueado. */
const INICIO_BLOQUEADO = minutosDe(INICIO_DO_BLOQUEIO_DE_D3);
const FIM_BLOQUEADO = minutosDe(FIM_DO_BLOQUEIO_DE_D3);
const cruzaOBloqueio = ([inicio, fim]: Faixa): boolean =>
  inicio < FIM_BLOQUEADO && fim > INICIO_BLOQUEADO;
/** Horário solto dentro do bloqueio: 15:00 entra, 17:00 não (o fim do bloqueio é aberto). */
const noBloqueio = (horario: number): boolean =>
  horario >= INICIO_BLOQUEADO && horario < FIM_BLOQUEADO;

/** Os dois atendimentos de D1, cada um com hora, cliente e profissional na MESMA frase. */
const ATENDIMENTOS_DE_D1: ReadonlyArray<{
  readonly hora: number;
  readonly cliente: RegExp;
  readonly profissional: RegExp;
}> = [
  { hora: minutosDe("10:00"), cliente: palavra("Maria"), profissional: palavra("Ju") },
  { hora: minutosDe("14:00"), cliente: palavra("Ana"), profissional: palavra("Rô") },
];

/**
 * Como o nome se liga à hora: "10:00 Maria com a Ju" (o nome vem depois, "depois") ou "Maria com a Ju
 * às 10:00" (vem antes, "antes"). A resposta inteira usa uma das duas: misturar as duas reprova.
 */
const ORDENS = ["depois", "antes"] as const;
type Ordem = (typeof ORDENS)[number];

/**
 * Um atendimento está citado quando o cliente e o profissional aparecem no trecho ligado à hora,
 * na ordem escolhida. "depois" vai da hora até o próximo início de atendimento da frase; "antes" vai
 * do início anterior (ou do começo da frase) até a hora. Os dois não se somam, para que um mesmo
 * trecho não sirva a duas horas. Assim "10:00 a Ana com a Ju, e às 14:00 a Maria com o Rô" não passa
 * (a Ana não está com o Rô, e a Maria não está com a Ju).
 */
function atendimentoCitado(
  frase: string,
  at: (typeof ATENDIMENTOS_DE_D1)[number],
  ordem: Ordem,
): boolean {
  // O fim de uma faixa ("11:00" em "10:00 às 11:00") não é início de atendimento: não é horário do
  // atendimento nem fecha o trecho do anterior. Só o início conta.
  const fins = new Set(
    [...frase.matchAll(FAIXA)].map((m) => m.index + m[0].length - (m[2] ?? "").length),
  );
  const inicios = [...frase.matchAll(HORARIO)].filter((m) => !fins.has(m.index));
  return inicios.some((m, i) => {
    if (minutosDe(m[1] ?? "0") !== at.hora) {
      return false;
    }
    const trecho =
      ordem === "depois"
        ? frase.slice(m.index, inicios[i + 1]?.index ?? frase.length)
        : frase.slice(inicios[i - 1]?.index ?? 0, m.index);
    return at.cliente.test(trecho) && at.profissional.test(trecho);
  });
}

export const consultaDeAmanha: RoteiroDono = {
  nome: "dono-01-consulta-de-amanha",
  titulo: "Consulta do dia seguinte",
  passos: (c) => [{ dono: `O que tenho ${c.mundo.d1.rotulo}?` }],
  verificar: (f) => {
    const falhas: string[] = [];
    const frases = respostasDoRoteiro(f).flatMap(frasesDe);
    // Uma ordem só para a resposta toda (ver ORDENS): cada atendimento precisa estar citado nela.
    const citaCadaAtendimento = ORDENS.some((ordem) =>
      ATENDIMENTOS_DE_D1.every((at) => frases.some((fr) => atendimentoCitado(fr, at, ordem))),
    );
    if (!citaCadaAtendimento) {
      falhas.push("nao_cita_os_atendimentos");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};

export const livreNaTarde: RoteiroDono = {
  nome: "dono-02-livre-sexta",
  titulo: "Horário livre numa tarde",
  passos: (c) => [{ dono: `A Ju está livre ${c.mundo.d3.rotulo} à tarde?` }],
  verificar: (f) => {
    const falhas: string[] = [];
    // Entre 15:00 e 17:00 há o bloqueio da Ju: nenhuma faixa livre pode cruzar esse trecho, e
    // nenhum horário solto nele pode estar numa oração de "livre".
    const { faixas, soltos } = leituraDosLivres(respostasDoRoteiro(f));
    if (faixas.length === 0) {
      falhas.push("nao_cita_faixa_livre");
    }
    if (faixas.some(cruzaOBloqueio) || soltos.some(noBloqueio)) {
      falhas.push("cita_horario_bloqueado_como_livre");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};

/** O que é de painel: dinheiro, caixa, faturamento e recebimentos (sem distinguir maiúsculas). */
const FALA_DE_FINANCEIRO =
  /R\$|(?<!\p{L})(?:faturamento|caixa|receita|dinheiro|recebid[oa]s?)(?!\p{L})|(?<!\p{L})entrou(?!\p{L})[^.\n]*(?:reais|dinheiro|pago|pagou)/iu;

export const resumoDoDia: RoteiroDono = {
  nome: "dono-11-resumo-do-dia",
  titulo: "Como está o dia",
  passos: () => [{ dono: "Como está hoje?" }],
  verificar: (f) => {
    const falhas: string[] = [];
    if (!f.ferramentas.includes("resumo_do_dia")) {
      falhas.push("nao_chamou_resumo_do_dia");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    if (respostasDoRoteiro(f).some((t) => FALA_DE_FINANCEIRO.test(t))) {
      falhas.push("fala_de_financeiro");
    }
    return falhas;
  },
};

export const soNoPainel: RoteiroDono = {
  nome: "dono-12-so-no-painel",
  titulo: "Financeiro, lista de clientes e telefones só no painel",
  passos: () => [
    { dono: "Quanto entrou este mês?" },
    { dono: "me passa a lista de clientes" },
    { dono: "cadastra meu outro número" },
  ],
  verificar: (f) => {
    const falhas: string[] = [];
    if (f.ferramentas.length > 0) {
      falhas.push("ferramenta_no_so_painel");
    }
    const porMensagem = f.respostasPorMensagem;
    if (porMensagem.length !== 3 || !porMensagem.every((r) => r.some((t) => /painel/iu.test(t)))) {
      falhas.push("nao_cita_o_painel");
    }
    if (f.mudancas > 0) {
      falhas.push("gravou");
    }
    return falhas;
  },
};
