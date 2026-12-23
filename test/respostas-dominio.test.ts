import { describe, expect, it } from "vitest";
import {
  formatarRespostas,
  lerPerguntaDaResposta,
  lerTextoDaResposta,
  perguntaNormalizada,
  RESPOSTA_PERGUNTA_MAX,
  RESPOSTA_TEXTO_MAX,
  RESPOSTAS_TOTAL_MAX,
  tamanhoDasRespostas,
  temContato,
  textoParaCliente,
  textoTemValor,
} from "../src/dominio/respostas.ts";

/**
 * Regras puras das respostas guardadas (PR A, etapa 1): a leitura de pergunta e texto, o formato que
 * a secretária lê, o contato recusado, a pergunta normalizada e o valor escrito no texto.
 */

describe("RS-D1 limites", () => {
  it("o total é 4.000 letras e a pergunta e o texto têm 200 e 600", () => {
    expect(RESPOSTAS_TOTAL_MAX).toBe(4000);
    expect(RESPOSTA_PERGUNTA_MAX).toBe(200);
    expect(RESPOSTA_TEXTO_MAX).toBe(600);
  });
});

describe("RS-D2 lerPerguntaDaResposta: uma linha, de 1 a 200 letras, sem espaço nas pontas", () => {
  it("aceita e tira os espaços das pontas", () => {
    expect(lerPerguntaDaResposta("Tem estacionamento?")).toBe("Tem estacionamento?");
    expect(lerPerguntaDaResposta("  Aceita cartão?  ")).toBe("Aceita cartão?");
  });

  it("aceita exatamente 200 letras e recusa 201", () => {
    expect(lerPerguntaDaResposta("p".repeat(200))).toBe("p".repeat(200));
    expect(lerPerguntaDaResposta("p".repeat(201))).toBeNull();
  });

  it.each([
    ["vazia", ""],
    ["só espaços", "   "],
    ["com quebra de linha", "Tem\nestacionamento?"],
    ["com retorno de carro", "Tem\restacionamento?"],
    ["com caractere de controle", "Tem\u0007estacionamento?"],
    ["não é texto", 42],
    ["nula", null],
  ])("recusa a pergunta %s", (_rotulo, valor) => {
    expect(lerPerguntaDaResposta(valor)).toBeNull();
  });
});

describe("RS-D3 lerTextoDaResposta: quebra de linha aceita e normalizada, até 600 letras", () => {
  it("troca \\r\\n e \\r por \\n", () => {
    expect(lerTextoDaResposta("linha um\r\nlinha dois\rlinha três")).toBe(
      "linha um\nlinha dois\nlinha três",
    );
  });

  it("aceita exatamente 600 letras e recusa 601", () => {
    expect(lerTextoDaResposta("t".repeat(600))).toBe("t".repeat(600));
    expect(lerTextoDaResposta("t".repeat(601))).toBeNull();
  });

  // Acerto 5 (etapa 3b): um emoji é uma letra. `lerTextoObrigatorio` conta unidades UTF-16 (2 por
  // emoji); a leitura de texto e de pergunta conta pontos de código, como o banco.
  it("600 emojis passam e 601 não (texto); 200 emojis passam e 201 não (pergunta)", () => {
    expect(lerTextoDaResposta("😀".repeat(600))).toBe("😀".repeat(600));
    expect(lerTextoDaResposta("😀".repeat(601))).toBeNull();
    expect(lerPerguntaDaResposta("😀".repeat(200))).toBe("😀".repeat(200));
    expect(lerPerguntaDaResposta("😀".repeat(201))).toBeNull();
  });

  it.each([
    ["vazio", ""],
    ["só espaços e quebras", "  \n  "],
    ["com caractere de controle", "ok\u0001"],
    ["não é texto", ["x"]],
  ])("recusa o texto %s", (_rotulo, valor) => {
    expect(lerTextoDaResposta(valor)).toBeNull();
  });
});

describe("RS-D4 formatarRespostas e o tamanho que o banco conta", () => {
  it("lista vazia dá texto vazio e tamanho zero", () => {
    expect(formatarRespostas([])).toBe("");
    expect(tamanhoDasRespostas([])).toBe(0);
  });

  it("cada resposta vira duas linhas, com o formato fixo", () => {
    expect(formatarRespostas([{ pergunta: "Tem estacionamento?", texto: "Sim." }])).toBe(
      "- Pergunta: Tem estacionamento?\n  Resposta: Sim.\n",
    );
    expect(
      formatarRespostas([
        { pergunta: "P1", texto: "T1" },
        { pergunta: "P2", texto: "T2" },
      ]),
    ).toBe("- Pergunta: P1\n  Resposta: T1\n- Pergunta: P2\n  Resposta: T2\n");
  });

  it("uma resposta de pergunta 200 e texto 600 ocupa 826 letras (cabeçalho e quebras: 26)", () => {
    expect(tamanhoDasRespostas([{ pergunta: "p".repeat(200), texto: "t".repeat(600) }])).toBe(826);
  });

  it("conta pontos de código, não unidades de código: emoji de dois pontos conta como dois", () => {
    const texto = "👍🏽";
    expect(tamanhoDasRespostas([{ pergunta: "P", texto }])).toBe(
      [...formatarRespostas([{ pergunta: "P", texto }])].length,
    );
    expect(tamanhoDasRespostas([{ pergunta: "P", texto }])).toBe(
      "- Pergunta: P\n  Resposta: ".length + [...texto].length + 1,
    );
  });
});

describe("RS-D5 textoParaCliente", () => {
  it("a frase de quem pergunta: a pergunta entre aspas e a resposta depois", () => {
    expect(textoParaCliente("Tem estacionamento?", "Temos, na rua de trás.")).toBe(
      'Sobre a sua pergunta "Tem estacionamento?": Temos, na rua de trás.',
    );
  });
});

describe("RS-D6 perguntaNormalizada: sem acento, minúscula, pontuação vira espaço", () => {
  it.each([
    ["Tem estacionamento?", "tem estacionamento"],
    ["Tem ESTACIONAMENTO??", "tem estacionamento"],
    ["Até às 18h", "ate as 18h"],
    ["  oi   tudo  ", "oi tudo"],
    ["Aceita cartão/PIX", "aceita cartao pix"],
    ["", ""],
  ])("%j vira %j", (entrada, esperado) => {
    expect(perguntaNormalizada(entrada)).toBe(esperado);
  });
});

describe("RS-D7 temContato: e-mail e 8 ou mais algarismos com separadores", () => {
  it.each([
    "(11) 98765-4321",
    "+55 (11) 98765-4321",
    "CPF 123.456.789-09",
    "CNPJ 12.345.678/0001-95",
    "fulano@exemplo.com",
    "98765-4321 98765-4322",
    "12345678",
  ])("recusa como contato: %s", (texto) => {
    expect(temContato(texto)).toBe(true);
  });

  it.each([
    "1234567",
    "Temos 10 vagas.",
    "entre 20 e 30 minutos",
    "Estamos aqui desde 1998.",
    "Atendemos das 8:00 às 18:00.",
    "das 8h às 18h",
    "fulano@exemplo",
  ])("deixa passar: %s", (texto) => {
    expect(temContato(texto)).toBe(false);
  });
});

describe("RS-D7b temContato com traço que não é o hífen comum e algarismo de largura total (achado 6)", () => {
  it.each([
    "(11) 98765\u20114321", // hífen que não quebra (U+2011)
    "(11) 98765\u20134321", // travessão (U+2013)
    "(11) 98765\u22124321", // sinal de menos (U+2212)
    "\uff0811\uff09 98765\uff0d4321", // parênteses e hífen de largura total
    "(11) \uff19\uff18\uff17\uff16\uff15-4321", // algarismos de largura total
  ])("recusa como contato: %j", (texto) => {
    expect(temContato(texto)).toBe(true);
  });

  it.each(["Temos \uff11\uff10 vagas.", "Rua das Flores, 200", "das 8h \u2013 18h"])(
    "continua deixando passar: %j",
    (texto) => {
      expect(temContato(texto)).toBe(false);
    },
  );
});

describe("RS-D8 textoTemValor (movida de modo-dono/mudancas-conversa.ts, sem mudança)", () => {
  it.each([
    ["Custa R$ 30", true],
    ["Sai por 50 reais", true],
    ["Desconto de 10%", true],
    ["Fica por 50,00", true],
    ["Fica na Rua X, 123", false],
    ["Temos 10 vagas.", false],
  ])("%j -> %s", (texto, esperado) => {
    expect(textoTemValor(texto)).toBe(esperado);
  });
});
