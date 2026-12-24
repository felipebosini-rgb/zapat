/**
 * A secretária (fatia 1.5a): limites, enums e regras puras, sem banco e sem modelo. Tudo o que o
 * Felipe pode querer ajustar sem mexer em SQL nem no laço mora aqui (limites, lista de "sim").
 * Os limites de tamanho são iguais aos `CHECK` de `db/migracoes/20261223000001_secretaria.sql`.
 */
import { randomInt } from "node:crypto";
import { DIAS_LINK_PUBLICO } from "./agenda.ts";
import type { EmpresaId } from "./empresa-id.ts";

// ---------------------------------------------------------------------------------------------
// Limites
// ---------------------------------------------------------------------------------------------

/** A secretária enxerga o mesmo horizonte do link público: de hoje a hoje + 59 dias. */
export const DIAS_SECRETARIA = DIAS_LINK_PUBLICO;

/** Quantos horários livres uma consulta devolve, no máximo. */
export const MAX_HORARIOS_POR_CHAMADA = 40;

/**
 * Quantos agendamentos futuros (confirmados, de origem "secretaria") um mesmo telefone pode ter
 * por empresa. Conta só os da secretária, como o link conta só os dele (decisão 11 do Felipe):
 * acima disso, chama o dono. Cancelar libera uma vaga; remarcar não muda a conta.
 */
export const LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE = 4;

/** Quanto tempo uma proposta vale (igual ao `CHECK` do banco). */
export const PROPOSTA_VALIDADE_MINUTOS = 15;

/** Uma conversa é a janela de 24 horas de um telefone num canal (R11, M5 e M8). */
export const JANELA_CONVERSA_HORAS = 24;

/** Mensagens do cliente na janela; acima disso a secretária chama o dono (decisão 7). */
export const LIMITE_MENSAGENS_CLIENTE_POR_CONVERSA = 40;

/** Mensagens de teste do simulador por empresa por dia (decisão 9). */
export const LIMITE_MENSAGENS_SIMULADOR_POR_DIA = 100;

/** Texto de uma mensagem, em caracteres (o `CHECK` do banco aceita 3 bytes por caractere). */
export const MENSAGEM_TEXTO_MAX = 4000;

/** A "vez" do turno vale 3 minutos; passado isso, outro processo pode pegá-la. */
export const VEZ_VALIDADE_MINUTOS = 3;

/** Limites do laço (usados no PR B; ficam aqui para um lugar só). */
export const MAX_CHAMADAS_MODELO_POR_TURNO = 8;
export const MAX_FERRAMENTAS_POR_TURNO = 12;
export const MAX_TURNOS_SEGUIDOS = 3;

export const NOME_ATENDENTE_MAX = 40;
export const INFORMACOES_NEGOCIO_MAX = 4000;
export const CONTEXTO_EMPRESA_MAX = 12_000;
export const RESUMO_AVISO_MAX = 300;
/** Tamanho máximo do JSON dos blocos de uma mensagem do histórico, em bytes (antes de cifrar). */
export const HISTORICO_BLOCOS_MAX_BYTES = 262_144 - 33;

// ---------------------------------------------------------------------------------------------
// Enums (iguais aos `CHECK` do banco)
// ---------------------------------------------------------------------------------------------

export const CANAIS = ["simulador", "whatsapp"] as const;
export type Canal = (typeof CANAIS)[number];

export const TONS = ["formal", "informal"] as const;
export type Tom = (typeof TONS)[number];

export const ESTADOS_CONVERSA = ["ativa", "precisa_do_dono"] as const;
export type EstadoConversa = (typeof ESTADOS_CONVERSA)[number];

/** Por que a conversa precisa do dono (R8 parcial). */
export const MOTIVOS_DONO = [
  "desconto",
  "orcamento",
  "pedido_do_cliente",
  "nao_sei_responder",
  "reclamacao",
  "limite_agendamentos",
  "teto_custo",
  "erro_modelo",
  "laco",
  "conversa_longa",
  "outro",
] as const;
export type MotivoDono = (typeof MOTIVOS_DONO)[number];

/**
 * Os que o modelo pode escolher em `chamar_dono`; os demais são do sistema. `nao_sei_responder` é do
 * sistema desde "responda assim sempre": a dúvida sobre o negócio vai por `perguntar_ao_dono`, e a
 * guarda barrada duas vezes continua com o motivo `nao_sei_responder` (ver `MOTIVOS_DONO`).
 */
export const MOTIVOS_DONO_DO_MODELO = [
  "desconto",
  "orcamento",
  "pedido_do_cliente",
  "reclamacao",
  "outro",
] as const satisfies readonly MotivoDono[];

export const MOTIVOS_SUBIDA = [
  "recusas_seguidas",
  "ferramenta_repetida",
  "trocas_sem_resolver",
  "cliente_repetiu",
  "cliente_irritado",
  "pedir_reforco",
  "erro_modelo",
] as const;
export type MotivoSubida = (typeof MOTIVOS_SUBIDA)[number];

export const DESFECHOS = ["resolvido", "chamou_dono"] as const;
export type Desfecho = (typeof DESFECHOS)[number];

export const TIPOS_PROPOSTA = ["marcar", "remarcar", "cancelar"] as const;
export type TipoProposta = (typeof TIPOS_PROPOSTA)[number];

export const ESTADOS_PROPOSTA = [
  "aberta",
  "confirmada",
  "substituida",
  "vencida",
  "indisponivel",
] as const;
export type EstadoProposta = (typeof ESTADOS_PROPOSTA)[number];

export const TIPOS_AVISO = ["precisa_do_dono", "cota_80", "cota_100", "orcamento"] as const;
export type TipoAviso = (typeof TIPOS_AVISO)[number];

export const ESFORCOS = ["low", "medium", "high"] as const;
export type Esforco = (typeof ESFORCOS)[number];

export const MOTIVOS_CHAMADA = ["padrao", "reforco", "erro_haiku"] as const;
export type MotivoChamada = (typeof MOTIVOS_CHAMADA)[number];

export function ehUmDe<const L extends readonly string[]>(
  lista: L,
  valor: unknown,
): valor is L[number] {
  return typeof valor === "string" && (lista as readonly string[]).includes(valor);
}

// ---------------------------------------------------------------------------------------------
// Telefone de teste do simulador (plano 3.5)
// ---------------------------------------------------------------------------------------------

/**
 * O simulador usa só números deste prefixo: o código de país 999 não é atribuído a nenhum país,
 * então nenhum cliente real tem um telefone assim. "Meus agendamentos", remarcar e cancelar do
 * simulador só alcançam o que o próprio teste marcou.
 */
export const PREFIXO_TELEFONE_TESTE = "+99900";

/** O telefone (E.164) é do prefixo reservado dos testes? */
export function ehTelefoneDeTeste(e164: string): boolean {
  return e164.startsWith(PREFIXO_TELEFONE_TESTE) && /^\+\d{13}$/.test(e164);
}

/** Telefone de teste novo: `+99900` e 8 dígitos aleatórios. */
export function novoTelefoneDeTeste(): string {
  return `${PREFIXO_TELEFONE_TESTE}${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
}

/** O canal combina com o telefone? Simulador só com o prefixo de teste; WhatsApp nunca com ele. */
export function canalCombinaComTelefone(canal: Canal, e164: string): boolean {
  return canal === "simulador" ? ehTelefoneDeTeste(e164) : !e164.startsWith(PREFIXO_TELEFONE_TESTE);
}

// ---------------------------------------------------------------------------------------------
// Nome da atendente
// ---------------------------------------------------------------------------------------------

// Igual ao `CHECK` do banco: letras latinas (com acento), espaço, apóstrofo e hífen.
const NOME_ATENDENTE_FORMATO = /^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/;
const TEM_LETRA = /[A-Za-zÀ-ÖØ-öø-ÿ]/;

/** Nome da atendente válido (já sem espaços nas pontas), ou `null`. */
export function lerNomeAtendente(valor: unknown): string | null {
  if (typeof valor !== "string") {
    return null;
  }
  const t = valor.trim();
  return t.length >= 1 &&
    t.length <= NOME_ATENDENTE_MAX &&
    NOME_ATENDENTE_FORMATO.test(t) &&
    TEM_LETRA.test(t)
    ? t
    : null;
}

// ---------------------------------------------------------------------------------------------
// Custo (R13): tudo inteiro
// ---------------------------------------------------------------------------------------------

/**
 * Microcentavo de real (milionésimo de centavo) a partir de nano-dólar (bilionésimo de dólar) e do
 * câmbio em centavos por dólar: `teto(nano * câmbio / 1000)`. Arredonda para cima (a conta nunca
 * subestima o teto). Igual ao `CHECK chamadas_modelo_custo_coerente` do banco.
 */
export function microcentavosDeNano(nanoUsd: bigint, cambioCentavosPorDolar: number): bigint {
  if (nanoUsd < 0n || !Number.isInteger(cambioCentavosPorDolar) || cambioCentavosPorDolar <= 0) {
    throw new RangeError("nano-dólar deve ser >= 0 e o câmbio um inteiro positivo");
  }
  return (nanoUsd * BigInt(cambioCentavosPorDolar) + 999n) / 1000n;
}

// ---------------------------------------------------------------------------------------------
// "Sim" (R5, plano 9.4): listas fechadas, normalizadas (minúsculas, sem acento, sem pontuação)
// ---------------------------------------------------------------------------------------------

/** Termos que contam como um "sim" claro. O verificador (PR B) normaliza o texto antes de comparar. */
export const TERMOS_AFIRMATIVOS = [
  "sim",
  "pode",
  "pode ser",
  "pode marcar",
  "pode confirmar",
  "confirma",
  "confirmo",
  "confirmado",
  "isso",
  "isso mesmo",
  "ok",
  "okay",
  "beleza",
  "fechado",
  "combinado",
  "claro",
  "certo",
  "perfeito",
  "quero",
  "s",
  "👍",
] as const;

/** Termos de recusa ou dúvida: com qualquer um deles (ou "?"), não é um "sim". */
export const TERMOS_RECUSA = [
  "nao",
  "espera",
  "perai",
  "outro",
  "outra",
  "mudar",
  "trocar",
  "cancelar",
  "melhor",
  "na verdade",
] as const;

/**
 * Ressalvas: palavras que mostram que o cliente não está só aceitando ("sim, mas..."). Acrescentadas
 * pelo PR B à lista de recusa do plano, na mesma regra: com qualquer uma, não é um "sim" claro
 * (prefere-se perguntar duas vezes a gravar sem certeza).
 */
export const TERMOS_RESSALVA = [
  "mas",
  "porem",
  "tambem",
  "antes",
  "depois",
  "talvez",
  "so que",
] as const;

/**
 * Conectores e cortesias que podem acompanhar um "sim" ("ok, obrigado", "pode sim, por favor"). Com
 * os termos afirmativos, formam a lista FECHADA de palavras de um "sim" claro: se a mensagem tiver
 * qualquer palavra fora das duas listas ("ok, qual o endereço", "sim pera", "isso errado"), não é um
 * "sim" e a secretária pergunta de novo. Normalizados, uma palavra (ou emoji) por item.
 */
export const TERMOS_CONECTORES = [
  "por",
  "favor",
  "obrigado",
  "obrigada",
  "obg",
  "valeu",
  "entao",
  "ta",
  "tah",
  "bom",
  "otimo",
  "show",
  "blz",
  "tudo",
  "bem",
  "senhor",
  "senhora",
  "🙏",
  "😀",
  "😃",
  "😄",
  "😁",
  "😊",
  "🙂",
  "😉",
  "✅",
  "👌",
  "🤝",
] as const;

/** Um "sim" claro é curto: acima disso (em palavras) a secretária pergunta de novo. */
export const SIM_MAX_PALAVRAS = 6;

// ---------------------------------------------------------------------------------------------
// Contexto da conversa (o que as funções de agenda recebem; nunca vem do modelo)
// ---------------------------------------------------------------------------------------------

/**
 * Tudo o que a agenda da secretária sabe de quem fala: montado pelo backend a partir da conversa.
 * Nenhuma função recebe empresa, telefone ou cliente "vindos do modelo".
 */
export interface ContextoConversa {
  readonly empresaId: EmpresaId;
  readonly conversaId: string;
  /** HMAC-SHA256 do telefone da conversa (o mesmo de `clientes.telefone_indice`). */
  readonly telefoneIndice: Buffer;
  /** O cliente do telefone, se já existe; `null` até a primeira confirmação. */
  readonly clienteId: string | null;
}

// ---------------------------------------------------------------------------------------------
// Irritação do cliente (gatilho de subida do modelo, M2; plano 9.3)
// ---------------------------------------------------------------------------------------------

/**
 * Termos de irritação, já normalizados (minúsculas, sem acento, sem pontuação), procurados como
 * palavra ou expressão inteira. Lista fechada, para o Felipe ajustar sem mexer no laço. Além dela,
 * valem três ou mais "?" ou "!" seguidos e mensagem quase toda em maiúsculas (veja `roteamento.ts`).
 */
export const TERMOS_IRRITACAO = [
  "absurdo",
  "ridiculo",
  "ja falei",
  "ja disse",
  "ja expliquei",
  "nao entende",
  "nao entendeu",
  "voce nao entende",
  "voce nao entendeu",
  "pessimo",
  "horrivel",
  "que saco",
  "saco",
  "palhacada",
  "inutil",
  "incompetente",
  "vergonha",
  "descaso",
  "desrespeito",
  "cansei",
  "porra",
  "merda",
  "bosta",
  "caralho",
  "droga",
  "puta que pariu",
  "pqp",
  "lixo",
] as const;

/** Mensagens repetidas: a fração mínima de palavras em comum e o mínimo de palavras (plano 9.3). */
export const REPETICAO_FRACAO_MINIMA = 0.8;
export const REPETICAO_PALAVRAS_MINIMAS = 4;
/** Quantas mensagens anteriores do cliente entram na comparação. */
export const REPETICAO_JANELA = 3;
/** Trocas sem resolver que sobem a conversa para o modelo de reforço. */
export const TROCAS_SEM_RESOLVER_PARA_SUBIR = 8;
/** Recusas seguidas das ferramentas que sobem a conversa. */
export const RECUSAS_SEGUIDAS_PARA_SUBIR = 2;

/** Tamanho máximo do texto de uma resposta entregue ao cliente, em caracteres. */
export const RESPOSTA_MAX_CARACTERES = 1500;
