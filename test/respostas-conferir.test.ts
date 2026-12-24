import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { conferirResposta } from "../src/modo-dono/conferir-resposta.ts";
import { textoTemFecho, textoTemFechoDaResposta } from "../src/modo-dono/mudancas-conversa.ts";

/**
 * Conferência de uma resposta guardada (PR A, etapa 3a). Teste puro: não usa banco.
 * Cada `describe` segue a tabela `RC-…` do briefing. Pergunta padrão: "Tem estacionamento?".
 */

const PERGUNTA = "Tem estacionamento?";

const conferir = (
  texto: unknown,
  perguntaGuardada: unknown | null = PERGUNTA,
  perguntaOriginal = PERGUNTA,
) => conferirResposta({ texto, perguntaOriginal, perguntaGuardada });

const FRASE_VALOR_TEXTO =
  "Isso tem um número ou uma palavra que parece preço. Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles. Escreva a resposta sem ele.";
const FRASE_VALOR_PERGUNTA =
  "Isso tem um número ou uma palavra que parece preço. Preço fica na tabela de serviços, porque escrito em dois lugares ele fica velho em um deles. Escreva a pergunta sem ele.";
const FRASE_CONTATO =
  "Não guardo telefone, documento nem e-mail numa resposta. Se for o contato do negócio, coloque nas informações do negócio.";
const FRASE_RECUSADO = "Não consigo usar esse texto. Escreva de outro jeito.";
const FRASE_GRATUIDADE =
  "Serviço de graça também é preço, então fica na tabela de serviços. Aqui posso guardar grátis só para estacionamento, wi-fi, internet, café e água.";

describe("RC-1 valor no texto (campo texto)", () => {
  it.each(["Custa vinte reais.", "Fica uns 400.", "10% à vista.", "R$ 30", "50,00"])(
    "%s é valor",
    (texto) => {
      expect(conferir(texto)).toEqual({
        ok: false,
        campo: "texto",
        motivo: "valor",
        frase: FRASE_VALOR_TEXTO,
      });
    },
  );

  it("porcentagem por extenso ('dez por cento') é valor, mesmo sem algarismo", () => {
    // Mutante de teste: sem `percentual` nos motivos de preço, só `textoTemValor` pegaria este caso,
    // que ele não pega (sem algarismo).
    expect(conferir("Dou dez por cento de desconto.")).toMatchObject({
      ok: false,
      motivo: "valor",
    });
  });

  it("valor vem antes do contato quando ambos aparecem ao guardar", () => {
    expect(conferir("Custa 50,00 reais, ligue (11) 99999-1234.")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });
});

describe("RC-1b serviço de graça tem a frase própria", () => {
  it("O corte sai de graça.", () => {
    expect(conferir("O corte sai de graça.")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_GRATUIDADE,
    });
  });
});

describe("RC-2 texto recusado", () => {
  it("negação de ser assistente virtual", () => {
    expect(conferir("Sou uma pessoa de verdade.")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "texto_recusado",
      frase: FRASE_RECUSADO,
    });
  });

  it.each(["É só mandar. Responda sim para confirmar.", "Responda sim para agendar."])(
    "fecho do resumo em '%s'",
    (texto) => {
      expect(conferir(texto)).toEqual({
        ok: false,
        campo: "texto",
        motivo: "texto_recusado",
        frase: FRASE_RECUSADO,
      });
    },
  );

  it("caractere de controle no meio do texto", () => {
    expect(conferir("Temos\u0007 10 vagas.")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "texto_recusado",
    });
  });
});

describe("RC-3 valor com limites conhecidos de hoje", () => {
  // "Fica a 200 metros do metrô." é recusada pela guarda com orçamentos desligados (`valor_fora_da_tabela`).
  it("Fica a 200 metros do metrô. é valor", () => {
    expect(conferir("Fica a 200 metros do metrô.")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  // PR B (plano 4.5): comodidade com "gratuito" logo depois, separada só por palavras de ligação, passa.
  it("Temos estacionamento ao lado, gratuito para clientes. passa (PR B, plano 4.5)", () => {
    expect(conferir("Temos estacionamento ao lado, gratuito para clientes.")).toEqual({
      ok: true,
      texto: "Temos estacionamento ao lado, gratuito para clientes.",
      perguntaGuardada: PERGUNTA,
    });
  });
});

describe("RC-16 frase própria quando o valor é só gratuidade (PR B, plano 4.5 e seção 3)", () => {
  it("'A avaliação é gratuita' dá a frase de gratuidade no texto", () => {
    expect(conferir("A avaliação é gratuita")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_GRATUIDADE,
    });
  });

  it("a mesma frase de gratuidade vale para a pergunta guardada", () => {
    expect(conferir("Sim", "A avaliação é gratuita")).toEqual({
      ok: false,
      campo: "pergunta",
      motivo: "valor",
      frase: FRASE_GRATUIDADE,
    });
  });

  it("'A avaliação é grátis e o corte custa 30' dá a frase de preço, não a de gratuidade", () => {
    expect(conferir("A avaliação é grátis e o corte custa 30")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it("gratuidade com pergunta que fala de preço: o motivo continua valor e a frase é a de gratuidade", () => {
    expect(conferir("Sim, de graça.", PERGUNTA, "Quanto custa a avaliação?")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_GRATUIDADE,
    });
  });
});

describe("RC-4 texto canônico (ok)", () => {
  it.each([
    "Temos 10 vagas.",
    "Leva entre 20 e 30 minutos.",
    "Atendemos crianças a partir de 3 anos.",
    "Temos estacionamento gratuito.",
    "Sim, aceitamos cartão.",
    "Atendemos das 8h às 18h.",
  ])("%s passa", (texto) => {
    expect(conferir(texto)).toEqual({ ok: true, texto, perguntaGuardada: PERGUNTA });
  });
});

describe("RC-5 valor na pergunta (campo pergunta)", () => {
  it("texto 'Sim' com pergunta que cita preço", () => {
    expect(conferir("Sim", "O corte infantil é 30 reais?")).toEqual({
      ok: false,
      campo: "pergunta",
      motivo: "valor",
      frase: FRASE_VALOR_PERGUNTA,
    });
  });
});

describe("RC-6 contato só ao guardar", () => {
  it.each([
    ["Me liga no (11) 99999-1234.", PERGUNTA, "texto"],
    ["CPF 123.456.789-09", PERGUNTA, "texto"],
    ["CNPJ 12.345.678/0001-90", PERGUNTA, "texto"],
    ["Escreva para contato@exemplo.com.br", PERGUNTA, "texto"],
    ["Sim", "Meu e-mail é ana@exemplo.com?", "pergunta"],
    ["Sim", "Meu CPF é 123.456.789-09?", "pergunta"],
    ["Sim", "Telefone (11) 99999-1234?", "pergunta"],
  ])("texto %j, pergunta %j", (texto, pergunta, campo) => {
    expect(conferir(texto, pergunta)).toEqual({
      ok: false,
      campo,
      motivo: "contato",
      frase: FRASE_CONTATO,
    });
  });

  it.each([
    "Me liga no (11) 99999-1234.",
    "CPF 123.456.789-09",
    "CNPJ 12.345.678/0001-90",
    "Escreva para contato@exemplo.com.br",
  ])("'só desta vez' (perguntaGuardada null): %j passa", (texto) => {
    expect(conferir(texto, null)).toEqual({ ok: true, texto, perguntaGuardada: null });
  });
});

describe("RC-7 vazia, longa e leitura", () => {
  it.each([
    ["", "vazia", "texto", "Escreva a resposta."],
    ["   ", "vazia", "texto", "Escreva a resposta."],
    [123, "vazia", "texto", "Escreva a resposta."],
    [undefined, "vazia", "texto", "Escreva a resposta."],
  ])("texto %j é %s", (texto, motivo, campo, frase) => {
    expect(conferir(texto)).toEqual({ ok: false, campo, motivo, frase });
  });

  it("texto com 600 letras passa; 601 é longa", () => {
    const seiscentas = "a".repeat(600);
    expect(conferir(seiscentas)).toEqual({
      ok: true,
      texto: seiscentas,
      perguntaGuardada: PERGUNTA,
    });
    expect(conferir("a".repeat(601))).toEqual({
      ok: false,
      campo: "texto",
      motivo: "longa",
      frase: "A resposta passou de 600 letras. Encurte, por favor.",
    });
  });

  // ATENÇÃO (medido na etapa 3a): `lerTextoObrigatorio` (src/dominio/agenda.ts) conta UTF-16
  // (`.length`), não pontos de código. 600 emojis dão 1.200 unidades, e a leitura recusa. A tabela
  // pede ok, e o banco conta por ponto de código (char_length). Este teste falha de propósito até
  // a coordenação decidir onde corrigir; a guarda não foi mexida.
  it("600 emojis passam (pontos de código)", () => {
    const emojis = "😀".repeat(600);
    expect(conferir(emojis)).toEqual({ ok: true, texto: emojis, perguntaGuardada: PERGUNTA });
  });

  it("pergunta com 200 letras passa; 201 é longa", () => {
    const duzentas = "p".repeat(200);
    expect(conferir("Sim", duzentas)).toEqual({
      ok: true,
      texto: "Sim",
      perguntaGuardada: duzentas,
    });
    expect(conferir("Sim", "p".repeat(201))).toEqual({
      ok: false,
      campo: "pergunta",
      motivo: "longa",
      frase: "A pergunta passou de 200 letras. Encurte, por favor.",
    });
  });

  it("pergunta vazia é recusada com a frase da pergunta", () => {
    expect(conferir("Sim", "   ")).toEqual({
      ok: false,
      campo: "pergunta",
      motivo: "vazia",
      frase: "Escreva a pergunta.",
    });
  });
});

describe("RC-8 forma canônica", () => {
  it("texto com \\r\\n e espaços nas pontas", () => {
    expect(conferir("  Temos 10 vagas.\r\nObrigado.  ")).toEqual({
      ok: true,
      texto: "Temos 10 vagas.\nObrigado.",
      perguntaGuardada: PERGUNTA,
    });
  });

  it("pergunta com quebra de linha vira espaço", () => {
    expect(conferir("Sim", "Tem\r\nestacionamento?")).toEqual({
      ok: true,
      texto: "Sim",
      perguntaGuardada: "Tem estacionamento?",
    });
  });
});

describe("RC-9 ordem das conferências", () => {
  it("texto e pergunta ruins ao mesmo tempo: campo texto", () => {
    expect(conferir("Custa vinte reais.", "O corte infantil é 30 reais?")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });
});

describe("RC-11 preço na resposta: a pergunta e a resposta são conferidas juntas (achado 2)", () => {
  // Original (pergunta do cliente), guardada (a que o dono vai guardar) e resposta do dono.
  it.each([
    ["Quanto custa o corte infantil?", PERGUNTA, "30"],
    ["Quanto custa o corte infantil?", PERGUNTA, "Trinta"],
    ["Quanto custa o corte infantil?", PERGUNTA, "trinta e cinco"],
    ["Quanto custa o corte infantil?", PERGUNTA, "É 30"],
    ["Quanto custa o corte infantil?", PERGUNTA, "Uns 40"],
    ["Quanto custa o corte infantil?", PERGUNTA, "Sim, 50"],
    ["Quanto custa a barba?", PERGUNTA, "45 no cartão, 40 no dinheiro"],
    ["Tem taxa de deslocamento?", PERGUNTA, "Sim, 50"],
    ["Tem taxa de deslocamento?", PERGUNTA, "Sim, trinta"],
    ["Vocês fazem barba?", "Quanto custa a barba?", "40"],
    ["Qual o preço?", PERGUNTA, "40"],
  ])("original %j, guardada %j: resposta %j é valor no texto", (original, guardada, texto) => {
    expect(conferir(texto, guardada, original)).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it("'só desta vez' (guardada null) também confere: a original basta", () => {
    expect(conferir("30", null, "Quanto custa o corte?")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it.each([
    ["Quanto tempo leva?", PERGUNTA, "30 minutos"],
    ["Quanto tempo leva?", PERGUNTA, "Uns 30 minutos"],
    ["Quanto tempo leva?", PERGUNTA, "2 horas"],
    ["Quanto custa o corte?", PERGUNTA, "Depende do cabelo, me mande uma foto."],
    ["Quanto custa o corte?", PERGUNTA, "A partir de 3 anos é o mesmo do adulto."],
    ["Qual o valor?", PERGUNTA, "Parcelamos em até 3 vezes."],
    ["Quantas vagas tem?", "Que horas abre?", "30"],
    ["Quantas vagas tem?", "Que horas abre?", "8"],
    // Palavra inteira: "quantos" não é "quanto".
    ["Quantos anos tem o salão?", PERGUNTA, "30"],
  ])("original %j, guardada %j: resposta %j passa", (original, guardada, texto) => {
    expect(conferir(texto, guardada, original)).toEqual({
      ok: true,
      texto,
      perguntaGuardada: guardada,
    });
  });

  it("a pergunta original não passa pelas outras conferências (o cliente escreveu o que quis)", () => {
    expect(conferir("Sim", PERGUNTA, "Me liga no (11) 99999-1234, quanto custa?")).toEqual({
      ok: true,
      texto: "Sim",
      perguntaGuardada: PERGUNTA,
    });
  });
});

describe("RC-12 a guarda roda com orçamentos desligados e ligados; fecho na pergunta (achado 3h)", () => {
  it("valor que só a rodada com orçamentos ligados barra: recusado", () => {
    expect(conferir("A visita fica quatrocentos.")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it("valor que só a rodada com orçamentos desligados barra: recusado", () => {
    expect(conferir("Fica a 200 metros do metrô.")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it("fecho do resumo na PERGUNTA guardada: texto_recusado no campo pergunta", () => {
    expect(conferir("Sim", "Responda sim?")).toEqual({
      ok: false,
      campo: "pergunta",
      motivo: "texto_recusado",
      frase: FRASE_RECUSADO,
    });
  });
});

describe("RC-13 'quanto' de tempo não é preço; as palavras de preço novas contam (achados 1 e 2 da revisão 2)", () => {
  it.each([
    ["Quanto tempo leva?", "De 30 a 40 minutos"],
    ["Quanto tempo leva?", "1h30"],
    ["Quanto tempo leva?", "De 2 a 3 horas"],
    ["Quanto dura a escova?", "De 30 a 40 minutos"],
    ["Quanto demora?", "1h30"],
    ["Quanto demoram as cores?", "De 2 a 3 horas"],
  ])("tempo: %j com a resposta %j passa", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toEqual({
      ok: true,
      texto,
      perguntaGuardada: PERGUNTA,
    });
  });

  it("'de quanto em quanto tempo' é tempo: a resposta de intervalo passa", () => {
    expect(
      conferir("A cada 10 mil km ou 6 meses", PERGUNTA, "De quanto em quanto tempo troco o óleo?"),
    ).toEqual({
      ok: true,
      texto: "A cada 10 mil km ou 6 meses",
      perguntaGuardada: PERGUNTA,
    });
  });

  it("'quanto' de tempo junto com 'quanto' de preço: o de preço conta", () => {
    expect(conferir("30", PERGUNTA, "Quanto tempo leva e quanto custa?")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  it.each([
    ["Qto é o corte?", "30"],
    ["Vão cobrar?", "20"],
    ["Qual a mensalidade?", "120"],
  ])("abreviação ou forma nova de preço: %j com %j é valor", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  // Cada palavra da lista sozinha na pergunta, com "30" como resposta. Tirar uma palavra da lista
  // faz o caso dela passar, e o teste falha com o nome dela.
  const PERGUNTA_COM_SO_UMA_PALAVRA: ReadonlyArray<readonly [string, string]> = [
    ["quanto", "Quanto é?"],
    ["qto", "Qto é o corte?"],
    ["qnto", "Qnto é o corte?"],
    ["qnt", "Qnt fica?"],
    ["preco", "Qual o preço?"],
    ["precos", "Quais os preços?"],
    ["valor", "Qual o valor?"],
    ["valores", "Quais os valores?"],
    ["taxa", "Tem taxa?"],
    ["taxas", "Tem taxas?"],
    ["tarifa", "Qual a tarifa?"],
    ["custa", "O corte custa?"],
    ["custam", "Os cortes custam?"],
    ["custar", "Vai custar?"],
    ["custo", "Qual o custo?"],
    ["cobra", "Cobra a visita?"],
    ["cobram", "Cobram a visita?"],
    ["cobrar", "Vão cobrar?"],
    ["cobranca", "Tem cobrança?"],
    ["cobrado", "Isso é cobrado?"],
    ["cobrada", "Essa visita é cobrada?"],
    ["mensalidade", "Qual a mensalidade?"],
    ["anuidade", "Qual a anuidade?"],
    ["desconto", "Tem desconto?"],
    ["pagar", "Tem que pagar?"],
    ["diaria", "Qual a diária?"],
    ["orcamento", "Faz orçamento?"],
  ];

  it.each(PERGUNTA_COM_SO_UMA_PALAVRA)(
    "palavra '%s' sozinha na pergunta (%j) com '30': valor",
    (_palavra, original) => {
      expect(conferir("30", PERGUNTA, original)).toEqual({
        ok: false,
        campo: "texto",
        motivo: "valor",
        frase: FRASE_VALOR_TEXTO,
      });
    },
  );

  // Palavras novas que não barram resposta sem preço: "pagar" não vira preço de "Pix ou cartão".
  it.each([
    ["Como faço para pagar?", "Pix ou cartão, em até 3x."],
    ["Posso pagar em 2 vezes?", "Sim, em até 6 vezes."],
  ])("palavra nova 'pagar' com resposta sem preço: %j com %j passa", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toEqual({
      ok: true,
      texto,
      perguntaGuardada: PERGUNTA,
    });
  });

  // Abreviações do "quanto" de tempo (achado 1 da revisão 3): "qto", "qnto" e "qnt" são tempo.
  it.each([
    ["Qto tempo leva?", "De 30 a 40 minutos"],
    ["Qnt tempo leva?", "De 30 a 40 minutos"],
    ["Qto demora?", "De 30 a 40 minutos"],
    ["Qnto tempo demora?", "De 30 a 40 minutos"],
    ["Qnt tempo dura?", "De 2 a 3 horas"],
    ["Qto tempo leva?", "1h30"],
    ["Quanto  tempo leva?", "De 30 a 40 minutos"],
    ["De qto em qto tempo troco o óleo?", "A cada 10 mil km ou 6 meses"],
    ["De qnt em qnt tempo?", "A cada 10 mil km"],
  ])("tempo abreviado ou com espaços: %j com %j passa", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toEqual({
      ok: true,
      texto,
      perguntaGuardada: PERGUNTA,
    });
  });

  it("abreviação de tempo junto com abreviação de preço: o de preço conta", () => {
    expect(conferir("30", PERGUNTA, "Qto tempo leva e qto custa?")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  // Número com ponto e duas casas é preço (achado 2 da revisão 3): "30.00" vira "30,00" na leitura.
  it.each(["30.00", "30.50"])("preço com ponto e duas casas: %s é valor", (texto) => {
    expect(conferir(texto, PERGUNTA, "Quanto custa o corte?")).toEqual({
      ok: false,
      campo: "texto",
      motivo: "valor",
      frase: FRASE_VALOR_TEXTO,
    });
  });

  it("milhar com ponto ('1.200') continua preço: 'Quanto custa?' com '1.200' é valor", () => {
    expect(conferir("1.200", PERGUNTA, "Quanto custa?")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  // O que tem ponto e duas casas e não é preço: horário, data e a fronteira dos meses e dias. Tirar
  // cada parte da regra (unidade, artigo, data, limite) faz um destes casos falhar.
  it.each([
    ["Quanto custa o corte?", "8.30h"],
    ["Quanto custa o corte?", "8.30 hs"],
    ["Quanto custa o corte?", "8.30 horas"],
    ["Quanto custa o corte?", "2.30 min"],
    ["Quanto custa o corte?", "2.30 minutos"],
    ["Quanto custa?", "Das 8.30 às 18.30"],
    ["Qual o valor?", "Abrimos às 8.30."],
    ["Qual o valor?", "Abrimos as 8.30."],
    ["Até quando vale o orçamento?", "Até 15.12"],
    ["Até quando vale o orçamento?", "Até 31.12"],
    ["Até quando vale o orçamento?", "Até 15.01"],
  ])("horário ou data com ponto não vira preço: %j com %j passa", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toEqual({
      ok: true,
      texto,
      perguntaGuardada: PERGUNTA,
    });
  });

  it("data com ano: 'Até 15.12.2026' segue recusado como contato, e não como valor", () => {
    expect(conferir("Até 15.12.2026", PERGUNTA, "Quanto custa o corte?")).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "contato",
    });
  });

  it.each([
    ["Quanto custa o corte?", "30.13"],
    ["Quanto custa o corte?", "32.12"],
    ["Quanto custa o corte?", "30.00 hoje"],
    ["Quanto custa o corte?", "30.00 com hora marcada"],
    ["Quanto custa o corte?", "Mas 30.00 no pix"],
    ["Quanto custa?", "Abre às 10h e custa 30.00"],
  ])("ponto e duas casas que é preço: %j com %j é valor", (original, texto) => {
    expect(conferir(texto, PERGUNTA, original)).toMatchObject({
      ok: false,
      campo: "texto",
      motivo: "valor",
    });
  });

  // Com (?<!...) em comCusta, "8:30" não vira preço: tirar a barra de hora faz este caso falhar.
  it("hora com dois pontos não vira preço: 'Abrimos às 8:30.' com 'Qual o valor?' passa", () => {
    expect(conferir("Abrimos às 8:30.", PERGUNTA, "Qual o valor?")).toEqual({
      ok: true,
      texto: "Abrimos às 8:30.",
      perguntaGuardada: PERGUNTA,
    });
  });
});

describe("RC-10 estático: a secretária do cliente não importa a conferência", () => {
  it("nenhum arquivo de src/secretaria/ menciona conferir-resposta", () => {
    const pasta = fileURLToPath(new URL("../src/secretaria/", import.meta.url));
    const arquivos = readdirSync(pasta, { recursive: true }).filter(
      (nome): nome is string => typeof nome === "string" && nome.endsWith(".ts"),
    );
    expect(arquivos.length).toBeGreaterThan(0);
    for (const nome of arquivos) {
      const fonte = readFileSync(`${pasta}${nome}`, "utf8");
      expect(fonte, nome).not.toMatch(/conferir-resposta/u);
    }
  });
});

describe("RC-11 correção 3A: a conferência da resposta usa a mesma guarda de gratuidade", () => {
  it("recusa guardar serviço de graça com comodidade na mesma frase", () => {
    expect(conferir("Não cobramos pelo estacionamento nem pela avaliação.").ok).toBe(false);
  });

  it("aceita guardar a comodidade gratuita com o lugar", () => {
    expect(conferir("Temos estacionamento ao lado, gratuito para clientes.").ok).toBe(true);
  });

  // Achado 1 da revisão 2: o painel guardava estas frases (serviço de graça com comodidade perto).
  it("recusa guardar 'Temos estacionamento ao lado, gratuito, e a avaliação também.'", () => {
    expect(conferir("Temos estacionamento ao lado, gratuito, e a avaliação também.").ok).toBe(
      false,
    );
  });

  // Correção 6 (achado 1 da revisão 3): o "grátis" de outro serviço com a comodidade na mesma frase, mas
  // depois do "grátis" e separada por vírgula, e a comodidade depois de "sala" sem preposição: a conferência
  // recusa. A comodidade antes do "grátis", ou colada depois sem vírgula, passa.
  it.each(["Não, é grátis, e temos estacionamento ao lado!", "A sala tem internet e é gratuita."])(
    "recusa guardar '%s' (correção 6)",
    (texto) => {
      expect(conferir(texto).ok).toBe(false);
    },
  );

  it.each([
    "É grátis o estacionamento.",
    "Não cobramos nada pelo estacionamento.",
    "O salão tem estacionamento ao lado, gratuito para clientes.",
    "Temos wi-fi na sala de espera, grátis.",
  ])("aceita guardar '%s' (correção 6)", (texto) => {
    expect(conferir(texto).ok).toBe(true);
  });
});

describe("RC-17 correção 7: lista depois da frase do 'grátis' não é guardada (achado 1 da revisão 4)", () => {
  it("recusa guardar 'Temos estacionamento, e de graça 👇' com a lista de serviços", () => {
    expect(conferir("Temos estacionamento, e de graça 👇\n- avaliação\n- corte").ok).toBe(false);
  });

  it.each([
    "Temos estacionamento, e é gratuito para clientes 😊",
    "Temos estacionamento, e é gratuito para clientes 😊 Quer marcar?",
    "Temos estacionamento, e é gratuito para clientes :)",
    "Temos estacionamento: grátis.",
  ])("aceita guardar '%s' (correção 7)", (texto) => {
    expect(conferir(texto).ok).toBe(true);
  });

  it.each([
    "É grátis, o estacionamento também.",
    "A avaliação é na clínica. É grátis e o café também.",
    "Temos estacionamento, e de graça: \n- avaliação",
  ])("recusa guardar '%s' (correção 7)", (texto) => {
    expect(conferir(texto).ok).toBe(false);
  });
});

// PR C, correção 1 (C4): o "só desta vez" recusa a resposta de cliente, e só ela. A informação do
// negócio (`textoTemFecho`, em ferramentas-config) não é recusada por essa frase.
describe("RC-C4 correção 1: 'só desta vez' numa resposta de cliente é fecho; em informação do negócio, não", () => {
  it("a resposta com 'só desta vez' é recusada como texto_recusado", () => {
    const r = conferir("Temos sim. Só desta vez.");
    expect(r).toMatchObject({ ok: false, campo: "texto", motivo: "texto_recusado" });
  });

  it("a resposta com o fecho 'responda sim' também é recusada (o fecho do resumo)", () => {
    const r = conferir("Temos estacionamento. Responda sim para confirmar.");
    expect(r).toMatchObject({ ok: false, motivo: "texto_recusado" });
  });

  it("a mesma frase, num texto de informação, não é barrada por causa dela (textoTemFecho só olha 'responda sim')", () => {
    expect(textoTemFecho("Remarcação sem taxa só desta vez no ano")).toBe(false);
    expect(textoTemFechoDaResposta("Remarcação sem taxa só desta vez no ano")).toBe(true);
  });
});

// PR C, correção 4 (24/12/2026): a frase natural do dono com "agora" é aceita como resposta guardada.
describe("RC-C4b correção 4: 'agora' na frase do 'grátis' é aceito na resposta guardada", () => {
  it("aceita guardar 'Agora temos estacionamento ao lado, gratuito para clientes.' para 'Tem estacionamento?'", () => {
    expect(conferir("Agora temos estacionamento ao lado, gratuito para clientes.").ok).toBe(true);
  });
});
