import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prepararCifra } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  EMAIL_DONO_B,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  mesDe,
  obter,
  palavraProibidaEm,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearCategoria,
  semearContaFixa,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";

/**
 * Fatia 2.5b-2, etapa 3: tipos de entrada e de gasto (A8 a A11) e a taxa da maquininha (A12).
 * Banco real: criar, renomear, parar, nome reservado e repetido, taxa em pontos-base, conferência
 * do cartão com a taxa nova e o passado intacto.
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

const A = "/painel/financeiro/ajustes";
const TIPOS = `${A}/tipos`;
const NOVO = `${TIPOS}/novo`;
const TAXA = `${A}/taxa`;
const TIPO = (id: string) => `${TIPOS}/${id}`;
const UUID_QUALQUER = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";

const tipos = () => f.cad.listarCategorias(f.quem());

function semDefeitos(corpo: string): void {
  expect(corpo).not.toContain("<script");
  expect(corpo).not.toContain('style="');
  expect(palavraProibidaEm(textoVisivel(corpo))).toBeNull();
}

function local(r: { headers: Record<string, unknown> }): string {
  return String(r.headers.location);
}

describe("A8 lista de tipos", () => {
  it("duas listas; prontos com cadeado e sem botão; o formulário de criar", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, TIPOS);
    expect(r.statusCode).toBe(200);
    const t = textoVisivel(r.body);
    expect(t).toContain("Tipos de entrada");
    expect(t).toContain("Tipos de gasto");
    for (const pronto of [
      "Atendimentos",
      "Venda de produtos",
      "Aluguel",
      "Taxa do cartão",
      "Retirada do dono",
    ]) {
      expect(t).toContain(pronto);
    }
    expect(r.body).toContain("pn-fin-cadeado");
    expect(t).toContain("pronto, não muda");
    expect(r.body).not.toContain("Mudar nome");
    expect(t).toContain("Criar um tipo");
    expect(r.body).toContain(`action="${NOVO}"`);
    expect(r.body).toContain('name="_csrf"');
    semDefeitos(r.body);
  });

  it("os do dono vêm com 'Mudar nome' e 'Parar de usar'; parados com 'Voltar a usar'", async () => {
    const a = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café da equipe" });
    const b = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "entrou",
      nome: "Venda de bolo",
      ativa: false,
    });
    const s = await f.entrarComoDono();
    const r = await obter(s, TIPOS);
    const t = textoVisivel(r.body);
    expect(t).toContain("Café da equipe");
    expect(t).toContain("Parar de usar");
    expect(t).toContain("Venda de bolo");
    expect(t).toContain("Voltar a usar");
    expect(t.match(/Mudar nome/g)).toHaveLength(2);
    expect(r.body).toContain(`href="${TIPO(a)}"`);
    expect(r.body).toContain(`action="${TIPO(b)}/ativa"`);
  });

  it("mostra 'usado pela conta fixa' quando uma conta fixa ativa usa o tipo", async () => {
    const s = await f.entrarComoDono();
    await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café da equipe" });
    const [tipo] = await tipos();
    await f.cad.criarContaFixa(f.quem(), {
      nome: "Cafeteira",
      categoria: { id: tipo?.id ?? "" },
      diaVencimento: 3,
    });
    const t = textoVisivel((await obter(s, TIPOS)).body);
    expect(t).toContain("Usado pela conta fixa Cafeteira.");
  });

  it("não mostra tipos de outra empresa", async () => {
    await semearCategoria(f.w.db, f.empresaB(), { tipo: "saiu", nome: "Peça da oficina" });
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, TIPOS)).body)).not.toContain("Peça da oficina");
  });
});

describe("A9 criar tipo", () => {
  it("cria tipo de entrada e de gasto e os vê nas escolhas de Entrou e de Saiu", async () => {
    const s = await f.entrarComoDono();
    const a = await postarLogado(s, NOVO, { nome: "Venda de bolo", tipo: "entrou" });
    expect(a.statusCode).toBe(303);
    expect(local(a)).toBe(`${TIPOS}?ok=tipo_criado`);
    await postarLogado(s, NOVO, { nome: "Café da equipe", tipo: "saiu" });
    const lista = await tipos();
    expect(lista.map((c) => [c.nome, c.tipo, c.ativa])).toEqual(
      expect.arrayContaining([
        ["Venda de bolo", "entrou", true],
        ["Café da equipe", "saiu", true],
      ]),
    );
    const entrou = textoVisivel((await obter(s, "/painel/financeiro/entrou")).body);
    const saiu = textoVisivel((await obter(s, "/painel/financeiro/saiu")).body);
    expect(entrou).toContain("Venda de bolo");
    expect(entrou).not.toContain("Café da equipe");
    expect(saiu).toContain("Café da equipe");
    expect(saiu).not.toContain("Venda de bolo");
    expect(avisosDe((await obter(s, local(a))).body)[0]?.texto).toBe("Pronto. O tipo foi criado.");
  });

  it("recusas: nome vazio, nome pronto, nome repetido e tipo ausente, com a frase e o status certos", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, NOVO, { nome: "Café da equipe", tipo: "saiu" });
    const casos: [Record<string, string>, number, string][] = [
      [{ nome: "", tipo: "saiu" }, 400, "Escreva o nome do tipo"],
      [{ nome: "Aluguel", tipo: "saiu" }, 400, "Esse nome já é de um tipo pronto. Escolha outro."],
      [
        { nome: "café da equipe", tipo: "saiu" },
        409,
        "Se você tocou duas vezes, ele já foi guardado.",
      ],
      [{ nome: "Outro", tipo: "" }, 400, "Escolha se é um tipo de entrada ou um tipo de gasto."],
      [
        { nome: "Outro", tipo: "entrada" },
        400,
        "Escolha se é um tipo de entrada ou um tipo de gasto.",
      ],
    ];
    for (const [corpo, status, frase] of casos) {
      const r = await postarLogado(s, NOVO, corpo);
      expect(r.statusCode, JSON.stringify(corpo)).toBe(status);
      expect(textoVisivel(r.body)).toContain(frase);
      expect(r.body).toContain("pn-erro-campo");
      semDefeitos(r.body);
    }
    expect(await tipos()).toHaveLength(1);
  });

  it("o nome digitado volta no campo quando há erro", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, NOVO, { nome: "Aluguel", tipo: "saiu" });
    expect(valorDoCampo(r.body, "nome")).toBe("Aluguel");
  });

  it("nome com HTML sai escapado", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, NOVO, { nome: "<b>Bolo</b>", tipo: "entrou" });
    const r = await obter(s, TIPOS);
    expect(r.body).not.toContain("<b>Bolo</b>");
    expect(r.body).toContain("&lt;b&gt;Bolo&lt;/b&gt;");
  });
});

describe("A10 mudar o nome", () => {
  it("GET traz o nome e o aviso do passado; POST muda e volta com PRG", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Cafe" });
    const s = await f.entrarComoDono();
    const g = await obter(s, TIPO(id));
    expect(g.statusCode).toBe(200);
    expect(valorDoCampo(g.body, "nome")).toBe("Cafe");
    expect(textoVisivel(g.body)).toContain("O nome novo aparece também nos meses passados.");
    semDefeitos(g.body);
    const r = await postarLogado(s, TIPO(id), { nome: "Café da equipe" });
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${TIPOS}?ok=tipo_mudado`);
    expect((await tipos())[0]?.nome).toBe("Café da equipe");
  });

  it("renomear muda o nome também na lista do mês passado", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Cafe" });
    await f.fin.lancar(f.quem(), {
      tipo: "saiu",
      valorCentavos: 5000,
      forma: "pix",
      categoria: { id },
      data: `${mesDe(-1)}-10`,
      pedido: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d01",
    });
    const s = await f.entrarComoDono();
    expect(
      textoVisivel((await obter(s, `/painel/financeiro/mes?mes=${mesDe(-1)}`)).body),
    ).toContain("Cafe");
    await postarLogado(s, TIPO(id), { nome: "Café novo" });
    const depois = textoVisivel((await obter(s, `/painel/financeiro/mes?mes=${mesDe(-1)}`)).body);
    expect(depois).toContain("Café novo");
  });

  it("nome vazio, de tipo pronto ou repetido: frase certa, status certo, nada muda", async () => {
    const a = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Um" });
    await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Dois" });
    const s = await f.entrarComoDono();
    for (const [nome, status, frase] of [
      ["", 400, "Escreva o nome do tipo"],
      ["Aluguel", 400, "Esse nome já é de um tipo pronto."],
      ["dois", 409, "Já existe um tipo com esse nome."],
    ] as const) {
      const r = await postarLogado(s, TIPO(a), { nome });
      expect(r.statusCode, nome).toBe(status);
      expect(textoVisivel(r.body)).toContain(frase);
      expect(valorDoCampo(r.body, "nome")).toBe(nome);
    }
    expect((await tipos()).find((c) => c.id === a)?.nome).toBe("Um");
  });

  it("id inválido, desconhecido ou de outra empresa: 404 'Tipo não encontrado'", async () => {
    await prepararCifra(f.empresaB());
    const deB = await semearCategoria(f.w.db, f.empresaB(), { tipo: "saiu", nome: "Da oficina" });
    const s = await f.entrarComoDono();
    for (const id of ["nao-e-uuid", UUID_QUALQUER, deB]) {
      for (const r of [
        await obter(s, TIPO(id)),
        await postarLogado(s, TIPO(id), { nome: "X" }),
        await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "nao" }),
      ]) {
        expect(r.statusCode).toBe(404);
        expect(textoVisivel(r.body)).toContain("Tipo não encontrado");
      }
    }
    expect((await f.cad.listarCategorias(f.quemB()))[0]?.ativa).toBe(true);
  });
});

describe("A11 parar de usar e voltar a usar", () => {
  it("parar some das escolhas e continua no histórico; o aviso traz 'Voltar a usar'", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "saiu",
      nome: "Café da equipe",
    });
    await f.fin.lancar(f.quem(), {
      tipo: "saiu",
      valorCentavos: 5000,
      forma: "pix",
      categoria: { id },
      pedido: "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d02",
    });
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel/financeiro/saiu")).body)).toContain(
      "Café da equipe",
    );
    const r = await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "nao" });
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${TIPOS}?tipo=${id}&ok=tipo_parado`);
    expect(textoVisivel((await obter(s, "/painel/financeiro/saiu")).body)).not.toContain(
      "Café da equipe",
    );
    expect(textoVisivel((await obter(s, "/painel/financeiro/mes")).body)).toContain(
      "Café da equipe",
    );
    const aviso = textoVisivel((await obter(s, local(r))).body);
    expect(aviso).toContain("Pronto. Esse tipo não aparece mais nas escolhas. Voltar a usar");
    const volta = await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "sim" });
    expect(local(volta)).toBe(`${TIPOS}?ok=tipo_ativo`);
    expect(textoVisivel((await obter(s, "/painel/financeiro/saiu")).body)).toContain(
      "Café da equipe",
    );
  });

  it("'tipo_parado' com tipo ativo ou de outra empresa não mostra 'Voltar a usar'", async () => {
    const ativo = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café" });
    const deOutra = await semearCategoria(f.w.db, f.empresaB(), {
      tipo: "saiu",
      nome: "Peça",
      ativa: false,
    });
    const s = await f.entrarComoDono();
    for (const id of [ativo, deOutra]) {
      const r = await obter(s, `${TIPOS}?tipo=${id}&ok=tipo_parado`);
      const avisos = avisosDe(r.body);
      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.texto).toBe("Pronto. Esse tipo não aparece mais nas escolhas.");
    }
  });

  it("parar duas vezes é igual a uma; valor inválido só volta à lista", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "entrou",
      nome: "Venda de bolo",
    });
    const s = await f.entrarComoDono();
    await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "nao" });
    expect((await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "nao" })).statusCode).toBe(303);
    expect((await tipos())[0]?.ativa).toBe(false);
    expect(local(await postarLogado(s, `${TIPO(id)}/ativa`, { ativa: "x" }))).toBe(TIPOS);
  });
});

describe("A12 taxa da maquininha", () => {
  const campos = (debito: string, credito: string) => ({ debito, credito });

  it("GET mostra as taxas atuais com a ajuda e o aviso do passado", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: null });
    const s = await f.entrarComoDono();
    const r = await obter(s, TAXA);
    expect(r.statusCode).toBe(200);
    expect(valorDoCampo(r.body, "debito")).toBe("1,99");
    expect(valorDoCampo(r.body, "credito")).toBe("");
    const t = textoVisivel(r.body);
    expect(t).toContain("Cartão de débito (%)");
    expect(t).toContain("Cartão de crédito (%)");
    expect(t).toContain("Exemplo: 1,99. Em branco, nada é descontado.");
    expect(t).toContain("Mudar a taxa não muda o que já foi guardado.");
    expect(r.body).toContain('inputmode="decimal"');
    semDefeitos(r.body);
  });

  it("'1,99' vira 199, '3,5 %' vira 350 e em branco vira nada", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, TAXA, campos("1,99", "3,5 %"));
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${A}?ok=taxa_salva`);
    expect(await f.cad.lerTaxas(f.quem())).toEqual({ debitoBp: 199, creditoBp: 350 });
    await postarLogado(s, TAXA, campos("", "0"));
    expect(await f.cad.lerTaxas(f.quem())).toEqual({ debitoBp: null, creditoBp: 0 });
  });

  it("'20,01', '-1' e 'abc': frase clara, 400, valores repopulados e nada salvo", async () => {
    const antes = await f.cad.lerTaxas(f.quem());
    const s = await f.entrarComoDono();
    for (const [texto, frase] of [
      ["20,01", "A taxa é alta demais. O máximo é 20 %."],
      ["-1", "A taxa não pode ser negativa."],
      ["abc", "Escreva a taxa com vírgula, por exemplo 1,99."],
    ] as const) {
      const r = await postarLogado(s, TAXA, campos("1,50", texto));
      expect(r.statusCode, texto).toBe(400);
      expect(textoVisivel(r.body)).toContain(frase);
      expect(valorDoCampo(r.body, "credito")).toBe(texto);
      expect(valorDoCampo(r.body, "debito")).toBe("1,50");
      semDefeitos(r.body);
    }
    expect(await f.cad.lerTaxas(f.quem())).toEqual(antes);
  });

  it("salvar a mesma taxa avisa 'Nada mudou'", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, TAXA, campos("1,99", "4,99"));
    const r = await postarLogado(s, TAXA, campos("1,99", "4,99"));
    expect(local(r)).toBe(`${A}?ok=taxa_igual`);
    expect(avisosDe((await obter(s, local(r))).body)[0]?.texto).toBe(
      "Nada mudou: a taxa já era essa.",
    );
  });

  it("depois de salvar, 'Entrou' no cartão mostra a conferência com a taxa nova", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, TAXA, campos("2,00", "5,50"));
    const pedido = valorDoCampo((await obter(s, "/painel/financeiro/entrou")).body, "pedido") ?? "";
    const r = await postarLogado(s, "/painel/financeiro/entrou", {
      valor: "100,00",
      forma: "cartao_credito",
      categoria: "p:atendimentos",
      pedido,
    });
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("A maquininha fica com R$ 5,50.");
    expect(textoVisivel(r.body)).toContain("Para você, entra R$ 94,50.");
  });

  it("taxa '20,00' é aceita e vira 2000", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, TAXA, campos("20,00", "20,00"));
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${A}?ok=taxa_salva`);
    expect(await f.cad.lerTaxas(f.quem())).toEqual({ debitoBp: 2000, creditoBp: 2000 });
  });

  it("depois de trocar a taxa, a venda real no cartão grava a taxa nova e o valor certo", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, TAXA, campos("2,00", "5,50"));
    const pedido = valorDoCampo((await obter(s, "/painel/financeiro/entrou")).body, "pedido") ?? "";
    const base = { valor: "100,00", forma: "cartao_credito", categoria: "p:atendimentos", pedido };
    const conferir = await postarLogado(s, "/painel/financeiro/entrou", base);
    await postarLogado(s, "/painel/financeiro/entrou", {
      ...base,
      data: valorDoCampo(conferir.body, "data") ?? "",
      anotacao: valorDoCampo(conferir.body, "anotacao") ?? "",
      acao: "confirmar",
    });
    const taxas = (await lancamentosDe(f.w.db, f.empresaA())).filter(
      (l) => l.origem === "taxa_cartao",
    );
    expect(taxas).toHaveLength(1);
    expect(Number(taxas[0]?.taxa_bp)).toBe(550);
    expect(Number(taxas[0]?.valor_centavos)).toBe(550);
  });

  it("a taxa nova não muda o lançamento antigo", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: 499 });
    const s = await f.entrarComoDono();
    const pedido = valorDoCampo((await obter(s, "/painel/financeiro/entrou")).body, "pedido") ?? "";
    const base = { valor: "100,00", forma: "cartao_credito", categoria: "p:atendimentos", pedido };
    const conferir = await postarLogado(s, "/painel/financeiro/entrou", base);
    await postarLogado(s, "/painel/financeiro/entrou", {
      ...base,
      data: valorDoCampo(conferir.body, "data") ?? "",
      anotacao: valorDoCampo(conferir.body, "anotacao") ?? "",
      acao: "confirmar",
    });
    const antes = (await lancamentosDe(f.w.db, f.empresaA())).map((l) => [
      l.id,
      l.valor_centavos,
      l.taxa_bp,
      l.origem,
    ]);
    expect(antes.length).toBeGreaterThan(1);
    await postarLogado(s, TAXA, campos("9,00", "9,00"));
    const depois = (await lancamentosDe(f.w.db, f.empresaA())).map((l) => [
      l.id,
      l.valor_centavos,
      l.taxa_bp,
      l.origem,
    ]);
    expect(depois).toEqual(antes);
  });
});

describe("quem pode e quem não pode", () => {
  const POSTS = (id: string) => [NOVO, TIPO(id), `${TIPO(id)}/ativa`, TAXA];
  const GETS = (id: string) => [TIPOS, TIPO(id), TAXA];
  const corpo = { nome: "X", tipo: "saiu", ativa: "nao", debito: "9", credito: "9" };

  it("funcionário recebe o 404 do sistema em toda rota e nada é gravado", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café" });
    const antes = await f.cad.lerTaxas(f.quem());
    const s = await f.entrarComoFuncionario();
    const inexistente = await obter(s, "/painel/endereco-que-nao-existe");
    for (const url of GETS(id)) {
      const r = await obter(s, url);
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(inexistente.body);
    }
    for (const url of POSTS(id)) {
      const r = await postarLogado(s, url, corpo);
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(inexistente.body);
    }
    expect((await tipos()).map((c) => [c.nome, c.ativa])).toEqual([["Café", true]]);
    expect(await f.cad.lerTaxas(f.quem())).toEqual(antes);
  });

  it("POST sem o _csrf: 403 em todas as rotas e nada gravado", async () => {
    const id = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café" });
    const antes = await f.cad.lerTaxas(f.quem());
    const s = await f.entrarComoDono();
    for (const url of POSTS(id)) {
      expect((await postarForm(s, url, corpo)).statusCode).toBe(403);
    }
    expect((await tipos()).map((c) => [c.nome, c.ativa])).toEqual([["Café", true]]);
    expect(await f.cad.lerTaxas(f.quem())).toEqual(antes);
  });

  it("o administrador atuando passa e grava na empresa em que atua", async () => {
    const { s } = await f.entrarComoAdmin();
    expect((await obter(s, TIPOS)).statusCode).toBe(200);
    expect((await postarLogado(s, NOVO, { nome: "Do admin", tipo: "saiu" })).statusCode).toBe(303);
    expect(await tipos()).toHaveLength(1);
    expect((await postarLogado(s, TAXA, { debito: "1", credito: "2" })).statusCode).toBe(303);
    expect(await f.cad.lerTaxas(f.quem())).toEqual({ debitoBp: 100, creditoBp: 200 });
  });

  it("o dono de outra empresa mexe só na dele", async () => {
    await semearContaFixa(f.w.db, f.empresaA());
    const sB = await f.entrarComoDono(EMAIL_DONO_B);
    await postarLogado(sB, NOVO, { nome: "Da oficina", tipo: "saiu", empresa_id: f.empresaA() });
    await postarLogado(sB, TAXA, { debito: "7", credito: "8" });
    expect(await tipos()).toHaveLength(0);
    expect(await f.cad.listarCategorias(f.quemB())).toHaveLength(1);
    expect(await f.cad.lerTaxas(f.quemB())).toEqual({ debitoBp: 700, creditoBp: 800 });
    expect(await f.cad.lerTaxas(f.quem())).not.toEqual({ debitoBp: 700, creditoBp: 800 });
  });
});
