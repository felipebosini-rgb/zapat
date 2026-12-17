import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  comoDonoAtor,
  decifradoDeTeste,
  fecharAmbiente,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  auditoriaDe,
  cenarioFinanceiro,
  diaDeHoje,
  donoDe,
  lancamentosDe,
  mesDe,
  semearAtendimento,
  semearCategoria,
  semearContaAvulsa,
  semearContaFixa,
  servicosDe,
} from "./ajudantes/financeiro.ts";
import {
  abrirConversa,
  marcarPelaSecretaria,
  mundoSecretaria,
  secretariaDe,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";

/** Fatia 2.5a, serviços: FS1 a FS8 (lançar, taxa, desfazer, atendimento, contas). */

let a: Ambiente;
let c: Cenario;
let fin: ReturnType<typeof servicosDe>["fin"];
let cad: ReturnType<typeof servicosDe>["cad"];
let quem: ReturnType<typeof donoDe>;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioFinanceiro(a);
  ({ fin, cad } = servicosDe(a));
  quem = donoDe(a, c.empresa);
});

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

async function ok(p: ReturnType<typeof fin.lancar>) {
  const r = await p;
  if (!r.ok) {
    throw new Error(`recusado: ${r.motivo}`);
  }
  return r;
}

async function taxas(bp: { debito?: number | null; credito?: number | null }) {
  const r = await cad.salvarTaxas(quem, {
    debitoBp: bp.debito ?? null,
    creditoBp: bp.credito ?? null,
  });
  expect(r.ok).toBe(true);
}

describe("FS1 lançar", () => {
  it("grava a entrada com a data de hoje da empresa e o autor", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000)));
    expect(r.taxa).toBeNull();
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      id: r.lancamentoId,
      tipo: "entrou",
      valor_centavos: 1000,
      forma: "pix",
      categoria_padrao: "outras_entradas",
      origem: "manual",
      autor_id: a.ator,
      vez: null,
    });
    expect(linhas[0]?.data).toBe(diaDeHoje());
  });

  it("a data padrão é o hoje da empresa, não o do servidor (Manaus)", async () => {
    const manaus = await semearEmpresa(a, { fuso: "America/Manaus" });
    const q = donoDe(a, manaus);
    const r = await fin.lancar(q, entrada(500));
    expect(r.ok).toBe(true);
    const linhas = await lancamentosDe(a, manaus);
    const { rows } = await a.dono.query<{ hoje: string }>(
      "SELECT to_char((clock_timestamp() AT TIME ZONE 'America/Manaus')::date, 'YYYY-MM-DD') AS hoje",
    );
    expect(linhas[0]?.data).toBe(rows[0]?.hoje);
  });

  it("a descrição é cifrada no banco e volta decifrada na lista", async () => {
    await ok(fin.lancar(quem, entrada(700, { descricao: "  Venda de produto  " })));
    const [linha] = await lancamentosDe(a, c.empresa);
    expect(linha?.descricao).not.toBeNull();
    expect(linha?.descricao?.toString("utf8")).not.toContain("Venda");
    expect(decifradoDeTeste(c.empresa, "lancamentos.descricao", linha?.descricao as Buffer)).toBe(
      "Venda de produto",
    );
    const lidos = await fin.lancamentosDoMes(quem);
    expect(lidos[0]?.descricao).toBe("Venda de produto");
  });

  it("aceita categoria criada pelo dono (do tipo certo e ativa)", async () => {
    const r = await cad.criarCategoria(quem, { tipo: "saiu", nome: "Embalagens" });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.id : "";
    const g = await ok(fin.lancar(quem, saida(900, { categoria: { id } })));
    const [lido] = await fin.lancamentosDoMes(quem);
    expect(lido?.id).toBe(g.lancamentoId);
    expect(lido?.categoria).toEqual({ chave: id, rotulo: "Embalagens" });
  });

  it("dia: aceita hoje menos 366 dias; recusa hoje menos 367 e o futuro", async () => {
    expect((await fin.lancar(quem, entrada(100, { data: diaDeHoje(-366) }))).ok).toBe(true);
    expect(await fin.lancar(quem, entrada(100, { data: diaDeHoje(-367) }))).toEqual({
      ok: false,
      motivo: "data",
    });
    expect(await fin.lancar(quem, entrada(100, { data: diaDeHoje(1) }))).toEqual({
      ok: false,
      motivo: "data",
    });
    expect(await fin.lancar(quem, entrada(100, { data: "2026-02-30" }))).toEqual({
      ok: false,
      motivo: "data",
    });
    expect(await fin.lancar(quem, entrada(100, { data: "ontem" }))).toEqual({
      ok: false,
      motivo: "data",
    });
  });
});

describe("FS2 recusas tipadas", () => {
  it.each([
    [0, "valor"],
    [-5, "valor"],
    [10.5, "valor"],
    [100_000_001, "valor"],
    [Number.NaN, "valor"],
    [Number.MAX_SAFE_INTEGER, "valor"],
  ])("valor %s", async (v, motivo) => {
    expect(await fin.lancar(quem, entrada(v))).toEqual({ ok: false, motivo });
  });

  it("valor no máximo (R$ 1.000.000,00) passa", async () => {
    expect((await fin.lancar(quem, entrada(100_000_000))).ok).toBe(true);
  });

  it("forma inválida", async () => {
    const r = await fin.lancar(quem, entrada(100, { forma: "cheque" }));
    expect(r).toEqual({ ok: false, motivo: "forma" });
  });

  it("categoria de outro tipo, inventada, inativa ou de outra empresa", async () => {
    // Pronta de saída numa entrada.
    expect(await fin.lancar(quem, entrada(100, { categoria: { padrao: "aluguel" } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    expect(await fin.lancar(quem, entrada(100, { categoria: { padrao: "inventada" } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    expect(await fin.lancar(quem, entrada(100, { categoria: {} }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    expect(
      await fin.lancar(quem, entrada(100, { categoria: { padrao: "outras_entradas", id: "x" } })),
    ).toEqual({ ok: false, motivo: "categoria" });
    // Criada do tipo errado.
    const doTipoSaida = await semearCategoria(a, c.empresa, { tipo: "saiu", nome: "Gasolina" });
    expect(await fin.lancar(quem, entrada(100, { categoria: { id: doTipoSaida } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    // Inativa.
    const inativa = await semearCategoria(a, c.empresa, {
      tipo: "entrou",
      nome: "Antiga",
      ativa: false,
    });
    expect(await fin.lancar(quem, entrada(100, { categoria: { id: inativa } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    // De outra empresa.
    const outra = await semearEmpresa(a);
    const alheia = await semearCategoria(a, outra, { tipo: "entrou", nome: "Alheia" });
    expect(await fin.lancar(quem, entrada(100, { categoria: { id: alheia } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    // Id que não é uuid.
    expect(await fin.lancar(quem, entrada(100, { categoria: { id: "nao-uuid" } }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(0);
  });

  it("tipo inválido é recusado como categoria", async () => {
    expect(await fin.lancar(quem, entrada(100, { tipo: "devolveu" }))).toEqual({
      ok: false,
      motivo: "categoria",
    });
  });

  it("descrição com caractere de controle ou acima de 200 letras", async () => {
    expect(await fin.lancar(quem, entrada(100, { descricao: "a\u0000b" }))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(await fin.lancar(quem, entrada(100, { descricao: "a\nb" }))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(await fin.lancar(quem, entrada(100, { descricao: "x".repeat(201) }))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect((await fin.lancar(quem, entrada(100, { descricao: "x".repeat(200) }))).ok).toBe(true);
    expect((await fin.lancar(quem, entrada(100, { descricao: "   " }))).ok).toBe(true);
    const linhas = await lancamentosDe(a, c.empresa);
    // Só os dois aceitos; "   " vira sem descrição.
    expect(linhas).toHaveLength(2);
    expect(linhas.filter((l) => l.descricao === null)).toHaveLength(1);
  });
});

describe("FS3 taxa do cartão", () => {
  it("crédito R$ 100,00 a 4,99 % grava a taxa de R$ 4,99", async () => {
    await taxas({ credito: 499 });
    const r = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    expect(r.taxa).toMatchObject({ centavos: 499, bp: 499 });
    const linhas = await lancamentosDe(a, c.empresa);
    const t = linhas.find((l) => l.id === r.taxa?.lancamentoId);
    expect(t).toMatchObject({
      tipo: "saiu",
      valor_centavos: 499,
      categoria_padrao: "taxa_cartao",
      origem: "taxa_cartao",
      taxa_de: r.lancamentoId,
      taxa_bp: 499,
      forma: "cartao_credito",
    });
  });

  it("débito R$ 85,00 a 1,99 % grava R$ 1,69 (arredonda para cima na metade)", async () => {
    await taxas({ debito: 199 });
    const r = await ok(fin.lancar(quem, entrada(8500, { forma: "cartao_debito" })));
    expect(r.taxa?.centavos).toBe(169);
  });

  it("R$ 123,45 a 3,99 % grava R$ 4,93", async () => {
    await taxas({ credito: 399 });
    const r = await ok(fin.lancar(quem, entrada(12345, { forma: "cartao_credito" })));
    expect(r.taxa?.centavos).toBe(493);
  });

  it("R$ 0,01: a taxa arredonda a zero e não grava nada", async () => {
    await taxas({ credito: 499 });
    const r = await ok(fin.lancar(quem, entrada(1, { forma: "cartao_credito" })));
    expect(r.taxa).toBeNull();
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
  });

  it("sem taxa configurada, taxa zero, Pix e dinheiro: sem taxa", async () => {
    // Sem linha de configuração.
    expect(
      (await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })))).taxa,
    ).toBeNull();
    await taxas({ credito: 0, debito: 0 });
    expect(
      (await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })))).taxa,
    ).toBeNull();
    await taxas({ credito: 499, debito: 199 });
    expect((await ok(fin.lancar(quem, entrada(10000, { forma: "pix" })))).taxa).toBeNull();
    expect((await ok(fin.lancar(quem, entrada(10000, { forma: "dinheiro" })))).taxa).toBeNull();
    // Só débito configurado: crédito não ganha taxa.
    await taxas({ debito: 199 });
    expect(
      (await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })))).taxa,
    ).toBeNull();
    expect(
      (await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_debito" })))).taxa,
    ).not.toBeNull();
  });

  it("saída no cartão não paga taxa", async () => {
    await taxas({ credito: 499, debito: 199 });
    const r = await ok(fin.lancar(quem, saida(10000, { forma: "cartao_credito" })));
    expect(r.taxa).toBeNull();
  });

  it("o lançamento antigo guarda a taxa que valia; mudar a configuração não mexe nele", async () => {
    await taxas({ credito: 499 });
    const r = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    await taxas({ credito: 250 });
    const lidos = await fin.lancamentosDoMes(quem);
    const t = lidos.find((l) => l.id === r.taxa?.lancamentoId);
    expect(t?.taxaBp).toBe(499);
    expect(t?.valorCentavos).toBe(499);
    const nova = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    expect(nova.taxa).toMatchObject({ centavos: 250, bp: 250 });
  });

  it("entrada e taxa nascem na mesma transação (taxa recusada desfaz a entrada)", async () => {
    // Uma entrada normal com taxa grava as duas linhas com a mesma data.
    await taxas({ credito: 499 });
    const r = await ok(
      fin.lancar(quem, entrada(10000, { forma: "cartao_credito", data: diaDeHoje(-3) })),
    );
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(2);
    expect(linhas.every((l) => l.data === diaDeHoje(-3))).toBe(true);
    expect(linhas.find((l) => l.taxa_de === r.lancamentoId)).toBeDefined();
  });
});

describe("FS4 desfazer", () => {
  it("grava o estorno com a data do original, o motivo cifrado e devolve os ids", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000, { data: diaDeHoje(-5) })));
    const d = await fin.desfazer(quem, r.lancamentoId, "Lancei errado");
    expect(d.ok).toBe(true);
    if (!d.ok) {
      return;
    }
    expect(d.taxaEstornoId).toBeNull();
    const linhas = await lancamentosDe(a, c.empresa);
    const e = linhas.find((l) => l.id === d.estornoId);
    expect(e).toMatchObject({
      estorno_de: r.lancamentoId,
      valor_centavos: 1000,
      tipo: "entrou",
      data: diaDeHoje(-5),
      autor_id: a.ator,
    });
    expect(decifradoDeTeste(c.empresa, "lancamentos.descricao", e?.descricao as Buffer)).toBe(
      "Lancei errado",
    );
    const lidos = await fin.lancamentosDoMes(quem, diaDeHoje(-5).slice(0, 7));
    expect(lidos.find((l) => l.id === r.lancamentoId)?.estado).toBe("desfeito");
    expect(lidos.find((l) => l.id === d.estornoId)?.estado).toBe("desfazer");
    expect(lidos.find((l) => l.id === d.estornoId)?.descricao).toBe("Lancei errado");
  });

  it("sem motivo, o estorno não tem descrição", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000)));
    const d = await fin.desfazer(quem, r.lancamentoId);
    expect(d.ok).toBe(true);
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas.find((l) => l.estorno_de === r.lancamentoId)?.descricao).toBeNull();
  });

  it("desfazer de novo, desfazer um desfazer, id inexistente ou inválido", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000)));
    const d = await fin.desfazer(quem, r.lancamentoId);
    expect(await fin.desfazer(quem, r.lancamentoId)).toEqual({ ok: false, motivo: "ja_desfeito" });
    expect(await fin.desfazer(quem, d.ok ? d.estornoId : "")).toEqual({
      ok: false,
      motivo: "e_um_desfazer",
    });
    expect(await fin.desfazer(quem, "00000000-0000-7000-8000-000000000000")).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await fin.desfazer(quem, "nao-e-uuid")).toEqual({ ok: false, motivo: "nao_encontrado" });
  });

  it("o motivo pode ser recusado (controle ou grande demais)", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000)));
    expect(await fin.desfazer(quem, r.lancamentoId, "a\u0000b")).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(await fin.desfazer(quem, r.lancamentoId, "x".repeat(201))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(await lancamentosDe(a, c.empresa)).toHaveLength(1);
  });

  it("desfazer a entrada do cartão desfaz a taxa junto e devolve os dois ids", async () => {
    await taxas({ credito: 499 });
    const r = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    const d = await fin.desfazer(quem, r.lancamentoId);
    expect(d.ok).toBe(true);
    if (!d.ok) {
      return;
    }
    expect(d.taxaEstornoId).not.toBeNull();
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(4);
    const et = linhas.find((l) => l.id === d.taxaEstornoId);
    expect(et).toMatchObject({ estorno_de: r.taxa?.lancamentoId, valor_centavos: 499 });
  });

  it("a taxa não se desfaz sozinha", async () => {
    await taxas({ credito: 499 });
    const r = await ok(fin.lancar(quem, entrada(10000, { forma: "cartao_credito" })));
    expect(await fin.desfazer(quem, r.taxa?.lancamentoId ?? "")).toEqual({
      ok: false,
      motivo: "desfaca_a_entrada",
    });
  });

  it("o estorno de empresa alheia é 'não encontrado'", async () => {
    const r = await ok(fin.lancar(quem, entrada(1000)));
    const outra = await semearEmpresa(a);
    expect(await fin.desfazer(donoDe(a, outra), r.lancamentoId)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });
});

async function marcarStatus(id: string, status: string) {
  await comoDonoAtor(a.dono, c.empresa, a.ator, (cx) =>
    cx.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [id, status]),
  );
}

describe("FS5 receber atendimento", () => {
  it("usa o preço do agendamento e a categoria atendimentos", async () => {
    const ag = await semearAtendimento(a, c, { preco: 5000 });
    const r = await ok(fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" }));
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      id: r.lancamentoId,
      tipo: "entrou",
      valor_centavos: 5000,
      categoria_padrao: "atendimentos",
      origem: "atendimento",
      agendamento_id: ag,
      vez: 1,
    });
  });

  it("aceita o valor corrigido e a data informada", async () => {
    const ag = await semearAtendimento(a, c, { preco: 5000, dia: diaDeHoje(-1) });
    await ok(
      fin.receberAtendimento(quem, {
        agendamentoId: ag,
        forma: "dinheiro",
        valorCentavos: 4500,
        data: diaDeHoje(-1),
      }),
    );
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l).toMatchObject({ valor_centavos: 4500, data: diaDeHoje(-1), forma: "dinheiro" });
  });

  it("receber duas vezes: ja_recebido; depois de desfazer, recebe de novo (vez 2)", async () => {
    const ag = await semearAtendimento(a, c);
    const r1 = await ok(fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" }));
    expect(await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" })).toEqual({
      ok: false,
      motivo: "ja_recebido",
    });
    await fin.desfazer(quem, r1.lancamentoId);
    const r2 = await ok(fin.receberAtendimento(quem, { agendamentoId: ag, forma: "dinheiro" }));
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas.find((l) => l.id === r2.lancamentoId)?.vez).toBe(2);
    expect(linhas).toHaveLength(3);
  });

  it("cancelado e remarcado: agendamento_nao_confirmado", async () => {
    const ag1 = await semearAtendimento(a, c, { ini: "09:00", fim: "09:30" });
    const ag2 = await semearAtendimento(a, c, { ini: "11:00", fim: "11:30" });
    await marcarStatus(ag1, "cancelado");
    await marcarStatus(ag2, "remarcado");
    for (const ag of [ag1, ag2]) {
      expect(await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" })).toEqual({
        ok: false,
        motivo: "agendamento_nao_confirmado",
      });
    }
  });

  it("agendamento de amanhã: agendamento_futuro", async () => {
    const ag = await semearAtendimento(a, c, { dia: diaDeHoje(1) });
    expect(await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" })).toEqual({
      ok: false,
      motivo: "agendamento_futuro",
    });
  });

  it("valor: preço zero sem valor informado é recusado; com valor, passa", async () => {
    const ag = await semearAtendimento(a, c, { preco: 0 });
    expect(await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" })).toEqual({
      ok: false,
      motivo: "valor",
    });
    expect(
      await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix", valorCentavos: 0 }),
    ).toEqual({ ok: false, motivo: "valor" });
    expect(
      (await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix", valorCentavos: 3000 }))
        .ok,
    ).toBe(true);
  });

  it("não existe, de outra empresa ou id inválido: nao_encontrado", async () => {
    const outra = await cenarioDeOutraEmpresa();
    expect(
      await fin.receberAtendimento(quem, { agendamentoId: outra.agendamento, forma: "pix" }),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await fin.receberAtendimento(quem, { agendamentoId: "nao-uuid", forma: "pix" })).toEqual(
      { ok: false, motivo: "nao_encontrado" },
    );
  });

  it("forma e data inválidas", async () => {
    const ag = await semearAtendimento(a, c);
    expect(await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "x" as never })).toEqual({
      ok: false,
      motivo: "forma",
    });
    expect(
      await fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix", data: diaDeHoje(1) }),
    ).toEqual({ ok: false, motivo: "data" });
  });

  it("cartão: a taxa do atendimento é gravada junto", async () => {
    await taxas({ debito: 199 });
    const ag = await semearAtendimento(a, c, { preco: 8500 });
    const r = await ok(fin.receberAtendimento(quem, { agendamentoId: ag, forma: "cartao_debito" }));
    expect(r.taxa).toMatchObject({ centavos: 169, bp: 199 });
  });

  it("a linha do agendamento não muda (todas as colunas)", async () => {
    const ag = await semearAtendimento(a, c);
    const ler = () =>
      comoDonoAtor(a.dono, c.empresa, a.ator, async (cx) => {
        const { rows } = await cx.query("SELECT * FROM public.agendamentos WHERE id = $1", [ag]);
        return rows;
      });
    const antes = await ler();
    const r = await ok(fin.receberAtendimento(quem, { agendamentoId: ag, forma: "pix" }));
    await fin.desfazer(quem, r.lancamentoId);
    expect(await ler()).toEqual(antes);
  });

  it("agendamento do simulador não pode ser recebido (agendamento_de_teste)", async () => {
    const w = await mundoSecretaria(a);
    const s = secretariaDe(a);
    const conversa = await abrirConversa(s, w.empresa, {
      canal: "simulador",
      telefone: telefoneTeste(7),
    });
    const ag = await marcarPelaSecretaria(s, w, conversa, diaDeHoje(4), "10:00");
    const q = donoDe(a, w.empresa);
    expect(await fin.receberAtendimento(q, { agendamentoId: ag, forma: "pix" })).toEqual({
      ok: false,
      motivo: "agendamento_de_teste",
    });
    expect(await lancamentosDe(a, w.empresa)).toHaveLength(0);
  });
});

async function cenarioDeOutraEmpresa(): Promise<{ agendamento: string }> {
  const empresa = await semearEmpresa(a, { nome: "Outra" });
  const servico = await semearServico(a, empresa);
  const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
  const agendamento = await semearAtendimento(a, { empresa, servico, profissional });
  return { agendamento };
}

describe("FS6 atendimentos do dia", () => {
  it("lista só os confirmados do dia da empresa, com o recebido e o selo de teste", async () => {
    const a1 = await semearAtendimento(a, c, { ini: "09:00", fim: "09:30", cliente: "Ana" });
    const a2 = await semearAtendimento(a, c, { ini: "10:00", fim: "10:30", cliente: "Bia" });
    const cancelado = await semearAtendimento(a, c, { ini: "11:00", fim: "11:30" });
    await marcarStatus(cancelado, "cancelado");
    await semearAtendimento(a, c, { dia: diaDeHoje(1), ini: "09:00", fim: "09:30" });
    const lista = await fin.atendimentosDoDia(quem);
    expect(lista.map((x) => x.agendamentoId)).toEqual([a1, a2]);
    expect(lista[0]).toMatchObject({
      clienteNome: "Ana",
      servicoNome: "Corte",
      profissionalNome: "Ju",
      precoCentavos: 5000,
      teste: false,
      recebido: null,
    });
    const r = await ok(fin.receberAtendimento(quem, { agendamentoId: a1, forma: "pix" }));
    let depois = await fin.atendimentosDoDia(quem);
    expect(depois[0]?.recebido).toEqual({
      lancamentoId: r.lancamentoId,
      centavos: 5000,
      forma: "pix",
    });
    expect(depois[1]?.recebido).toBeNull();
    await fin.desfazer(quem, r.lancamentoId);
    depois = await fin.atendimentosDoDia(quem);
    expect(depois[0]?.recebido).toBeNull();
  });

  it("outra empresa não vê nada", async () => {
    await semearAtendimento(a, c);
    const outra = await semearEmpresa(a);
    expect(await fin.atendimentosDoDia(donoDe(a, outra))).toEqual([]);
  });

  it("o dia pedido vale no calendário da empresa (23:30 de ontem não entra hoje)", async () => {
    const semana = Object.fromEntries(
      [0, 1, 2, 3, 4, 5, 6].map((d) => [d, [["00:00", "23:59"]] as const]),
    );
    const cc = await cenarioFinanceiro(a, { semana });
    const q = donoDe(a, cc.empresa);
    const ontem = await semearAtendimento(a, cc, {
      dia: diaDeHoje(-1),
      ini: "23:30",
      fim: "23:50",
    });
    const hoje = await semearAtendimento(a, cc, { ini: "00:10", fim: "00:30" });
    const dia = await fin.atendimentosDoDia(q);
    expect(dia.map((x) => x.agendamentoId)).toEqual([hoje]);
    const dOntem = await fin.atendimentosDoDia(q, diaDeHoje(-1));
    expect(dOntem.map((x) => x.agendamentoId)).toEqual([ontem]);
  });

  it("agendamento do simulador aparece com o selo teste", async () => {
    const w = await mundoSecretaria(a);
    const s = secretariaDe(a);
    const conversa = await abrirConversa(s, w.empresa, {
      canal: "simulador",
      telefone: telefoneTeste(8),
    });
    const dia = diaDeHoje(4);
    const ag = await marcarPelaSecretaria(s, w, conversa, dia, "10:00");
    const lista = await fin.atendimentosDoDia(donoDe(a, w.empresa), dia);
    expect(lista.map((x) => [x.agendamentoId, x.teste])).toEqual([[ag, true]]);
  });

  it("dia inválido explícito lança RangeError", async () => {
    await expect(fin.atendimentosDoDia(quem, "2026-13-40")).rejects.toThrow(RangeError);
  });
});

describe("FS7 contas fixas", () => {
  it("cria, edita, desativa e reativa, com auditoria", async () => {
    const r = await cad.criarContaFixa(quem, {
      nome: "Aluguel da sala",
      categoria: { padrao: "aluguel" },
      diaVencimento: 5,
      valorAproximadoCentavos: 150000,
    });
    expect(r.ok).toBe(true);
    const id = r.ok ? r.id : "";
    const lista = await cad.listarContasFixas(quem);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({
      id,
      nome: "Aluguel da sala",
      categoria: { chave: "aluguel", rotulo: "Aluguel" },
      diaVencimento: 5,
      valorAproximadoCentavos: 150000,
      ativa: true,
    });
    expect(lista[0]?.inicioMes).toBe(`${mesDe()}-01`);
    const e = await cad.editarContaFixa(quem, id, {
      nome: "Aluguel",
      categoria: { padrao: "aluguel" },
      diaVencimento: 10,
      valorAproximadoCentavos: null,
    });
    expect(e.ok).toBe(true);
    expect((await cad.ativarContaFixa(quem, id, false)).ok).toBe(true);
    expect((await cad.listarContasFixas(quem))[0]).toMatchObject({
      nome: "Aluguel",
      diaVencimento: 10,
      valorAproximadoCentavos: null,
      ativa: false,
    });
    expect((await cad.ativarContaFixa(quem, id, true)).ok).toBe(true);
    const aud = await auditoriaDe(a, c.empresa, "contas_fixas");
    expect(aud.map((x) => x.acao)).toEqual(["inserir", "alterar", "alterar", "alterar"]);
    expect(aud.every((x) => x.ator_id === a.ator)).toBe(true);
  });

  it("recusas: nome, dia, valor, categoria, repetido, inexistente", async () => {
    const base = {
      nome: "Luz",
      categoria: { padrao: "luz_agua_internet" as const },
      diaVencimento: 10,
    };
    expect(await cad.criarContaFixa(quem, { ...base, nome: "  " })).toEqual({
      ok: false,
      motivo: "nome",
    });
    expect(await cad.criarContaFixa(quem, { ...base, diaVencimento: 0 })).toEqual({
      ok: false,
      motivo: "dia",
    });
    expect(await cad.criarContaFixa(quem, { ...base, diaVencimento: 32 })).toEqual({
      ok: false,
      motivo: "dia",
    });
    expect(await cad.criarContaFixa(quem, { ...base, valorAproximadoCentavos: 0 })).toEqual({
      ok: false,
      motivo: "valor",
    });
    expect(
      await cad.criarContaFixa(quem, { ...base, categoria: { padrao: "atendimentos" } }),
    ).toEqual({ ok: false, motivo: "categoria" });
    expect((await cad.criarContaFixa(quem, base)).ok).toBe(true);
    expect(await cad.criarContaFixa(quem, { ...base, nome: " luz " })).toEqual({
      ok: false,
      motivo: "nome_repetido",
    });
    expect(await cad.editarContaFixa(quem, "00000000-0000-7000-8000-000000000000", base)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await cad.ativarContaFixa(quem, "nao-uuid", false)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });

  it("paga o mês: a categoria vem do molde e o valor real pode diferir do aproximado", async () => {
    const fx = await semearContaFixa(a, c.empresa, { valorAproximado: 150000 });
    const r = await ok(
      fin.pagarContaFixa(quem, {
        contaFixaId: fx,
        mes: mesDe(),
        valorCentavos: 163250,
        forma: "pix",
      }),
    );
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l).toMatchObject({
      id: r.lancamentoId,
      tipo: "saiu",
      valor_centavos: 163250,
      categoria_padrao: "aluguel",
      origem: "conta_fixa",
      conta_fixa_id: fx,
      referencia_mes: `${mesDe()}-01`,
      vez: 1,
    });
  });

  it("sem mês, paga o mês corrente da empresa", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    await ok(fin.pagarContaFixa(quem, { contaFixaId: fx, valorCentavos: 1000, forma: "pix" }));
    const [l] = await lancamentosDe(a, c.empresa);
    expect(l?.referencia_mes).toBe(`${mesDe()}-01`);
  });

  it("pagar o mesmo mês duas vezes: ja_pago; outro mês pode; desfazer reabre (vez 2)", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const p = { contaFixaId: fx, mes: mesDe(), valorCentavos: 1000, forma: "pix" as const };
    const r1 = await ok(fin.pagarContaFixa(quem, p));
    expect(await fin.pagarContaFixa(quem, p)).toEqual({ ok: false, motivo: "ja_pago" });
    expect((await fin.pagarContaFixa(quem, { ...p, mes: mesDe(-1) })).ok).toBe(true);
    await fin.desfazer(quem, r1.lancamentoId);
    const r2 = await ok(fin.pagarContaFixa(quem, p));
    const linhas = await lancamentosDe(a, c.empresa);
    expect(linhas.find((l) => l.id === r2.lancamentoId)?.vez).toBe(2);
  });

  it("recusas do pagamento: valor, forma, mês, inexistente", async () => {
    const fx = await semearContaFixa(a, c.empresa);
    const p = { contaFixaId: fx, valorCentavos: 1000, forma: "pix" as const };
    expect(await fin.pagarContaFixa(quem, { ...p, valorCentavos: 0 })).toEqual({
      ok: false,
      motivo: "valor",
    });
    expect(await fin.pagarContaFixa(quem, { ...p, forma: "x" as never })).toEqual({
      ok: false,
      motivo: "forma",
    });
    expect(await fin.pagarContaFixa(quem, { ...p, mes: "2026-13" })).toEqual({
      ok: false,
      motivo: "data",
    });
    expect(
      await fin.pagarContaFixa(quem, { ...p, contaFixaId: "00000000-0000-7000-8000-000000000000" }),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
  });
});

describe("FS8 contas avulsas", () => {
  const dados = (extra: Record<string, unknown> = {}) => ({
    descricao: "Conserto do ar",
    categoria: { padrao: "outras_saidas" as const },
    valorCentavos: 20000,
    vencimento: diaDeHoje(10),
    ...extra,
  });

  it("cria com a descrição cifrada e lista decifrada", async () => {
    const r = await cad.criarContaAvulsa(quem, dados());
    expect(r.ok).toBe(true);
    const rows = await comoDonoAtor(a.dono, c.empresa, a.ator, async (cx) => {
      const r = await cx.query<{ descricao: Buffer }>(
        "SELECT descricao FROM public.contas_avulsas WHERE empresa_id = $1",
        [c.empresa],
      );
      return r.rows;
    });
    expect(rows[0]?.descricao.toString("utf8")).not.toContain("Conserto");
    expect(
      decifradoDeTeste(c.empresa, "contas_avulsas.descricao", rows[0]?.descricao as Buffer),
    ).toBe("Conserto do ar");
    const lista = await cad.listarContasAvulsas(quem);
    expect(lista[0]).toMatchObject({
      descricao: "Conserto do ar",
      valorCentavos: 20000,
      situacao: "aberta",
      pagamento: null,
    });
  });

  it("recusas: descrição, categoria, valor, vencimento", async () => {
    expect(await cad.criarContaAvulsa(quem, dados({ descricao: " " }))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(await cad.criarContaAvulsa(quem, dados({ descricao: "x".repeat(121) }))).toEqual({
      ok: false,
      motivo: "descricao",
    });
    expect(
      await cad.criarContaAvulsa(quem, dados({ categoria: { padrao: "atendimentos" } })),
    ).toEqual({ ok: false, motivo: "categoria" });
    expect(await cad.criarContaAvulsa(quem, dados({ valorCentavos: 0 }))).toEqual({
      ok: false,
      motivo: "valor",
    });
    expect(await cad.criarContaAvulsa(quem, dados({ vencimento: "31/12" }))).toEqual({
      ok: false,
      motivo: "vencimento",
    });
  });

  it("paga, ja_pago, desfazer reabre; a situação acompanha", async () => {
    const id = await semearContaAvulsa(a, c.empresa);
    const r1 = await ok(fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" }));
    expect(await fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" })).toEqual({
      ok: false,
      motivo: "ja_pago",
    });
    let [conta] = await cad.listarContasAvulsas(quem);
    expect(conta?.situacao).toBe("paga");
    expect(conta?.pagamento).toMatchObject({ lancamentoId: r1.lancamentoId, centavos: 20000 });
    await fin.desfazer(quem, r1.lancamentoId);
    [conta] = await cad.listarContasAvulsas(quem);
    expect(conta?.situacao).toBe("aberta");
    expect(conta?.pagamento).toBeNull();
    const r2 = await ok(
      fin.pagarContaAvulsa(quem, { contaId: id, forma: "dinheiro", valorCentavos: 19000 }),
    );
    expect((await lancamentosDe(a, c.empresa)).find((l) => l.id === r2.lancamentoId)).toMatchObject(
      { vez: 2, valor_centavos: 19000, conta_avulsa_id: id },
    );
  });

  it("vencida e aberta é atrasada; filtro por situação", async () => {
    const atrasada = await semearContaAvulsa(a, c.empresa, { vencimento: diaDeHoje(-3) });
    await semearContaAvulsa(a, c.empresa, { vencimento: diaDeHoje(3) });
    const todas = await cad.listarContasAvulsas(quem);
    expect(todas.find((x) => x.id === atrasada)?.situacao).toBe("atrasada");
    expect(
      (await cad.listarContasAvulsas(quem, { situacao: "atrasada" })).map((x) => x.id),
    ).toEqual([atrasada]);
    expect((await cad.listarContasAvulsas(quem, { situacao: "aberta" })).length).toBe(1);
  });

  it("cancela, não paga conta cancelada, reabre", async () => {
    const id = await semearContaAvulsa(a, c.empresa);
    expect((await cad.cancelarContaAvulsa(quem, id, true)).ok).toBe(true);
    expect(await fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" })).toEqual({
      ok: false,
      motivo: "conta_cancelada",
    });
    expect((await cad.listarContasAvulsas(quem))[0]?.situacao).toBe("cancelada");
    expect(await cad.editarContaAvulsa(quem, id, dados())).toEqual({
      ok: false,
      motivo: "conta_cancelada",
    });
    expect((await cad.cancelarContaAvulsa(quem, id, false)).ok).toBe(true);
    expect((await fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" })).ok).toBe(true);
  });

  it("conta paga não se edita nem se cancela (conta_paga)", async () => {
    const id = await semearContaAvulsa(a, c.empresa);
    await ok(fin.pagarContaAvulsa(quem, { contaId: id, forma: "pix" }));
    expect(await cad.editarContaAvulsa(quem, id, dados())).toEqual({
      ok: false,
      motivo: "conta_paga",
    });
    expect(await cad.cancelarContaAvulsa(quem, id, true)).toEqual({
      ok: false,
      motivo: "conta_paga",
    });
  });

  it("edita a conta aberta", async () => {
    const id = await semearContaAvulsa(a, c.empresa);
    const e = await cad.editarContaAvulsa(
      quem,
      id,
      dados({ descricao: "Conserto da pia", valorCentavos: 31000 }),
    );
    expect(e.ok).toBe(true);
    const [conta] = await cad.listarContasAvulsas(quem);
    expect(conta).toMatchObject({ descricao: "Conserto da pia", valorCentavos: 31000 });
  });

  it("inexistente ou de outra empresa: nao_encontrado", async () => {
    const outra = await semearEmpresa(a);
    const alheia = await semearContaAvulsa(a, outra);
    expect(await fin.pagarContaAvulsa(quem, { contaId: alheia, forma: "pix" })).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await cad.cancelarContaAvulsa(quem, alheia, true)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await cad.editarContaAvulsa(quem, alheia, dados())).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
  });
});
