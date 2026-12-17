import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type LinhaLancamento, lancamentosDe } from "./ajudantes/financeiro.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  diaDeHoje,
  EMAIL_DONO_B,
  fecharAmbienteFinanceiroWeb,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearCategoria,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";
import type { ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Fatia 2.5b-1, etapa 3c: "Entrou dinheiro" e "Saiu dinheiro" (R2 a R5). Servidor do painel de
 * verdade sobre o banco de testes: o que a tela grava é conferido nas linhas do banco, e o texto
 * que o dono lê é conferido no HTML.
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

const ENTROU = "/painel/financeiro/entrou";
const SAIU = "/painel/financeiro/saiu";
const UUID_B = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";

async function linhas(): Promise<LinhaLancamento[]> {
  return lancamentosDe(f.w.db, f.empresaA());
}

/** Abre o formulário (GET) e devolve o `pedido` que a página sorteou. */
async function abrir(s: ServidorDeTeste, caminho: string): Promise<string> {
  const r = await obter(s, caminho);
  expect(r.statusCode).toBe(200);
  const pedido = valorDoCampo(r.body, "pedido");
  expect(pedido).toMatch(/^[0-9a-f-]{36}$/);
  return pedido ?? "";
}

/** Os campos de um POST de entrada, com os padrões mais comuns. */
function entrada(pedido: string, mais: Record<string, string> = {}): Record<string, string> {
  return {
    valor: "80,00",
    forma: "pix",
    categoria: "p:atendimentos",
    pedido,
    ...mais,
  };
}

function lerLocation(r: { headers: Record<string, unknown> }): string {
  return String(r.headers.location);
}

describe("R2/R4: os formulários", () => {
  it("Entrou: três escolhas à vista, nada marcado, 'Mais opções' fechado, pedido novo a cada abertura", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, ENTROU);
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Entrou dinheiro");
    expect(texto).toContain("Valor");
    expect(texto).toContain("Como");
    expect(texto).toContain("Do que é?");
    for (const rotulo of [
      "Dinheiro",
      "Pix",
      "Atendimentos",
      "Venda de produtos",
      "Outras entradas",
    ]) {
      expect(texto).toContain(rotulo);
    }
    expect(texto).not.toContain("Aluguel");
    expect(texto).not.toContain("Taxa do cartão");
    expect(opcaoMarcada(r.body, "forma")).toBeNull();
    expect(opcaoMarcada(r.body, "categoria")).toBeNull();
    expect(r.body).toContain('<details class="pn-fin-mais"><summary>Mais opções</summary>');
    expect(r.body).not.toContain('<details class="pn-fin-mais" open');
    expect(r.body).toContain('type="date"');
    expect(r.body).toContain('name="anotacao"');
    expect(valorDoCampo(r.body, "data")).toBe("");
    const r2 = await obter(s, ENTROU);
    expect(valorDoCampo(r2.body, "pedido")).not.toBe(valorDoCampo(r.body, "pedido"));
    expect(r.body).toContain('action="/painel/financeiro/entrou"');
  });

  it("Saiu: 'Taxa do cartão' é a última opção, com o aviso; as saídas prontas vêm antes", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, SAIU);
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Saiu dinheiro");
    expect(texto).toContain("Aluguel");
    expect(texto).not.toContain("Atendimentos");
    const valores = [...r.body.matchAll(/name="categoria" value="([^"]+)"/g)].map((m) => m[1]);
    expect(valores.at(-1)).toBe("p:taxa_cartao");
    expect(texto).toContain(
      "A taxa das vendas no cartão já sai sozinha. Use só para acertar diferença.",
    );
    expect(r.body).toContain('action="/painel/financeiro/saiu"');
  });

  it("categorias do dono: a ativa aparece (e funciona), a inativa não, a de outra empresa nunca", async () => {
    await semearCategoria(f.w.db, f.empresaA(), { tipo: "entrou", nome: "Aulas particulares" });
    await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "entrou",
      nome: "Antiga parceria",
      ativa: false,
    });
    await semearCategoria(f.w.db, f.empresaB(), { tipo: "entrou", nome: "Conserto de motor" });
    const s = await f.entrarComoDono();
    const r = await obter(s, ENTROU);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Aulas particulares");
    expect(texto).not.toContain("Antiga parceria");
    expect(texto).not.toContain("Conserto de motor");
    const valor = /name="categoria" value="(c:[^"]+)"/.exec(r.body)?.[1];
    expect(valor).toBeDefined();
    const pedido = valorDoCampo(r.body, "pedido") ?? "";
    const p = await postarLogado(s, ENTROU, entrada(pedido, { categoria: valor ?? "" }));
    expect(p.statusCode).toBe(303);
    const [l] = await linhas();
    expect(l?.categoria_id).toBe(valor?.slice(2));
    expect(l?.categoria_padrao).toBeNull();
  });
});

describe("R3: Entrou dinheiro grava", () => {
  it("o dono lança uma entrada: 303 com aviso, uma linha manual com o autor e o balanço muda", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(s, ENTROU, entrada(pedido));
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou");
    const todas = await linhas();
    expect(todas).toHaveLength(1);
    const l = todas[0];
    expect(l?.tipo).toBe("entrou");
    expect(Number(l?.valor_centavos)).toBe(8000);
    expect(l?.forma).toBe("pix");
    expect(l?.categoria_padrao).toBe("atendimentos");
    expect(l?.origem).toBe("manual");
    expect(l?.data).toBe(diaDeHoje());
    expect(l?.autor_id).toBe(f.mundo().contaDonoA);
    const b = await f.fin.balancoDoMes(f.quem());
    expect(b.entrouCentavos).toBe(8000);
  });

  it("o administrador atuando também lança, e o autor é ele", async () => {
    const { s, contaId } = await f.entrarComoAdmin();
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(s, ENTROU, entrada(pedido, { valor: "12,30" }));
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou");
    const [l] = await linhas();
    expect(Number(l?.valor_centavos)).toBe(1230);
    expect(l?.autor_id).toBe(contaId);
  });

  it("aceita '80', '80,50', '1.500' e 'R$ 12,30' em centavos exatos", async () => {
    const s = await f.entrarComoDono();
    for (const [digitado, centavos] of [
      ["80", 8000],
      ["80,50", 8050],
      ["1.500", 150000],
      ["R$ 12,30", 1230],
    ] as const) {
      const pedido = await abrir(s, ENTROU);
      const r = await postarLogado(s, ENTROU, entrada(pedido, { valor: digitado }));
      expect(r.statusCode, digitado).toBe(303);
      const todas = await linhas();
      expect(Number(todas.at(-1)?.valor_centavos), digitado).toBe(centavos);
    }
  });

  it("valor inválido ou zero: 400, mensagem no campo, o que foi digitado fica e nada é gravado", async () => {
    const s = await f.entrarComoDono();
    const casos: [string, string][] = [
      ["", "Digite o valor, por exemplo 80,00."],
      ["abc", "Escreva o valor com vírgula para os centavos, por exemplo 80,50."],
      ["80.50", "Escreva o valor com vírgula para os centavos, por exemplo 80,50."],
      ["-1", "O valor não pode ser negativo."],
      ["0", "Digite um valor maior que zero."],
      ["0,00", "Digite um valor maior que zero."],
      ["2.000.000", "O valor é alto demais."],
    ];
    for (const [digitado, mensagem] of casos) {
      const pedido = await abrir(s, ENTROU);
      const r = await postarLogado(s, ENTROU, entrada(pedido, { valor: digitado }));
      expect(r.statusCode, digitado).toBe(400);
      expect(textoVisivel(r.body), digitado).toContain(mensagem);
      expect(r.body).toContain('class="pn-erro-campo"');
      expect(valorDoCampo(r.body, "valor"), digitado).toBe(digitado);
      expect(opcaoMarcada(r.body, "forma")).toBe("pix");
      expect(opcaoMarcada(r.body, "categoria")).toBe("p:atendimentos");
      expect(valorDoCampo(r.body, "pedido")).toBe(pedido);
    }
    expect(await linhas()).toHaveLength(0);
  });

  it("sem forma ou sem categoria: 400 com a mensagem do campo e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const semForma = await postarLogado(s, ENTROU, entrada(pedido, { forma: "" }));
    expect(semForma.statusCode).toBe(400);
    expect(textoVisivel(semForma.body)).toContain("Escolha como foi");
    expect(valorDoCampo(semForma.body, "valor")).toBe("80,00");
    expect(opcaoMarcada(semForma.body, "categoria")).toBe("p:atendimentos");
    const semCategoria = await postarLogado(s, ENTROU, entrada(pedido, { categoria: "" }));
    expect(semCategoria.statusCode).toBe(400);
    expect(textoVisivel(semCategoria.body)).toContain("Escolha do que é este dinheiro.");
    expect(opcaoMarcada(semCategoria.body, "forma")).toBe("pix");
    expect(await linhas()).toHaveLength(0);
  });

  it("categoria adulterada: de outro tipo, inexistente, ou de outra empresa, é recusada", async () => {
    const s = await f.entrarComoDono();
    const deB = await semearCategoria(f.w.db, f.empresaB(), { tipo: "entrou", nome: "De outra" });
    const deAsaiu = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Do salão" });
    for (const categoria of [
      "p:aluguel",
      "p:nao_existe",
      "c:nao-e-uuid",
      `c:${UUID_B}`,
      `c:${deB}`,
      `c:${deAsaiu}`,
      "qualquer coisa",
    ]) {
      const pedido = await abrir(s, ENTROU);
      const r = await postarLogado(s, ENTROU, entrada(pedido, { categoria }));
      expect(r.statusCode, categoria).toBe(400);
      expect(textoVisivel(r.body), categoria).toContain("Escolha do que é este dinheiro.");
    }
    expect(await linhas()).toHaveLength(0);
  });

  it("pedido ausente ou inválido: 400 com aviso, formulário preenchido e pedido novo", async () => {
    const s = await f.entrarComoDono();
    for (const pedido of ["", "nao-e-uuid"]) {
      const r = await postarLogado(s, ENTROU, entrada(pedido));
      expect(r.statusCode, pedido).toBe(400);
      expect(textoVisivel(r.body)).toContain("Não deu para confirmar este envio.");
      expect(valorDoCampo(r.body, "valor")).toBe("80,00");
      expect(valorDoCampo(r.body, "pedido")).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(await linhas()).toHaveLength(0);
  });

  it("toque duplo: o mesmo pedido grava uma vez só e a segunda resposta é um aviso calmo", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const primeira = await postarLogado(s, ENTROU, entrada(pedido));
    const segunda = await postarLogado(s, ENTROU, entrada(pedido));
    expect(primeira.statusCode).toBe(303);
    expect(lerLocation(primeira)).toBe("/painel/financeiro?ok=entrou");
    expect(segunda.statusCode).toBe(303);
    expect(lerLocation(segunda)).toBe("/painel/financeiro?ok=repetido");
    expect(await linhas()).toHaveLength(1);
  });

  it("toques simultâneos com o mesmo pedido: uma linha só", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const respostas = await Promise.all(
      Array.from({ length: 6 }, () => postarLogado(s, ENTROU, entrada(pedido))),
    );
    for (const r of respostas) {
      expect(r.statusCode).toBe(303);
    }
    expect(await linhas()).toHaveLength(1);
  });

  it("dois envios com pedidos diferentes gravam duas linhas", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, ENTROU, entrada(await abrir(s, ENTROU)));
    await postarLogado(s, ENTROU, entrada(await abrir(s, ENTROU)));
    expect(await linhas()).toHaveLength(2);
  });

  it("o mesmo pedido em outra empresa não é toque duplo", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    await postarLogado(s, ENTROU, entrada(pedido));
    const sB = await f.entrarComoDono(EMAIL_DONO_B);
    const r = await postarLogado(sB, ENTROU, entrada(pedido));
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou");
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(1);
  });

  it("'Mais opções': data de ontem grava naquele dia; data futura dá erro com a caixa aberta", async () => {
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const ok = await postarLogado(s, ENTROU, entrada(await abrir(s, ENTROU), { data: ontem }));
    expect(ok.statusCode).toBe(303);
    expect((await linhas())[0]?.data).toBe(ontem);

    const futuro = diaDeHoje(3);
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(s, ENTROU, entrada(pedido, { data: futuro, anotacao: "feira" }));
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("A data não pode ser no futuro");
    expect(r.body).toMatch(/<details class="pn-fin-mais" open>/);
    expect(valorDoCampo(r.body, "data")).toBe(futuro);
    expect(valorDoCampo(r.body, "anotacao")).toBe("feira");
    expect(await linhas()).toHaveLength(1);

    const lixo = await postarLogado(
      s,
      ENTROU,
      entrada(await abrir(s, ENTROU), { data: "31/12/2026" }),
    );
    expect(lixo.statusCode).toBe(400);
    expect(textoVisivel(lixo.body)).toContain("Escolha uma data válida.");
    expect(lixo.body).toMatch(/<details class="pn-fin-mais" open>/);
  });

  it("os limites do campo de data vão no HTML (de hoje menos 366 dias até hoje)", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, ENTROU);
    expect(r.body).toContain(`max="${diaDeHoje()}"`);
    expect(r.body).toContain(`min="${diaDeHoje(-366)}"`);
  });

  it("anotação: grava cifrada; com 201 letras dá erro no campo e abre a caixa", async () => {
    const s = await f.entrarComoDono();
    const ok = await postarLogado(
      s,
      ENTROU,
      entrada(await abrir(s, ENTROU), { anotacao: "Venda de vale-presente" }),
    );
    expect(ok.statusCode).toBe(303);
    const l = (await linhas())[0];
    expect(l?.descricao).not.toBeNull();
    expect(l?.descricao?.toString("utf8")).not.toContain("vale-presente");

    const longa = "a".repeat(201);
    const r = await postarLogado(s, ENTROU, entrada(await abrir(s, ENTROU), { anotacao: longa }));
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("A anotação pode ter até 200 letras");
    expect(r.body).toMatch(/<details class="pn-fin-mais" open>/);
    expect(await linhas()).toHaveLength(1);
  });

  it("texto digitado volta escapado na página de erro (nada vira HTML)", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      ENTROU,
      entrada(await abrir(s, ENTROU), {
        valor: "0",
        anotacao: '"><script>alert(1)</script>',
      }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain("<script>alert(1)");
    expect(r.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("R5: Saiu dinheiro", () => {
  it("grava uma saída e volta ao início com o aviso", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, SAIU);
    const r = await postarLogado(
      s,
      SAIU,
      entrada(pedido, { valor: "150,00", forma: "dinheiro", categoria: "p:aluguel" }),
    );
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=saiu");
    const [l] = await linhas();
    expect(l?.tipo).toBe("saiu");
    expect(Number(l?.valor_centavos)).toBe(15000);
    expect(l?.forma).toBe("dinheiro");
    expect(l?.categoria_padrao).toBe("aluguel");
    expect(l?.origem).toBe("manual");
    const b = await f.fin.balancoDoMes(f.quem());
    expect(b.saiuCentavos).toBe(15000);
  });

  it("uma entrada não passa pelo formulário de saída (categoria de entrada em Saiu é recusada)", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      SAIU,
      entrada(await abrir(s, SAIU), { categoria: "p:atendimentos" }),
    );
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("Escolha do que é este dinheiro.");
    expect(await linhas()).toHaveLength(0);
  });

  it("'Taxa do cartão' à mão: grava como saída manual e entra no resultado do mês", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      SAIU,
      entrada(await abrir(s, SAIU), { valor: "5,00", categoria: "p:taxa_cartao" }),
    );
    expect(r.statusCode).toBe(303);
    const [l] = await linhas();
    expect(l?.categoria_padrao).toBe("taxa_cartao");
    expect(l?.origem).toBe("manual");
    const b = await f.fin.balancoDoMes(f.quem());
    expect(b.saiuPorCategoria.some((c) => c.rotulo === "Taxa do cartão")).toBe(true);
  });

  it("saída no cartão não tem passo de taxa, mesmo com a taxa configurada", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: 499 });
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      SAIU,
      entrada(await abrir(s, SAIU), { forma: "cartao_credito", categoria: "p:aluguel" }),
    );
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=saiu");
    expect(await linhas()).toHaveLength(1);
  });

  it("toque duplo em Saiu: uma linha e o aviso calmo", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, SAIU);
    const campos = entrada(pedido, { categoria: "p:aluguel" });
    const primeira = await postarLogado(s, SAIU, campos);
    const segunda = await postarLogado(s, SAIU, campos);
    expect(lerLocation(primeira)).toBe("/painel/financeiro?ok=saiu");
    expect(lerLocation(segunda)).toBe("/painel/financeiro?ok=repetido");
    expect(await linhas()).toHaveLength(1);
  });

  it("valor inválido em Saiu: 400 com o digitado de volta", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      SAIU,
      entrada(await abrir(s, SAIU), { valor: "dez", categoria: "p:aluguel" }),
    );
    expect(r.statusCode).toBe(400);
    expect(valorDoCampo(r.body, "valor")).toBe("dez");
    expect(opcaoMarcada(r.body, "categoria")).toBe("p:aluguel");
    expect(await linhas()).toHaveLength(0);
  });
});

describe("a taxa da maquininha: conferência sem JavaScript", () => {
  beforeEach(async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: 499 });
  });

  const credito = (pedido: string, mais: Record<string, string> = {}) =>
    entrada(pedido, { valor: "100,00", forma: "cartao_credito", ...mais });

  it("cartão com taxa e sem 'acao': página de conferência e NADA gravado", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(s, ENTROU, credito(pedido, { anotacao: "mesa 4" }));
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Você recebeu R$ 100,00 no cartão de crédito.");
    expect(texto).toContain("A maquininha fica com R$ 4,99.");
    expect(texto).toContain("Para você, entra R$ 95,01.");
    expect(r.body).toContain('name="acao" value="confirmar"');
    expect(r.body).toContain('name="acao" value="corrigir"');
    expect(r.body).toContain('action="/painel/financeiro/entrou"');
    // O pedido e todos os campos atravessam a conferência.
    expect(valorDoCampo(r.body, "pedido")).toBe(pedido);
    expect(valorDoCampo(r.body, "valor")).toBe("100,00");
    expect(valorDoCampo(r.body, "forma")).toBe("cartao_credito");
    expect(valorDoCampo(r.body, "categoria")).toBe("p:atendimentos");
    expect(valorDoCampo(r.body, "anotacao")).toBe("mesa 4");
    expect(await linhas()).toHaveLength(0);
  });

  it("Confirmar grava a entrada e a taxa (duas linhas) e avisa", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const conferir = await postarLogado(s, ENTROU, credito(pedido));
    expect(await linhas()).toHaveLength(0);
    const campos = {
      valor: valorDoCampo(conferir.body, "valor") ?? "",
      forma: valorDoCampo(conferir.body, "forma") ?? "",
      categoria: valorDoCampo(conferir.body, "categoria") ?? "",
      data: valorDoCampo(conferir.body, "data") ?? "",
      anotacao: valorDoCampo(conferir.body, "anotacao") ?? "",
      pedido: valorDoCampo(conferir.body, "pedido") ?? "",
      acao: "confirmar",
    };
    const r = await postarLogado(s, ENTROU, campos);
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou_com_taxa");
    const todas = await linhas();
    expect(todas).toHaveLength(2);
    const taxa = todas.find((l) => l.origem === "taxa_cartao");
    const entradaGravada = todas.find((l) => l.origem === "manual");
    expect(Number(taxa?.valor_centavos)).toBe(499);
    expect(taxa?.tipo).toBe("saiu");
    expect(taxa?.taxa_de).toBe(entradaGravada?.id);
    expect(Number(entradaGravada?.valor_centavos)).toBe(10000);
  });

  it("campos forjados taxa=0 e taxaCentavos=0 no Confirmar são ignorados: a taxa gravada é a do servidor", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(
      s,
      ENTROU,
      credito(pedido, { acao: "confirmar", taxa: "0", taxaCentavos: "0" }),
    );
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou_com_taxa");
    const todas = await linhas();
    expect(todas).toHaveLength(2);
    const taxa = todas.find((l) => l.origem === "taxa_cartao");
    expect(Number(taxa?.valor_centavos)).toBe(499);
    expect(taxa?.taxa_bp).toBe(499);
  });

  it("toque duplo no Confirmar: continua uma entrada e uma taxa", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const campos = credito(pedido, { acao: "confirmar" });
    const a = await postarLogado(s, ENTROU, campos);
    const b = await postarLogado(s, ENTROU, campos);
    expect(lerLocation(a)).toBe("/painel/financeiro?ok=entrou_com_taxa");
    expect(lerLocation(b)).toBe("/painel/financeiro?ok=repetido");
    expect(await linhas()).toHaveLength(2);
  });

  it("Corrigir volta ao formulário preenchido, sem gravar e sem erros", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    const r = await postarLogado(
      s,
      ENTROU,
      credito(pedido, { acao: "corrigir", anotacao: "mesa 4", data: diaDeHoje(-1) }),
    );
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("Entrou dinheiro");
    expect(valorDoCampo(r.body, "valor")).toBe("100,00");
    expect(opcaoMarcada(r.body, "forma")).toBe("cartao_credito");
    expect(opcaoMarcada(r.body, "categoria")).toBe("p:atendimentos");
    expect(valorDoCampo(r.body, "anotacao")).toBe("mesa 4");
    expect(valorDoCampo(r.body, "data")).toBe(diaDeHoje(-1));
    expect(valorDoCampo(r.body, "pedido")).toBe(pedido);
    expect(r.body).not.toContain('name="acao"');
    expect(avisosDe(r.body)).toHaveLength(0);
    expect(r.body).not.toContain("pn-erro-campo");
    expect(await linhas()).toHaveLength(0);
  });

  it("depois do Corrigir, o mesmo pedido ainda grava (a conferência não o gasta)", async () => {
    const s = await f.entrarComoDono();
    const pedido = await abrir(s, ENTROU);
    await postarLogado(s, ENTROU, credito(pedido));
    await postarLogado(s, ENTROU, credito(pedido, { acao: "corrigir" }));
    const r = await postarLogado(s, ENTROU, credito(pedido, { valor: "50,00", acao: "confirmar" }));
    expect(r.statusCode).toBe(303);
    const todas = await linhas();
    expect(todas).toHaveLength(2);
    expect(todas.some((l) => Number(l.valor_centavos) === 5000)).toBe(true);
  });

  it("cartão de débito usa a taxa do débito", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      ENTROU,
      credito(await abrir(s, ENTROU), { forma: "cartao_debito" }),
    );
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("no cartão de débito");
    expect(texto).toContain("A maquininha fica com R$ 1,99.");
    expect(texto).toContain("entra R$ 98,01.");
  });

  it("Pix e dinheiro não têm conferência", async () => {
    const s = await f.entrarComoDono();
    for (const forma of ["pix", "dinheiro", "boleto"]) {
      const r = await postarLogado(s, ENTROU, credito(await abrir(s, ENTROU), { forma }));
      expect(r.statusCode, forma).toBe(303);
      expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou");
    }
    expect(await linhas()).toHaveLength(3);
  });

  it("taxa em branco: cartão grava direto, sem conferência", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: null, creditoBp: null });
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, ENTROU, credito(await abrir(s, ENTROU)));
    expect(r.statusCode).toBe(303);
    expect(lerLocation(r)).toBe("/painel/financeiro?ok=entrou");
    expect(await linhas()).toHaveLength(1);
  });

  it("valor inválido no cartão: erro no campo, sem chegar à conferência", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, ENTROU, credito(await abrir(s, ENTROU), { valor: "x" }));
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).not.toContain("A maquininha fica com");
  });
});

describe("quem pode e quem não pode", () => {
  it("o funcionário recebe o 404 do sistema em GET e POST, e nada é gravado", async () => {
    const s = await f.entrarComoFuncionario();
    const inexistente = await obter(s, "/painel/endereco-que-nao-existe");
    for (const caminho of [ENTROU, SAIU]) {
      const g = await obter(s, caminho);
      expect(g.statusCode).toBe(404);
      expect(g.body).toBe(inexistente.body);
      const p = await postarLogado(s, caminho, entrada(UUID_B));
      expect(p.statusCode).toBe(404);
      expect(p.body).toBe(inexistente.body);
    }
    expect(await linhas()).toHaveLength(0);
  });

  it("sem sessão: GET vai para /entrar", async () => {
    const anonimo = await f.w.servidor.app.inject({ method: "GET", url: ENTROU });
    expect(anonimo.statusCode).toBe(303);
    expect(String(anonimo.headers.location)).toContain("/entrar");
  });

  it("POST sem o _csrf: 403 e nada gravado (Entrou e Saiu)", async () => {
    const s = await f.entrarComoDono();
    for (const caminho of [ENTROU, SAIU]) {
      const pedido = await abrir(s, caminho);
      const r = await postarForm(s, caminho, entrada(pedido));
      expect(r.statusCode).toBe(403);
    }
    expect(await linhas()).toHaveLength(0);
  });

  it("o dono de outra empresa grava só na empresa dele", async () => {
    const sB = await f.entrarComoDono(EMAIL_DONO_B);
    const r = await postarLogado(sB, ENTROU, entrada(await abrir(sB, ENTROU)));
    expect(r.statusCode).toBe(303);
    expect(await linhas()).toHaveLength(0);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(1);
  });

  it("a empresa nunca vem do formulário: um campo 'empresa' escondido é ignorado", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      ENTROU,
      entrada(await abrir(s, ENTROU), { empresa: f.empresaB(), empresa_id: f.empresaB() }),
    );
    expect(r.statusCode).toBe(303);
    expect(await linhas()).toHaveLength(1);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(0);
  });
});

describe("texto e HTML das telas", () => {
  it("sem palavras difíceis, sem código interno, sem <script> e sem style inline", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: 499 });
    await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Café da equipe" });
    const s = await f.entrarComoDono();
    const paginas: string[] = [];
    paginas.push((await obter(s, ENTROU)).body, (await obter(s, SAIU)).body);
    // Erros de campo, erro geral (pedido), conferência da taxa e "Corrigir".
    paginas.push(
      (await postarLogado(s, ENTROU, entrada(await abrir(s, ENTROU), { valor: "0", data: "x" })))
        .body,
      (await postarLogado(s, ENTROU, entrada("", { forma: "" }))).body,
      (
        await postarLogado(
          s,
          ENTROU,
          entrada(await abrir(s, ENTROU), { valor: "100,00", forma: "cartao_credito" }),
        )
      ).body,
      (
        await postarLogado(
          s,
          ENTROU,
          entrada(await abrir(s, ENTROU), { forma: "cartao_credito", acao: "corrigir" }),
        )
      ).body,
      (await postarLogado(s, SAIU, entrada(await abrir(s, SAIU), { categoria: "p:atendimentos" })))
        .body,
    );
    for (const pagina of paginas) {
      expect(pagina).not.toContain("<script");
      expect(pagina).not.toContain('style="');
      expect(palavraProibidaEm(textoVisivel(pagina))).toBeNull();
      // Nada do texto técnico de erro vai para a tela.
      expect(pagina).not.toMatch(/stack|violates|constraint|pg_|SQLSTATE/i);
    }
  });
});
