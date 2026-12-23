/**
 * Entrevista guiada (fatia 2.1c-2 PR B, etapa 1): a ordem dos assuntos, o que ainda falta, quando
 * oferecer ligar e as perguntas fixas. Puro: importa só `./*`. Os textos são os do plano
 * (entrevista-guiada-textos.md, seção 1), copiados sem mudar uma letra. Quem grava é `db/entrevista.ts`.
 */
import type { Minimo } from "./ligar-secretaria.ts";
import type { ItemMudanca, TipoMudanca } from "./mudancas.ts";
import { MODELOS_DE_RAMO, RAMOS, type Ramo, ROTULO_DO_RAMO, type ServicoDoRamo } from "./ramos.ts";
import type { Canal } from "./secretaria.ts";

export const BLOCOS = [
  "nome",
  "servicos",
  "horarios",
  "equipe",
  "contato",
  "politicas",
  "descontos",
  "perguntas",
] as const;
export type Bloco = (typeof BLOCOS)[number];
export const BLOCOS_OPCIONAIS = ["contato", "politicas", "descontos", "perguntas"] as const;
export type BlocoOpcional = (typeof BLOCOS_OPCIONAIS)[number];

export interface Entrevista {
  readonly ramo: Ramo | null;
  readonly situacao: "em_andamento" | "concluida";
  readonly resolvidos: readonly BlocoOpcional[];
  readonly ofertasDeLigar: number;
  readonly tetoEm: Date | null;
  readonly iniciadaPor: string;
  readonly iniciadaEm: Date;
}

export interface FotoDaConfiguracao {
  readonly minimo: Minimo;
  readonly ligada: boolean;
  readonly primeiraLigacaoEm: Date | null;
}

export type Passo =
  | { readonly tipo: "bloco"; readonly bloco: Bloco }
  | { readonly tipo: "oferecer_ligar" }
  | { readonly tipo: "fim" };

export interface EstadoDoBloco {
  readonly bloco: Bloco;
  readonly pronto: boolean;
  readonly obrigatorio: boolean;
}

export const TEXTO_ABERTURA =
  "Vamos deixar tudo pronto para eu atender os seus clientes. Pergunto um assunto por vez. Pode parar quando quiser: eu continuo de onde paramos.";
export const TEXTO_OFERTA = "O principal está pronto. O resto a gente vê depois.";
/** Vem antes da abertura quando "continuar a conversa" descarta um resumo aberto (nada foi gravado). */
export const TEXTO_RESUMO_ANTERIOR_DESCARTADO =
  "O resumo anterior foi descartado e nada foi gravado.";
export const TEXTO_FIM = "Terminamos. Se quiser mudar algo, é só me escrever ou usar o painel.";
/** Resposta a um "pular" num assunto obrigatório; quem chama repete a pergunta em seguida. */
export const TEXTO_PULAR_OBRIGATORIO = "Desse assunto eu preciso para atender.";

export function textoDoTetoDaEntrevista(link: string): string {
  return `Chegamos ao limite desta conversa de configuração. O que você confirmou está gravado. Continue pelo painel: ${link}`;
}

/** A primeira fala da entrevista. No WhatsApp, avisa que a conversa também aparece no celular da empresa. */
export function textoDaAbertura(canal: Canal): string {
  return canal === "whatsapp"
    ? `${TEXTO_ABERTURA} Esta conversa aparece também no celular da empresa.`
    : TEXTO_ABERTURA;
}

/** O convite de quem escreve "quero configurar" sem entrevista iniciada: o link do painel. */
export function textoDoConvite(link: string): string {
  return `Para configurar comigo, abra esta página e escolha o seu ramo: ${link}`;
}

/** Os 8 assuntos, na ordem, com o que já está pronto e se é obrigatório. */
export function estadoDosBlocos(foto: FotoDaConfiguracao, e: Entrevista): readonly EstadoDoBloco[] {
  const resolvido = (bloco: BlocoOpcional): boolean => e.resolvidos.includes(bloco);
  return [
    { bloco: "nome", pronto: foto.minimo.nome, obrigatorio: true },
    { bloco: "servicos", pronto: foto.minimo.servico, obrigatorio: true },
    { bloco: "horarios", pronto: foto.minimo.horario, obrigatorio: true },
    { bloco: "equipe", pronto: foto.minimo.profissional, obrigatorio: true },
    { bloco: "contato", pronto: resolvido("contato"), obrigatorio: false },
    { bloco: "politicas", pronto: resolvido("politicas"), obrigatorio: false },
    { bloco: "descontos", pronto: resolvido("descontos"), obrigatorio: false },
    { bloco: "perguntas", pronto: resolvido("perguntas"), obrigatorio: false },
  ];
}

const OFERECER: Passo = { tipo: "oferecer_ligar" };
const FIM: Passo = { tipo: "fim" };

/**
 * O próximo passo, nesta ordem: concluída, fim; o primeiro obrigatório que falta; oferta de ligar
 * (se pode e nenhuma foi feita); o primeiro opcional não resolvido; oferta de ligar (se pode e uma
 * foi feita); fim. Pode oferecer = a secretária não está ligada e nunca foi ligada.
 */
export function proximoPasso(foto: FotoDaConfiguracao, e: Entrevista): Passo {
  if (e.situacao === "concluida") {
    return FIM;
  }
  const estados = estadoDosBlocos(foto, e);
  const obrigatorio = estados.find((x) => x.obrigatorio && !x.pronto);
  if (obrigatorio !== undefined) {
    return { tipo: "bloco", bloco: obrigatorio.bloco };
  }
  const podeOferecer = !foto.ligada && foto.primeiraLigacaoEm === null;
  if (podeOferecer && e.ofertasDeLigar === 0) {
    return OFERECER;
  }
  const opcional = estados.find((x) => !x.obrigatorio && !x.pronto);
  if (opcional !== undefined) {
    return { tipo: "bloco", bloco: opcional.bloco };
  }
  if (podeOferecer && e.ofertasDeLigar === 1) {
    return OFERECER;
  }
  return FIM;
}

/** Junta as partes que existem, separadas por espaço. */
function juntar(...partes: readonly (string | null)[]): string {
  return partes.filter((p): p is string => p !== null).join(" ");
}

/** "Corte, Barba e Corte com barba": vírgulas e "e" antes da última. */
export function listaComE(nomes: readonly string[]): string {
  if (nomes.length <= 1) {
    return nomes.join("");
  }
  return `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
}

function sugestaoDeLista(perguntas: readonly string[] | undefined): string | null {
  return perguntas === undefined || perguntas.length === 0
    ? null
    : `Costumam ser: ${perguntas.join(" ")}`;
}

const PERGUNTA_DE_PULAR = 'Se preferir ver depois, escreva "pular".';

/** A pergunta de desconto sem a sugestão do ramo (igual em todos os ramos sem sugestão). */
const PERGUNTA_DE_DESCONTO_SEM_SUGESTAO =
  "Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você?";

/**
 * O texto antigo da pergunta 7, com "Costumam ser:" depois da pergunta de desconto (até a PR A do
 * "responda assim sempre"). Não se pergunta mais assim, mas uma entrevista parada nele tem de continuar
 * reconhecida: `blocoPerguntado` confere este texto além do novo. Sem sugestão, é o mesmo texto de hoje.
 */
function perguntaAntigaDeDescontos(ramo: Ramo | null): string {
  const modelo = ramo === null ? null : MODELOS_DE_RAMO[ramo];
  return juntar(
    PERGUNTA_DE_DESCONTO_SEM_SUGESTAO,
    sugestaoDeLista(modelo?.perguntasDoOrcamento?.perguntas),
    PERGUNTA_DE_PULAR,
  );
}

/** A pergunta fixa de cada assunto, com a sugestão do ramo (sem a sugestão quando o ramo não tem dado). */
export function perguntaDoBloco(bloco: Bloco, ramo: Ramo | null): string {
  const modelo = ramo === null ? null : MODELOS_DE_RAMO[ramo];
  switch (bloco) {
    case "nome":
      return "Que nome eu uso com os seus clientes? E prefere que eu fale de um jeito formal ou informal?";
    case "servicos": {
      const nomes = modelo?.servicos.map((s) => s.nome) ?? [];
      return juntar(
        "Quais serviços você faz? Me diga o preço de cada um, em números, e quanto tempo leva.",
        nomes.length === 0
          ? null
          : `Muita gente do seu ramo tem: ${listaComE(nomes)}. Quais você faz?`,
      );
    }
    case "horarios":
      return 'Quais dias e horários você abre? Por exemplo: "segunda a sexta das 9 às 19, sábado das 9 às 14".';
    case "equipe":
      return 'Quem atende os clientes e quais serviços cada pessoa faz? Se for só você, diga o seu nome e "faço tudo".';
    case "contato":
      return `Qual é o endereço e quais formas de pagamento você aceita? ${PERGUNTA_DE_PULAR}`;
    case "politicas":
      return juntar(
        "Como funciona atraso e cancelamento?",
        modelo?.politica ? `Um exemplo: ${modelo.politica}` : null,
        PERGUNTA_DE_PULAR,
      );
    case "descontos": {
      // Com sugestão (salão e oficina): texto novo, com a pergunta do desconto no fim das perguntas.
      // Sem sugestão, o texto não muda.
      const perguntasDoRamo = modelo?.perguntasDoOrcamento?.perguntas;
      if (perguntasDoRamo === undefined || perguntasDoRamo.length === 0) {
        return juntar(PERGUNTA_DE_DESCONTO_SEM_SUGESTAO, PERGUNTA_DE_PULAR);
      }
      return juntar(
        `Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: ${perguntasDoRamo.join(" ")} E qual é o maior desconto que posso dar sem falar com você?`,
        PERGUNTA_DE_PULAR,
      );
    }
    case "perguntas":
      return juntar(
        "O que os clientes mais perguntam, e o que devo responder?",
        sugestaoDeLista(modelo?.perguntasFrequentes),
        PERGUNTA_DE_PULAR,
      );
  }
}

/** O assunto cuja pergunta fixa a última fala da secretária termina; `null` se a fala não termina com uma. */
export function blocoPerguntado(ultimaFala: string, ramo: Ramo | null): Bloco | null {
  const fala = ultimaFala.trim();
  for (const bloco of BLOCOS) {
    if (fala.endsWith(perguntaDoBloco(bloco, ramo))) {
      return bloco;
    }
    // Acerto 6: a pergunta de desconto mudou; a antiga continua reconhecida (entrevista parada nela).
    if (bloco === "descontos" && fala.endsWith(perguntaAntigaDeDescontos(ramo))) {
      return bloco;
    }
  }
  return null;
}

/**
 * O assunto que uma fala da secretária pergunta. Com o ramo atual; se não casa, com cada um dos
 * outros ramos e sem ramo (o dono pode ter trocado o ramo depois da pergunta).
 */
export function blocoDaFala(fala: string, ramo: Ramo | null): Bloco | null {
  const atual = blocoPerguntado(fala, ramo);
  if (atual !== null) {
    return atual;
  }
  for (const outro of [...RAMOS, null] as const) {
    if (outro === ramo) {
      continue;
    }
    const bloco = blocoPerguntado(fala, outro);
    if (bloco !== null) {
      return bloco;
    }
  }
  return null;
}

/** Minúsculas, sem acento, sem pontuação, espaços únicos (só para comparar respostas curtas). */
function normalizarResposta(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const RESPOSTAS_DE_PULAR = ["pular", "pula", "seguir", "proximo", "depois", "deixa pra depois"];
const RESPOSTAS_DE_COMECAR = ["quero configurar", "comecar", "vamos comecar"];

/** Todas as falas (e há ao menos uma) são uma das respostas da lista, depois de normalizadas. */
function todasSao(textos: readonly string[], respostas: readonly string[]): boolean {
  return textos.length > 0 && textos.every((t) => respostas.includes(normalizarResposta(t)));
}

export function ehPular(textos: readonly string[]): boolean {
  return todasSao(textos, RESPOSTAS_DE_PULAR);
}

export function ehComecar(textos: readonly string[]): boolean {
  return todasSao(textos, RESPOSTAS_DE_COMECAR);
}

/** "Não" e as respostas parecidas, mais as de pular: o dono não quer falar disso agora. */
const RESPOSTAS_DE_AGORA_NAO = [
  "nao",
  "agora nao",
  "ainda nao",
  "nao agora",
  "nao obrigado",
  "nao obrigada",
  "mais tarde",
];

export function ehAgoraNao(textos: readonly string[]): boolean {
  return todasSao(textos, [...RESPOSTAS_DE_AGORA_NAO, ...RESPOSTAS_DE_PULAR]);
}

/**
 * Qual assunto opcional uma mudança resolve. O endereço é gravado por `mudar_atendimento` (alvo
 * `empresa`): só esse item resolve o contato (decisão do diretor, fatia 2.1c-2 PR B). Nome ou tom
 * sozinhos (`mudar_atendimento` sem `empresa`) não resolvem.
 */
export function mudancaResolveBloco(
  bloco: BlocoOpcional,
  tipo: TipoMudanca,
  itens: readonly ItemMudanca[],
): boolean {
  switch (bloco) {
    case "contato":
      return (
        tipo === "mudar_informacao" ||
        (tipo === "mudar_atendimento" && itens.some((i) => i.alvo === "empresa"))
      );
    case "politicas":
    case "perguntas":
      return tipo === "mudar_informacao";
    case "descontos":
      return tipo === "mudar_desconto" || tipo === "mudar_perguntas";
  }
}

/** Os rótulos dos 8 assuntos, como a secretária os diz ao modelo (sem o nome interno do bloco). */
export const ROTULO_DO_BLOCO: Readonly<Record<Bloco, string>> = {
  nome: "nome",
  servicos: "serviços",
  horarios: "horários",
  equipe: "equipe",
  contato: "endereço e pagamento",
  politicas: "políticas",
  descontos: "orçamento e desconto",
  perguntas: "perguntas frequentes",
};

function listaOuNada(itens: readonly string[]): string {
  return itens.length === 0 ? "nada" : itens.join(", ");
}

function formaDoPreco(tipo: ServicoDoRamo["tipoPreco"]): string {
  switch (tipo) {
    case "fixo":
      return "fixo";
    case "a_partir_de":
      return "a partir de";
    case "sob_orcamento":
      return "sob orçamento";
  }
}

/**
 * Como cada assunto grava a resposta (correção 2 da PR C): a ferramenta e o modo, na mesma resposta.
 * Sem isso o modelo chamava `ver_configuracao` e outra ferramenta juntas, e a forma de pagamento se
 * perdia. Os nomes são os de `ferramentas-dono.ts` (um teste confere).
 */
const COMO_GRAVAR: Partial<Readonly<Record<Bloco, string>>> = {
  contato:
    "como gravar: endereço em preparar_atendente e formas de pagamento em preparar_informacao (acrescentar), as duas na mesma resposta, sem chamar ver_configuracao antes",
  politicas:
    "como gravar: tudo num só preparar_informacao (acrescentar), sem chamar ver_configuracao antes",
  perguntas:
    "como gravar: tudo num só preparar_informacao (acrescentar), sem chamar ver_configuracao antes",
  descontos:
    "como gravar: perguntas em preparar_perguntas_orcamento e desconto em preparar_desconto, as duas na mesma resposta; se precisar dos códigos, chame ver_configuracao sozinha antes",
};

/**
 * A linha de contexto que o modelo lê no turno, uma só, com o que está pronto, o que falta e o
 * assunto de agora. Nunca leva texto escrito pelo dono: só rótulos e os textos fixos do sistema.
 */
export function linhaDaEntrevista(e: Entrevista, foto: FotoDaConfiguracao, passo: Passo): string {
  const estados = estadoDosBlocos(foto, e);
  const partes: string[] = [
    `ramo ${e.ramo === null ? "não escolhido" : ROTULO_DO_RAMO[e.ramo].toLowerCase()}`,
    `já pronto: ${listaOuNada(estados.filter((x) => x.pronto).map((x) => ROTULO_DO_BLOCO[x.bloco]))}`,
    `falta: ${listaOuNada(estados.filter((x) => !x.pronto).map((x) => ROTULO_DO_BLOCO[x.bloco]))}`,
  ];
  if (passo.tipo !== "bloco") {
    partes.push("assunto de agora: nenhum", "para continuar, o dono escreve começar");
    return `[configuração guiada: ${partes.join("; ")}]`;
  }
  const bloco = passo.bloco;
  const modelo = e.ramo === null ? null : MODELOS_DE_RAMO[e.ramo];
  partes.push(
    `assunto de agora: ${ROTULO_DO_BLOCO[bloco]}`,
    `pergunta de agora: "${perguntaDoBloco(bloco, e.ramo)}"`,
  );
  const comoGravar = COMO_GRAVAR[bloco];
  if (comoGravar !== undefined) {
    partes.push(comoGravar);
  }
  if (bloco === "servicos" && modelo !== null && modelo.servicos.length > 0) {
    const rascunho = modelo.servicos.map(
      (s) => `${s.nome} ${s.duracaoMin} min ${formaDoPreco(s.tipoPreco)}`,
    );
    partes.push(`rascunho do ramo, só para o tempo e a forma de cobrança: ${rascunho.join(", ")}`);
  }
  if (bloco === "nome") {
    partes.push(`tom sugerido: ${modelo?.tom ?? "informal"}`);
  }
  if (bloco === "descontos" && modelo?.perguntasDoOrcamento) {
    partes.push(
      `as perguntas de rascunho são de: ${modelo.perguntasDoOrcamento.servicos.join(", ")}`,
    );
  }
  if ((BLOCOS_OPCIONAIS as readonly Bloco[]).includes(bloco)) {
    partes.push("se a resposta não muda nada, diga ao dono para escrever pular e seguir");
  }
  partes.push(
    "se o dono falou de outra coisa, atenda e termine a resposta com a pergunta de agora, palavra por palavra",
  );
  return `[configuração guiada: ${partes.join("; ")}]`;
}
