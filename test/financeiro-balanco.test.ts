import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarFinanceiro, ErroFinanceiro } from "../src/db/financeiro.ts";
import { criarFinanceiroCadastros } from "../src/db/financeiro-cadastros.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  comoDonoAtor,
  fecharAmbiente,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  auditoriaDe,
  cenarioFinanceiro,
  diaDeHoje,
  donoDe,
  inserirLancamento,
  instrumentar,
  lancamentosDe,
  manual,
  mesDe,
  semearAtendimento,
  semearContaAvulsa,
  semearContaFixa,
  servicosDe,
  somaLiquidaPorSql,
} from "./ajudantes/financeiro.ts";

/** Fatia 2.5a, balanço e cadastros: FS9 a FS15 e as garantias de isolamento e de cifra. */

let a: Ambiente;
let c: Cenario;
let fin: ReturnType<typeof servicosDe>["fin"];
let cad: ReturnType<typeof servicosDe>["cad"];
let quem: ReturnType<typeof donoDe>;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioFinanceiro(a);
  ({ fin, cad } = servicosDe(a));
  quem = donoDe(a, c.empresa);
});

/** "AAAA-MM" + dia -> "AAAA-MM-DD". */
const dia = (mes: string, d: number): string => `${mes}-${String(d).padStart(2, "0")}`;

/**
 * Último dia do mês ("AAAA-MM" -> "AAAA-MM-DD"): sempre dentro do mês e nunca antes de hoje, em
 * qualquer dia em que o teste rode (diaDeHoje + N cai no mês seguinte nos últimos dias).
 */
const fimDoMes = (mes: string): string =>
  dia(mes, new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate());

const entrada = (valorCentavos: number, extra: Record<string, unknown> = {}) => ({
  tipo: "entrou" as const,
  valorCentavos,
  forma: "pix" as const,
  categoria: { padrao: "outras_entradas" as const },
  ...extra,
});
const saida = (valorCentavos: number, extra: Record<string, unknown> = {}) => ({
  tipo: "saiu" as const,
  valorCentavos,
  forma: "pix" as const,
  categoria: { padrao: "outras_saidas" as const },
  ...extra,
});

async function ok<T extends { ok: boolean }>(p: Promise<T>): Promise<T & { ok: true }> {
  const r = await p;
  if (!r.ok) {
    throw new Error(`recusado: ${JSON.stringify(r)}`);
  }
  return r as T & { ok: true };
}

describe("FS9 o caso de conferência do SGPC", () => {
  it("entrou 5.055, saiu 3.056, sobrou 1.999 e o mês anterior à parte", async () => {
    const p = mesDe(-1);
    await ok(fin.lancar(quem, entrada(5025, { data: dia(p, 2) })));
    await ok(fin.lancar(quem, saida(3055, { data: dia(p, 5) })));
    await ok(fin.lancar(quem, entrada(10, { data: dia(p, 10) })));
    await ok(fin.lancar(quem, entrada(20, { data: dia(p, 20) })));
    await ok(fin.lancar(quem, saida(1, { data: dia(p, 20) })));
    await ok(fin.lancar(quem, entrada(99900, { data: dia(mesDe(-2), 28) })));
    const b = await fin.balancoDoMes(quem, p);
    expect(b.mes).toBe(p);
    expect(b.entrouCentavos).toBe(5055);
    expect(b.saiuCentavos).toBe(3056);
    expect(b.sobrouCentavos).toBe(1999);
    expect(b.retiradaCentavos).toBe(0);
    expect(b.ficouCentavos).toBe(1999);
    expect(b.mesAnterior.entrouCentavos).toBe(99900);
    expect(b.mesAnterior.saiuCentavos).toBe(0);
  });
});

describe("FS10 cartão com taxa e desfazer", () => {
  it("R$ 100,00 no crédito a 4,99 %: entrou 10.000, saiu 499, sobrou 9.501; desfeito zera", async () => {
    await cad.salvarTaxas(quem, { debitoBp: null, creditoBp: 499 });
    const r = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    let b = await fin.balancoDoMes(quem);
    expect([b.entrouCentavos, b.saiuCentavos, b.sobrouCentavos]).toEqual([10000, 499, 9501]);
    expect(b.entrouPorForma.cartao_credito).toBe(10000);
    expect(b.saiuPorCategoria).toEqual([
      { chave: "taxa_cartao", rotulo: expect.any(String), centavos: 499 },
    ]);
    const d = await ok(fin.desfazer(quem, r.lancamentoId));
    expect(d.taxaEstornoId).not.toBeNull();
    b = await fin.balancoDoMes(quem);
    expect([b.entrouCentavos, b.saiuCentavos, b.sobrouCentavos, b.ficouCentavos]).toEqual([
      0, 0, 0, 0,
    ]);
    expect(b.entrouPorForma.cartao_credito).toBe(0);
    expect(b.saiuPorCategoria).toEqual([]);
    const lista = await fin.lancamentosDoMes(quem);
    expect(lista).toHaveLength(4);
    expect(lista.filter((l) => l.estado === "desfeito")).toHaveLength(2);
    expect(lista.filter((l) => l.estado === "desfazer")).toHaveLength(2);
    expect(await somaLiquidaPorSql(a, c.empresa)).toBe(0);
  });
});

describe("FS11 o mês completo", () => {
  it("Pix, dinheiro, débito com taxa, aluguel e retirada do dono", async () => {
    await cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: null });
    const p = mesDe(-1);
    const d = dia(p, 10);
    await ok(fin.lancar(quem, entrada(500000, { forma: "pix", data: d })));
    await ok(fin.lancar(quem, entrada(300000, { forma: "dinheiro", data: d })));
    await ok(fin.lancar(quem, entrada(100000, { forma: "cartao_debito", data: d })));
    await ok(fin.lancar(quem, saida(150000, { categoria: { padrao: "aluguel" }, data: d })));
    await ok(fin.lancar(quem, saida(200000, { categoria: { padrao: "retirada_dono" }, data: d })));
    const b = await fin.balancoDoMes(quem, p);
    expect(b.entrouCentavos).toBe(900000);
    expect(b.saiuCentavos).toBe(151990);
    expect(b.sobrouCentavos).toBe(748010);
    expect(b.retiradaCentavos).toBe(200000);
    expect(b.ficouCentavos).toBe(548010);
    expect(b.entrouPorForma).toEqual({
      pix: 500000,
      dinheiro: 300000,
      cartao_debito: 100000,
      cartao_credito: 0,
      boleto: 0,
    });
    expect(b.saiuPorCategoria.map((x) => [x.chave, x.centavos])).toEqual([
      ["aluguel", 150000],
      ["taxa_cartao", 1990],
    ]);
  });

  it("categoria criada pelo dono entra em saiuPorCategoria com o nome dela", async () => {
    const cat = await ok(cad.criarCategoria(quem, { tipo: "saiu", nome: "Embalagens" }));
    await ok(fin.lancar(quem, saida(7000, { categoria: { id: cat.id } })));
    const b = await fin.balancoDoMes(quem);
    expect(b.saiuPorCategoria).toEqual([{ chave: cat.id, rotulo: "Embalagens", centavos: 7000 }]);
  });

  it("o estorno cai no mesmo grupo do original, mesmo em outro dia do mesmo mês", async () => {
    const r = await ok(fin.lancar(quem, saida(3000, { categoria: { padrao: "aluguel" } })));
    await fin.desfazer(quem, r.lancamentoId);
    const b = await fin.balancoDoMes(quem);
    expect(b.saiuCentavos).toBe(0);
    expect(b.saiuPorCategoria).toEqual([]);
  });
});

describe("FS12 contas fixas no balanço", () => {
  it("conta do mês anterior paga neste mês aparece como paga no mês anterior, com a data do dinheiro", async () => {
    const fx = await semearContaFixa(a, c.empresa, { nome: "Aluguel", dia: 5 });
    const p = mesDe(-1);
    const r = await ok(
      fin.pagarContaFixa(quem, { contaFixaId: fx, mes: p, valorCentavos: 160000, forma: "pix" }),
    );
    const anterior = await fin.balancoDoMes(quem, p);
    expect(anterior.fixas.porPagar).toEqual([]);
    expect(anterior.fixas.pagas).toEqual([
      {
        contaFixaId: fx,
        nome: "Aluguel",
        vencimentoDia: 5,
        valorAproximadoCentavos: 150000,
        pagamentoId: r.lancamentoId,
        pagoCentavos: 160000,
        pagoEm: diaDeHoje(),
      },
    ]);
    // O dinheiro saiu neste mês: conta no caixa deste mês, não do anterior.
    expect(anterior.saiuCentavos).toBe(0);
    const atual = await fin.balancoDoMes(quem);
    expect(atual.saiuCentavos).toBe(160000);
    // Para o mês corrente a conta ainda está por pagar.
    expect(atual.fixas.pagas).toEqual([]);
    expect(atual.fixas.porPagar.map((x) => x.contaFixaId)).toEqual([fx]);
  });

  it("dia 31 em fevereiro vale o último dia (28 e 29)", async () => {
    await semearContaFixa(a, c.empresa, { dia: 31, inicioMes: "2026-01-01" });
    const f27 = await fin.balancoDoMes(quem, "2027-02");
    expect(f27.fixas.porPagar[0]?.vencimentoDia).toBe(28);
    const f28 = await fin.balancoDoMes(quem, "2028-02");
    expect(f28.fixas.porPagar[0]?.vencimentoDia).toBe(29);
    const mar = await fin.balancoDoMes(quem, "2027-03");
    expect(mar.fixas.porPagar[0]?.vencimentoDia).toBe(31);
  });

  it("conta criada neste mês não aparece no mês anterior; aparece neste", async () => {
    const r = await ok(
      cad.criarContaFixa(quem, {
        nome: "Internet",
        categoria: { padrao: "luz_agua_internet" },
        diaVencimento: 15,
      }),
    );
    const anterior = await fin.balancoDoMes(quem, mesDe(-1));
    expect(anterior.fixas.porPagar).toEqual([]);
    expect(anterior.fixas.pagas).toEqual([]);
    const atual = await fin.balancoDoMes(quem);
    expect(atual.fixas.porPagar.map((x) => x.contaFixaId)).toEqual([r.id]);
  });

  it("desativada sai do por pagar, mas a paga continua nas pagas", async () => {
    const f1 = await semearContaFixa(a, c.empresa, { nome: "A paga" });
    const f2 = await semearContaFixa(a, c.empresa, { nome: "B não paga" });
    const p = mesDe(-1);
    await ok(
      fin.pagarContaFixa(quem, { contaFixaId: f1, mes: p, valorCentavos: 1000, forma: "pix" }),
    );
    await cad.ativarContaFixa(quem, f1, false);
    await cad.ativarContaFixa(quem, f2, false);
    const b = await fin.balancoDoMes(quem, p);
    expect(b.fixas.pagas.map((x) => x.contaFixaId)).toEqual([f1]);
    expect(b.fixas.porPagar).toEqual([]);
  });

  it("pagamento desfeito volta para por pagar", async () => {
    const f = await semearContaFixa(a, c.empresa);
    const r = await ok(
      fin.pagarContaFixa(quem, { contaFixaId: f, valorCentavos: 1000, forma: "pix" }),
    );
    let b = await fin.balancoDoMes(quem);
    expect(b.fixas.pagas).toHaveLength(1);
    await fin.desfazer(quem, r.lancamentoId);
    b = await fin.balancoDoMes(quem);
    expect(b.fixas.pagas).toEqual([]);
    expect(b.fixas.porPagar.map((x) => x.contaFixaId)).toEqual([f]);
  });
});

describe("contas a pagar (avulsas) no balanço", () => {
  it("lista as abertas até o fim do mês (inclui atrasadas), sem paga nem cancelada", async () => {
    const atrasada = await semearContaAvulsa(a, c.empresa, {
      descricao: "Velha",
      vencimento: dia(mesDe(-2), 10),
    });
    const aberta = await semearContaAvulsa(a, c.empresa, {
      descricao: "Do mês",
      vencimento: fimDoMes(mesDe()),
    });
    const paga = await semearContaAvulsa(a, c.empresa, {
      descricao: "Paga",
      vencimento: fimDoMes(mesDe()),
    });
    await semearContaAvulsa(a, c.empresa, {
      descricao: "Cancelada",
      cancelada: true,
      vencimento: fimDoMes(mesDe()),
    });
    await semearContaAvulsa(a, c.empresa, { descricao: "Futura", vencimento: dia(mesDe(2), 1) });
    await ok(fin.pagarContaAvulsa(quem, { contaId: paga, forma: "pix" }));
    const b = await fin.balancoDoMes(quem);
    expect(b.contasParaPagar.map((x) => [x.id, x.descricao, x.atrasada])).toEqual([
      [atrasada, "Velha", true],
      [aberta, "Do mês", false],
    ]);
  });

  it("pagamento desfeito reabre a conta", async () => {
    const id = await semearContaAvulsa(a, c.empresa, { vencimento: fimDoMes(mesDe()) });
    const r = await ok(fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" }));
    expect((await fin.balancoDoMes(quem)).contasParaPagar).toEqual([]);
    await fin.desfazer(quem, r.lancamentoId);
    expect((await fin.balancoDoMes(quem)).contasParaPagar.map((x) => x.id)).toEqual([id]);
  });
});

describe("FS13 mês padrão e fronteiras", () => {
  it("sem mês, usa o mês corrente da empresa (o do SQL)", async () => {
    const { rows } = await a.dono.query<{ m: string }>(
      `SELECT to_char((clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM') AS m`,
    );
    const b = await fin.balancoDoMes(quem);
    expect(b.mes).toBe(rows[0]?.m);
  });

  it("o último dia do mês anterior não entra no corrente (e a lista de lançamentos também)", async () => {
    const ultimo = new Date(`${mesDe()}-01T12:00:00Z`);
    ultimo.setUTCDate(0);
    const diaUltimo = ultimo.toISOString().slice(0, 10);
    await ok(fin.lancar(quem, entrada(4200, { data: diaUltimo })));
    const atual = await fin.balancoDoMes(quem);
    expect(atual.entrouCentavos).toBe(0);
    expect(atual.mesAnterior.entrouCentavos).toBe(4200);
    expect((await fin.lancamentosDoMes(quem)).map((l) => l.valorCentavos)).toEqual([]);
    const ant = await fin.balancoDoMes(quem, mesDe(-1));
    expect(ant.entrouCentavos).toBe(4200);
    expect((await fin.lancamentosDoMes(quem, mesDe(-1))).map((l) => l.valorCentavos)).toEqual([
      4200,
    ]);
  });

  it("virada de ano: dezembro tem janeiro do ano seguinte como mês seguinte e anterior correto", async () => {
    const b = await fin.balancoDoMes(quem, "2027-01");
    expect(b.mes).toBe("2027-01");
    expect(b.mesAnterior).toEqual({
      entrouCentavos: 0,
      saiuCentavos: 0,
      sobrouCentavos: 0,
      retiradaCentavos: 0,
      ficouCentavos: 0,
    });
  });

  it("mês explícito inválido lança RangeError", async () => {
    await expect(fin.balancoDoMes(quem, "2026-13")).rejects.toThrow(RangeError);
    await expect(fin.balancoDoMes(quem, "26-1")).rejects.toThrow(RangeError);
    await expect(fin.lancamentosDoMes(quem, "dezembro")).rejects.toThrow(RangeError);
  });

  it("os lançamentos vêm dos mais novos para os mais antigos", async () => {
    // Mês anterior, com três datas distintas já passadas: o lançamento não pode cair em data futura (o
    // banco recusa) e, no dia 1 ou 2, o corrente não tem três datas. Quem ordena é o `ORDER BY data DESC`.
    await ok(fin.lancar(quem, entrada(100, { data: dia(mesDe(-1), 5) })));
    await ok(fin.lancar(quem, entrada(200, { data: dia(mesDe(-1), 25) })));
    await ok(fin.lancar(quem, entrada(300, { data: dia(mesDe(-1), 15) })));
    const lista = await fin.lancamentosDoMes(quem, mesDe(-1));
    const doMes = lista.map((l) => l.valorCentavos);
    expect(doMes[0]).toBe(200);
    expect(doMes).toContain(100);
  });
});

describe("FS14 soma exata em escala", () => {
  it("250 lançamentos de R$ 1.000.000,00 somam R$ 25.000.000.000,00 sem erro", async () => {
    for (let i = 0; i < 250; i += 25) {
      await Promise.all(Array.from({ length: 25 }, () => fin.lancar(quem, entrada(100_000_000))));
    }
    const b = await fin.balancoDoMes(quem);
    expect(b.entrouCentavos).toBe(25_000_000_000);
    expect(b.sobrouCentavos).toBe(25_000_000_000);
    expect(b.entrouPorForma.pix).toBe(25_000_000_000);
    expect(await somaLiquidaPorSql(a, c.empresa)).toBe(25_000_000_000);
  }, 60_000);
});

describe("FS15 cadastros: categorias e taxas", () => {
  it("cria, lista, renomeia, desativa e reativa a categoria do dono", async () => {
    const r = await ok(cad.criarCategoria(quem, { tipo: "saiu", nome: "  Embalagens  " }));
    expect(await cad.listarCategorias(quem)).toEqual([
      { id: r.id, tipo: "saiu", nome: "Embalagens", ativa: true },
    ]);
    expect((await cad.renomearCategoria(quem, r.id, "Caixas")).ok).toBe(true);
    expect((await cad.ativarCategoria(quem, r.id, false)).ok).toBe(true);
    expect((await cad.listarCategorias(quem))[0]).toMatchObject({ nome: "Caixas", ativa: false });
    expect((await cad.ativarCategoria(quem, r.id, true)).ok).toBe(true);
    const aud = await auditoriaDe(a, c.empresa, "categorias_financeiras");
    expect(aud.map((x) => x.acao)).toEqual(["inserir", "alterar", "alterar", "alterar"]);
  });

  it("nome reservado (de categoria pronta), repetido, vazio, grande e tipo inválido", async () => {
    expect(await cad.criarCategoria(quem, { tipo: "saiu", nome: "aluguel" })).toEqual({
      ok: false,
      motivo: "nome_reservado",
    });
    expect(await cad.criarCategoria(quem, { tipo: "saiu", nome: " " })).toEqual({
      ok: false,
      motivo: "nome",
    });
    expect(await cad.criarCategoria(quem, { tipo: "saiu", nome: "x".repeat(41) })).toEqual({
      ok: false,
      motivo: "nome",
    });
    expect(await cad.criarCategoria(quem, { tipo: "xis" as never, nome: "Algo" })).toEqual({
      ok: false,
      motivo: "tipo",
    });
    const r = await ok(cad.criarCategoria(quem, { tipo: "saiu", nome: "Embalagens" }));
    expect(await cad.criarCategoria(quem, { tipo: "entrou", nome: "EMBALAGENS" })).toEqual({
      ok: false,
      motivo: "nome_repetido",
    });
    const outra = await ok(cad.criarCategoria(quem, { tipo: "saiu", nome: "Caixas" }));
    expect(await cad.renomearCategoria(quem, outra.id, "embalagens")).toEqual({
      ok: false,
      motivo: "nome_repetido",
    });
    expect(await cad.renomearCategoria(quem, outra.id, "Aluguel")).toEqual({
      ok: false,
      motivo: "nome_reservado",
    });
    // Renomear para o mesmo nome (outra caixa) da própria categoria passa.
    expect((await cad.renomearCategoria(quem, r.id, "EMBALAGENS")).ok).toBe(true);
    expect(
      await cad.renomearCategoria(quem, "00000000-0000-7000-8000-000000000000", "Zzz"),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await cad.ativarCategoria(quem, "nao-uuid", false)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });

  it("taxas: salva, lê, recusa valor fora da faixa e não grava auditoria sem mudança", async () => {
    expect(await cad.lerTaxas(quem)).toEqual({ debitoBp: null, creditoBp: null });
    // Em branco sobre nada: não grava linha nenhuma.
    const vazio = await ok(cad.salvarTaxas(quem, { debitoBp: null, creditoBp: null }));
    expect(vazio.alterada).toBe(false);
    expect(await auditoriaDe(a, c.empresa, "financeiro_config")).toHaveLength(0);
    const s1 = await ok(cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 499 }));
    expect(s1.alterada).toBe(true);
    expect(await cad.lerTaxas(quem)).toEqual({ debitoBp: 199, creditoBp: 499 });
    const antes = (await auditoriaDe(a, c.empresa, "financeiro_config")).length;
    expect(antes).toBe(1);
    const s2 = await ok(cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 499 }));
    expect(s2.alterada).toBe(false);
    expect(await auditoriaDe(a, c.empresa, "financeiro_config")).toHaveLength(antes);
    expect(await cad.salvarTaxas(quem, { debitoBp: 2001, creditoBp: 0 })).toEqual({
      ok: false,
      campo: "debito",
    });
    expect(await cad.salvarTaxas(quem, { debitoBp: 0, creditoBp: -1 })).toEqual({
      ok: false,
      campo: "credito",
    });
    expect(await cad.salvarTaxas(quem, { debitoBp: 1.5, creditoBp: 0 })).toEqual({
      ok: false,
      campo: "debito",
    });
    expect(await cad.lerTaxas(quem)).toEqual({ debitoBp: 199, creditoBp: 499 });
    const s3 = await ok(cad.salvarTaxas(quem, { debitoBp: 2000, creditoBp: null }));
    expect(s3.alterada).toBe(true);
    expect(await cad.lerTaxas(quem)).toEqual({ debitoBp: 2000, creditoBp: null });
  });
});

describe("R2: uma empresa não vê a outra", () => {
  it("balanço, lista, atendimentos, contas e categorias de A não aparecem em B", async () => {
    await cad.salvarTaxas(quem, { debitoBp: 199, creditoBp: 499 });
    await ok(fin.lancar(quem, entrada(1000, { descricao: "da A" })));
    await semearAtendimento(a, c);
    await semearContaAvulsa(a, c.empresa);
    await semearContaFixa(a, c.empresa);
    await ok(cad.criarCategoria(quem, { tipo: "saiu", nome: "So da A" }));
    const empB = await semearEmpresa(a, { nome: "B" });
    const qb = donoDe(a, empB);
    const b = await fin.balancoDoMes(qb);
    expect(b.entrouCentavos).toBe(0);
    expect(b.fixas).toEqual({ pagas: [], porPagar: [] });
    expect(b.contasParaPagar).toEqual([]);
    expect(await fin.lancamentosDoMes(qb)).toEqual([]);
    expect(await fin.atendimentosDoDia(qb)).toEqual([]);
    expect(await cad.listarCategorias(qb)).toEqual([]);
    expect(await cad.listarContasFixas(qb)).toEqual([]);
    expect(await cad.listarContasAvulsas(qb)).toEqual([]);
    expect(await cad.lerTaxas(qb)).toEqual({ debitoBp: null, creditoBp: null });
    // A lista da própria A segue inteira.
    expect(await fin.lancamentosDoMes(quem)).toHaveLength(1);
  });

  it("A não consegue desfazer, pagar ou editar coisas de B pelo id", async () => {
    const empB = await semearEmpresa(a, { nome: "B" });
    const qb = donoDe(a, empB);
    const rb = await ok(fin.lancar(qb, entrada(1000)));
    expect(await fin.desfazer(quem, rb.lancamentoId)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    const fxB = await semearContaFixa(a, empB);
    expect(
      await fin.pagarContaFixa(quem, { contaFixaId: fxB, valorCentavos: 100, forma: "pix" }),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await lancamentosDe(a, empB)).toHaveLength(1);
  });
});

describe("cifra da descrição e dado ilegível", () => {
  it("descrição que não decifra: dado_ilegivel, sem o texto na mensagem", async () => {
    await inserirLancamento(
      a,
      c.empresa,
      manual({ descricao: Buffer.concat([Buffer.from([1]), randomBytes(60)]) }),
    );
    const erro = await fin.lancamentosDoMes(quem).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroFinanceiro);
    expect((erro as ErroFinanceiro).codigo).toBe("dado_ilegivel");
    expect((erro as ErroFinanceiro).message).toBe("dado_ilegivel");
  });

  it("descrição ilegível numa conta avulsa vira dado_ilegivel no balanço e na lista", async () => {
    // Vencimento hoje: com o padrão (hoje + 10 dias), a partir de 22/12 a conta cai no mês seguinte e o balanço do mês não a lê.
    const id = await semearContaAvulsa(a, c.empresa, { vencimento: diaDeHoje() });
    await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
      cx.query("UPDATE public.contas_avulsas SET descricao = $2 WHERE id = $1", [
        id,
        Buffer.concat([Buffer.from([1]), randomBytes(60)]),
      ]),
    );
    const e1 = await fin.balancoDoMes(quem).catch((e: unknown) => e);
    expect((e1 as ErroFinanceiro).codigo).toBe("dado_ilegivel");
    const e2 = await cad.listarContasAvulsas(quem).catch((e: unknown) => e);
    expect((e2 as ErroFinanceiro).codigo).toBe("dado_ilegivel");
  });

  it("o cofre é chamado antes de abrir a transação e nada é cifrado nem decifrado dentro dela", async () => {
    const inst = instrumentar(a);
    const fin2 = criarFinanceiro({
      comEmpresa: inst.comEmpresa,
      cofre: inst.cofre,
      agendamentosDeTeste: async () => new Set(),
    });
    const cad2 = criarFinanceiroCadastros({ comEmpresa: inst.comEmpresa, cofre: inst.cofre });
    await ok(fin2.lancar(quem, entrada(1000, { descricao: "olá" })));
    await fin2.lancamentosDoMes(quem);
    await fin2.balancoDoMes(quem);
    await ok(
      cad2.criarContaAvulsa(quem, {
        descricao: "Conta",
        categoria: { padrao: "outras_saidas" },
        valorCentavos: 100,
        vencimento: diaDeHoje(3),
      }),
    );
    await cad2.listarContasAvulsas(quem);
    expect(inst.violacoes).toEqual([]);
    expect(inst.chamadas.cofre).toBeGreaterThan(0);
    // Em toda abertura de transação, o cofre já tinha sido consultado antes.
    expect(inst.eventos.indexOf("cofre")).toBeLessThan(inst.eventos.indexOf("abre"));
  });

  it("erro do banco não aceito vira erro_interno sem o texto do banco na mensagem", async () => {
    const segredo = "DETAIL: Key (descricao)=(segredo-da-cliente)";
    const fin2 = criarFinanceiro({
      comEmpresa: async () => {
        throw Object.assign(new Error(segredo), { code: "XX000", constraint: "inesperada" });
      },
      cofre: obterCofre(),
      agendamentosDeTeste: async () => new Set(),
    });
    const erro = await fin2.lancar(quem, entrada(100)).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroFinanceiro);
    expect((erro as ErroFinanceiro).codigo).toBe("erro_interno");
    expect((erro as ErroFinanceiro).message).toBe("erro_interno");
    expect(String((erro as ErroFinanceiro).message)).not.toContain("segredo");
    expect(((erro as ErroFinanceiro).cause as Error).message).toContain("segredo");
  });
});
