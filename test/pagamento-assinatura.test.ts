import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assinaturaValida } from "../src/seguranca/assinatura-mp.ts";

const SEGREDO = "segredo-de-teste";
const ID_DADO = "123456";
const ID_PEDIDO = "req-1";
const TS = "1798000000";
const AGORA = new Date(Number(TS) * 1000);
const V1_COM_PEDIDO = "991098bf377a88167adacb64f2c01285a12b7cff3a9289acdc1b6cb1d1e8caa8";
const V1_SEM_PEDIDO = "b45aaa53f0489124535f7fc6173659319eb6a2ba569a815f1ba191606745b53a";
const CINCO_DIAS_S = 5 * 24 * 60 * 60;

/** Assinatura calculada aqui, do jeito que o MP descreve: a conferência não usa o código de produção. */
function assinar(
  segredo: string,
  idDado: string,
  idPedido: string | undefined,
  ts: string,
): string {
  let texto = `id:${idDado.toLowerCase()};`;
  if (idPedido !== undefined) {
    texto += `request-id:${idPedido};`;
  }
  texto += `ts:${ts};`;
  return createHmac("sha256", segredo).update(texto).digest("hex");
}

function conferir(
  cabecalho: string | undefined,
  overrides: {
    idPedido?: string | undefined;
    idDado?: string;
    segredo?: string;
    agora?: Date;
  } = {},
): boolean {
  return assinaturaValida({
    cabecalho,
    idPedido: "idPedido" in overrides ? overrides.idPedido : ID_PEDIDO,
    idDado: overrides.idDado ?? ID_DADO,
    segredo: overrides.segredo ?? SEGREDO,
    agora: overrides.agora ?? AGORA,
  });
}

/** Um caractere trocado (sempre por outro caractere diferente). */
function trocarUm(texto: string, posicao: number): string {
  const atual = texto.charAt(posicao);
  const novo = atual === "0" ? "1" : "0";
  return texto.slice(0, posicao) + novo + texto.slice(posicao + 1);
}

describe("PG40 e PG41: vetores fixos da assinatura", () => {
  it("PG40: com x-request-id, o v1 do briefing confere", () => {
    expect(assinar(SEGREDO, ID_DADO, ID_PEDIDO, TS)).toBe(V1_COM_PEDIDO);
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO}`)).toBe(true);
  });

  it("PG41: sem x-request-id, a parte do pedido sai do texto assinado", () => {
    expect(assinar(SEGREDO, ID_DADO, undefined, TS)).toBe(V1_SEM_PEDIDO);
    expect(conferir(`ts=${TS},v1=${V1_SEM_PEDIDO}`, { idPedido: undefined })).toBe(true);
  });

  it("PG41: o v1 com pedido não vale sem o x-request-id", () => {
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO}`, { idPedido: undefined })).toBe(false);
  });

  it("o id do dado entra em minúsculas: assinado como 'abc', confere com 'ABC'", () => {
    const v1 = assinar(SEGREDO, "abc", ID_PEDIDO, TS);
    expect(conferir(`ts=${TS},v1=${v1}`, { idDado: "ABC" })).toBe(true);
  });

  it("x-request-id vazio conta como ausente", () => {
    expect(conferir(`ts=${TS},v1=${V1_SEM_PEDIDO}`, { idPedido: "" })).toBe(true);
  });

  it("aceita espaços e a ordem trocada das partes", () => {
    expect(conferir(`  v1 = ${V1_COM_PEDIDO} ,  ts = ${TS}  `)).toBe(true);
  });
});

describe("PG42: qualquer parte trocada invalida o aviso", () => {
  it("1 caractere trocado em cada parte", () => {
    expect(conferir(`ts=${TS},v1=${trocarUm(V1_COM_PEDIDO, 0)}`)).toBe(false);
    expect(conferir(`ts=${TS},v1=${trocarUm(V1_COM_PEDIDO, 63)}`)).toBe(false);
    expect(conferir(`ts=1798000001,v1=${V1_COM_PEDIDO}`)).toBe(false);
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO}`, { idPedido: "req-2" })).toBe(false);
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO}`, { idDado: "123457" })).toBe(false);
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO}`, { segredo: "segredo-de-tesTe" })).toBe(false);
  });

  it("sem cabeçalho", () => {
    expect(conferir(undefined)).toBe(false);
  });

  it("v1 curto (63 caracteres)", () => {
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO.slice(0, 63)}`)).toBe(false);
  });

  it("v1 repetido", () => {
    expect(conferir(`ts=${TS},v1=${V1_COM_PEDIDO},v1=${V1_COM_PEDIDO}`)).toBe(false);
  });

  it("ts repetido, e ts de 11 dígitos mesmo com a assinatura desse ts", () => {
    expect(conferir(`ts=${TS},ts=${TS},v1=${V1_COM_PEDIDO}`)).toBe(false);
    const ts11 = `${TS}0`;
    expect(conferir(`ts=${ts11},v1=${assinar(SEGREDO, ID_DADO, ID_PEDIDO, ts11)}`)).toBe(false);
  });

  it("sem v1 ou sem ts", () => {
    expect(conferir(`ts=${TS}`)).toBe(false);
    expect(conferir(`v1=${V1_COM_PEDIDO}`)).toBe(false);
  });
});

describe("AS1: janela de cinco dias do ts", () => {
  it("ts a exatamente 5 dias atrás vale; 5 dias e 1 s atrás, não", () => {
    const agora = AGORA;
    const tsAtras = String(Number(TS) - CINCO_DIAS_S);
    const tsAtrasMais1 = String(Number(TS) - CINCO_DIAS_S - 1);
    const v1Atras = assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsAtras);
    const v1AtrasMais1 = assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsAtrasMais1);
    expect(conferir(`ts=${tsAtras},v1=${v1Atras}`, { agora })).toBe(true);
    expect(conferir(`ts=${tsAtrasMais1},v1=${v1AtrasMais1}`, { agora })).toBe(false);
  });

  it("ts a exatamente 5 dias à frente vale; 5 dias e 1 s à frente, não", () => {
    const agora = AGORA;
    const tsFrente = String(Number(TS) + CINCO_DIAS_S);
    const tsFrenteMais1 = String(Number(TS) + CINCO_DIAS_S + 1);
    const v1Frente = assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsFrente);
    const v1FrenteMais1 = assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsFrenteMais1);
    expect(conferir(`ts=${tsFrente},v1=${v1Frente}`, { agora })).toBe(true);
    expect(conferir(`ts=${tsFrenteMais1},v1=${v1FrenteMais1}`, { agora })).toBe(false);
  });

  it("ts de 13 dígitos (milissegundos) vale", () => {
    const tsMs = `${TS}000`;
    expect(conferir(`ts=${tsMs},v1=${assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsMs)}`)).toBe(true);
  });

  it("ts de 13 dígitos fora da janela não vale", () => {
    const tsMs = `${Number(TS) - CINCO_DIAS_S - 1}000`;
    expect(conferir(`ts=${tsMs},v1=${assinar(SEGREDO, ID_DADO, ID_PEDIDO, tsMs)}`)).toBe(false);
  });

  it("ts com outro tamanho (9, 12 ou letras) não vale, mesmo com assinatura certa", () => {
    for (const ts of ["179800000", "179800000000", "1798000000a"]) {
      expect(conferir(`ts=${ts},v1=${assinar(SEGREDO, ID_DADO, ID_PEDIDO, ts)}`)).toBe(false);
    }
  });
});
