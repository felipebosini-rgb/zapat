import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelar as cancelarNaAgenda } from "../src/db/agenda.ts";
import { obterCofre } from "../src/db/chaves.ts";
import { gestaoPorToken, remarcarPeloLink } from "../src/db/link-marcacao.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { criarSecretariaAgenda } from "../src/db/secretaria-agenda.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import {
  type FatosDaReserva,
  type MotivoDevolucao,
  type SituacaoDaPagina,
  situacaoDaPagina,
} from "../src/dominio/pagamento.ts";
import { criarMercadoPagoFalso, type MercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { criarPagamentoOnline } from "../src/pagamento/online.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import { criarLimiteIp, type LimiteIp } from "../src/web/limite-ip.ts";
import { TEXTO_DA_DEVOLUCAO } from "../src/web/textos-devolucao.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { fone, permitirMarcar, validaDesdeDe } from "./ajudantes/link-marcacao.ts";
import { urlGestao } from "./ajudantes/link-web.ts";
import { cofreDeTeste } from "./ajudantes/mercado-pago-banco.ts";
import {
  confirmarComPagamento,
  donoQuery,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  type Reserva,
  semearReserva,
  vencida,
} from "./ajudantes/pagamento.ts";
import { executorDe } from "./ajudantes/pagamento-online.ts";
import {
  desativarEmpresa,
  devolucaoNaReserva,
  mundoComChave,
  pagamentoEmSituacao,
  pagamentoFalso,
  pagamentoReal,
  renomear,
  reservaComCheckout,
  URL_BASE_PAGINA,
} from "./ajudantes/pagina-pagamento.ts";
import {
  abrirConversa,
  ctxDe,
  type Secretaria,
  secretariaDe,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

// A leitura da página pode falhar (erro inesperado no banco): o teste de 500 liga o aviso. Fora dele,
// a função é a real.
const { falhar } = vi.hoisted(() => ({ falhar: { ativo: false } }));
vi.mock("../src/db/pagina-pagamento.ts", async (original) => {
  const real = await original<typeof import("../src/db/pagina-pagamento.ts")>();
  return {
    ...real,
    lerPaginaPagamento: (referencia: string) =>
      falhar.ativo
        ? Promise.reject(new Error("banco indisponível (teste)"))
        : real.lerPaginaPagamento(referencia),
  };
});

/**
 * A página de pagamento da reserva (fatia C1, etapa 3): `/pagamento/:referencia` e o "Simular
 * pagamento" do falso. Banco de verdade (`zapat_b_teste`) e o servidor HTTP em memória. O MP é o
 * falso, em três montagens: com simulador (`falso`), sem simulador (`real`) e nenhum (`nulo`).
 */

let a: Ambiente;
let mp: MercadoPagoFalso;
let logs: string[] = [];
let servidores: ServidorDeTeste[] = [];

const DIA = diaDeHoje(3);
const NOME_CLIENTE = "Maria da Silva";
const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const SEM_LIMITE = (): LimiteIp => criarLimiteIp({ maximo: 1_000_000 });

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  mp = criarMercadoPagoFalso();
  logs = [];
  servidores = [];
});

/** Um servidor com a montagem pedida do pagamento (`nulo` = sem pagamento; `real` e `falso` como nos ajudantes). */
async function montar(
  modo: "falso" | "real" | "nulo",
  o: { limite?: LimiteIp; pagamento?: PagamentoOnline | null } = {},
): Promise<ServidorDeTeste> {
  const pagamento =
    o.pagamento !== undefined
      ? o.pagamento
      : modo === "nulo"
        ? null
        : modo === "falso"
          ? pagamentoFalso(a, mp, logCapturado())
          : pagamentoReal(a, mp, logCapturado());
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
    limitePaginaPagamento: o.limite ?? SEM_LIMITE(),
  });
  servidores.push(s);
  return s;
}

/** Um log que guarda o texto (para provar que a referência e o endereço não entram nele). */
function logCapturado() {
  return {
    info: (campos: object, msg: string) => logs.push(JSON.stringify([campos, msg])),
    warn: (campos: object, msg: string) => logs.push(JSON.stringify([campos, msg])),
    error: (campos: object, msg: string) => logs.push(JSON.stringify([campos, msg])),
  };
}

async function mundoComCheckout(): Promise<Mundo> {
  return mundoComChave(a, mp);
}

const pagina = (s: ServidorDeTeste, referencia: string) => obter(s, `/pagamento/${referencia}`);

/** A hora "HH:MM" em que a reserva segura o horário, como a página mostra. */
async function horaAte(m: Mundo, cobrancaId: string): Promise<string> {
  const linhas = await donoQuery<{ hm: string }>(
    a,
    `SELECT to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'HH24:MI') AS hm
       FROM public.cobrancas c JOIN public.empresas e ON e.id = c.empresa_id
      WHERE c.id = $1`,
    [cobrancaId],
    m.empresa,
  );
  return linhas[0]?.hm ?? "";
}

/** Um dono logado no painel (para o cancelamento que a empresa faz pelo painel). */
async function donoLogado(s: ServidorDeTeste, m: Mundo, email = "dono@pagina.test") {
  await contaComSenha(a.dono, {
    email,
    empresaId: m.empresa,
    papel: "dono",
    nome: "Dona Ju",
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return navegador;
}

/** Cancela a reserva pelo painel do dono (o caminho que a empresa usa). */
async function cancelarPeloDono(
  s: ServidorDeTeste,
  m: Mundo,
  r: Pick<Reserva, "agendamentoId">,
  visto = "pago",
) {
  const dono = await donoLogado(s, m);
  const resposta = await postarLogado(dono, `/painel/agenda/${r.agendamentoId}/cancelar`, {
    motivo: "",
    visto,
  });
  expect(resposta.statusCode).toBe(303);
}

// ---------------------------------------------------------------------------------------------
// P3-1: a situação, função pura
// ---------------------------------------------------------------------------------------------

/** Os fatos de uma reserva, com os campos que a situação lê (o resto não entra na regra). */
function fatos(o: Partial<FatosDaReserva> = {}): FatosDaReserva {
  return {
    statusOriginal: "proposto",
    statusAtual: "proposto",
    estadoCobranca: "aguardando",
    pago: false,
    prazoPassou: false,
    devolucao: null,
    testeSemCobranca: false,
    ...o,
  };
}

/**
 * A regra do §1 escrita à mão, em ordem, como uma lista de perguntas. É o gabarito da função: se as
 * duas divergirem em alguma combinação, uma delas está errada.
 */
function gabarito(f: FatosDaReserva, emAnalise: boolean): SituacaoDaPagina {
  if (f.pago) {
    return f.statusAtual === "confirmado" ? "confirmado" : "pago_e_cancelado";
  }
  if (f.statusOriginal === "expirado" || f.statusOriginal === "cancelado") {
    if (f.devolucao !== null) {
      return "devolvido";
    }
  }
  if (emAnalise) {
    return "analisando";
  }
  if (f.statusOriginal === "cancelado") {
    return "cancelado";
  }
  if (f.testeSemCobranca) {
    return "teste";
  }
  if (f.statusOriginal === "proposto") {
    if (!f.prazoPassou) {
      if (f.estadoCobranca === "aguardando") {
        return "pagar";
      }
      if (f.estadoCobranca === "criando") {
        return "preparando";
      }
    }
  }
  return "vencido";
}

describe("P3-1. situacaoDaPagina (pura)", () => {
  it("tabela escrita à mão: cada situação do §1 com o caso que a provoca", () => {
    const devolvida = { motivo: "valor_diferente" as const, estado: "pendente" as const };
    const casos: [string, FatosDaReserva, boolean, SituacaoDaPagina][] = [
      [
        "paga, atual confirmado",
        fatos({ pago: true, statusAtual: "confirmado", statusOriginal: "confirmado" }),
        false,
        "confirmado",
      ],
      [
        "paga, atual cancelado",
        fatos({ pago: true, statusAtual: "cancelado", statusOriginal: "confirmado" }),
        false,
        "pago_e_cancelado",
      ],
      [
        "expirado com devolução",
        fatos({
          statusOriginal: "expirado",
          statusAtual: "expirado",
          estadoCobranca: "encerrada",
          devolucao: devolvida,
        }),
        false,
        "devolvido",
      ],
      [
        "cancelado com devolução",
        fatos({ statusOriginal: "cancelado", statusAtual: "cancelado", devolucao: devolvida }),
        false,
        "devolvido",
      ],
      [
        "expirado com devolução e em análise",
        fatos({ statusOriginal: "expirado", statusAtual: "expirado", devolucao: devolvida }),
        true,
        "devolvido",
      ],
      ["proposto em análise", fatos(), true, "analisando"],
      [
        "cancelado sem devolução",
        fatos({
          statusOriginal: "cancelado",
          statusAtual: "cancelado",
          estadoCobranca: "encerrada",
        }),
        false,
        "cancelado",
      ],
      [
        "conversa de teste no prazo",
        fatos({ testeSemCobranca: true, estadoCobranca: "criando" }),
        false,
        "teste",
      ],
      [
        "conversa de teste com prazo passado",
        fatos({ testeSemCobranca: true, prazoPassou: true }),
        false,
        "teste",
      ],
      [
        "proposto no prazo, cobrança aguardando",
        fatos({ estadoCobranca: "aguardando" }),
        false,
        "pagar",
      ],
      [
        "proposto no prazo, cobrança criando",
        fatos({ estadoCobranca: "criando" }),
        false,
        "preparando",
      ],
      ["proposto com prazo passado", fatos({ prazoPassou: true }), false, "vencido"],
      [
        "proposto no prazo, cobrança encerrada",
        fatos({ estadoCobranca: "encerrada" }),
        false,
        "vencido",
      ],
      [
        "expirado sem devolução",
        fatos({ statusOriginal: "expirado", statusAtual: "expirado", estadoCobranca: "encerrada" }),
        false,
        "vencido",
      ],
      [
        "remarcado",
        fatos({ statusOriginal: "remarcado", statusAtual: "confirmado" }),
        false,
        "vencido",
      ],
    ];
    for (const [nome, f, emAnalise, esperada] of casos) {
      expect(situacaoDaPagina(f, emAnalise), nome).toBe(esperada);
    }
  });

  it("todas as combinações dos fatos: a função bate com o gabarito (3200 combinações)", () => {
    const origens = ["proposto", "confirmado", "cancelado", "remarcado", "expirado"] as const;
    const cobrancas = ["criando", "aguardando", "paga", "encerrada"] as const;
    const devolvidas = [
      null,
      { motivo: "valor_diferente" as const, estado: "pendente" as const },
    ] as const;
    let total = 0;
    for (const statusOriginal of origens)
      for (const statusAtual of origens)
        for (const estadoCobranca of cobrancas)
          for (const pago of [false, true])
            for (const prazoPassou of [false, true])
              for (const devolucao of devolvidas)
                for (const testeSemCobranca of [false, true])
                  for (const emAnalise of [false, true]) {
                    const f = fatos({
                      statusOriginal,
                      statusAtual,
                      estadoCobranca,
                      pago,
                      prazoPassou,
                      devolucao,
                      testeSemCobranca,
                    });
                    expect(situacaoDaPagina(f, emAnalise), JSON.stringify([f, emAnalise])).toBe(
                      gabarito(f, emAnalise),
                    );
                    total += 1;
                  }
    expect(total).toBe(3200);
  });

  it("o aviso de devolução de todo motivo e estado existe na tabela de textos", () => {
    const motivos: MotivoDevolucao[] = [
      "horario_ocupado",
      "pagamento_repetido",
      "reserva_cancelada",
      "valor_diferente",
      "orcamento_usado",
    ];
    for (const motivo of motivos) {
      for (const estado of ["pendente", "feita", "falhou"] as const) {
        expect(TEXTO_DA_DEVOLUCAO[motivo][estado].length).toBeGreaterThan(0);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// C1-17 e P3-2 a P3-4: o que cada situação mostra
// ---------------------------------------------------------------------------------------------

describe("C1-17. a página em cada situação do §5.2", () => {
  it("pagar com o MP real (sem simulador): o botão Pagar, o horário reservado e o 'Já pagou?'", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    const s = await montar("real");
    const resposta = await pagina(s, r.referencia);
    expect(resposta.statusCode).toBe(200);
    const ate = await horaAte(m, r.cobrancaId);
    expect(resposta.body).toContain(
      `Reservado até ${ate}. O horário só fica confirmado depois do pagamento.`,
    );
    expect(resposta.body).toMatch(
      /<a class="ax-botao" href="https:\/\/www\.mercadopago\.com\.br\/[^"]+" rel="noreferrer">Pagar<\/a>/,
    );
    expect(resposta.body).toContain(`Já pagou? <a href="/pagamento/${r.referencia}">Atualizar</a>`);
    expect(resposta.body).not.toContain("Simular pagamento");
    expect(resposta.body).toContain(`>Pagar</a>`);
  });

  it("pagar com o simulador: o botão é o formulário 'Simular pagamento', no lugar de Pagar", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    const s = await montar("falso");
    const resposta = await pagina(s, r.referencia);
    expect(resposta.body).toContain(
      `<form method="post" action="/pagamento/${r.referencia}/simular">`,
    );
    expect(resposta.body).toContain(">Simular pagamento</button>");
    expect(resposta.body).not.toContain(">Pagar</a>");
  });

  it("preparando: cobrança criando, sem botão, com Atualizar", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("Preparando o pagamento.");
    expect(resposta.body).toContain(`<a href="/pagamento/${r.referencia}">Atualizar</a>`);
    expect(resposta.body).not.toContain("ax-botao");
  });

  it("vencido: prazo acabou e o horário foi liberado (sem botão, com Atualizar)", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain(
      "O prazo acabou e o horário foi liberado. Se você já pagou, ele é confirmado se ainda estiver livre; senão, o valor volta.",
    );
    expect(resposta.body).not.toContain("ax-botao");
    expect(resposta.body).toContain("Atualizar");
  });

  it("confirmado: 'Horário confirmado.' e o dia e a hora do atendimento", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("Horário confirmado.");
    expect(resposta.body).toContain('<dd class="pn-hora">10:00</dd>');
    expect(resposta.body).not.toContain("ax-botao");
  });

  it("pago e cancelado pelo dono: 'Atendimento cancelado. Fale com a empresa sobre o valor.'", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const s = await montar("real");
    await cancelarPeloDono(s, m, r);
    const resposta = await pagina(s, r.referencia);
    expect(resposta.body).toContain("Atendimento cancelado. Fale com a empresa sobre o valor.");
    expect(resposta.body).not.toContain("Horário confirmado.");
  });

  it("cancelado pelo dono antes de pagar: 'Reserva cancelada.'", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const s = await montar("real");
    await cancelarPeloDono(s, m, r, "aguardando_pagamento");
    const resposta = await pagina(s, r.referencia);
    expect(resposta.body).toContain("Reserva cancelada.");
  });

  it("expirado sem devolução: a mesma frase de 'vencido'", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("O prazo acabou e o horário foi liberado.");
  });

  it("conversa de teste com conta de produção: 'Este é um teste.' e nenhum botão", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await ligarConexao(a, m.empresa, { ambiente: "producao" });
    const sComConta = secretariaComConta(m, "producao");
    const r = await reservaDeTeste(sComConta, m);
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("Este é um teste. Nenhuma cobrança foi aberta.");
    expect(resposta.body).not.toContain("ax-botao");
    expect(resposta.body).not.toContain("Simular pagamento");
  });

  it("pago em dobro (o segundo devolvido) e depois cancelado: 'Atendimento cancelado.' e o aviso do segundo", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    await devolucaoNaReserva(a, m, r, { motivo: "pagamento_repetido", estado: "feita" });
    const s = await montar("real");
    await cancelarPeloDono(s, m, r);
    const resposta = await pagina(s, r.referencia);
    expect(resposta.body).toContain("Atendimento cancelado. Fale com a empresa sobre o valor.");
    expect(resposta.body).toContain(TEXTO_DA_DEVOLUCAO.pagamento_repetido.feita);
  });

  it("devolvido (expirado com devolução): o aviso da devolução é o conteúdo da página", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      ...vencida(),
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
    await devolucaoNaReserva(a, m, r, { motivo: "horario_ocupado", estado: "pendente" });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain(TEXTO_DA_DEVOLUCAO.horario_ocupado.pendente);
    expect(resposta.body).toContain('class="ax-aviso erro" role="alert"');
  });

  it("C1-24. devolução pendente, feita e falhou: cada texto e o aviso de confirmação ou de alerta", async () => {
    const estados = [
      ["pendente", "ax-aviso erro"],
      ["feita", "ax-aviso ok"],
      ["falhou", "ax-aviso erro"],
    ] as const;
    // Os textos escritos aqui (e não lidos da tabela): uma troca de palavra na tabela aparece.
    const TEXTOS_LITERAIS = {
      pendente:
        "Recebemos seu pagamento, mas o horário não pôde ser mantido. O valor será devolvido.",
      feita: "O valor pago foi devolvido.",
      falhou: "Não conseguimos devolver o valor ainda. Fale com o estabelecimento.",
    };
    for (const [estado, classe] of estados) {
      await limparTudo(a);
      mp = criarMercadoPagoFalso();
      const m = await mundoComCheckout();
      const r = await semearReserva(a, m, {
        inicio: sp(DIA, "10:00"),
        telefone: fone(1),
        ...vencida(),
      });
      expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
      await devolucaoNaReserva(a, m, r, { motivo: "horario_ocupado", estado });
      const resposta = await pagina(await montar("real"), r.referencia);
      expect(resposta.body, estado).toContain(TEXTOS_LITERAIS[estado]);
      expect(resposta.body, estado).toContain(classe);
    }
  });

  it("C1-25. pagamento pending no prazo mantém o botão Pagar; in_process mostra 'analisando' sem botão", async () => {
    const m = await mundoComCheckout();
    const pendente = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    await pagamentoEmSituacao(a, m, pendente, "pending");
    const sPendente = await pagina(await montar("real"), pendente.referencia);
    expect(sPendente.body).toContain(">Pagar</a>");
    expect(sPendente.body).not.toContain("O Mercado Pago está analisando");

    const m2 = await mundoComCheckout();
    const analise = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m2,
      sp(DIA, "11:00"),
      fone(2),
    );
    await pagamentoEmSituacao(a, m2, analise, "in_process");
    const sAnalise = await pagina(await montar("real"), analise.referencia);
    expect(sAnalise.body).toContain(
      "O Mercado Pago está analisando o pagamento. Esta página mostra o resultado.",
    );
    expect(sAnalise.body).not.toContain("ax-botao");
  });

  it("C1-25b. pagamento authorized (autorizado, ainda em análise) também é 'analisando' sem botão", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "14:00"),
      fone(3),
    );
    await pagamentoEmSituacao(a, m, r, "authorized");
    const s = await pagina(await montar("real"), r.referencia);
    expect(s.body).toContain(
      "O Mercado Pago está analisando o pagamento. Esta página mostra o resultado.",
    );
    expect(s.body).not.toContain("ax-botao");
  });

  it("P3-2. proposto com devolução de valor diferente: o aviso e o botão Pagar juntos", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    await devolucaoNaReserva(a, m, r, { motivo: "valor_diferente", estado: "pendente" });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain(TEXTO_DA_DEVOLUCAO.valor_diferente.pendente);
    expect(resposta.body).toContain(">Pagar</a>");
  });

  it("empresa inativa: a situação aparece, sem o botão Pagar", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    await desativarEmpresa(a, m.empresa);
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.statusCode).toBe(200);
    expect(resposta.body).toContain("Reservado até");
    expect(resposta.body).not.toContain("ax-botao");
    expect(resposta.body).not.toContain(">Pagar</a>");
  });

  it("endereço de checkout que não passa na conferência: sem botão, texto de preparando", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    // O banco só grava o endereço junto com o id do checkout, e uma vez só: a cobrança vai a
    // `aguardando` direto com um endereço de outro site (o que a página não pode mostrar).
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3 WHERE id = $1",
          [r.cobrancaId, "pref-fora", "https://evil.example.com/pagar"],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("Preparando o pagamento.");
    expect(resposta.body).not.toContain("evil.example.com");
    expect(resposta.body).not.toContain("ax-botao");
  });

  it("C1-11. remarcar o pago: a página mostra a hora nova; remarcar o proposto é recusado e a página não muda", async () => {
    const m = await mundoComCheckout();
    const pago = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, pago);
    const validaDesde = await validaDesdeDe(a, m.empresa);
    const nova = await remarcarPeloLink(
      m.empresa,
      pago.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "11:00") },
      gerarCodigoLink(),
      validaDesde,
    );
    expect(nova?.ok).toBe(true);
    const resposta = await pagina(await montar("real"), pago.referencia);
    expect(resposta.body).toContain("Horário confirmado.");
    expect(resposta.body).toContain('<dd class="pn-hora">11:00</dd>');
    expect(resposta.body).not.toContain('<dd class="pn-hora">10:00</dd>');

    const proposto = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "14:00"),
      fone(2),
    );
    const recusa = await remarcarPeloLink(
      m.empresa,
      proposto.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "15:00") },
      gerarCodigoLink(),
      validaDesde,
    );
    expect(recusa).toEqual({ ok: false, motivo: "aguardando_pagamento" });
    const depois = await pagina(await montar("real"), proposto.referencia);
    expect(depois.body).toContain('<dd class="pn-hora">14:00</dd>');
    expect(depois.body).toContain(">Pagar</a>");
  });

  it("C1-23. pago, remarcado e cancelado pelo dono: 'Atendimento cancelado' na página", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    const validaDesde = await validaDesdeDe(a, m.empresa);
    const nova = await remarcarPeloLink(
      m.empresa,
      r.token,
      { profissionalId: m.profissional, inicio: sp(DIA, "11:00") },
      gerarCodigoLink(),
      validaDesde,
    );
    expect(nova?.ok).toBe(true);
    const atual = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.agendamentos WHERE remarcado_de_id = $1",
      [r.agendamentoId],
      m.empresa,
    );
    const idAtual = atual[0]?.id ?? "";
    expect(await cancelarNaAgenda(m.empresa, a.ator, idAtual, "desistiu", { visto: "pago" })).toBe(
      "ok",
    );
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("Atendimento cancelado. Fale com a empresa sobre o valor.");
    expect(resposta.body).not.toContain("Horário confirmado.");
    expect(resposta.body).not.toContain("Simular pagamento");
  });

  it("P3-4. em cada situação: sem nome, telefone nem profissional; sem script; um botão só em pagar", async () => {
    const m = await mundoComCheckout();
    const profissional = (
      await donoQuery<{ nome: string }>(
        a,
        "SELECT nome FROM public.profissionais WHERE id = $1",
        [m.profissional],
        m.empresa,
      )
    )[0]?.nome;
    expect(profissional).toBeDefined();
    await renomear(a, m, { empresa: "Barbearia do Centro" });
    const telefone = fone(1);
    const cenarios: [SituacaoDaPagina, string][] = [];
    const pagar = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
      telefone,
    );
    cenarios.push(["pagar", pagar.referencia]);
    const preparando = await semearReserva(a, m, { inicio: sp(DIA, "11:00"), telefone: fone(2) });
    cenarios.push(["preparando", preparando.referencia]);
    const confirmado = await semearReserva(a, m, { inicio: sp(DIA, "15:00"), telefone: fone(3) });
    await confirmarComPagamento(a, m, confirmado);
    cenarios.push(["confirmado", confirmado.referencia]);
    const s = await montar("real");
    for (const [situacao, referencia] of cenarios) {
      const resposta = await pagina(s, referencia);
      expect(resposta.statusCode, situacao).toBe(200);
      expect(resposta.body, situacao).not.toContain(NOME_CLIENTE);
      expect(resposta.body, situacao).not.toContain(telefone);
      expect(resposta.body, situacao).not.toContain(fone(3));
      expect(resposta.body, situacao).not.toContain(profissional ?? "");
      expect(resposta.body, situacao).not.toMatch(/<script/i);
      const botoes = (resposta.body.match(/class="ax-botao"|<button/g) ?? []).length;
      expect(botoes, situacao).toBe(situacao === "pagar" ? 1 : 0);
    }
  });

  it("P3-5. nome da empresa e do serviço com marcação HTML saem escapados", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await renomear(a, m, { empresa: "<b>Barbearia</b>", servico: "<b>Corte</b>" });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.body).toContain("&lt;b&gt;Corte&lt;/b&gt;");
    expect(resposta.body).toContain("&lt;b&gt;Barbearia&lt;/b&gt;");
    expect(resposta.body).not.toContain("<b>");
  });
});

// ---------------------------------------------------------------------------------------------
// C1-18 e C1-19: a referência, o limite e o simulador
// ---------------------------------------------------------------------------------------------

describe("C1-18. referência inválida, de outra empresa e o limite por IP", () => {
  it("inexistente e malformada dão o mesmo 404", async () => {
    const s = await montar("real");
    const inexistente = await pagina(s, gerarCodigoLink());
    const curta = await pagina(s, "abc");
    const longa = await pagina(s, `${gerarCodigoLink()}x`);
    for (const r of [inexistente, curta, longa]) {
      expect(r.statusCode).toBe(404);
    }
    expect(curta.body).toBe(inexistente.body);
    expect(longa.body).toBe(inexistente.body);
  });

  it("a query da volta do Mercado Pago é ignorada", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const s = await montar("real");
    const sem = await pagina(s, r.referencia);
    const com = await obter(s, `/pagamento/${r.referencia}?collection_id=1&status=approved`);
    expect(com.statusCode).toBe(200);
    expect(com.body).toBe(sem.body);
  });

  it("de outra empresa: abre a página dela, com o nome dela", async () => {
    const m1 = await mundoComCheckout();
    const m2 = await mundoComCheckout();
    const r1 = await semearReserva(a, m1, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const r2 = await semearReserva(a, m2, { inicio: sp(DIA, "10:00"), telefone: fone(2) });
    await renomear(a, m1, { empresa: "Primeira Barbearia" });
    await renomear(a, m2, { empresa: "Segunda Barbearia" });
    const s = await montar("real");
    expect((await pagina(s, r1.referencia)).body).toContain("Primeira Barbearia");
    expect((await pagina(s, r2.referencia)).body).toContain("Segunda Barbearia");
    expect((await pagina(s, r2.referencia)).body).not.toContain("Primeira Barbearia");
  });

  it("erro inesperado na leitura da página: 500 com a página de erro e no-store, nunca 200", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    const s = await montar("real");
    falhar.ativo = true;
    try {
      const resposta = await pagina(s, r.referencia);
      expect(resposta.statusCode).toBe(500);
      expect(resposta.headers["cache-control"]).toBe("no-store");
      expect(resposta.body).toContain("Algo deu errado");
    } finally {
      falhar.ativo = false;
    }
  });

  it("61º acesso em 5 minutos: 429 com Retry-After; a página e o 404 contam no mesmo limite", async () => {
    const s = await montar("real", { limite: criarLimiteIp({ maximo: 60 }) });
    for (let i = 0; i < 60; i += 1) {
      expect((await pagina(s, gerarCodigoLink())).statusCode).toBe(404);
    }
    const recusado = await pagina(s, gerarCodigoLink());
    expect(recusado.statusCode).toBe(429);
    expect(Number(recusado.headers["retry-after"])).toBeGreaterThan(0);
    expect(recusado.headers["cache-control"]).toBe("no-store");
  });

  it("cabeçalhos: no-store, Referrer-Policy no-referrer e noindex", async () => {
    const m = await mundoComCheckout();
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const resposta = await pagina(await montar("real"), r.referencia);
    expect(resposta.headers["cache-control"]).toBe("no-store");
    expect(resposta.headers["referrer-policy"]).toBe("no-referrer");
    expect(resposta.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(resposta.body).toContain('<meta name="robots" content="noindex, nofollow">');
  });
});

describe("C1-19. Simular pagamento (falso) e a rota com modo real", () => {
  it("o simular conta no mesmo limite por IP da página: com o limite gasto, 429 com Retry-After e nada é simulado", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const s = await montar("falso", { pagamento, limite: criarLimiteIp({ maximo: 1 }) });
    expect((await pagina(s, r.referencia)).statusCode).toBe(200);
    const recusado = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(recusado.statusCode).toBe(429);
    expect(Number(recusado.headers["retry-after"])).toBeGreaterThan(0);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual([]);
  });

  it("'já paguei' pela fachada: adianta a conferência e acorda o laço só quando adianta", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      await c.query("ALTER TABLE public.cobrancas DISABLE TRIGGER cobrancas_2_atualizado_em");
      await c.query(
        "UPDATE public.cobrancas SET atualizado_em = clock_timestamp() - interval '61 seconds' WHERE id = $1",
        [r.cobrancaId],
      );
      await c.query("ALTER TABLE public.cobrancas ENABLE TRIGGER cobrancas_2_atualizado_em");
    });
    const acordar = vi.spyOn(pagamento.laco, "acordar");
    expect(await pagamento.adiantarConferencia(m.empresa, r.cobrancaId)).toBe(true);
    expect(acordar).toHaveBeenCalledTimes(1);
    expect(await pagamento.adiantarConferencia(m.empresa, r.cobrancaId)).toBe(false);
    expect(acordar).toHaveBeenCalledTimes(1);
  });

  it("P3-6. ponta a ponta no falso: simular, uma rodada de rede, 'Horário confirmado.'; simular de novo não cria pagamento", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const s = await montar("falso", { pagamento });

    const antes = await pagina(s, r.referencia);
    expect(antes.body).toContain("Simular pagamento");

    const simulou = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(simulou.statusCode).toBe(303);
    expect(simulou.headers.location).toBe(`/pagamento/${r.referencia}`);
    await pagamento.laco.rodadaRede();
    const depois = await pagina(s, r.referencia);
    expect(depois.body).toContain("Horário confirmado.");

    const de_novo = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(de_novo.statusCode).toBe(303);
    await pagamento.laco.rodadaRede();
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.length).toBe(1);
    expect(pagos[0]?.destino).toBe("confirmou");
    expect((await pagina(s, r.referencia)).body).toContain("Horário confirmado.");
  });

  it("o simulador só simula a situação 'pagar': em cobrança criando, nada e 303", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    const s = await montar("falso", { pagamento });
    const resposta = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(resposta.statusCode).toBe(303);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual([]);
  });

  it("sem checkout no falso (referência que o falso não conhece): 303, nada cobrado, sem erro", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3 WHERE id = $1",
          [
            r.cobrancaId,
            "sem-falso",
            "https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=sem-falso",
          ],
        ),
      { atorId: ATOR_PAGAMENTO },
    );
    const s = await montar("falso", { pagamento });
    const resposta = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(resposta.statusCode).toBe(303);
    expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toEqual([]);
  });

  it("modo real: sem a rota de simular (403 pelo _csrf, não 404) e sem o botão", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const s = await montar("real");
    // Sem a rota registrada, o POST de mesma origem para de vez na conferência do `_csrf` (403), antes
    // do 404: a rota não existe para ninguém, e a página não mostra o botão.
    const resposta = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(resposta.statusCode).toBe(403);
    expect(resposta.body).toContain("Formulário expirado");
    expect((await pagina(s, r.referencia)).body).not.toContain("Simular pagamento");
  });

  it("P3-8. pagamento nulo no servidor: o GET mostra a situação; o POST não tem rota (403)", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    const s = await montar("nulo");
    const resposta = await pagina(s, r.referencia);
    expect(resposta.statusCode).toBe(200);
    expect(resposta.body).toContain(">Pagar</a>");
    const simulou = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(simulou.statusCode).toBe(403);
  });

  it("P3-7. POST de outra origem: 403; POST de mesma origem sem rota: 403 pelo _csrf (desvio: não 404)", async () => {
    const m = await mundoComCheckout();
    const r = await reservaComCheckout(
      a,
      pagamentoFalso(a, mp, logCapturado()),
      m,
      sp(DIA, "10:00"),
    );
    const comFalso = await montar("falso", { pagamento: pagamentoFalso(a, mp, logCapturado()) });
    const deOutra = await postarForm(
      comFalso,
      `/pagamento/${r.referencia}/simular`,
      {},
      { origin: "https://site.exemplo.com" },
    );
    expect(deOutra.statusCode).toBe(403);
    const semRota = await montar("real");
    const mesmaOrigem = await postarForm(semRota, `/pagamento/${r.referencia}/simular`, {});
    expect(mesmaOrigem.statusCode).toBe(403);
    const deOutraSemRota = await postarForm(
      semRota,
      `/pagamento/${r.referencia}/simular`,
      {},
      { origin: "https://site.exemplo.com" },
    );
    expect(deOutraSemRota.statusCode).toBe(403);
  });

  it("P3-9. o log dos cenários não leva referência, endereço de checkout nem nome do cliente", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const s = await montar("falso", { pagamento });
    await pagina(s, r.referencia);
    await pagina(s, gerarCodigoLink());
    await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    await pagamento.laco.rodadaRede();
    const texto = `${s.logs.texto()}${logs.join("")}`;
    expect(texto).not.toContain(r.referencia);
    expect(texto).not.toContain("pref_id");
    expect(texto).not.toContain("mercadopago.com.br");
    expect(texto).not.toContain(NOME_CLIENTE);
  });
});

// ---------------------------------------------------------------------------------------------
// Limites, gestão do link e a fronteira do simulador
// ---------------------------------------------------------------------------------------------

describe("C1-18b. o limite padrão da página e o link da gestão", () => {
  it("sem limite injetado: o 61º acesso em 5 minutos dá 429 (o padrão do servidor é 60)", async () => {
    const s = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: null,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    servidores.push(s);
    for (let i = 0; i < 60; i += 1) {
      expect((await pagina(s, gerarCodigoLink())).statusCode).toBe(404);
    }
    expect((await pagina(s, gerarCodigoLink())).statusCode).toBe(429);
  });

  it("gestão de uma reserva que aguarda pagamento: o link 'Abrir a página de pagamento' só existe com o simulador", async () => {
    const m = await mundoComCheckout();
    // O link vem antes da reserva: a gestão só vale para tokens criados depois do início do link.
    const codigo = await semearLink(a.dono, m.empresa);
    await permitirMarcar(a, m.empresa);
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const comSimulador = await montar("falso", { pagamento });
    const gestao = await obter(comSimulador, urlGestao(codigo, r.token));
    expect(gestao.statusCode).toBe(200);
    expect(gestao.body).toContain("Abrir a página de pagamento");
    expect(gestao.body).toContain(`href="/pagamento/${r.referencia}"`);
    const semSimulador = await montar("real");
    const sem = await obter(semSimulador, urlGestao(codigo, r.token));
    expect(sem.body).not.toContain("Abrir a página de pagamento");
  });

  it("o pagamento online em modo real não expõe o simulador, mesmo que o controle seja passado", () => {
    const real = criarPagamentoOnline({
      config: {
        modo: "real",
        ambiente: "teste",
        clientId: "c",
        clientSecret: "s",
        segredoAviso: "x",
      },
      urlBase: URL_BASE_PAGINA,
      comEmpresa: a.comEmpresa,
      cofre: cofreDeTeste(a),
      executor: executorDe(a),
      provedor: mp,
      relogio: () => new Date(),
      log: logCapturado(),
      simulador: mp.controle,
    });
    expect(real.simularPagamento).toBeUndefined();
  });

  it("a gestão leva a referência só numa reserva que aguarda pagamento", async () => {
    const m = await mundoComCheckout();
    await semearLink(a.dono, m.empresa);
    const validaDesde = await validaDesdeDe(a, m.empresa);
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    const aguardando = await gestaoPorToken(m.empresa, r.token, false, validaDesde);
    expect(aguardando?.estado).toBe("aguardando_pagamento");
    expect(aguardando?.referencia).toBe(r.referencia);
    await confirmarComPagamento(a, m, r);
    const paga = await gestaoPorToken(m.empresa, r.token, false, validaDesde);
    expect(paga?.estado).toBe("ativo");
    expect(paga?.referencia).toBeNull();
  });

  it("o simulador não paga de novo uma reserva já paga: nenhum pagamento a mais depois do simular", async () => {
    const m = await mundoComCheckout();
    const pagamento = pagamentoFalso(a, mp, logCapturado());
    const r = await reservaComCheckout(a, pagamento, m, sp(DIA, "10:00"));
    await confirmarComPagamento(a, m, r);
    const s = await montar("falso", { pagamento });
    const resposta = await postarForm(s, `/pagamento/${r.referencia}/simular`, {});
    expect(resposta.statusCode).toBe(303);
    await pagamento.laco.rodadaRede();
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.map((p) => p.destino)).toEqual(["confirmou"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Apoio: o teste de "teste" monta a secretária com a conta de produção (como na etapa 2)
// ---------------------------------------------------------------------------------------------

function secretariaComConta(_m: Mundo, ambiente: "producao" | "teste"): Secretaria {
  const base = secretariaDe(a);
  return {
    ...base,
    agenda: criarSecretariaAgenda({
      comEmpresa: a.comEmpresa,
      cofre: obterCofre(),
      cobranca: { ambiente },
    }),
  };
}

/** Uma proposta confirmada pela secretária numa conversa de teste: a reserva nasce "teste". */
async function reservaDeTeste(sComConta: Secretaria, m: Mundo): Promise<{ referencia: string }> {
  const c = await abrirConversa(sComConta, m.empresa, {
    canal: "simulador",
    telefone: telefoneTeste(1),
  });
  const p = await sComConta.agenda.proporMarcacao(
    ctxDe(c),
    await vezDe(sComConta, c),
    {
      servicoId: m.servicoPago,
      profissionalId: m.profissional,
      inicio: sp(DIA, "10:00"),
      nomeCliente: "Teste",
    },
    1,
  );
  if (!p.ok) {
    throw new Error(`proposta recusada: ${p.motivo}`);
  }
  const r = await sComConta.agenda.confirmarProposta(
    ctxDe(c),
    await vezDe(sComConta, c),
    p.propostaId,
  );
  if (!r.ok) {
    throw new Error(`confirmação recusada: ${r.motivo}`);
  }
  const linhas = await donoQuery<{ referencia: string }>(
    a,
    "SELECT referencia FROM public.cobrancas WHERE agendamento_id = $1",
    [r.agendamentoId],
    m.empresa,
  );
  return { referencia: linhas[0]?.referencia ?? "" };
}
