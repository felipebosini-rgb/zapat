import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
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
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import { donoQuery, type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * B2a, PR D, etapa 2: a tela Serviços pela web. Escolher "Paga ao reservar" só passa com a conta
 * ligada, preço fixo e valor acima de zero; a tela mostra o que o servidor vê (conta, tipo e preço),
 * e cada recusa volta à página com a escolha digitada e sem gravar nada. Banco real e pelo servidor.
 * Molde da montagem: `test/pagamento-tela.test.ts`.
 */

let a: Ambiente;
const URL_BASE = "https://painel.teste";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Tela {
  readonly s: ServidorDeTeste;
  readonly mp: ReturnType<typeof mpFalsoDeProducao>;
  readonly escolha: ReturnType<typeof falsoComEscolha>;
}

/** Servidor com o pagamento ligado (ou não). `ambiente: "teste"` põe a configuração em teste. */
async function montar(
  o: {
    semPagamento?: boolean;
    ambiente?: "teste";
    pagamento?: (base: PagamentoOnline) => PagamentoOnline;
  } = {},
): Promise<Tela> {
  const mp = o.ambiente === "teste" ? criarMercadoPagoFalso() : mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const base = pagamentoOnlineDeTeste(
    a,
    escolha.provedor,
    logCapturado(),
    undefined,
    URL_BASE,
    o.ambiente,
  );
  const pagamento =
    o.semPagamento === true ? null : o.pagamento === undefined ? base : o.pagamento(base);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  return { s, mp, escolha };
}

/** Uma conta com o papel e a empresa dados, logada num navegador novo. */
async function logado(
  s: ServidorDeTeste,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email,
    papel,
    ...(empresa === undefined ? {} : { empresaId: empresa }),
    nome: email,
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return navegador;
}

/**
 * Corpo do formulário de serviço. `pagamento` ausente = o campo não vai no corpo; `visto` é o campo
 * oculto `pagamento_visto` (a forma que a página mostrava), e também fica de fora se ausente.
 */
function campos(o: {
  nome: string;
  preco: string;
  pagamento?: string;
  visto?: string;
  duracao?: string;
}): Record<string, string> {
  return {
    nome: o.nome,
    duracao: o.duracao ?? "30",
    preco: o.preco,
    ...(o.pagamento === undefined ? {} : { pagamento: o.pagamento }),
    ...(o.visto === undefined ? {} : { pagamento_visto: o.visto }),
  };
}

/** A escolha que a página mostra: a marcada e o `pagamento_visto` (vazio se a página não tem o grupo com campo). */
function lerPagina(corpo: string): { pagamento: string; visto: string } {
  return {
    pagamento: /name="pagamento" value="(local|reserva)" checked/.exec(corpo)?.[1] ?? "",
    visto: /name="pagamento_visto" value="(local|reserva)"/.exec(corpo)?.[1] ?? "",
  };
}

interface LinhaServico {
  readonly nome: string;
  readonly cobrar_online: boolean;
  readonly preco_centavos: number;
  readonly tipo_preco: string;
}

async function servicoDoBanco(empresa: EmpresaId, id: string): Promise<LinhaServico | undefined> {
  const linhas = await donoQuery<LinhaServico>(
    a,
    "SELECT nome, cobrar_online, preco_centavos, tipo_preco FROM public.servicos WHERE id = $1",
    [id],
    empresa,
  );
  return linhas[0];
}

async function contarPorNome(empresa: EmpresaId, nome: string): Promise<number> {
  const linhas = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::integer AS n FROM public.servicos WHERE lower(nome) = lower($1)",
    [nome],
    empresa,
  );
  return linhas[0]?.n ?? 0;
}

async function comoDono(empresa: EmpresaId, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) => c.query(sql, valores));
}

async function versaoDaChave(empresa: EmpresaId): Promise<number> {
  const linhas = await donoQuery<{ versao: number }>(
    a,
    "SELECT versao FROM public.mp_chaves",
    [],
    empresa,
  );
  return linhas[0]?.versao ?? 0;
}

/** A conta 111 (com chave) cai: o Mercado Pago tira o acesso, como em `pagamento-tela`. */
async function cairConta(t: Tela, empresa: EmpresaId, conexaoId: string): Promise<void> {
  const versao = await versaoDaChave(empresa);
  await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
    empresa,
    conexaoId,
    versao,
  );
}

const SEM_CONTA =
  "Para cobrar ao reservar, a conta do Mercado Pago precisa estar ligada. O serviço não foi salvo.";

describe("D1. cobrar ao reservar com a conta ligada", () => {
  it("D1. dono: Barba passa a cobrar; a lista e a edição mostram a escolha", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/servicos/${m.servicoLivre}?ok=servico_salvo`);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(true);

    const lista = await obter(dono, "/painel/servicos");
    expect(lista.body).toMatch(
      /<td data-rotulo="Serviço">Barba<\/td>[\s\S]*?<td data-rotulo="Pagamento">Paga ao reservar<\/td>/,
    );
    const edicao = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(edicao.body).toMatch(/value="reserva" checked/);
    await t.s.fechar();
  });

  it("D1b. serviço novo de 80,00 com reserva nasce cobrando, em centavos", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const r = await postarLogado(
      dono,
      "/painel/servicos/novo",
      campos({ nome: "Escova", preco: "80,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/servicos?ok=servico_criado");
    const linhas = await donoQuery<LinhaServico>(
      a,
      "SELECT nome, cobrar_online, preco_centavos, tipo_preco FROM public.servicos WHERE nome = 'Escova'",
      [],
      m.empresa,
    );
    expect(linhas).toEqual([
      { nome: "Escova", cobrar_online: true, preco_centavos: 8000, tipo_preco: "fixo" },
    ]);
    await t.s.fechar();
  });
});

describe("D2. sem conta ativa, a passagem para cobrar é recusada", () => {
  /** Quatro jeitos de não ter conta: nenhuma, caiu, de outro ambiente, e sem tela Pagamento. */
  const cenarios: ReadonlyArray<[string, () => Promise<{ t: Tela; m: Mundo }>]> = [
    [
      "sem nenhuma conta",
      async () => {
        const m = await mundoPagamento(a, { conexao: false });
        return { t: await montar(), m };
      },
    ],
    [
      "conta sem acesso",
      async () => {
        const m = await mundoPagamento(a, { conexao: false });
        const t = await montar();
        const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
        await cairConta(t, m.empresa, conexaoId);
        return { t, m };
      },
    ],
    [
      "conta de outro ambiente",
      async () => {
        const m = await mundoPagamento(a);
        return { t: await montar({ ambiente: "teste" }), m };
      },
    ],
    [
      "sem tela Pagamento neste ambiente",
      async () => {
        const m = await mundoPagamento(a);
        return { t: await montar({ semPagamento: true }), m };
      },
    ],
  ];

  it.each(cenarios)(
    "D2. %s: 409 com a frase, o nome digitado mantido, nada gravado",
    async (_nome, prepara) => {
      const { t, m } = await prepara();
      const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

      const altera = await postarLogado(
        dono,
        `/painel/servicos/${m.servicoLivre}`,
        campos({ nome: "Barba nova", preco: "50,00", pagamento: "reserva" }),
      );
      expect(altera.statusCode).toBe(409);
      expect(altera.body).toContain(SEM_CONTA);
      expect(altera.body).toContain("Barba nova");
      expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
        nome: "Barba",
        cobrar_online: false,
      });

      const novo = await postarLogado(
        dono,
        "/painel/servicos/novo",
        campos({ nome: "Escova", preco: "80,00", pagamento: "reserva" }),
      );
      expect(novo.statusCode).toBe(409);
      expect(novo.body).toContain(SEM_CONTA);
      expect(await contarPorNome(m.empresa, "Escova")).toBe(0);
      await t.s.fechar();
    },
  );
});

describe("D3. preço que não cobra ao reservar", () => {
  it("D3a. preço zero (alterar e criar): 400 com a escolha ainda marcada, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const altera = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "0", pagamento: "reserva" }),
    );
    expect(altera.statusCode).toBe(400);
    expect(altera.body).toContain(
      "Para cobrar ao reservar, o preço precisa ser maior que zero. O serviço não foi salvo.",
    );
    expect(altera.body).toMatch(/value="reserva" checked/);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(false);

    const novo = await postarLogado(
      dono,
      "/painel/servicos/novo",
      campos({ nome: "Escova", preco: "0", pagamento: "reserva" }),
    );
    expect(novo.statusCode).toBe(400);
    expect(novo.body).toContain("o preço precisa ser maior que zero");
    expect(await contarPorNome(m.empresa, "Escova")).toBe(0);
    await t.s.fechar();
  });

  it.each(["a_partir_de", "sob_orcamento"])(
    "D3b. tipo %s: 409 'só serviço de preço fixo', nada gravado",
    async (tipo) => {
      const m = await mundoPagamento(a);
      await comoDono(m.empresa, "UPDATE public.servicos SET tipo_preco = $1 WHERE id = $2", [
        tipo,
        m.servicoLivre,
      ]);
      const t = await montar();
      const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

      const r = await postarLogado(
        dono,
        `/painel/servicos/${m.servicoLivre}`,
        campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
      );
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain(
        "Só serviço de preço fixo cobra ao reservar. O serviço não foi salvo.",
      );
      expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(false);
      await t.s.fechar();
    },
  );
});

describe("D4. o campo ausente e o valor estranho", () => {
  it("D4. sem o campo: Corte (cobra) e Barba (não cobra) mantêm a cobrança", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const corte = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00" }),
    );
    expect(corte.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(true);

    const barba = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00" }),
    );
    expect(barba.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });

  it("D4b. escolha fora da lista: 400 'Escolha uma das opções.', nada gravado", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba nova", preco: "50,00", pagamento: "xyz" }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Escolha uma das opções.");
    expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
      nome: "Barba",
      cobrar_online: false,
    });
    await t.s.fechar();
  });

  it("D4c. Corte (cobra) com escolha fora da lista: 400 'Escolha uma das opções.' com 'reserva' marcada, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte nova", preco: "80,00", pagamento: "xyz" }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("Escolha uma das opções.");
    expect(r.body).toMatch(/value="reserva" checked/);
    expect(await servicoDoBanco(m.empresa, m.servicoPago)).toMatchObject({
      nome: "Corte",
      cobrar_online: true,
    });
    await t.s.fechar();
  });
});

describe("D5. o que a tela mostra, conforme a conta", () => {
  it("D5. pagamento ligado e sem conta: Barba sem campo; Corte com as duas opções e a nota", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const barba = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(barba.body).toContain("Paga no local");
    expect(barba.body).toContain(
      "Para cobrar ao reservar, ligue a conta do Mercado Pago em Pagamento.",
    );
    expect(barba.body).not.toContain('name="pagamento"');

    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toMatch(/value="reserva" checked/);
    expect(corte.body).not.toMatch(/value="local" checked/);
    expect(corte.body).toContain(
      "A conta do Mercado Pago está parada. Este serviço não está sendo marcado pelo link nem pela secretária até você ligar a conta em Pagamento.",
    );
    await t.s.fechar();
  });

  it("D5b. conta ligada: Barba com 'Paga no local' marcada; a 'a partir de' com a nota; o novo e o Corte", async () => {
    const m = await mundoPagamento(a);
    await comoDono(
      m.empresa,
      "UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1",
      [m.servicoLivre],
    );
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    // Barba "a partir de" com conta ligada: não cabe escolha (G4).
    const aPartir = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(aPartir.body).toContain(
      "Só serviço de preço fixo cobra ao reservar. Para mudar a forma do preço, abra Orçamentos.",
    );
    expect(aPartir.body).not.toContain('name="pagamento"');

    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toMatch(/value="reserva" checked/);
    expect(corte.body).not.toContain("A conta do Mercado Pago está parada");

    const novo = await obter(dono, "/painel/servicos/novo");
    expect(novo.body).toMatch(/value="local" checked/);
    expect(novo.body).toContain("Só funciona com preço acima de zero.");
    await t.s.fechar();
  });

  it("D5c. Barba fixa com conta ligada: 'Paga no local' marcada", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const barba = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(barba.body).toMatch(/value="local" checked/);
    await t.s.fechar();
  });

  it("D5d. sem tela Pagamento: sem o grupo; Corte com a nota 'até a conta ser ligada'; a coluna aparece", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({ semPagamento: true });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const barba = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(barba.body).not.toContain("Como o cliente paga");
    const novo = await obter(dono, "/painel/servicos/novo");
    expect(novo.body).not.toContain("Como o cliente paga");

    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toMatch(/value="reserva" checked/);
    expect(corte.body).toContain("até a conta ser ligada.");

    const lista = await obter(dono, "/painel/servicos");
    expect(lista.body).toContain('data-rotulo="Pagamento"');
    await t.s.fechar();
  });

  it("D5e. sem tela Pagamento e sem serviço que cobra: a lista não tem a coluna", async () => {
    const m = await mundoPagamento(a, { semCobrar: true, conexao: false });
    const t = await montar({ semPagamento: true });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const lista = await obter(dono, "/painel/servicos");
    expect(lista.body).not.toContain('data-rotulo="Pagamento"');
    await t.s.fechar();
  });
});

describe("D9. nome repetido mantém a escolha", () => {
  it("D9b. criar e alterar com nome repetido: 409 com 'reserva' marcada, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const novo = await postarLogado(
      dono,
      "/painel/servicos/novo",
      campos({ nome: "Barba", preco: "30,00", pagamento: "reserva" }),
    );
    expect(novo.statusCode).toBe(409);
    expect(novo.body).toContain("Já existe um serviço com este nome.");
    expect(novo.body).toMatch(/value="reserva" checked/);
    expect(await contarPorNome(m.empresa, "Barba")).toBe(1);

    const altera = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Corte", preco: "50,00", pagamento: "reserva" }),
    );
    expect(altera.statusCode).toBe(409);
    expect(altera.body).toContain("Já existe outro serviço com este nome.");
    expect(altera.body).toMatch(/value="reserva" checked/);
    expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
      nome: "Barba",
      cobrar_online: false,
    });
    await t.s.fechar();
  });
});

describe("D22. erro de validação mantém a escolha (correção 2, caso a)", () => {
  it("D22a. serviço novo com 'reserva' sobre visto 'local' e duração vazia: 400 com 'reserva' marcada e visto 'local'; corrigido, nasce cobrando", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const vazia = await postarLogado(
      dono,
      "/painel/servicos/novo",
      campos({ nome: "Escova", preco: "80,00", duracao: "", pagamento: "reserva", visto: "local" }),
    );
    expect(vazia.statusCode).toBe(400);
    expect(vazia.body).toMatch(/value="reserva" checked/);
    expect(vazia.body).toContain('<input type="hidden" name="pagamento_visto" value="local">');
    expect(lerPagina(vazia.body)).toEqual({ pagamento: "reserva", visto: "local" });
    expect(await contarPorNome(m.empresa, "Escova")).toBe(0);

    const certa = await postarLogado(
      dono,
      "/painel/servicos/novo",
      campos({ nome: "Escova", preco: "80,00", ...lerPagina(vazia.body) }),
    );
    expect(certa.statusCode).toBe(303);
    expect(certa.headers.location).toBe("/painel/servicos?ok=servico_criado");
    expect(
      await donoQuery<LinhaServico>(
        a,
        "SELECT nome, cobrar_online, preco_centavos, tipo_preco FROM public.servicos WHERE nome = 'Escova'",
        [],
        m.empresa,
      ),
    ).toEqual([{ nome: "Escova", cobrar_online: true, preco_centavos: 8000, tipo_preco: "fixo" }]);
    await t.s.fechar();
  });
});

describe("D10. papéis e empresas", () => {
  it("D10a. funcionário: 403 nas telas e nos envios de Serviços", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const func = await logado(t.s, "func@a.test", "funcionario", m.empresa);

    const respostas = [
      await obter(func, "/painel/servicos"),
      await obter(func, "/painel/servicos/novo"),
      await obter(func, `/painel/servicos/${m.servicoLivre}`),
      await postarLogado(
        func,
        "/painel/servicos/novo",
        campos({ nome: "Escova", preco: "80,00", pagamento: "reserva" }),
      ),
      await postarLogado(
        func,
        `/painel/servicos/${m.servicoLivre}`,
        campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
      ),
    ];
    for (const r of respostas) {
      expect(r.statusCode).toBe(403);
    }
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(false);
    expect(await contarPorNome(m.empresa, "Escova")).toBe(0);
    await t.s.fechar();
  });

  it("D10b. administrador atuando marca 'reserva' com a conta ligada", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    expect((await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode).toBe(
      303,
    );

    const r = await postarLogado(
      admin,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(true);
    await t.s.fechar();
  });

  it("D10c. administrador vê Barba e Corte sem conta: o texto para o administrador", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });

    const barba = await obter(admin, `/painel/servicos/${m.servicoLivre}`);
    expect(barba.body).toContain(
      "Para cobrar ao reservar, o dono precisa ligar a conta do Mercado Pago.",
    );
    expect(barba.body).not.toContain('name="pagamento"');

    const corte = await obter(admin, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toContain("até o dono ligar a conta.");
    expect(corte.body).toMatch(/value="reserva" checked/);
    await t.s.fechar();
  });

  it("D10d. dono da outra empresa: 404 ao abrir e ao enviar o serviço da A; A não muda", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const empresaB = await semearEmpresa(a, { nome: "Oficina do Beto" });
    const donoB = await logado(t.s, "dono@b.test", "dono", empresaB);

    expect((await obter(donoB, `/painel/servicos/${m.servicoLivre}`)).statusCode).toBe(404);
    const envio = await postarLogado(
      donoB,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
    );
    expect(envio.statusCode).toBe(404);
    expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
      nome: "Barba",
      cobrar_online: false,
    });
    await t.s.fechar();
  });
});

describe("D12. a conta cai depois de ligada", () => {
  /** Conta 111 com chave, caída; Corte e Barba da empresa, com o Corte cobrando. */
  async function contaCaida(): Promise<{ t: Tela; m: Mundo; dono: ServidorDeTeste }> {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await cairConta(t, m.empresa, conexaoId);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    return { t, m, dono };
  }

  it("D12. muda só o nome com 'reserva': salva, o Corte continua cobrando", async () => {
    const { t, m, dono } = await contaCaida();
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte da esquina", preco: "80,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/servicos/${m.servicoPago}?ok=servico_salvo`);
    expect(await servicoDoBanco(m.empresa, m.servicoPago)).toMatchObject({
      nome: "Corte da esquina",
      cobrar_online: true,
    });
    await t.s.fechar();
  });

  it("D13. o mesmo, com 'local': salva e desliga a cobrança", async () => {
    const { t, m, dono } = await contaCaida();
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte da esquina", preco: "80,00", pagamento: "local" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/servicos/${m.servicoPago}?ok=servico_salvo`);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });

  it("D14. preço zero com 'reserva': salva, desliga, e a frase aparece na página de destino", async () => {
    const { t, m, dono } = await contaCaida();
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "0", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(
      `/painel/servicos/${m.servicoPago}?ok=servico_salvo_sem_cobranca`,
    );
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(false);
    const destino = await obter(dono, r.headers.location ?? "");
    expect(destino.body).toContain(
      "A cobrança online deste serviço foi desligada, porque ela só funciona com preço fixo acima de zero.",
    );
    await t.s.fechar();
  });

  it("D15. depois de desligado, 'reserva' é recusado: 409 sem conta, nada muda", async () => {
    const { t, m, dono } = await contaCaida();
    await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00", pagamento: "local" }),
    );
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(SEM_CONTA);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });

  it("D16. página aberta com a conta ligada; a conta cai; 'reserva' na Barba volta em 'Paga no local' com o erro", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const aberta = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(aberta.body).toMatch(/value="local" checked/);

    await cairConta(t, m.empresa, conexaoId);
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
    );
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(SEM_CONTA);
    expect(r.body).toContain("Paga no local");
    expect(r.body).not.toContain('name="pagamento"');
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });
});

describe("V. página velha: a escolha de outro dono não é desfeita (correção 1, achado 1)", () => {
  /** Um dono com a página aberta e outro que mexe no serviço depois, com a conta ligada. */
  async function doisDonos(
    t: Tela,
    m: Mundo,
  ): Promise<{ dono: ServidorDeTeste; outro: ServidorDeTeste }> {
    return {
      dono: await logado(t.s, "dono@a.test", "dono", m.empresa),
      outro: await logado(t.s, "outro@a.test", "dono", m.empresa),
    };
  }

  it("V1. Barba aberta como 'Paga no local'; o outro marca 'Paga ao reservar'; a página velha muda só o nome: salva e a cobrança fica", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const { dono, outro } = await doisDonos(t, m);
    const velha = lerPagina((await obter(dono, `/painel/servicos/${m.servicoLivre}`)).body);
    expect(velha).toEqual({ pagamento: "local", visto: "local" });

    const outra = await postarLogado(
      outro,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva", visto: "local" }),
    );
    expect(outra.statusCode).toBe(303);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba nova", preco: "50,00", ...velha }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/servicos/${m.servicoLivre}?ok=servico_salvo`);
    expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
      nome: "Barba nova",
      cobrar_online: true,
    });
    await t.s.fechar();
  });

  it("V2. Corte aberto como 'Paga ao reservar'; o outro escolhe 'Paga no local'; a página velha muda só o nome: a cobrança sai", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const { dono, outro } = await doisDonos(t, m);
    const velha = lerPagina((await obter(dono, `/painel/servicos/${m.servicoPago}`)).body);
    expect(velha).toEqual({ pagamento: "reserva", visto: "reserva" });

    const outra = await postarLogado(
      outro,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00", pagamento: "local", visto: "reserva" }),
    );
    expect(outra.statusCode).toBe(303);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte nova", preco: "80,00", ...velha }),
    );
    expect(r.statusCode).toBe(303);
    expect(await servicoDoBanco(m.empresa, m.servicoPago)).toMatchObject({
      nome: "Corte nova",
      cobrar_online: false,
    });
    await t.s.fechar();
  });

  it("V3. escolha de fato mudada: Barba 'reserva' com visto 'local' liga; Corte 'local' com visto 'reserva' desliga", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const barba = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva", visto: "local" }),
    );
    expect(barba.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(true);

    const corte = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00", pagamento: "local", visto: "reserva" }),
    );
    expect(corte.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });

  it("V4. página velha com nome repetido: 409 volta com a situação relida (reserva/reserva); reenviada com nome livre, salva e a cobrança fica", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const { dono, outro } = await doisDonos(t, m);
    await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    await postarLogado(
      outro,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva", visto: "local" }),
    );

    const repetido = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Corte", preco: "50,00", pagamento: "local", visto: "local" }),
    );
    expect(repetido.statusCode).toBe(409);
    expect(repetido.body).toContain("Já existe outro serviço com este nome.");
    const volta = lerPagina(repetido.body);
    expect(volta).toEqual({ pagamento: "reserva", visto: "reserva" });

    const livre = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba nova", preco: "50,00", ...volta }),
    );
    expect(livre.statusCode).toBe(303);
    expect(await servicoDoBanco(m.empresa, m.servicoLivre)).toMatchObject({
      nome: "Barba nova",
      cobrar_online: true,
    });
    await t.s.fechar();
  });

  it("V5. a mesma página com duração vazia: 400 volta com reserva/reserva; reenviada certa, salva e a cobrança fica", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const { dono, outro } = await doisDonos(t, m);
    await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    await postarLogado(
      outro,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva", visto: "local" }),
    );

    const vazia = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({
        nome: "Barba nova",
        preco: "50,00",
        duracao: "",
        pagamento: "local",
        visto: "local",
      }),
    );
    expect(vazia.statusCode).toBe(400);
    const volta = lerPagina(vazia.body);
    expect(volta).toEqual({ pagamento: "reserva", visto: "reserva" });

    const certa = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba nova", preco: "50,00", ...volta }),
    );
    expect(certa.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(true);
    await t.s.fechar();
  });

  it("V6. Corte com 'local' sobre visto 'reserva': nome repetido e duração vazia voltam com 'local' marcada e visto 'reserva'; corrigido, desliga", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const repetido = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Barba", preco: "80,00", pagamento: "local", visto: "reserva" }),
    );
    expect(repetido.statusCode).toBe(409);
    expect(lerPagina(repetido.body)).toEqual({ pagamento: "local", visto: "reserva" });

    const vazia = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte", preco: "80,00", duracao: "", pagamento: "local", visto: "reserva" }),
    );
    expect(vazia.statusCode).toBe(400);
    expect(lerPagina(vazia.body)).toEqual({ pagamento: "local", visto: "reserva" });
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(true);

    const corrigida = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte nova", preco: "80,00", pagamento: "local", visto: "reserva" }),
    );
    expect(corrigida.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(false);
    await t.s.fechar();
  });

  it("V7. 'pagamento_visto' fora de local/reserva não conta como visto: 'reserva' na Barba vale o pedido", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva", visto: "xyz" }),
    );
    expect(r.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoLivre))?.cobrar_online).toBe(true);
    await t.s.fechar();
  });

  it("V8. o campo oculto só aparece onde há escolha: Corte e Barba com conta ligada, o novo; sem campo nos grupos sem escolha", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    expect((await obter(dono, `/painel/servicos/${m.servicoPago}`)).body).toContain(
      '<input type="hidden" name="pagamento_visto" value="reserva">',
    );
    expect((await obter(dono, `/painel/servicos/${m.servicoLivre}`)).body).toContain(
      '<input type="hidden" name="pagamento_visto" value="local">',
    );
    expect((await obter(dono, "/painel/servicos/novo")).body).toContain(
      '<input type="hidden" name="pagamento_visto" value="local">',
    );
    await t.s.fechar();

    const semConta = await mundoPagamento(a, { conexao: false });
    const t2 = await montar();
    const dono2 = await logado(t2.s, "dono2@a.test", "dono", semConta.empresa);
    const barba = await obter(dono2, `/painel/servicos/${semConta.servicoLivre}`);
    expect(barba.body).not.toContain("pagamento_visto");
    await t2.s.fechar();
  });
});

describe("D19. serviço desativado e erro sem campo (correção 1, achados 2 e 3)", () => {
  const NOTA_DESATIVADO =
    "A conta do Mercado Pago está parada. Se você reativar este serviço, ele só será marcado pelo link e pela secretária com a conta ligada.";

  it("D19a. desativado com a conta parada: a nota diz que reativar só marca com a conta ligada, para dono e administrador", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    await comoDono(m.empresa, "UPDATE public.servicos SET ativo = false WHERE id = $1", [
      m.servicoPago,
    ]);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toContain(NOTA_DESATIVADO);
    expect(corte.body).not.toContain("Este serviço não está sendo marcado");

    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });
    expect((await obter(admin, `/painel/servicos/${m.servicoPago}`)).body).toContain(
      NOTA_DESATIVADO,
    );
    await t.s.fechar();
  });

  it("D19b. desativado com a conta ligada: sem nota", async () => {
    const m = await mundoPagamento(a);
    await comoDono(m.empresa, "UPDATE public.servicos SET ativo = false WHERE id = $1", [
      m.servicoPago,
    ]);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toContain("Desativado");
    expect(corte.body).not.toContain("A conta do Mercado Pago está parada");
    await t.s.fechar();
  });

  it("D19c. grupo sem campo com erro: o erro tem id e role=alert, e o fieldset o descreve; sem erro, só a ajuda", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const recusa = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoLivre}`,
      campos({ nome: "Barba", preco: "50,00", pagamento: "reserva" }),
    );
    expect(recusa.statusCode).toBe(409);
    expect(recusa.body).toContain(
      '<fieldset class="pn-grupo" aria-describedby="erro-pagamento ajuda-pagamento">',
    );
    expect(recusa.body).toContain('<span class="pn-ajuda" id="ajuda-pagamento">');
    expect(recusa.body).toContain('<span class="pn-erro-campo" id="erro-pagamento" role="alert">');
    expect(recusa.body).toContain(SEM_CONTA);

    const aberta = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(aberta.body).toContain('<fieldset class="pn-grupo" aria-describedby="ajuda-pagamento">');
    expect(aberta.body).not.toContain("erro-pagamento");
    expect(aberta.body).not.toContain('role="alert"');
    await t.s.fechar();
  });

  it("D19d. Corte desativado sem a tela Pagamento neste ambiente: a nota de desativado, não a de 'ser ligada'", async () => {
    const m = await mundoPagamento(a);
    await comoDono(m.empresa, "UPDATE public.servicos SET ativo = false WHERE id = $1", [
      m.servicoPago,
    ]);
    const t = await montar({ semPagamento: true });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toContain(NOTA_DESATIVADO);
    expect(corte.body).not.toContain("até a conta ser ligada.");
    await t.s.fechar();
  });
});

describe("D20. a conta não se lê agora (correção 1, achado 5)", () => {
  const NOTA =
    "Não conseguimos ver a conta do Mercado Pago agora. Para mudar esta escolha, tente de novo em instantes.";

  it("D20. a leitura da conta lança erro: novo, Corte e Barba abrem sem escolha, com a nota; salvar o Corte mantém a cobrança; o log não traz o segredo", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({
      pagamento: (base) => ({
        ...base,
        situacao: async () => {
          throw new Error("segredo do banco");
        },
      }),
    });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const novo = await obter(dono, "/painel/servicos/novo");
    expect(novo.statusCode).toBe(200);
    expect(novo.body).not.toContain('name="pagamento"');
    expect(novo.body).toContain(NOTA);
    expect(novo.body).toContain("Paga no local");

    const corte = await obter(dono, `/painel/servicos/${m.servicoPago}`);
    expect(corte.statusCode).toBe(200);
    expect(corte.body).not.toContain('name="pagamento"');
    expect(corte.body).toContain(NOTA);
    expect(corte.body).toContain("Paga ao reservar");

    const barba = await obter(dono, `/painel/servicos/${m.servicoLivre}`);
    expect(barba.statusCode).toBe(200);
    expect(barba.body).not.toContain('name="pagamento"');
    expect(barba.body).toContain(NOTA);

    const salvo = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte da esquina", preco: "80,00" }),
    );
    expect(salvo.statusCode).toBe(303);
    expect((await servicoDoBanco(m.empresa, m.servicoPago))?.cobrar_online).toBe(true);

    const logs = t.s.logs.texto();
    expect(logs).toContain("conta do Mercado Pago indisponível");
    expect(logs).not.toContain("segredo");
    await t.s.fechar();
  });

  it("D20b. conta que não se lê e Corte com escolha fora da lista: 400 com o erro no grupo, sem campo, nada gravado", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({
      pagamento: (base) => ({
        ...base,
        situacao: async () => {
          throw new Error("segredo do banco");
        },
      }),
    });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const r = await postarLogado(
      dono,
      `/painel/servicos/${m.servicoPago}`,
      campos({ nome: "Corte nova", preco: "80,00", pagamento: "xyz" }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('<span class="pn-erro-campo" id="erro-pagamento" role="alert">');
    expect(r.body).toContain("Escolha uma das opções.");
    expect(r.body).not.toContain('name="pagamento"');
    expect(r.body).toContain("Paga ao reservar");
    expect(await servicoDoBanco(m.empresa, m.servicoPago)).toMatchObject({
      nome: "Corte",
      cobrar_online: true,
    });
    await t.s.fechar();
  });
});

describe("D21. textos e lista (correção 1, achados 4e, 4f e 6)", () => {
  it("D21a. administrador atuando, sem a tela Pagamento: 'até a conta ser ligada.' (igual ao dono)", async () => {
    const m = await mundoPagamento(a);
    const t = await montar({ semPagamento: true });
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });
    const corte = await obter(admin, `/painel/servicos/${m.servicoPago}`);
    expect(corte.body).toContain("até a conta ser ligada.");
    expect(corte.body).not.toContain("até o dono ligar a conta.");
    await t.s.fechar();
  });

  it("D21b. lista: a linha da Barba (sem cobrança) mostra 'Paga no local'", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const lista = await obter(dono, "/painel/servicos");
    expect(lista.body).toMatch(
      /<tr>\s*<td data-rotulo="Serviço">Barba<\/td>(?:(?!<\/tr>)[\s\S])*<td data-rotulo="Pagamento">Paga no local<\/td>/,
    );
    await t.s.fechar();
  });

  it("D21c. lista com a tela Pagamento neste ambiente e nenhum serviço que cobra: a coluna aparece", async () => {
    const m = await mundoPagamento(a, { semCobrar: true, conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const lista = await obter(dono, "/painel/servicos");
    expect(lista.body).toContain('data-rotulo="Pagamento"');
    await t.s.fechar();
  });
});
