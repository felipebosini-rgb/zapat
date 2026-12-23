import { describe, expect, it } from "vitest";
import {
  type ConteudoLigada,
  faltasDoMinimo,
  ITENS_DO_MINIMO,
  lerConteudoLigada,
  linhaDoServico,
  type Minimo,
  minimoCompleto,
  SERVICOS_NO_AVISO_MAX,
  TEXTO_LIGADA,
  TEXTO_OK_LIGADA,
  textoDasConversasAbertas,
  textoDasFaltas,
} from "../src/dominio/ligar-secretaria.ts";

/** Domínio puro da ligação da secretária (fatia 2.1c-2, PR A): o mínimo, as faltas e o conteúdo do aviso. */

const TUDO: Minimo = { nome: true, servico: true, horario: true, profissional: true };
const NADA: Minimo = { nome: false, servico: false, horario: false, profissional: false };

const conteudoBase = (): ConteudoLigada => ({
  autorNome: "Ju",
  servicos: [{ nome: "Corte", tipoPreco: "fixo", precoCentavos: 5000, descontoMaximoPct: null }],
  totalServicos: 1,
  descontoMaximoPct: 0,
});

describe("minimoCompleto e faltasDoMinimo", () => {
  it("só fecha com os quatro itens prontos", () => {
    expect(minimoCompleto(TUDO)).toBe(true);
    expect(minimoCompleto(NADA)).toBe(false);
    for (const chave of ["nome", "servico", "horario", "profissional"] as const) {
      expect(minimoCompleto({ ...TUDO, [chave]: false }), `falta só ${chave}`).toBe(false);
    }
  });

  it("lista as faltas na ordem nome, servico, horario, profissional", () => {
    expect(faltasDoMinimo(TUDO)).toEqual([]);
    expect(faltasDoMinimo(NADA)).toEqual(["nome", "servico", "horario", "profissional"]);
    expect(
      faltasDoMinimo({ nome: true, servico: false, horario: true, profissional: false }),
    ).toEqual(["servico", "profissional"]);
  });

  it("os quatro itens têm rótulo, frase de falta e link do painel", () => {
    expect(ITENS_DO_MINIMO.map((i) => i.chave)).toEqual([
      "nome",
      "servico",
      "horario",
      "profissional",
    ]);
    expect(ITENS_DO_MINIMO.map((i) => i.href)).toEqual([
      "/painel/secretaria#configuracao",
      "/painel/servicos",
      "/painel/horarios",
      "/painel/profissionais",
    ]);
    expect(ITENS_DO_MINIMO[3]?.rotulo).toBe("Um profissional que faça um serviço ativo");
    expect(ITENS_DO_MINIMO[3]?.falta).toBe("um profissional que faça um serviço ativo");
  });
});

describe("textoDasFaltas", () => {
  it("sem faltas: texto vazio", () => {
    expect(textoDasFaltas(TUDO)).toBe("");
  });

  it("uma falta: 'falta um serviço ativo'", () => {
    expect(textoDasFaltas({ ...TUDO, servico: false })).toBe("falta um serviço ativo");
  });

  it("duas faltas: ligadas por 'e'", () => {
    expect(textoDasFaltas({ ...TUDO, servico: false, horario: false })).toBe(
      "falta um serviço ativo e um horário de funcionamento",
    );
  });

  it("três faltas: vírgula e 'e' no fim", () => {
    expect(textoDasFaltas({ ...TUDO, nome: false, servico: false, horario: false })).toBe(
      "falta o nome da atendente, um serviço ativo e um horário de funcionamento",
    );
  });

  it("quatro faltas: a lista inteira", () => {
    expect(textoDasFaltas(NADA)).toBe(
      "falta o nome da atendente, um serviço ativo, um horário de funcionamento e um profissional que faça um serviço ativo",
    );
  });
});

describe("linhaDoServico", () => {
  it("preço fixo: 'Corte: R$ 50,00'", () => {
    expect(
      linhaDoServico({
        nome: "Corte",
        tipoPreco: "fixo",
        precoCentavos: 5000,
        descontoMaximoPct: null,
      }),
    ).toBe("Corte: R$ 50,00");
  });

  it("a partir de, com desconto próprio", () => {
    expect(
      linhaDoServico({
        nome: "Barba",
        tipoPreco: "a_partir_de",
        precoCentavos: 3500,
        descontoMaximoPct: 10,
      }),
    ).toBe("Barba: a partir de R$ 35,00, desconto de até 10%");
  });

  it("sob orçamento: nenhum valor aparece, mesmo com preço guardado", () => {
    const linha = linhaDoServico({
      nome: "Pintura",
      tipoPreco: "sob_orcamento",
      precoCentavos: 123456,
      descontoMaximoPct: null,
    });
    expect(linha).toBe("Pintura: sob orçamento");
    expect(linha).not.toContain("1.234,56");
    expect(linha).not.toContain("R$");
  });

  it("sob orçamento com desconto próprio ainda diz o desconto, sem valor", () => {
    expect(
      linhaDoServico({
        nome: "Pintura",
        tipoPreco: "sob_orcamento",
        precoCentavos: 123456,
        descontoMaximoPct: 5,
      }),
    ).toBe("Pintura: sob orçamento, desconto de até 5%");
  });

  it("desconto próprio igual a zero ainda entra na linha (só nulo não entra)", () => {
    expect(
      linhaDoServico({
        nome: "Corte",
        tipoPreco: "fixo",
        precoCentavos: 5000,
        descontoMaximoPct: 0,
      }),
    ).toBe("Corte: R$ 50,00, desconto de até 0%");
  });
});

describe("lerConteudoLigada", () => {
  it("aceita o conteúdo que o banco grava", () => {
    expect(lerConteudoLigada(conteudoBase())).toEqual(conteudoBase());
  });

  it("recusa o que não é objeto: nulo, lista, texto", () => {
    expect(lerConteudoLigada(null)).toBeNull();
    expect(lerConteudoLigada([])).toBeNull();
    expect(lerConteudoLigada("x")).toBeNull();
  });

  it("recusa campo a mais (objeto estrito)", () => {
    expect(lerConteudoLigada({ ...conteudoBase(), extra: 1 })).toBeNull();
  });

  it("preço inteiro de 0 a 100.000.000 centavos", () => {
    const com = (preco: unknown) => ({
      ...conteudoBase(),
      servicos: [{ ...conteudoBase().servicos[0], precoCentavos: preco }],
    });
    expect(lerConteudoLigada(com(0))).not.toBeNull();
    expect(lerConteudoLigada(com(100_000_000))).not.toBeNull();
    expect(lerConteudoLigada(com(-1))).toBeNull();
    expect(lerConteudoLigada(com(100_000_001))).toBeNull();
    expect(lerConteudoLigada(com(12.5))).toBeNull();
  });

  it("percentual inteiro de 0 a 100, no geral e no serviço", () => {
    expect(lerConteudoLigada({ ...conteudoBase(), descontoMaximoPct: 100 })).not.toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), descontoMaximoPct: 101 })).toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), descontoMaximoPct: -1 })).toBeNull();
    const servico = { ...conteudoBase().servicos[0], descontoMaximoPct: 101 };
    expect(lerConteudoLigada({ ...conteudoBase(), servicos: [servico] })).toBeNull();
  });

  it("até 100 serviços na lista; o 101º é recusado", () => {
    const servico = conteudoBase().servicos[0];
    const lista = (n: number) => Array.from({ length: n }, () => ({ ...servico }));
    const ok = { ...conteudoBase(), servicos: lista(SERVICOS_NO_AVISO_MAX), totalServicos: 100 };
    expect(lerConteudoLigada(ok)).not.toBeNull();
    const demais = { ...conteudoBase(), servicos: lista(101), totalServicos: 101 };
    expect(lerConteudoLigada(demais)).toBeNull();
  });

  it("totalServicos é inteiro e não menor que a lista", () => {
    expect(lerConteudoLigada({ ...conteudoBase(), totalServicos: 0 })).toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), totalServicos: 1.5 })).toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), totalServicos: 5 })).not.toBeNull();
  });

  it("autor de 1 a 200 caracteres", () => {
    expect(lerConteudoLigada({ ...conteudoBase(), autorNome: "" })).toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), autorNome: "a".repeat(200) })).not.toBeNull();
    expect(lerConteudoLigada({ ...conteudoBase(), autorNome: "a".repeat(201) })).toBeNull();
  });

  it("tipo de preço só dos três valores conhecidos", () => {
    const com = (tipo: string) => ({
      ...conteudoBase(),
      servicos: [{ ...conteudoBase().servicos[0], tipoPreco: tipo }],
    });
    expect(lerConteudoLigada(com("fixo"))).not.toBeNull();
    expect(lerConteudoLigada(com("gratis"))).toBeNull();
  });
});

describe("conteúdo do aviso: valor que o dono decide e pago na reserva (revisão 1, R19)", () => {
  it("C1c: aviso antigo, sem a chave limiteDonoCentavos, continua legível (e sem o campo)", () => {
    const lido = lerConteudoLigada(conteudoBase());
    expect(lido).not.toBeNull();
    expect(lido).not.toHaveProperty("limiteDonoCentavos");
  });

  it("C1d: limiteDonoCentavos é inteiro de 0 a 100.000.000, ou nulo (sem limite); o resto é ilegível", () => {
    const com = (limite: unknown) => ({ ...conteudoBase(), limiteDonoCentavos: limite });
    expect(lerConteudoLigada(com(null))?.limiteDonoCentavos).toBeNull();
    expect(lerConteudoLigada(com(0))?.limiteDonoCentavos).toBe(0);
    expect(lerConteudoLigada(com(100_000_000))?.limiteDonoCentavos).toBe(100_000_000);
    expect(lerConteudoLigada(com(99_900))?.limiteDonoCentavos).toBe(99_900);
    expect(lerConteudoLigada(com(-1))).toBeNull();
    expect(lerConteudoLigada(com(1.5))).toBeNull();
    expect(lerConteudoLigada(com(100_000_001))).toBeNull();
  });

  it("C1e: cobrarOnline só aceita true; false é ilegível (o campo só existe quando cobra)", () => {
    const com = (valor: unknown) => ({
      ...conteudoBase(),
      servicos: [{ ...conteudoBase().servicos[0], cobrarOnline: valor }],
    });
    expect(lerConteudoLigada(com(true))).not.toBeNull();
    expect(lerConteudoLigada(com(false))).toBeNull();
  });

  it("C1e: a linha do serviço que cobra na reserva termina em ', pago na reserva'", () => {
    const base = { nome: "Corte", tipoPreco: "fixo" as const, precoCentavos: 5000 };
    expect(linhaDoServico({ ...base, descontoMaximoPct: null, cobrarOnline: true })).toBe(
      "Corte: R$ 50,00, pago na reserva",
    );
    expect(linhaDoServico({ ...base, descontoMaximoPct: 10, cobrarOnline: true })).toBe(
      "Corte: R$ 50,00, desconto de até 10%, pago na reserva",
    );
    expect(linhaDoServico({ ...base, descontoMaximoPct: null })).toBe("Corte: R$ 50,00");
  });
});

describe("textoDasConversasAbertas", () => {
  it("zero, um e mais de um", () => {
    expect(textoDasConversasAbertas(0)).toBe("Nenhuma conversa de cliente está aberta agora.");
    expect(textoDasConversasAbertas(1)).toBe("1 conversa de cliente está aberta agora.");
    expect(textoDasConversasAbertas(2)).toBe("2 conversas de clientes estão abertas agora.");
  });
});

describe("textos das telas (S2: a WhatsApp ainda não está ligada ao sistema)", () => {
  it("a ligada não promete resposta antes de o WhatsApp estar conectado", () => {
    expect(TEXTO_LIGADA.explica).toBe(
      "Ela responde os clientes no WhatsApp da empresa assim que ele estiver conectado.",
    );
    expect(TEXTO_OK_LIGADA).toBe("Secretária ligada.");
  });
});
