import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { centavosParaCampo } from "../src/dominio/dinheiro.ts";
import { paginaNaoEncontrada } from "../src/web/layout.ts";
import { comoDonoAtor } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  diaDeHoje,
  extrairCsrf,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearAtendimento,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";
import { abrirConversa, proporOk, secretariaDe, telefoneTeste } from "./ajudantes/secretaria.ts";

/**
 * Fatia 2.5b-1, etapa 3b: Recebido (R6 e R7), `/painel/financeiro/receber/:agendamentoId`.
 * Banco real. Decisões do Felipe: atendimento de outro dia vem com a DATA DO ATENDIMENTO marcada
 * (o dono pode trocar) e data antes do atendimento é recusada (min/max no campo e no serviço).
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

const RECEBER = (id: string) => `/painel/financeiro/receber/${id}`;
const UUID_QUALQUER = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";

/** O 404 "não achei" do Recebido (id da URL que não é um atendimento deste dono). */
const NAO_ACHADO = "Atendimento não encontrado";

function semDefeitos(corpo: string): void {
  expect(corpo).not.toContain("<script");
  expect(corpo).not.toContain('style="');
  expect(palavraProibidaEm(textoVisivel(corpo))).toBeNull();
}

function localizacao(r: { headers: Record<string, unknown> }): string {
  return String(r.headers.location);
}

/**
 * Um atendimento "de teste" (selo "teste") de ontem. A secretária só marca no futuro e um
 * agendamento não pode ser movido direto no banco (agendamento_imutavel); então a proposta de
 * uma conversa do simulador é fechada como confirmada apontando para um atendimento de ontem
 * semeado direto. É o vínculo que a consulta de "teste" usa (mesmo caminho do teste do início).
 */
async function atendimentoDeTeste(): Promise<string> {
  const s = secretariaDe(f.w.db);
  const m = f.mundo().m;
  const conversa = await abrirConversa(s, m.empresa, {
    canal: "simulador",
    telefone: telefoneTeste(7),
  });
  const { propostaId } = await proporOk(s, m, conversa, diaDeHoje(4), "10:00");
  const ag = await semearAtendimento(f.w.db, f.cenario(), {
    dia: diaDeHoje(-1),
    ini: "10:00",
    fim: "10:30",
  });
  await comoDonoAtor(f.w.db.dono, m.empresa, f.w.db.ator, async (c) => {
    await c.query(
      `UPDATE public.propostas_agendamento
          SET estado = 'confirmada', agendamento_id = $2, resolvida_em = now()
        WHERE id = $1`,
      [propostaId, ag],
    );
  });
  return ag;
}

describe("R6 GET Recebido: o formulário", () => {
  it("mostra o resumo, o preço já preenchido e nenhuma forma marcada", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), {
      ini: "10:00",
      fim: "10:30",
      preco: 8000,
      cliente: "Maria da Silva",
    });
    const hoje = diaDeHoje();
    const r = await obter(s, `${RECEBER(ag)}?dia=${hoje}`);
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Recebido");
    expect(texto).toContain("Maria da Silva");
    expect(texto).toContain("10:00");
    expect(texto).toContain("R$ 80,00");
    expect(valorDoCampo(r.body, "valor")).toBe(centavosParaCampo(8000));
    expect(opcaoMarcada(r.body, "forma")).toBeNull();
    expect(valorDoCampo(r.body, "dia")).toBe(hoje);
    expect(valorDoCampo(r.body, "data")).toBe("");
    expect(r.body).not.toMatch(/<details[^>]*\sopen/);
    expect(extrairCsrf(r.body)).not.toBe("");
    semDefeitos(r.body);
  });

  it("atendimento de outro dia vem com a data do atendimento marcada, aberta e com min e max", async () => {
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: ontem });
    const r = await obter(s, `${RECEBER(ag)}?dia=${ontem}`);
    expect(r.statusCode).toBe(200);
    expect(valorDoCampo(r.body, "data")).toBe(ontem);
    expect(r.body).toMatch(/<details[^>]*\sopen/);
    const campo = /<input type="date"[^>]*>/.exec(r.body)?.[0] ?? "";
    expect(campo).toContain(`min="${ontem}"`);
    expect(campo).toContain(`max="${diaDeHoje()}"`);
    expect(valorDoCampo(r.body, "dia")).toBe(ontem);
    semDefeitos(r.body);
  });

  it("nome do cliente com HTML sai escapado", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { cliente: '<b>Zé</b> & "Cia"' });
    const r = await obter(s, `${RECEBER(ag)}?dia=${diaDeHoje()}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("<b>Zé</b>");
    expect(r.body).toContain("&lt;b&gt;Zé&lt;/b&gt; &amp; &quot;Cia&quot;");
  });

  it("sem o dia na URL (ou com lixo), olha o dia de hoje", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    expect((await obter(s, RECEBER(ag))).statusCode).toBe(200);
    expect((await obter(s, `${RECEBER(ag)}?dia=lixo`)).statusCode).toBe(200);
  });

  it("atendimento que não está no dia pedido, id que não é UUID e id desconhecido: 404 'não achei'", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: diaDeHoje(-1) });
    for (const url of [
      `${RECEBER(ag)}?dia=${diaDeHoje()}`,
      RECEBER("nao-e-uuid"),
      RECEBER(UUID_QUALQUER),
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode).toBe(404);
      expect(textoVisivel(r.body)).toContain(NAO_ACHADO);
    }
  });

  it("já recebido: 303 para o início com o aviso informativo", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    await f.fin.receberAtendimento(f.quem(), { agendamentoId: ag, forma: "pix" });
    const hoje = diaDeHoje();
    const r = await obter(s, `${RECEBER(ag)}?dia=${hoje}`);
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe(`/painel/financeiro?dia=${hoje}&ok=ja_recebido`);
  });

  it("atendimento de teste: explica e não tem formulário", async () => {
    const s = await f.entrarComoDono();
    const ag = await atendimentoDeTeste();
    const r = await obter(s, `${RECEBER(ag)}?dia=${diaDeHoje(-1)}`);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("Este atendimento é de teste e não pode ser recebido.");
    expect(r.body).not.toContain('name="valor"');
    expect(r.body).not.toMatch(/<form method="post" action="\/painel\/financeiro\/receber/);
    semDefeitos(r.body);
  });
});

describe("R7 POST Recebido: gravar", () => {
  it("grava o valor corrigido (desconto) e volta ao início com PRG", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { preco: 8000 });
    const hoje = diaDeHoje();
    const r = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "70,00",
      forma: "pix",
      data: "",
    });
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe(`/painel/financeiro?dia=${hoje}&ok=recebido`);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      tipo: "entrou",
      valor_centavos: 7000,
      forma: "pix",
      origem: "atendimento",
      agendamento_id: ag,
      data: hoje,
      autor_id: f.mundo().contaDonoA,
    });
  });

  it("atendimento de ontem com a data do atendimento: grava na data de ontem", async () => {
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: ontem });
    const r = await postarLogado(s, RECEBER(ag), {
      dia: ontem,
      valor: "50,00",
      forma: "dinheiro",
      data: ontem,
    });
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe(`/painel/financeiro?dia=${ontem}&ok=recebido`);
    expect((await lancamentosDe(f.w.db, f.empresaA()))[0]?.data).toBe(ontem);
  });

  it("atendimento de ontem sem data (o dono limpou o campo): grava em hoje", async () => {
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: ontem });
    const r = await postarLogado(s, RECEBER(ag), {
      dia: ontem,
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(r.statusCode).toBe(303);
    expect((await lancamentosDe(f.w.db, f.empresaA()))[0]?.data).toBe(diaDeHoje());
  });

  it("ajuste 3: data antes do atendimento é recusada com a mensagem aprovada e nada é gravado", async () => {
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const anteontem = diaDeHoje(-2);
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: ontem });
    const r = await postarLogado(s, RECEBER(ag), {
      dia: ontem,
      valor: "50,00",
      forma: "pix",
      data: anteontem,
    });
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain(
      `O dia do recebimento não pode ser antes do dia do atendimento (${ontem.slice(8, 10)}/${ontem.slice(5, 7)}).`,
    );
    // O formulário volta preenchido, com a data à vista e a mensagem junto do campo.
    expect(valorDoCampo(r.body, "valor")).toBe("50,00");
    expect(opcaoMarcada(r.body, "forma")).toBe("pix");
    expect(valorDoCampo(r.body, "data")).toBe(anteontem);
    expect(r.body).toMatch(/<details[^>]*\sopen/);
    expect(r.body).toContain('class="pn-erro-campo"');
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    semDefeitos(r.body);
  });

  it("data futura e data inválida: 400 com a mensagem no campo", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const hoje = diaDeHoje();
    const futura = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: diaDeHoje(3),
    });
    expect(futura.statusCode).toBe(400);
    expect(textoVisivel(futura.body)).toContain(
      "A data não pode ser no futuro nem de mais de um ano atrás.",
    );
    const lixo = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: "31/02/2026",
    });
    expect(lixo.statusCode).toBe(400);
    expect(textoVisivel(lixo.body)).toContain("Escolha uma data válida.");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("valor e forma inválidos: 400 com as mensagens aprovadas e o formulário repovoado", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const hoje = diaDeHoje();
    const casos: [string, string][] = [
      ["", "Digite o valor, por exemplo 80,00."],
      ["80.50", "Escreva o valor com vírgula para os centavos, por exemplo 80,50."],
      ["-1", "O valor não pode ser negativo."],
      ["0", "Digite um valor maior que zero."],
      ["2.000.000,00", "O valor é alto demais. O máximo é R$ 1.000.000,00."],
    ];
    for (const [digitado, mensagem] of casos) {
      const r = await postarLogado(s, RECEBER(ag), {
        dia: hoje,
        valor: digitado,
        forma: "pix",
        data: "",
      });
      expect(r.statusCode).toBe(400);
      expect(textoVisivel(r.body)).toContain(mensagem);
      expect(valorDoCampo(r.body, "valor")).toBe(digitado);
      expect(opcaoMarcada(r.body, "forma")).toBe("pix");
    }
    const semForma = await postarLogado(s, RECEBER(ag), { dia: hoje, valor: "10", data: "" });
    expect(semForma.statusCode).toBe(400);
    expect(textoVisivel(semForma.body)).toContain("Escolha como foi");
    expect(valorDoCampo(semForma.body, "valor")).toBe("10");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("atendimento de teste: 409 com a explicação e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const ag = await atendimentoDeTeste();
    const r = await postarLogado(s, RECEBER(ag), {
      dia: diaDeHoje(-1),
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain("Este atendimento é de teste e não pode ser recebido.");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("atendimento de amanhã não está na lista de hoje: 404 e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: diaDeHoje(1) });
    const r = await postarLogado(s, RECEBER(ag), {
      dia: diaDeHoje(),
      valor: "50,00",
      forma: "pix",
    });
    expect(r.statusCode).toBe(404);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });
});

describe("R7 toque duplo", () => {
  it("o segundo POST não grava e responde 303 com aviso calmo (nunca vermelho)", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const hoje = diaDeHoje();
    const campos = { dia: hoje, valor: "50,00", forma: "pix", data: "" };
    const primeiro = await postarLogado(s, RECEBER(ag), campos);
    expect(localizacao(primeiro)).toBe(`/painel/financeiro?dia=${hoje}&ok=recebido`);
    const segundo = await postarLogado(s, RECEBER(ag), campos);
    expect(segundo.statusCode).toBe(303);
    expect(localizacao(segundo)).toBe(`/painel/financeiro?dia=${hoje}&ok=ja_recebido`);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("vários POST ao mesmo tempo gravam uma vez só", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const campos = { dia: diaDeHoje(), valor: "50,00", forma: "pix", data: "" };
    const respostas = await Promise.all(
      Array.from({ length: 6 }, () => postarLogado(s, RECEBER(ag), campos)),
    );
    for (const r of respostas) {
      expect(r.statusCode).toBe(303);
    }
    const chaves = respostas.map((r) => /ok=([a-z_]+)$/.exec(localizacao(r))?.[1]);
    expect(chaves.filter((c) => c === "recebido")).toHaveLength(1);
    expect(chaves.filter((c) => c === "ja_recebido")).toHaveLength(5);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
  });

  it("o aviso do segundo toque no início é informativo (ok), não de erro", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const campos = { dia: diaDeHoje(), valor: "50,00", forma: "pix", data: "" };
    await postarLogado(s, RECEBER(ag), campos);
    const segundo = await postarLogado(s, RECEBER(ag), campos);
    const tela = await obter(s, localizacao(segundo));
    // O início é de outra etapa: se ele já mostra o aviso, a classe é a informativa.
    const avisos = avisosDe(tela.body);
    expect(avisos.map((a) => a.classe)).not.toContain("erro");
  });
});

describe("R7 taxa do cartão: conferir antes de gravar", () => {
  async function comTaxa(): Promise<void> {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: 499 });
  }

  it("cartão com taxa, sem confirmar: mostra a conferência e não grava", async () => {
    await comTaxa();
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { preco: 10000 });
    const hoje = diaDeHoje();
    const r = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "100,00",
      forma: "cartao_credito",
      data: "",
    });
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Você recebeu R$ 100,00 no cartão de crédito.");
    expect(texto).toContain("A maquininha fica com R$ 4,99.");
    expect(texto).toContain("Para você, entra R$ 95,01.");
    expect(r.body).toContain('name="acao" value="confirmar"');
    expect(r.body).toContain('name="acao" value="corrigir"');
    expect(valorDoCampo(r.body, "dia")).toBe(hoje);
    expect(valorDoCampo(r.body, "valor")).toBe("100,00");
    expect(valorDoCampo(r.body, "forma")).toBe("cartao_credito");
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    semDefeitos(r.body);
  });

  it("'Corrigir' volta ao formulário preenchido, sem gravar", async () => {
    await comTaxa();
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { preco: 10000 });
    const r = await postarLogado(s, RECEBER(ag), {
      dia: diaDeHoje(),
      valor: "100,00",
      forma: "cartao_credito",
      data: "",
      acao: "corrigir",
    });
    expect(r.statusCode).toBe(200);
    expect(valorDoCampo(r.body, "valor")).toBe("100,00");
    expect(opcaoMarcada(r.body, "forma")).toBe("cartao_credito");
    expect(textoVisivel(r.body)).not.toContain("A maquininha fica com");
    expect(avisosDe(r.body)).toEqual([]);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("'Confirmar' grava a entrada e a taxa como saída", async () => {
    await comTaxa();
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario(), { preco: 10000 });
    const hoje = diaDeHoje();
    const r = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "100,00",
      forma: "cartao_credito",
      data: "",
      acao: "confirmar",
    });
    expect(r.statusCode).toBe(303);
    expect(localizacao(r)).toBe(`/painel/financeiro?dia=${hoje}&ok=recebido_com_taxa`);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas.map((l) => [l.tipo, l.valor_centavos, l.origem])).toEqual([
      ["entrou", 10000, "atendimento"],
      ["saiu", 499, "taxa_cartao"],
    ]);
  });

  it("atendimento de ontem no cartão: a data de ontem atravessa GET, conferência e Confirmar (e o segundo Confirmar não duplica)", async () => {
    await comTaxa();
    const s = await f.entrarComoDono();
    const ontem = diaDeHoje(-1);
    const ag = await semearAtendimento(f.w.db, f.cenario(), { dia: ontem, preco: 10000 });
    const tela = await obter(s, `${RECEBER(ag)}?dia=${ontem}`);
    expect(tela.statusCode).toBe(200);
    expect(valorDoCampo(tela.body, "data")).toBe(ontem);
    const corpo = {
      dia: ontem,
      valor: "100,00",
      forma: "cartao_credito",
      data: ontem,
    };
    const conferencia = await postarLogado(s, RECEBER(ag), corpo);
    expect(conferencia.statusCode).toBe(200);
    expect(textoVisivel(conferencia.body)).toContain("A maquininha fica com R$ 4,99.");
    expect(valorDoCampo(conferencia.body, "data")).toBe(ontem);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    const confirmar = await postarLogado(s, RECEBER(ag), { ...corpo, acao: "confirmar" });
    expect(confirmar.statusCode).toBe(303);
    expect(localizacao(confirmar)).toBe(`/painel/financeiro?dia=${ontem}&ok=recebido_com_taxa`);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas.map((l) => [l.tipo, l.valor_centavos, l.origem, l.data])).toEqual([
      ["entrou", 10000, "atendimento", ontem],
      ["saiu", 499, "taxa_cartao", ontem],
    ]);
    const repetido = await postarLogado(s, RECEBER(ag), { ...corpo, acao: "confirmar" });
    expect(repetido.statusCode).toBe(303);
    expect(localizacao(repetido)).toBe(`/painel/financeiro?dia=${ontem}&ok=ja_recebido`);
    const depois = await lancamentosDe(f.w.db, f.empresaA());
    expect(depois.filter((l) => l.tipo === "entrou")).toHaveLength(1);
    expect(depois.filter((l) => l.origem === "taxa_cartao")).toHaveLength(1);
    expect(depois).toHaveLength(2);
  });

  it("Pix e taxa em branco não passam pela conferência", async () => {
    await comTaxa();
    const s = await f.entrarComoDono();
    const ag1 = await semearAtendimento(f.w.db, f.cenario(), { ini: "09:00", fim: "09:30" });
    const hoje = diaDeHoje();
    const pix = await postarLogado(s, RECEBER(ag1), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(pix.statusCode).toBe(303);
    await f.cad.salvarTaxas(f.quem(), { debitoBp: null, creditoBp: null });
    const ag2 = await semearAtendimento(f.w.db, f.cenario(), { ini: "11:00", fim: "11:30" });
    const semTaxa = await postarLogado(s, RECEBER(ag2), {
      dia: hoje,
      valor: "50,00",
      forma: "cartao_debito",
      data: "",
    });
    expect(semTaxa.statusCode).toBe(303);
    expect(localizacao(semTaxa)).toBe(`/painel/financeiro?dia=${hoje}&ok=recebido`);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(2);
  });
});

describe("R6 e R7: segurança", () => {
  it("POST sem _csrf: 403 e nada gravado", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const r = await postarForm(s, RECEBER(ag), {
      dia: diaDeHoje(),
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(r.statusCode).toBe(403);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
  });

  it("funcionário: 404 idêntico ao de um endereço que não existe, GET e POST, nada gravado", async () => {
    const dono = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const func = await f.entrarComoFuncionario();
    const hoje = diaDeHoje();
    const get = await obter(func, `${RECEBER(ag)}?dia=${hoje}`);
    expect(get.statusCode).toBe(404);
    expect(get.body).toBe(paginaNaoEncontrada());
    const post = await postarLogado(func, RECEBER(ag), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(post.statusCode).toBe(404);
    expect(post.body).toBe(paginaNaoEncontrada());
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    expect((await obter(dono, `${RECEBER(ag)}?dia=${hoje}`)).statusCode).toBe(200);
  });

  it("dono de outra empresa: 404 'não achei' no GET e no POST, e nada gravado", async () => {
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const b = await f.entrarComoDono("dono@b.test");
    const hoje = diaDeHoje();
    const get = await obter(b, `${RECEBER(ag)}?dia=${hoje}`);
    expect(get.statusCode).toBe(404);
    expect(textoVisivel(get.body)).toContain(NAO_ACHADO);
    const post = await postarLogado(b, RECEBER(ag), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(post.statusCode).toBe(404);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(0);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(0);
  });

  it("a empresa não vem do formulário: campo empresa_id no corpo é ignorado", async () => {
    const s = await f.entrarComoDono();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const r = await postarLogado(s, RECEBER(ag), {
      dia: diaDeHoje(),
      valor: "50,00",
      forma: "pix",
      data: "",
      empresa_id: f.empresaB(),
      empresaId: f.empresaB(),
    });
    expect(r.statusCode).toBe(303);
    expect(await lancamentosDe(f.w.db, f.empresaA())).toHaveLength(1);
    expect(await lancamentosDe(f.w.db, f.empresaB())).toHaveLength(0);
  });

  it("admin atuando recebe, e o autor é o admin", async () => {
    const { s, contaId } = await f.entrarComoAdmin();
    const ag = await semearAtendimento(f.w.db, f.cenario());
    const hoje = diaDeHoje();
    const get = await obter(s, `${RECEBER(ag)}?dia=${hoje}`);
    expect(get.statusCode).toBe(200);
    const r = await postarLogado(s, RECEBER(ag), {
      dia: hoje,
      valor: "50,00",
      forma: "pix",
      data: "",
    });
    expect(r.statusCode).toBe(303);
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.autor_id).toBe(contaId);
  });
});
