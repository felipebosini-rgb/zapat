/**
 * Mudar por mensagem (fatia 2.1c-1): os itens de uma mudança, sem banco e sem modelo. Puro: só
 * importa `dominio/*` e `zod`. Os itens são o que o backend monta (nunca o que o modelo escreve):
 * `antes` e `depois` têm as MESMAS chaves e só os campos que mudam (só se grava o que mudou).
 *
 * `lerItens` confere a forma e as regras de cada campo; `tipoAceitaItens` diz se os itens combinam
 * com o tipo da mudança (o rótulo); `descreverItens` é a ÚNICA fonte do antes e depois (resumo,
 * histórico e e-mail usam a mesma); `inverterItens` é o desfazer.
 *
 * Preço zero (Anexo C, D13): numa mudança, `lerItens` aceita zero em antes e em depois, porque o
 * desfazer precisa ler e gravar essa volta; quem recusa `depois.precoCentavos = 0` é
 * `tipoAceitaItens("mudar_preco")`, que só roda ao preparar e ao aplicar.
 */
import { z } from "zod";
import {
  AGENDAMENTO_MAX_MINUTOS,
  AGENDAMENTO_MIN_MINUTOS,
  lerTextoObrigatorio,
  lerTextoOpcional,
} from "./agenda.ts";
import { formatarReais } from "./dinheiro.ts";
import {
  type DiaSemana,
  haSobreposicao,
  INTERVALOS_POR_DIA,
  type Intervalo,
  lerHora,
  NOMES_DIAS,
} from "./horarios.ts";
import {
  lerDescontoMaximo,
  lerLimiteDono,
  lerPerguntas,
  lerValorCentavos,
  PERGUNTAS_MAX_BYTES,
  rotuloDoPreco,
  TIPOS_PRECO,
  type TipoPreco,
} from "./orcamentos.ts";
import { lerPerguntaDaResposta, lerTextoDaResposta, type TextoDaResposta } from "./respostas.ts";
import { INFORMACOES_NEGOCIO_MAX, lerNomeAtendente, TONS, type Tom } from "./secretaria.ts";
import { lerUuid } from "./uuid.ts";

export const TIPOS_MUDANCA = [
  "mudar_preco",
  "criar_servico",
  "mudar_servico",
  "mudar_horario",
  "mudar_desconto",
  "mudar_informacao",
  "mudar_atendimento",
  "criar_servicos",
  "mudar_equipe",
  "mudar_perguntas",
  "ligar_secretaria",
  "guardar_resposta",
  "mudar_resposta",
] as const;
export type TipoMudanca = (typeof TIPOS_MUDANCA)[number];
export const ITENS_MUDANCA_MAX = 20;
export const AUTOR_SEM_DONO = "Axiordos";
/** Serviços de um profissional (criado ou com os vínculos trocados): de 0 a 100 de cada lado. */
export const SERVICOS_POR_PROFISSIONAL_MAX = 100;
/** Serviços criados numa mudança `criar_servicos` (cada um com a sua equipe, se houver). */
const SERVICOS_CRIADOS_MAX = 10;
/** Itens de uma mudança de equipe ou de perguntas. */
const ITENS_POR_TIPO_MAX = 10;

/** Nome da empresa de endereço: 300 letras (igual ao texto da empresa). */
const ENDERECO_MAX = 300;
/** Nome do serviço e do profissional: 120 letras. */
const NOME_MAX = 120;
/** Limite de texto do resumo que o histórico mostra (pontos de código). */
const RESUMO_DESFAZER_MAX = 4000;

export interface CamposServico {
  readonly nome?: string;
  readonly duracaoMin?: number;
  readonly precoCentavos?: number;
  readonly tipoPreco?: TipoPreco;
  readonly ativo?: boolean;
  /** null = usa o da empresa. */
  readonly descontoMaximoPct?: number | null;
  /** Cobrança na reserva. Só o sistema a acrescenta (ao desligar); nenhum tipo de mudança a pede. */
  readonly cobrarOnline?: boolean;
}
export interface ServicoNovo {
  readonly nome: string;
  readonly duracaoMin: number;
  readonly precoCentavos: number;
  readonly tipoPreco: TipoPreco;
}
export interface CamposRegras {
  readonly descontoMaximoPct?: number;
  /** null = sem limite. */
  readonly limiteDonoCentavos?: number | null;
}
export interface CamposSecretaria {
  readonly nomeAtendente?: string | null;
  readonly tom?: Tom;
  readonly informarPrecos?: boolean;
  readonly informacoesNegocio?: string | null;
  readonly ligada?: boolean;
}
export interface ServicoDoProfissional {
  readonly id: string;
  readonly nome: string;
}
export type ItemMudanca =
  | {
      readonly alvo: "servico";
      readonly id: string;
      readonly nome: string;
      readonly antes: null;
      readonly depois: ServicoNovo;
    }
  | {
      readonly alvo: "servico";
      readonly id: string;
      readonly nome: string;
      readonly antes: CamposServico;
      readonly depois: CamposServico;
    }
  | {
      readonly alvo: "servico_equipe";
      readonly id: string;
      readonly nome: string;
      readonly antes: readonly [];
      readonly depois: readonly string[];
      readonly nomes: readonly string[];
    }
  | {
      readonly alvo: "horario";
      readonly dia: DiaSemana;
      readonly antes: readonly Intervalo[];
      readonly depois: readonly Intervalo[];
    }
  | { readonly alvo: "regras"; readonly antes: CamposRegras; readonly depois: CamposRegras }
  | {
      readonly alvo: "secretaria";
      readonly antes: CamposSecretaria;
      readonly depois: CamposSecretaria;
    }
  | {
      readonly alvo: "empresa";
      readonly antes: { readonly endereco: string | null };
      readonly depois: { readonly endereco: string | null };
    }
  | {
      readonly alvo: "profissional";
      readonly id: string;
      readonly nome: string;
      readonly antes: null;
      readonly depois: {
        readonly nome: string;
        readonly servicos: readonly ServicoDoProfissional[];
      };
    }
  | {
      readonly alvo: "profissional";
      readonly id: string;
      readonly nome: string;
      readonly antes: { readonly servicos: readonly ServicoDoProfissional[] };
      readonly depois: { readonly servicos: readonly ServicoDoProfissional[] };
    }
  | {
      readonly alvo: "profissional";
      readonly id: string;
      readonly nome: string;
      readonly antes: { readonly ativo: boolean };
      readonly depois: { readonly ativo: boolean };
    }
  | {
      readonly alvo: "servico_perguntas";
      readonly id: string;
      readonly nome: string;
      readonly antes: readonly string[];
      readonly depois: readonly string[];
    }
  /** Criar uma resposta guardada (antes nulo; `nome` é a pergunta, só para o rótulo). */
  | {
      readonly alvo: "resposta";
      readonly id: string;
      readonly nome: string;
      readonly antes: null;
      readonly depois: TextoDaResposta;
    }
  /** Trocar a pergunta e/ou o texto de uma resposta. */
  | {
      readonly alvo: "resposta";
      readonly id: string;
      readonly nome: string;
      readonly antes: TextoDaResposta;
      readonly depois: TextoDaResposta;
    }
  /** Desativar ou reativar uma resposta. */
  | {
      readonly alvo: "resposta";
      readonly id: string;
      readonly nome: string;
      readonly antes: { readonly ativa: boolean };
      readonly depois: { readonly ativa: boolean };
    };

export interface LinhaDaMudanca {
  readonly rotulo: string;
  readonly antes: string;
  readonly depois: string;
}

// ---------------------------------------------------------------------------------------------
// Forma (Zod estrito: campo a mais recusa em qualquer nível)
// ---------------------------------------------------------------------------------------------

const intervaloSchema = z.strictObject({ inicio: z.string(), fim: z.string() });

const camposServicoSchema = z.strictObject({
  nome: z.string().optional(),
  duracaoMin: z.number().optional(),
  precoCentavos: z.number().optional(),
  tipoPreco: z.enum(TIPOS_PRECO).optional(),
  ativo: z.boolean().optional(),
  descontoMaximoPct: z.number().nullable().optional(),
  cobrarOnline: z.boolean().optional(),
});

const servicoNovoSchema = z.strictObject({
  nome: z.string(),
  duracaoMin: z.number(),
  precoCentavos: z.number(),
  tipoPreco: z.enum(TIPOS_PRECO),
});

const camposRegrasSchema = z.strictObject({
  descontoMaximoPct: z.number().optional(),
  limiteDonoCentavos: z.number().nullable().optional(),
});

const camposSecretariaSchema = z.strictObject({
  nomeAtendente: z.string().nullable().optional(),
  tom: z.enum(TONS).optional(),
  informarPrecos: z.boolean().optional(),
  informacoesNegocio: z.string().nullable().optional(),
  ligada: z.boolean().optional(),
});

const servicoDoProfissionalSchema = z.strictObject({ id: z.string(), nome: z.string() });

const camposEmpresaSchema = z.strictObject({ endereco: z.string().nullable() });

const textoDaRespostaSchema = z.strictObject({ pergunta: z.string(), texto: z.string() });

const itemSchema = z.union([
  z.strictObject({
    alvo: z.literal("servico"),
    id: z.string(),
    nome: z.string(),
    antes: z.null(),
    depois: servicoNovoSchema,
  }),
  z.strictObject({
    alvo: z.literal("servico"),
    id: z.string(),
    nome: z.string(),
    antes: camposServicoSchema,
    depois: camposServicoSchema,
  }),
  z.strictObject({
    alvo: z.literal("servico_equipe"),
    id: z.string(),
    nome: z.string(),
    antes: z.array(z.unknown()).max(0),
    depois: z.array(z.string()),
    nomes: z.array(z.string()),
  }),
  z.strictObject({
    alvo: z.literal("horario"),
    dia: z.number(),
    antes: z.array(intervaloSchema),
    depois: z.array(intervaloSchema),
  }),
  z.strictObject({
    alvo: z.literal("regras"),
    antes: camposRegrasSchema,
    depois: camposRegrasSchema,
  }),
  z.strictObject({
    alvo: z.literal("secretaria"),
    antes: camposSecretariaSchema,
    depois: camposSecretariaSchema,
  }),
  z.strictObject({
    alvo: z.literal("empresa"),
    antes: camposEmpresaSchema,
    depois: camposEmpresaSchema,
  }),
  z.strictObject({
    alvo: z.literal("profissional"),
    id: z.string(),
    nome: z.string(),
    antes: z.null(),
    depois: z.strictObject({ nome: z.string(), servicos: z.array(servicoDoProfissionalSchema) }),
  }),
  z.strictObject({
    alvo: z.literal("profissional"),
    id: z.string(),
    nome: z.string(),
    antes: z.strictObject({ servicos: z.array(servicoDoProfissionalSchema) }),
    depois: z.strictObject({ servicos: z.array(servicoDoProfissionalSchema) }),
  }),
  z.strictObject({
    alvo: z.literal("profissional"),
    id: z.string(),
    nome: z.string(),
    antes: z.strictObject({ ativo: z.boolean() }),
    depois: z.strictObject({ ativo: z.boolean() }),
  }),
  z.strictObject({
    alvo: z.literal("servico_perguntas"),
    id: z.string(),
    nome: z.string(),
    antes: z.array(z.string()),
    depois: z.array(z.string()),
  }),
  z.strictObject({
    alvo: z.literal("resposta"),
    id: z.string(),
    nome: z.string(),
    antes: z.null(),
    depois: textoDaRespostaSchema,
  }),
  z.strictObject({
    alvo: z.literal("resposta"),
    id: z.string(),
    nome: z.string(),
    antes: textoDaRespostaSchema,
    depois: textoDaRespostaSchema,
  }),
  z.strictObject({
    alvo: z.literal("resposta"),
    id: z.string(),
    nome: z.string(),
    antes: z.strictObject({ ativa: z.boolean() }),
    depois: z.strictObject({ ativa: z.boolean() }),
  }),
]);

// ---------------------------------------------------------------------------------------------
// Regras de cada campo (lerItens)
// ---------------------------------------------------------------------------------------------

type Registro = Record<string, unknown>;

function chavesDe(objeto: object): string[] {
  return Object.keys(objeto);
}

/** Chave que identifica o item na lista: duplicada = recusada (D6). */
function chaveDoItem(item: ItemMudanca): string {
  if (
    item.alvo === "servico" ||
    item.alvo === "servico_equipe" ||
    item.alvo === "profissional" ||
    item.alvo === "servico_perguntas" ||
    item.alvo === "resposta"
  ) {
    return `${item.alvo}:${item.id}`;
  }
  if (item.alvo === "horario") {
    return `horario:${item.dia}`;
  }
  return item.alvo;
}

/** Um valor de serviço (duração, preço, desconto, nome) dentro das regras; `ok` se a forma serve. */
function valorDeServicoValido(campo: string, valor: unknown): boolean {
  switch (campo) {
    case "nome":
      return typeof valor === "string" && lerTextoObrigatorio(valor, NOME_MAX) === valor;
    case "duracaoMin":
      return (
        typeof valor === "number" &&
        Number.isSafeInteger(valor) &&
        valor >= AGENDAMENTO_MIN_MINUTOS &&
        valor <= AGENDAMENTO_MAX_MINUTOS
      );
    case "precoCentavos":
      return typeof valor === "number" && lerValorCentavos(valor) !== null;
    case "tipoPreco":
      return typeof valor === "string" && (TIPOS_PRECO as readonly string[]).includes(valor);
    case "ativo":
      return typeof valor === "boolean";
    case "descontoMaximoPct":
      return valor === null || (typeof valor === "number" && lerDescontoMaximo(valor) !== null);
    case "cobrarOnline":
      return typeof valor === "boolean";
    default:
      return false;
  }
}

/** Um valor de regras da empresa ou da secretaria/empresa, conforme o campo. */
function valorDeRegraValido(campo: string, valor: unknown): boolean {
  switch (campo) {
    case "descontoMaximoPct":
      return typeof valor === "number" && lerDescontoMaximo(valor) !== null;
    case "limiteDonoCentavos":
      return valor === null || (typeof valor === "number" && lerLimiteDono(valor) !== undefined);
    case "nomeAtendente":
      return valor === null || (typeof valor === "string" && lerNomeAtendente(valor) === valor);
    case "tom":
      return typeof valor === "string" && (TONS as readonly string[]).includes(valor);
    case "informarPrecos":
      return typeof valor === "boolean";
    case "informacoesNegocio":
      return (
        valor === null ||
        (typeof valor === "string" &&
          lerTextoOpcional(valor, INFORMACOES_NEGOCIO_MAX, true) === valor)
      );
    case "ligada":
      return typeof valor === "boolean";
    case "endereco":
      return (
        valor === null ||
        (typeof valor === "string" && lerTextoOpcional(valor, ENDERECO_MAX) === valor)
      );
    default:
      return false;
  }
}

/**
 * `antes` e `depois` com as mesmas chaves, nenhuma chave sobrando e cada chave com valor
 * DIFERENTE nos dois lados (um item que não muda nada não existe).
 */
function mesmasChavesQueMudam(antes: Registro, depois: Registro): boolean {
  const chaves = chavesDe(antes);
  if (chaves.length === 0) {
    return false;
  }
  if (chaves.length !== chavesDe(depois).length) {
    return false;
  }
  return chaves.every((k) => k in depois && antes[k] !== depois[k]);
}

/** Serviço criado: a criação confere o nome, a duração, o preço (zero só sob orçamento) e o id. */
function servicoCriadoValido(
  item: Extract<ItemMudanca, { alvo: "servico"; antes: null }>,
): boolean {
  const d = item.depois;
  // O rótulo (`nome`) tem de ser o nome gravado: o histórico mostra o que foi criado (sugestão 6).
  if (!valorDeServicoValido("nome", item.nome) || !valorDeServicoValido("nome", d.nome)) {
    return false;
  }
  if (item.nome !== d.nome) {
    return false;
  }
  if (!valorDeServicoValido("duracaoMin", d.duracaoMin)) {
    return false;
  }
  if (!valorDeServicoValido("precoCentavos", d.precoCentavos)) {
    return false;
  }
  return d.precoCentavos !== 0 || d.tipoPreco === "sob_orcamento";
}

/** Serviço com campos mudados: as mesmas chaves, cada uma mudando, e cada valor na regra. */
function servicoAtualizadoValido(item: {
  readonly nome: string;
  readonly antes: object;
  readonly depois: object;
}): boolean {
  if (!valorDeServicoValido("nome", item.nome)) {
    return false;
  }
  if (!mesmasChavesQueMudam(item.antes as Registro, item.depois as Registro)) {
    return false;
  }
  for (const campo of chavesDe(item.antes)) {
    const antes = (item.antes as Registro)[campo];
    const depois = (item.depois as Registro)[campo];
    if (!valorDeServicoValido(campo, antes) || !valorDeServicoValido(campo, depois)) {
      return false;
    }
  }
  return true;
}

/** Os intervalos de um dia: até 2, cada hora canônica, início antes do fim, em ordem e sem sobreposição. */
function intervalosValidos(intervalos: readonly Intervalo[]): boolean {
  if (intervalos.length > INTERVALOS_POR_DIA) {
    return false;
  }
  for (const [i, intervalo] of intervalos.entries()) {
    if (
      lerHora(intervalo.inicio) !== intervalo.inicio ||
      lerHora(intervalo.fim) !== intervalo.fim
    ) {
      return false;
    }
    if (intervalo.inicio >= intervalo.fim) {
      return false;
    }
    const anterior = intervalos[i - 1];
    if (anterior !== undefined && intervalo.inicio <= anterior.inicio) {
      return false;
    }
  }
  return !haSobreposicao(intervalos);
}

function itemValido(item: ItemMudanca): boolean {
  if (item.alvo === "servico") {
    if (lerUuid(item.id) !== item.id) {
      return false;
    }
    if (item.antes === null) {
      return servicoCriadoValido(item);
    }
    return servicoAtualizadoValido(item);
  }
  if (item.alvo === "servico_equipe") {
    if (lerUuid(item.id) !== item.id || !valorDeServicoValido("nome", item.nome)) {
      return false;
    }
    const { depois, nomes } = item;
    if (depois.length < 1 || depois.length > ITENS_MUDANCA_MAX) {
      return false;
    }
    if (new Set(depois).size !== depois.length) {
      return false;
    }
    if (depois.some((id) => lerUuid(id) !== id)) {
      return false;
    }
    return nomes.length === depois.length && nomes.every((n) => valorDeServicoValido("nome", n));
  }
  if (item.alvo === "horario") {
    if (!Number.isInteger(item.dia) || item.dia < 0 || item.dia > 6) {
      return false;
    }
    if (JSON.stringify(item.antes) === JSON.stringify(item.depois)) {
      return false;
    }
    return intervalosValidos(item.antes) && intervalosValidos(item.depois);
  }
  if (item.alvo === "profissional") {
    return profissionalValido(item);
  }
  if (item.alvo === "servico_perguntas") {
    return perguntasValidas(item);
  }
  if (item.alvo === "resposta") {
    return respostaValida(item);
  }
  if (item.alvo === "regras") {
    return camposDaRegraValidos(item.antes, item.depois);
  }
  if (item.alvo === "secretaria") {
    return camposDaRegraValidos(item.antes, item.depois);
  }
  return camposDaRegraValidos(item.antes, item.depois);
}

/** Serviços de um profissional: a lista tem `min` a `max` itens, sem id repetido, e cada um confere. */
function servicosDoProfissionalValidos(
  servicos: readonly ServicoDoProfissional[],
  min: number,
  max: number,
): boolean {
  if (servicos.length < min || servicos.length > max) {
    return false;
  }
  if (new Set(servicos.map((s) => s.id)).size !== servicos.length) {
    return false;
  }
  return servicos.every((s) => lerUuid(s.id) === s.id && valorDeServicoValido("nome", s.nome));
}

/** Os dois lados têm o mesmo conjunto de ids (a ordem não conta). */
function mesmosIds(
  a: readonly ServicoDoProfissional[],
  b: readonly ServicoDoProfissional[],
): boolean {
  const ids = new Set(a.map((s) => s.id));
  return ids.size === b.length && b.every((s) => ids.has(s.id));
}

/**
 * Profissional: criado (1 a 100 serviços; o nome do item é o do cadastro); vínculos trocados (0 a
 * 100 de cada lado, e os dois lados não são o mesmo conjunto de ids); situação (`ativo` muda).
 */
function profissionalValido(item: Extract<ItemMudanca, { alvo: "profissional" }>): boolean {
  if (lerUuid(item.id) !== item.id || !valorDeServicoValido("nome", item.nome)) {
    return false;
  }
  const { antes, depois } = item;
  if (antes === null) {
    return (
      depois.nome === item.nome &&
      valorDeServicoValido("nome", depois.nome) &&
      servicosDoProfissionalValidos(depois.servicos, 1, SERVICOS_POR_PROFISSIONAL_MAX)
    );
  }
  if ("ativo" in antes) {
    return "ativo" in depois && typeof depois.ativo === "boolean" && antes.ativo !== depois.ativo;
  }
  if (!("servicos" in depois)) {
    return false;
  }
  return (
    servicosDoProfissionalValidos(antes.servicos, 0, SERVICOS_POR_PROFISSIONAL_MAX) &&
    servicosDoProfissionalValidos(depois.servicos, 0, SERVICOS_POR_PROFISSIONAL_MAX) &&
    !mesmosIds(antes.servicos, depois.servicos)
  );
}

function listaIgual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Um lado de perguntas: já canônico (o que `lerPerguntas` devolve) e até 3.000 bytes no total. */
function ladoDePerguntasValido(lado: readonly string[]): boolean {
  const canonica = lerPerguntas(lado);
  if (canonica === null || !listaIgual(canonica, lado)) {
    return false;
  }
  const bytes = lado.reduce((total, p) => total + new TextEncoder().encode(p).length, 0);
  return bytes <= PERGUNTAS_MAX_BYTES;
}

/** Perguntas antes do orçamento de um serviço: os dois lados são listas diferentes (a ordem conta). */
function perguntasValidas(item: Extract<ItemMudanca, { alvo: "servico_perguntas" }>): boolean {
  if (lerUuid(item.id) !== item.id || !valorDeServicoValido("nome", item.nome)) {
    return false;
  }
  return (
    ladoDePerguntasValido(item.antes) &&
    ladoDePerguntasValido(item.depois) &&
    !listaIgual(item.antes, item.depois)
  );
}

/** A pergunta e o texto de uma resposta, na forma canônica (`lerPerguntaDaResposta` e `lerTextoDaResposta`). */
function textoDaRespostaValido(t: TextoDaResposta): boolean {
  return (
    lerPerguntaDaResposta(t.pergunta) === t.pergunta && lerTextoDaResposta(t.texto) === t.texto
  );
}

/**
 * Resposta guardada: criar (o nome é a pergunta nova, e a resposta confere); trocar (o nome é a
 * pergunta antes ou depois, e pelo menos um dos dois campos muda); ativa (os lados diferem).
 */
function respostaValida(item: Extract<ItemMudanca, { alvo: "resposta" }>): boolean {
  if (lerUuid(item.id) !== item.id || lerPerguntaDaResposta(item.nome) !== item.nome) {
    return false;
  }
  const { antes, depois } = item;
  if (antes === null) {
    return item.nome === depois.pergunta && textoDaRespostaValido(depois);
  }
  if ("ativa" in antes) {
    return "ativa" in depois && typeof depois.ativa === "boolean" && antes.ativa !== depois.ativa;
  }
  if (!("pergunta" in depois) || !textoDaRespostaValido(antes) || !textoDaRespostaValido(depois)) {
    return false;
  }
  const nomeDaPergunta = item.nome === antes.pergunta || item.nome === depois.pergunta;
  return nomeDaPergunta && (antes.pergunta !== depois.pergunta || antes.texto !== depois.texto);
}

/** Regras, secretaria e empresa: mesmas chaves que mudam, cada valor na sua regra. */
function camposDaRegraValidos(antes: object, depois: object): boolean {
  if (!mesmasChavesQueMudam(antes as Registro, depois as Registro)) {
    return false;
  }
  for (const campo of chavesDe(antes)) {
    if (
      !valorDeRegraValido(campo, (antes as Registro)[campo]) ||
      !valorDeRegraValido(campo, (depois as Registro)[campo])
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Lê a lista de itens que chegou de fora (JSON já lido). Devolve a lista conferida ou `null`
 * (recusa fechada). Recusa lista vazia ou com mais de 20 itens, o mesmo item duas vezes, campo a
 * mais e cada valor fora da regra (D6, Anexo C).
 */
export function lerItens(json: unknown): ItemMudanca[] | null {
  if (!Array.isArray(json) || json.length < 1 || json.length > ITENS_MUDANCA_MAX) {
    return null;
  }
  const lido = z.array(itemSchema).safeParse(json);
  if (!lido.success) {
    return null;
  }
  const itens = lido.data as ItemMudanca[];
  const chaves = new Set<string>();
  for (const item of itens) {
    const chave = chaveDoItem(item);
    if (chaves.has(chave)) {
      return null;
    }
    chaves.add(chave);
    if (!itemValido(item)) {
      return null;
    }
  }
  return itens;
}

// ---------------------------------------------------------------------------------------------
// Combinação com o tipo, dinheiro
// ---------------------------------------------------------------------------------------------

const CAMPOS_DO_PRECO = ["precoCentavos", "tipoPreco"] as const;
/** Ligar ou desligar a cobrança na reserva mexe em dinheiro (vai para o e-mail). */
const CAMPOS_DA_COBRANCA = ["cobrarOnline"] as const;
const CAMPOS_DO_DESCONTO_SERVICO = ["descontoMaximoPct"] as const;
const CAMPOS_DAS_REGRAS_DE_DESCONTO = ["descontoMaximoPct", "limiteDonoCentavos"] as const;
const CAMPOS_DO_SERVICO_EDITADO = ["nome", "duracaoMin", "ativo"] as const;
const CAMPOS_DA_INFORMACAO = ["informacoesNegocio"] as const;
const CAMPOS_DO_ATENDIMENTO = ["nomeAtendente", "tom", "informarPrecos"] as const;

/** Todas as chaves (de antes e de depois) estão na lista permitida? */
function soCampos(
  item: { readonly antes: unknown; readonly depois: unknown },
  permitidos: readonly string[],
): boolean {
  const antes = item.antes as Registro | null;
  const depois = item.depois as Registro | null;
  const chaves = [...Object.keys(antes ?? {}), ...Object.keys(depois ?? {})];
  return chaves.every((k) => permitidos.includes(k));
}

/** Os itens combinam com o tipo da mudança? (o tipo é o rótulo; os itens têm de combinar) */
export function tipoAceitaItens(tipo: TipoMudanca, itens: readonly ItemMudanca[]): boolean {
  switch (tipo) {
    case "mudar_preco":
      return itens.every(
        (i) =>
          i.alvo === "servico" &&
          i.antes !== null &&
          soCampos(i, CAMPOS_DO_PRECO) &&
          (i.depois as CamposServico).precoCentavos !== 0,
      );
    case "criar_servico": {
      const criados = itens.filter((i) => i.alvo === "servico" && i.antes === null);
      const equipes = itens.filter((i) => i.alvo === "servico_equipe");
      const criado = criados[0];
      return (
        criados.length === 1 &&
        equipes.length <= 1 &&
        itens.length === 1 + equipes.length &&
        (equipes.length === 0 ||
          (criado !== undefined &&
            equipes[0]?.id === criado.id &&
            equipes[0]?.nome === criado.nome))
      );
    }
    case "criar_servicos":
      return servicosCriadosAceitos(itens);
    case "mudar_servico":
      return itens.every(
        (i) => i.alvo === "servico" && i.antes !== null && soCampos(i, CAMPOS_DO_SERVICO_EDITADO),
      );
    case "mudar_horario":
      return itens.every((i) => i.alvo === "horario");
    case "mudar_desconto":
      return itens.every(
        (i) =>
          (i.alvo === "regras" && soCampos(i, CAMPOS_DAS_REGRAS_DE_DESCONTO)) ||
          (i.alvo === "servico" && i.antes !== null && soCampos(i, CAMPOS_DO_DESCONTO_SERVICO)),
      );
    case "mudar_informacao":
      return itens.every((i) => i.alvo === "secretaria" && soCampos(i, CAMPOS_DA_INFORMACAO));
    case "mudar_atendimento":
      return itens.every(
        (i) =>
          (i.alvo === "secretaria" && soCampos(i, CAMPOS_DO_ATENDIMENTO)) || i.alvo === "empresa",
      );
    case "mudar_equipe":
      return itens.length >= 1 && itens.length <= ITENS_POR_TIPO_MAX && itens.every(ehItemDeEquipe);
    case "mudar_perguntas":
      return (
        itens.length >= 1 &&
        itens.length <= ITENS_POR_TIPO_MAX &&
        itens.every((i) => i.alvo === "servico_perguntas")
      );
    case "guardar_resposta": {
      // Uma resposta, criada ou trocada (a desativação e a reativação são de `mudar_resposta`).
      const [unico] = itens;
      return (
        itens.length === 1 &&
        unico?.alvo === "resposta" &&
        (unico.antes === null || "pergunta" in unico.antes)
      );
    }
    case "mudar_resposta": {
      // Uma resposta trocada ou desativada/reativada; nunca criada.
      const [unico] = itens;
      return itens.length === 1 && unico?.alvo === "resposta" && unico.antes !== null;
    }
    case "ligar_secretaria": {
      const [unico] = itens;
      return (
        itens.length === 1 &&
        unico !== undefined &&
        unico.alvo === "secretaria" &&
        soCampos(unico, ["ligada"])
      );
    }
    default:
      return false;
  }
}

/** `criar_servicos`: 1 a 10 serviços criados, cada um com no máximo uma equipe de mesmo id e nome, e nada mais. */
function servicosCriadosAceitos(itens: readonly ItemMudanca[]): boolean {
  const criados = itens.filter((i) => i.alvo === "servico" && i.antes === null);
  const equipes = itens.filter((i) => i.alvo === "servico_equipe");
  return (
    criados.length >= 1 &&
    criados.length <= SERVICOS_CRIADOS_MAX &&
    itens.length === criados.length + equipes.length &&
    new Set(equipes.map((e) => e.id)).size === equipes.length &&
    equipes.every((e) => criados.some((c) => c.id === e.id && c.nome === e.nome))
  );
}

/** Um item de equipe: profissional criado, ou vínculos com algum serviço depois (ninguém fica sem serviço). */
function ehItemDeEquipe(item: ItemMudanca): boolean {
  if (item.alvo !== "profissional") {
    return false;
  }
  if (item.antes === null) {
    return true;
  }
  return "servicos" in item.depois && item.depois.servicos.length > 0;
}

/** Algum item mexe em dinheiro? Decide o aviso por e-mail (plano 3.4). */
export function mexeEmDinheiro(itens: readonly ItemMudanca[]): boolean {
  return itens.some((i) => {
    if (i.alvo === "servico") {
      if (i.antes === null) {
        return true;
      }
      const antes = i.antes as Registro;
      const depois = i.depois as Registro;
      if (
        chavesDe(antes).some(
          (k) =>
            (CAMPOS_DO_PRECO as readonly string[]).includes(k) ||
            (CAMPOS_DA_COBRANCA as readonly string[]).includes(k) ||
            (CAMPOS_DO_DESCONTO_SERVICO as readonly string[]).includes(k),
        )
      ) {
        return true;
      }
      // Reativar (de desativado para ativo) mexe em dinheiro; desativar não.
      return "ativo" in antes && depois.ativo === true;
    }
    return i.alvo === "regras";
  });
}

// ---------------------------------------------------------------------------------------------
// Textos do antes e depois (a única fonte: resumo, histórico e e-mail)
// ---------------------------------------------------------------------------------------------

const TEXTO_DO_TIPO_DE_PRECO: Readonly<Record<TipoPreco, string>> = {
  fixo: "preço fixo",
  a_partir_de: "a partir de",
  sob_orcamento: "sob orçamento",
};

const ORDEM_DO_SERVICO = [
  "nome",
  "duracaoMin",
  "precoCentavos",
  "tipoPreco",
  "ativo",
  "descontoMaximoPct",
  "cobrarOnline",
] as const;
const ORDEM_DAS_REGRAS = ["descontoMaximoPct", "limiteDonoCentavos"] as const;
const ORDEM_DA_SECRETARIA = [
  "nomeAtendente",
  "tom",
  "informarPrecos",
  "informacoesNegocio",
  "ligada",
] as const;

function textoDoIntervalo(intervalos: readonly Intervalo[]): string {
  if (intervalos.length === 0) {
    return "fechado";
  }
  return intervalos.map((i) => `${i.inicio} às ${i.fim}`).join(" e ");
}

function textoDoServico(campo: (typeof ORDEM_DO_SERVICO)[number], valor: unknown): string {
  switch (campo) {
    case "duracaoMin":
      return `${valor} min`;
    case "precoCentavos":
      return formatarReais(valor as number);
    case "tipoPreco":
      return TEXTO_DO_TIPO_DE_PRECO[valor as TipoPreco];
    case "ativo":
      return valor === true ? "ativo" : "desativado";
    case "descontoMaximoPct":
      return valor === null ? "o da empresa" : `${valor} %`;
    case "cobrarOnline":
      return valor === true ? "ligada" : "desligada";
    default:
      return String(valor);
  }
}

const ROTULO_DO_CAMPO_DO_SERVICO: Readonly<Record<(typeof ORDEM_DO_SERVICO)[number], string>> = {
  nome: "nome",
  duracaoMin: "duração",
  precoCentavos: "preço",
  tipoPreco: "forma de cobrança",
  ativo: "situação",
  descontoMaximoPct: "desconto máximo",
  cobrarOnline: "cobrança na reserva",
};

/** Uma linha por campo, na ordem dos itens e, dentro do item, na ordem das chaves da interface. */
export function descreverItens(itens: readonly ItemMudanca[]): LinhaDaMudanca[] {
  const linhas: LinhaDaMudanca[] = [];
  for (const item of itens) {
    if (item.alvo === "servico" && item.antes === null) {
      linhas.push({
        rotulo: `Serviço novo: ${item.nome}`,
        antes: "não existia",
        depois: `${item.depois.duracaoMin} min, ${rotuloDoPreco(item.depois.tipoPreco, item.depois.precoCentavos) ?? "sob orçamento"}`,
      });
    } else if (item.alvo === "servico") {
      const antes = item.antes as Registro;
      const depois = item.depois as Registro;
      for (const campo of ORDEM_DO_SERVICO) {
        if (campo in antes) {
          linhas.push({
            rotulo: `${item.nome}: ${ROTULO_DO_CAMPO_DO_SERVICO[campo]}`,
            antes: campo === "nome" ? String(antes[campo]) : textoDoServico(campo, antes[campo]),
            depois: campo === "nome" ? String(depois[campo]) : textoDoServico(campo, depois[campo]),
          });
        }
      }
    } else if (item.alvo === "servico_equipe") {
      linhas.push({
        rotulo: `${item.nome}: quem faz`,
        antes: item.antes.length === 0 ? "ninguém" : item.antes.join(", "),
        depois: item.nomes.join(", "),
      });
    } else if (item.alvo === "horario") {
      linhas.push({
        rotulo: NOMES_DIAS[item.dia],
        antes: textoDoIntervalo(item.antes),
        depois: textoDoIntervalo(item.depois),
      });
    } else if (item.alvo === "regras") {
      const antes = item.antes as Registro;
      const depois = item.depois as Registro;
      for (const campo of ORDEM_DAS_REGRAS) {
        if (campo in antes) {
          if (campo === "descontoMaximoPct") {
            linhas.push({
              rotulo: "Desconto máximo da empresa",
              antes: `${antes[campo]} %`,
              depois: `${depois[campo]} %`,
            });
          } else {
            linhas.push({
              rotulo: "Valor que exige o dono",
              antes: textoDoLimite(antes[campo]),
              depois: textoDoLimite(depois[campo]),
            });
          }
        }
      }
    } else if (item.alvo === "secretaria") {
      const antes = item.antes as Registro;
      const depois = item.depois as Registro;
      for (const campo of ORDEM_DA_SECRETARIA) {
        if (campo in antes) {
          linhas.push(linhaDaSecretaria(campo, antes[campo], depois[campo]));
        }
      }
    } else if (item.alvo === "profissional") {
      linhas.push(linhaDoProfissional(item));
    } else if (item.alvo === "servico_perguntas") {
      linhas.push({
        rotulo: `${item.nome}: perguntas antes do orçamento`,
        antes: textoDasPerguntas(item.antes),
        depois: textoDasPerguntas(item.depois),
      });
    } else if (item.alvo === "resposta") {
      linhas.push(...linhasDaResposta(item));
    } else {
      linhas.push({
        rotulo: "Endereço",
        antes: item.antes.endereco ?? "sem endereço",
        depois: item.depois.endereco ?? "sem endereço",
      });
    }
  }
  return linhas;
}

/** Uma resposta: criar (o texto), trocar (a pergunta se mudou; o texto se mudou) ou ativar/desativar. */
function linhasDaResposta(item: Extract<ItemMudanca, { alvo: "resposta" }>): LinhaDaMudanca[] {
  const { antes, depois } = item;
  if (antes === null) {
    return [{ rotulo: `Resposta nova: ${item.nome}`, antes: "não existia", depois: depois.texto }];
  }
  if ("ativa" in antes) {
    const d = depois as { readonly ativa: boolean };
    return [
      {
        rotulo: `Resposta para "${item.nome}": situação`,
        antes: antes.ativa ? "ativa" : "desativada",
        depois: d.ativa ? "ativa" : "desativada",
      },
    ];
  }
  const d = depois as TextoDaResposta;
  const linhas: LinhaDaMudanca[] = [];
  if (antes.pergunta !== d.pergunta) {
    linhas.push({ rotulo: "Pergunta guardada", antes: antes.pergunta, depois: d.pergunta });
  }
  if (antes.texto !== d.texto) {
    linhas.push({
      rotulo: `Resposta para "${d.pergunta}"`,
      antes: antes.texto,
      depois: d.texto,
    });
  }
  return linhas;
}

function textoDaListaDeServicos(servicos: readonly ServicoDoProfissional[]): string {
  return servicos.length === 0 ? "nenhum" : servicos.map((s) => s.nome).join(", ");
}

function textoDasPerguntas(perguntas: readonly string[]): string {
  return perguntas.length === 0 ? "nenhuma" : perguntas.join("; ");
}

function linhaDoProfissional(item: Extract<ItemMudanca, { alvo: "profissional" }>): LinhaDaMudanca {
  if (item.antes === null) {
    const depois = item.depois as { readonly servicos: readonly ServicoDoProfissional[] };
    return {
      rotulo: `Profissional novo: ${item.nome}`,
      antes: "não existia",
      depois: `faz ${textoDaListaDeServicos(depois.servicos)}`,
    };
  }
  if ("ativo" in item.antes) {
    const depois = item.depois as { readonly ativo: boolean };
    return {
      rotulo: `${item.nome}: situação`,
      antes: item.antes.ativo ? "ativo" : "desativado",
      depois: depois.ativo ? "ativo" : "desativado",
    };
  }
  const depois = item.depois as { readonly servicos: readonly ServicoDoProfissional[] };
  return {
    rotulo: `${item.nome}: serviços`,
    antes: textoDaListaDeServicos(item.antes.servicos),
    depois: textoDaListaDeServicos(depois.servicos),
  };
}

function textoDoLimite(valor: unknown): string {
  return typeof valor === "number" ? formatarReais(valor) : "sem limite";
}

function linhaDaSecretaria(
  campo: (typeof ORDEM_DA_SECRETARIA)[number],
  antes: unknown,
  depois: unknown,
): LinhaDaMudanca {
  switch (campo) {
    case "nomeAtendente":
      return {
        rotulo: "Nome da atendente",
        antes: (antes as string | null) ?? "sem nome",
        depois: (depois as string | null) ?? "sem nome",
      };
    case "tom":
      return { rotulo: "Tom", antes: String(antes), depois: String(depois) };
    case "informarPrecos":
      return {
        rotulo: "Informar preços",
        antes: antes === true ? "sim" : "não",
        depois: depois === true ? "sim" : "não",
      };
    case "ligada":
      return {
        rotulo: "Secretária",
        antes: antes === true ? "ligada" : "desligada",
        depois: depois === true ? "ligada" : "desligada",
      };
    default:
      return {
        rotulo: "Informações do negócio",
        antes: (antes as string | null) ?? "vazio",
        depois: (depois as string | null) ?? "vazio",
      };
  }
}

// ---------------------------------------------------------------------------------------------
// Desfazer
// ---------------------------------------------------------------------------------------------

/**
 * O desfazer: troca antes e depois de cada item. Duas exceções (D4): o serviço criado vira um
 * serviço desativado (nunca apagado, o vínculo com a equipe fica), e o item de equipe sai da lista.
 */
export function inverterItens(itens: readonly ItemMudanca[]): ItemMudanca[] {
  const invertidos: ItemMudanca[] = [];
  for (const item of itens) {
    if (item.alvo === "servico_equipe") {
      continue;
    }
    if (item.alvo === "servico" && item.antes === null) {
      invertidos.push({
        alvo: "servico",
        id: item.id,
        nome: item.nome,
        antes: { ativo: true },
        depois: { ativo: false },
      });
      continue;
    }
    // A resposta criada volta desativada (nunca apagada, como o serviço).
    if (item.alvo === "resposta" && item.antes === null) {
      invertidos.push({
        alvo: "resposta",
        id: item.id,
        nome: item.nome,
        antes: { ativa: true },
        depois: { ativa: false },
      });
      continue;
    }
    // O profissional criado volta desativado (nunca apagado, como o serviço).
    if (item.alvo === "profissional" && item.antes === null) {
      invertidos.push({
        alvo: "profissional",
        id: item.id,
        nome: item.nome,
        antes: { ativo: true },
        depois: { ativo: false },
      });
      continue;
    }
    invertidos.push({ ...item, antes: item.depois, depois: item.antes } as ItemMudanca);
  }
  return invertidos;
}

/** O resumo do desfazer: "Desfazer: " + as linhas "rótulo, de antes para depois", com ponto final. */
export function resumoDoDesfazer(itens: readonly ItemMudanca[]): string {
  const partes = descreverItens(itens).map((l) => `${l.rotulo}, de ${l.antes} para ${l.depois}`);
  const texto = `Desfazer: ${partes.join("; ")}.`;
  const pontos = [...texto];
  if (pontos.length > RESUMO_DESFAZER_MAX) {
    return `${pontos.slice(0, RESUMO_DESFAZER_MAX - 1).join("")}…`;
  }
  return texto;
}
