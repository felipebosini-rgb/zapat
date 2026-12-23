import { describe, expect, it } from "vitest";
import {
  BLOCOS,
  BLOCOS_OPCIONAIS,
  type Bloco,
  type BlocoOpcional,
  blocoDaFala,
  blocoPerguntado,
  type Entrevista,
  ehComecar,
  ehPular,
  type FotoDaConfiguracao,
  mudancaResolveBloco,
  type Passo,
  perguntaDoBloco,
  proximoPasso,
  TEXTO_ABERTURA,
  TEXTO_FIM,
  TEXTO_OFERTA,
  TEXTO_PULAR_OBRIGATORIO,
  textoDoTetoDaEntrevista,
} from "../src/dominio/entrevista.ts";
import { MODELOS_DE_RAMO, RAMOS, type Ramo } from "../src/dominio/ramos.ts";
import { termoQueAfirmaGravou } from "../src/modo-dono/guardas-dono.ts";

/**
 * Entrevista guiada, domínio (fatia 2.1c-2 PR B, etapa 1, EN-P): o próximo passo, a ordem dos
 * assuntos, a oferta de ligar, as perguntas fixas e a leitura das respostas. Puro, sem banco.
 */

type Minimos = { nome: boolean; servico: boolean; horario: boolean; profissional: boolean };

function foto(
  minimo: Partial<Minimos> = {},
  o: { ligada?: boolean; primeiraLigacaoEm?: Date | null } = {},
): FotoDaConfiguracao {
  return {
    minimo: { nome: false, servico: false, horario: false, profissional: false, ...minimo },
    ligada: o.ligada ?? false,
    primeiraLigacaoEm: o.primeiraLigacaoEm ?? null,
  };
}

function entrevista(o: Partial<Entrevista> = {}): Entrevista {
  return {
    ramo: "salao",
    situacao: "em_andamento",
    resolvidos: [],
    ofertasDeLigar: 0,
    tetoEm: null,
    iniciadaPor: "00000000-0000-4000-8000-000000000009",
    iniciadaEm: new Date("2027-01-01T12:00:00Z"),
    ...o,
  };
}

const TUDO_PRONTO: Partial<Minimos> = {
  nome: true,
  servico: true,
  horario: true,
  profissional: true,
};
const OBRIGATORIOS: readonly (keyof Minimos)[] = ["nome", "servico", "horario", "profissional"];
const BLOCO_DO_OBRIGATORIO: Readonly<Record<keyof Minimos, Bloco>> = {
  nome: "nome",
  servico: "servicos",
  horario: "horarios",
  profissional: "equipe",
};
const OFERTA: Passo = { tipo: "oferecer_ligar" };
const FIM: Passo = { tipo: "fim" };
const bloco = (b: Bloco): Passo => ({ tipo: "bloco", bloco: b });

describe("EN-P1 os obrigatórios: as 16 combinações e o próximo passo de cada uma", () => {
  for (let mascara = 0; mascara < 16; mascara++) {
    const minimo: Partial<Minimos> = {};
    OBRIGATORIOS.forEach((k, i) => {
      minimo[k] = (mascara & (1 << i)) !== 0;
    });
    const primeiroQueFalta = OBRIGATORIOS.find((k) => !minimo[k]);
    it(`combinação ${mascara.toString(2).padStart(4, "0")}: ${primeiroQueFalta === undefined ? "oferta de ligar" : `primeiro que falta é ${BLOCO_DO_OBRIGATORIO[primeiroQueFalta]}`}`, () => {
      const esperado =
        primeiroQueFalta === undefined ? OFERTA : bloco(BLOCO_DO_OBRIGATORIO[primeiroQueFalta]);
      expect(proximoPasso(foto(minimo), entrevista())).toEqual(esperado);
    });
  }
});

describe("EN-P2 opcionais resolvidos em qualquer ordem (as 24): sempre o primeiro que falta", () => {
  const permutacoes = (itens: readonly BlocoOpcional[]): BlocoOpcional[][] =>
    itens.length <= 1
      ? [[...itens]]
      : itens.flatMap((x, i) =>
          permutacoes([...itens.slice(0, i), ...itens.slice(i + 1)]).map((r) => [x, ...r]),
        );
  const perms = permutacoes(BLOCOS_OPCIONAIS);

  it("são 24 permutações", () => {
    expect(perms).toHaveLength(24);
  });

  it("para cada ordem e cada prefixo: o primeiro opcional não resolvido na ordem da lista, ou fim", () => {
    for (const ordem of perms) {
      for (let k = 0; k <= ordem.length; k++) {
        const resolvidos = ordem.slice(0, k);
        const faltam = BLOCOS_OPCIONAIS.filter((b) => !resolvidos.includes(b));
        const esperado = faltam.length === 0 ? FIM : bloco(faltam[0] as Bloco);
        // Ligada: ninguém recebe oferta, então só os opcionais decidem.
        const passo = proximoPasso(foto(TUDO_PRONTO, { ligada: true }), entrevista({ resolvidos }));
        expect(passo, `ordem ${ordem.join(",")}, prefixo ${k}`).toEqual(esperado);
      }
    }
  });
});

describe("EN-P3 a oferta de ligar", () => {
  it("caminho inteiro com a oferta recusada duas vezes chega a fim, com as passagens na ordem", () => {
    let e = entrevista({ ofertasDeLigar: 0 });
    const f = foto(TUDO_PRONTO);
    const passos: Passo[] = [];
    for (let i = 0; i < 20; i++) {
      const passo = proximoPasso(f, e);
      passos.push(passo);
      if (passo.tipo === "fim") {
        break;
      }
      if (passo.tipo === "oferecer_ligar") {
        e = { ...e, ofertasDeLigar: e.ofertasDeLigar + 1 };
      } else {
        e = { ...e, resolvidos: [...e.resolvidos, passo.bloco as BlocoOpcional] };
      }
    }
    expect(passos).toEqual([
      OFERTA,
      bloco("contato"),
      bloco("politicas"),
      bloco("descontos"),
      bloco("perguntas"),
      OFERTA,
      FIM,
    ]);
  });

  it("quem já ligou não recebe oferta", () => {
    const passo = proximoPasso(
      foto(TUDO_PRONTO, { ligada: true }),
      entrevista({ resolvidos: [...BLOCOS_OPCIONAIS] }),
    );
    expect(passo).toEqual(FIM);
  });

  it("quem ligou e desligou também não recebe oferta", () => {
    const passo = proximoPasso(
      foto(TUDO_PRONTO, { ligada: false, primeiraLigacaoEm: new Date("2027-01-02T10:00:00Z") }),
      entrevista({ resolvidos: [...BLOCOS_OPCIONAIS] }),
    );
    expect(passo).toEqual(FIM);
  });

  it("concluída com obrigatório faltando: fim", () => {
    expect(proximoPasso(foto({ horario: true }), entrevista({ situacao: "concluida" }))).toEqual(
      FIM,
    );
  });

  it("concluída com tudo pronto: fim, sem oferta", () => {
    expect(proximoPasso(foto(TUDO_PRONTO), entrevista({ situacao: "concluida" }))).toEqual(FIM);
  });
});

describe("EN-P4 perguntas fixas e a leitura da última fala", () => {
  const RAMOS_E_NULO: readonly (Ramo | null)[] = [...RAMOS, null];

  it("blocoPerguntado(perguntaDoBloco(b, r), r) é o próprio b, para os 8 assuntos e os 4 ramos mais nulo", () => {
    for (const r of RAMOS_E_NULO) {
      for (const b of BLOCOS) {
        expect(blocoPerguntado(perguntaDoBloco(b, r), r), `${b} / ${r}`).toBe(b);
      }
    }
  });

  it("também com a abertura antes da pergunta", () => {
    for (const r of RAMOS_E_NULO) {
      for (const b of BLOCOS) {
        expect(
          blocoPerguntado(`${TEXTO_ABERTURA} ${perguntaDoBloco(b, r)}`, r),
          `${b} / ${r}`,
        ).toBe(b);
      }
    }
  });

  it("outra fala, vazia, e pergunta seguida de mais texto: null", () => {
    expect(blocoPerguntado("Olá, tudo bem?", "salao")).toBeNull();
    expect(blocoPerguntado("", "salao")).toBeNull();
    expect(blocoPerguntado("   ", null)).toBeNull();
    const seguida = `${perguntaDoBloco("nome", "salao")} Obrigada.`;
    expect(blocoPerguntado(seguida, "salao")).toBeNull();
  });

  it("a pergunta de outro ramo não vale no ramo escolhido (a sugestão faz parte da pergunta)", () => {
    expect(blocoPerguntado(perguntaDoBloco("servicos", "barbearia"), "salao")).toBeNull();
  });

  it("nenhuma pergunta e nenhum texto fixo passa na guarda de 'diz que gravou' (termoQueAfirmaGravou)", () => {
    const textos: string[] = [
      TEXTO_ABERTURA,
      TEXTO_OFERTA,
      TEXTO_FIM,
      TEXTO_PULAR_OBRIGATORIO,
      textoDoTetoDaEntrevista("https://exemplo.test/painel"),
    ];
    for (const r of RAMOS_E_NULO) {
      for (const b of BLOCOS) {
        textos.push(perguntaDoBloco(b, r));
      }
    }
    for (const t of textos) {
      expect(termoQueAfirmaGravou(t), t).toBeNull();
    }
  });
});

describe("EN-P5 pular e começar", () => {
  it("ehPular: aceita 'pular', e todas as falas iguais depois de normalizadas", () => {
    expect(ehPular(["pular"])).toBe(true);
    expect(ehPular(["Pular."])).toBe(true);
    expect(ehPular([" PRÓXIMO "])).toBe(true);
    expect(ehPular(["pula", "Seguir"])).toBe(true);
    expect(ehPular(["deixa pra depois"])).toBe(true);
  });

  it("ehPular: recusa frases, lista vazia e mistura com outra fala", () => {
    expect(ehPular(["não quero pular"])).toBe(false);
    expect(ehPular(["pular a barba"])).toBe(false);
    expect(ehPular(["não"])).toBe(false);
    expect(ehPular([])).toBe(false);
    expect(ehPular(["pular", "corte 50"])).toBe(false);
  });

  it("ehComecar: aceita as três frases; recusa 'não' e frases fora da lista", () => {
    expect(ehComecar(["quero configurar"])).toBe(true);
    expect(ehComecar(["Começar"])).toBe(true);
    expect(ehComecar(["vamos começar!"])).toBe(true);
    expect(ehComecar(["não"])).toBe(false);
    expect(ehComecar([])).toBe(false);
    expect(ehComecar(["quero configurar", "não"])).toBe(false);
  });
});

describe("EN-P6 mudança que resolve um assunto opcional", () => {
  const ENDERECO = [
    { alvo: "empresa" as const, antes: { endereco: null }, depois: { endereco: "Rua 1, 10" } },
  ];
  const NOME = [
    {
      alvo: "secretaria" as const,
      antes: { nomeAtendente: "Ana" },
      depois: { nomeAtendente: "Bia" },
    },
  ];
  const TOM = [
    {
      alvo: "secretaria" as const,
      antes: { tom: "informal" as const },
      depois: { tom: "formal" as const },
    },
  ];

  it("contato, políticas e perguntas: só mudar_informacao; descontos: mudar_desconto ou mudar_perguntas", () => {
    expect(mudancaResolveBloco("contato", "mudar_informacao", [])).toBe(true);
    expect(mudancaResolveBloco("politicas", "mudar_informacao", [])).toBe(true);
    expect(mudancaResolveBloco("perguntas", "mudar_informacao", [])).toBe(true);
    expect(mudancaResolveBloco("politicas", "mudar_desconto", [])).toBe(false);
    expect(mudancaResolveBloco("descontos", "mudar_desconto", [])).toBe(true);
    expect(mudancaResolveBloco("descontos", "mudar_perguntas", [])).toBe(true);
    expect(mudancaResolveBloco("descontos", "mudar_informacao", [])).toBe(false);
    expect(mudancaResolveBloco("contato", "mudar_preco", [])).toBe(false);
  });

  it("contato resolve com mudar_atendimento que tem item de empresa (o endereço); nome ou tom sozinhos não resolvem", () => {
    expect(mudancaResolveBloco("contato", "mudar_atendimento", ENDERECO)).toBe(true);
    expect(mudancaResolveBloco("contato", "mudar_atendimento", NOME)).toBe(false);
    expect(mudancaResolveBloco("contato", "mudar_atendimento", TOM)).toBe(false);
    expect(mudancaResolveBloco("contato", "mudar_atendimento", [...NOME, ...ENDERECO])).toBe(true);
    expect(mudancaResolveBloco("politicas", "mudar_atendimento", ENDERECO)).toBe(false);
  });
});

describe("EN-P7 perguntas e textos exatos (plano de textos, seções 1 e 3)", () => {
  it("serviços, barbearia: a sugestão com os nomes do ramo", () => {
    expect(perguntaDoBloco("servicos", "barbearia")).toBe(
      "Quais serviços você faz? Me diga o preço de cada um, em números, e quanto tempo leva. Muita gente do seu ramo tem: Corte, Barba e Corte com barba. Quais você faz?",
    );
  });

  it("políticas, outro: sem sugestão, sem espaço duplo", () => {
    expect(perguntaDoBloco("politicas", "outro")).toBe(
      'Como funciona atraso e cancelamento? Se preferir ver depois, escreva "pular".',
    );
    expect(perguntaDoBloco("politicas", null)).toBe(perguntaDoBloco("politicas", "outro"));
  });

  it("oficina, cada assunto", () => {
    expect(perguntaDoBloco("nome", "oficina")).toBe(
      "Que nome eu uso com os seus clientes? E prefere que eu fale de um jeito formal ou informal?",
    );
    expect(perguntaDoBloco("servicos", "oficina")).toBe(
      "Quais serviços você faz? Me diga o preço de cada um, em números, e quanto tempo leva. Muita gente do seu ramo tem: Troca de óleo, Alinhamento e balanceamento, Revisão e Diagnóstico. Quais você faz?",
    );
    expect(perguntaDoBloco("horarios", "oficina")).toBe(
      'Quais dias e horários você abre? Por exemplo: "segunda a sexta das 9 às 19, sábado das 9 às 14".',
    );
    expect(perguntaDoBloco("equipe", "oficina")).toBe(
      'Quem atende os clientes e quais serviços cada pessoa faz? Se for só você, diga o seu nome e "faço tudo".',
    );
    expect(perguntaDoBloco("contato", "oficina")).toBe(
      'Qual é o endereço e quais formas de pagamento você aceita? Se preferir ver depois, escreva "pular".',
    );
    expect(perguntaDoBloco("politicas", "oficina")).toBe(
      'Como funciona atraso e cancelamento? Um exemplo: Para cancelar, avise no dia anterior. O serviço só começa depois que você aprovar o orçamento. Se preferir ver depois, escreva "pular".',
    );
    expect(perguntaDoBloco("descontos", "oficina")).toBe(
      'Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: Qual é a marca, o modelo e o ano do carro? Qual é a quilometragem? O que está acontecendo com o carro? E qual é o maior desconto que posso dar sem falar com você? Se preferir ver depois, escreva "pular".',
    );
    expect(perguntaDoBloco("perguntas", "oficina")).toBe(
      'O que os clientes mais perguntam, e o que devo responder? Costumam ser: O serviço tem garantia? Posso levar a peça? Quanto tempo o carro fica na oficina? Se preferir ver depois, escreva "pular".',
    );
  });

  it("perguntas frequentes, outro: sem sugestão (lista vazia não vira 'Costumam ser:')", () => {
    expect(perguntaDoBloco("perguntas", "outro")).toBe(
      'O que os clientes mais perguntam, e o que devo responder? Se preferir ver depois, escreva "pular".',
    );
  });

  it("descontos, salão: a lista do orçamento vira 'Costumam ser: ...' antes da pergunta do desconto", () => {
    expect(perguntaDoBloco("descontos", "salao")).toBe(
      'Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: Qual é o comprimento do cabelo? Já tem tinta ou química? Que cor você quer? E qual é o maior desconto que posso dar sem falar com você? Se preferir ver depois, escreva "pular".',
    );
  });

  it("descontos, barbearia: sem sugestão (a barbearia não tem perguntas de orçamento)", () => {
    expect(perguntaDoBloco("descontos", "barbearia")).toBe(
      'Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você? Se preferir ver depois, escreva "pular".',
    );
  });

  it("textos fixos exatos", () => {
    expect(TEXTO_ABERTURA).toBe(
      "Vamos deixar tudo pronto para eu atender os seus clientes. Pergunto um assunto por vez. Pode parar quando quiser: eu continuo de onde paramos.",
    );
    expect(TEXTO_OFERTA).toBe("O principal está pronto. O resto a gente vê depois.");
    expect(TEXTO_FIM).toBe("Terminamos. Se quiser mudar algo, é só me escrever ou usar o painel.");
    expect(TEXTO_PULAR_OBRIGATORIO).toBe("Desse assunto eu preciso para atender.");
    expect(textoDoTetoDaEntrevista("https://exemplo.test/p")).toBe(
      "Chegamos ao limite desta conversa de configuração. O que você confirmou está gravado. Continue pelo painel: https://exemplo.test/p",
    );
  });
});

describe("EN-P8 de onde vem cada assunto", () => {
  it("os obrigatórios vêm de foto.minimo; os opcionais, de resolvidos", () => {
    const f = foto({ nome: true, horario: true });
    expect(proximoPasso(f, entrevista({ resolvidos: ["contato"] }))).toEqual(bloco("servicos"));
  });
});

// Acerto 6 (PR A): a pergunta 7 nova em salão e oficina; a antiga continua reconhecida nesses ramos.
describe("acerto 6: pergunta 7 nova e antiga", () => {
  const DESCONTO_FIM = 'Se preferir ver depois, escreva "pular".';
  const NOVA_SALAO =
    "Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: Qual é o comprimento do cabelo? Já tem tinta ou química? Que cor você quer? E qual é o maior desconto que posso dar sem falar com você? " +
    DESCONTO_FIM;
  const NOVA_OFICINA =
    "Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: Qual é a marca, o modelo e o ano do carro? Qual é a quilometragem? O que está acontecendo com o carro? E qual é o maior desconto que posso dar sem falar com você? " +
    DESCONTO_FIM;
  const ANTIGA_SALAO =
    "Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você? Costumam ser: Qual é o comprimento do cabelo? Já tem tinta ou química? Que cor você quer? " +
    DESCONTO_FIM;
  const ANTIGA_OFICINA =
    "Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você? Costumam ser: Qual é a marca, o modelo e o ano do carro? Qual é a quilometragem? O que está acontecendo com o carro? " +
    DESCONTO_FIM;
  const SEM_SUGESTAO =
    "Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você? " +
    DESCONTO_FIM;

  it("salão e oficina: a pergunta nova; barbearia, outro e nulo: o texto de sempre", () => {
    expect(perguntaDoBloco("descontos", "salao")).toBe(NOVA_SALAO);
    expect(perguntaDoBloco("descontos", "oficina")).toBe(NOVA_OFICINA);
    expect(perguntaDoBloco("descontos", "barbearia")).toBe(SEM_SUGESTAO);
    expect(perguntaDoBloco("descontos", "outro")).toBe(SEM_SUGESTAO);
    expect(perguntaDoBloco("descontos", null)).toBe(SEM_SUGESTAO);
  });

  it("o texto antigo de salão e de oficina é 'descontos', com e sem a abertura antes", () => {
    for (const [antiga, ramo] of [
      [ANTIGA_SALAO, "salao"],
      [ANTIGA_OFICINA, "oficina"],
    ] as const) {
      expect(blocoPerguntado(antiga, ramo), antiga).toBe("descontos");
      expect(blocoPerguntado(`${TEXTO_ABERTURA} ${antiga}`, ramo), antiga).toBe("descontos");
      expect(blocoDaFala(antiga, ramo), antiga).toBe("descontos");
      expect(blocoDaFala(`${TEXTO_ABERTURA} ${antiga}`, ramo), antiga).toBe("descontos");
    }
  });

  it("uma sugestão de uma só pergunta também entra na pergunta nova (só a lista vazia fica de fora)", () => {
    // O modelo do salão é trocado por uma lista de uma pergunta, e volta ao fim do teste.
    const modelos = MODELOS_DE_RAMO as Record<Ramo, (typeof MODELOS_DE_RAMO)[Ramo]>;
    const original = modelos.salao;
    modelos.salao = {
      ...original,
      perguntasDoOrcamento: { servicos: ["Coloração"], perguntas: ["Que cor você quer?"] },
    };
    try {
      expect(perguntaDoBloco("descontos", "salao")).toBe(
        `Antes de um orçamento, o que devo perguntar ao cliente? Costumam ser: Que cor você quer? E qual é o maior desconto que posso dar sem falar com você? ${DESCONTO_FIM}`,
      );
    } finally {
      modelos.salao = original;
    }
  });

  it("o texto antigo de salão, com o dono tendo trocado o ramo para oficina, ainda é 'descontos' (blocoDaFala)", () => {
    expect(blocoDaFala(ANTIGA_SALAO, "oficina")).toBe("descontos");
    expect(blocoDaFala(ANTIGA_OFICINA, "salao")).toBe("descontos");
  });
});
