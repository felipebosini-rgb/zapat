import { describe, expect, it } from "vitest";
import {
  aplicarGuardas,
  type EntradaGuardas,
  valoresCitados,
} from "../src/secretaria/guardas-saida.ts";

/**
 * OB-G17: a estimativa sem moeda (R18) não pode barrar quantidade, voltagem nem horário comuns da
 * conversa ligada: número seguido DIRETO de palavra de 3+ letras é quantidade (salvo uma lista curta
 * de continuações de preço), horário sem "h" depois de "até/entre/de...a" com palavra de agenda passa,
 * e o limite inferior sem moeda ("mais de 400", "300 ou 400", "instalação: 400") é barrado.
 */

const BASE: EntradaGuardas = {
  texto: "",
  informarPrecos: true,
  precosCentavos: [5000],
  resumoDaProposta: null,
  precosMinimosCentavos: [18_000],
  valoresLiberadosCentavos: [35_000],
  percentuaisLiberados: [10],
};

const motivoDe = (texto: string, ligados = true): string => {
  const r = aplicarGuardas({ ...BASE, texto, ...(ligados ? { orcamentosLigados: true } : {}) });
  return r.ok ? "ok" : r.motivo;
};

describe("OB-G17. quantidade, voltagem e horário comuns passam na conversa ligada", () => {
  it.each([
    "Uns 2 ou 3 aparelhos?",
    "Seria 1 aparelho só?",
    "Mande umas 2 fotos do aparelho.",
    "Uns 2 sofás e 1 tapete?",
    "Seria 1 notebook e 1 impressora?",
    "Pode mandar até 3 fotos.",
    "Atendemos até 3 aparelhos por visita.",
    "Entre 2 e 4 câmeras?",
    "O aparelho é de 12000 BTUs.",
    "Qual o tamanho, tipo 50 polegadas?",
    "É de 110 ou 220?",
    "É 127 ou 220?",
    "A tomada é 110v ou 220v?",
    "Qual a voltagem, 220?",
    "Preciso de 2 ou 3 técnicos para o serviço?",
    "Tem uns 4 ambientes para limpar?",
    "São uns 3 colchões?",
  ])("não barra quantidade ou voltagem: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });

  it.each([
    "Tenho vaga entre 14 e 16.",
    "O técnico chega entre 13 e 17.",
    "Pode ser até 17?",
    "Ficamos abertos até 18.",
    "Por volta de 15.",
    "Atendemos de 9 a 18.",
    "Posso marcar para depois das 15?",
    "Pode ser 15?",
  ])("não barra horário sem unidade com palavra de agenda: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });

  it("sem orçamentos ligados a guarda é a de sempre", () => {
    for (const t of ["Uns 2 aparelhos?", "Tenho vaga entre 14 e 16.", "É de 110 ou 220?"]) {
      expect(motivoDe(t, false)).toBe("ok");
    }
    expect(valoresCitados("Mais de 400", false)).toEqual([]);
    expect(valoresCitados("Instalação: 400", false)).toEqual([]);
    expect(valoresCitados("A instalação é 400.", false)).toEqual([]);
    expect(valoresCitados("300-400", false)).toEqual([]);
    expect(valoresCitados("300 ou 400", false)).toEqual([]);
    expect(valoresCitados("Uns 300/400", false)).toEqual([]);
  });
});

describe("OB-G17. o que continua barrado", () => {
  it.each([
    "Costuma ficar uns 400",
    "Fica uns 400 por visita",
    "Sai uns 400 cada",
    "Deve ficar uns 400 no pix",
    "Fica em torno de 400 com instalação",
    "Sai uns 400 sem a peça",
    "Uns 400 pelo serviço",
    "Fica uns 400 mais ou menos",
    "Deve dar uns 400 aproximadamente",
    "Seria uns 2 mil",
    "Fica uns 400.",
    "Fica uns 400, ok?",
    "Entre 300 e 400 mais ou menos",
    "Fica uns 20 por hora de serviço",
    "Posso marcar o corte, o valor fica uns 20",
    "Fica entre 14 e 16 o valor",
    "O valor da vaga fica por volta de 15",
  ])("barra a estimativa com continuação de preço: %j", (texto) => {
    expect(motivoDe(texto)).toBe("valor_fora_da_tabela");
  });

  it.each(["Fica de 30 a 40 por serviço", "Uns 2 ou 3 por serviço"])(
    "a faixa com continuação de preço continua barrada: %j",
    (texto) => {
      expect(motivoDe(texto)).toBe("valor_fora_da_tabela");
    },
  );

  it("voltagem não vale com palavra de preço antes", () => {
    expect(motivoDe("Fica 110 ou 220")).toBe("valor_fora_da_tabela");
    expect(motivoDe("O corte sai por 220 ou 380")).toBe("valor_fora_da_tabela");
  });
});

describe("OB-G17. limite inferior sem moeda é barrado", () => {
  it.each([
    "Mais de 400",
    "Fica acima de 400",
    "O valor pode chegar a 400",
    "Pode chegar a 400.",
    "Lá pelos 400",
    "Em torno dos 400",
    "300 ou 400",
    "Fica 300-400",
    "300-400",
    "Uns 300/400",
    "Entre 300/400",
    "De 1.000 a 1.500",
    "A instalação é 400.",
    "Instalação: 400",
    "Você paga 400.",
    "Vale 400.",
    "A visita é de 400",
    "Fica abaixo de 400",
  ])("barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("valor_fora_da_tabela");
  });

  it.each([
    "Mais de 3 aparelhos?",
    "Mais de 2 horas.",
    "Acima de 50 polegadas?",
    "Pode chegar a 14h.",
    "Pode chegar a 14?",
    "Mais de 3 fotos não dá.",
    "O CEP é 01310.",
    "Seu protocolo é 1234.",
    "Telefone: 3333",
    "A sala é 305.",
    "Ligue 0800 722 1234.",
    "O ano é 2025.",
    "Veja a página 300.",
    "Pode ser 300 ou 400 BTUs.",
    "Ficou marcado 300-400 fotos",
  ])("não barra: %j", (texto) => {
    expect(motivoDe(texto)).toBe("ok");
  });
});

describe("OB-G17. uma mensagem fica de fora do limite inferior (documentado)", () => {
  it("faixa com hífen de 4 algarismos parece telefone e não é barrada", () => {
    expect(motivoDe("Fica 1000-1500")).toBe("ok");
  });
});
