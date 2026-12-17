import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nomeDoMes } from "../src/web/financeiro-comum.ts";
import { formatarDia } from "../src/web/rotas/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  auditoriaDe,
  avisosDe,
  diaDeHoje,
  EMAIL_DONO_B,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  mesDe,
  obter,
  opcaoMarcada,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearAtendimento,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";

/**
 * Etapa 3e: "Tudo deste mês" (R12) e Desfazer (R13, R14). Banco real. O que se prova aqui:
 * a lista (ordem, desfeito riscado sem a linha de estorno, taxa sob a entrada, setas, escape),
 * a pergunta antes de desfazer, o desfazer com motivo, o toque duplo calmo, o CSRF e o isolamento.
 */

let f: AmbienteFinanceiroWeb;
beforeAll(async () => {
  f = await abrirAmbienteFinanceiroWeb();
});
afterAll(async () => {
  await fecharAmbienteFinanceiroWeb(f);
});
beforeEach(async () => {
  await recomecarFinanceiroWeb(f);
});

const MES = "/painel/financeiro/mes";
const DESFAZER = "/painel/financeiro/desfazer";
const ANO = Number(diaDeHoje().slice(0, 4));

/** Entrada de R$ 80,00 no Pix (data e anotação opcionais). Devolve o id. */
async function entrada(
  o: { data?: string; descricao?: string; valor?: number } = {},
): Promise<string> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "entrou",
    valorCentavos: o.valor ?? 8000,
    forma: "pix",
    categoria: { padrao: "outras_entradas" },
    ...(o.data === undefined ? {} : { data: o.data }),
    ...(o.descricao === undefined ? {} : { descricao: o.descricao }),
  });
  if (!r.ok) {
    throw new Error(`semear entrada falhou: ${r.motivo}`);
  }
  return r.lancamentoId;
}

async function saida(o: { data?: string; valor?: number } = {}): Promise<string> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "saiu",
    valorCentavos: o.valor ?? 3000,
    forma: "dinheiro",
    categoria: { padrao: "aluguel" },
    ...(o.data === undefined ? {} : { data: o.data }),
  });
  if (!r.ok) {
    throw new Error(`semear saída falhou: ${r.motivo}`);
  }
  return r.lancamentoId;
}

/** O pedaço de HTML da lista (`<ul class="pn-fin-lista">...</ul>`), para contar itens. */
function listaDe(corpo: string): string {
  return /<ul class="pn-fin-lista">([\s\S]*?)<\/ul>/.exec(corpo)?.[1] ?? "";
}

function itensDe(corpo: string): string[] {
  return listaDe(corpo).split("<li>").slice(1);
}

describe("R12: a lista do mês", () => {
  it("mostra do mais novo para o mais velho, com o dia, 'Entrou'/'Saiu', valor, forma e tipo", async () => {
    const mesAnt = mesDe(-1);
    await entrada({ data: `${mesAnt}-05`, valor: 1111 });
    await saida({ data: `${mesAnt}-20`, valor: 2222 });
    const s = await f.entrarComoDono();
    const r = await obter(s, `${MES}?mes=${mesAnt}`);
    expect(r.statusCode).toBe(200);
    const itens = itensDe(r.body);
    expect(itens).toHaveLength(2);
    expect(textoVisivel(itens[0] ?? "")).toContain("20/");
    expect(textoVisivel(itens[0] ?? "")).toContain("Saiu");
    expect(textoVisivel(itens[0] ?? "")).toContain("R$ 22,22");
    expect(textoVisivel(itens[0] ?? "")).toContain("Dinheiro");
    expect(textoVisivel(itens[0] ?? "")).toContain("Aluguel");
    expect(textoVisivel(itens[1] ?? "")).toContain("05/");
    expect(textoVisivel(itens[1] ?? "")).toContain("Entrou");
    expect(textoVisivel(itens[1] ?? "")).toContain("R$ 11,11");
    expect(textoVisivel(itens[1] ?? "")).toContain("Pix");
  });

  it("mês sem movimento: 'Nada neste mês.'", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("Nada neste mês.");
    expect(itensDe(r.body)).toHaveLength(0);
  });

  it("o movimento de hoje aparece no mês atual, com o link Desfazer", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    expect(r.body).toContain(`/painel/financeiro/desfazer/${id}?mes=${mesDe()}`);
    expect(textoVisivel(r.body)).toContain("Desfazer");
  });

  it("desfeito aparece riscado, com 'desfeito em dd/mm' e o motivo; a linha de estorno não vira item", async () => {
    const id = await entrada({ valor: 8000 });
    await entrada({ valor: 1234 });
    const d = await f.fin.desfazer(f.quem(), id, "Valor errado");
    expect(d.ok).toBe(true);
    // No banco são 3 linhas (a entrada, a outra e o desfazer); na tela, 2 itens.
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(3);
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    const itens = itensDe(r.body);
    expect(itens).toHaveLength(2);
    const desfeito = itens.find((i) => i.includes("<s>"));
    expect(desfeito).toBeDefined();
    expect(desfeito).toContain("<s>");
    const texto = textoVisivel(desfeito ?? "");
    expect(texto).toContain("R$ 80,00");
    expect(texto).toContain(`Desfeito em ${formatarDia(diaDeHoje()).slice(0, 5)}`);
    expect(texto).toContain("Motivo: Valor errado");
    // Só o item normal tem o link Desfazer; o riscado não.
    expect(desfeito).not.toContain(`${DESFAZER}/`);
    expect(r.body.match(new RegExp(`${DESFAZER}/`, "g"))).toHaveLength(1);
  });

  it("desfeito sem motivo: só 'Desfeito em dd/mm.'", async () => {
    const id = await entrada();
    await f.fin.desfazer(f.quem(), id);
    const s = await f.entrarComoDono();
    const texto = textoVisivel((await obter(s, MES)).body);
    expect(texto).toContain(`Desfeito em ${formatarDia(diaDeHoje()).slice(0, 5)}.`);
    expect(texto).not.toContain("Motivo:");
  });

  it("a taxa da maquininha fica sob a entrada, sem link Desfazer próprio", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    const r0 = await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    expect(r0.ok && r0.taxa !== null).toBe(true);
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    const itens = itensDe(r.body);
    expect(itens).toHaveLength(1);
    expect(textoVisivel(itens[0] ?? "")).toContain("A maquininha ficou com R$ 4,99");
    // Há duas linhas da entrada no banco, mas um só link Desfazer: o da entrada.
    expect(r.body.match(new RegExp(`${DESFAZER}/`, "g"))).toHaveLength(1);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(2);
    const idTaxa = linhas.find((l) => l.origem === "taxa_cartao")?.id ?? "";
    expect(r.body).not.toContain(idTaxa);
  });

  it("taxa desfeita junto com a entrada fica riscada sob ela", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    const r0 = await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_debito",
      categoria: { padrao: "atendimentos" },
    });
    if (!r0.ok) {
      throw new Error("semear");
    }
    await f.fin.desfazer(f.quem(), r0.lancamentoId);
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    const itens = itensDe(r.body);
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatch(/pn-fin-taxa pn-fin-desfeito"><s>A maquininha ficou com/);
  });

  it("o atendimento recebido aparece com a origem em palavras", async () => {
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: diaDeHoje(-1) });
    const a = await f.fin.receberAtendimento(f.quem(), { agendamentoId: ag, forma: "pix" });
    expect(a.ok).toBe(true);
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, MES)).body)).toContain("Recebido do atendimento");
  });

  it("setas: o mês atual não tem 'próximo'; tem o anterior, e o anterior leva de volta", async () => {
    const s = await f.entrarComoDono();
    const atual = (await obter(s, MES)).body;
    expect(atual).toContain(`href="${MES}?mes=${mesDe(-1)}"`);
    expect(atual).not.toContain(`mes=${mesDe(1)}`);
    expect(textoVisivel(atual)).toContain(`← ${nomeDoMes(mesDe(-1), ANO)}`);
    const anterior = (await obter(s, `${MES}?mes=${mesDe(-1)}`)).body;
    expect(anterior).toContain(`href="${MES}?mes=${mesDe(0)}"`);
    expect(textoVisivel(anterior)).toContain(`${nomeDoMes(mesDe(0), ANO)} →`);
  });

  it("mês futuro ou inválido: 303 para a lista sem mês", async () => {
    const s = await f.entrarComoDono();
    for (const ruim of [mesDe(1), "2099-01", "lixo", "2026-13", "2026-1"]) {
      const r = await obter(s, `${MES}?mes=${encodeURIComponent(ruim)}`);
      expect(r.statusCode, ruim).toBe(303);
      expect(r.headers.location, ruim).toBe(MES);
    }
  });

  it("uma anotação com <script> sai escapada, nunca como código", async () => {
    await entrada({ descricao: '<script>alert("x")</script><b>oi</b>' });
    const s = await f.entrarComoDono();
    const r = await obter(s, MES);
    expect(r.body).not.toContain("<script>alert");
    expect(r.body).not.toContain("<b>oi</b>");
    expect(r.body).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(textoVisivel(r.body)).toContain('Anotação: <script>alert("x")</script><b>oi</b>');
    // A página não ganha nenhum script nem style inline.
    expect(r.body).not.toMatch(/<script/i);
    expect(r.body).not.toContain('style="');
  });

  it("um aviso do ?ok= só aparece para chave conhecida", async () => {
    const s = await f.entrarComoDono();
    const ok = avisosDe((await obter(s, `${MES}?ok=desfeito`)).body);
    expect(ok.map((a) => a.classe)).toEqual(["ok"]);
    expect(ok[0]?.texto).toBe("Pronto. O movimento foi desfeito.");
    expect(avisosDe((await obter(s, `${MES}?ok=<script>`)).body)).toHaveLength(0);
  });

  it("outra empresa não aparece: o dono de B não vê o movimento de A", async () => {
    await entrada({ descricao: "segredo da empresa A" });
    const b = await f.entrarComoDono(EMAIL_DONO_B);
    const r = await obter(b, MES);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("Nada neste mês.");
    expect(r.body).not.toContain("segredo da empresa A");
  });

  it("o administrador atuando na empresa vê a lista", async () => {
    await entrada({ descricao: "visto pelo admin" });
    const { s } = await f.entrarComoAdmin();
    const r = await obter(s, MES);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("visto pelo admin");
  });

  it("o funcionário recebe 404", async () => {
    const s = await f.entrarComoFuncionario();
    expect((await obter(s, MES)).statusCode).toBe(404);
    expect(
      (await obter(s, `${DESFAZER}/${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}`)).statusCode,
    ).toBe(404);
  });
});

describe("R13: a pergunta antes de desfazer", () => {
  it("pergunta com o valor, a forma e o dia, e oferece os motivos (sem 'Cliente não pagou' em saída)", async () => {
    const id = await entrada({ valor: 8000 });
    const idSaida = await saida({ valor: 3000 });
    const s = await f.entrarComoDono();
    const r = await obter(s, `${DESFAZER}/${id}?mes=${mesDe()}`);
    expect(r.statusCode).toBe(200);
    const hoje = formatarDia(diaDeHoje()).slice(0, 5);
    const texto = textoVisivel(r.body);
    expect(texto).toContain(`Desfazer a entrada de R$ 80,00 no Pix de ${hoje}?`);
    expect(texto).toContain("Sim, desfazer");
    expect(texto).toContain("Não, voltar");
    expect(texto).toContain("Lancei errado");
    expect(texto).toContain("Valor errado");
    expect(texto).toContain("Cliente não pagou");
    expect(opcaoMarcada(r.body, "motivo")).toBeNull();
    expect(valorDoCampo(r.body, "mes")).toBe(mesDe());
    expect(valorDoCampo(r.body, "_csrf")).not.toBeNull();
    expect(r.body).toContain(`action="${DESFAZER}/${id}"`);
    expect(r.body).toContain(`href="${MES}?mes=${mesDe()}"`);

    const rs = await obter(s, `${DESFAZER}/${idSaida}?mes=${mesDe()}`);
    const ts = textoVisivel(rs.body);
    expect(ts).toContain(`Desfazer a saída de R$ 30,00 no dinheiro de ${hoje}?`);
    expect(ts).toContain("Lancei errado");
    expect(ts).not.toContain("Cliente não pagou");
  });

  it("avisa da taxa da maquininha que será desfeita junto", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    const r0 = await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    if (!r0.ok) {
      throw new Error("semear");
    }
    const s = await f.entrarComoDono();
    const r = await obter(s, `${DESFAZER}/${r0.lancamentoId}?mes=${mesDe()}`);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("no cartão de crédito de");
    expect(texto).toContain("A taxa da maquininha (R$ 4,99) também será desfeita.");
  });

  it("'Isso muda o resultado de ...' só para movimento de outro mês", async () => {
    const mesAnt = mesDe(-1);
    const antigo = await entrada({ data: `${mesAnt}-10` });
    const novo = await entrada();
    const s = await f.entrarComoDono();
    const a = textoVisivel((await obter(s, `${DESFAZER}/${antigo}?mes=${mesAnt}`)).body);
    expect(a).toContain(`Isso muda o resultado de ${nomeDoMes(mesAnt, ANO)}.`);
    const b = textoVisivel((await obter(s, `${DESFAZER}/${novo}?mes=${mesDe()}`)).body);
    expect(b).not.toContain("Isso muda o resultado");
  });

  it("sem ?mes=, procura no mês atual", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    expect((await obter(s, `${DESFAZER}/${id}`)).statusCode).toBe(200);
  });

  it("já desfeito: 303 para a lista com 'ja_desfeito'", async () => {
    const id = await entrada();
    await f.fin.desfazer(f.quem(), id);
    const s = await f.entrarComoDono();
    const r = await obter(s, `${DESFAZER}/${id}?mes=${mesDe()}`);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=ja_desfeito`);
  });

  it("id que não é UUID, que não existe, de outra empresa, da taxa ou do estorno: 404 'Movimento não encontrado'", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    const r0 = await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    if (!r0.ok) {
      throw new Error("semear");
    }
    const outra = await f.fin.lancar(f.quemB(), {
      tipo: "entrou",
      valorCentavos: 500,
      forma: "pix",
      categoria: { padrao: "outras_entradas" },
    });
    if (!outra.ok) {
      throw new Error("semear B");
    }
    const desfeito = await entrada();
    await f.fin.desfazer(f.quem(), desfeito);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    const idTaxa = linhas.find((l) => l.origem === "taxa_cartao")?.id ?? "";
    const idEstorno = linhas.find((l) => l.estorno_de === desfeito)?.id ?? "";
    expect(idTaxa).not.toBe("");
    expect(idEstorno).not.toBe("");
    const s = await f.entrarComoDono();
    for (const id of [
      "nao-e-uuid",
      "11111111-1111-4111-8111-111111111111",
      outra.lancamentoId,
      idTaxa,
      idEstorno,
    ]) {
      const r = await obter(s, `${DESFAZER}/${id}?mes=${mesDe()}`);
      expect(r.statusCode, id).toBe(404);
      expect(textoVisivel(r.body), id).toContain("Movimento não encontrado");
    }
  });
});

describe("R14: desfazer", () => {
  it("grava o desfazer com o rótulo do motivo e volta para a lista com o aviso (PRG)", async () => {
    const id = await entrada({ valor: 8000 });
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe(), motivo: "valor_errado" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=desfeito`);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(2);
    // O motivo é lido de volta pelo serviço (decifrado).
    const lidas = await f.fin.lancamentosDoMes(f.quem());
    const estorno = lidas.find((l) => l.estado === "desfazer");
    expect(estorno?.descricao).toBe("Valor errado");
    expect(lidas.find((l) => l.id === id)?.estado).toBe("desfeito");
    // A página de destino mostra o aviso verde e o item riscado.
    const seguinte = await obter(s, r.headers.location as string);
    expect(avisosDe(seguinte.body)[0]).toEqual({
      classe: "ok",
      texto: "Pronto. O movimento foi desfeito.",
    });
    expect(seguinte.body).toContain("<s>");
  });

  it("sem motivo, motivo desconhecido e 'Cliente não pagou' em saída desfazem sem motivo", async () => {
    const a = await entrada();
    const b = await entrada();
    const c = await saida();
    const s = await f.entrarComoDono();
    for (const [id, campos] of [
      [a, { mes: mesDe() }],
      [b, { mes: mesDe(), motivo: "inventado" }],
      [c, { mes: mesDe(), motivo: "cliente_nao_pagou" }],
    ] as const) {
      const r = await postarLogado(s, `${DESFAZER}/${id}`, campos);
      expect(r.statusCode).toBe(303);
    }
    const lidas = await f.fin.lancamentosDoMes(f.quem());
    const estornos = lidas.filter((l) => l.estado === "desfazer");
    expect(estornos).toHaveLength(3);
    expect(estornos.every((e) => e.descricao === null)).toBe(true);
  });

  it("'Cliente não pagou' vale em entrada", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe(), motivo: "cliente_nao_pagou" });
    const lidas = await f.fin.lancamentosDoMes(f.quem());
    expect(lidas.find((l) => l.estado === "desfazer")?.descricao).toBe("Cliente não pagou");
  });

  it("desfazer a entrada com taxa desfaz a taxa junto", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    const r0 = await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    if (!r0.ok) {
      throw new Error("semear");
    }
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${r0.lancamentoId}`, { mes: mesDe() });
    expect(r.statusCode).toBe(303);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(4);
    const balanco = await f.fin.balancoDoMes(f.quem());
    expect(balanco.entrouCentavos).toBe(0);
    expect(balanco.saiuCentavos).toBe(0);
  });

  it("desfazer um movimento de outro mês volta para aquele mês", async () => {
    const mesAnt = mesDe(-1);
    const id = await entrada({ data: `${mesAnt}-10` });
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesAnt });
    expect(r.headers.location).toBe(`${MES}?mes=${mesAnt}&ok=desfeito`);
  });

  it("toque duplo: o segundo POST não grava nada e volta com aviso calmo, nunca vermelho", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    const primeiro = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe() });
    expect(primeiro.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=desfeito`);
    const segundo = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe() });
    expect(segundo.statusCode).toBe(303);
    expect(segundo.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=ja_desfeito`);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(2);
    const pagina = await obter(s, segundo.headers.location as string);
    expect(avisosDe(pagina.body)).toEqual([{ classe: "ok", texto: "Isso já foi desfeito." }]);
  });

  it("toques simultâneos: grava uma vez só, e todos respondem 303 calmos", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    const respostas = await Promise.all(
      Array.from({ length: 6 }, () => postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe() })),
    );
    for (const r of respostas) {
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toMatch(/ok=(desfeito|ja_desfeito)$/);
    }
    expect(
      respostas.filter((r) => String(r.headers.location).endsWith("ok=desfeito")),
    ).toHaveLength(1);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(2);
  });

  it("POST direto no id da taxa: 409 com a mensagem, sem gravar", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 499, creditoBp: 499 });
    await f.fin.lancar(f.quem(), {
      tipo: "entrou",
      valorCentavos: 10000,
      forma: "cartao_credito",
      categoria: { padrao: "atendimentos" },
    });
    const idTaxa =
      (await lancamentosDe(f.w.db, f.empresaA())).find((l) => l.origem === "taxa_cartao")?.id ?? "";
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${idTaxa}`, { mes: mesDe() });
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain("A taxa da maquininha é desfeita junto com a entrada.");
    expect(avisosDe(r.body)[0]?.classe).toBe("erro");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(2);
  });

  it("POST no id do desfazer (o estorno): 409 e nada novo", async () => {
    const id = await entrada();
    await f.fin.desfazer(f.quem(), id);
    const idEstorno =
      (await lancamentosDe(f.w.db, f.empresaA())).find((l) => l.estorno_de === id)?.id ?? "";
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${idEstorno}`, { mes: mesDe() });
    expect(r.statusCode).toBe(409);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(2);
  });

  it("id de outra empresa, inexistente ou inválido: 404 e nada gravado", async () => {
    const outra = await f.fin.lancar(f.quemB(), {
      tipo: "entrou",
      valorCentavos: 500,
      forma: "pix",
      categoria: { padrao: "outras_entradas" },
    });
    if (!outra.ok) {
      throw new Error("semear B");
    }
    const s = await f.entrarComoDono();
    for (const id of [outra.lancamentoId, "22222222-2222-4222-8222-222222222222", "x"]) {
      const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe() });
      expect(r.statusCode, id).toBe(404);
    }
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(1);
  });

  it("sem _csrf: 403 e nada gravado", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    await obter(s, MES);
    const r = await postarForm(s, `${DESFAZER}/${id}`, { mes: mesDe() });
    expect(r.statusCode).toBe(403);
    const falso = await postarForm(s, `${DESFAZER}/${id}`, { mes: mesDe(), _csrf: "falso" });
    expect(falso.statusCode).toBe(403);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("o funcionário recebe 404 no POST e nada é gravado", async () => {
    const id = await entrada();
    const s = await f.entrarComoFuncionario();
    const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe() });
    expect(r.statusCode).toBe(404);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("o administrador atuando desfaz, e quem desfez é ele (autor do desfazer e auditoria)", async () => {
    const id = await entrada();
    const { s, contaId } = await f.entrarComoAdmin();
    const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: mesDe(), motivo: "lancei_errado" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=desfeito`);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(2);
    expect(linhas.find((l) => l.estorno_de === id)?.autor_id).toBe(contaId);
    const auditoria = await auditoriaDe(f.w.db, f.empresaA(), "lancamentos");
    expect(auditoria.at(-1)?.ator_id).toBe(contaId);
  });

  it("mês inválido no corpo cai no mês atual", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, `${DESFAZER}/${id}`, { mes: "lixo" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${MES}?mes=${mesDe()}&ok=desfeito`);
  });

  it("nenhuma tela do desfazer mostra código interno nem script", async () => {
    const id = await entrada();
    const s = await f.entrarComoDono();
    const pergunta = (await obter(s, `${DESFAZER}/${id}?mes=${mesDe()}`)).body;
    const lista = (await obter(s, MES)).body;
    for (const corpo of [pergunta, lista]) {
      expect(corpo).not.toMatch(/<script/i);
      expect(corpo).not.toContain('style="');
      expect(textoVisivel(corpo)).not.toMatch(
        /ja_desfeito|sem_acesso|erro_interno|desfaca_a_entrada/,
      );
    }
  });
});
