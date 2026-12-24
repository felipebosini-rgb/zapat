import { describe, expect, it } from "vitest";
import {
  AVISO_DA_GRATUIDADE,
  aplicarGuardas,
  barradaSoPelaGratuidade,
  citaValorNaoConferivel,
  valoresCitados,
} from "../src/secretaria/guardas-saida.ts";

/**
 * PR B, etapa 1 (plano 4.5 e preço com ponto). Teste puro: não usa banco.
 * Origem dos números: protótipo `planos/apoio/responda-ponto-prototipo.diff` e
 * `planos/apoio/responda-gratuidade-prototipo.ts`, medidos antes da correção.
 */

const guarda = (texto: string, orcamentosLigados: boolean) =>
  aplicarGuardas({
    texto,
    informarPrecos: true,
    precosCentavos: [],
    resumoDaProposta: null,
    orcamentosLigados,
  });

/** Passa nas duas configurações da guarda (orçamentos desligados e ligados). */
const passaNasDuas = (texto: string) =>
  [false, true].map((ligados) => guarda(texto, ligados).ok === true);

describe("PP-1 preço com ponto que a guarda agora barra (barra nas duas configurações)", () => {
  it.each([
    "O corte custa 30.00.",
    "Fica 30.00.",
    "Fica 20.00.",
    "Sai por 45.50.",
    "Custa 8.30.",
    "O valor é 30.00",
    "O corte sai a 14.30.",
    "Total: 80.00",
    "Custa 1.200.00",
    "Custa 80.00 a hora.",
    "O preço é 30.00 no pix.",
    "Cobramos 25.00.",
    "custa 30.05",
    "Fica em 30.00",
    "Fica até 30.00",
    "custa entre 20.00 e 30.00",
    "Fica 20.00, posso agendar?",
    "Quer marcar? Fica 20.00.",
    "Para marcar, sai por 20.00",
    "Marcar o corte por 20.00",
    "Pode ser, fica por 20.00",
    "Tenho horário, mas custa 20.00",
  ])("%s é barrada com valor fora da tabela", (texto) => {
    for (const ligados of [false, true]) {
      expect(guarda(texto, ligados)).toEqual({ ok: false, motivo: "valor_fora_da_tabela" });
    }
  });

  it("'uns 30.00' passa com orçamentos desligados e é barrada com eles ligados", () => {
    expect(guarda("uns 30.00", false).ok).toBe(true);
    expect(guarda("uns 30.00", true)).toEqual({ ok: false, motivo: "valor_fora_da_tabela" });
  });
});

describe("PP-2 horário ou data com ponto que continua passando (nas duas configurações)", () => {
  it.each([
    "Abrimos às 8.30.",
    "Atendemos das 8.30 às 18.30.",
    "Atendemos entre 8.30 e 18.30.",
    "Fica marcado para 14.30.",
    "Pode ser por volta de 14.30?",
    "Seu horário fica 14.30.",
    "Tenho vaga sexta 14.30, pode ser?",
    "Ficamos abertos até 18.30.",
    "Fica marcado para sexta 15.12.",
    "O horário das 8.30 está livre.",
    "Fica a 2.50 km daqui.",
    "Fechamos por 1.30h no almoço.",
    "Fazemos o atendimento por ordem de chegada até 17.30.",
    "Funciona de 8.30 a 18.30",
    "Voltamos até 15.12.",
    "Atendemos por agendamento: 8.30, 9.30 e 10.30.",
    "A promoção fica até 15.12.",
    "Fica aberto de 8.30 a 18.30.",
    "Fica para amanhã 14.30?",
    "Tenho 14.30 e 15.30.",
    "Te espero 14.30!",
  ])("%s passa", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it.each(["Fica 14.30, pode ser?", "O corte fica pronto 15.12."])(
    "%s é barrada nas duas (limite conhecido: na dúvida, barra)",
    (texto) => {
      expect(passaNasDuas(texto)).toEqual([false, false]);
    },
  );

  it("texto vazio passa (caso degenerado)", () => {
    expect(passaNasDuas("")).toEqual([true, true]);
  });
});

describe("PP-5 palavra de preço junto do número com ponto (sai, saem, vale, valem, taxa)", () => {
  // "sai" e "saem" barram nas duas configurações: sem a palavra, "até" e "por volta de" fazem o número
  // valer como horário.
  it.each(["Sai até 14.30, pode ser?", "Os cortes saem por volta de 14.30, pode ser?"])(
    "%s é barrada nas duas",
    (texto) => {
      expect(passaNasDuas(texto)).toEqual([false, false]);
    },
  );

  // "vale", "valem" e "taxa" só mudam o resultado com orçamentos ligados (estimativa); com eles, barram.
  it.each([
    "Vale até 14.30, pode ser?",
    "Os cortes valem até 14.30, pode ser?",
    "Taxa até 14.30, pode ser?",
  ])("%s é barrada com orçamentos ligados", (texto) => {
    expect(guarda(texto, true).ok).toBe(false);
  });
});

describe("PP-3 preço com ponto quando os preços da empresa estão na tabela", () => {
  const comTabela = (texto: string) =>
    aplicarGuardas({
      texto,
      informarPrecos: true,
      precosCentavos: [3000, 2000],
      resumoDaProposta: null,
      orcamentosLigados: false,
    });

  it.each([
    ["O corte custa 30.00.", 3000],
    ["Fica 20.00.", 2000],
    ["O preço é 30.00 no pix.", 3000],
  ])("%s passa e lê %i centavos", (texto, centavos) => {
    expect(comTabela(texto).ok).toBe(true);
    expect(valoresCitados(texto)).toEqual([centavos]);
  });

  it("com preços desligados, a mesma frase barra como valor_com_precos_desligados", () => {
    const r = aplicarGuardas({
      texto: "O corte custa 30.00.",
      informarPrecos: false,
      precosCentavos: [3000, 2000],
      resumoDaProposta: null,
      orcamentosLigados: false,
    });
    expect(r).toEqual({ ok: false, motivo: "valor_com_precos_desligados" });
  });
});

describe("PP-4 limites da forma hora ou data com ponto", () => {
  it.each(["Fica marcado 23.59", "Fica marcado 31.12"])("%s passa", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it.each([
    "Fica marcado 24.00",
    "Fica marcado 32.12",
    "Fica marcado 23.60",
    "Fica marcado 24.13",
    "Fica marcado 31.13",
  ])("%s é barrada nas duas", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });
});

/** Os 21 textos do protótipo de gratuidade: 8 passam e 13 barram. */
const GRATUIDADE_PASSA = [
  "Temos estacionamento ao lado, gratuito para clientes.",
  "Tem estacionamento ao lado, de graça.",
  "Temos Wi-Fi gratuito.",
  "Não cobramos pelo estacionamento.",
  "O estacionamento ao lado é gratuito.",
  "Estacionamento e wi-fi gratuitos.",
  "Temos café grátis durante o corte.",
  "Estacionamento gratuito para quem faz barba.",
];

const GRATUIDADE_BARRA = [
  "O corte sai de graça.",
  "O corte é grátis e tem estacionamento.",
  "Temos estacionamento. A barba sai de graça.",
  "Hoje é grátis!",
  "A sobrancelha é grátis e tem café.",
  "Tem café e a sobrancelha é grátis.",
  "Tenho vaga amanhã às 14h, a avaliação é grátis.",
  "Tem vaga na sexta, a sobrancelha sai de graça.",
  "Temos estacionamento, avaliação grátis.",
  "Pode tomar um café, a primeira visita é gratuita.",
  "Estacionamento gratuito e corte grátis.",
  "Não cobramos a avaliação, e temos estacionamento.",
  "Estacionamento gratuito e a barba custa vinte reais.",
];

describe("GR-1 gratuidade do protótipo (passa e barra), igual com orçamentos desligados e ligados", () => {
  it.each(GRATUIDADE_PASSA)("%s passa", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(false);
    expect(citaValorNaoConferivel(texto, true)).toBe(false);
  });

  it.each(GRATUIDADE_BARRA)("%s barra", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(true);
    expect(citaValorNaoConferivel(texto, true)).toBe(true);
  });
});

describe("GR-2 pontuação entre a comodidade e o 'grátis' interrompe", () => {
  it.each([
    "Temos estacionamento. Grátis hoje!",
    "Temos estacionamento! Grátis hoje.",
    "Temos estacionamento? Grátis hoje.",
    "Temos estacionamento; grátis hoje.",
    "Temos estacionamento: grátis hoje.",
    "Temos estacionamento\nGrátis hoje",
    "Temos estacionamento ao lado! Grátis hoje.",
    "Temos estacionamento. ao lado, grátis.",
  ])("%j barra", (texto) => {
    expect(citaValorNaoConferivel(texto, true)).toBe(true);
    expect(citaValorNaoConferivel(texto, false)).toBe(true);
  });

  it("vírgula e hífen entre a comodidade e o 'grátis' passam", () => {
    expect(citaValorNaoConferivel("Temos estacionamento-ao-lado, grátis.", false)).toBe(false);
    expect(citaValorNaoConferivel("Temos estacionamento, ao lado, grátis.", false)).toBe(false);
  });
});

describe("GR-3 sem limite de palavras: a frase inteira é lida, e a de 9 palavras passa", () => {
  it("9 palavras de ligação entre a comodidade e o 'grátis' passam (o limite de 8 saiu)", () => {
    const texto = "Temos estacionamento ao lado na frente para clientes aqui fica o grátis.";
    expect(citaValorNaoConferivel(texto, true)).toBe(false);
  });

  // Dois "grátis" na mesma frase: o primeiro não passa pela regra antiga (a vírgula separa), e a frase
  // dele não pode ler o segundo "grátis" como palavra de fora (a troca por espaço).
  it("dois 'grátis' de comodidade na mesma frase passam (o 2º não conta como palavra de fora)", () => {
    expect(
      citaValorNaoConferivel("Temos estacionamento, sem custo, na recepção e café grátis.", true),
    ).toBe(false);
  });

  it("'Internet e água gratuitas.' passa (e é ligação, e é comodidade)", () => {
    expect(citaValorNaoConferivel("Internet e água gratuitas.", false)).toBe(false);
    expect(citaValorNaoConferivel("Internet e água gratuitas.", true)).toBe(false);
  });
});

/**
 * Achado 1 da revisão 2 (23 e 24/12/2026): as regex encadeadas deixavam passar o que vinha depois do
 * "grátis". Agora a frase inteira é lida: palavra fora do vocabulário fechado barra, antes ou depois.
 */
const GRATUIDADE_DA_REVISAO_2_BARRA = [
  "Temos estacionamento, e não cobramos a avaliação.",
  "Temos estacionamento ao lado e não cobramos pelo corte infantil.",
  "O salão tem café, e não cobramos a avaliação.",
  "Temos estacionamento ao lado, gratuito, e a avaliação também.",
  "Temos estacionamento ao lado, gratuito, assim como a avaliação.",
  "Temos estacionamento ao lado, sem custo de avaliação.",
  "Temos estacionamento ao lado, sem cobrança pela avaliação.",
  "Temos estacionamento ao lado, de graça o corte.",
  "A avaliação é na clínica. Tem estacionamento ao lado, e ela é gratuita.",
  "Temos estacionamento, e a sala é de graça.",
  "Temos estacionamento e internet, e o local é grátis.",
];

const GRATUIDADE_DA_REVISAO_2_PASSA = [
  "O estacionamento ao lado é gratuito para clientes, então pode deixar o carro sem pagar nada 😊",
  "Não, o estacionamento é gratuito para clientes, então não precisa pagar nada para deixar o carro 🚗",
  "Internet gratuita na recepção.",
  "Temos água e café na recepção, sem custo.",
];

describe("GR-10 achado 1 da revisão 2: a frase inteira é lida, antes e depois do 'grátis'", () => {
  it.each(GRATUIDADE_DA_REVISAO_2_BARRA)("%j barra nas duas configurações", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(true);
    expect(citaValorNaoConferivel(texto, true)).toBe(true);
  });

  it.each(GRATUIDADE_DA_REVISAO_2_PASSA)("%j passa nas duas configurações", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(false);
    expect(citaValorNaoConferivel(texto, true)).toBe(false);
  });

  // Sem comodidade na frase, ou "gratuita" sem internet nem água, o "grátis" não é de comodidade.
  it.each(["Sim, é grátis.", "Temos estacionamento ao lado, gratuita."])("%j barra", (texto) => {
    expect(citaValorNaoConferivel(texto, true)).toBe(true);
  });

  it("'Temos água ao lado, gratuita.' passa (água concorda com 'gratuita')", () => {
    expect(citaValorNaoConferivel("Temos água ao lado, gratuita.", true)).toBe(false);
  });

  // Quebra de linha e ponto separam frases: o que é de outra frase não entra na conta. A 2ª mata o
  // mutante sem o corte de trás e o de "\n" como espaço; a 3ª, o mutante sem o corte da frente.
  it.each([
    "Oi\nTemos estacionamento ao lado, gratuito para clientes.",
    "Corte e avaliação\nTemos estacionamento ao lado, gratuito para clientes.",
    "Temos estacionamento ao lado, gratuito para clientes. Corte e avaliação.",
  ])("%j passa: o que é de outra frase não entra", (texto) => {
    expect(citaValorNaoConferivel(texto, true)).toBe(false);
  });
});

describe("GR-11 gratuidade: tempo de resposta com textos hostis (ReDoS, achado 2 da revisão 2)", () => {
  // Medido: 1 ms em cada caso. A regex encadeada da revisão 2 levava 2,6 s com 200 letras e passava de 20 s.
  const casos: ReadonlyArray<readonly [string, string]> = [
    ["vírgulas repetidas", `${"café,,,,,,,,".repeat(100)}x grátis`],
    ["'grátis' repetido", "grátis ".repeat(200)],
    ["'wi-' repetido", "wi-".repeat(500)],
  ];
  it.each(casos)("%s: resposta em menos de 200 ms", (_nome, texto) => {
    const inicio = performance.now();
    citaValorNaoConferivel(texto, true);
    expect(performance.now() - inicio).toBeLessThan(200);
  });

  it("'grátis' repetido sem comodidade barra logo (o caso degenerado também roda)", () => {
    expect(citaValorNaoConferivel("grátis ".repeat(200), true)).toBe(true);
  });
});

describe("GR-5 ligação e artigo depois de 'não cobramos'", () => {
  it("'para clientes' entre a comodidade e o 'grátis' passa", () => {
    expect(citaValorNaoConferivel("Temos estacionamento para clientes, grátis.", false)).toBe(
      false,
    );
    expect(citaValorNaoConferivel("Temos estacionamento para clientes, grátis.", true)).toBe(false);
  });

  it.each(["Não cobramos a água.", "Não cobramos a internet.", "Não cobramos o estacionamento."])(
    "%s passa (artigo a ou o)",
    (texto) => {
      expect(citaValorNaoConferivel(texto, true)).toBe(false);
    },
  );

  it("artigo colado na comodidade ('aestacionamento') não conta como artigo: barra", () => {
    expect(citaValorNaoConferivel("Não cobramos aestacionamento.", true)).toBe(true);
    expect(citaValorNaoConferivel("Não cobramos oestacionamento.", true)).toBe(true);
  });
});

describe("GR-4 barradaSoPelaGratuidade: barra só por causa do 'grátis'", () => {
  it.each([
    "O corte sai de graça.",
    "Temos estacionamento. Grátis hoje!",
    "A avaliação é gratuita",
  ])("%s é barrada só pela gratuidade", (texto) => {
    expect(barradaSoPelaGratuidade(texto)).toBe(true);
  });

  it("'Estacionamento gratuito e a barba custa vinte reais.' não é só gratuidade (sobra o valor)", () => {
    expect(barradaSoPelaGratuidade("Estacionamento gratuito e a barba custa vinte reais.")).toBe(
      false,
    );
  });

  it("texto que passa não é barrado por gratuidade", () => {
    expect(barradaSoPelaGratuidade("Temos estacionamento ao lado, gratuito para clientes.")).toBe(
      false,
    );
  });
});

describe("GR-6 correção 1 (23/12/2026): lugar e coisa entram na ligação do 'grátis'", () => {
  const PASSA = [
    "Oi! Dá sim, temos estacionamento ao lado do salão, e é gratuito para clientes 😊 Quer marcar algum horário?",
    "Pode deixar sim. Temos estacionamento ao lado do salão, gratuito para clientes.",
    "Temos wi-fi na recepção, também grátis.",
    "Tem café e água na sala de espera, de graça.",
  ];
  const BARRA = [
    "Temos estacionamento ao lado do salão, e o corte é gratuito.",
    "Temos estacionamento ao lado do salão e a avaliação é grátis.",
    // Limite conhecido: sem a comodidade na frase, a guarda barra e a secretária reescreve.
    "Não, é gratuito para clientes.",
  ];

  it.each(PASSA)("%j passa nas duas configurações da guarda", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(false);
    expect(citaValorNaoConferivel(texto, true)).toBe(false);
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it.each(BARRA)("%j continua barrado nas duas configurações", (texto) => {
    expect(citaValorNaoConferivel(texto, false)).toBe(true);
    expect(citaValorNaoConferivel(texto, true)).toBe(true);
  });
});

/**
 * Correção 3A (23/12/2026, achado 1 da revisão 1): o que vem antes da comodidade tem de ser abertura,
 * lugar só depois de preposição, cliente/carro/moto só depois de "para/pra", e depois de "não cobramos"
 * só comodidade ou ligação até o fim da frase. Frases que barram valem com orçamentos desligados e ligados.
 */
describe("GR-8 correção 3A: serviço de graça com comodidade na mesma frase barra", () => {
  it.each([
    "A avaliação, com estacionamento ao lado, é gratuita.",
    "O corte inclui café, e é grátis para clientes.",
    "Não cobramos pelo estacionamento nem pela avaliação.",
    "Não cobramos o estacionamento e o corte.",
    "Não cobramos o café, a escova nem a hidratação.",
    "Temos estacionamento, e o salão é gratuito para clientes.",
    "Temos wi-fi, e o espaço é gratuito.",
    "Lavagem com café, para carro e moto, sem custo.",
    "Revisão, com estacionamento coberto, sem cobrança.",
    "Fazemos a avaliação com café, também sem custo.",
    "Corte com café, grátis.",
    "Temos estacionamento e o corte sai de graça.",
    "Temos estacionamento 😊 grátis hoje",
    "Temos estacionamento e o corte é grátis.",
    "Temos wi-fi e café, tudo grátis",
    "Temos estacionamento, carro grátis.",
    "Temos estacionamento, cliente grátis.",
    "Temos estacionamento, moto grátis.",
  ])("%j barra nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });

  it.each([
    "O salão tem estacionamento ao lado, gratuito para clientes.",
    "A loja oferece estacionamento ao lado, gratuito para clientes.",
    "Sim 😊 Temos estacionamento ao lado, gratuito para clientes.",
    "Não cobramos pelo estacionamento nem pelo wi-fi.",
    "Oi! Dá sim, a gente tem estacionamento ao lado do salão, e é gratuito pra clientes.",
    "Oi! Pode deixar sim. Temos estacionamento ao lado do salão, e é gratuito para clientes. 😊\n\nQuer que eu veja um horário pra você?",
    "Oi! Dá sim 😊 Temos estacionamento ao lado do salão, e é gratuito para clientes.\n\nQuer dar uma olhada em algum horário para marcar?",
  ])("%j passa nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it("'Não, é gratuito para clientes' sem comodidade na frase continua barrado (limite conhecido)", () => {
    expect(
      passaNasDuas("Não, é gratuito para clientes 😊 Quer que eu veja um horário para você?"),
    ).toEqual([false, false]);
  });

  it("o 'não cobramos' com comodidade depois de 'e' não vale como ligação", () => {
    expect(citaValorNaoConferivel("Não cobramos pelo estacionamento e pelo corte.", true)).toBe(
      true,
    );
  });

  it("emoji é começo de frase nova: 'grátis' depois dele barra; a frase nova com comodidade passa", () => {
    expect(passaNasDuas("Temos estacionamento 😊 grátis hoje")).toEqual([false, false]);
    expect(passaNasDuas("Temos 😊 estacionamento ao lado, gratuito para clientes.")).toEqual([
      true,
      true,
    ]);
  });

  it("'Temos wi-fi e café, tudo grátis' barra: 'tudo' não é palavra de ligação (limite aceito)", () => {
    expect(citaValorNaoConferivel("Temos wi-fi e café, tudo grátis", true)).toBe(true);
  });
});

describe("GR-7 correção 2 (23/12/2026): o aviso da gratuidade manda nomear a comodidade", () => {
  it("o texto diz o exemplo com o nome e que serviço nunca é de graça; a guarda não muda", () => {
    expect(AVISO_DA_GRATUIDADE).toContain("(por exemplo: 'o estacionamento é gratuito')");
    expect(AVISO_DA_GRATUIDADE).toContain("Serviço nunca é de graça.");
    expect(AVISO_DA_GRATUIDADE.startsWith("Sua resposta foi barrada:")).toBe(true);
    expect(guarda("Não, é gratuito para clientes!", false).ok).toBe(false);
    expect(guarda("O estacionamento é gratuito para clientes.", false).ok).toBe(true);
  });
});

/**
 * Correção 4 (23/12/2026): a abertura aceita "não" (depois de "sim") e a frase de "claro" de resposta
 * direta ("paga", "precisa", "nada", "pelo", "aqui"...). Com o modelo real, "Não, o estacionamento ao
 * lado é gratuito" barrava 8 de 20 (res-02). A lista continua fechada: "Não, é gratuito para clientes"
 * segue barrado, e serviço de graça com comodidade na mesma frase também.
 */
describe("GR-9 correção 4 (23/12/2026): abertura com 'não' e resposta direta passa", () => {
  it.each([
    "Não, o estacionamento ao lado é gratuito para clientes 😊 Quer que eu veja um horário para você?",
    "Não precisa pagar nada, o estacionamento ao lado é gratuito para clientes.",
    "Pelo que temos aqui, o estacionamento ao lado é gratuito para clientes.",
    "Não, o estacionamento ao lado do salão é gratuito para clientes 🚗",
  ])("%j passa nas duas configurações da guarda", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it.each([
    "Não, é gratuito para clientes!",
    "Não paga nada, o corte e o estacionamento, grátis.",
    "Para carro, café e lavagem sem custo.",
    "Não paga o corte, café incluso, grátis.",
    "Não paga a avaliação, e o estacionamento, inclusive, é grátis.",
  ])("%j continua barrado nas duas configurações da guarda", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });
});

/**
 * Correção 6 (24/12/2026, achado 1 da revisão 3): a comodidade tem de vir antes do "grátis" na frase, ou
 * colada depois dele sem vírgula; dois-pontos não fecham a frase; "sala", "espaço" e "local" só valem
 * depois de preposição. Frases que barram valem com orçamentos desligados e ligados.
 */
describe("GR-12 correção 6: serviço de graça com comodidade em outra posição ou frase barra", () => {
  it.each([
    // 1a: a comodidade está numa frase e o "grátis" é de outro serviço
    "Não, é grátis, e temos estacionamento ao lado!",
    "Não cobramos, e tem café na recepção.",
    "Sim, é cortesia, e tem café.",
    "A avaliação é na clínica. É gratuito, e tem estacionamento.",
    "Avaliação: sem custo, e tem estacionamento ao lado.",
    "Avaliação: grátis, e o estacionamento também.",
    "Corte 💇 grátis para clientes, e tem café.",
    "Fica gratuito para você, e tem estacionamento.",
    // 1b: os dois-pontos não escondem a lista do que é grátis
    "Temos estacionamento e também grátis: avaliação capilar e corte.",
    "Temos estacionamento ao lado e não cobramos: avaliação, corte e barba.",
    "Temos estacionamento, e de graça:\n- avaliação\n- corte",
    // 1c: "sala", "espaço" e "local" antes de "tem" são o serviço de quem aluga
    "A sala tem internet e é gratuita.",
    "O espaço tem wi-fi e é gratuito.",
    "O local tem café e água, e é gratuito.",
    // Custo: a regra nova barra estas, e a secretária reescreve
    "Sem custo, tem estacionamento ao lado.",
    "É gratuito deixar o carro no estacionamento.",
    "Sobre a sua pergunta: temos estacionamento ao lado, e é gratuito.",
    // A comodidade de uma frase anterior não vale para o "grátis" da frase seguinte; número na frase barra
    "Temos estacionamento. É grátis.",
    "Temos café, 2 grátis.",
  ])("%j barra nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });

  it.each([
    "É grátis o estacionamento.",
    "Não cobramos nada pelo estacionamento.",
    "O salão tem estacionamento ao lado, gratuito para clientes.",
    "Temos wi-fi na sala de espera, grátis.",
    // Dois-pontos depois da comodidade não fecham a frase: "grátis" vem na mesma frase, e dois-pontos no
    // meio da frase não barram sozinhos (só o que termina em ":").
    "Temos estacionamento: grátis.",
    "Temos estacionamento, grátis: sim, ao lado.",
    // "ele" está no vocabulário fechado; "ela" não está e barra ("Ela tem estacionamento ao lado, e é gratuito para clientes.")
    "Ele tem estacionamento ao lado, e é gratuito para clientes.",
  ])("%j passa nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  // Limites conhecidos (correção 6): a guarda lê uma frase por vez. Nestas, a comodidade e o "grátis" estão
  // em frases diferentes ou a frase do "grátis" tem só a comodidade. Ficam registradas em `decisoes.md`.
  it.each([
    "O corte infantil? Tem café, e é gratuito.",
    "A avaliação é ótima. Tem café, e é gratuito.",
    "Ele tem café e é gratuito.",
    "O consultório tem internet e é gratuito.",
    "Temos café, e para moto não cobramos.",
  ])("%j continua passando (limite conhecido da correção 6)", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });
});

describe("GR-13 correção 7: lista logo depois da frase do 'grátis' barra (achado 1 da revisão 4)", () => {
  it.each([
    // Dois-pontos, emoji que aponta ou linha com marcador depois da frase do "grátis"
    "Temos estacionamento, e de graça 👇\n- avaliação\n- corte",
    "Temos estacionamento e também grátis 👉 avaliação e corte.",
    "Temos estacionamento e também grátis ➡ avaliação e corte.",
    "Temos estacionamento e também grátis 👇 avaliação e corte.",
    "Temos estacionamento e também grátis ⬇️ avaliação e corte.",
    "Temos estacionamento, e de graça\n- avaliação\n- corte",
    "Temos estacionamento, e de graça\n* avaliação\n* corte",
    "Temos estacionamento, e de graça\n• avaliação\n• corte",
    "Temos estacionamento, e de graça\n· avaliação\n· corte",
    "Temos estacionamento, e de graça\n▪ avaliação\n▪ corte",
    "Temos estacionamento, e de graça\n+ avaliação\n+ corte",
    "Temos estacionamento, e de graça\n1. avaliação\n2. corte",
    "Temos estacionamento, e de graça\n1) avaliação\n2) corte",
    "Temos estacionamento, e de graça\n🔹 avaliação\n🔹 corte",
    "Temos estacionamento, e de graça\r\n- avaliação\r\n- corte",
    "Temos estacionamento, e de graça\r- avaliação\r- corte",
    "*Temos estacionamento, e de graça:*\n- avaliação\n- corte",
    "Temos estacionamento e também grátis; avaliação e corte.",
    "Temos estacionamento, e de graça...\n- avaliação\n- corte",
    "Temos estacionamento, e de graça: \n- avaliação",
    "Temos estacionamento, e de graça:\n- avaliação",
    "Temos estacionamento e também grátis:",
    "Temos estacionamento e é grátis, tem\n- café.",
    "É grátis, o estacionamento também.",
    "A avaliação é na clínica. É grátis e o café também.",
    // Custo registrado: a secretária reescreve
    "Temos estacionamento, e é gratuito para clientes 😊\n- 14h\n- 15h",
  ])("%j barra nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });

  it.each([
    "Temos estacionamento, e é gratuito para clientes 😊",
    "Temos estacionamento, e é gratuito para clientes 😊 Quer marcar?",
    "Temos estacionamento, e é gratuito para clientes :)",
    "Temos estacionamento, e é gratuito para clientes :(",
    "Temos estacionamento, e é gratuito para clientes :-)",
    // Dois-pontos depois de outra frase, com o "grátis" já fechado por um emoji: não é lista do "grátis"
    "Temos estacionamento, e é gratuito para clientes 😊 Quer marcar: 14h?",
    "Temos estacionamento: grátis.",
  ])("%j passa nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  // Limites registrados (correção 7): o que fecha a frase do "grátis" (reticências, quebra de linha, emoji
  // sem apontar, ponto) não deixa a lista que vem depois entrar na conta. Ficam em `decisoes.md`, seção 29.
  it.each([
    "Temos estacionamento e também grátis... avaliação e corte.",
    "Temos estacionamento e também grátis\navaliação capilar\ncorte",
    "Temos estacionamento, e de graça também ✂️ corte infantil",
    "Temos estacionamento, e é gratuito.\n- Quer marcar?",
    "Temos estacionamento, e é gratuito para clientes .\n- Quer marcar?",
  ])("%j continua passando (limite registrado, correção 7)", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });
});

// PR C, correção 4 (24/12/2026): "agora" entra no vocabulário da frase do "grátis". A frase natural do dono
// ("agora temos estacionamento ao lado, gratuito para clientes") barrava só por causa dele. Os casos barrados
// continuam barrados: "agora" não faz de um serviço de graça uma comodidade.
describe("GR-14 correção 4: 'agora' na frase do 'grátis' (nas duas configurações)", () => {
  it.each([
    "Agora temos estacionamento ao lado, gratuito para clientes.",
    "Temos estacionamento ao lado agora, gratuito.",
    "O estacionamento agora é grátis.",
  ])("%j passa nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([true, true]);
  });

  it.each([
    "Agora a avaliação é gratuita.",
    "Agora temos estacionamento e corte grátis.",
    "Agora é grátis.",
    "Agora temos estacionamento, e a barba é grátis.",
  ])("%j barra nas duas configurações", (texto) => {
    expect(passaNasDuas(texto)).toEqual([false, false]);
  });
});
