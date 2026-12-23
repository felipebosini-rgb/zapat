import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Assinatura do aviso do Mercado Pago (`x-signature`). O MP assina um texto montado com o id do
 * dado, o `x-request-id` e o `ts`; quem não tem o segredo do aviso não forja um aviso.
 */

/** Janela de aceitação do `ts`, para trás e para a frente (o relógio do MP e o nosso podem diferir). */
const JANELA_MS = 5 * 24 * 60 * 60 * 1000;

const SO_DIGITOS = /^\d+$/;
const HEX_64 = /^[0-9a-fA-F]{64}$/;

interface PartesDaAssinatura {
  readonly ts: string;
  readonly v1: string;
}

/** Lê `ts=...,v1=...` em qualquer ordem, com espaços. Parte repetida ou faltando: `null`. */
function lerPartes(cabecalho: string): PartesDaAssinatura | null {
  let ts: string | undefined;
  let v1: string | undefined;
  for (const parte of cabecalho.split(",")) {
    const separador = parte.indexOf("=");
    if (separador < 0) {
      continue;
    }
    const chave = parte.slice(0, separador).trim();
    const valor = parte.slice(separador + 1).trim();
    if (chave === "ts") {
      if (ts !== undefined) {
        return null;
      }
      ts = valor;
    } else if (chave === "v1") {
      if (v1 !== undefined) {
        return null;
      }
      v1 = valor;
    }
  }
  if (ts === undefined || v1 === undefined) {
    return null;
  }
  return { ts, v1 };
}

/** `ts` em segundos (10 dígitos) ou em milissegundos (13). Outro tamanho: `null`. */
function milissegundosDe(ts: string): number | null {
  if (!SO_DIGITOS.test(ts)) {
    return null;
  }
  if (ts.length === 10) {
    return Number(ts) * 1000;
  }
  if (ts.length === 13) {
    return Number(ts);
  }
  return null;
}

export function assinaturaValida({
  cabecalho,
  idPedido,
  idDado,
  segredo,
  agora,
}: {
  readonly cabecalho: string | undefined;
  readonly idPedido: string | undefined;
  readonly idDado: string;
  readonly segredo: string;
  readonly agora: Date;
}): boolean {
  if (cabecalho === undefined) {
    return false;
  }
  const partes = lerPartes(cabecalho);
  if (partes === null || !HEX_64.test(partes.v1)) {
    return false;
  }
  const instante = milissegundosDe(partes.ts);
  if (instante === null || !(Math.abs(agora.getTime() - instante) <= JANELA_MS)) {
    return false;
  }
  // O `ts` entra no texto como veio do cabeçalho; a parte do pedido só existe se o cabeçalho existir.
  let texto = `id:${idDado.toLowerCase()};`;
  if (idPedido) {
    texto += `request-id:${idPedido};`;
  }
  texto += `ts:${partes.ts};`;
  const esperada = createHmac("sha256", segredo).update(texto).digest();
  return timingSafeEqual(Buffer.from(partes.v1, "hex"), esperada);
}
