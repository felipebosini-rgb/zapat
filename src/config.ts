import type { AmbienteMp } from "./dominio/pagamento.ts";
import { LIMITE_MENSAGENS_SIMULADOR_POR_DIA } from "./dominio/secretaria.ts";
import { MODELO_HAIKU, MODELO_SONNET, modeloTemPreco } from "./secretaria/precos.ts";

export interface Config {
  /** Conexão do papel zapat_app (nunca o dono). */
  readonly databaseUrlApp: string;
  readonly dbPoolMax: number;
}

export class ConfigInvalidaError extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ConfigInvalidaError";
  }
}

type Ambiente = Readonly<Record<string, string | undefined>>;

/** Lê e valida a configuração. Falha se faltar DATABASE_URL_APP. Nunca imprime o valor da URL. */
export function lerConfig(env: Ambiente = process.env): Config {
  const url = env.DATABASE_URL_APP?.trim();
  if (!url) {
    throw new ConfigInvalidaError("DATABASE_URL_APP não definida");
  }
  let analisada: URL;
  try {
    analisada = new URL(url);
  } catch {
    throw new ConfigInvalidaError("DATABASE_URL_APP não é uma URL válida");
  }
  if (analisada.protocol !== "postgres:" && analisada.protocol !== "postgresql:") {
    throw new ConfigInvalidaError("DATABASE_URL_APP deve começar com postgres:// ou postgresql://");
  }

  const bruto = env.DB_POOL_MAX?.trim();
  let dbPoolMax = 10;
  if (bruto) {
    const n = Number(bruto);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      throw new ConfigInvalidaError("DB_POOL_MAX deve ser um inteiro entre 1 e 200");
    }
    dbPoolMax = n;
  }

  return { databaseUrlApp: url, dbPoolMax };
}

// ---------------------------------------------------------------------------------------------
// Configuração do painel web (fatia 1.2a). `lerConfig` acima continua só com o banco.
// ---------------------------------------------------------------------------------------------

export type AmbienteApp = "desenvolvimento" | "teste" | "producao";
export type ModoEmail = "falso" | "console" | "smtp";

export interface ConfigPainel extends Config {
  readonly ambiente: AmbienteApp;
  /** Origem pública do painel, sem barra final (ex.: https://painel.exemplo.com.br). Base dos links de e-mail. */
  readonly painelUrlBase: string;
  readonly modoEmail: ModoEmail;
  /** URL SMTP (smtp:// ou smtps://); só existe com MODO_EMAIL=smtp. Contém senha: nunca registrar. */
  readonly smtpUrl: string | undefined;
  readonly emailRemetente: string;
  /** Fastify trustProxy: false, true ou número de saltos. Só ligue atrás de proxy confiável. */
  readonly trustProxy: boolean | number;
  readonly host: string;
  readonly porta: number;
  readonly cookieSessao: { readonly nome: string; readonly seguro: boolean };
  readonly cookiePre: { readonly nome: string };
}

export const NOME_COOKIE_SESSAO = "__Host-zapat_sessao";
export const NOME_COOKIE_PRE = "__Host-zapat_pre";

const AMBIENTES: readonly AmbienteApp[] = ["desenvolvimento", "teste", "producao"];
const MODOS_EMAIL: readonly ModoEmail[] = ["falso", "console", "smtp"];

function lerBooleano(nome: string, bruto: string | undefined, padrao: boolean): boolean {
  const v = bruto?.trim().toLowerCase();
  if (!v) {
    return padrao;
  }
  if (["verdadeiro", "true", "1", "sim"].includes(v)) {
    return true;
  }
  if (["falso", "false", "0", "nao", "não"].includes(v)) {
    return false;
  }
  throw new ConfigInvalidaError(`${nome} deve ser verdadeiro ou falso`);
}

function lerTrustProxy(bruto: string | undefined, producao: boolean): boolean | number {
  const v = bruto?.trim().toLowerCase();
  if (!v) {
    return false;
  }
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    if (n < 1 || n > 10) {
      throw new ConfigInvalidaError(
        "TRUST_PROXY numérico deve ficar entre 1 e 10 (saltos de proxy)",
      );
    }
    return n;
  }
  const confiar = lerBooleano("TRUST_PROXY", v, false);
  if (confiar && producao) {
    // `true` confia em TODA a cadeia de X-Forwarded-For: quem fala direto com o servidor, ou um
    // proxy a mais, escolhe o IP que quiser e foge dos limites de tentativa.
    throw new ConfigInvalidaError(
      "Em produção, TRUST_PROXY=verdadeiro é recusado: informe o número de proxies confiáveis (ex.: 1) ou falso",
    );
  }
  return confiar;
}

/**
 * Lê a configuração do painel. Regras de produção (AMBIENTE=producao): PAINEL_URL_BASE obrigatória e
 * https, MODO_EMAIL obrigatório e diferente de console e falso, cookies sempre `__Host-` e Secure,
 * TRUST_PROXY só falso ou número de saltos (verdadeiro é recusado). Com NODE_ENV=production o
 * AMBIENTE tem de ser `producao` (o padrão `desenvolvimento` não vale em servidor de produção).
 * Fora de produção, COOKIE_SESSAO_NOME e COOKIE_SESSAO_SEGURO permitem rodar em http local.
 * Nenhuma mensagem de erro inclui valores de segredo (SMTP_URL, senhas).
 */
export function lerConfigPainel(env: Ambiente = process.env): ConfigPainel {
  const base = lerConfig(env);

  const ambienteBruto = env.AMBIENTE?.trim() || "desenvolvimento";
  if (!(AMBIENTES as readonly string[]).includes(ambienteBruto)) {
    throw new ConfigInvalidaError("AMBIENTE deve ser desenvolvimento, teste ou producao");
  }
  // O padrão (desenvolvimento) afrouxa e-mail, cookie e URL. Para um servidor de produção não
  // subir assim por esquecimento: NODE_ENV=production (padrão das imagens e dos provedores)
  // exige AMBIENTE=producao declarado.
  if (env.NODE_ENV?.trim().toLowerCase() === "production" && ambienteBruto !== "producao") {
    throw new ConfigInvalidaError(
      "NODE_ENV=production exige AMBIENTE=producao (defina AMBIENTE explicitamente)",
    );
  }
  const ambiente = ambienteBruto as AmbienteApp;
  const producao = ambiente === "producao";

  const urlBruta = env.PAINEL_URL_BASE?.trim();
  if (!urlBruta && producao) {
    throw new ConfigInvalidaError("PAINEL_URL_BASE é obrigatória em produção");
  }
  let url: URL;
  try {
    url = new URL(urlBruta || "http://localhost:3000");
  } catch {
    throw new ConfigInvalidaError("PAINEL_URL_BASE não é uma URL válida");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigInvalidaError("PAINEL_URL_BASE deve começar com https:// ou http://");
  }
  if (
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username ||
    url.password
  ) {
    throw new ConfigInvalidaError(
      "PAINEL_URL_BASE deve ser só a origem (sem caminho, query ou usuário)",
    );
  }
  if (producao && url.protocol !== "https:") {
    throw new ConfigInvalidaError("Em produção, PAINEL_URL_BASE deve usar https");
  }

  const modoBruto =
    env.MODO_EMAIL?.trim() || (ambiente === "teste" ? "falso" : producao ? "" : "console");
  if (!modoBruto) {
    throw new ConfigInvalidaError("MODO_EMAIL é obrigatório em produção (use smtp)");
  }
  if (!(MODOS_EMAIL as readonly string[]).includes(modoBruto)) {
    throw new ConfigInvalidaError("MODO_EMAIL deve ser falso, console ou smtp");
  }
  const modoEmail = modoBruto as ModoEmail;
  if (producao && modoEmail !== "smtp") {
    throw new ConfigInvalidaError(`Em produção, MODO_EMAIL=${modoEmail} é recusado (use smtp)`);
  }

  let smtpUrl: string | undefined;
  if (modoEmail === "smtp") {
    smtpUrl = env.SMTP_URL?.trim();
    if (!smtpUrl) {
      throw new ConfigInvalidaError("SMTP_URL é obrigatória com MODO_EMAIL=smtp");
    }
    let analisada: URL;
    try {
      analisada = new URL(smtpUrl);
    } catch {
      throw new ConfigInvalidaError("SMTP_URL não é uma URL válida");
    }
    if (analisada.protocol !== "smtp:" && analisada.protocol !== "smtps:") {
      throw new ConfigInvalidaError("SMTP_URL deve começar com smtp:// ou smtps://");
    }
  }

  const emailRemetente = env.EMAIL_REMETENTE?.trim() || "";
  if (modoEmail === "smtp" && !emailRemetente) {
    throw new ConfigInvalidaError("EMAIL_REMETENTE é obrigatório com MODO_EMAIL=smtp");
  }

  const nomeCookie = env.COOKIE_SESSAO_NOME?.trim() || NOME_COOKIE_SESSAO;
  const seguro = lerBooleano("COOKIE_SESSAO_SEGURO", env.COOKIE_SESSAO_SEGURO, true);
  if (producao && (nomeCookie !== NOME_COOKIE_SESSAO || !seguro)) {
    throw new ConfigInvalidaError(
      "Em produção o cookie de sessão é sempre __Host-zapat_sessao e Secure; remova COOKIE_SESSAO_*",
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(nomeCookie)) {
    throw new ConfigInvalidaError("COOKIE_SESSAO_NOME tem caracteres inválidos");
  }
  if (nomeCookie.startsWith("__Host-") && !seguro) {
    throw new ConfigInvalidaError(
      "Cookie com prefixo __Host- exige COOKIE_SESSAO_SEGURO=verdadeiro",
    );
  }
  // O cookie de pré-sessão acompanha o de sessão: sem __Host- quando o de sessão não o tem.
  const nomePre = nomeCookie.startsWith("__Host-") ? NOME_COOKIE_PRE : "zapat_pre";

  const portaBruta = env.PORTA?.trim() || env.PORT?.trim() || "3000";
  const porta = Number(portaBruta);
  if (!Number.isInteger(porta) || porta < 0 || porta > 65535) {
    throw new ConfigInvalidaError("PORTA deve ser um inteiro entre 0 e 65535");
  }

  return {
    ...base,
    ambiente,
    painelUrlBase: url.origin,
    modoEmail,
    smtpUrl,
    emailRemetente: emailRemetente || "Axiordos <nao-responda@localhost>",
    trustProxy: lerTrustProxy(env.TRUST_PROXY, producao),
    host: env.HOST?.trim() || "127.0.0.1",
    porta,
    cookieSessao: { nome: nomeCookie, seguro },
    cookiePre: { nome: nomePre },
  };
}

// ---------------------------------------------------------------------------------------------
// Configuração da secretária (fatia 1.5a, PR B). A chave da API NÃO entra aqui: ela é lida à parte
// por `lerChaveAnthropic`, como a CHAVE_MESTRA, e nunca aparece em `ConfigPainel`, em log nem em erro.
// ---------------------------------------------------------------------------------------------

export const ESTRATEGIAS_SECRETARIA = ["haiku_com_subida", "so_haiku", "so_sonnet"] as const;
export type EstrategiaSecretaria = (typeof ESTRATEGIAS_SECRETARIA)[number];

const ESFORCOS_SECRETARIA = ["low", "medium", "high"] as const;
type EsforcoSecretaria = (typeof ESFORCOS_SECRETARIA)[number];

/** Um centavo de real tem 1.000.000 de microcentavos (R13: tudo inteiro). */
const MICROCENTAVOS_POR_CENTAVO = 1_000_000n;

export interface ConfigAmbienteSecretaria {
  readonly modeloPadrao: string;
  readonly modeloReforco: string;
  readonly esforcoPadrao: EsforcoSecretaria;
  readonly esforcoReforco: EsforcoSecretaria;
  readonly maxTokens: number;
  readonly cambioCentavosPorDolar: number;
  /** Teto de custo por conversa em microcentavos (M8): ao atingir, chama o dono. */
  readonly tetoMicrocentavos: bigint;
  /** Alerta de custo por conversa em microcentavos (M8). Sempre menor que o teto. */
  readonly alertaMicrocentavos: bigint;
  readonly estrategia: EstrategiaSecretaria;
  /** Mensagens de teste do simulador por empresa por dia (pergunta 9). */
  readonly simuladorPorDia: number;
  /**
   * Teto de custo da entrevista guiada, por empresa, em microcentavos (SECRETARIA_ENTREVISTA_TETO_CENTAVOS,
   * padrão 300 centavos). Separado do teto comum de cada conversa.
   */
  readonly tetoEntrevistaMicrocentavos: bigint;
}

function lerInteiroNaFaixa(
  nome: string,
  bruto: string | undefined,
  padrao: number,
  min: number,
  max: number,
): number {
  const v = bruto?.trim();
  if (!v) {
    return padrao;
  }
  const n = /^\d+$/.test(v) ? Number(v) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new ConfigInvalidaError(`${nome} deve ser um inteiro entre ${min} e ${max}`);
  }
  return n;
}

function lerOpcao<const L extends readonly string[]>(
  nome: string,
  bruto: string | undefined,
  padrao: L[number],
  opcoes: L,
): L[number] {
  const v = bruto?.trim();
  if (!v) {
    return padrao;
  }
  if (!(opcoes as readonly string[]).includes(v)) {
    throw new ConfigInvalidaError(`${nome} deve ser ${opcoes.join(", ")}`);
  }
  return v as L[number];
}

function lerModelo(nome: string, bruto: string | undefined, padrao: string): string {
  const v = bruto?.trim() || padrao;
  // Modelo sem preço na tabela: a aplicação não sobe (nunca se adivinha preço).
  if (!modeloTemPreco(v)) {
    throw new ConfigInvalidaError(`${nome} não tem preço na tabela (src/secretaria/precos.ts)`);
  }
  return v;
}

/**
 * Lê a configuração da secretária (todos os campos têm padrão). Valores fora da faixa, modelo sem
 * preço na tabela ou alerta que não é menor que o teto: `ConfigInvalidaError`, sem valores de
 * segredo na mensagem. A chave da API fica de fora (veja `lerChaveAnthropic`).
 */
export function lerConfigSecretaria(env: Ambiente = process.env): ConfigAmbienteSecretaria {
  const teto = lerInteiroNaFaixa(
    "SECRETARIA_TETO_CENTAVOS",
    env.SECRETARIA_TETO_CENTAVOS,
    50,
    1,
    10_000,
  );
  const alerta = lerInteiroNaFaixa(
    "SECRETARIA_ALERTA_CENTAVOS",
    env.SECRETARIA_ALERTA_CENTAVOS,
    40,
    1,
    10_000,
  );
  if (alerta >= teto) {
    throw new ConfigInvalidaError("SECRETARIA_ALERTA_CENTAVOS deve ser menor que o teto");
  }
  return {
    modeloPadrao: lerModelo("SECRETARIA_MODELO_PADRAO", env.SECRETARIA_MODELO_PADRAO, MODELO_HAIKU),
    modeloReforco: lerModelo(
      "SECRETARIA_MODELO_REFORCO",
      env.SECRETARIA_MODELO_REFORCO,
      MODELO_SONNET,
    ),
    esforcoPadrao: lerOpcao(
      "SECRETARIA_ESFORCO_PADRAO",
      env.SECRETARIA_ESFORCO_PADRAO,
      "medium",
      ESFORCOS_SECRETARIA,
    ),
    esforcoReforco: lerOpcao(
      "SECRETARIA_ESFORCO_REFORCO",
      env.SECRETARIA_ESFORCO_REFORCO,
      "medium",
      ESFORCOS_SECRETARIA,
    ),
    maxTokens: lerInteiroNaFaixa(
      "SECRETARIA_MAX_TOKENS",
      env.SECRETARIA_MAX_TOKENS,
      4096,
      1024,
      16_000,
    ),
    cambioCentavosPorDolar: lerInteiroNaFaixa(
      "SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR",
      env.SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR,
      550,
      100,
      2000,
    ),
    tetoMicrocentavos: BigInt(teto) * MICROCENTAVOS_POR_CENTAVO,
    alertaMicrocentavos: BigInt(alerta) * MICROCENTAVOS_POR_CENTAVO,
    estrategia: lerOpcao(
      "SECRETARIA_ESTRATEGIA",
      env.SECRETARIA_ESTRATEGIA,
      "haiku_com_subida",
      ESTRATEGIAS_SECRETARIA,
    ),
    simuladorPorDia: lerInteiroNaFaixa(
      "SECRETARIA_SIMULADOR_POR_DIA",
      env.SECRETARIA_SIMULADOR_POR_DIA,
      LIMITE_MENSAGENS_SIMULADOR_POR_DIA,
      1,
      100_000,
    ),
    tetoEntrevistaMicrocentavos:
      BigInt(
        lerInteiroNaFaixa(
          "SECRETARIA_ENTREVISTA_TETO_CENTAVOS",
          env.SECRETARIA_ENTREVISTA_TETO_CENTAVOS,
          300,
          1,
          10_000,
        ),
      ) * MICROCENTAVOS_POR_CENTAVO,
  };
}

/**
 * A pasta das fotos de orçamento (fatia 2.1a). `FOTOS_DIR` define; sem ela, fora de produção vale
 * `./dados/fotos` (pasta ignorada pelo git) e, em produção (AMBIENTE=producao), `null`: não há
 * armazenamento configurado e a foto é recusada com mensagem clara (o Object Storage entra na 1.6,
 * atrás da mesma porta). As fotos já vão cifradas para lá.
 */
export function lerFotosDir(env: Ambiente = process.env): string | null {
  const v = env.FOTOS_DIR?.trim();
  if (v) {
    return v;
  }
  return env.AMBIENTE?.trim() === "producao" ? null : "./dados/fotos";
}

/**
 * A chave da API da Anthropic, lida à parte (como a CHAVE_MESTRA). Ausente ou vazia: `null` e a
 * secretária fica desligada (o resto do sistema sobe). Nunca é registrada nem devolvida em erro.
 */
export function lerChaveAnthropic(env: Ambiente = process.env): string | null {
  const v = env.ANTHROPIC_API_KEY?.trim();
  return v ? v : null;
}

// ---------------------------------------------------------------------------------------------
// Configuração do Mercado Pago (fatia B1, PR B). Tudo ou nada: as mensagens dizem os NOMES que
// faltam, nunca os valores.
// ---------------------------------------------------------------------------------------------

export type ConfigMercadoPago =
  | { readonly modo: "falso"; readonly ambiente: "teste"; readonly segredoAviso: string }
  | {
      readonly modo: "real";
      readonly ambiente: AmbienteMp;
      readonly clientId: string;
      readonly clientSecret: string;
      readonly segredoAviso: string;
    };

const SEGREDO_AVISO_FALSO = "segredo-do-mp-falso";
const VARIAVEIS_MERCADO_PAGO = [
  "MERCADO_PAGO_CLIENT_ID",
  "MERCADO_PAGO_CLIENT_SECRET",
  "MERCADO_PAGO_SEGREDO_AVISO",
  "MERCADO_PAGO_AMBIENTE",
] as const;

function valorDe(env: Ambiente, nome: string): string {
  return env[nome]?.trim() ?? "";
}

/**
 * Lê a configuração do Mercado Pago. `null`: sem nenhuma variável (o pagamento fica desligado).
 * `falso`: modo em memória para desenvolvimento e testes; recusado com o painel em produção, e as
 * outras quatro variáveis são ignoradas. `real`: as quatro juntas, com o painel em https.
 */
export function lerConfigMercadoPago(
  env: Ambiente,
  painel: Pick<ConfigPainel, "ambiente" | "painelUrlBase">,
): ConfigMercadoPago | null {
  const modo = valorDe(env, "MERCADO_PAGO_MODO");
  if (modo !== "" && modo !== "real" && modo !== "falso") {
    throw new ConfigInvalidaError("MERCADO_PAGO_MODO deve ser falso ou real");
  }
  if (modo === "falso") {
    if (painel.ambiente === "producao") {
      throw new ConfigInvalidaError("MERCADO_PAGO_MODO=falso não vale em produção");
    }
    return { modo: "falso", ambiente: "teste", segredoAviso: SEGREDO_AVISO_FALSO };
  }

  const presentes = VARIAVEIS_MERCADO_PAGO.filter((nome) => valorDe(env, nome) !== "");
  if (presentes.length === 0) {
    if (modo === "real") {
      throw new ConfigInvalidaError(
        `MERCADO_PAGO_MODO=real exige ${VARIAVEIS_MERCADO_PAGO.join(", ")}`,
      );
    }
    return null;
  }
  const faltam = VARIAVEIS_MERCADO_PAGO.filter((nome) => !presentes.includes(nome));
  if (faltam.length > 0) {
    throw new ConfigInvalidaError(`Mercado Pago incompleto: faltam ${faltam.join(", ")}`);
  }

  const ambiente = valorDe(env, "MERCADO_PAGO_AMBIENTE");
  if (ambiente !== "teste" && ambiente !== "producao") {
    throw new ConfigInvalidaError("MERCADO_PAGO_AMBIENTE deve ser teste ou producao");
  }
  // Conta de teste aceita cartão de teste: com o painel em produção, ela não cobraria dinheiro de
  // verdade, mas confirmaria horário sem pagamento. Recusa a subida (a mensagem não traz valores).
  if (ambiente === "teste" && painel.ambiente === "producao") {
    throw new ConfigInvalidaError("MERCADO_PAGO_AMBIENTE=teste não vale com o painel em produção");
  }
  // O MP não avisa por http: o aviso e a volta precisam de um painel em https.
  if (!painel.painelUrlBase.startsWith("https://")) {
    throw new ConfigInvalidaError("Mercado Pago exige PAINEL_URL_BASE em https");
  }
  return {
    modo: "real",
    ambiente,
    clientId: valorDe(env, "MERCADO_PAGO_CLIENT_ID"),
    clientSecret: valorDe(env, "MERCADO_PAGO_CLIENT_SECRET"),
    segredoAviso: valorDe(env, "MERCADO_PAGO_SEGREDO_AVISO"),
  };
}
