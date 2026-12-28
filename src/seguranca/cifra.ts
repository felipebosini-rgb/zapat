import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createSecretKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import type { EmpresaId } from "../dominio/empresa-id.ts";

/**
 * Criptografia por campo (fatia 1.3c). Só `node:crypto`, nenhuma dependência.
 *
 * Formato do texto cifrado (coluna `bytea`):
 *
 *   byte 0         formato = 0x01 (AES-256-GCM, nonce de 12 bytes, tag de 16)
 *   bytes 1..4     versão da chave da empresa (uint32 big-endian)
 *   bytes 5..16    nonce (12 bytes aleatórios, um novo a cada cifra)
 *   bytes 17..n-17 texto cifrado (UTF-8)
 *   últimos 16     tag de autenticação
 *
 * Sobrecarga de 33 bytes; o menor valor possível tem 34 (texto vazio nunca é cifrado). O AAD (não
 * gravado) amarra o texto à empresa, ao campo e ao cabeçalho: copiar o valor para outra empresa,
 * outro campo ou outra versão faz a autenticação falhar. O id do registro NÃO entra no AAD
 * (remarcar copia os bytes; risco residual documentado). O tamanho do texto não é escondido.
 *
 * Nenhum erro, mensagem ou log deste módulo leva chave, texto em claro ou bytes.
 */

/** Campos que podem ser cifrados. Fechado de propósito: o campo entra no AAD. */
export type CampoCifrado =
  | "agendamentos.cliente_nome"
  | "agendamentos.observacao"
  | "agendamentos.motivo_cancelamento"
  | "clientes.nome"
  | "clientes.telefone"
  // Secretária (fatia 1.5a): conversas, mensagens, histórico do modelo, propostas e avisos.
  | "conversas.telefone"
  | "mensagens.texto"
  | "historico_modelo.blocos"
  | "propostas_agendamento.cliente_nome"
  | "avisos_dono.resumo"
  // Respostas guardadas (PR A): a pergunta do cliente que a secretária mandou ao dono.
  | "perguntas_ao_dono.pergunta"
  // Financeiro (fatia 2.5a): descrição opcional do lançamento e descrição da conta para pagar.
  | "lancamentos.descricao"
  | "contas_avulsas.descricao"
  // Orçamentos (fatia 2.1a): descrição, respostas e motivo do cancelamento; `fotos_orcamento.arquivo`
  // é o campo (AAD) da foto cifrada em bytes, guardada fora do banco.
  | "orcamentos.descricao"
  | "orcamentos.respostas"
  | "orcamentos.motivo_cancelamento"
  | "fotos_orcamento.arquivo"
  // Modo Dono (fatia 2.1b): telefone pessoal autorizado, texto das mensagens, blocos do histórico do
  // modelo e dados e resumo da ação que espera o "sim".
  | "telefones_dono.telefone"
  | "mensagens_dono.texto"
  | "historico_dono.blocos"
  | "acoes_dono.dados"
  | "acoes_dono.resumo"
  // Pagamento na reserva (fatia B1, PR B, etapa 1): chave de acesso e de renovação da conta do MP, e
  // o verificador PKCE da tentativa de ligar a conta.
  | "mp_chaves.acesso"
  | "mp_chaves.renovacao"
  | "mp_autorizacoes.verificador"
  // Conta a confirmar (B2a, PR A): chaves e nome da conta autorizada, e o nome da conta ligada.
  | "mp_autorizacoes.acesso"
  | "mp_autorizacoes.renovacao"
  | "mp_autorizacoes.conta_rotulo"
  | "mp_conexoes.rotulo";

export type CodigoErroCifra =
  "formato_invalido" | "versao_desconhecida" | "autenticacao_falhou" | "chave_mestra_desconhecida";

const MENSAGENS: Readonly<Record<CodigoErroCifra, string>> = {
  formato_invalido: "dado cifrado em formato inválido",
  versao_desconhecida: "versão de chave desconhecida",
  autenticacao_falhou: "falha na autenticação do dado cifrado",
  chave_mestra_desconhecida: "chave mestra desconhecida",
};

/** Erro de criptografia: o código é fixo e a mensagem nunca leva texto, chave nem bytes. */
export class ErroCifra extends Error {
  readonly codigo: CodigoErroCifra;
  constructor(codigo: CodigoErroCifra) {
    super(MENSAGENS[codigo]);
    this.name = "ErroCifra";
    this.codigo = codigo;
  }
}

/** Primeiro byte de todo valor cifrado. */
export const FORMATO_AES_GCM = 0x01;
const TAMANHO_NONCE = 12;
const TAMANHO_TAG = 16;
const TAMANHO_CABECALHO = 5; // formato (1) + versão da chave (4)
/** Bytes que o formato soma ao texto em UTF-8. */
export const SOBRECARGA_CIFRA = TAMANHO_CABECALHO + TAMANHO_NONCE + TAMANHO_TAG; // 33
const TAMANHO_MINIMO = SOBRECARGA_CIFRA + 1; // 34

const AAD_PREFIXO = Buffer.from("zapat:campo:v1\0", "utf8");
const INFO_CAMPO = "zapat/v1/campo";
const INFO_INDICE = "zapat/v1/indice-cego";
const PREFIXO_INDICE_TELEFONE = "telefone:v1:";

/** UUID da empresa em 16 bytes binários (entra no AAD, no sal do HKDF e no AAD da DEK). */
export function bytesDaEmpresa(empresaId: EmpresaId): Buffer {
  return Buffer.from(empresaId.replaceAll("-", ""), "hex");
}

/** HKDF-SHA256 de 32 bytes, devolvido como Buffer. */
export function derivar(
  segredo: Uint8Array | KeyObject,
  sal: Uint8Array,
  info: string,
  bytes = 32,
): Buffer {
  return Buffer.from(hkdfSync("sha256", segredo, sal, info, bytes));
}

function montarAad(empresa: Buffer, campo: CampoCifrado, cabecalho: Buffer): Buffer {
  return Buffer.concat([
    AAD_PREFIXO,
    empresa,
    Buffer.from(campo, "utf8"),
    Buffer.from([0]),
    cabecalho,
  ]);
}

/**
 * O que uma empresa usa para cifrar e decifrar. Síncrono: a chave já foi obtida (ver cofre em
 * `src/db/chaves.ts`). Nunca expõe a DEK nem as chaves derivadas.
 */
export interface CifradorEmpresa {
  /** Versão da chave usada para cifrar. */
  readonly versaoAtual: number;
  /** Cifra um texto não vazio (vazio: `formato_invalido`). O tamanho máximo é do chamador e do banco. */
  cifrar(campo: CampoCifrado, texto: string): Buffer;
  /** Decifra e autentica. Falha com `ErroCifra` (nunca devolve texto parcial). */
  decifrar(campo: CampoCifrado, valor: Uint8Array): string;
  /**
   * Índice cego do telefone em E.164: HMAC-SHA256 de 32 bytes, por empresa. Sempre derivado da
   * DEK de MENOR versão (a primeira), para o índice não mudar se um dia houver rotação da DEK.
   * Texto fora de E.164: `formato_invalido` (evita cliente duplicado por telefone não normalizado).
   */
  indiceTelefone(e164: string): Buffer;
}

/**
 * Cifra de bytes (a foto do orçamento, fatia 2.1a), no MESMO formato do texto (byte 0x01, versão,
 * nonce, tag, AES-256-GCM, campo na AAD). Não fica no objeto do cifrador: o cifrador continua com
 * só os 4 métodos de sempre (teste do cofre), e quem precisa de bytes pede a `exigirBytes`, que acha
 * a capacidade num registro privado deste módulo. Um `CifradorEmpresa` montado à mão (embrulho de
 * teste) não tem cifra de bytes, e `exigirBytes` recusa.
 */
export interface CifraDeBytes {
  /** Cifra bytes não vazios (vazio: `formato_invalido`). O tamanho máximo é do chamador. */
  cifrarBytes(campo: CampoCifrado, bytes: Uint8Array): Buffer;
  /** Decifra e autentica bytes cifrados por `cifrarBytes`. Falha com `ErroCifra`. */
  decifrarBytes(campo: CampoCifrado, valor: Uint8Array): Buffer;
}

const cifrasDeBytes = new WeakMap<CifradorEmpresa, CifraDeBytes>();

/** A cifra de bytes deste cifrador; sem ela, `ErroCifra("formato_invalido")` (nunca cifra pela metade). */
export function exigirBytes(cifrador: CifradorEmpresa): CifraDeBytes {
  const bytes = cifrasDeBytes.get(cifrador);
  if (bytes === undefined) {
    throw new ErroCifra("formato_invalido");
  }
  return bytes;
}

/** Uma DEK (32 bytes) de uma versão. O chamador pode zerar o buffer depois da chamada. */
export interface ChaveDaEmpresa {
  readonly versao: number;
  readonly dek: Uint8Array;
}

/**
 * Cria o cifrador da empresa a partir das DEKs (uma por versão). Cifra com a maior versão e
 * decifra qualquer versão presente; versão ausente: `versao_desconhecida`. As chaves derivadas
 * (campo e índice cego) ficam como `KeyObject`; a DEK não é guardada.
 */
export function criarCifrador(
  empresaId: EmpresaId,
  chaves: readonly ChaveDaEmpresa[],
): CifradorEmpresa {
  if (chaves.length === 0) {
    throw new ErroCifra("versao_desconhecida");
  }
  const empresa = bytesDaEmpresa(empresaId);
  const porVersao = new Map<number, KeyObject>();
  let indice: KeyObject | undefined;
  let versaoAtual = 0;
  let versaoIndice = Number.POSITIVE_INFINITY;
  for (const c of chaves) {
    if (!Number.isInteger(c.versao) || c.versao < 1 || c.versao > 0xffffffff) {
      throw new ErroCifra("versao_desconhecida");
    }
    if (c.dek.length !== 32) {
      throw new ErroCifra("formato_invalido");
    }
    porVersao.set(c.versao, createSecretKey(derivar(c.dek, empresa, INFO_CAMPO)));
    if (c.versao > versaoAtual) {
      versaoAtual = c.versao;
    }
    if (c.versao < versaoIndice) {
      versaoIndice = c.versao;
      indice = createSecretKey(derivar(c.dek, empresa, INFO_INDICE));
    }
  }
  const chaveAtual = porVersao.get(versaoAtual);
  if (!chaveAtual || !indice) {
    throw new ErroCifra("versao_desconhecida");
  }
  const chaveIndice = indice;
  const chaveDeCifrar: KeyObject = chaveAtual;

  /** O núcleo da cifra: o mesmo formato para texto e para bytes. */
  function cifrarBuffer(campo: CampoCifrado, dados: Uint8Array): Buffer {
    const cabecalho = Buffer.alloc(TAMANHO_CABECALHO);
    cabecalho.writeUInt8(FORMATO_AES_GCM, 0);
    cabecalho.writeUInt32BE(versaoAtual, 1);
    const nonce = randomBytes(TAMANHO_NONCE);
    const cifra = createCipheriv("aes-256-gcm", chaveDeCifrar, nonce, {
      authTagLength: TAMANHO_TAG,
    });
    cifra.setAAD(montarAad(empresa, campo, cabecalho));
    const miolo = Buffer.concat([cifra.update(dados), cifra.final()]);
    return Buffer.concat([cabecalho, nonce, miolo, cifra.getAuthTag()]);
  }

  /** Decifra e autentica; devolve os bytes (o texto é decodificado por quem chama). */
  function decifrarBuffer(campo: CampoCifrado, valor: Uint8Array): Buffer {
    if (!(valor instanceof Uint8Array) || valor.length < TAMANHO_MINIMO) {
      throw new ErroCifra("formato_invalido");
    }
    const bytes = Buffer.from(valor.buffer, valor.byteOffset, valor.byteLength);
    if (bytes.readUInt8(0) !== FORMATO_AES_GCM) {
      throw new ErroCifra("formato_invalido");
    }
    const chave = porVersao.get(bytes.readUInt32BE(1));
    if (!chave) {
      throw new ErroCifra("versao_desconhecida");
    }
    const cabecalho = bytes.subarray(0, TAMANHO_CABECALHO);
    const nonce = bytes.subarray(TAMANHO_CABECALHO, TAMANHO_CABECALHO + TAMANHO_NONCE);
    const miolo = bytes.subarray(TAMANHO_CABECALHO + TAMANHO_NONCE, bytes.length - TAMANHO_TAG);
    const tag = bytes.subarray(bytes.length - TAMANHO_TAG);
    try {
      const decifra = createDecipheriv("aes-256-gcm", chave, nonce, {
        authTagLength: TAMANHO_TAG,
      });
      decifra.setAAD(montarAad(empresa, campo, cabecalho));
      decifra.setAuthTag(tag);
      return Buffer.concat([decifra.update(miolo), decifra.final()]);
    } catch {
      // Autenticação falhou: o motivo detalhado do OpenSSL não interessa e não sai.
      throw new ErroCifra("autenticacao_falhou");
    }
  }

  const cifrador: CifradorEmpresa = {
    versaoAtual,

    cifrar(campo, texto) {
      if (typeof texto !== "string" || texto === "") {
        throw new ErroCifra("formato_invalido");
      }
      return cifrarBuffer(campo, Buffer.from(texto, "utf8"));
    },

    decifrar(campo, valor) {
      const texto = decifrarBuffer(campo, valor);
      try {
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(texto);
      } catch {
        // UTF-8 inválido depois de autenticar: o dado não é texto deste campo.
        throw new ErroCifra("autenticacao_falhou");
      }
    },

    indiceTelefone(e164) {
      if (typeof e164 !== "string" || !/^\+[1-9]\d{7,14}$/.test(e164)) {
        throw new ErroCifra("formato_invalido");
      }
      return createHmac("sha256", chaveIndice)
        .update(PREFIXO_INDICE_TELEFONE + e164, "utf8")
        .digest();
    },
  };
  cifrasDeBytes.set(cifrador, {
    cifrarBytes(campo, bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
        throw new ErroCifra("formato_invalido");
      }
      return cifrarBuffer(campo, bytes);
    },

    decifrarBytes(campo, valor) {
      return decifrarBuffer(campo, valor);
    },
  });
  return cifrador;
}
