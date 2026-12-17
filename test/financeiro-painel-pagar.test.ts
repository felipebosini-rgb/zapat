import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { centavosParaCampo } from "../src/dominio/dinheiro.ts";
import { nomeDoMes } from "../src/web/financeiro-comum.ts";
import { paginaNaoEncontrada } from "../src/web/layout.ts";
import { prepararCifra } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  diaDeHoje,
  extrairCsrf,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  mesDe,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearContaAvulsa,
  semearContaFixa,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";

/**
 * Fatia 2.5b-1, etapa 3d: Paguei (R8 a R11), conta fixa e conta para pagar. Banco real.
 * Ajuste 1 (conta desativada, conta que ainda não começou, mês adiantado) com as mensagens
 * aprovadas, toque duplo com aviso calmo, PRG com 303, CSRF, funcionário e outra empresa.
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

const FIXA = (id: string) => `/painel/financeiro/pagar/fixa/${id}`;
const CONTA = (id: string) => `/painel/financeiro/pagar/conta/${id}`;
const UUID_QUALQUER = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";
const NAO_ACHADO = "Conta não encontrada";

const anoAtual = (): number => Number(diaDeHoje().slice(0, 4));

function semDefeitos(corpo: string): void {
  expect(corpo).not.toContain("<script");
  expect(corpo).not.toContain('style="');
  expect(palavraProibidaEm(textoVisivel(corpo))).toBeNull();
}

function localizacao(r: { headers: Record<string, unknown> }): string {
  return String(r.headers.location);
}

/** Quantas vezes cada chave `ok=` apareceu nos redirecionamentos. */
function contarChaves(respostas: readonly { headers: Record<string, unknown> }[]) {
  const total: Record<string, number> = {};
  for (const r of respostas) {
    const chave = /ok=([a-z_]+)$/.exec(localizacao(r))?.[1] ?? "?";
    total[chave] = (total[chave] ?? 0) + 1;
  }
  return total;
}

describe("R8 GET Paguei da conta fixa", () => {
  it("mostra o formulário com o valor aproximado, nenhuma forma marcada e o mês certo", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Aluguel da sala",
      valorAproximado: 150000,
    });
    const r = await obter(s, FIXA(conta));
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain(
      `Paguei: Aluguel da sala (${nomeDoMes(mesDe(0), anoAtual())})`,
    );
    expect(valorDoCampo(r.body, "valor")).toBe(centavosParaCampo(150000));
    expect(opcaoMarcada(r.body, "forma")).toBeNull();
    expect(valorDoCampo(r.body, "mes")).toBe(mesDe(0));
    expect(valorDoCampo(r.body, "volta")).toBe("inicio");
    expect(valorDoCampo(r.body, "data")).toBe("");
    expect(r.body).not.toMatch(/<details[^>]*\sopen/);
    expect(extrairCsrf(r.body)).not.toBe("");
    semDefeitos(r.body);
  });

  it("sem valor aproximado: campo vazio e a ajuda 'Digite o valor da conta deste mês'", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA(), { valorAproximado: null });
    const r = await obter(s, FIXA(conta));
    expect(r.statusCode).toBe(200);
    expect(valorDoCampo(r.body, "valor")).toBe("");
    expect(textoVisivel(r.body)).toContain("Digite o valor da conta deste mês");
  });

  it("leva o mês e a volta da URL; volta adulterada vira 'inicio'; mês inválido vira o mês de hoje", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const r = await obter(s, `${FIXA(conta)}?mes=${mesDe(-1)}&volta=resultado`);
    expect(valorDoCampo(r.body, "mes")).toBe(mesDe(-1));
    expect(valorDoCampo(r.body, "volta")).toBe("resultado");
    const adulterada = await obter(s, `${FIXA(conta)}?volta=https://exemplo.test`);
    expect(valorDoCampo(adulterada.body, "volta")).toBe("inicio");
    const lixo = await obter(s, `${FIXA(conta)}?mes=lixo`);
    expect(valorDoCampo(lixo.body, "mes")).toBe(mesDe(0));
  });

  it("nome da conta com HTML sai escapado", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA(), { nome: "<i>Luz</i> & cia" });
    const r = await obter(s, FIXA(conta));
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("<i>Luz</i>");
    expect(r.body).toContain("&lt;i&gt;Luz&lt;/i&gt; &amp; cia");
  });

  it("já paga neste mês: 303 com aviso calmo, para o início ou para o resultado", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    await f.fin.pagarContaFixa(f.quem(), {
      contaFixaId: conta,
      mes: mesDe(0),
      valorCentavos: 150000,
      forma: "pix",
    });
    const inicio = await obter(s, FIXA(conta));
    expect(inicio.statusCode).toBe(303);
    expect(localizacao(inicio)).toBe("/painel/financeiro?ok=ja_pago");
    const resultado = await obter(s, `${FIXA(conta)}?mes=${mesDe(0)}&volta=resultado`);
    expect(resultado.statusCode).toBe(303);
    expect(localizacao(resultado)).toBe(`/painel/financeiro/resultado?mes=${mesDe(0)}&ok=ja_pago`);
    // Outro mês ainda está por pagar.
    expect((await obter(s, `${FIXA(conta)}?mes=${mesDe(-1)}`)).statusCode).toBe(200);
  });

  it("ajuste 1: conta desativada mostra a mensagem aprovada, sem formulário", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA(), { ativa: false });
    const r = await obter(s, FIXA(conta));
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain(
      "Você parou de cobrar esta conta. Para pagar, ative de novo em Ajustes.",
    );
    expect(r.body).not.toContain('name="valor"');
    semDefeitos(r.body);
  });

  it("ajuste 1: mês antes do começo da conta diz em que mês ela começa", async () => {
    const s = await f.entrarComoDono();
    const inicio = `${mesDe(0)}-01`;
    const conta = await semearContaFixa(f.w.db, f.empresaA(), { inicioMes: inicio });
    const r = await obter(s, `${FIXA(conta)}?mes=${mesDe(-1)}`);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain(
      `Esta conta só começa em ${nomeDoMes(inicio, anoAtual())}.`,
    );
    expect(r.body).not.toContain('name="valor"');
    // No próprio mês de início, o formulário aparece.
    expect((await obter(s, `${FIXA(conta)}?mes=${mesDe(0)}`)).body).toContain('name="valor"');
  });

  it("ajuste 1: mês adiantado demais (mais de um mês à frente) mostra a mensagem; o mês que vem não", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const longe = await obter(s, `${FIXA(conta)}?mes=${mesDe(2)}`);
    expect(longe.statusCode).toBe(200);
    expect(textoVisivel(longe.body)).toContain("Só dá para pagar esta conta até o mês que vem.");
    expect(longe.body).not.toContain('name="valor"');
    const quemVem = await obter(s, `${FIXA(conta)}?mes=${mesDe(1)}`);
    expect(quemVem.body).toContain('name="valor"');
  });

  it("id que não é UUID, id desconhecido e conta de outra empresa: 404 'não achei'", async () => {
    const s = await f.entrarComoDono();
    const deB = await semearContaFixa(f.w.db, f.empresaB());
    for (const id of ["nao-e-uuid", UUID_QUALQUER, deB]) {
      const r = await obter(s, FIXA(id));
      expect(r.statusCode).toBe(404);
      expect(textoVisivel(r.body)).toContain(NAO_ACHADO);
    }
  });
});

describe("R9 POST Paguei da conta fixa", () => {
  it("grava a saída no mês da conta e volta ao início com PRG", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const r = await postarLogado(s, FIXA(conta), {
      mes: mesDe(0),
      valor: "1.480,50",
      forma: "pix",
      data: "",
      volta: "inicio",
    });
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe("/painel/financeiro?ok=pago");
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      tipo: "saiu",
      valor_centavos: 148050,
      forma: "pix",
      origem: "conta_fixa",
      conta_fixa_id: conta,
      referencia_mes: `${mesDe(0)}-01`,
      data: diaDeHoje(),
      autor_id: f.mundo().contaDonoA,
    });
  });

  it("volta=resultado leva ao resultado do mês; volta adulterada vai ao início", async () => {
    const s = await f.entrarComoDono();
    const a = await semearContaFixa(f.w.db, f.empresaA(), { nome: "Luz" });
    const b = await semearContaFixa(f.w.db, f.empresaA(), { nome: "Água" });
    const ra = await postarLogado(s, FIXA(a), {
      mes: mesDe(-1),
      valor: "100,00",
      forma: "dinheiro",
      volta: "resultado",
    });
    expect(localizacao(ra)).toBe(`/painel/financeiro/resultado?mes=${mesDe(-1)}&ok=pago`);
    const rb = await postarLogado(s, FIXA(b), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "dinheiro",
      volta: "https://exemplo.test/roubo",
    });
    expect(localizacao(rb)).toBe("/painel/financeiro?ok=pago");
  });

  it("paga o mês que vem (adiantado em um mês) e o mês anterior (atrasado)", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    for (const mes of [mesDe(1), mesDe(-1)]) {
      const r = await postarLogado(s, FIXA(conta), {
        mes,
        valor: "100,00",
        forma: "pix",
        volta: "inicio",
      });
      expect(r.statusCode).toBe(303);
      expect(localizacao(r)).toBe("/painel/financeiro?ok=pago");
    }
    const meses = (await lancamentosDe(f.w.db, f.empresaA())).map((l) => l.referencia_mes);
    expect(meses).toEqual([`${mesDe(1)}-01`, `${mesDe(-1)}-01`]);
  });

  it("data de ontem é aceita; data de mais de um ano atrás é recusada com a mensagem no campo", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const velha = await postarLogado(s, FIXA(conta), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      data: diaDeHoje(-400),
      volta: "inicio",
    });
    expect(velha.statusCode).toBe(400);
    expect(textoVisivel(velha.body)).toContain(
      "A data não pode ser no futuro nem de mais de um ano atrás.",
    );
    expect(r400Aberto(velha.body)).toBe(true);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    const ok = await postarLogado(s, FIXA(conta), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      data: diaDeHoje(-1),
      volta: "inicio",
    });
    expect(ok.statusCode).toBe(303);
    expect((await lancamentosDe(f.w.db, f.empresaA()))[0]?.data).toBe(diaDeHoje(-1));
  });

  it("valor e forma inválidos: 400 com as mensagens aprovadas e o formulário repovoado", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const casos: [string, string][] = [
      ["", "Digite o valor, por exemplo 80,00."],
      ["80.50", "Escreva o valor com vírgula para os centavos, por exemplo 80,50."],
      ["-5", "O valor não pode ser negativo."],
      ["0", "Digite um valor maior que zero."],
    ];
    for (const [digitado, mensagem] of casos) {
      const r = await postarLogado(s, FIXA(conta), {
        mes: mesDe(0),
        valor: digitado,
        forma: "pix",
        volta: "resultado",
      });
      expect(r.statusCode).toBe(400);
      expect(textoVisivel(r.body)).toContain(mensagem);
      expect(valorDoCampo(r.body, "valor")).toBe(digitado);
      expect(opcaoMarcada(r.body, "forma")).toBe("pix");
      expect(valorDoCampo(r.body, "volta")).toBe("resultado");
    }
    const semForma = await postarLogado(s, FIXA(conta), {
      mes: mesDe(0),
      valor: "10",
      volta: "inicio",
    });
    expect(semForma.statusCode).toBe(400);
    expect(textoVisivel(semForma.body)).toContain("Escolha como foi");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("ajuste 1: conta desativada, mês antes do começo e mês adiantado dão 409 com o texto aprovado e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const desativada = await semearContaFixa(f.w.db, f.empresaA(), { ativa: false });
    const inicio = `${mesDe(0)}-01`;
    const nova = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Internet",
      inicioMes: inicio,
    });
    const campos = (mes: string) => ({ mes, valor: "100,00", forma: "pix", volta: "inicio" });

    const r1 = await postarLogado(s, FIXA(desativada), campos(mesDe(0)));
    expect(r1.statusCode).toBe(409);
    expect(textoVisivel(r1.body)).toContain(
      "Você parou de cobrar esta conta. Para pagar, ative de novo em Ajustes.",
    );
    expect(r1.body).not.toContain('name="valor"');

    const r2 = await postarLogado(s, FIXA(nova), campos(mesDe(-1)));
    expect(r2.statusCode).toBe(409);
    expect(textoVisivel(r2.body)).toContain(
      `Esta conta só começa em ${nomeDoMes(inicio, anoAtual())}.`,
    );

    const r3 = await postarLogado(s, FIXA(nova), campos(mesDe(2)));
    expect(r3.statusCode).toBe(409);
    expect(textoVisivel(r3.body)).toContain("Só dá para pagar esta conta até o mês que vem.");

    for (const r of [r1, r2, r3]) {
      semDefeitos(r.body);
    }
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);

    // Reativada, a mesma conta passa a poder ser paga.
    await f.cad.ativarContaFixa(f.quem(), desativada, true);
    const ok = await postarLogado(s, FIXA(desativada), campos(mesDe(0)));
    expect(ok.statusCode).toBe(303);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });
});

describe("R9 toque duplo", () => {
  const campos = () => ({
    mes: mesDe(0),
    valor: "100,00",
    forma: "pix",
    data: "",
    volta: "inicio",
  });

  it("o segundo POST não grava e responde 303 com aviso calmo", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const primeiro = await postarLogado(s, FIXA(conta), campos());
    expect(localizacao(primeiro)).toBe("/painel/financeiro?ok=pago");
    const segundo = await postarLogado(s, FIXA(conta), campos());
    expect(segundo.statusCode).toBe(303);
    expect(localizacao(segundo)).toBe("/painel/financeiro?ok=ja_pago");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("o segundo toque com volta=resultado volta ao resultado, também com aviso calmo", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const c = { ...campos(), volta: "resultado" };
    await postarLogado(s, FIXA(conta), c);
    const segundo = await postarLogado(s, FIXA(conta), c);
    expect(localizacao(segundo)).toBe(`/painel/financeiro/resultado?mes=${mesDe(0)}&ok=ja_pago`);
  });

  it("vários POST ao mesmo tempo gravam uma vez só", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaFixa(f.w.db, f.empresaA());
    const respostas = await Promise.all(
      Array.from({ length: 6 }, () => postarLogado(s, FIXA(conta), campos())),
    );
    for (const r of respostas) {
      expect(r.statusCode).toBe(303);
    }
    expect(contarChaves(respostas)).toEqual({ pago: 1, ja_pago: 5 });
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });
});

describe("R10 GET Paguei da conta para pagar", () => {
  it("mostra o formulário com o valor previsto e o vencimento", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), {
      descricao: "Conserto do ar",
      valor: 20000,
    });
    const r = await obter(s, CONTA(conta));
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Paguei: Conserto do ar");
    expect(texto).toContain("Vence");
    expect(valorDoCampo(r.body, "valor")).toBe(centavosParaCampo(20000));
    expect(opcaoMarcada(r.body, "forma")).toBeNull();
    semDefeitos(r.body);
  });

  it("conta atrasada diz que venceu", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), { vencimento: diaDeHoje(-3) });
    const r = await obter(s, CONTA(conta));
    expect(textoVisivel(r.body)).toContain("Venceu");
  });

  it("descrição com HTML sai escapada", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: '<b>ar</b> & "x"' });
    const r = await obter(s, CONTA(conta));
    expect(r.body).not.toContain("<b>ar</b>");
    expect(r.body).toContain("&lt;b&gt;ar&lt;/b&gt; &amp; &quot;x&quot;");
  });

  it("conta já paga: 303 com aviso calmo", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA());
    await f.fin.pagarContaAvulsa(f.quem(), { contaId: conta, forma: "pix" });
    const r = await obter(s, CONTA(conta));
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe("/painel/financeiro?ok=ja_pago");
  });

  it("conta cancelada: 409 com a mensagem, sem formulário", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), { cancelada: true });
    const r = await obter(s, CONTA(conta));
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain("Esta conta foi cancelada e não pode ser paga.");
    expect(r.body).not.toContain('name="valor"');
    semDefeitos(r.body);
  });

  it("id que não é UUID, id desconhecido e conta de outra empresa: 404 'não achei'", async () => {
    const s = await f.entrarComoDono();
    await prepararCifra(f.empresaB());
    const deB = await semearContaAvulsa(f.w.db, f.empresaB());
    for (const id of ["nao-e-uuid", UUID_QUALQUER, deB]) {
      const r = await obter(s, CONTA(id));
      expect(r.statusCode).toBe(404);
      expect(textoVisivel(r.body)).toContain(NAO_ACHADO);
    }
  });
});

describe("R11 POST Paguei da conta para pagar", () => {
  it("grava o valor digitado (pode ser diferente do previsto) e volta ao início com PRG", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), { valor: 20000 });
    const r = await postarLogado(s, CONTA(conta), { valor: "180,00", forma: "dinheiro", data: "" });
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe("/painel/financeiro?ok=pago");
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      tipo: "saiu",
      valor_centavos: 18000,
      forma: "dinheiro",
      origem: "conta_avulsa",
      conta_avulsa_id: conta,
      data: diaDeHoje(),
      autor_id: f.mundo().contaDonoA,
    });
  });

  it("valor e forma inválidos: 400 com mensagem e formulário repovoado", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA());
    const r = await postarLogado(s, CONTA(conta), { valor: "oi", forma: "pix" });
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("Escreva o valor com vírgula");
    expect(valorDoCampo(r.body, "valor")).toBe("oi");
    expect(opcaoMarcada(r.body, "forma")).toBe("pix");
    const semForma = await postarLogado(s, CONTA(conta), { valor: "10" });
    expect(semForma.statusCode).toBe(400);
    expect(textoVisivel(semForma.body)).toContain("Escolha como foi");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("conta cancelada: 409 e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA(), { cancelada: true });
    const r = await postarLogado(s, CONTA(conta), { valor: "10,00", forma: "pix" });
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain("Esta conta foi cancelada e não pode ser paga.");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("toque duplo: o segundo POST responde 303 com aviso calmo e grava uma vez só", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA());
    const campos = { valor: "200,00", forma: "pix", data: "" };
    const primeiro = await postarLogado(s, CONTA(conta), campos);
    expect(localizacao(primeiro)).toBe("/painel/financeiro?ok=pago");
    const segundo = await postarLogado(s, CONTA(conta), campos);
    expect(segundo.statusCode).toBe(303);
    expect(localizacao(segundo)).toBe("/painel/financeiro?ok=ja_pago");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("vários POST ao mesmo tempo gravam uma vez só", async () => {
    const s = await f.entrarComoDono();
    const conta = await semearContaAvulsa(f.w.db, f.empresaA());
    const campos = { valor: "200,00", forma: "pix", data: "" };
    const respostas = await Promise.all(
      Array.from({ length: 6 }, () => postarLogado(s, CONTA(conta), campos)),
    );
    for (const r of respostas) {
      expect(r.statusCode).toBe(303);
    }
    expect(contarChaves(respostas)).toEqual({ pago: 1, ja_pago: 5 });
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });
});

describe("R8 a R11: segurança", () => {
  it("POST sem _csrf: 403 e nada gravado (conta fixa e conta para pagar)", async () => {
    const s = await f.entrarComoDono();
    const fixa = await semearContaFixa(f.w.db, f.empresaA());
    const avulsa = await semearContaAvulsa(f.w.db, f.empresaA());
    const a = await postarForm(s, FIXA(fixa), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      volta: "inicio",
    });
    const b = await postarForm(s, CONTA(avulsa), { valor: "100,00", forma: "pix" });
    expect(a.statusCode).toBe(403);
    expect(b.statusCode).toBe(403);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("funcionário: 404 idêntico ao de um endereço que não existe, GET e POST, nada gravado", async () => {
    const fixa = await semearContaFixa(f.w.db, f.empresaA());
    const avulsa = await semearContaAvulsa(f.w.db, f.empresaA());
    const func = await f.entrarComoFuncionario();
    for (const url of [FIXA(fixa), CONTA(avulsa)]) {
      const get = await obter(func, url);
      expect(get.statusCode).toBe(404);
      expect(get.body).toBe(paginaNaoEncontrada());
      const post = await postarLogado(func, url, {
        mes: mesDe(0),
        valor: "100,00",
        forma: "pix",
        volta: "inicio",
      });
      expect(post.statusCode).toBe(404);
      expect(post.body).toBe(paginaNaoEncontrada());
    }
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("dono de outra empresa: 404 'não achei' no POST e nada gravado em nenhuma das duas", async () => {
    const fixa = await semearContaFixa(f.w.db, f.empresaA());
    const avulsa = await semearContaAvulsa(f.w.db, f.empresaA());
    const b = await f.entrarComoDono("dono@b.test");
    const r1 = await postarLogado(b, FIXA(fixa), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      volta: "inicio",
    });
    const r2 = await postarLogado(b, CONTA(avulsa), { valor: "100,00", forma: "pix" });
    for (const r of [r1, r2]) {
      expect(r.statusCode).toBe(404);
      expect(textoVisivel(r.body)).toContain(NAO_ACHADO);
    }
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(0);
  });

  it("a empresa não vem do formulário: campo empresa_id no corpo é ignorado", async () => {
    const s = await f.entrarComoDono();
    const fixa = await semearContaFixa(f.w.db, f.empresaA());
    const r = await postarLogado(s, FIXA(fixa), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      volta: "inicio",
      empresa_id: f.empresaB(),
    });
    expect(r.statusCode).toBe(303);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(0);
  });

  it("admin atuando paga, e o autor é o admin", async () => {
    const { s, contaId } = await f.entrarComoAdmin();
    const fixa = await semearContaFixa(f.w.db, f.empresaA());
    const avulsa = await semearContaAvulsa(f.w.db, f.empresaA());
    expect((await obter(s, FIXA(fixa))).statusCode).toBe(200);
    expect((await obter(s, CONTA(avulsa))).statusCode).toBe(200);
    const a = await postarLogado(s, FIXA(fixa), {
      mes: mesDe(0),
      valor: "100,00",
      forma: "pix",
      volta: "inicio",
    });
    const b = await postarLogado(s, CONTA(avulsa), { valor: "100,00", forma: "pix" });
    expect(a.statusCode).toBe(303);
    expect(b.statusCode).toBe(303);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(2);
    expect(linhas.every((l) => l.autor_id === contaId)).toBe(true);
  });
});

/** A seção "Mais opções" veio aberta (há erro dentro dela). */
function r400Aberto(corpo: string): boolean {
  return /<details[^>]*\sopen/.test(corpo);
}
