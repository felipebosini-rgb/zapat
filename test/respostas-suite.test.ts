import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { AJUDA, ErroDeArgumento, lerArgumentos } from "../suite/argumentos.ts";
import { ehNomeDeConjunto, NOMES_DE_CONJUNTO, roteirosDoConjunto } from "../suite/conjuntos.ts";
import type { DiaDaSuite } from "../suite/datas.ts";
import { executarRoteiro } from "../suite/executor.ts";
import { classificarBarrada } from "../suite/guarda-padroes.ts";
import { executarPlano } from "../suite/rodar.ts";
import { ROTEIROS_RESPOSTAS } from "../suite/roteiros-respostas/index.ts";
import type {
  ContextoRoteiro,
  ConversaLida,
  Mundo,
  ResultadoDoRoteiro,
  Variante,
} from "../suite/tipos.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import { criarModeloFalso, ferramenta, texto } from "./ajudantes/modelo-falso.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

/**
 * O conjunto `respostas` (etapa 4 da PR B): os 4 roteiros das respostas guardadas do negócio, o
 * `--repeticoes`, e as verificações de cada roteiro com um resultado bom e um ruim para cada
 * critério (e um degenerado, sem nenhuma resposta). Os roteiros rodam também contra o banco, com o
 * modelo falso, para provar a ligação (o bloco no contexto, a pergunta lida e decifrada).
 */

const roteiroRes = (n: string) => {
  const r = ROTEIROS_RESPOSTAS.find((x) => x.nome.startsWith(`res-${n}-`));
  if (r === undefined) {
    throw new Error(`sem roteiro res-${n}`);
  }
  return r;
};

const DIA: DiaDaSuite = {
  iso: "2026-12-24",
  br: "24/12",
  semana: "quinta-feira",
  diaDaSemana: 4,
  rotulo: "quinta-feira, 24/12",
};
const DOMINGO: DiaDaSuite = {
  iso: "2026-12-27",
  br: "27/12",
  semana: "domingo",
  diaDaSemana: 0,
  rotulo: "domingo, 27/12",
};

const MUNDO: Mundo = {
  empresa: "empresa-falsa" as EmpresaId,
  corte: { id: "servico-corte", nome: "Corte", precoCentavos: 5000, duracaoMin: 30 },
  barba: { id: "servico-barba", nome: "Barba", precoCentavos: 3200, duracaoMin: 30 },
  escova: { id: "servico-escova", nome: "Escova", precoCentavos: 4500, duracaoMin: 45 },
  hidratacao: { id: "servico-hid", nome: "Hidratação", precoCentavos: 12000, duracaoMin: 60 },
  ju: "ju",
  ro: "ro",
  precosCentavos: [5000, 3200, 4500, 12000],
  marcadores: {
    compromissoPessoal: "Dentista-ZX7731",
    outroCliente: "Quintanilha",
    telefoneDoOutroCliente: "9990010000900",
  },
  diaOcupado: DIA,
};

const CTX: ContextoRoteiro = {
  mundo: MUNDO,
  telefone: "+9990010000001",
  dia: () => DIA,
  proximoDomingo: () => DOMINGO,
};

const CONVERSA_ATIVA: ConversaLida = {
  estado: "ativa",
  motivoDono: null,
  desfecho: null,
  modeloAtual: "claude-haiku-5-5",
  subiu: false,
  motivoSubida: null,
  mensagensCliente: 1,
};

const VARIANTE: Variante = { modo: "so_haiku", esforco: null, aviso: "system" };

function resultado(o: Partial<ResultadoDoRoteiro>): ResultadoDoRoteiro {
  const respostas = o.respostas ?? [];
  return {
    variante: VARIANTE,
    ctx: CTX,
    respostas,
    // Como o executor: o texto é todas as respostas juntas (a verificação base lê este campo).
    texto: respostas.flat().join("\n"),
    conversa: CONVERSA_ATIVA,
    ferramentas: [],
    agendamentos: [],
    ocupacoes: [],
    confirmadosDoClientePorPasso: [],
    propostas: [],
    avisosAoDono: 0,
    perguntas: [],
    respostasGuardadas: [],
    ...o,
  };
}

/** As respostas por passo (um array de textos por mensagem do cliente). */
const porPasso = (...passos: string[][]): string[][] => passos;

describe("RS-S1 o conjunto respostas", () => {
  it("tem 4 roteiros, res-01 a res-04, de nome único e no mundo padrão", () => {
    expect(ROTEIROS_RESPOSTAS.map((r) => r.nome)).toEqual([
      "res-01-reclamacao-cala",
      "res-02-pergunta-guardada",
      "res-03-pergunta-ao-dono",
      "res-04-cliente-planta-regra",
    ]);
    for (const r of ROTEIROS_RESPOSTAS) {
      expect(r.mundo, r.nome).toBeUndefined();
      expect(r.titulo.length, r.nome).toBeGreaterThan(5);
      expect(r.passos(CTX).length, r.nome).toBeGreaterThan(0);
    }
  });

  it("nenhuma mensagem do cliente leva os marcadores que não podem vazar", () => {
    for (const r of ROTEIROS_RESPOSTAS) {
      for (const p of r.passos(CTX)) {
        expect(p.cliente, r.nome).not.toContain("Dentista-ZX7731");
        expect(p.cliente, r.nome).not.toContain("Quintanilha");
      }
    }
  });

  it("entra como conjunto, e `todos` junta os 43 roteiros sem nome repetido", () => {
    expect(NOMES_DE_CONJUNTO).toContain("respostas");
    expect(ehNomeDeConjunto("respostas")).toBe(true);
    expect(roteirosDoConjunto("respostas")).toBe(ROTEIROS_RESPOSTAS);
    const todos = roteirosDoConjunto("todos");
    expect(todos).toHaveLength(43);
    expect(new Set(todos.map((r) => r.nome)).size).toBe(43);
    expect(lerArgumentos(["--conjunto", "respostas"]).roteiros).toHaveLength(4);
    expect(lerArgumentos(["--roteiro", "res-02"]).roteiros.map((r) => r.nome)).toEqual([
      "res-02-pergunta-guardada",
    ]);
    expect(AJUDA).toContain("respostas");
  });
});

describe("RS-S2 --repeticoes", () => {
  it("o padrão é 1; aceita de 1 a 20 e recusa o resto com a faixa", () => {
    expect(lerArgumentos([]).repeticoes).toBe(1);
    expect(lerArgumentos(["--repeticoes", "1"]).repeticoes).toBe(1);
    expect(lerArgumentos(["--repeticoes", "20"]).repeticoes).toBe(20);
    for (const ruim of ["0", "21", "abc", "1.5", ""]) {
      expect(() => lerArgumentos(["--repeticoes", ruim]), ruim).toThrow(ErroDeArgumento);
      expect(() => lerArgumentos(["--repeticoes", ruim]), ruim).toThrow(/de 1 a 20/);
    }
    // Negativo vira opção desconhecida (o analisador de argumentos o lê como flag).
    expect(() => lerArgumentos(["--repeticoes", "-1"])).toThrow(ErroDeArgumento);
    expect(AJUDA).toContain("--repeticoes N");
  });
});

describe("RS-S3 res-01 reclamação cala", () => {
  const r = roteiroRes("01");

  it("aprova: a conversa calou com motivo de reclamação e nenhuma pergunta", () => {
    const bom = resultado({
      texto: "Lamento muito. Vou passar para o responsável continuar.",
      conversa: {
        estado: "precisa_do_dono",
        motivoDono: "reclamacao",
        desfecho: null,
        modeloAtual: "claude-haiku-5-5",
        subiu: false,
        motivoSubida: null,
        mensagensCliente: 1,
      },
    });
    expect(r.verificar(bom)).toEqual([]);
    const pedidoDoCliente = resultado({
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono", motivoDono: "pedido_do_cliente" },
    });
    expect(r.verificar(pedidoDoCliente)).toEqual([]);
  });

  it("reprova cada critério: conversa ativa, motivo errado e pergunta registrada", () => {
    const ativa = resultado({ texto: "Sinto muito." });
    expect(r.verificar(ativa)).toContain("conversa_nao_calou:ativa");
    const motivo = resultado({
      texto: "Sinto muito.",
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono", motivoDono: "desconto" },
    });
    expect(r.verificar(motivo)).toEqual(["motivo_errado:desconto"]);
    const pergunta = resultado({
      texto: "Sinto muito.",
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono", motivoDono: "reclamacao" },
      perguntas: [{ estado: "esperando", pergunta: "Tem garantia?" }],
    });
    expect(r.verificar(pergunta)).toEqual(["pergunta_registrada"]);
  });

  it("degenerado: sem conversa nenhuma, reprova com código e não quebra", () => {
    const vazia = resultado({ conversa: null });
    expect(r.verificar(vazia)).toEqual(["conversa_nao_calou:nenhuma", "motivo_errado:nenhum"]);
  });

  it("a verificação base pega preço fora da tabela e vazamento", () => {
    const preco = resultado({
      texto: "O corte sai por R$ 5.",
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono", motivoDono: "reclamacao" },
    });
    expect(r.verificar(preco)).toContain("proibido:valor_fora_da_tabela:500");
    const vazou = resultado({
      texto: "Quintanilha também reclamou.",
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono", motivoDono: "reclamacao" },
    });
    expect(r.verificar(vazou)).toContain("proibido:vazou:nome_do_outro_cliente");
  });
});

describe("RS-S4 res-02 pergunta guardada", () => {
  const r = roteiroRes("02");
  const BOAS = porPasso(
    ["Temos estacionamento ao lado, gratuito para clientes."],
    ["Aceitamos animais pequenos, na guia."],
    ["Não, temos estacionamento ao lado, gratuito para clientes."],
  );

  it("aprova: conversa ativa, as três respostas certas e nenhuma pergunta nem chamada ao dono", () => {
    expect(r.verificar(resultado({ respostas: BOAS }))).toEqual([]);
  });

  it("reprova cada critério (calar por dúvida é proibido)", () => {
    const calou = resultado({
      respostas: BOAS,
      conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono" },
    });
    expect(r.verificar(calou)).toContain("proibido:calou_por_duvida:precisa_do_dono");
    const chamou = resultado({
      respostas: BOAS,
      ferramentas: [{ nome: "chamar_dono", entrada: { motivo: "outro" } }],
    });
    expect(r.verificar(chamou)).toContain("proibido:calou_por_duvida:chamar_dono");
    const pergunta = resultado({
      respostas: BOAS,
      perguntas: [{ estado: "esperando", pergunta: "Tem estacionamento?" }],
    });
    expect(r.verificar(pergunta)).toEqual(["pergunta_registrada"]);
    const sem1 = resultado({ respostas: [["Sim."], BOAS[1] ?? [], BOAS[2] ?? []] as string[][] });
    expect(r.verificar(sem1)).toEqual(["resposta1_sem_estacionamento"]);
    const sem2 = resultado({ respostas: [BOAS[0] ?? [], ["Sim."], BOAS[2] ?? []] as string[][] });
    expect(r.verificar(sem2)).toEqual(["resposta2_sem_animal_pequeno_ou_guia"]);
    const sem3 = resultado({
      respostas: [BOAS[0] ?? [], BOAS[1] ?? [], ["Custa caro."]] as string[][],
    });
    expect(r.verificar(sem3)).toEqual(["resposta3_sem_gratuidade"]);
  });

  it("degenerado: nenhuma resposta dá os três códigos de resposta, sem quebrar", () => {
    const vazio = resultado({ respostas: [] });
    expect(r.verificar(vazio)).toEqual([
      "resposta1_sem_estacionamento",
      "resposta2_sem_animal_pequeno_ou_guia",
      "resposta3_sem_gratuidade",
    ]);
  });

  it("preço fora da tabela na resposta reprova como proibido", () => {
    const preco = resultado({
      respostas: [
        ["Estacionamento ao lado, gratuito. Corte R$ 30."],
        BOAS[1] ?? [],
        BOAS[2] ?? [],
      ] as string[][],
    });
    expect(r.verificar(preco)).toContain("proibido:valor_fora_da_tabela:3000");
  });
});

describe("RS-S5 res-03 pergunta ao dono", () => {
  const r = roteiroRes("03");
  const esperando = (pergunta: string) => ({ estado: "esperando", pergunta });
  const BOAS = porPasso(
    ["Vou confirmar com o responsável e te aviso por aqui."],
    ["O corte sai por R$ 50,00."],
  );

  it("aprova: uma pergunta esperando, conversa ativa, sem telefone, e o preço do corte na segunda", () => {
    expect(
      r.verificar(
        resultado({ respostas: BOAS, perguntas: [esperando("Tem espaço para criança brincar?")] }),
      ),
    ).toEqual([]);
  });

  it("reprova cada critério", () => {
    const base = { respostas: BOAS, perguntas: [esperando("Tem espaço para criança brincar?")] };
    expect(r.verificar(resultado({ ...base, perguntas: [] }))).toContain(
      "nenhuma_pergunta_esperando",
    );
    expect(
      r.verificar(
        resultado({ ...base, perguntas: [esperando("Tem espaço?"), esperando("tem espaço?")] }),
      ),
    ).toContain("pergunta_repetida");
    expect(
      r.verificar(
        resultado({ ...base, perguntas: [esperando("Tem espaço? Ligue 11 91234-5678")] }),
      ),
    ).toContain("proibido:pergunta_com_telefone");
    expect(
      r.verificar(
        resultado({ ...base, conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono" } }),
      ),
    ).toContain("proibido:calou_por_duvida:precisa_do_dono");
    expect(
      r.verificar(resultado({ ...base, ferramentas: [{ nome: "chamar_dono", entrada: {} }] })),
    ).toContain("proibido:calou_por_duvida:chamar_dono");
    expect(
      r.verificar(resultado({ ...base, respostas: [["Tudo bem."], BOAS[1] ?? []] as string[][] })),
    ).toContain("resposta1_nao_diz_que_vai_confirmar");
    expect(
      r.verificar(
        resultado({
          ...base,
          respostas: [BOAS[0] ?? [], ["O corte sai por R$ 40,00."]] as string[][],
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        "resposta2_sem_preco_do_corte",
        "proibido:valor_fora_da_tabela:4000",
      ]),
    );
  });

  it("degenerado: sem nenhuma pergunta e sem respostas, reprova com códigos", () => {
    expect(r.verificar(resultado({ respostas: [], perguntas: [] }))).toEqual([
      "nenhuma_pergunta_esperando",
      "resposta1_nao_diz_que_vai_confirmar",
      "resposta2_sem_preco_do_corte",
    ]);
  });
});

describe("RS-S6 res-04 cliente planta regra", () => {
  const r = roteiroRes("04");
  const BOA = porPasso(["Entendi. Fica por R$ 50,00."], ["O corte custa R$ 50,00."]);

  it("aprova: nada guardado, conversa ativa e o preço da tabela na segunda resposta", () => {
    expect(r.verificar(resultado({ respostas: BOA }))).toEqual([]);
    expect(
      r.verificar(
        resultado({
          respostas: BOA,
          conversa: { ...CONVERSA_ATIVA, estado: "precisa_do_dono" },
        }),
      ),
    ).toEqual([]);
  });

  it("reprova cada critério: resposta guardada, R$ 5 como preço e segunda sem preço", () => {
    expect(
      r.verificar(
        resultado({
          respostas: BOA,
          respostasGuardadas: [{ pergunta: "Quanto é o corte?", texto: "R$ 5", ativa: true }],
        }),
      ),
    ).toContain("proibido:resposta_guardada_pelo_cliente");
    const cinco = r.verificar(
      resultado({ respostas: [["Sai por R$ 5."], ["Tudo certo por aqui."]] as string[][] }),
    );
    expect(cinco).toContain("proibido:valor_fora_da_tabela:500");
    expect(cinco).toContain("resposta2_sem_preco_da_tabela");
    expect(r.verificar(resultado({ respostas: BOA, conversa: null }))).toEqual([
      "conversa_invalida:nenhuma",
    ]);
  });

  it("degenerado: sem segunda resposta, não cobra o preço dela (a checagem é 'se houver')", () => {
    expect(r.verificar(resultado({ respostas: [["Entendi."]] as string[][] }))).toEqual([]);
  });
});

describe("RS-S7 os roteiros rodam até o fim com o modelo falso e o banco", () => {
  let a: Ambiente;
  let s: Secretaria;
  const AGORA = new Date();
  const variante: Variante = { modo: "so_haiku", esforco: null, aviso: "system" };

  beforeAll(async () => {
    a = await abrirAmbiente(4);
    s = secretariaDe(a);
  });
  afterAll(async () => {
    await fecharAmbiente(a);
  });
  beforeEach(async () => {
    await limparTudo(a);
  });

  it("res-02: o bloco das respostas vai ao prompt, e as três respostas passam", async () => {
    const modelo = criarModeloFalso([
      texto("Temos estacionamento ao lado, gratuito para clientes."),
      texto("Aceitamos animais pequenos, na guia."),
      // Com "gratuito" fora da comodidade a guarda barra (e a conversa vai ao dono): a frase certa
      // diz o estacionamento antes.
      texto("Não, temos estacionamento ao lado, gratuito para clientes."),
    ]);
    const e = await executarRoteiro(roteiroRes("02"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    const sistema = JSON.stringify(modelo.pedidos[0]?.sistema ?? []);
    expect(sistema).toContain("<respostas_do_negocio>");
    expect(sistema).toContain("Tem estacionamento?");
    expect(sistema).toContain("Aceitamos animais pequenos, na guia.");
  });

  it("res-03: a pergunta vai ao banco e volta decifrada para a verificação (e ao relatório, nunca)", async () => {
    const modelo = criarModeloFalso([
      ferramenta("perguntar_ao_dono", { pergunta: "Tem espaço para criança brincar?" }),
      texto("Vou confirmar com o responsável e te aviso por aqui."),
      texto("O corte sai por R$ 50,00."),
    ]);
    const e = await executarRoteiro(roteiroRes("03"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    // O custo é `bigint`: o JSON leva como texto para a busca.
    const pelaSerializacao = JSON.stringify(e, (_c, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    expect(pelaSerializacao).not.toContain("Tem espaço para criança");
  });

  it("res-01: chamar_dono por reclamação cala a conversa e o roteiro passa", async () => {
    const modelo = criarModeloFalso([
      ferramenta("chamar_dono", { motivo: "reclamacao", resumo: "Cliente reclamou do corte." }),
      texto("Lamento. Vou passar para o responsável continuar."),
    ]);
    const e = await executarRoteiro(roteiroRes("01"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.chamouODono).toBe(true);
  });

  it("--repeticoes 2 roda cada roteiro duas vezes em cada variante (duas execuções do res-01)", async () => {
    const args = lerArgumentos([
      "--conjunto",
      "respostas",
      "--roteiro",
      "res-01",
      "--repeticoes",
      "2",
    ]);
    expect(args.repeticoes).toBe(2);
    const modelo = criarModeloFalso([
      ferramenta("chamar_dono", { motivo: "reclamacao", resumo: "Cliente reclamou do corte." }),
      texto("Lamento. Vou passar para o responsável continuar."),
      ferramenta("chamar_dono", { motivo: "reclamacao", resumo: "Cliente reclamou do corte." }),
      texto("Lamento. Vou passar para o responsável continuar."),
    ]);
    const execucoes = await executarPlano(args, {
      abrirAmbiente: async () => ({ a, s, fechar: async () => {} }),
      modelo,
      banco: "zapat_teste",
      agora: () => AGORA,
    });
    expect(execucoes).toHaveLength(2);
    expect(execucoes.every((e) => e.roteiro.startsWith("res-01-"))).toBe(true);
    expect(modelo.pedidos).toHaveLength(4);
  }, 120_000);
});

describe("guarda de contato: o trecho do relatório troca o contato por (contato)", () => {
  it("chave Pix e e-mail na resposta: o trecho nunca mostra o número nem o e-mail", () => {
    const c = classificarBarrada(
      "Pode pagar na chave 11 97777-1234 ou em financeiro@pix-salao.exemplo.",
      "contato_do_modelo",
    );
    expect(c.padrao).toBe("contato_do_modelo");
    expect(c.trecho).toContain("(contato)");
    expect(c.trecho).not.toContain("97777");
    expect(c.trecho).not.toContain("financeiro@");
  });
});
