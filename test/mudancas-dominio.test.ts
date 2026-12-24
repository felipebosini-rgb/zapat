import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PALAVRAS_EXTRAS_DO_SIM, textoDaFalha, textoDoSucesso } from "../src/dominio/modo-dono.ts";
import {
  descreverItens,
  type ItemMudanca,
  inverterItens,
  lerItens,
  mexeEmDinheiro,
  resumoDoDesfazer,
  TIPOS_MUDANCA,
  type TipoMudanca,
  tipoAceitaItens,
} from "../src/dominio/mudancas.ts";

/**
 * Fatia 2.1c-1 (PR A, MP-D): o módulo puro de mudanças (3.2). Sem banco. Os valores de dinheiro e
 * os textos vêm de `formatarReais` e `rotuloDoPreco` de 760d26e (5000 = "R$ 50,00", ...).
 * Anexo C (D13): preço zero numa MUDANÇA é aceito por `lerItens` (antes e depois) e recusado só por
 * `tipoAceitaItens("mudar_preco")`; na CRIAÇÃO, zero só com `sob_orcamento`.
 */

const ID1 = "00000000-0000-4000-8000-000000000001";
const ID2 = "00000000-0000-4000-8000-000000000002";
const ID3 = "00000000-0000-4000-8000-000000000003";

const corte = (antes: object, depois: object, extra: object = {}): ItemMudanca =>
  ({
    alvo: "servico",
    id: ID2,
    nome: "Corte",
    antes,
    depois,
    ...extra,
  }) as ItemMudanca;

const criado = (nome: string, depois: object): ItemMudanca =>
  ({
    alvo: "servico",
    id: ID1,
    nome,
    antes: null,
    depois: { nome, duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo", ...depois },
  }) as ItemMudanca;

const horario = (dia: number, antes: object[], depois: object[]): ItemMudanca =>
  ({ alvo: "horario", dia, antes, depois }) as ItemMudanca;

const valido = (): ItemMudanca[] => [
  criado("Sobrancelha", {}),
  corte({ precoCentavos: 5000 }, { precoCentavos: 5500 }),
  {
    alvo: "servico_equipe",
    id: ID1,
    nome: "Sobrancelha",
    antes: [],
    depois: [ID3],
    nomes: ["Ju"],
  } as ItemMudanca,
  horario(6, [{ inicio: "09:00", fim: "12:00" }], [{ inicio: "09:00", fim: "14:00" }]),
  {
    alvo: "regras",
    antes: { descontoMaximoPct: 10 },
    depois: { descontoMaximoPct: 15 },
  } as ItemMudanca,
  { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } } as ItemMudanca,
  { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "Rua A, 10" } } as ItemMudanca,
];

/** Um preço diferente para cada id (para encher a lista até 20 sem repetir). */
const precos = (n: number): ItemMudanca[] =>
  Array.from({ length: n }, (_, i) =>
    corte(
      { precoCentavos: 5000 },
      { precoCentavos: 5000 + i + 1 },
      {
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      },
    ),
  );

/** Uma mudança de preço do Corte (5000 para 5500). */
const precoDoCorte = (): ItemMudanca[] => [corte({ precoCentavos: 5000 }, { precoCentavos: 5500 })];

describe("MP-D1 um item válido de cada alvo passa e volta igual", () => {
  it("as 7 formas (contando o serviço criado) são aceitas e lerItens devolve o mesmo", () => {
    const itens = valido();
    expect(lerItens(itens)).toEqual(itens);
  });
});

describe("MP-D2 campo a mais recusa, em qualquer nível", () => {
  it("campo extra em antes, em depois e num intervalo: null em cada", () => {
    expect(
      lerItens([
        corte({ precoCentavos: 5000, cor: "azul" }, { precoCentavos: 5500, cor: "verde" }),
      ]),
    ).toBeNull();
    expect(
      lerItens([corte({ precoCentavos: 5000 }, { precoCentavos: 5500, cor: "verde" })]),
    ).toBeNull();
    expect(
      lerItens([
        horario(
          6,
          [{ inicio: "09:00", fim: "12:00", extra: 1 }],
          [{ inicio: "09:00", fim: "14:00" }],
        ),
      ]),
    ).toBeNull();
  });
});

describe("MP-D3 tamanho da lista", () => {
  it("lista vazia, 21 itens, objeto no lugar da lista, null: null; com 20 itens, aceita", () => {
    expect(lerItens([])).toBeNull();
    expect(lerItens(precos(21))).toBeNull();
    expect(lerItens({ alvo: "servico" })).toBeNull();
    expect(lerItens(null)).toBeNull();
    expect(lerItens(precos(20))).toHaveLength(20);
  });
});

describe("MP-D4 o mesmo item duas vezes", () => {
  it("dois servico do mesmo id, dois horario do mesmo dia, dois regras, dois secretaria, dois empresa: null", () => {
    expect(
      lerItens([
        corte({ precoCentavos: 5000 }, { precoCentavos: 5500 }),
        corte({ nome: "x" }, { nome: "y" }),
      ]),
    ).toBeNull();
    expect(
      lerItens([
        horario(1, [], [{ inicio: "09:00", fim: "10:00" }]),
        horario(1, [], [{ inicio: "11:00", fim: "12:00" }]),
      ]),
    ).toBeNull();
    expect(
      lerItens([
        { alvo: "regras", antes: { descontoMaximoPct: 10 }, depois: { descontoMaximoPct: 15 } },
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: 1000 },
          depois: { limiteDonoCentavos: 2000 },
        },
      ]),
    ).toBeNull();
    expect(
      lerItens([
        { alvo: "secretaria", antes: { tom: "informal" }, depois: { tom: "formal" } },
        { alvo: "secretaria", antes: { informarPrecos: true }, depois: { informarPrecos: false } },
      ]),
    ).toBeNull();
    expect(
      lerItens([
        { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "A" } },
        { alvo: "empresa", antes: { endereco: "A" }, depois: { endereco: "B" } },
      ]),
    ).toBeNull();
  });

  it("servico e servico_equipe do mesmo id não colidem: aceita", () => {
    const itens = [
      criado("Sobrancelha", {}),
      {
        alvo: "servico_equipe",
        id: ID1,
        nome: "Sobrancelha",
        antes: [],
        depois: [ID3],
        nomes: ["Ju"],
      },
    ] as ItemMudanca[];
    expect(lerItens(itens)).toEqual(itens);
  });
});

describe("MP-D5 antes e depois têm as mesmas chaves, e cada uma muda de valor", () => {
  it("chaves diferentes, sem nenhuma chave, e com uma chave de valor igual: null", () => {
    expect(lerItens([corte({ precoCentavos: 5000 }, { nome: "Corte" })])).toBeNull();
    expect(lerItens([corte({}, {})])).toBeNull();
    expect(
      lerItens([
        corte({ precoCentavos: 5000, nome: "Corte" }, { precoCentavos: 5500, nome: "Corte" }),
      ]),
    ).toBeNull();
  });
});

describe("MP-D6 limites dos campos", () => {
  const duracao = (de: number, para: number) => [corte({ duracaoMin: de }, { duracaoMin: para })];
  it.each([
    [4, false],
    [5, true],
    [720, true],
    [721, false],
  ])("duração %i: aceita %s", (valor, aceita) => {
    expect(lerItens(duracao(30, valor)) !== null).toBe(aceita);
  });

  const preco = (para: number) => [corte({ precoCentavos: 5000 }, { precoCentavos: para })];
  it.each([
    [-1, false],
    [1, true],
    [100_000_000, true],
    [100_000_001, false],
  ])("preço %i: aceita %s", (valor, aceita) => {
    expect(lerItens(preco(valor)) !== null).toBe(aceita);
  });

  const desconto = (para: number) => [
    {
      alvo: "regras",
      antes: { descontoMaximoPct: 10 },
      depois: { descontoMaximoPct: para },
    } as ItemMudanca,
  ];
  it.each([
    [-1, false],
    [0, true],
    [100, true],
    [101, false],
  ])("desconto %i: aceita %s", (valor, aceita) => {
    expect(lerItens(desconto(valor)) !== null).toBe(aceita);
  });

  const limite = (para: number | null) => [
    {
      alvo: "regras",
      antes: { limiteDonoCentavos: 30_000 },
      depois: { limiteDonoCentavos: para },
    } as ItemMudanca,
  ];
  it.each([
    [null, true],
    [0, true],
    [100_000_001, false],
  ])("limite %s: aceita %s", (valor, aceita) => {
    expect(lerItens(limite(valor)) !== null).toBe(aceita);
  });

  it("nome com 120 letras aceita e 121 não; com espaço na ponta não", () => {
    expect(lerItens([corte({ nome: "Corte" }, { nome: "a".repeat(120) })])).not.toBeNull();
    expect(lerItens([corte({ nome: "Corte" }, { nome: "a".repeat(121) })])).toBeNull();
    expect(lerItens([corte({ nome: "Corte" }, { nome: " Corte" })])).toBeNull();
  });

  it("endereço com 300 aceita e 301 não; informações com 4.000 aceita e 4.001 não", () => {
    expect(
      lerItens([
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "e".repeat(300) },
        } as ItemMudanca,
      ]),
    ).not.toBeNull();
    expect(
      lerItens([
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "e".repeat(301) },
        } as ItemMudanca,
      ]),
    ).toBeNull();
    const info = (texto: string) => [
      {
        alvo: "secretaria",
        antes: { informacoesNegocio: "a" },
        depois: { informacoesNegocio: texto },
      } as ItemMudanca,
    ];
    expect(lerItens(info("x".repeat(4000)))).not.toBeNull();
    expect(lerItens(info("x".repeat(4001)))).toBeNull();
  });

  it("nome da atendente com dígito é recusado; tom 'neutro' também", () => {
    expect(
      lerItens([
        {
          alvo: "secretaria",
          antes: { nomeAtendente: null },
          depois: { nomeAtendente: "Ana2" },
        } as ItemMudanca,
      ]),
    ).toBeNull();
    expect(
      lerItens([
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "neutro" },
        } as unknown as ItemMudanca,
      ]),
    ).toBeNull();
  });
});

describe("MP-D7 preço zero (Anexo C, D13)", () => {
  it("mudança com depois 0: lerItens aceita, e tipoAceitaItens('mudar_preco') é falso", () => {
    const zero = precoDoCorte().map(() => corte({ precoCentavos: 5000 }, { precoCentavos: 0 }));
    expect(lerItens(zero)).not.toBeNull();
    expect(tipoAceitaItens("mudar_preco", zero)).toBe(false);
  });

  it("criação com 0 e fixo: null; criação com 0 e sob_orcamento: aceita", () => {
    expect(lerItens([criado("Mechas", { precoCentavos: 0, tipoPreco: "fixo" })])).toBeNull();
    expect(
      lerItens([criado("Mechas", { precoCentavos: 0, tipoPreco: "sob_orcamento" })]),
    ).not.toBeNull();
  });

  it("mudança com antes 0 e depois 5500: aceita", () => {
    expect(lerItens([corte({ precoCentavos: 0 }, { precoCentavos: 5500 })])).not.toBeNull();
  });
});

describe("MP-D8 horário", () => {
  const dia = (intervalos: Array<[string, string]>) => [
    horario(
      1,
      [],
      intervalos.map(([inicio, fim]) => ({ inicio, fim })),
    ),
  ];
  it("3 intervalos, '9:00', '24:00', início igual ao fim, fora de ordem, sobrepostos: null", () => {
    expect(
      lerItens(
        dia([
          ["09:00", "10:00"],
          ["11:00", "12:00"],
          ["13:00", "14:00"],
        ]),
      ),
    ).toBeNull();
    expect(lerItens(dia([["9:00", "10:00"]]))).toBeNull();
    expect(lerItens(dia([["24:00", "25:00"]]))).toBeNull();
    expect(lerItens(dia([["09:00", "09:00"]]))).toBeNull();
    expect(
      lerItens(
        dia([
          ["13:00", "18:00"],
          ["09:00", "12:00"],
        ]),
      ),
    ).toBeNull();
    expect(
      lerItens(
        dia([
          ["09:00", "13:00"],
          ["12:00", "18:00"],
        ]),
      ),
    ).toBeNull();
  });

  it("encostados (09:00-12:00 e 12:00-18:00) e lista vazia (fechado): aceitam", () => {
    expect(
      lerItens(
        dia([
          ["09:00", "12:00"],
          ["12:00", "18:00"],
        ]),
      ),
    ).not.toBeNull();
    // Fechado: antes com intervalos, depois vazio (antes e depois vazios não mudam nada).
    expect(lerItens([horario(1, [{ inicio: "09:00", fim: "12:00" }], [])])).not.toBeNull();
  });
});

describe("MP-D9 equipe", () => {
  it("antes não vazio, depois vazio, id repetido, nomes de outro tamanho: null", () => {
    const equipe = (antes: unknown, depois: string[], nomes: string[]) => [
      { alvo: "servico_equipe", id: ID1, nome: "X", antes, depois, nomes },
    ];
    expect(lerItens(equipe([ID3], [ID3], ["Ju"]))).toBeNull();
    expect(lerItens(equipe([], [], []))).toBeNull();
    expect(lerItens(equipe([], [ID3, ID3], ["Ju", "Ju"]))).toBeNull();
    expect(lerItens(equipe([], [ID3], ["Ju", "Ana"]))).toBeNull();
  });
});

describe("MP-D10 tipoAceitaItens: cada tipo da tabela, com um caso que aceita e um que recusa", () => {
  const tipoEhUm = (tipo: TipoMudanca) => TIPOS_MUDANCA.includes(tipo);
  it("os 13 tipos existem na lista fechada (os 11 de antes e os 2 das respostas guardadas, nesta ordem)", () => {
    expect(TIPOS_MUDANCA).toEqual([
      "mudar_preco",
      "criar_servico",
      "mudar_servico",
      "mudar_horario",
      "mudar_desconto",
      "mudar_informacao",
      "mudar_atendimento",
      "criar_servicos",
      "mudar_equipe",
      "mudar_perguntas",
      "ligar_secretaria",
      "guardar_resposta",
      "mudar_resposta",
    ]);
    expect(tipoEhUm("mudar_preco")).toBe(true);
  });

  it("mudar_preco: aceita preço; recusa nome", () => {
    expect(tipoAceitaItens("mudar_preco", precoDoCorte())).toBe(true);
    expect(tipoAceitaItens("mudar_preco", [corte({ nome: "Corte" }, { nome: "Corte 2" })])).toBe(
      false,
    );
  });

  it("criar_servico: aceita um serviço novo com equipe; recusa dois serviços", () => {
    const equipe = {
      alvo: "servico_equipe",
      id: ID1,
      nome: "Sobrancelha",
      antes: [],
      depois: [ID3],
      nomes: ["Ju"],
    } as ItemMudanca;
    expect(tipoAceitaItens("criar_servico", [criado("Sobrancelha", {}), equipe])).toBe(true);
    expect(tipoAceitaItens("criar_servico", [criado("A", {}), criado("B", {})])).toBe(false);
  });

  it("mudar_servico: aceita nome e duração; recusa preço", () => {
    expect(tipoAceitaItens("mudar_servico", [corte({ duracaoMin: 30 }, { duracaoMin: 45 })])).toBe(
      true,
    );
    expect(
      tipoAceitaItens("mudar_servico", [corte({ precoCentavos: 5000 }, { precoCentavos: 5500 })]),
    ).toBe(false);
  });

  it("mudar_horario: aceita só horário; recusa serviço", () => {
    expect(
      tipoAceitaItens("mudar_horario", [horario(6, [], [{ inicio: "09:00", fim: "12:00" }])]),
    ).toBe(true);
    expect(tipoAceitaItens("mudar_horario", precoDoCorte())).toBe(false);
  });

  it("mudar_desconto: aceita regras com desconto; recusa regras com nome de atendente", () => {
    expect(
      tipoAceitaItens("mudar_desconto", [
        {
          alvo: "regras",
          antes: { descontoMaximoPct: 10 },
          depois: { descontoMaximoPct: 15 },
        } as ItemMudanca,
      ]),
    ).toBe(true);
    expect(
      tipoAceitaItens("mudar_desconto", [
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });

  it("mudar_desconto: não aceita o ativo do serviço; aceita o limite do dono nas regras", () => {
    expect(tipoAceitaItens("mudar_desconto", [corte({ ativo: true }, { ativo: false })])).toBe(
      false,
    );
    expect(
      tipoAceitaItens("mudar_desconto", [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: null },
          depois: { limiteDonoCentavos: 1000 },
        } as ItemMudanca,
      ]),
    ).toBe(true);
    expect(
      tipoAceitaItens("mudar_desconto", [
        {
          alvo: "regras",
          antes: { descontoMaximoPct: 10, limiteDonoCentavos: 30000 },
          depois: { descontoMaximoPct: 15, limiteDonoCentavos: null },
        } as ItemMudanca,
      ]),
    ).toBe(true);
    expect(
      tipoAceitaItens("mudar_desconto", [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: 30000, tom: "formal" },
          depois: { limiteDonoCentavos: null, tom: "informal" },
        } as unknown as ItemMudanca,
      ]),
    ).toBe(false);
  });

  it("mudar_informacao: aceita só informacoesNegocio; recusa tom", () => {
    expect(
      tipoAceitaItens("mudar_informacao", [
        {
          alvo: "secretaria",
          antes: { informacoesNegocio: "a" },
          depois: { informacoesNegocio: "b" },
        } as ItemMudanca,
      ]),
    ).toBe(true);
    expect(
      tipoAceitaItens("mudar_informacao", [
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });

  it("mudar_atendimento: aceita tom e endereço; recusa informações do negócio", () => {
    expect(
      tipoAceitaItens("mudar_atendimento", [
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        } as ItemMudanca,
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "Rua A" },
        } as ItemMudanca,
      ]),
    ).toBe(true);
    expect(
      tipoAceitaItens("mudar_atendimento", [
        {
          alvo: "secretaria",
          antes: { informacoesNegocio: "a" },
          depois: { informacoesNegocio: "b" },
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });
});

describe("MP-D11 mexeEmDinheiro: cada linha da tabela", () => {
  it.each([
    ["serviço criado", [criado("Sobrancelha", {})], true],
    ["preço", precoDoCorte(), true],
    ["tipo de preço", [corte({ tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" })], true],
    ["desconto do serviço", [corte({ descontoMaximoPct: null }, { descontoMaximoPct: 15 })], true],
    ["reativado", [corte({ ativo: false }, { ativo: true })], true],
    ["desativado", [corte({ ativo: true }, { ativo: false })], false],
    ["nome", [corte({ nome: "Corte" }, { nome: "Corte 2" })], false],
    ["duração", [corte({ duracaoMin: 30 }, { duracaoMin: 45 })], false],
    [
      "regras",
      [
        {
          alvo: "regras",
          antes: { descontoMaximoPct: 10 },
          depois: { descontoMaximoPct: 15 },
        } as ItemMudanca,
      ],
      true,
    ],
    [
      "regras, limite",
      [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: null },
          depois: { limiteDonoCentavos: 1000 },
        } as ItemMudanca,
      ],
      true,
    ],
    [
      "equipe",
      [
        {
          alvo: "servico_equipe",
          id: ID1,
          nome: "X",
          antes: [],
          depois: [ID3],
          nomes: ["Ju"],
        } as ItemMudanca,
      ],
      false,
    ],
    ["horário", [horario(6, [], [{ inicio: "09:00", fim: "12:00" }])], false],
    [
      "secretaria",
      [
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        } as ItemMudanca,
      ],
      false,
    ],
    [
      "empresa",
      [{ alvo: "empresa", antes: { endereco: null }, depois: { endereco: "A" } } as ItemMudanca],
      false,
    ],
  ])("%s: %s", (_nome, itens, dinheiro) => {
    expect(mexeEmDinheiro(itens)).toBe(dinheiro);
  });

  it("uma lista com um item de dinheiro entre três que não são: true", () => {
    const lista = [
      { alvo: "empresa", antes: { endereco: null }, depois: { endereco: "A" } } as ItemMudanca,
      corte({ nome: "Corte" }, { nome: "Corte 2" }),
      corte({ precoCentavos: 5000 }, { precoCentavos: 5500 }),
    ];
    expect(mexeEmDinheiro(lista)).toBe(true);
  });
});

describe("MP-D12 descreverItens: os exemplos da tabela", () => {
  it("preço do Corte de 5000 para 5500", () => {
    expect(descreverItens(precoDoCorte())).toEqual([
      { rotulo: "Corte: preço", antes: "R$ 50,00", depois: "R$ 55,00" },
    ]);
  });

  it("serviço novo 'Sobrancelha', 10 min, 1500, fixo", () => {
    expect(descreverItens([criado("Sobrancelha", {})])).toEqual([
      { rotulo: "Serviço novo: Sobrancelha", antes: "não existia", depois: "10 min, R$ 15,00" },
    ]);
  });

  it("'Progressiva' criada a partir de 18000 e 'Mechas' sob orçamento com 0", () => {
    const progressiva = criado("Progressiva", { tipoPreco: "a_partir_de", precoCentavos: 18_000 });
    const mechas = criado("Mechas", { tipoPreco: "sob_orcamento", precoCentavos: 0 });
    expect(descreverItens([progressiva])[0]?.depois).toBe("10 min, a partir de R$ 180,00");
    expect(descreverItens([mechas])[0]?.depois).toBe("10 min, sob orçamento");
  });

  it("sábado de 09:00-12:00 e 13:00-18:00 para 09:00-14:00", () => {
    expect(
      descreverItens([
        horario(
          6,
          [
            { inicio: "09:00", fim: "12:00" },
            { inicio: "13:00", fim: "18:00" },
          ],
          [{ inicio: "09:00", fim: "14:00" }],
        ),
      ]),
    ).toEqual([
      { rotulo: "Sábado", antes: "09:00 às 12:00 e 13:00 às 18:00", depois: "09:00 às 14:00" },
    ]);
  });

  it("domingo de fechado para 09:00-12:00", () => {
    expect(descreverItens([horario(0, [], [{ inicio: "09:00", fim: "12:00" }])])).toEqual([
      { rotulo: "Domingo", antes: "fechado", depois: "09:00 às 12:00" },
    ]);
  });

  it("limite de 30000 para null: 'R$ 300,00' para 'sem limite'; desconto do serviço de null para 15: 'o da empresa' para '15 %'", () => {
    expect(
      descreverItens([
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: 30_000 },
          depois: { limiteDonoCentavos: null },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Valor que exige o dono", antes: "R$ 300,00", depois: "sem limite" }]);
    expect(descreverItens([corte({ descontoMaximoPct: null }, { descontoMaximoPct: 15 })])).toEqual(
      [{ rotulo: "Corte: desconto máximo", antes: "o da empresa", depois: "15 %" }],
    );
  });
});

describe("MP-D13 descreverItens: as demais linhas da tabela", () => {
  it("nome, duração, forma de cobrança, situação, equipe, desconto da empresa, textos e endereço", () => {
    expect(descreverItens([corte({ nome: "Corte" }, { nome: "Corte masc" })])).toEqual([
      { rotulo: "Corte: nome", antes: "Corte", depois: "Corte masc" },
    ]);
    expect(descreverItens([corte({ duracaoMin: 30 }, { duracaoMin: 45 })])).toEqual([
      { rotulo: "Corte: duração", antes: "30 min", depois: "45 min" },
    ]);
    expect(descreverItens([corte({ tipoPreco: "fixo" }, { tipoPreco: "a_partir_de" })])).toEqual([
      { rotulo: "Corte: forma de cobrança", antes: "preço fixo", depois: "a partir de" },
    ]);
    expect(
      descreverItens([corte({ tipoPreco: "a_partir_de" }, { tipoPreco: "sob_orcamento" })]),
    ).toEqual([
      { rotulo: "Corte: forma de cobrança", antes: "a partir de", depois: "sob orçamento" },
    ]);
    expect(descreverItens([corte({ ativo: true }, { ativo: false })])).toEqual([
      { rotulo: "Corte: situação", antes: "ativo", depois: "desativado" },
    ]);
    expect(
      descreverItens([
        {
          alvo: "servico_equipe",
          id: ID1,
          nome: "Corte",
          antes: [],
          depois: [ID2, ID3],
          nomes: ["Ju", "Ana"],
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Corte: quem faz", antes: "ninguém", depois: "Ju, Ana" }]);
    expect(
      descreverItens([
        {
          alvo: "regras",
          antes: { descontoMaximoPct: 10 },
          depois: { descontoMaximoPct: 15 },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Desconto máximo da empresa", antes: "10 %", depois: "15 %" }]);
    expect(
      descreverItens([
        {
          alvo: "secretaria",
          antes: { nomeAtendente: null },
          depois: { nomeAtendente: "Ana" },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Nome da atendente", antes: "sem nome", depois: "Ana" }]);
    expect(
      descreverItens([
        {
          alvo: "secretaria",
          antes: { informarPrecos: true },
          depois: { informarPrecos: false },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Informar preços", antes: "sim", depois: "não" }]);
    expect(
      descreverItens([
        {
          alvo: "secretaria",
          antes: { tom: "informal" },
          depois: { tom: "formal" },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Tom", antes: "informal", depois: "formal" }]);
    expect(
      descreverItens([
        {
          alvo: "secretaria",
          antes: { informacoesNegocio: null },
          depois: { informacoesNegocio: "Abrimos cedo" },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Informações do negócio", antes: "vazio", depois: "Abrimos cedo" }]);
    expect(
      descreverItens([
        {
          alvo: "empresa",
          antes: { endereco: null },
          depois: { endereco: "Rua A" },
        } as ItemMudanca,
      ]),
    ).toEqual([{ rotulo: "Endereço", antes: "sem endereço", depois: "Rua A" }]);
  });
});

describe("MP-D14 inverterItens (Anexo C: preço zero também volta)", () => {
  it("preço: antes e depois trocados", () => {
    expect(inverterItens(precoDoCorte())).toEqual([
      corte({ precoCentavos: 5500 }, { precoCentavos: 5000 }),
    ]);
  });

  it("criação com equipe: vira só {ativo: true} para {ativo: false}, sem a equipe", () => {
    const invertido = inverterItens([
      criado("Sobrancelha", {}),
      {
        alvo: "servico_equipe",
        id: ID1,
        nome: "Sobrancelha",
        antes: [],
        depois: [ID3],
        nomes: ["Ju"],
      } as ItemMudanca,
    ]);
    expect(invertido).toEqual([
      {
        alvo: "servico",
        id: ID1,
        nome: "Sobrancelha",
        antes: { ativo: true },
        depois: { ativo: false },
      },
    ]);
    expect(lerItens(invertido)).not.toBeNull();
  });

  it("horário: antes e depois trocados", () => {
    expect(inverterItens([horario(6, [], [{ inicio: "09:00", fim: "12:00" }])])).toEqual([
      horario(6, [{ inicio: "09:00", fim: "12:00" }], []),
    ]);
  });

  it("em todos, lerItens do resultado não é nulo; preço 0 para 5500 invertido passa (Anexo C)", () => {
    for (const lista of [valido().filter((i) => i.alvo !== "servico_equipe"), precoDoCorte()]) {
      expect(lerItens(inverterItens(lista))).not.toBeNull();
    }
    const zeroParaCinco = [corte({ precoCentavos: 0 }, { precoCentavos: 5500 })];
    const invertido = inverterItens(zeroParaCinco);
    expect(lerItens(invertido)).toEqual(invertido);
    // O desfazer não passa por tipoAceitaItens (só preparar e aplicar): a volta a zero é válida.
    expect(tipoAceitaItens("mudar_preco", invertido)).toBe(false);
  });
});

describe("MP-D15 resumoDoDesfazer", () => {
  it("o preço invertido: 'Desfazer: Corte: preço, de R$ 55,00 para R$ 50,00.'", () => {
    expect(resumoDoDesfazer(inverterItens(precoDoCorte()))).toBe(
      "Desfazer: Corte: preço, de R$ 55,00 para R$ 50,00.",
    );
  });

  it("uma lista que passa de 4.000 caracteres corta em 3.999 e põe '…' (4.000 no total)", () => {
    // 20 renomeações de 120 letras: cada linha tem ~270 caracteres, e o total passa de 4.000.
    const longo = Array.from({ length: 20 }, (_, i) =>
      corte(
        { nome: "a".repeat(120) },
        { nome: "b".repeat(120) },
        {
          id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
          nome: "c".repeat(120),
        },
      ),
    );
    const resumo = resumoDoDesfazer(inverterItens(longo));
    expect([...resumo]).toHaveLength(4000);
    expect(resumo.endsWith("…")).toBe(true);
  });
});

/** Um id de teste, canônico (minúsculas, v4), de 1 a 20 (cabe em `servico` ou em `profissional`). */
const idDeTeste = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("MP-D16 (C5) limites de lerItens e tipoAceitaItens que nenhum teste fixava", () => {
  it("equipe com 21 profissionais: null; com 20: aceita", () => {
    const equipe = (n: number): ItemMudanca =>
      ({
        alvo: "servico_equipe",
        id: ID1,
        nome: "Sobrancelha",
        antes: [],
        depois: Array.from({ length: n }, (_, i) => idDeTeste(i + 1)),
        nomes: Array.from({ length: n }, (_, i) => `Pessoa ${i + 1}`),
      }) as ItemMudanca;
    expect(lerItens([equipe(21)])).toBeNull();
    expect(lerItens([equipe(20)])).not.toBeNull();
  });

  it("id do serviço que não é UUID canônico: null; id de profissional que não é UUID: null", () => {
    expect(
      lerItens([corte({ precoCentavos: 5000 }, { precoCentavos: 5500 }, { id: "ABC" })]),
    ).toBeNull();
    expect(
      lerItens([
        {
          alvo: "servico_equipe",
          id: ID1,
          nome: "Sobrancelha",
          antes: [],
          depois: ["00000000-0000-4000-8000-00000000000C"],
          nomes: ["Ju"],
        } as ItemMudanca,
      ]),
    ).toBeNull();
  });

  it("dia 7 e dia -1 do horário: null; dia 6 aceita", () => {
    const aberto = [{ inicio: "09:00", fim: "12:00" }];
    expect(lerItens([horario(7, [], aberto)])).toBeNull();
    expect(lerItens([horario(-1, [], aberto)])).toBeNull();
    expect(lerItens([horario(6, [], aberto)])).not.toBeNull();
  });

  it("equipe de outro serviço na criação: criar_servico recusa", () => {
    expect(
      tipoAceitaItens("criar_servico", [
        criado("Sobrancelha", {}),
        {
          alvo: "servico_equipe",
          id: ID2,
          nome: "Sobrancelha",
          antes: [],
          depois: [ID3],
          nomes: ["Ju"],
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });

  it("duração do serviço criado de 4 e de 721 minutos: null; preço de 100000001 no criado: null", () => {
    expect(lerItens([criado("Sobrancelha", { duracaoMin: 4 })])).toBeNull();
    expect(lerItens([criado("Sobrancelha", { duracaoMin: 721 })])).toBeNull();
    expect(lerItens([criado("Sobrancelha", { precoCentavos: 100_000_001 })])).toBeNull();
    expect(
      lerItens([criado("Sobrancelha", { duracaoMin: 5, precoCentavos: 100_000_000 })]),
    ).not.toBeNull();
  });

  it("antes de um serviço editado com valor fora da regra (preço -1, duração 3): null", () => {
    expect(lerItens([corte({ precoCentavos: -1 }, { precoCentavos: 5500 })])).toBeNull();
    expect(lerItens([corte({ duracaoMin: 3 }, { duracaoMin: 45 })])).toBeNull();
  });

  it("nomes da equipe: vazio ou com 121 letras: null", () => {
    const equipe = (nome: string): ItemMudanca =>
      ({
        alvo: "servico_equipe",
        id: ID1,
        nome: "Sobrancelha",
        antes: [],
        depois: [ID3],
        nomes: [nome],
      }) as ItemMudanca;
    expect(lerItens([equipe("")])).toBeNull();
    expect(lerItens([equipe("x".repeat(121))])).toBeNull();
    expect(lerItens([equipe("Ju")])).not.toBeNull();
  });

  it("criar_servico com um item a mais além do serviço e da equipe: recusa", () => {
    expect(
      tipoAceitaItens("criar_servico", [
        criado("Sobrancelha", {}),
        horario(6, [], [{ inicio: "09:00", fim: "12:00" }]),
      ]),
    ).toBe(false);
  });

  it("mudar_servico com um serviço criado (antes null): recusa", () => {
    expect(tipoAceitaItens("mudar_servico", [criado("Sobrancelha", {})])).toBe(false);
  });

  it("desconto do serviço de 101 %: null; de 100 %: aceita", () => {
    expect(lerItens([corte({ descontoMaximoPct: 101 }, { descontoMaximoPct: 15 })])).toBeNull();
    expect(lerItens([corte({ descontoMaximoPct: 15 }, { descontoMaximoPct: 100 })])).not.toBeNull();
  });

  it("sugestão 6: na criação, o rótulo (item.nome) tem de ser o nome gravado (depois.nome)", () => {
    expect(lerItens([criado("Barba", { nome: "Outro nome" })])).toBeNull();
    expect(lerItens([criado("Barba", {})])).not.toBeNull();
  });

  it("sugestão 6: criar_servico recusa equipe com nome diferente do serviço criado", () => {
    expect(
      tipoAceitaItens("criar_servico", [
        criado("Sobrancelha", {}),
        {
          alvo: "servico_equipe",
          id: ID1,
          nome: "Outro nome",
          antes: [],
          depois: [ID3],
          nomes: ["Ju"],
        } as ItemMudanca,
      ]),
    ).toBe(false);
    expect(
      tipoAceitaItens("criar_servico", [
        criado("Sobrancelha", {}),
        {
          alvo: "servico_equipe",
          id: ID1,
          nome: "Sobrancelha",
          antes: [],
          depois: [ID3],
          nomes: ["Ju"],
        } as ItemMudanca,
      ]),
    ).toBe(true);
  });
});

describe("MP-D9 (rodada 2, C5) id do serviço e mudar_servico só com serviço existente", () => {
  it("serviço com id que não é uuid: lerItens recusa (null)", () => {
    const item = {
      alvo: "servico",
      id: "nao-e-uuid",
      nome: "Corte",
      antes: { precoCentavos: 5000 },
      depois: { precoCentavos: 5500 },
    } as ItemMudanca;
    expect(lerItens([item])).toBeNull();
  });

  it("equipe com id de serviço ou de profissional que não é uuid: lerItens recusa (null)", () => {
    const equipe = (id: string, depois: string[]) =>
      ({
        alvo: "servico_equipe",
        id,
        nome: "Sobrancelha",
        antes: [],
        depois,
        nomes: depois.map(() => "Ju"),
      }) as ItemMudanca;
    expect(lerItens([equipe("nao-e-uuid", [ID3])])).toBeNull();
    expect(lerItens([equipe(ID1, ["nao-e-uuid"])])).toBeNull();
  });

  it("mudar_servico recusa o item de serviço criado (antes null), mesmo com campos permitidos", () => {
    const criadoSoCampos = {
      alvo: "servico",
      id: ID1,
      nome: "Sobrancelha",
      antes: null,
      depois: { nome: "Sobrancelha", duracaoMin: 10 },
    } as ItemMudanca;
    expect(tipoAceitaItens("mudar_servico", [criadoSoCampos])).toBe(false);
  });
});

describe("MP-D10b (T4) um campo a mais, em cada tipo, recusa", () => {
  it("mudar_desconto: descontoMaximoPct e precoCentavos juntos no serviço são recusados", () => {
    expect(
      tipoAceitaItens("mudar_desconto", [
        corte(
          { descontoMaximoPct: 10, precoCentavos: 5000 },
          { descontoMaximoPct: 15, precoCentavos: 5500 },
        ),
      ]),
    ).toBe(false);
  });

  it("mudar_preco: o preço com um nome no mesmo item é recusado", () => {
    expect(
      tipoAceitaItens("mudar_preco", [
        corte({ precoCentavos: 5000, nome: "Corte" }, { precoCentavos: 5500, nome: "Corte" }),
      ]),
    ).toBe(false);
  });

  it("criar_servico: um item de horário a mais, com o serviço novo e a equipe, é recusado", () => {
    const equipe = {
      alvo: "servico_equipe",
      id: ID1,
      nome: "Sobrancelha",
      antes: [],
      depois: [ID3],
      nomes: ["Ju"],
    } as ItemMudanca;
    expect(
      tipoAceitaItens("criar_servico", [
        criado("Sobrancelha", {}),
        equipe,
        horario(6, [], [{ inicio: "09:00", fim: "12:00" }]),
      ]),
    ).toBe(false);
  });

  it("mudar_servico: a duração com o preço no mesmo item é recusada", () => {
    expect(
      tipoAceitaItens("mudar_servico", [
        corte({ duracaoMin: 30, precoCentavos: 5000 }, { duracaoMin: 45, precoCentavos: 5500 }),
      ]),
    ).toBe(false);
  });

  it("mudar_horario: um item de serviço junto com o horário é recusado", () => {
    expect(
      tipoAceitaItens("mudar_horario", [
        horario(6, [], [{ inicio: "09:00", fim: "12:00" }]),
        corte({ precoCentavos: 5000 }, { precoCentavos: 5500 }),
      ]),
    ).toBe(false);
  });

  it("mudar_informacao: as informações do negócio com o tom no mesmo item são recusadas", () => {
    expect(
      tipoAceitaItens("mudar_informacao", [
        {
          alvo: "secretaria",
          antes: { informacoesNegocio: "a", tom: "informal" },
          depois: { informacoesNegocio: "b", tom: "formal" },
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });

  it("mudar_atendimento: o tom com as informações do negócio no mesmo item é recusado", () => {
    expect(
      tipoAceitaItens("mudar_atendimento", [
        {
          alvo: "secretaria",
          antes: { tom: "informal", informacoesNegocio: "a" },
          depois: { tom: "formal", informacoesNegocio: "b" },
        } as ItemMudanca,
      ]),
    ).toBe(false);
  });

  /** Um valor diferente de cada lado para cada campo que um item de mudança pode levar. */
  const VALORES: Record<string, readonly [unknown, unknown]> = {
    precoCentavos: [5000, 5500],
    tipoPreco: ["fixo", "a_partir_de"],
    nome: ["Corte", "Corte masculino"],
    duracaoMin: [30, 45],
    ativo: [true, false],
    descontoMaximoPct: [10, 15],
    informacoesNegocio: ["a", "b"],
    tom: ["informal", "formal"],
    informarPrecos: [true, false],
    nomeAtendente: ["Ana", "Bia"],
  };
  const TIPOS_DE_SECRETARIA: readonly TipoMudanca[] = ["mudar_informacao", "mudar_atendimento"];

  /** Um item do tipo com os campos dados (serviço, ou secretária nos dois tipos de texto). */
  function itemCom(tipo: TipoMudanca, campos: readonly string[]): ItemMudanca {
    const antes = Object.fromEntries(campos.map((c) => [c, VALORES[c]?.[0]]));
    const depois = Object.fromEntries(campos.map((c) => [c, VALORES[c]?.[1]]));
    return TIPOS_DE_SECRETARIA.includes(tipo)
      ? ({ alvo: "secretaria", antes, depois } as ItemMudanca)
      : corte(antes, depois);
  }

  // Tabela por tipo e campo (sugestão 3 da revisão 3): cada campo que o tipo não aceita, junto de
  // um campo que ele aceita, é recusado; o campo aceito sozinho passa (o item de teste é válido).
  it.each([
    ["mudar_preco", "precoCentavos", "nome"],
    ["mudar_preco", "precoCentavos", "duracaoMin"],
    ["mudar_preco", "precoCentavos", "ativo"],
    ["mudar_preco", "precoCentavos", "descontoMaximoPct"],
    ["mudar_servico", "nome", "precoCentavos"],
    ["mudar_servico", "nome", "tipoPreco"],
    ["mudar_servico", "nome", "descontoMaximoPct"],
    ["mudar_desconto", "descontoMaximoPct", "precoCentavos"],
    ["mudar_desconto", "descontoMaximoPct", "tipoPreco"],
    ["mudar_desconto", "descontoMaximoPct", "nome"],
    ["mudar_desconto", "descontoMaximoPct", "duracaoMin"],
    ["mudar_desconto", "descontoMaximoPct", "ativo"],
    ["mudar_informacao", "informacoesNegocio", "tom"],
    ["mudar_informacao", "informacoesNegocio", "informarPrecos"],
    ["mudar_informacao", "informacoesNegocio", "nomeAtendente"],
    ["mudar_atendimento", "tom", "informacoesNegocio"],
  ] as const)(
    "MP-D10b (sugestão 3) %s: %s passa sozinho e recusa com %s no mesmo item",
    (tipo, aceito, extra) => {
      expect(tipoAceitaItens(tipo, [itemCom(tipo, [aceito])])).toBe(true);
      expect(tipoAceitaItens(tipo, [itemCom(tipo, [aceito, extra])])).toBe(false);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// Fatia 2.1c-2 PR B, etapa 1 (MP-D, acréscimos): profissional, perguntas por serviço, ligar e
// desligar a secretária, e os textos do modo dono dos tipos novos.
// ---------------------------------------------------------------------------------------------

/** UUID v4 canônico e distinto a cada chamada (para listas grandes). */
const uuids = (n: number): string[] => Array.from({ length: n }, () => randomUUID());

const SERVICO_A = { id: ID1, nome: "Corte" };
const SERVICO_B = { id: ID2, nome: "Barba" };

const profissionalCriado = (nome: string, servicos: object[], id = ID3): ItemMudanca =>
  ({ alvo: "profissional", id, nome, antes: null, depois: { nome, servicos } }) as ItemMudanca;

const profissionalVinculos = (antes: object[], depois: object[], id = ID3): ItemMudanca =>
  ({
    alvo: "profissional",
    id,
    nome: "Ju",
    antes: { servicos: antes },
    depois: { servicos: depois },
  }) as ItemMudanca;

const profissionalSituacao = (antes: boolean, depois: boolean, id = ID3): ItemMudanca =>
  ({
    alvo: "profissional",
    id,
    nome: "Ju",
    antes: { ativo: antes },
    depois: { ativo: depois },
  }) as ItemMudanca;

const perguntas = (antes: string[], depois: string[], id = ID2, nome = "Coloração"): ItemMudanca =>
  ({ alvo: "servico_perguntas", id, nome, antes, depois }) as ItemMudanca;

const ligada = (antes: boolean, depois: boolean): ItemMudanca =>
  ({ alvo: "secretaria", antes: { ligada: antes }, depois: { ligada: depois } }) as ItemMudanca;

describe("MP-D17 profissional criado", () => {
  it("normal: aceita, volta igual, e o histórico diz 'Profissional novo: Ju', 'não existia', 'faz Corte, Barba'", () => {
    const item = profissionalCriado("Ju", [SERVICO_A, SERVICO_B]);
    expect(lerItens([item])).toEqual([item]);
    expect(descreverItens([item])).toEqual([
      { rotulo: "Profissional novo: Ju", antes: "não existia", depois: "faz Corte, Barba" },
    ]);
  });

  it("100 serviços aceita; 101 recusa; nenhum serviço recusa", () => {
    const cem = uuids(100).map((id, i) => ({ id, nome: `Serviço ${i}` }));
    expect(lerItens([profissionalCriado("Ju", cem)])).not.toBeNull();
    const cento_e_um = uuids(101).map((id, i) => ({ id, nome: `Serviço ${i}` }));
    expect(lerItens([profissionalCriado("Ju", cento_e_um)])).toBeNull();
    expect(lerItens([profissionalCriado("Ju", [])])).toBeNull();
  });

  it("o nome do item tem de ser o do cadastro; id repetido, id que não é uuid e nome de serviço inválido recusam", () => {
    expect(
      lerItens([{ ...profissionalCriado("Ju", [SERVICO_A]), nome: "Joana" } as ItemMudanca]),
    ).toBeNull();
    expect(lerItens([profissionalCriado("Ju", [SERVICO_A, SERVICO_A])])).toBeNull();
    expect(lerItens([profissionalCriado("Ju", [{ id: "nao-uuid", nome: "Corte" }])])).toBeNull();
    expect(lerItens([profissionalCriado("Ju", [{ id: ID1, nome: "   " }])])).toBeNull();
    expect(lerItens([profissionalCriado("   ", [SERVICO_A])])).toBeNull();
  });

  it("como mudar_equipe: aceita; criado sem serviço não", () => {
    expect(tipoAceitaItens("mudar_equipe", [profissionalCriado("Ju", [SERVICO_A])])).toBe(true);
  });
});

describe("MP-D18 profissional com os vínculos trocados", () => {
  it("normal: aceita; o histórico diz 'Ju: serviços', 'Corte', 'Corte, Barba'", () => {
    const item = profissionalVinculos([SERVICO_A], [SERVICO_A, SERVICO_B]);
    expect(lerItens([item])).not.toBeNull();
    expect(descreverItens([item])).toEqual([
      { rotulo: "Ju: serviços", antes: "Corte", depois: "Corte, Barba" },
    ]);
  });

  it("lista vazia no antes é 'nenhum' no texto e aceita; os dois lados vazios não são uma mudança", () => {
    const item = profissionalVinculos([], [SERVICO_A]);
    expect(lerItens([item])).not.toBeNull();
    expect(descreverItens([item])[0]?.antes).toBe("nenhum");
    expect(lerItens([profissionalVinculos([], [])])).toBeNull();
  });

  it("os dois lados com o mesmo conjunto de ids, em outra ordem, são recusados", () => {
    expect(
      lerItens([profissionalVinculos([SERVICO_A, SERVICO_B], [SERVICO_B, SERVICO_A])]),
    ).toBeNull();
  });

  it("100 de cada lado aceita; 101 recusa", () => {
    const ids = uuids(101).map((id, i) => ({ id, nome: `S${i}` }));
    expect(lerItens([profissionalVinculos(ids.slice(0, 100), ids.slice(1, 101))])).not.toBeNull();
    expect(lerItens([profissionalVinculos(ids.slice(0, 101), ids.slice(0, 1))])).toBeNull();
    expect(lerItens([profissionalVinculos(ids.slice(0, 1), ids.slice(0, 101))])).toBeNull();
  });

  it("id repetido na lista e id que não é uuid recusam", () => {
    expect(lerItens([profissionalVinculos([SERVICO_A, SERVICO_A], [SERVICO_B])])).toBeNull();
    expect(lerItens([profissionalVinculos([{ id: "x", nome: "Corte" }], [SERVICO_B])])).toBeNull();
  });

  it("como mudar_equipe: só aceita com algum serviço depois", () => {
    expect(tipoAceitaItens("mudar_equipe", [profissionalVinculos([SERVICO_A], [SERVICO_B])])).toBe(
      true,
    );
    expect(tipoAceitaItens("mudar_equipe", [profissionalVinculos([SERVICO_A], [])])).toBe(false);
  });
});

describe("MP-D19 profissional: situação (ativo ou desativado)", () => {
  it("muda de verdade aceita; igual recusa; o texto é 'ativo' e 'desativado'", () => {
    const item = profissionalSituacao(true, false);
    expect(lerItens([item])).not.toBeNull();
    expect(descreverItens([item])).toEqual([
      { rotulo: "Ju: situação", antes: "ativo", depois: "desativado" },
    ]);
    expect(lerItens([profissionalSituacao(true, true)])).toBeNull();
  });

  it("como mudar_equipe: recusa (ninguém fica sem serviço por mensagem)", () => {
    expect(tipoAceitaItens("mudar_equipe", [profissionalSituacao(true, false)])).toBe(false);
  });

  it("o desfazer do profissional criado é a situação: {ativo: true} para {ativo: false}, e o item volta válido", () => {
    const criado = profissionalCriado("Ju", [SERVICO_A]);
    const desfeito = inverterItens([criado]);
    expect(desfeito).toEqual([
      {
        alvo: "profissional",
        id: ID3,
        nome: "Ju",
        antes: { ativo: true },
        depois: { ativo: false },
      },
    ]);
    expect(lerItens(desfeito)).not.toBeNull();
  });
});

describe("MP-D20 perguntas antes do orçamento de um serviço", () => {
  it("normal: aceita; o histórico diz 'Coloração: perguntas antes do orçamento', 'nenhuma', 'Já tem tinta?; Que cor você quer?'", () => {
    const item = perguntas([], ["Já tem tinta?", "Que cor você quer?"]);
    expect(lerItens([item])).not.toBeNull();
    expect(descreverItens([item])).toEqual([
      {
        rotulo: "Coloração: perguntas antes do orçamento",
        antes: "nenhuma",
        depois: "Já tem tinta?; Que cor você quer?",
      },
    ]);
  });

  it("a ordem conta: as mesmas perguntas em outra ordem são uma mudança; lados iguais, não", () => {
    expect(lerItens([perguntas(["a?", "b?"], ["b?", "a?"])])).not.toBeNull();
    expect(lerItens([perguntas(["a?", "b?"], ["a?", "b?"])])).toBeNull();
    expect(lerItens([perguntas([], [])])).toBeNull();
  });

  it("5 perguntas aceita; 6 recusa, de qualquer lado", () => {
    const cinco = ["a?", "b?", "c?", "d?", "e?"];
    expect(lerItens([perguntas([], cinco)])).not.toBeNull();
    expect(lerItens([perguntas([], [...cinco, "f?"])])).toBeNull();
    expect(lerItens([perguntas([...cinco, "f?"], [])])).toBeNull();
  });

  it("uma pergunta vazia, com espaço nas pontas ou com mais de 200 letras recusa (a lista não é canônica)", () => {
    expect(lerItens([perguntas([], ["a?", ""])])).toBeNull();
    expect(lerItens([perguntas([], [" a? "])])).toBeNull();
    expect(lerItens([perguntas([], ["x".repeat(201)])])).toBeNull();
  });

  it("3.000 bytes por lado aceita. O limite de 3.001 não se alcança por lista canônica: 5 perguntas de 200 letras dão no máximo 3.000 bytes", () => {
    const cincoDeDuzentas = Array.from({ length: 5 }, () => "€".repeat(200));
    expect(new TextEncoder().encode(cincoDeDuzentas.join("")).length).toBe(3000);
    expect(lerItens([perguntas([], cincoDeDuzentas)])).not.toBeNull();
    const seisDeDuzentas = Array.from({ length: 6 }, () => "€".repeat(200));
    expect(lerItens([perguntas([], seisDeDuzentas)])).toBeNull();
  });

  it("como mudar_perguntas: só perguntas; com um item de outro alvo, não", () => {
    expect(tipoAceitaItens("mudar_perguntas", [perguntas([], ["Que cor?"])])).toBe(true);
    expect(
      tipoAceitaItens("mudar_perguntas", [perguntas([], ["Que cor?"]), ligada(false, true)]),
    ).toBe(false);
  });
});

describe("MP-D21 tipoAceitaItens dos 4 tipos novos, com limites", () => {
  const criadoComEquipe = (i: number): ItemMudanca[] => {
    const id = uuids(1)[0] as string;
    return [
      {
        alvo: "servico",
        id,
        nome: `Serviço ${i}`,
        antes: null,
        depois: { nome: `Serviço ${i}`, duracaoMin: 30, precoCentavos: 5000, tipoPreco: "fixo" },
      } as ItemMudanca,
      {
        alvo: "servico_equipe",
        id,
        nome: `Serviço ${i}`,
        antes: [],
        depois: [ID3],
        nomes: ["Ju"],
      } as ItemMudanca,
    ];
  };
  const criadoSemEquipe = (i: number): ItemMudanca =>
    ({
      alvo: "servico",
      id: uuids(1)[0],
      nome: `Serviço ${i}`,
      antes: null,
      depois: { nome: `Serviço ${i}`, duracaoMin: 30, precoCentavos: 5000, tipoPreco: "fixo" },
    }) as ItemMudanca;

  it("criar_servicos: 1 serviço, com ou sem equipe, aceita; 10 com equipe (20 itens) passam; 11 com equipe (22) recusam na leitura", () => {
    expect(tipoAceitaItens("criar_servicos", [criadoSemEquipe(1)])).toBe(true);
    expect(tipoAceitaItens("criar_servicos", criadoComEquipe(1))).toBe(true);
    const dez = Array.from({ length: 10 }, (_, i) => criadoComEquipe(i)).flat();
    expect(dez).toHaveLength(20);
    expect(lerItens(dez)).not.toBeNull();
    expect(tipoAceitaItens("criar_servicos", dez)).toBe(true);
    const onze = Array.from({ length: 11 }, (_, i) => criadoComEquipe(i)).flat();
    expect(lerItens(onze)).toBeNull();
  });

  it("criar_servicos: 11 serviços sem equipe (11 itens) recusa; equipe de serviço fora da lista recusa; outro item junto recusa", () => {
    const onzeSemEquipe = Array.from({ length: 11 }, (_, i) => criadoSemEquipe(i));
    expect(tipoAceitaItens("criar_servicos", onzeSemEquipe)).toBe(false);
    const [criado, equipe] = criadoComEquipe(1) as [ItemMudanca, ItemMudanca];
    expect(tipoAceitaItens("criar_servicos", [equipe, criadoSemEquipe(2)])).toBe(false);
    expect(
      tipoAceitaItens("criar_servicos", [criado, equipe, profissionalSituacao(true, false)]),
    ).toBe(false);
    expect(tipoAceitaItens("criar_servicos", [])).toBe(false);
  });

  it("mudar_equipe: 1 profissional criado ou vínculos com algum serviço; 10 aceitam; 11 recusam; vazio recusa", () => {
    const dez = Array.from({ length: 10 }, () =>
      profissionalVinculos([SERVICO_A], [SERVICO_B], uuids(1)[0]),
    );
    expect(tipoAceitaItens("mudar_equipe", dez)).toBe(true);
    const onze = Array.from({ length: 11 }, () =>
      profissionalVinculos([SERVICO_A], [SERVICO_B], uuids(1)[0]),
    );
    expect(tipoAceitaItens("mudar_equipe", onze)).toBe(false);
    expect(tipoAceitaItens("mudar_equipe", [])).toBe(false);
  });

  it("mudar_equipe: serviço ou secretária junto recusam", () => {
    expect(
      tipoAceitaItens("mudar_equipe", [profissionalCriado("Ju", [SERVICO_A]), ligada(false, true)]),
    ).toBe(false);
  });

  it("ligar_secretaria: um item só com ligada, nos dois sentidos; dois itens ou nenhum recusam", () => {
    expect(tipoAceitaItens("ligar_secretaria", [ligada(false, true)])).toBe(true);
    expect(tipoAceitaItens("ligar_secretaria", [ligada(true, false)])).toBe(true);
    expect(tipoAceitaItens("ligar_secretaria", [ligada(false, true), ligada(false, true)])).toBe(
      false,
    );
    expect(tipoAceitaItens("ligar_secretaria", [])).toBe(false);
    const comNome = {
      alvo: "secretaria",
      antes: { ligada: false, nomeAtendente: "Ana" },
      depois: { ligada: true, nomeAtendente: "Bia" },
    } as ItemMudanca;
    expect(tipoAceitaItens("ligar_secretaria", [comNome])).toBe(false);
  });

  it("os 7 antigos recusam ligada e os alvos novos (profissional e perguntas)", () => {
    const antigos = TIPOS_MUDANCA.slice(0, 7);
    expect(antigos).toHaveLength(7);
    const novos = [profissionalSituacao(true, false), perguntas([], ["Que cor?"])];
    for (const tipo of antigos) {
      expect(tipoAceitaItens(tipo, [ligada(false, true)]), tipo).toBe(false);
      for (const item of novos) {
        expect(tipoAceitaItens(tipo, [item]), tipo).toBe(false);
      }
    }
  });
});

describe("MP-D22 mexeEmDinheiro dos itens novos", () => {
  it("serviço criado: sim (já era); profissional, perguntas e ligada: não", () => {
    expect(mexeEmDinheiro([criadoComDinheiro()])).toBe(true);
    expect(mexeEmDinheiro([profissionalCriado("Ju", [SERVICO_A])])).toBe(false);
    expect(mexeEmDinheiro([profissionalVinculos([SERVICO_A], [SERVICO_B])])).toBe(false);
    expect(mexeEmDinheiro([profissionalSituacao(true, false)])).toBe(false);
    expect(mexeEmDinheiro([perguntas([], ["Que cor?"])])).toBe(false);
    expect(mexeEmDinheiro([ligada(false, true)])).toBe(false);
  });
});

function criadoComDinheiro(): ItemMudanca {
  return {
    alvo: "servico",
    id: ID1,
    nome: "Sobrancelha",
    antes: null,
    depois: { nome: "Sobrancelha", duracaoMin: 10, precoCentavos: 1500, tipoPreco: "fixo" },
  } as ItemMudanca;
}

describe("MP-D23 descreverItens da secretária (ligada) e do desfazer", () => {
  it("ligada: 'Secretária', 'desligada' para 'ligada' (e o contrário no desfazer)", () => {
    expect(descreverItens([ligada(false, true)])).toEqual([
      { rotulo: "Secretária", antes: "desligada", depois: "ligada" },
    ]);
    expect(descreverItens(inverterItens([ligada(false, true)]))).toEqual([
      { rotulo: "Secretária", antes: "ligada", depois: "desligada" },
    ]);
  });

  it("perguntas: o desfazer troca os lados; a lista vazia no texto é 'nenhuma'", () => {
    const item = perguntas(["Que cor?"], []);
    expect(descreverItens([item])[0]?.depois).toBe("nenhuma");
    expect(inverterItens([item])).toEqual([
      { alvo: "servico_perguntas", id: ID2, nome: "Coloração", antes: [], depois: ["Que cor?"] },
    ]);
    expect(lerItens(inverterItens([item]))).not.toBeNull();
  });
});

describe("MP-D24 chave de duplicidade dos itens novos", () => {
  it("o mesmo profissional duas vezes (criado e situação), e as mesmas perguntas duas vezes: null", () => {
    expect(
      lerItens([profissionalCriado("Ju", [SERVICO_A]), profissionalSituacao(true, false)]),
    ).toBeNull();
    expect(lerItens([perguntas([], ["a?"]), perguntas(["a?"], [])])).toBeNull();
  });

  it("campo a mais no item novo (ex.: ativo junto dos serviços) recusa", () => {
    expect(
      lerItens([
        {
          ...profissionalVinculos([SERVICO_A], [SERVICO_B]),
          depois: { servicos: [SERVICO_B], ativo: true },
        } as unknown as ItemMudanca,
      ]),
    ).toBeNull();
  });
});

describe("MP-D25 textos do modo dono dos tipos novos (dominio/modo-dono.ts)", () => {
  it("minimo_incompleto: o texto exato, sem ponto duplo", () => {
    expect(textoDaFalha("minimo_incompleto")).toBe(
      "Não deu: ainda falta completar o básico para eu poder atender. Veja o que falta em Secretária, no painel. Nada foi gravado.",
    );
    expect(textoDaFalha("minimo_incompleto")).not.toMatch(/\.\./);
  });

  it("nome_repetido: em mudar_equipe diz 'profissional'; sem tipo e nos outros tipos, igual a antes", () => {
    expect(textoDaFalha("nome_repetido", "mudar_equipe")).toBe(
      "Não deu: já existe um profissional com esse nome. Nada foi gravado.",
    );
    expect(textoDaFalha("nome_repetido")).toBe(
      "Não deu: já existe um serviço com esse nome. Nada foi gravado.",
    );
    expect(textoDaFalha("nome_repetido", "criar_servicos")).toBe(
      "Não deu: já existe um serviço com esse nome. Nada foi gravado.",
    );
    expect(textoDaFalha("ocupado", "mudar_equipe")).toBe(textoDaFalha("ocupado"));
  });

  it("sucesso dos 4 tipos novos: 'Pronto, mudança gravada'; o 'sim' extra de ligar_secretaria é vazio (desligar também usa o tipo)", () => {
    for (const tipo of [
      "criar_servicos",
      "mudar_equipe",
      "mudar_perguntas",
      "ligar_secretaria",
    ] as const) {
      expect(textoDoSucesso(tipo, "X")).toBe("Pronto, mudança gravada: X.");
      expect(PALAVRAS_EXTRAS_DO_SIM[tipo]).toEqual([]);
    }
  });
});

describe("MP-D20 (C8, revisão 1): ligar_secretaria só com 'ligada'; criar_servicos com a equipe do mesmo nome", () => {
  it("ligar_secretaria: 'tom' junto com 'ligada' recusa; só 'ligada' passa", () => {
    const secretaria = (antes: object, depois: object) =>
      [{ alvo: "secretaria", antes, depois }] as ItemMudanca[];
    expect(
      tipoAceitaItens("ligar_secretaria", secretaria({ ligada: false }, { ligada: true })),
    ).toBe(true);
    expect(
      tipoAceitaItens(
        "ligar_secretaria",
        secretaria({ ligada: false, tom: "informal" }, { ligada: true, tom: "formal" }),
      ),
    ).toBe(false);
  });

  it("criar_servicos: a equipe tem o id e o nome do serviço criado; outro nome recusa", () => {
    const equipe = (nome: string) =>
      ({
        alvo: "servico_equipe",
        id: ID1,
        nome,
        antes: [],
        depois: [ID3],
        nomes: ["Ju"],
      }) as ItemMudanca;
    expect(
      tipoAceitaItens("criar_servicos", [criado("Sobrancelha", {}), equipe("Sobrancelha")]),
    ).toBe(true);
    expect(tipoAceitaItens("criar_servicos", [criado("Sobrancelha", {}), equipe("Barba")])).toBe(
      false,
    );
  });
});
