import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DevolucaoAberta } from "../src/db/devolucoes-abertas.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { SituacaoDaDevolucaoAberta } from "../src/dominio/devolucao-aberta.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso, type MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { secaoDeDevolucoes } from "../src/web/devolucoes-da-tela.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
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
  semearEmpresa,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, linkDe } from "./ajudantes/link-marcacao.ts";
import { comConexao, devolucaoVencida } from "./ajudantes/mercado-pago-banco.ts";
import {
  aprovado,
  donoQuery,
  inserirPagamento,
  type Mundo,
  mundoPagamento,
  type Reserva,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

/**
 * A seção "Devoluções" da tela Pagamento (B2a, PR F, etapa A2). A seção sem banco confere cada linha
 * das duas tabelas do briefing; o resto é a página de verdade, com o banco, o servidor HTTP e o Mercado
 * Pago falso (nada sai para a rede). Dinheiro em centavos, com o esperado exato.
 */

const FUSO = "America/Sao_Paulo";
const CSRF = "csrf-de-teste";
const ID_DEVOLUCAO = "0196f3a2-0000-7000-8000-000000000001";
const ID_ATENDIMENTO = "0196f3a2-0000-7000-8000-000000000002";
const DIA = diaDeHoje(5);
const URL_BASE = "https://painel.teste";
const SENHA_ERRADA = "Senha-Errada-Teste-99";

// ---------------------------------------------------------------------------------------------------
// Sem banco: a seção, linha por linha.
// ---------------------------------------------------------------------------------------------------

/** Uma devolução de 80 reais para Maria, às 10:00 de São Paulo (13:00 UTC), com a situação dada. */
function devolucaoFalsa(
  situacao: SituacaoDaDevolucaoAberta,
  o: Partial<Omit<DevolucaoAberta, "situacao">> = {},
): DevolucaoAberta {
  return {
    id: ID_DEVOLUCAO,
    agendamentoId: ID_ATENDIMENTO,
    servicoNome: "Corte",
    clienteNome: "Maria",
    inicio: new Date("2027-01-05T13:00:00Z"),
    valorCentavos: 8000,
    devolvidoCentavos: 0,
    motivo: "pagamento_repetido",
    situacao,
    ...o,
  };
}

function secao(itens: readonly DevolucaoAberta[], haMais = false): string {
  return String(secaoDeDevolucoes({ itens, haMais }, FUSO, CSRF));
}

describe("secaoDeDevolucoes (sem banco)", () => {
  it("sem devolução aberta: não sai nada (a tela fica igual à de antes)", () => {
    expect(secaoDeDevolucoes({ itens: [], haMais: false }, FUSO, CSRF)).toBe("");
  });

  it("a seção tem o título, o id, a lista e o valor, o motivo, o atendimento e o link", () => {
    const html = secao([devolucaoFalsa({ tipo: "contestada" })]);
    expect(html).toContain('<div class="ax-cartao pn-cartao-devolucoes" id="devolucoes">');
    expect(html).toContain('<p class="ax-intro">Devoluções que o sistema ainda não concluiu.</p>');
    expect(html).toContain('<h2 class="ax-titulo-secao">Devoluções</h2>');
    expect(html).toContain(
      '<p class="pn-devolucao-valor"><strong>R$ 80,00</strong> para Maria</p>',
    );
    expect(html).toContain(
      '<p class="ax-nota">Corte, 05/01/2027 às 10:00. Motivo: o cliente pagou mais de uma vez.</p>',
    );
    expect(html).toContain(
      `<a href="/painel/agenda/${ID_ATENDIMENTO}" aria-label="Ver o atendimento de Maria, 05/01/2027 às 10:00">Ver o atendimento</a>`,
    );
  });

  it("contestada: o texto do cartão, sem botão (mesmo que a conta esteja parada)", () => {
    const html = secao([devolucaoFalsa({ tipo: "contestada" })]);
    expect(html).toContain(
      "<p>O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Tentar de novo não resolve.</p>",
    );
    expect(html).not.toContain("</button>");
  });

  it("conta parada: o número e 'Parada', nunca 'Em andamento', sem botão", () => {
    const html = secao([devolucaoFalsa({ tipo: "conta_parada", mpUsuario: "111" })]);
    expect(html).toContain(
      "<p>Parada: a conta de número 111 perdeu o acesso ao Mercado Pago. Ligue essa conta de novo ou devolva direto no Mercado Pago. Se você já devolveu por lá, não precisa fazer mais nada.</p>",
    );
    expect(html).not.toContain("Em andamento");
    expect(html).not.toContain("</button>");
  });

  it("conta desligada com número e sem número", () => {
    expect(secao([devolucaoFalsa({ tipo: "conta_desligada", mpUsuario: "222" })])).toContain(
      "<p>Esta devolução é da conta de número 222, que está desligada. Ligue essa conta de novo ou devolva direto no Mercado Pago. Se você já devolveu por lá, não precisa fazer mais nada.</p>",
    );
    expect(secao([devolucaoFalsa({ tipo: "conta_desligada", mpUsuario: null })])).toContain(
      "<p>Esta devolução é de uma conta que está desligada. Devolva direto no Mercado Pago. Se você já devolveu por lá, não precisa fazer mais nada.</p>",
    );
  });

  it("falhou: cada código da tabela tem o seu fim de frase, e o botão sai", () => {
    const casos: readonly (readonly [string | null, string])[] = [
      ["recusado", ": o Mercado Pago recusou o pedido. Confira se há saldo na conta."],
      ["sem_rede", ": o Mercado Pago não respondeu."],
      ["prazo", ": o Mercado Pago não respondeu."],
      ["limite", ": o Mercado Pago pediu para esperar."],
      ["sem_acesso", ": a conta estava sem acesso ao Mercado Pago."],
      ["resposta_invalida", ": o Mercado Pago respondeu algo inesperado."],
      ["pagamento_nao_encontrado", ": o Mercado Pago não encontrou este pagamento."],
      ["em_andamento", ": o Mercado Pago ainda está processando a devolução."],
      ["codigo_novo", "."],
      [null, "."],
      ["constructor", "."],
      ["toString", "."],
    ];
    for (const [codigo, fim] of casos) {
      const html = secao([devolucaoFalsa({ tipo: "falhou", codigo })]);
      expect(html, `código ${codigo}`).toContain(`<p>Não foi possível devolver${fim}</p>`);
      expect(html, `código ${codigo}`).toContain("</button>");
    }
  });

  it("falhou: o botão tem o rótulo da devolução, com o valor e o cliente", () => {
    const html = secao([devolucaoFalsa({ tipo: "falhou", codigo: "recusado" })]);
    expect(html).toContain(
      `<form method="post" action="/painel/pagamento/devolucoes/${ID_DEVOLUCAO}/tentar"><input type="hidden" name="_csrf" value="${CSRF}"><button type="submit" class="ax-botao linha" aria-label="Tentar de novo a devolução de R$ 80,00 para Maria">Tentar de novo</button></form>`,
    );
  });

  it("em andamento: com a hora da próxima tentativa, ou sem ela; nunca com botão", () => {
    expect(
      secao([
        devolucaoFalsa({ tipo: "em_andamento", proximaEm: new Date("2027-01-05T13:00:00Z") }),
      ]),
    ).toContain("<p>Em andamento. Próxima tentativa em 05/01/2027 às 10:00.</p>");
    const semHora = secao([devolucaoFalsa({ tipo: "em_andamento", proximaEm: null })]);
    expect(semHora).toContain("<p>Em andamento. A próxima tentativa sai em instantes.</p>");
    expect(semHora).not.toContain("</button>");
  });

  it("só 'falhou' tem botão: a seção com as cinco situações tem exatamente um formulário", () => {
    const html = secao([
      devolucaoFalsa({ tipo: "contestada" }),
      devolucaoFalsa({ tipo: "conta_parada", mpUsuario: "1" }, { id: randomUUID() }),
      devolucaoFalsa({ tipo: "conta_desligada", mpUsuario: null }, { id: randomUUID() }),
      devolucaoFalsa({ tipo: "em_andamento", proximaEm: null }, { id: randomUUID() }),
      devolucaoFalsa({ tipo: "falhou", codigo: "recusado" }, { id: randomUUID() }),
    ]);
    expect(html.split("</button>").length - 1).toBe(1);
    expect(html.split("<li>").length - 1).toBe(5);
  });

  it("parcial: com devolvido, a linha diz quanto já voltou; com 0, a linha não sai", () => {
    expect(
      secao([
        devolucaoFalsa({ tipo: "em_andamento", proximaEm: null }, { devolvidoCentavos: 3000 }),
      ]),
    ).toContain('<p class="ax-nota">R$ 30,00 já foram devolvidos. Faltam R$ 50,00.</p>');
    expect(secao([devolucaoFalsa({ tipo: "em_andamento", proximaEm: null })])).not.toContain(
      "já foram devolvidos",
    );
  });

  it("parcial: o botão pede o que falta, não o valor todo", () => {
    const html = secao([
      devolucaoFalsa({ tipo: "falhou", codigo: "recusado" }, { devolvidoCentavos: 3000 }),
    ]);
    expect(html).toContain('aria-label="Tentar de novo a devolução de R$ 50,00 para Maria"');
    expect(html).not.toContain('aria-label="Tentar de novo a devolução de R$ 80,00');
  });

  it("o link 'Ver o atendimento' tem o nome do cliente, o dia e a hora no aria-label", () => {
    const html = secao([devolucaoFalsa({ tipo: "em_andamento", proximaEm: null })]);
    expect(html).toContain(
      `<a href="/painel/agenda/${ID_ATENDIMENTO}" aria-label="Ver o atendimento de Maria, 05/01/2027 às 10:00">Ver o atendimento</a>`,
    );
  });

  it("'Mostrando as 100 mais antigas.' só quando há mais", () => {
    const um = [devolucaoFalsa({ tipo: "em_andamento", proximaEm: null })];
    expect(secao(um, true)).toContain("Mostrando as 100 mais antigas.");
    expect(secao(um, false)).not.toContain("Mostrando as 100 mais antigas.");
  });

  it("escape: o nome do cliente sai escapado no texto e no rótulo do botão", () => {
    const html = secao([
      devolucaoFalsa({ tipo: "falhou", codigo: null }, { clienteNome: '<b>x</b>"' }),
    ]);
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("<strong>R$ 80,00</strong> para &lt;b&gt;x&lt;/b&gt;&quot;</p>");
    expect(html).toContain(
      'aria-label="Tentar de novo a devolução de R$ 80,00 para &lt;b&gt;x&lt;/b&gt;&quot;"',
    );
  });
});

// ---------------------------------------------------------------------------------------------------
// Com banco e servidor: a página do dono e as rotas.
// ---------------------------------------------------------------------------------------------------

let a: Ambiente;
const ABERTOS: ServidorDeTeste[] = [];

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});
afterEach(async () => {
  for (const s of ABERTOS.splice(0)) {
    await s.fechar();
  }
});

interface Tela {
  readonly s: ServidorDeTeste;
  readonly mp: MercadoPagoFalso;
  readonly escolha: ReturnType<typeof falsoComEscolha>;
}

/**
 * Servidor com a tela de pagamento (ou sem ela), e o Mercado Pago falso de produção. Com `ambiente:
 * "teste"`, a configuração é de teste: a conta de produção não aparece e a página diz "nenhuma conta".
 */
async function montar(o: { semPagamento?: boolean; ambiente?: "teste" } = {}): Promise<Tela> {
  const mp = o.ambiente === "teste" ? criarMercadoPagoFalso() : mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const pagamento =
    o.semPagamento === true
      ? null
      : pagamentoOnlineDeTeste(
          a,
          escolha.provedor,
          logCapturado(),
          undefined,
          URL_BASE,
          o.ambiente,
        );
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  ABERTOS.push(s);
  return { s, mp, escolha };
}

interface Logada {
  readonly navegador: ServidorDeTeste;
  /** A conta do dono (ou do outro papel) logada: é o ator da auditoria. */
  readonly contaId: string;
}

async function logado(
  s: ServidorDeTeste,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<Logada> {
  const contaId = await contaComSenha(a.dono, {
    email,
    papel,
    ...(empresa === undefined ? {} : { empresaId: empresa }),
    nome: email,
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return { navegador, contaId };
}

/** Um pagamento a devolver e a devolução dele, como ator de pagamento (o caminho que o MP usa). */
async function semearAberta(
  empresa: EmpresaId,
  cobrancaId: string,
  o: {
    readonly estado?: "pendente" | "falhou" | "feita";
    readonly erro?: string;
    readonly situacao?: string;
    readonly devolvidoCentavos?: number;
    readonly motivo?: "valor_diferente" | "pagamento_repetido" | "horario_ocupado";
  } = {},
): Promise<{ readonly pagamentoId: string; readonly devolucaoId: string }> {
  return a.comEmpresa(
    empresa,
    async (tx) => {
      // Nasce `approved`; a situação e o devolvido entram depois, por UPDATE, como o `resolver` faz.
      const pagamentoId = await inserirPagamento(tx, empresa, cobrancaId, {
        destino: "devolver",
        situacao: "approved",
        valorCentavos: 8000,
      });
      if (o.situacao !== undefined || o.devolvidoCentavos !== undefined) {
        await tx.query(
          "UPDATE public.pagamentos SET situacao = $3, devolvido_centavos = $4 WHERE empresa_id = $1 AND id = $2",
          [empresa, pagamentoId, o.situacao ?? "approved", o.devolvidoCentavos ?? 0],
        );
      }
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.devolucoes (empresa_id, pagamento_id, motivo, valor_centavos)
         VALUES ($1, $2, $3, 8000)
         RETURNING id`,
        [empresa, pagamentoId, o.motivo ?? "pagamento_repetido"],
      );
      const devolucaoId = rows[0]?.id ?? "";
      await tx.query(
        "UPDATE public.devolucoes SET estado = $3, erro = $4 WHERE empresa_id = $1 AND id = $2",
        [empresa, devolucaoId, o.estado ?? "pendente", o.erro ?? null],
      );
      return { pagamentoId, devolucaoId };
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Muda a conta da empresa (como dono e com o gatilho do banco, como nas outras fatias). */
function mudarConta(
  empresa: EmpresaId,
  conexaoId: string,
  mudanca: { estado: string; problema: string | null },
): Promise<void> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    await c.query(
      `UPDATE public.mp_conexoes
          SET estado = $3, problema = $4,
              apagar_chave_em = CASE WHEN $3 = 'encerrando' THEN now() + interval '30 days' END
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, conexaoId, mudanca.estado, mudanca.problema],
    );
  });
}

async function estadoDaDevolucao(
  empresa: EmpresaId,
  devolucaoId: string,
): Promise<{ estado: string; rodada: number }> {
  const rows = await donoQuery<{ estado: string; rodada: number }>(
    a,
    "SELECT estado, rodada FROM public.devolucoes WHERE id = $1",
    [devolucaoId],
    empresa,
  );
  return { estado: rows[0]?.estado ?? "", rodada: rows[0]?.rodada ?? -1 };
}

/** Quantas vezes a página mostra um formulário de "Tentar de novo". */
function botoesDeTentar(corpo: string): number {
  return corpo.split('action="/painel/pagamento/devolucoes/').length - 1;
}

/** Quantas linhas (`<li>`) a lista de devoluções tem. */
function linhasDaLista(corpo: string): number {
  const m = /<ul class="pn-devolucoes">([\s\S]*?)<\/ul>/.exec(corpo);
  return m?.[1] === undefined ? 0 : m[1].split("<li>").length - 1;
}

/** Pede a ligação pela tela e a volta do MP com a conta dada: a espera fica viva; devolve o pedido. */
async function esperaDe(dono: ServidorDeTeste, escolha: Tela["escolha"], mpUsuario: string) {
  const pagina = await obter(dono, "/painel/pagamento");
  const ligar = await postarForm(dono, "/painel/pagamento/ligar", {
    _csrf: extrairCsrf(pagina.body),
  });
  const link = /<a class="ax-botao" href="([^"]+)" rel="noreferrer">/.exec(ligar.body)?.[1];
  const estado = new URL((link ?? "").replace(/&amp;/g, "&")).searchParams.get("state") ?? "";
  const volta = await obter(
    dono,
    `/painel/pagamento/volta?code=${escolha.codigoDe(mpUsuario)}&state=${estado}`,
  );
  expect(volta.statusCode).toBe(303);
  const tela = await obter(dono, "/painel/pagamento");
  const m = /<input type="hidden" name="pedido" value="([^"]+)">/.exec(tela.body);
  return m?.[1] ?? "";
}

/** Uma reserva com o checkout criado no MP falso (como a cobrança real), para o pagamento chegar. */
async function reservaComCheckout(
  t: Tela,
  m: Mundo,
  credencial: Awaited<ReturnType<typeof ligarComChave>>["credencial"],
  telefone: string,
  nome: string,
): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(DIA, "10:00"),
    telefone,
    nome,
    checkout: true,
  });
  await t.mp.criarCheckout(
    credencial.acesso,
    {
      referencia: r.referencia,
      valorCentavos: r.valorCentavos,
      servicoNome: "Corte",
      criadoEm: new Date(),
      reservaAte: new Date(Date.now() + 15 * 60_000),
      chaveIdempotencia: r.cobrancaId,
      avisoUrl: "https://painel.teste.exemplo/avisos",
      voltaUrl: "https://painel.teste.exemplo/pagamento",
    },
    new AbortController().signal,
  );
  return r;
}

describe("F19. sem devolução aberta, a página não muda", () => {
  it("a tela da conta ligada não tem a seção nem a palavra Devoluções", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Conta do Mercado Pago");
    expect(pagina.body).not.toContain('id="devolucoes"');
    expect(pagina.body).not.toContain("Devoluções");
  });
});

describe("F11. a lista mostra as abertas; só a que falhou tem botão", () => {
  it("pendente, falhou e feita: duas linhas (a feita não sai), um formulário, R$ 80,00 nas duas", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const r2 = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      nome: "Bia",
    });
    const r3 = await semearReserva(a, m, {
      inicio: sp(DIA, "15:00"),
      telefone: fone(3),
      nome: "Caro",
    });
    await semearAberta(m.empresa, r1.cobrancaId, { estado: "pendente" });
    const falhou = await semearAberta(m.empresa, r2.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
    });
    await semearAberta(m.empresa, r3.cobrancaId, { estado: "feita" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    expect(pagina.body).toContain('id="devolucoes"');
    expect(linhasDaLista(pagina.body)).toBe(2);
    expect(pagina.body.split("<strong>R$ 80,00</strong>").length - 1).toBe(2);
    expect(botoesDeTentar(pagina.body)).toBe(1);
    expect(pagina.body).toContain(
      `action="/painel/pagamento/devolucoes/${falhou.devolucaoId}/tentar"`,
    );
  });

  it("situação 'conta parada' pela página: a devolução diz Parada, sem 'Em andamento' e sem botão", async () => {
    const m = await mundoPagamento(a);
    const r1 = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const r2 = await semearReserva(a, m, {
      inicio: sp(DIA, "11:00"),
      telefone: fone(2),
      nome: "Bia",
    });
    await semearAberta(m.empresa, r1.cobrancaId, { estado: "pendente" });
    await semearAberta(m.empresa, r2.cobrancaId, { estado: "falhou", erro: "recusado" });
    await mudarConta(m.empresa, m.conexao, { estado: "sem_acesso", problema: null });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    const conta = await donoQuery<{ mp_usuario: string }>(
      a,
      "SELECT mp_usuario FROM public.mp_conexoes WHERE id = $1",
      [m.conexao],
      m.empresa,
    );
    expect(pagina.body).toContain('id="devolucoes"');
    expect(pagina.body).toContain(
      `<p>Parada: a conta de número ${conta[0]?.mp_usuario} perdeu o acesso ao Mercado Pago. Ligue essa conta de novo ou devolva direto no Mercado Pago. Se você já devolveu por lá, não precisa fazer mais nada.</p>`,
    );
    expect(pagina.body).not.toContain("Em andamento");
    expect(pagina.body).not.toContain("Tentar de novo</button>");
  });

  it("contestada pela situação do pagamento (charged_back), mesmo com erro de recusa: sem botão", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    await semearAberta(m.empresa, r.cobrancaId, {
      estado: "falhou",
      erro: "recusado",
      situacao: "charged_back",
    });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    expect(pagina.body).toContain(
      "<p>O cliente contestou este pagamento no cartão. O Mercado Pago está tratando do valor: não devolva por fora. Tentar de novo não resolve.</p>",
    );
    expect(botoesDeTentar(pagina.body)).toBe(0);
  });

  it("conta desligada com número: a devolução diz o número da conta", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    await semearAberta(m.empresa, r.cobrancaId, { estado: "pendente" });
    await mudarConta(m.empresa, m.conexao, { estado: "desligada", problema: null });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    const conta = await donoQuery<{ mp_usuario: string }>(
      a,
      "SELECT mp_usuario FROM public.mp_conexoes WHERE id = $1",
      [m.conexao],
      m.empresa,
    );
    expect(pagina.body).toContain(
      `<p>Esta devolução é da conta de número ${conta[0]?.mp_usuario}, que está desligada. Ligue essa conta de novo ou devolva direto no Mercado Pago. Se você já devolveu por lá, não precisa fazer mais nada.</p>`,
    );
  });

  it("o nome do cliente sai escapado na página", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: '<b>x</b>"',
    });
    await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    expect(pagina.body).not.toContain("<b>x</b>");
    expect(pagina.body).toContain("&lt;b&gt;x&lt;/b&gt;&quot;");
  });
});

describe("A seção aparece também sem conta, com espera viva e na tela de senha errada", () => {
  it("sem conta ligada neste ambiente ('Nenhuma conta ligada.'): a seção continua com a devolução", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    await semearAberta(m.empresa, r.cobrancaId, { estado: "pendente" });
    const t = await montar({ ambiente: "teste" });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pagina = await obter(dono.navegador, "/painel/pagamento");
    expect(pagina.body).toContain("Nenhuma conta ligada.");
    expect(pagina.body).toContain('id="devolucoes"');
    expect(pagina.body).toContain("<strong>R$ 80,00</strong> para Ana");
  });

  it("com espera viva a seção aparece, e a senha errada (401) também a mantém", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    await semearAberta(m.empresa, r.cobrancaId, { estado: "pendente" });
    const t = await montar();
    t.mp.controle.definirConta("222", { nome: "Maria Souza", email: "maria@exemplo.com.br" });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono.navegador, t.escolha, "222");
    const tela = await obter(dono.navegador, "/painel/pagamento");
    expect(tela.body).toContain("Confira a conta");
    expect(tela.body).toContain('id="devolucoes"');
    const errada = await postarLogado(dono.navegador, "/painel/pagamento/confirmar", {
      pedido,
      senha: SENHA_ERRADA,
    });
    expect(errada.statusCode).toBe(401);
    expect(errada.body).toContain("Senha incorreta.");
    expect(errada.body).toContain('id="devolucoes"');
  });
});

describe("F12. pedir de novo pela tela", () => {
  it("falhou vira pendente com rodada 1; o 303 leva o aviso e a página mostra 'Em andamento'", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const post = await postarLogado(
      dono.navegador,
      `/painel/pagamento/devolucoes/${d.devolucaoId}/tentar`,
      {},
    );
    expect(post.statusCode).toBe(303);
    expect(post.headers.location).toBe("/painel/pagamento?ok=devolucao");
    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "pendente",
      rodada: 1,
    });
    const pagina = await obter(dono.navegador, "/painel/pagamento?ok=devolucao");
    expect(pagina.body).toContain(
      "Pedimos a devolução de novo. Quando ela sair, some desta lista.",
    );
    expect(pagina.body).toContain("<p>Em andamento. A próxima tentativa sai em instantes.</p>");
  });

  it("a linha de auditoria do 'Tentar de novo' pela tela tem como ator a conta do dono logado", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    await postarLogado(dono.navegador, `/painel/pagamento/devolucoes/${d.devolucaoId}/tentar`, {});
    const linhas = await donoQuery<{
      ator_id: string | null;
      antes: { estado: string };
      depois: { estado: string };
    }>(
      a,
      `SELECT ator_id, antes, depois FROM public.auditoria
        WHERE tabela = 'devolucoes' AND registro_id = $1 AND acao = 'alterar'
        ORDER BY criado_em, id`,
      [d.devolucaoId],
      m.empresa,
    );
    const ultima = linhas.at(-1);
    expect(ultima?.ator_id).toBe(dono.contaId);
    expect(ultima?.antes.estado).toBe("falhou");
    expect(ultima?.depois.estado).toBe("pendente");
  });

  it("dois pedidos seguidos: o segundo vê a rodada aberta e mostra 'já foi pedida'; rodada 1", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const url = `/painel/pagamento/devolucoes/${d.devolucaoId}/tentar`;
    const primeiro = await postarLogado(dono.navegador, url, {});
    const segundo = await postarLogado(dono.navegador, url, {});
    expect(primeiro.headers.location).toBe("/painel/pagamento?ok=devolucao");
    expect(segundo.headers.location).toBe("/painel/pagamento?ok=devolucao_andamento");
    const tela = await obter(dono.navegador, "/painel/pagamento?ok=devolucao_andamento");
    expect(tela.body).toContain("Esta devolução já foi pedida. Veja a situação na lista.");
    expect(tela.body).not.toContain("já está em andamento");
    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "pendente",
      rodada: 1,
    });
  });

  it("?ok=constructor e ?ok=toString: a tela abre sem aviso de devolução", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    for (const valor of ["constructor", "toString"]) {
      const r = await obter(dono.navegador, `/painel/pagamento?ok=${valor}`);
      expect(r.statusCode, valor).toBe(200);
      expect(r.body, valor).not.toContain("native code");
      expect(r.body, valor).not.toContain('role="status"');
    }
  });
});

describe("F15. devolução feita e ids que não existem", () => {
  it("feita: 'já foi feita'; id inexistente e id malformado: 404", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "feita" });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const feita = await postarLogado(
      dono.navegador,
      `/painel/pagamento/devolucoes/${d.devolucaoId}/tentar`,
      {},
    );
    expect(feita.headers.location).toBe("/painel/pagamento?ok=devolucao_feita");
    const inexistente = await postarLogado(
      dono.navegador,
      `/painel/pagamento/devolucoes/${randomUUID()}/tentar`,
      {},
    );
    expect(inexistente.statusCode).toBe(404);
    const malformado = await postarLogado(
      dono.navegador,
      "/painel/pagamento/devolucoes/abc/tentar",
      {},
    );
    expect(malformado.statusCode).toBe(404);
    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "feita",
      rodada: 0,
    });
  });
});

describe("F16. quem não é o dono da empresa não pede a devolução", () => {
  it("funcionário 403; administrador atuando 403; dono de outra empresa 404; sem CSRF 403; sem pagamento 404", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      nome: "Ana",
    });
    const d = await semearAberta(m.empresa, r.cobrancaId, { estado: "falhou", erro: "recusado" });
    const url = `/painel/pagamento/devolucoes/${d.devolucaoId}/tentar`;
    const t = await montar();

    const funcionario = await logado(t.s, "func@a.test", "funcionario", m.empresa);
    expect((await postarLogado(funcionario.navegador, url, {})).statusCode).toBe(403);

    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    expect(
      (await postarLogado(admin.navegador, "/admin/atuar", { empresa_id: m.empresa })).statusCode,
    ).toBe(303);
    expect((await postarLogado(admin.navegador, url, {})).statusCode).toBe(403);

    const outraEmpresa = await semearEmpresa(a);
    const donoB = await logado(t.s, "dono@b.test", "dono", outraEmpresa);
    expect((await postarLogado(donoB.navegador, url, {})).statusCode).toBe(404);

    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    expect((await postarForm(dono.navegador, url, {})).statusCode).toBe(403);

    expect(await estadoDaDevolucao(m.empresa, d.devolucaoId)).toEqual({
      estado: "falhou",
      rodada: 0,
    });
    expect(await estadoDaDevolucao(outraEmpresa, d.devolucaoId)).toEqual({
      estado: "",
      rodada: -1,
    });

    const semPagamento = await montar({ semPagamento: true });
    const donoSem = await logado(semPagamento.s, "dono@c.test", "dono", m.empresa);
    expect((await postarLogado(donoSem.navegador, url, {})).statusCode).toBe(404);
  });
});

describe("F4. pelo link: a devolução que o MP recusou volta quando há saldo", () => {
  it("cancelada pelo link, o pagamento chega, o MP recusa até acabar as esperas; a tela mostra o botão; com saldo, o pedido e a devolução saem da lista", async () => {
    const t = await montar();
    const base = await mundoPagamento(a, { conexao: false });
    const { conexaoId, credencial } = await ligarComChave(a, t.mp, base.empresa);
    const m = comConexao(base, conexaoId);
    const r = await reservaComCheckout(t, m, credencial, fone(1), "Ana");
    expect(await linkDe(a, undefined, true).cancelarPeloLink(m.empresa, r.token)).toBe("ok");

    const mpPagamento = t.mp.controle.pagar(r.referencia);
    await criarPagamentos({ comEmpresa: a.comEmpresa }).resolver(
      m.empresa,
      r.cobrancaId,
      aprovado(r.referencia, mpPagamento, 8000),
    );
    const [devolucao] = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.devolucoes",
      [],
      m.empresa,
    );
    const devolucaoId = devolucao?.id ?? "";
    expect(devolucaoId).not.toBe("");

    const pecas = pecasDePagamento(a, t.mp, logCapturado());
    t.mp.controle.semSaldo = true;
    let resultado = "";
    for (let i = 0; i < 12 && resultado !== "falhou"; i += 1) {
      await devolucaoVencida(a, m.empresa, devolucaoId);
      resultado = await pecas.devolucao.devolver(m.empresa, devolucaoId);
    }
    expect(resultado).toBe("falhou");

    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const tela = await obter(dono.navegador, "/painel/pagamento");
    expect(tela.body).toContain(`action="/painel/pagamento/devolucoes/${devolucaoId}/tentar"`);
    expect(tela.body).toContain(
      "<p>Não foi possível devolver: o Mercado Pago recusou o pedido. Confira se há saldo na conta.</p>",
    );

    t.mp.controle.semSaldo = false;
    const pedido = await postarLogado(
      dono.navegador,
      `/painel/pagamento/devolucoes/${devolucaoId}/tentar`,
      {},
    );
    expect(pedido.headers.location).toBe("/painel/pagamento?ok=devolucao");

    await pecas.laco.rodadaRede();
    expect(await estadoDaDevolucao(m.empresa, devolucaoId)).toEqual({
      estado: "feita",
      rodada: 1,
    });
    expect(t.mp.controle.devolucoes).toHaveLength(1);
    const depois = await obter(dono.navegador, "/painel/pagamento");
    expect(depois.body).not.toContain('id="devolucoes"');
  });
});
