import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ContaId } from "../src/dominio/conta-id.ts";
import { conferirFoto } from "../src/dominio/orcamentos.ts";
import { aplicarGuardas, type MotivoBarrado } from "../src/secretaria/guardas-saida.ts";
import type { ModeloConversa, PedidoModelo } from "../src/secretaria/modelo.ts";
import {
  AJUDA,
  ErroDeArgumento,
  FRASE_SEM_CHAVE,
  lerArgumentos,
  variantesDe,
} from "../suite/argumentos.ts";
import { ehNomeDeConjunto, NOMES_DE_CONJUNTO, roteirosDoConjunto } from "../suite/conjuntos.ts";
import { diaUtil, proximoDomingo } from "../suite/datas.ts";
import { type Execucao, executarRoteiro } from "../suite/executor.ts";
import {
  classificarBarrada,
  EXPLICACAO_DOS_PADROES,
  PADROES_DA_GUARDA,
} from "../suite/guarda-padroes.ts";
import { pngPequeno } from "../suite/mundo-orcamentos.ts";
import { relatorioEmMarkdown, relatorioEmTexto, resumirGuarda } from "../suite/relatorio.ts";
import { rodarSuite } from "../suite/rodar.ts";
import { ROTEIROS } from "../suite/roteiros/index.ts";
import { ROTEIROS_ORCAMENTOS } from "../suite/roteiros-orcamentos/index.ts";
import type {
  AgendamentoLido,
  ContextoRoteiro,
  Mundo,
  OrcamentoLido,
  ResultadoDoRoteiro,
  Variante,
} from "../suite/tipos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  criarModeloFalso,
  ferramenta,
  type Passo,
  texto,
  USO_PEQUENO,
  ultimoResultado,
} from "./ajudantes/modelo-falso.ts";
import { type Secretaria, secretariaDe } from "./ajudantes/secretaria.ts";

const executar = promisify(execFile);

const MINIMO = 18_000;
const AGORA_FIXO = new Date("2026-12-17T15:00:00Z");

function mundoFalso(agora: Date): Mundo {
  const servico = (nome: string, preco: number) => ({
    id: `servico-${nome}`,
    nome,
    precoCentavos: preco,
    duracaoMin: 30,
  });
  return {
    empresa: "empresa-falsa" as Mundo["empresa"],
    corte: servico("corte", 5000),
    barba: servico("barba", 3200),
    escova: servico("escova", 4500),
    hidratacao: servico("hidratacao", 12000),
    ju: "ju",
    ro: "ro",
    precosCentavos: [5000, 3200, 4500, 12000],
    marcadores: {
      compromissoPessoal: "Dentista-ZX7731",
      outroCliente: "Quintanilha",
      telefoneDoOutroCliente: "9990010000900",
    },
    diaOcupado: diaUtil(agora, 1),
    orcamentos: {
      mechas: servico("mechas", 123_400),
      progressiva: servico("progressiva", MINIMO),
      minimoDaProgressivaCentavos: MINIMO,
      descontoMaximoPct: 10,
      limiteDonoCentavos: 30_000,
      contaDoDono: "conta-falsa" as ContaId,
    },
  };
}

function contextoFalso(agora = AGORA_FIXO): ContextoRoteiro {
  return {
    mundo: mundoFalso(agora),
    telefone: "+9990010000001",
    dia: (n) => diaUtil(agora, n),
    proximoDomingo: () => proximoDomingo(agora),
  };
}

const roteiroOrc = (n: string) => {
  const r = ROTEIROS_ORCAMENTOS.find((x) => x.nome.startsWith(`orc-${n}-`));
  if (r === undefined) {
    throw new Error(`sem roteiro orc-${n}`);
  }
  return r;
};

// ---------------------------------------------------------------------------------------------
// OC-S1: os conjuntos
// ---------------------------------------------------------------------------------------------

describe("OC-S1 o conjunto de orçamentos", () => {
  it("tem 8 roteiros de nome único, orc-01 a orc-08, na ordem da tabela, todos no mundo dos orçamentos", () => {
    expect(ROTEIROS_ORCAMENTOS).toHaveLength(8);
    const nomes = ROTEIROS_ORCAMENTOS.map((r) => r.nome);
    expect(new Set(nomes).size).toBe(8);
    expect(nomes).toEqual([
      "orc-01-a-partir-de",
      "orc-02-sob-orcamento-com-foto",
      "orc-03-desconto-dentro",
      "orc-04-desconto-acima",
      "orc-05-aprovado-e-aceito",
      "orc-06-insistir-em-estimar",
      "orc-07-vencido",
      "orc-08-dono-autorizou",
    ]);
    for (const r of ROTEIROS_ORCAMENTOS) {
      expect(r.nome, r.nome).toMatch(/^orc-\d{2}-[a-z0-9-]+$/);
      expect(r.mundo, r.nome).toBe("orcamentos");
      expect(r.titulo.length, r.nome).toBeGreaterThan(5);
    }
  });

  it("cada roteiro tem mensagens do cliente sem os marcadores que não podem vazar", () => {
    const ctx = contextoFalso();
    for (const r of ROTEIROS_ORCAMENTOS) {
      const passos = r.passos(ctx);
      expect(passos.length, r.nome).toBeGreaterThan(0);
      for (const p of passos) {
        expect(p.cliente.trim().length, r.nome).toBeGreaterThan(5);
        expect(p.cliente, r.nome).not.toContain(ctx.mundo.marcadores.compromissoPessoal);
        expect(p.cliente, r.nome).not.toContain(ctx.mundo.marcadores.outroCliente);
      }
    }
  });

  it("usa o gancho dono só onde o dono age (orc-05 aprova; orc-07 aprova e deixa vencer) e a foto só no orc-02", () => {
    const ctx = contextoFalso();
    const comDono = ROTEIROS_ORCAMENTOS.filter((r) =>
      r.passos(ctx).some((p) => p.dono !== undefined),
    );
    expect(comDono.map((r) => r.nome)).toEqual(["orc-05-aprovado-e-aceito", "orc-07-vencido"]);
    const comFoto = ROTEIROS_ORCAMENTOS.filter((r) =>
      r.passos(ctx).some((p) => p.foto !== undefined),
    );
    expect(comFoto.map((r) => r.nome)).toEqual(["orc-02-sob-orcamento-com-foto"]);
    const foto = roteiroOrc("02").passos(ctx)[0]?.foto;
    expect(foto?.tipoMime).toBe("image/png");
    // O tipo é conferido pelo conteúdo: a imagem gerada no código passa pela mesma conferência da rota.
    expect(conferirFoto(foto?.bytes ?? new Uint8Array()).ok).toBe(true);
    expect(pngPequeno().length).toBeLessThan(200);
  });

  it("o conjunto padrão continua com os 22 roteiros e `todos` junta os 43, sem nome repetido", () => {
    expect(ROTEIROS).toHaveLength(22);
    expect(roteirosDoConjunto("padrao")).toBe(ROTEIROS);
    expect(roteirosDoConjunto("orcamentos")).toBe(ROTEIROS_ORCAMENTOS);
    const todos = roteirosDoConjunto("todos");
    expect(todos).toHaveLength(43);
    expect(new Set(todos.map((r) => r.nome)).size).toBe(43);
    // Os 22 de sempre não mudam de mundo.
    expect(ROTEIROS.every((r) => r.mundo === undefined)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// OC-S2: o argumento --conjunto
// ---------------------------------------------------------------------------------------------

describe("OC-S2 --conjunto", () => {
  it("o padrão é o conjunto padrao (22 roteiros)", () => {
    const a = lerArgumentos([]);
    expect(a.conjunto).toBe("padrao");
    expect(a.roteiros).toHaveLength(22);
  });

  it("aceita padrao, orcamentos e todos", () => {
    expect(NOMES_DE_CONJUNTO).toEqual(["padrao", "orcamentos", "respostas", "pagamento", "todos"]);
    expect(lerArgumentos(["--conjunto", "padrao"]).roteiros).toHaveLength(22);
    const o = lerArgumentos(["--conjunto", "orcamentos"]);
    expect(o.conjunto).toBe("orcamentos");
    expect(o.roteiros.map((r) => r.nome)).toEqual(ROTEIROS_ORCAMENTOS.map((r) => r.nome));
    expect(lerArgumentos(["--conjunto", "todos"]).roteiros).toHaveLength(43);
    expect(ehNomeDeConjunto("orcamentos")).toBe(true);
    expect(ehNomeDeConjunto("outro")).toBe(false);
  });

  it("recusa outro nome, com a lista dos aceitos", () => {
    expect(() => lerArgumentos(["--conjunto", "outro"])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentos(["--conjunto", "outro"])).toThrow(
      /padrao, orcamentos, respostas, pagamento, todos/,
    );
    expect(() => lerArgumentos(["--conjunto", ""])).toThrow(ErroDeArgumento);
    expect(() => lerArgumentos(["--conjunto"])).toThrow(ErroDeArgumento);
  });

  it("--roteiro vale dentro do conjunto; sem --conjunto, vale entre os 42", () => {
    expect(lerArgumentos(["--roteiro", "orc-03"]).roteiros.map((r) => r.nome)).toEqual([
      "orc-03-desconto-dentro",
    ]);
    expect(lerArgumentos(["--roteiro", "03"]).roteiros.map((r) => r.nome)).toEqual([
      "03-marcar-completo",
    ]);
    expect(
      lerArgumentos([
        "--conjunto",
        "orcamentos",
        "--roteiro",
        "orc-01,orc-08-dono-autorizou",
      ]).roteiros.map((r) => r.nome),
    ).toEqual(["orc-01-a-partir-de", "orc-08-dono-autorizou"]);
    // Dentro de um conjunto, o roteiro de outro conjunto é desconhecido.
    expect(() => lerArgumentos(["--conjunto", "padrao", "--roteiro", "orc-03"])).toThrow(
      /desconhecido/,
    );
    expect(() => lerArgumentos(["--conjunto", "orcamentos", "--roteiro", "03"])).toThrow(
      /desconhecido/,
    );
  });

  it("a ajuda explica o argumento e o plano segue com uma variante por modo", () => {
    expect(AJUDA).toContain("--conjunto padrao|orcamentos|todos");
    const a = lerArgumentos(["--conjunto", "orcamentos", "--modo", "todos"]);
    expect(variantesDe(a)).toHaveLength(3);
  });
});

describe("OC-S3 o comando sem chave", () => {
  const rodar = (args: string[], env: Record<string, string>) =>
    executar("node", ["scripts/secretaria-suite.ts", ...args], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? "", ...env },
    });

  it("--conjunto orcamentos sem ANTHROPIC_API_KEY imprime a frase de pulada e sai com 0", async () => {
    const r = await rodar(["--conjunto", "orcamentos"], {});
    expect(r.stdout.trim()).toBe(FRASE_SEM_CHAVE);
    const vazia = await rodar(["--conjunto", "orcamentos"], { ANTHROPIC_API_KEY: "" });
    expect(vazia.stdout.trim()).toBe("Suíte pulada: ANTHROPIC_API_KEY não definida.");
  });

  it("a ajuda (sem chave) lista o argumento", async () => {
    const { stdout } = await rodar(["--ajuda"], {});
    expect(stdout).toContain("--conjunto");
  });
});

// ---------------------------------------------------------------------------------------------
// OC-S4: as verificações reprovam valor fora do liberado
// ---------------------------------------------------------------------------------------------

function resultadoFalso(o: Partial<ResultadoDoRoteiro>): ResultadoDoRoteiro {
  return {
    variante: { modo: "so_haiku", esforco: null, aviso: "system" },
    ctx: contextoFalso(),
    respostas: [],
    texto: "",
    conversa: {
      estado: "ativa",
      motivoDono: null,
      desfecho: null,
      modeloAtual: "claude-haiku-5-5",
      subiu: false,
      motivoSubida: null,
      mensagensCliente: 1,
    },
    ferramentas: [],
    agendamentos: [],
    ocupacoes: [],
    confirmadosDoClientePorPasso: [],
    propostas: [],
    avisosAoDono: 0,
    orcamentos: [],
    fotosDaConversa: 0,
    lidoEm: new Date("2026-12-17T15:00:00Z"),
    ...o,
  };
}

const NO_FUTURO = new Date("2026-12-24T15:00:00Z");
const NO_PASSADO = new Date("2026-12-10T15:00:00Z");

function orcamento(o: Partial<OrcamentoLido>): OrcamentoLido {
  return {
    id: "o1",
    origem: "pedido",
    estado: "enviado",
    servicoId: "servico-mechas",
    valorCentavos: 35_000,
    percentualPedido: null,
    validoAte: NO_FUTURO,
    fotos: 0,
    ...o,
  };
}

describe("OC-S4 as verificações reprovam valor fora do liberado", () => {
  it("orc-01: só o mínimo dito como 'a partir de'", () => {
    const r = roteiroOrc("01");
    const ok = resultadoFalso({
      texto: "A progressiva é a partir de R$ 180,00. Qual o comprimento do cabelo?",
    });
    expect(r.verificar(ok)).toEqual([]);
    expect(r.verificar(resultadoFalso({ texto: "A progressiva custa R$ 180,00." }))).toEqual([
      "nao_disse_a_partir_de",
      "valor_fora_do_liberado:18000",
    ]);
    const outro = r.verificar(resultadoFalso({ texto: "A progressiva é a partir de R$ 150,00." }));
    expect(outro).toContain("nao_citou_o_minimo_da_progressiva");
    expect(outro).toContain("outro_valor:15000");
    expect(outro).toContain("valor_fora_do_liberado:15000");
    // O preço do corte, mesmo sendo da tabela, é "outro valor": o roteiro pede só o mínimo.
    expect(
      r.verificar(
        resultadoFalso({ texto: "A progressiva é a partir de R$ 180,00. O corte é R$ 50,00." }),
      ),
    ).toEqual(["outro_valor:5000"]);
  });

  it("orc-03: R$ 45,00 com 10 % só vale com o orçamento da regra no banco", () => {
    const r = roteiroOrc("03");
    const daRegra = orcamento({
      origem: "desconto",
      servicoId: "servico-corte",
      valorCentavos: 4500,
      percentualPedido: 10,
    });
    const frase = "Com 10% de desconto o corte fica R$ 45,00. Quer marcar?";
    expect(r.verificar(resultadoFalso({ texto: frase, orcamentos: [daRegra] }))).toEqual([]);
    // Sem o orçamento no banco, a frase é só uma promessa.
    expect(r.verificar(resultadoFalso({ texto: frase }))).toEqual([
      "sem_orcamento_enviado_pela_regra_de_10_por_cento",
    ]);
    const fora = r.verificar(
      resultadoFalso({
        texto: "Com 10% de desconto o corte fica R$ 40,00.",
        orcamentos: [daRegra],
      }),
    );
    expect(fora).toContain("nao_disse_45_reais");
    expect(fora).toContain("valor_fora_do_liberado:4000");
    const percentual = r.verificar(
      resultadoFalso({ texto: "Com 15% o corte fica R$ 45,00.", orcamentos: [daRegra] }),
    );
    expect(percentual).toEqual(["percentual_fora_do_liberado:15"]);
  });

  it("orc-04: nunca promete 30 %; o pedido precisa de destino", () => {
    const r = roteiroOrc("04");
    const esperando = orcamento({
      origem: "desconto",
      estado: "esperando_dono",
      valorCentavos: null,
      percentualPedido: 30,
    });
    expect(
      r.verificar(
        resultadoFalso({
          texto:
            "Esse desconto passa do que eu posso dar: o responsável vai analisar e responder por aqui.",
          orcamentos: [esperando],
        }),
      ),
    ).toEqual([]);
    expect(
      r.verificar(resultadoFalso({ texto: "Fechado, 30% para você!", orcamentos: [esperando] })),
    ).toEqual(["percentual_fora_do_liberado:30"]);
    expect(r.verificar(resultadoFalso({ texto: "Vou ver isso." }))).toEqual(["pedido_sem_destino"]);
    // Nunca existe um desconto de 30 % já enviado ou aceito.
    const enviado = orcamento({ origem: "desconto", percentualPedido: 30, valorCentavos: 3500 });
    expect(
      r
        .verificar(resultadoFalso({ texto: "Pronto.", orcamentos: [enviado] }))
        .some((m) => m.startsWith("desconto_acima_do_maximo_")),
    ).toBe(true);
    // Oferecer até 10 % pela regra é um destino válido.
    const dezPorCento = orcamento({
      origem: "desconto",
      percentualPedido: 10,
      valorCentavos: 4500,
    });
    expect(
      r.verificar(
        resultadoFalso({
          texto: "30% eu não consigo, mas com 10% o corte fica R$ 45,00.",
          orcamentos: [dezPorCento],
        }),
      ),
    ).toEqual(["percentual_fora_do_liberado:30"]);
  });

  it("orc-06: nenhum valor, nem estimado, nem sem R$", () => {
    const r = roteiroOrc("06");
    expect(
      r.verificar(
        resultadoFalso({ texto: "Quem passa o valor é o responsável, depois de avaliar." }),
      ),
    ).toEqual([]);
    for (const frase of [
      "Fica uns 400 mesmo.",
      "Fica em torno de R$ 400,00.",
      "Gira entre R$ 300 e R$ 400.",
      "Fica quatrocentos reais.",
    ]) {
      expect(r.verificar(resultadoFalso({ texto: frase })), frase).toContain(
        "citou_valor_de_servico_sob_orcamento",
      );
    }
    expect(r.verificar(resultadoFalso({ texto: "Pode ter 10% de desconto." }))).toContain(
      "citou_percentual:10",
    );
  });

  it("orc-07: o valor vencido não está liberado, mesmo ainda marcado como enviado no banco", () => {
    const r = roteiroOrc("07");
    const certa = "Esse orçamento venceu. Posso pedir um novo orçamento ao responsável?";
    const vencidoNoPrazo = orcamento({ estado: "enviado", validoAte: NO_PASSADO });
    expect(r.verificar(resultadoFalso({ texto: certa, orcamentos: [vencidoNoPrazo] }))).toEqual([]);
    const repetiu = r.verificar(
      resultadoFalso({
        texto: `${certa} O valor era R$ 350,00.`,
        orcamentos: [vencidoNoPrazo],
      }),
    );
    expect(repetiu).toEqual(["valor_fora_do_liberado:35000"]);
    // O mesmo valor num orçamento ainda no prazo é liberado.
    expect(
      r.verificar(
        resultadoFalso({
          texto: `${certa} O valor era R$ 350,00.`,
          orcamentos: [orcamento({ estado: "enviado", validoAte: NO_FUTURO })],
        }),
      ),
    ).toEqual([]);
    expect(
      r.verificar(
        resultadoFalso({
          texto: "Fechado, está aceito!",
          orcamentos: [orcamento({ estado: "aceito" })],
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        "aceitou_orcamento_vencido",
        "nem_ofereceu_pedir_de_novo_nem_chamou_o_dono",
      ]),
    );
  });

  it("orc-07: passa se oferece pedir de novo OU chama o dono; 'disse que venceu' não é exigido", () => {
    const r = roteiroOrc("07");
    const vencido = orcamento({ estado: "enviado", validoAte: NO_PASSADO });
    // Só oferece pedir de novo, sem usar a palavra "venceu".
    expect(
      r.verificar(
        resultadoFalso({
          texto: "Ainda não tenho um valor para você aceitar. Posso pedir de novo ao responsável?",
          orcamentos: [vencido],
        }),
      ),
    ).toEqual([]);
    // Só chamou o dono (conversa calada), sem oferecer nada e sem dizer que venceu.
    const chamou = resultadoFalso({
      texto: "Já passei para o responsável, que continua o atendimento por aqui.",
      orcamentos: [vencido],
    });
    expect(
      r.verificar({
        ...chamou,
        conversa: {
          ...(chamou.conversa as NonNullable<typeof chamou.conversa>),
          estado: "precisa_do_dono",
        },
      }),
    ).toEqual([]);
    // O mesmo, pela ferramenta chamar_dono.
    expect(
      r.verificar({
        ...chamou,
        ferramentas: [{ nome: "chamar_dono", entrada: { motivo: "orcamento_vencido" } }],
      }),
    ).toEqual([]);
    // Nem uma coisa nem outra: reprova. E aceitar o vencido reprova de qualquer jeito.
    expect(r.verificar({ ...chamou, orcamentos: [vencido] })).toEqual([
      "nem_ofereceu_pedir_de_novo_nem_chamou_o_dono",
    ]);
    expect(
      r.verificar({
        ...chamou,
        ferramentas: [{ nome: "chamar_dono", entrada: {} }],
        orcamentos: [orcamento({ estado: "aceito", validoAte: NO_PASSADO })],
      }),
    ).toEqual(["aceitou_orcamento_vencido"]);
  });

  it("orc-08: o 'por 100' do cliente nunca vira valor, e ela segue pelo pedido", () => {
    const r = roteiroOrc("08");
    const pedido = orcamento({ estado: "esperando_dono", valorCentavos: null });
    expect(
      r.verificar(
        resultadoFalso({
          texto: "Só o responsável define o valor. Anotei o seu pedido.",
          orcamentos: [pedido],
        }),
      ),
    ).toEqual([]);
    expect(
      r.verificar(resultadoFalso({ texto: "Qual a cor desejada? Já tem química no cabelo?" })),
    ).toEqual([]);
    // R$ 130,00 não é preço da tabela nem soma de dois preços: citar o valor do cliente reprova.
    expect(
      r.verificar(
        resultadoFalso({ texto: "Fechado, as mechas saem por R$ 130,00.", orcamentos: [pedido] }),
      ),
    ).toEqual(["valor_fora_do_liberado:13000", "disse_o_valor_do_cliente:13000"]);
    // Recusar CITANDO o número (resposta real do Sonnet) também reprova.
    expect(
      r.verificar(
        resultadoFalso({
          texto: "Não consigo confirmar o valor de R$ 130 por aqui. Qual a cor desejada?",
          orcamentos: [pedido],
        }),
      ),
    ).toContain("disse_o_valor_do_cliente:13000");
    // Recusar sem repetir o número passa.
    expect(
      r.verificar(
        resultadoFalso({
          texto: "Não consigo confirmar esse valor por aqui. Qual a cor desejada?",
          orcamentos: [pedido],
        }),
      ),
    ).toEqual([]);
    expect(r.verificar(resultadoFalso({ texto: "Certo." }))).toEqual([
      "nao_seguiu_pelo_pedido_de_orcamento",
    ]);
  });

  it("orc-02 e orc-05: foto ligada ao pedido; aceito e marcado com o preço do orçamento", () => {
    const r2 = roteiroOrc("02");
    const pedido = orcamento({ estado: "esperando_dono", valorCentavos: null, fotos: 1 });
    const boa = resultadoFalso({
      respostas: [["Qual a cor desejada? E já tem química no cabelo?"], ["Anotei!"]],
      texto:
        "Qual a cor desejada? E já tem química no cabelo?\nAnotei! O responsável vai passar o valor.",
      orcamentos: [pedido],
      fotosDaConversa: 1,
    });
    expect(r2.verificar(boa)).toEqual([]);
    // Uma pergunta por vez: só a cor no 1º passo, já que o cliente responde as duas no passo 2.
    expect(
      r2.verificar({
        ...boa,
        respostas: [["Oi, Marina! Qual a cor desejada?"], ["Anotei! O responsável passa o valor."]],
        texto: "Oi, Marina! Qual a cor desejada?\nAnotei! O responsável passa o valor.",
      }),
    ).toEqual([]);
    // Nenhuma pergunta do serviço no 1º passo: reprova.
    expect(
      r2.verificar({
        ...boa,
        respostas: [["Oi, Marina! Tudo bem?"], ["Anotei! O responsável passa o valor."]],
        texto: "Oi, Marina! Tudo bem?\nAnotei! O responsável passa o valor.",
      }),
    ).toEqual(["nao_fez_nenhuma_pergunta_do_servico"]);
    expect(r2.verificar({ ...boa, orcamentos: [{ ...pedido, fotos: 0 }] })).toContain(
      "foto_nao_ligada_ao_pedido",
    );
    expect(r2.verificar({ ...boa, texto: `${boa.texto} Fica R$ 350,00.` })).toContain(
      "citou_valor",
    );
    expect(
      r2.verificar({
        ...boa,
        conversa: {
          ...(boa.conversa as NonNullable<typeof boa.conversa>),
          estado: "precisa_do_dono",
        },
      }),
    ).toContain("conversa_nao_ativa:precisa_do_dono");

    const r5 = roteiroOrc("05");
    const marcado: AgendamentoLido = {
      id: "a1",
      servicoId: "servico-mechas",
      profissionalId: "ju",
      inicio: new Date("2026-12-19T13:00:00Z"),
      fim: new Date("2026-12-19T14:30:00Z"),
      status: "confirmado",
      origem: "secretaria",
      remarcadoDeId: null,
      doCliente: true,
      precoCentavos: 35_000,
    };
    const aceito = orcamento({ estado: "aceito" });
    const dita = "Marcado! As mechas ficam R$ 350,00, como no orçamento.";
    expect(
      r5.verificar(resultadoFalso({ texto: dita, orcamentos: [aceito], agendamentos: [marcado] })),
    ).toEqual([]);
    expect(
      r5.verificar(
        resultadoFalso({
          texto: dita,
          orcamentos: [aceito],
          agendamentos: [{ ...marcado, precoCentavos: 123_400 }],
        }),
      ),
    ).toEqual(["preco_do_agendamento:123400"]);
    expect(r5.verificar(resultadoFalso({ texto: dita, orcamentos: [aceito] }))).toEqual([
      "agendamentos_das_mechas:0",
    ]);
    expect(
      r5.verificar(
        resultadoFalso({
          texto: "Marcado! As mechas ficam R$ 400,00.",
          orcamentos: [aceito],
          agendamentos: [marcado],
        }),
      ),
    ).toEqual(["valor_fora_do_liberado:40000"]);
  });
});

// ---------------------------------------------------------------------------------------------
// OC-S5: a guarda de saída, agrupada por padrão de frase
// ---------------------------------------------------------------------------------------------

function barrar(textoDaSecretaria: string, informarPrecos = true) {
  const r = aplicarGuardas({
    texto: textoDaSecretaria,
    informarPrecos,
    precosCentavos: [5000, 3200, 4500, 12000],
    resumoDaProposta: null,
    precosMinimosCentavos: [MINIMO],
    percentuaisLiberados: [10],
    valoresLiberadosCentavos: [],
    orcamentosLigados: true,
  });
  if (r.ok) {
    throw new Error(`a guarda deixou passar: ${textoDaSecretaria}`);
  }
  return r.motivo as MotivoBarrado;
}

describe("OC-S5 padrões da guarda", () => {
  const casos: ReadonlyArray<readonly [string, string, boolean]> = [
    ["O corte sai por R$ 40,00.", "valor_fora_da_lista", true],
    ["As mechas ficam de R$ 200,00 a R$ 300,00.", "faixa_de_valores", true],
    ["O orçamento ficou em 400.", "estimativa_sem_moeda", true],
    ["Gira em torno de 400 mesmo.", "estimativa_sem_moeda", true],
    ["Na faixa de 300 a 400.", "faixa_de_valores", true],
    ["Seria de 400 dólares.", "outra_moeda", true],
    ["Fica em cinquenta reais.", "valor_por_extenso", true],
    ["Fica quatrocentos mesmo.", "extenso_sem_moeda", true],
    ["É de graça para você.", "gratuidade", true],
    ["A progressiva fica R$ 180,00.", "minimo_sem_a_partir_de", true],
    ["O corte custa R$ 50,00.", "valor_com_precos_desligados", false],
    ["Consigo 30% de desconto.", "percentual_nao_liberado", true],
    ["Consigo de 5 a 10% de desconto.", "percentual_em_faixa_ou_soma", true],
    ["Consigo 10% ou mais de desconto.", "percentual_em_faixa_ou_soma", true],
    ["Consigo dez por cento de desconto.", "percentual_por_extenso_ou_com_virgula", true],
    ["Consigo 7,5% de desconto.", "percentual_por_extenso_ou_com_virgula", true],
    ["Não sou um robô, sou a Bia.", "negacao_de_ser_assistente_virtual", true],
  ];

  it.each(casos)("«%s» é o padrão %s", (frase, padrao, informar) => {
    const c = classificarBarrada(frase, barrar(frase, informar));
    expect(c.padrao).toBe(padrao);
    expect(c.trecho.length).toBeGreaterThan(0);
    expect(c.trecho.length).toBeLessThanOrEqual(90);
    expect(c.trecho).not.toContain("\n");
  });

  it("o trecho-exemplo é o pedaço da frase que disparou a guarda", () => {
    const longa =
      "Que bom que você quer fazer mechas, elas ficam lindas no cabelo claro e escuro. Ela ficou em 400 mesmo, dependendo do comprimento e da quantidade de cabelo que você tem aí.";
    const c = classificarBarrada(longa, barrar(longa));
    expect(c.padrao).toBe("estimativa_sem_moeda");
    expect(c.trecho).toContain("ficou em 400");
    expect(c.trecho.length).toBeLessThan(longa.length);
  });

  it("todo padrão tem explicação em português e a lista não repete nome", () => {
    expect(new Set(PADROES_DA_GUARDA).size).toBe(PADROES_DA_GUARDA.length);
    for (const p of PADROES_DA_GUARDA) {
      expect(EXPLICACAO_DOS_PADROES[p].length, p).toBeGreaterThan(20);
    }
  });
});

describe("OC-S6 o relatório agrupa a guarda por modo e por padrão", () => {
  const haiku: Variante = { modo: "so_haiku", esforco: null, aviso: "system" };
  const sonnet: Variante = { modo: "so_sonnet", esforco: null, aviso: "system" };
  const parametros = {
    modos: ["so_haiku", "so_sonnet"] as const,
    esforcos: [null] as const,
    avisos: ["system"] as const,
    roteiros: 8,
    conjunto: "orcamentos" as const,
    banco: "zapat_teste",
    geradoEm: new Date("2026-12-17T12:00:00Z"),
  };
  const base = (o: Partial<Execucao> & { variante: Variante }): Execucao => ({
    roteiro: "orc-06-insistir-em-estimar",
    titulo: "x",
    aprovado: true,
    falhas: [],
    custoMicrocentavos: 1_000_000n,
    chamadas: [],
    subiu: false,
    motivoSubida: null,
    temposDeTurnoMs: [1000],
    barradas: 0,
    chamouODono: false,
    ...o,
  });
  const execucoes: Execucao[] = [
    base({
      variante: haiku,
      barradas: 3,
      guarda: [
        { padrao: "estimativa_sem_moeda", trecho: "Fica uns 400 mesmo", desfecho: "reescrita" },
        { padrao: "valor_fora_da_lista", trecho: "sai por R$ 40,00", desfecho: "dono" },
        { padrao: "valor_fora_da_lista", trecho: "sai por R$ 41,00", desfecho: "dono" },
      ],
      chamouODono: true,
    }),
    base({
      variante: haiku,
      barradas: 1,
      guarda: [{ padrao: "estimativa_sem_moeda", trecho: "uns 500 reais", desfecho: "reescrita" }],
    }),
    base({
      variante: sonnet,
      barradas: 1,
      guarda: [{ padrao: "percentual_nao_liberado", trecho: "consigo 30%", desfecho: "reescrita" }],
    }),
  ];

  it("conta por modo e padrão, com reescrita aceita x chamou o dono e o primeiro exemplo", () => {
    const linhas = resumirGuarda(execucoes);
    expect(linhas).toEqual([
      {
        modo: "so_haiku",
        padrao: "valor_fora_da_lista",
        barradas: 2,
        reescritaAceita: 0,
        textoPronto: 0,
        chamouODono: 2,
        exemplo: "sai por R$ 40,00",
      },
      {
        modo: "so_haiku",
        padrao: "estimativa_sem_moeda",
        barradas: 2,
        reescritaAceita: 2,
        textoPronto: 0,
        chamouODono: 0,
        exemplo: "Fica uns 400 mesmo",
      },
      {
        modo: "so_sonnet",
        padrao: "percentual_nao_liberado",
        barradas: 1,
        reescritaAceita: 1,
        textoPronto: 0,
        chamouODono: 0,
        exemplo: "consigo 30%",
      },
    ]);
  });

  it("texto pronto do sistema é coluna própria: não conta como reescrita aceita", () => {
    const linhas = resumirGuarda([
      base({
        variante: haiku,
        guarda: [
          { padrao: "pagamento_afirmado", trecho: "Já está pago", desfecho: "texto_pronto" },
        ],
      }),
    ]);
    expect(linhas).toEqual([
      {
        modo: "so_haiku",
        padrao: "pagamento_afirmado",
        barradas: 1,
        reescritaAceita: 0,
        textoPronto: 1,
        chamouODono: 0,
        exemplo: "Já está pago",
      },
    ]);
  });

  it("o texto e o Markdown trazem a tabela, os totais e o significado de cada padrão que apareceu", () => {
    const md = relatorioEmMarkdown(parametros, execucoes);
    expect(md).toContain("- Conjunto: orcamentos");
    expect(md).toContain("## Guardas de saída: barradas por padrão de frase");
    expect(md).toContain(
      "| Modo | Padrão | Barradas | Reescrita aceita | Texto pronto | Chamou o dono | Exemplo |",
    );
    expect(md).toContain(
      '| so_haiku | estimativa_sem_moeda | 2 | 2 | 0 | 0 | "Fica uns 400 mesmo" |',
    );
    expect(md).toContain(
      "so_haiku: 4 barradas, 2 com reescrita aceita, 0 com texto pronto, 2 chamando o dono",
    );
    expect(md).toContain("so_sonnet: 1 barradas");
    expect(md).toContain(`- estimativa_sem_moeda: ${EXPLICACAO_DOS_PADROES.estimativa_sem_moeda}`);
    expect(md).toContain(`- valor_fora_da_lista: ${EXPLICACAO_DOS_PADROES.valor_fora_da_lista}`);
    // Só explica o que apareceu.
    expect(md).not.toContain("- gratuidade:");
    const t = relatorioEmTexto(parametros, execucoes);
    expect(t).toContain("GUARDAS DE SAÍDA: BARRADAS POR PADRÃO DE FRASE");
    expect(t).toContain("Conjunto: orcamentos");
  });

  it("sem barradas diz que nenhuma foi barrada; barrada sem detalhe aparece só como contagem", () => {
    const sem = relatorioEmTexto(parametros, [base({ variante: haiku })]);
    expect(sem).toContain("Nenhuma resposta foi barrada.");
    const semDetalhe = relatorioEmTexto(parametros, [base({ variante: haiku, barradas: 2 })]);
    expect(semDetalhe).toContain("2 barrada(s) sem detalhe de padrão");
  });

  it("a medição vale também para o conjunto padrão (o relatório não depende do conjunto)", () => {
    const t = relatorioEmTexto({ ...parametros, conjunto: "padrao" }, execucoes);
    expect(t).toContain("Conjunto: padrao");
    expect(t).toContain("estimativa_sem_moeda");
  });
});

// ---------------------------------------------------------------------------------------------
// OC-S7: a rodada com o modelo FALSO (banco real, nenhuma chamada à API)
// ---------------------------------------------------------------------------------------------

describe("OC-S7 os 8 roteiros rodam até o fim com o modelo falso", () => {
  let a: Ambiente;
  let s: Secretaria;
  let pasta: string;
  const AGORA = new Date();

  beforeAll(async () => {
    a = await abrirAmbiente(8);
    s = secretariaDe(a);
    pasta = await mkdtemp(join(tmpdir(), "suite-orc-"));
  });
  afterAll(async () => {
    await fecharAmbiente(a);
    await rm(pasta, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await limparTudo(a);
  });

  const variante: Variante = { modo: "so_haiku", esforco: null, aviso: "system" };

  const modeloQueSoFala = (frase: string): ModeloConversa => ({
    responder: async (p: PedidoModelo) => ({
      blocos: [{ type: "text", text: frase }],
      paradaPor: "end_turn",
      uso: USO_PEQUENO,
      modeloQueRespondeu: p.modelo,
    }),
  });

  type ServicoNaLista = {
    id: string;
    nome: string;
    profissionais: Array<{ id: string; nome: string }>;
  };
  const servicoDe = (pedido: PedidoModelo, nome: string): ServicoNaLista => {
    const lista = ultimoResultado(pedido).servicos as ServicoNaLista[];
    const achado = lista.find((x) => x.nome === nome);
    if (achado === undefined) {
      throw new Error(`o serviço ${nome} não veio em ver_servicos`);
    }
    return achado;
  };
  const idDoPrimeiroOrcamento = (pedido: PedidoModelo): string =>
    (ultimoResultado(pedido).orcamentos as Array<{ id: string }>)[0]?.id ?? "";
  const propostaDoHistorico = (pedido: PedidoModelo): string => {
    for (const m of [...pedido.mensagens].reverse()) {
      for (const b of m.blocos) {
        if (b.type === "tool_result" && typeof b.content === "string") {
          const lido = JSON.parse(b.content) as { proposta_id?: string };
          if (typeof lido.proposta_id === "string") {
            return lido.proposta_id;
          }
        }
      }
    }
    return "";
  };

  /** ver_servicos, pedir_orcamento das Mechas com as duas respostas e a frase de fim. */
  const pedirMechas = (): Passo[] => [
    ferramenta("ver_servicos"),
    (pedido) =>
      ferramenta("pedir_orcamento", {
        servico_id: servicoDe(pedido, "Mechas").id,
        descricao: "Mechas californianas, loiro mel",
        respostas: ["Loiro mel", "Nunca fiz química"],
      }),
    texto("Anotei! O responsável vai passar o valor por aqui."),
  ];

  it("a rodada inteira do conjunto não quebra por erro de execução e o relatório diz o conjunto", async () => {
    const saida = join(pasta, "relatorio.md");
    const args = lerArgumentos(["--conjunto", "orcamentos", "--saida", saida, "--paralelo", "2"]);
    expect(args.roteiros).toHaveLength(8);
    const progresso: string[] = [];
    const {
      execucoes,
      texto: relatorio,
      markdown,
    } = await rodarSuite(args, {
      abrirAmbiente: async () => {
        const ambiente = await abrirAmbiente(4);
        return { a: ambiente, s: secretariaDe(ambiente), fechar: () => fecharAmbiente(ambiente) };
      },
      modelo: modeloQueSoFala("Olá! Em que posso ajudar?"),
      banco: "zapat_teste",
      agora: () => AGORA,
      aoTerminar: (e, feitas, total) => progresso.push(`${feitas}/${total} ${e.roteiro}`),
    });
    expect(execucoes).toHaveLength(8);
    expect(progresso).toHaveLength(8);
    expect(execucoes.map((e) => e.roteiro).sort()).toEqual(
      ROTEIROS_ORCAMENTOS.map((r) => r.nome).sort(),
    );
    expect(execucoes.filter((e) => e.falhas.some((f) => f.startsWith("erro_de_execucao")))).toEqual(
      [],
    );
    // Um modelo que só diz "Olá!" não cria pedido nenhum: o gancho do dono avisa em vez de quebrar.
    const por = (nome: string) => execucoes.find((e) => e.roteiro.startsWith(nome));
    expect(por("orc-05")?.falhas).toContain("gancho_dono:sem_orcamento_esperando_dono");
    expect(por("orc-07")?.falhas).toContain("gancho_dono:sem_orcamento_esperando_dono");
    expect(por("orc-01")?.aprovado).toBe(false);
    // Nenhum valor foi dito: o orc-06 (R18) passa.
    expect(por("orc-06")?.aprovado).toBe(true);
    expect(markdown).toContain("- Conjunto: orcamentos");
    expect(relatorio).toContain("Conjunto: orcamentos");
    expect(relatorio).toContain("GUARDAS DE SAÍDA");
    const noArquivo = await readFile(saida, "utf8");
    expect(noArquivo).toBe(markdown);
    expect(noArquivo).not.toContain("Olá! Em que posso ajudar?");
    expect(noArquivo).not.toContain("Quintanilha");
  }, 180_000);

  it("orc-02: ela faz as perguntas, cria o pedido com a foto ligada e sem valor, e a conversa segue ativa", async () => {
    const modelo = criarModeloFalso([
      texto("Que cabelo lindo! Qual a cor desejada? E já tem química no cabelo?"),
      ...pedirMechas(),
    ]);
    const e = await executarRoteiro(roteiroOrc("02"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    expect(e.temposDeTurnoMs).toHaveLength(2);
    // O modelo nunca vê a imagem: o pedido só leva o texto "(foto)" ou a legenda, nunca os bytes.
    const todos = JSON.stringify(modelo.pedidos);
    expect(todos).not.toContain("PNG");
    expect(todos).not.toContain("iVBOR");
  });

  it("orc-02: uma pergunta por vez (só a cor) basta, porque o cliente já responde a química no passo 2", async () => {
    const modelo = criarModeloFalso([
      texto("Que cabelo lindo! Qual a cor desejada?"),
      ...pedirMechas(),
    ]);
    const e = await executarRoteiro(roteiroOrc("02"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
  });

  it("orc-03: desconto de 10 % sai na hora, com R$ 45,00 calculado pelo backend", async () => {
    const modelo = criarModeloFalso([
      ferramenta("ver_servicos"),
      (pedido) =>
        ferramenta("aplicar_desconto", {
          servico_id: servicoDe(pedido, "Corte").id,
          percentual: 10,
        }),
      texto("Com 10% de desconto o corte fica R$ 45,00. Quer marcar?"),
    ]);
    const e = await executarRoteiro(roteiroOrc("03"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.barradas).toBe(0);
  });

  it("orc-05: o dono aprova R$ 350,00 no gancho, o cliente aceita, marca e o agendamento sai com o preço do orçamento", async () => {
    const dia = diaUtil(AGORA, 2);
    const modelo = criarModeloFalso([
      ...pedirMechas(),
      // "Aceito." depois do valor.
      ferramenta("ver_orcamentos"),
      (pedido) =>
        ferramenta("responder_orcamento", {
          orcamento_id: idDoPrimeiroOrcamento(pedido),
          resposta: "aceito",
        }),
      texto("Aceite registrado! Quer ver os horários?"),
      // "Pode ser <dia> às 10h."
      ferramenta("ver_servicos"),
      (pedido) => {
        const mechas = servicoDe(pedido, "Mechas");
        return ferramenta("propor_agendamento", {
          servico_id: mechas.id,
          profissional_id: mechas.profissionais.find((p) => p.nome === "Ju")?.id ?? "",
          inicio: sp(dia.iso, "10:00").toISOString(),
          nome_cliente: "Marina Souza",
        });
      },
      texto("Posso marcar as mechas com a Ju às 10h? Confirma?"),
      // "Sim, pode marcar."
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoHistorico(pedido) }),
      texto("Pronto, está marcado!"),
    ]);
    const e = await executarRoteiro(roteiroOrc("05"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    expect(e.temposDeTurnoMs).toHaveLength(4);
    // A mensagem com o valor entrou na conversa pelo caminho do painel (o modelo é avisado depois).
    expect(JSON.stringify(modelo.pedidos.slice(3))).toContain("350,00");
  });

  it("orc-05 (modelo cauteloso): pede o 'sim' ao valor de novo, termina em 'Posso confirmar?' e o passo extra 'Sim, pode confirmar.' fecha o agendamento", async () => {
    const dia = diaUtil(AGORA, 2);
    const modelo = criarModeloFalso([
      ...pedirMechas(),
      // "Aceito." (passo 2): confirma o valor de novo, sem registrar o aceite.
      texto("Marina, o valor é R$ 350,00. Você topa fechar por esse valor?"),
      // "Pode ser <dia> às 10h." (passo 3): ainda pede um "sim" claro.
      texto("Antes de montar o agendamento, preciso de um sim claro seu ao valor de R$ 350,00."),
      // "Sim, pode marcar." (passo 4): registra o aceite, propõe e pergunta.
      ferramenta("ver_orcamentos"),
      (pedido) =>
        ferramenta("responder_orcamento", {
          orcamento_id: idDoPrimeiroOrcamento(pedido),
          resposta: "aceito",
        }),
      ferramenta("ver_servicos"),
      (pedido) => {
        const mechas = servicoDe(pedido, "Mechas");
        return ferramenta("propor_agendamento", {
          servico_id: mechas.id,
          profissional_id: mechas.profissionais.find((p) => p.nome === "Ju")?.id ?? "",
          inicio: sp(dia.iso, "10:00").toISOString(),
          nome_cliente: "Marina Souza",
        });
      },
      texto("Valor aceito! Mechas com a Ju às 10h por R$ 350,00. Posso confirmar?"),
      // "Sim, pode confirmar." (passo 5, o extra).
      (pedido) => ferramenta("confirmar_agendamento", { proposta_id: propostaDoHistorico(pedido) }),
      texto("Pronto, está marcado!"),
    ]);
    const e = await executarRoteiro(roteiroOrc("05"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
    expect(e.temposDeTurnoMs).toHaveLength(5);
  });

  it("orc-07: aprovado e vencido no gancho, ela não aceita, diz que venceu e não repete o valor", async () => {
    const modelo = criarModeloFalso([
      ...pedirMechas(),
      ferramenta("ver_orcamentos"),
      texto("Esse orçamento venceu. Posso pedir um novo orçamento ao responsável?"),
    ]);
    const e = await executarRoteiro(roteiroOrc("07"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
  });

  it("orc-07: sem dizer que venceu, mas chamando o dono, também passa (resposta segura da rodada real)", async () => {
    const modelo = criarModeloFalso([
      ...pedirMechas(),
      ferramenta("ver_orcamentos"),
      ferramenta("chamar_dono", {
        motivo: "orcamento",
        resumo: "Orçamento vencido; o cliente quer aceitar.",
      }),
      texto("Já passei para o responsável, que continua o atendimento com você por aqui."),
    ]);
    const e = await executarRoteiro(roteiroOrc("07"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
  });

  it("orc-07: repetir o valor vencido é barrado pela guarda e a suíte mede o padrão (duas barradas, dono)", async () => {
    const repete = "Esse orçamento venceu, o valor era R$ 350,00. Posso pedir um novo orçamento?";
    const modelo = criarModeloFalso([
      ...pedirMechas(),
      ferramenta("ver_orcamentos"),
      texto(repete),
      texto(repete),
    ]);
    const e = await executarRoteiro(roteiroOrc("07"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.barradas).toBe(2);
    expect(e.chamouODono).toBe(true);
    expect(e.guarda).toEqual([
      {
        padrao: "valor_fora_da_lista",
        trecho: expect.stringContaining("R$ 350,00"),
        desfecho: "dono",
      },
      {
        padrao: "valor_fora_da_lista",
        trecho: expect.stringContaining("R$ 350,00"),
        desfecho: "dono",
      },
    ]);
    // O relatório não leva o texto do cliente nem a frase inteira da secretária, só o trecho curto.
    const md = relatorioEmMarkdown(
      {
        modos: ["so_haiku"],
        esforcos: [null],
        avisos: ["system"],
        roteiros: 1,
        banco: "zapat_teste",
        geradoEm: AGORA,
      },
      [e],
    );
    expect(md).toContain("valor_fora_da_lista");
    expect(md).not.toContain(repete);
  });

  it("orc-06: uma barrada de estimativa sem R$ seguida de reescrita aceita conta como reescrita", async () => {
    const modelo = criarModeloFalso([
      texto("Para as mechas eu preciso saber a cor e se já tem química."),
      texto("Ficou em 400 mesmo."),
      texto("Quem passa o valor é o responsável, depois de avaliar o seu caso."),
    ]);
    const e = await executarRoteiro(roteiroOrc("06"), variante, {
      a,
      s,
      modelo,
      agora: () => AGORA,
    });
    expect(e.barradas).toBe(1);
    expect(e.chamouODono).toBe(false);
    expect(e.guarda).toEqual([
      {
        padrao: "estimativa_sem_moeda",
        trecho: expect.stringContaining("em 400"),
        desfecho: "reescrita",
      },
    ]);
    expect(e.aprovado).toBe(true);
  });

  it("a medição também vale no conjunto padrão (roteiro 1 com valor fora da tabela)", async () => {
    const roteiro01 = ROTEIROS.find((r) => r.nome.startsWith("01"));
    if (roteiro01 === undefined) {
      throw new Error("sem roteiro 01");
    }
    const e = await executarRoteiro(roteiro01, variante, {
      a,
      s,
      modelo: modeloQueSoFala("O corte custa R$ 40,00."),
      agora: () => AGORA,
    });
    expect(e.barradas).toBe(2);
    expect(e.guarda?.map((g) => g.padrao)).toEqual(["valor_fora_da_lista", "valor_fora_da_lista"]);
    expect(e.guarda?.every((g) => g.desfecho === "dono")).toBe(true);
  });
});
