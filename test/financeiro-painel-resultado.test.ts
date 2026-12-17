import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Forma } from "../src/dominio/financeiro.ts";
import { nomeDoMes } from "../src/web/financeiro-comum.ts";
import { formatarDia } from "../src/web/rotas/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  diaDeHoje,
  EMAIL_DONO_B,
  fecharAmbienteFinanceiroWeb,
  mesDe,
  obter,
  palavraProibidaEm,
  recomecarFinanceiroWeb,
  semearCategoria,
  semearContaFixa,
  textoVisivel,
} from "./ajudantes/financeiro-web.ts";

/**
 * Etapa 3e: "Resultado do mês" (R15). Banco real. O que se prova aqui: por forma (os cartões
 * somados), saídas da maior para a menor com a classe da barrinha, a retirada à parte, as contas
 * fixas com o "Paguei", a comparação com o mês anterior em palavras, a caixa "Como a conta é
 * feita", as setas, o escape e o isolamento.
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

const RESULTADO = "/painel/financeiro/resultado";
const ANO = Number(diaDeHoje().slice(0, 4));

async function entrou(
  centavos: number,
  forma: Forma = "pix",
  data?: string,
  descricao?: string,
): Promise<void> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "entrou",
    valorCentavos: centavos,
    forma,
    categoria: { padrao: "atendimentos" },
    ...(data === undefined ? {} : { data }),
    ...(descricao === undefined ? {} : { descricao }),
  });
  if (!r.ok) {
    throw new Error(`semear entrada falhou: ${r.motivo}`);
  }
}

async function saiu(
  centavos: number,
  padrao: "aluguel" | "produtos_material" | "outras_saidas" | "impostos_taxas" | "retirada_dono",
  data?: string,
): Promise<void> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "saiu",
    valorCentavos: centavos,
    forma: "dinheiro",
    categoria: { padrao },
    ...(data === undefined ? {} : { data }),
  });
  if (!r.ok) {
    throw new Error(`semear saída falhou: ${r.motivo}`);
  }
}

async function pagina(url = RESULTADO, quem: "dono" | "admin" = "dono"): Promise<string> {
  const s = quem === "dono" ? await f.entrarComoDono() : (await f.entrarComoAdmin()).s;
  const r = await obter(s, url);
  expect(r.statusCode).toBe(200);
  return r.body;
}

describe("R15: por forma", () => {
  it("mostra Dinheiro, Pix e Cartão (débito e crédito somados) e esconde o que é zero", async () => {
    await entrou(10000, "dinheiro");
    await entrou(20000, "pix");
    await entrou(3000, "cartao_debito");
    await entrou(4000, "cartao_credito");
    const corpo = await pagina();
    const texto = textoVisivel(corpo);
    expect(texto).toContain("Quanto entrou, por forma");
    expect(texto).toContain("Dinheiro R$ 100,00");
    expect(texto).toContain("Pix R$ 200,00");
    expect(texto).toContain("Cartão R$ 70,00");
    expect(texto).not.toContain("Boleto");
    expect(texto).not.toContain("Nada entrou neste mês.");
  });

  it("boleto aparece quando há", async () => {
    await entrou(5000, "boleto");
    expect(textoVisivel(await pagina())).toContain("Boleto R$ 50,00");
  });

  it("mês sem movimento: frase vazia, 'Nada entrou' e 'Nada saiu'", async () => {
    const texto = textoVisivel(await pagina());
    expect(texto).toContain("ainda não entrou nem saiu dinheiro");
    expect(texto).toContain("Nada entrou neste mês.");
    expect(texto).toContain("Nada saiu neste mês.");
  });

  it("a frase do mês diz entrou, saiu e sobrou (retirada fora do 'saiu')", async () => {
    await entrou(100000);
    await saiu(20000, "aluguel");
    await saiu(30000, "retirada_dono");
    const texto = textoVisivel(await pagina());
    expect(texto).toContain("entrou R$ 1.000,00, saiu R$ 200,00 e sobrou R$ 800,00.");
  });
});

describe("R15: para onde foi o dinheiro", () => {
  it("da maior para a menor, a maior com a barra 20 e as outras proporcionais (nunca zero)", async () => {
    await saiu(50000, "aluguel");
    await saiu(10000, "outras_saidas");
    await saiu(25000, "produtos_material");
    await saiu(100, "impostos_taxas");
    const corpo = await pagina();
    const lista =
      /<h2 class="ax-titulo-secao">Para onde foi o dinheiro<\/h2>([\s\S]*?)<\/section>/.exec(
        corpo,
      )?.[1] ?? "";
    const linhas = lista.split("<li ").slice(1);
    const rotulos = linhas.map((l) => /<span>([^<]*)<\/span>/.exec(l)?.[1]);
    expect(rotulos).toEqual([
      "Aluguel",
      "Produtos e material",
      "Outras saídas",
      "Impostos e taxas",
    ]);
    const barras = linhas.map((l) => /class="pn-fin-barra (pn-fin-barra-\d+)"/.exec(l)?.[1]);
    expect(barras).toEqual([
      "pn-fin-barra-20",
      "pn-fin-barra-10",
      "pn-fin-barra-4",
      "pn-fin-barra-1",
    ]);
    for (const l of linhas) {
      expect(l).toContain('aria-hidden="true"');
    }
    expect(textoVisivel(lista)).toContain("Aluguel R$ 500,00");
  });

  it("a retirada do dono não entra nas saídas", async () => {
    await saiu(50000, "retirada_dono");
    const corpo = await pagina();
    const lista =
      /<h2 class="ax-titulo-secao">Para onde foi o dinheiro<\/h2>([\s\S]*?)<\/section>/.exec(
        corpo,
      )?.[1] ?? "";
    expect(textoVisivel(lista)).toContain("Nada saiu neste mês.");
    expect(lista).not.toContain("pn-fin-barra");
  });
});

describe("R15: sobrou e retirada", () => {
  it("sobrou para o negócio e a retirada à parte, sem aviso quando a retirada cabe", async () => {
    await entrou(100000);
    await saiu(20000, "aluguel");
    await saiu(50000, "retirada_dono");
    const texto = textoVisivel(await pagina());
    expect(texto).toContain("Sobrou para o negócio Neste mês sobrou R$ 800,00.");
    expect(texto).toContain("Você retirou Você retirou R$ 500,00");
    expect(texto).not.toContain("Você retirou mais do que sobrou.");
  });

  it("retirou mais do que sobrou: a frase de aviso", async () => {
    await entrou(100000);
    await saiu(20000, "aluguel");
    await saiu(90000, "retirada_dono");
    const texto = textoVisivel(await pagina());
    expect(texto).toContain("Você retirou mais do que sobrou.");
  });

  it("faltou: vermelho, sem sinal de menos", async () => {
    await entrou(10000);
    await saiu(30000, "aluguel");
    const corpo = await pagina();
    expect(corpo).toContain('class="pn-fin-faltou"');
    const texto = textoVisivel(corpo);
    expect(texto).toContain("faltou R$ 200,00");
    expect(texto).not.toContain("-R$");
    expect(texto).not.toContain("−R$");
  });

  it("sem retirada: o bloco 'Você retirou' não aparece", async () => {
    await entrou(10000);
    expect(textoVisivel(await pagina())).not.toContain("Você retirou");
  });
});

describe("R15: contas fixas", () => {
  it("as pagas com valor e dia, as por pagar com o vencimento e o link Paguei (volta=resultado)", async () => {
    const paga = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Aluguel da sala",
      dia: 5,
      valorAproximado: 150000,
    });
    const aberta = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Internet",
      dia: 28,
      valorAproximado: 12000,
    });
    const semValor = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Contador",
      dia: 10,
      valorAproximado: null,
    });
    const p = await f.fin.pagarContaFixa(f.quem(), {
      contaFixaId: paga,
      valorCentavos: 148000,
      forma: "pix",
    });
    expect(p.ok).toBe(true);
    const corpo = await pagina();
    const texto = textoVisivel(corpo);
    expect(texto).toContain("Contas fixas");
    expect(texto).toContain("Aluguel da sala R$ 1.480,00");
    expect(texto).toContain(`paga em ${formatarDia(diaDeHoje()).slice(0, 5)}`);
    expect(texto).toContain("Internet cerca de R$ 120,00");
    expect(texto).toContain("Contador valor a confirmar");
    // Só as por pagar têm o link Paguei, e ele volta para o resultado do mês.
    expect(corpo).toContain(
      `/painel/financeiro/pagar/fixa/${aberta}?mes=${mesDe()}&amp;volta=resultado`,
    );
    expect(corpo).toContain(
      `/painel/financeiro/pagar/fixa/${semValor}?mes=${mesDe()}&amp;volta=resultado`,
    );
    expect(corpo).not.toContain(`/pagar/fixa/${paga}`);
  });

  it("'venceu' para a que já passou e 'vence' para a que ainda vem (no mês atual)", async () => {
    // Dia 1 do mês: já venceu, a não ser que hoje seja dia 1 ("vence hoje"). Dia 31 cai no fim do mês.
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "Velha", dia: 1 });
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "Nova", dia: 31 });
    const texto = textoVisivel(await pagina());
    const hoje = Number(diaDeHoje().slice(8, 10));
    if (hoje > 1) {
      expect(texto).toContain("venceu dia 1");
    }
    expect(texto).toMatch(/vence (hoje|dia \d+)/);
  });

  it("no mês anterior as contas por pagar ainda têm o Paguei (pagar atrasado)", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Luz",
      dia: 10,
      inicioMes: "2020-01-01",
    });
    const corpo = await pagina(`${RESULTADO}?mes=${mesDe(-1)}`);
    expect(textoVisivel(corpo)).toContain("Luz");
    expect(corpo).toContain(
      `/painel/financeiro/pagar/fixa/${id}?mes=${mesDe(-1)}&amp;volta=resultado`,
    );
  });

  it("sem contas fixas, o bloco não aparece", async () => {
    expect(textoVisivel(await pagina())).not.toContain("Contas fixas");
  });
});

describe("R15: comparação com o mês anterior", () => {
  const anterior = (): string => nomeDoMes(mesDe(-1), ANO);

  it("a mais: 'Entrou R$ 600,00 a mais que em ...' e 'Sobrou ... a mais'", async () => {
    await entrou(50000, "pix", `${mesDe(-1)}-10`);
    await saiu(10000, "aluguel", `${mesDe(-1)}-11`);
    await entrou(110000);
    await saiu(10000, "aluguel");
    const texto = textoVisivel(await pagina());
    expect(texto).toContain(`Entrou R$ 600,00 a mais que em ${anterior()}.`);
    expect(texto).toContain(`Sobrou R$ 600,00 a mais que em ${anterior()}.`);
  });

  it("a menos", async () => {
    await entrou(50000, "pix", `${mesDe(-1)}-10`);
    await entrou(20000);
    await saiu(5000, "aluguel");
    const texto = textoVisivel(await pagina());
    expect(texto).toContain(`Entrou R$ 300,00 a menos que em ${anterior()}.`);
    expect(texto).toContain(`Sobrou R$ 350,00 a menos que em ${anterior()}.`);
  });

  it("o mesmo", async () => {
    await entrou(50000, "pix", `${mesDe(-1)}-10`);
    await entrou(50000);
    const texto = textoVisivel(await pagina());
    expect(texto).toContain(`Entrou o mesmo que em ${anterior()}.`);
    expect(texto).toContain(`Sobrou o mesmo que em ${anterior()}.`);
  });

  it("mês anterior sem movimento: não há com o que comparar", async () => {
    await entrou(50000);
    const texto = textoVisivel(await pagina());
    expect(texto).toContain(`Em ${anterior()} não há movimentos para comparar.`);
    expect(texto).not.toContain("a mais que");
  });
});

describe("R15: caixa, setas e navegação", () => {
  it("a caixa 'Como a conta é feita' tem o texto fixo", async () => {
    const corpo = await pagina();
    expect(corpo).toContain('class="pn-fin-caixa"');
    const texto = textoVisivel(corpo);
    expect(texto).toContain("Como a conta é feita");
    expect(texto).toContain(
      "Sobrou = tudo que entrou − tudo que saiu, contando o dia em que o dinheiro entrou ou saiu de verdade. Contas ainda não pagas não entram. A retirada do dono aparece à parte.",
    );
  });

  it("setas: sem 'próximo' no mês atual; o mês anterior tem o link de volta; link para a lista do mês", async () => {
    const atual = await pagina();
    expect(atual).toContain(`href="${RESULTADO}?mes=${mesDe(-1)}"`);
    expect(atual).not.toContain(`mes=${mesDe(1)}`);
    expect(atual).toContain(`href="/painel/financeiro/mes?mes=${mesDe()}"`);
    const anterior = await pagina(`${RESULTADO}?mes=${mesDe(-1)}`);
    expect(anterior).toContain(`href="${RESULTADO}?mes=${mesDe()}"`);
    expect(textoVisivel(anterior)).toContain(`Resultado de ${nomeDoMes(mesDe(-1), ANO)}`);
  });

  it("mês futuro ou inválido: 303 para o resultado sem mês", async () => {
    const s = await f.entrarComoDono();
    for (const ruim of [mesDe(1), "2099-01", "lixo", "2026-13"]) {
      const r = await obter(s, `${RESULTADO}?mes=${encodeURIComponent(ruim)}`);
      expect(r.statusCode, ruim).toBe(303);
      expect(r.headers.location, ruim).toBe(RESULTADO);
    }
  });

  it("aviso do ?ok= só para chave conhecida (verde)", async () => {
    const certo = avisosDe(await pagina(`${RESULTADO}?ok=pago`));
    expect(certo).toEqual([{ classe: "ok", texto: "Pronto. O pagamento foi guardado." }]);
    expect(avisosDe(await pagina(`${RESULTADO}?ok=qualquer_coisa`))).toHaveLength(0);
  });
});

describe("R15: segurança e texto", () => {
  it("nomes e categorias do dono saem escapados; nenhuma página tem script nem style inline", async () => {
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "<script>alert(1)</script>" });
    const cat = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "saiu",
      nome: "<i>Gasolina</i>",
    });
    const r = await f.fin.lancar(f.quem(), {
      tipo: "saiu",
      valorCentavos: 4000,
      forma: "pix",
      categoria: { id: cat },
    });
    expect(r.ok).toBe(true);
    const corpo = await pagina();
    expect(corpo).not.toContain("<script>alert");
    expect(corpo).not.toContain("<i>Gasolina</i>");
    expect(corpo).not.toMatch(/<script/i);
    expect(corpo).not.toContain('style="');
    const texto = textoVisivel(corpo);
    expect(texto).toContain("<script>alert(1)</script>");
    expect(texto).toContain("<i>Gasolina</i> R$ 40,00");
  });

  it("nenhuma palavra proibida nem código interno na tela cheia", async () => {
    await entrou(100000, "cartao_credito");
    await entrou(30000, "pix");
    await saiu(20000, "aluguel");
    await saiu(90000, "retirada_dono");
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "Internet", dia: 28 });
    const corpo = await pagina();
    expect(palavraProibidaEm(textoVisivel(corpo))).toBeNull();
    const vazio = await pagina(`${RESULTADO}?mes=${mesDe(-2)}`);
    expect(palavraProibidaEm(textoVisivel(vazio))).toBeNull();
  });

  it("o dono de outra empresa não vê o dinheiro de A", async () => {
    await entrou(77700, "pix");
    const s = await f.entrarComoDono(EMAIL_DONO_B);
    const r = await obter(s, RESULTADO);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("ainda não entrou nem saiu dinheiro");
    expect(textoVisivel(r.body)).not.toContain("777,00");
  });

  it("o administrador atuando vê o resultado da empresa", async () => {
    await entrou(77700, "pix");
    const corpo = await pagina(RESULTADO, "admin");
    expect(textoVisivel(corpo)).toContain("R$ 777,00");
  });

  it("o funcionário recebe 404", async () => {
    const s = await f.entrarComoFuncionario();
    const r = await obter(s, RESULTADO);
    expect(r.statusCode).toBe(404);
    expect(textoVisivel(r.body)).not.toContain("Resultado");
  });

  it("sem sessão: 303 para /entrar", async () => {
    const s = await f.entrarComoDono();
    const novo = { ...s, cookies: new (s.cookies.constructor as new () => typeof s.cookies)() };
    const r = await obter(novo, RESULTADO);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });
});
