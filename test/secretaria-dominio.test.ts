import { describe, expect, it } from "vitest";
import { DIAS_LINK_PUBLICO } from "../src/dominio/agenda.ts";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import {
  CANAIS,
  canalCombinaComTelefone,
  DESFECHOS,
  DIAS_SECRETARIA,
  ESFORCOS,
  ESTADOS_CONVERSA,
  ESTADOS_PROPOSTA,
  ehTelefoneDeTeste,
  ehUmDe,
  HISTORICO_BLOCOS_MAX_BYTES,
  LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE,
  lerNomeAtendente,
  MAX_HORARIOS_POR_CHAMADA,
  MOTIVOS_CHAMADA,
  MOTIVOS_DONO,
  MOTIVOS_DONO_DO_MODELO,
  MOTIVOS_SUBIDA,
  microcentavosDeNano,
  novoTelefoneDeTeste,
  PREFIXO_TELEFONE_TESTE,
  PROPOSTA_VALIDADE_MINUTOS,
  TERMOS_AFIRMATIVOS,
  TERMOS_RECUSA,
  TIPOS_AVISO,
  TIPOS_PROPOSTA,
  TONS,
  VEZ_VALIDADE_MINUTOS,
} from "../src/dominio/secretaria.ts";

describe("domínio da secretária: constantes e listas fechadas", () => {
  it("os limites do plano", () => {
    expect(DIAS_SECRETARIA).toBe(DIAS_LINK_PUBLICO);
    expect(DIAS_SECRETARIA).toBe(60);
    expect(MAX_HORARIOS_POR_CHAMADA).toBe(40);
    expect(LIMITE_FUTUROS_SECRETARIA_POR_TELEFONE).toBe(4);
    expect(PROPOSTA_VALIDADE_MINUTOS).toBe(15);
    expect(VEZ_VALIDADE_MINUTOS).toBe(3);
    expect(HISTORICO_BLOCOS_MAX_BYTES).toBe(262_144 - 33);
  });

  it("os enums são os que o banco aceita (sem repetição)", () => {
    for (const lista of [
      CANAIS,
      TONS,
      ESTADOS_CONVERSA,
      MOTIVOS_DONO,
      MOTIVOS_SUBIDA,
      DESFECHOS,
      TIPOS_PROPOSTA,
      ESTADOS_PROPOSTA,
      TIPOS_AVISO,
      ESFORCOS,
      MOTIVOS_CHAMADA,
    ]) {
      expect(new Set(lista).size).toBe(lista.length);
    }
    expect([...ESTADOS_PROPOSTA]).toEqual([
      "aberta",
      "confirmada",
      "substituida",
      "vencida",
      "indisponivel",
    ]);
    // O modelo só escolhe entre estes motivos; os demais são do sistema.
    for (const motivo of MOTIVOS_DONO_DO_MODELO) {
      expect(MOTIVOS_DONO).toContain(motivo);
    }
    for (const doSistema of [
      "limite_agendamentos",
      "teto_custo",
      "erro_modelo",
      "laco",
      "conversa_longa",
      "nao_sei_responder",
    ]) {
      expect(MOTIVOS_DONO).toContain(doSistema);
      expect(MOTIVOS_DONO_DO_MODELO as readonly string[]).not.toContain(doSistema);
    }
  });

  it("ehUmDe aceita só texto que está na lista", () => {
    expect(ehUmDe(TONS, "formal")).toBe(true);
    expect(ehUmDe(TONS, "Formal")).toBe(false);
    expect(ehUmDe(TONS, 1)).toBe(false);
    expect(ehUmDe(TONS, undefined)).toBe(false);
    expect(ehUmDe(TONS, null)).toBe(false);
  });

  it("os atores de sistema são diferentes entre si", () => {
    expect(ATOR_SECRETARIA).not.toBe(ATOR_LINK_PUBLICO);
  });
});

describe("domínio da secretária: telefone de teste e canal", () => {
  it("o telefone de teste novo tem o prefixo e 13 dígitos; dois sorteios quase nunca coincidem", () => {
    const vistos = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const t = novoTelefoneDeTeste();
      expect(t.startsWith(PREFIXO_TELEFONE_TESTE)).toBe(true);
      expect(t).toMatch(/^\+\d{13}$/);
      expect(ehTelefoneDeTeste(t)).toBe(true);
      vistos.add(t);
    }
    expect(vistos.size).toBeGreaterThan(45);
  });

  it("só +99900 com 8 dígitos é telefone de teste", () => {
    for (const ruim of [
      "+5511999999999",
      "+9990012345",
      "+999001234567890",
      "99900123456789",
      "+99900abcdefgh",
      "",
    ]) {
      expect(ehTelefoneDeTeste(ruim), ruim).toBe(false);
    }
    expect(ehTelefoneDeTeste("+9990012345678")).toBe(true);
  });

  it("o simulador só aceita telefone de teste e o WhatsApp só aceita telefone que não é de teste", () => {
    expect(canalCombinaComTelefone("simulador", "+9990012345678")).toBe(true);
    expect(canalCombinaComTelefone("simulador", "+5511987654321")).toBe(false);
    expect(canalCombinaComTelefone("whatsapp", "+5511987654321")).toBe(true);
    expect(canalCombinaComTelefone("whatsapp", "+9990012345678")).toBe(false);
    expect(canalCombinaComTelefone("whatsapp", "+99900")).toBe(false);
  });
});

describe("domínio da secretária: nome da atendente", () => {
  it("aceita letras com acento, espaço, apóstrofo e hífen; apara as pontas", () => {
    for (const bom of [
      "Duda",
      "  Ana Paula  ",
      "D'Ávila",
      "Maria-José",
      "Ünal",
      "Zoë",
      "A".repeat(40),
    ]) {
      expect(lerNomeAtendente(bom), bom).toBe(bom.trim());
    }
  });

  it("recusa vazio, número, símbolo, tag, quebra de linha, só pontuação e mais de 40", () => {
    for (const ruim of [
      "",
      "   ",
      "Ana3",
      "<b>",
      "Ana\nMaria",
      "Ana\tMaria",
      "---",
      "'''",
      " - ",
      "A".repeat(41),
      "Ana_Maria",
      "Ana.",
      "😀",
    ]) {
      expect(lerNomeAtendente(ruim), JSON.stringify(ruim)).toBeNull();
    }
    for (const naoTexto of [null, undefined, 3, {}, []]) {
      expect(lerNomeAtendente(naoTexto)).toBeNull();
    }
  });
});

describe("domínio da secretária: custo em inteiros e a lista do 'sim'", () => {
  it("microcentavos: teto de nano * câmbio / 1000, só com inteiros", () => {
    expect(microcentavosDeNano(0n, 550)).toBe(0n);
    expect(microcentavosDeNano(1n, 1)).toBe(1n);
    expect(microcentavosDeNano(1000n, 1)).toBe(1n);
    expect(microcentavosDeNano(1001n, 1)).toBe(2n);
    expect(microcentavosDeNano(2n ** 70n, 550)).toBe((2n ** 70n * 550n + 999n) / 1000n);
  });

  it("as listas do 'sim' estão normalizadas (minúsculas, sem acento) e não se cruzam", () => {
    for (const termo of [...TERMOS_AFIRMATIVOS, ...TERMOS_RECUSA]) {
      expect(termo, termo).toBe(termo.toLowerCase());
      expect(termo, termo).toBe(termo.normalize("NFD").replace(/\p{M}/gu, ""));
      expect(termo.trim(), termo).toBe(termo);
      expect(termo.length).toBeGreaterThan(0);
    }
    for (const termo of TERMOS_AFIRMATIVOS) {
      expect(TERMOS_RECUSA as readonly string[]).not.toContain(termo);
    }
    expect(TERMOS_AFIRMATIVOS).toContain("sim");
    expect(TERMOS_RECUSA).toContain("nao");
    expect(new Set(TERMOS_AFIRMATIVOS).size).toBe(TERMOS_AFIRMATIVOS.length);
  });
});
