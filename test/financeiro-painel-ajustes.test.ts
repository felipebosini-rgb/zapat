import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nomeDoMes } from "../src/web/financeiro-comum.ts";
import { prepararCifra } from "./ajudantes/agenda.ts";
import {
  type AmbienteFinanceiroWeb,
  abrirAmbienteFinanceiroWeb,
  avisosDe,
  diaDeHoje,
  EMAIL_DONO_B,
  fecharAmbienteFinanceiroWeb,
  lancamentosDe,
  mesDe,
  obter,
  opcaoMarcada,
  palavraProibidaEm,
  postarForm,
  postarLogado,
  recomecarFinanceiroWeb,
  semearCategoria,
  semearContaAvulsa,
  semearContaFixa,
  textoVisivel,
  valorDoCampo,
} from "./ajudantes/financeiro-web.ts";

/**
 * Fatia 2.5b-2, etapa 2: Ajustes do financeiro, parte 1 (A1 a A7): painel, contas fixas e contas
 * para pagar. Banco real: toque duplo, CSRF, funcionário, administrador, outra empresa e as
 * frases de cada recusa.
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
const FIXA_NOVA = `${A}/fixas/nova`;
const CONTA_NOVA = `${A}/contas/nova`;
const FIXA = (id: string) => `${A}/fixas/${id}`;
const CONTA = (id: string) => `${A}/contas/${id}`;
const UUID_QUALQUER = "0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d99";
const NAO_ACHADO = "Conta não encontrada";

function semDefeitos(corpo: string): void {
  expect(corpo).not.toContain("<script");
  expect(corpo).not.toContain('style="');
  expect(palavraProibidaEm(textoVisivel(corpo))).toBeNull();
}

function local(r: { headers: Record<string, unknown> }): string {
  return String(r.headers.location);
}

function fixaCampos(o: Record<string, string> = {}): Record<string, string> {
  return {
    nome: "Aluguel",
    categoria: "p:aluguel",
    dia: "5",
    valor: "1.500,00",
    comeca: "este_mes",
    ...o,
  };
}

function contaCampos(pedido: string, o: Record<string, string> = {}): Record<string, string> {
  return {
    descricao: "Conserto do ar",
    categoria: "p:outras_saidas",
    valor: "200,00",
    vencimento: diaDeHoje(5),
    pedido,
    ...o,
  };
}

async function pedidoDe(s: Awaited<ReturnType<typeof f.entrarComoDono>>): Promise<string> {
  const r = await obter(s, CONTA_NOVA);
  const v = valorDoCampo(r.body, "pedido");
  expect(v).toMatch(/^[0-9a-f-]{36}$/);
  return v ?? "";
}

const fixas = () => f.cad.listarContasFixas(f.quem());
const contas = () => f.cad.listarContasAvulsas(f.quem());

describe("A1 painel de Ajustes", () => {
  it("vazio: mostra os quatro cartões e as frases de vazio", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, A);
    expect(r.statusCode).toBe(200);
    const t = textoVisivel(r.body);
    for (const frase of [
      "Contas fixas",
      "Nenhuma conta fixa guardada ainda.",
      "Contas para pagar",
      "Nenhuma conta para pagar agora.",
      "Tipos de entrada e de gasto",
      "Taxa da maquininha",
    ]) {
      expect(t).toContain(frase);
    }
    semDefeitos(r.body);
  });

  it("lista contas fixas ativas e paradas, e a taxa atual", async () => {
    await f.cad.salvarTaxas(f.quem(), { debitoBp: 199, creditoBp: null });
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "Aluguel da sala" });
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "Internet velha", ativa: false });
    const s = await f.entrarComoDono();
    const r = await obter(s, A);
    const t = textoVisivel(r.body);
    expect(t).toContain("Aluguel da sala");
    expect(t).toContain("Paradas");
    expect(t).toContain("Internet velha");
    expect(t).toContain("Voltar a cobrar");
    expect(t).toContain("Parar de cobrar");
    expect(t).toMatch(/Cartão de débito\s*1,99 %/);
    expect(t).toMatch(/Cartão de crédito\s*em branco/);
    semDefeitos(r.body);
  });

  it("contas abertas ficam à vista; pagas e canceladas ficam em 'Ver pagas e canceladas'", async () => {
    const aberta = await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: "Boleto aberto" });
    await semearContaAvulsa(f.w.db, f.empresaA(), {
      descricao: "Boleto atrasado",
      vencimento: diaDeHoje(-3),
    });
    const paga = await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: "Boleto pago" });
    await semearContaAvulsa(f.w.db, f.empresaA(), {
      descricao: "Boleto cancelado",
      cancelada: true,
    });
    await f.fin.pagarContaAvulsa(f.quem(), { contaId: paga, forma: "pix" });
    const s = await f.entrarComoDono();
    const r = await obter(s, A);
    const fora = r.body.replace(/<details[\s\S]*?<\/details>/g, "");
    expect(textoVisivel(fora)).toContain("Boleto aberto");
    expect(textoVisivel(fora)).toContain("Boleto atrasado");
    expect(textoVisivel(fora)).not.toContain("Boleto pago");
    expect(textoVisivel(fora)).not.toContain("Boleto cancelado");
    const dentro = /<details[\s\S]*?<\/details>/.exec(r.body)?.[0] ?? "";
    expect(textoVisivel(dentro)).toContain("Ver pagas e canceladas");
    expect(textoVisivel(dentro)).toContain("Boleto pago");
    expect(textoVisivel(dentro)).toContain("Boleto cancelado");
    expect(r.body).toContain(CONTA(aberta));
  });

  it("não mostra contas de outra empresa", async () => {
    await semearContaFixa(f.w.db, f.empresaB(), { nome: "Fixa da oficina" });
    await prepararCifra(f.empresaB());
    await semearContaAvulsa(f.w.db, f.empresaB(), { descricao: "Conta da oficina" });
    const s = await f.entrarComoDono();
    const t = textoVisivel((await obter(s, A)).body);
    expect(t).not.toContain("oficina");
  });

  it("?ok= mostra a frase aprovada; chave desconhecida não mostra nada", async () => {
    const s = await f.entrarComoDono();
    const ok = await obter(s, `${A}?ok=fixa_criada`);
    expect(avisosDe(ok.body).map((a) => a.texto)).toContain("Pronto. A conta fixa foi guardada.");
    const lixo = await obter(s, `${A}?ok=<b>x</b>`);
    expect(avisosDe(lixo.body)).toHaveLength(0);
  });
});

describe("A2 criar conta fixa", () => {
  it("GET mostra o formulário com 'Este mês' marcado e CSRF", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, FIXA_NOVA);
    expect(r.statusCode).toBe(200);
    expect(opcaoMarcada(r.body, "comeca")).toBe("este_mes");
    expect(r.body).toContain('name="_csrf"');
    expect(textoVisivel(r.body)).toContain("Em mês mais curto, vale o último dia.");
    semDefeitos(r.body);
  });

  it("grava, começa este mês e volta com PRG", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, FIXA_NOVA, fixaCampos());
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${A}?ok=fixa_criada`);
    const [c] = await fixas();
    expect(c).toMatchObject({
      nome: "Aluguel",
      diaVencimento: 5,
      valorAproximadoCentavos: 150000,
      ativa: true,
    });
    expect(c?.inicioMes).toBe(`${mesDe(0)}-01`);
  });

  it("'Mês que vem' grava o começo no mês seguinte; valor em branco fica sem valor", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, FIXA_NOVA, fixaCampos({ comeca: "mes_que_vem", valor: "" }));
    expect(r.statusCode).toBe(303);
    const [c] = await fixas();
    expect(c?.inicioMes).toBe(`${mesDe(1)}-01`);
    expect(c?.valorAproximadoCentavos).toBeNull();
  });

  it("recusas: cada campo com a frase certa, 400 e valores repopulados", async () => {
    const s = await f.entrarComoDono();
    const casos: [Record<string, string>, string][] = [
      [{ nome: "" }, "Escreva o nome da conta"],
      [{ categoria: "" }, "Escolha do que é esta conta."],
      [{ dia: "" }, "Escolha o dia do vencimento, de 1 a 31."],
      [{ dia: "32" }, "Escolha o dia do vencimento, de 1 a 31."],
      [{ valor: "abc" }, ""],
      [{ comeca: "outro" }, "Escolha se a conta começa neste mês ou no mês que vem."],
    ];
    for (const [mudanca, frase] of casos) {
      const r = await postarLogado(s, FIXA_NOVA, fixaCampos({ nome: "Luz", ...mudanca }));
      expect(r.statusCode).toBe(400);
      if (frase !== "") {
        expect(textoVisivel(r.body)).toContain(frase);
      }
      expect(r.body).toContain("pn-erro-campo");
      if (mudanca.nome === undefined) {
        expect(valorDoCampo(r.body, "nome")).toBe("Luz");
      }
      semDefeitos(r.body);
    }
    expect(await fixas()).toHaveLength(0);
  });

  it("nome repetido (toque duplo): 409 com a frase calma, uma só conta", async () => {
    const s = await f.entrarComoDono();
    expect((await postarLogado(s, FIXA_NOVA, fixaCampos())).statusCode).toBe(303);
    const r = await postarLogado(s, FIXA_NOVA, fixaCampos({ nome: "aluguel" }));
    expect(r.statusCode).toBe(409);
    expect(textoVisivel(r.body)).toContain("Se você tocou duas vezes, ela já foi guardada.");
    expect(await fixas()).toHaveLength(1);
  });

  it("tipo do dono serve como 'do que é'; tipo de entrada é recusado", async () => {
    const saida = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "saiu",
      nome: "Café da equipe",
    });
    const entrada = await semearCategoria(f.w.db, f.empresaA(), {
      tipo: "entrou",
      nome: "Venda de bolo",
    });
    const s = await f.entrarComoDono();
    expect(
      (await postarLogado(s, FIXA_NOVA, fixaCampos({ categoria: `c:${saida}` }))).statusCode,
    ).toBe(303);
    const r = await postarLogado(
      s,
      FIXA_NOVA,
      fixaCampos({ nome: "Outra", categoria: `c:${entrada}` }),
    );
    expect(r.statusCode).toBe(400);
    expect(await fixas()).toHaveLength(1);
  });
});

describe("A3 mudar conta fixa e A4 parar/voltar", () => {
  it("GET repopula o formulário, diz 'Vale desde' e não tem o campo 'começa'", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Luz",
      dia: 12,
      valorAproximado: 30000,
      inicioMes: "2026-03-01",
    });
    const s = await f.entrarComoDono();
    const r = await obter(s, FIXA(id));
    expect(r.statusCode).toBe(200);
    expect(valorDoCampo(r.body, "nome")).toBe("Luz");
    expect(valorDoCampo(r.body, "valor")).toBe("300,00");
    expect(r.body).not.toContain('name="comeca"');
    const t = textoVisivel(r.body);
    expect(t).toContain(`Vale desde ${nomeDoMes("2026-03-01", Number(diaDeHoje().slice(0, 4)))}`);
    expect(t).toContain("Mudar aqui não muda os meses já pagos.");
    semDefeitos(r.body);
  });

  it("editar não muda o pagamento já feito", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), { valorAproximado: 150000 });
    await f.fin.pagarContaFixa(f.quem(), {
      contaFixaId: id,
      mes: mesDe(0),
      valorCentavos: 150000,
      forma: "pix",
    });
    const s = await f.entrarComoDono();
    const r = await postarLogado(
      s,
      FIXA(id),
      fixaCampos({ valor: "1.700,00", nome: "Aluguel novo" }),
    );
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${A}?ok=fixa_mudada`);
    const [c] = await fixas();
    expect(c).toMatchObject({ nome: "Aluguel novo", valorAproximadoCentavos: 170000 });
    const linhas = await lancamentosDe(f.w.db, f.empresaA());
    expect(linhas).toHaveLength(1);
    expect(Number(linhas[0]?.valor_centavos)).toBe(150000);
  });

  it("não deixa mudar o começo: o campo 'comeca' enviado é ignorado", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), { inicioMes: "2026-03-01" });
    const s = await f.entrarComoDono();
    await postarLogado(s, FIXA(id), fixaCampos({ comeca: "mes_que_vem" }));
    expect((await fixas())[0]?.inicioMes).toBe("2026-03-01");
  });

  it("erro na edição: 400, frase no campo, formulário de edição de volta", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, FIXA(id), fixaCampos({ nome: "" }));
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("Escreva o nome da conta");
    expect(r.body).not.toContain('name="comeca"');
  });

  it("tipo parado que a conta usa continua nas escolhas, com '(parado)'", async () => {
    const tipo = await semearCategoria(f.w.db, f.empresaA(), { tipo: "saiu", nome: "Antigo" });
    const s = await f.entrarComoDono();
    await postarLogado(s, FIXA_NOVA, fixaCampos({ categoria: `c:${tipo}` }));
    await f.cad.ativarCategoria(f.quem(), tipo, false);
    const id = (await fixas())[0]?.id ?? "";
    const r = await obter(s, FIXA(id));
    expect(opcaoMarcada(r.body, "categoria")).toBe(`c:${tipo}`);
    expect(textoVisivel(r.body)).toContain("Antigo (parado)");
    const nova = await obter(s, FIXA_NOVA);
    expect(textoVisivel(nova.body)).not.toContain("Antigo");
    // Guardar sem trocar o tipo continua valendo.
    expect(
      (await postarLogado(s, FIXA(id), fixaCampos({ categoria: `c:${tipo}` }))).statusCode,
    ).toBe(303);
  });

  it("parar tira de 'Para pagar' do início e voltar traz de volta", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), { nome: "Aluguel da sala" });
    const s = await f.entrarComoDono();
    expect(textoVisivel((await obter(s, "/painel/financeiro")).body)).toContain("Aluguel da sala");
    const para = await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "nao" });
    expect(para.statusCode).toBe(303);
    expect(local(para)).toBe(`${A}?conta=${id}&ok=fixa_parada`);
    expect(textoVisivel((await obter(s, "/painel/financeiro")).body)).not.toContain(
      "Aluguel da sala",
    );
    // O aviso traz o botão contrário.
    const aviso = await obter(s, local(para));
    expect(textoVisivel(aviso.body)).toContain(
      "Pronto. Essa conta não aparece mais em Para pagar. Voltar a cobrar",
    );
    const volta = await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "sim" });
    expect(local(volta)).toBe(`${A}?ok=fixa_ativa`);
    expect(textoVisivel((await obter(s, "/painel/financeiro")).body)).toContain("Aluguel da sala");
  });

  it("'fixa_parada' com conta ativa ou de outra empresa não mostra 'Voltar a cobrar'", async () => {
    const ativa = await semearContaFixa(f.w.db, f.empresaA(), { nome: "Aluguel da sala" });
    const deOutra = await semearContaFixa(f.w.db, f.empresaB(), {
      nome: "Fixa da oficina",
      ativa: false,
    });
    const s = await f.entrarComoDono();
    for (const id of [ativa, deOutra]) {
      const r = await obter(s, `${A}?conta=${id}&ok=fixa_parada`);
      const avisos = avisosDe(r.body);
      expect(avisos).toHaveLength(1);
      expect(avisos[0]?.texto).toBe("Pronto. Essa conta não aparece mais em Para pagar.");
    }
  });

  it("parar duas vezes dá o mesmo resultado; valor inválido só volta ao painel", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "nao" });
    expect((await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "nao" })).statusCode).toBe(303);
    expect((await fixas())[0]?.ativa).toBe(false);
    const lixo = await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "talvez" });
    expect(local(lixo)).toBe(A);
  });

  it("conta fixa parada ainda paga no mês continua aparecendo em 'Paradas'", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), { nome: "Aluguel da sala" });
    await f.fin.pagarContaFixa(f.quem(), {
      contaFixaId: id,
      mes: mesDe(0),
      valorCentavos: 150000,
      forma: "pix",
    });
    const s = await f.entrarComoDono();
    await postarLogado(s, `${FIXA(id)}/ativa`, { ativa: "nao" });
    const t = textoVisivel((await obter(s, A)).body);
    expect(t).toContain("Paradas");
    expect(t).toContain("Aluguel da sala");
  });

  it("id inválido, desconhecido ou de outra empresa: 404 'não achei' em GET e POST", async () => {
    const deB = await semearContaFixa(f.w.db, f.empresaB());
    const s = await f.entrarComoDono();
    for (const id of ["nao-e-uuid", UUID_QUALQUER, deB]) {
      for (const url of [FIXA(id), `${FIXA(id)}/ativa`]) {
        const g = url.endsWith("/ativa")
          ? await postarLogado(s, url, { ativa: "nao" })
          : await obter(s, url);
        expect(g.statusCode).toBe(404);
        expect(textoVisivel(g.body)).toContain(NAO_ACHADO);
      }
      expect((await postarLogado(s, FIXA(id), fixaCampos())).statusCode).toBe(404);
    }
  });
});

describe("A5 criar conta para pagar", () => {
  it("GET traz o vencimento de hoje e um pedido novo a cada abertura", async () => {
    const s = await f.entrarComoDono();
    const a = await obter(s, CONTA_NOVA);
    const b = await obter(s, CONTA_NOVA);
    expect(valorDoCampo(a.body, "vencimento")).toBe(diaDeHoje());
    expect(valorDoCampo(a.body, "pedido")).not.toBe(valorDoCampo(b.body, "pedido"));
    semDefeitos(a.body);
  });

  it("grava e volta com PRG", async () => {
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, CONTA_NOVA, contaCampos(await pedidoDe(s)));
    expect(r.statusCode).toBe(303);
    expect(local(r)).toBe(`${A}?ok=conta_criada`);
    const [c] = await contas();
    expect(c).toMatchObject({
      descricao: "Conserto do ar",
      valorCentavos: 20000,
      situacao: "aberta",
    });
  });

  it("toque duplo (mesmo pedido, em série e ao mesmo tempo) grava uma só", async () => {
    const s = await f.entrarComoDono();
    const pedido = await pedidoDe(s);
    const primeira = await postarLogado(s, CONTA_NOVA, contaCampos(pedido));
    const segunda = await postarLogado(s, CONTA_NOVA, contaCampos(pedido));
    expect(local(primeira)).toBe(`${A}?ok=conta_criada`);
    expect(local(segunda)).toBe(`${A}?ok=repetido`);
    const outro = await pedidoDe(s);
    const todas = await Promise.all(
      Array.from({ length: 5 }, () =>
        postarLogado(s, CONTA_NOVA, contaCampos(outro, { descricao: "Outra" })),
      ),
    );
    expect(todas.every((r) => r.statusCode === 303)).toBe(true);
    expect(await contas()).toHaveLength(2);
  });

  it("pedido ausente ou inválido: 400 com frase e novo pedido; nada gravado", async () => {
    const s = await f.entrarComoDono();
    for (const pedido of ["", "lixo"]) {
      const r = await postarLogado(s, CONTA_NOVA, contaCampos(pedido));
      expect(r.statusCode).toBe(400);
      expect(textoVisivel(r.body)).toContain("Não deu para confirmar este envio.");
      expect(valorDoCampo(r.body, "pedido")).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(await contas()).toHaveLength(0);
  });

  it("recusas por campo: 400, frase certa, valores repopulados e o mesmo pedido", async () => {
    const s = await f.entrarComoDono();
    const pedido = randomUUID();
    const casos: [Record<string, string>, string][] = [
      [{ descricao: "" }, "Escreva o que é a conta"],
      [{ categoria: "" }, "Escolha do que é esta conta."],
      [{ valor: "" }, ""],
      [{ valor: "0" }, ""],
      [{ vencimento: "" }, "Escolha uma data de vencimento válida."],
    ];
    for (const [mudanca, frase] of casos) {
      const r = await postarLogado(s, CONTA_NOVA, contaCampos(pedido, mudanca));
      expect(r.statusCode).toBe(400);
      if (frase !== "") {
        expect(textoVisivel(r.body)).toContain(frase);
      }
      expect(valorDoCampo(r.body, "pedido")).toBe(pedido);
      semDefeitos(r.body);
    }
    expect(await contas()).toHaveLength(0);
  });
});

describe("A6 mudar conta para pagar e A7 cancelar", () => {
  it("editar muda a conta e volta com PRG", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    const g = await obter(s, CONTA(id));
    expect(valorDoCampo(g.body, "descricao")).toBe("Conserto do ar");
    expect(valorDoCampo(g.body, "valor")).toBe("200,00");
    const r = await postarLogado(
      s,
      CONTA(id),
      contaCampos("", { descricao: "Conserto do ar novo", valor: "250,00" }),
    );
    expect(local(r)).toBe(`${A}?ok=conta_mudada`);
    expect((await contas())[0]).toMatchObject({
      descricao: "Conserto do ar novo",
      valorCentavos: 25000,
    });
  });

  it("erro na edição: 400 com a frase", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    const r = await postarLogado(s, CONTA(id), contaCampos("", { descricao: "" }));
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("Escreva o que é a conta");
  });

  it("conta paga: GET só leitura com a data e o link; POST de edição recusa e não muda", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA());
    await f.fin.pagarContaAvulsa(f.quem(), { contaId: id, forma: "pix" });
    const s = await f.entrarComoDono();
    const g = await obter(s, CONTA(id));
    expect(g.statusCode).toBe(200);
    expect(g.body).not.toContain('name="descricao"');
    const t = textoVisivel(g.body);
    expect(t).toContain("Esta conta já foi paga em");
    expect(t).toContain("desfaça o pagamento em Tudo deste mês");
    const p = await postarLogado(s, CONTA(id), contaCampos("", { descricao: "Mudou" }));
    expect(p.statusCode).toBe(409);
    expect((await contas())[0]?.descricao).toBe("Conserto do ar");
    const c = await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "sim" });
    expect(c.statusCode).toBe(409);
    expect((await contas())[0]?.situacao).toBe("paga");
    semDefeitos(g.body);
  });

  it("cancelar e desfazer o cancelamento; o aviso traz o botão contrário", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    const c = await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "sim" });
    expect(local(c)).toBe(`${A}?conta=${id}&ok=conta_cancelada`);
    expect((await contas())[0]?.situacao).toBe("cancelada");
    const aviso = await obter(s, local(c));
    expect(textoVisivel(aviso.body)).toContain(
      "não aparece mais em Para pagar. Desfazer cancelamento",
    );
    // Cancelada: página só leitura com o botão de desfazer.
    const lida = await obter(s, CONTA(id));
    expect(textoVisivel(lida.body)).toContain("Esta conta foi cancelada.");
    expect(textoVisivel(lida.body)).toContain("Desfazer cancelamento");
    const r = await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "nao" });
    expect(local(r)).toBe(`${A}?ok=conta_reaberta`);
    expect((await contas())[0]?.situacao).toBe("aberta");
  });

  it("cancelar duas vezes é igual a uma; valor inválido só volta ao painel", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "sim" });
    expect((await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "sim" })).statusCode).toBe(
      303,
    );
    expect((await contas())[0]?.situacao).toBe("cancelada");
    expect(local(await postarLogado(s, `${CONTA(id)}/cancelar`, { cancelar: "x" }))).toBe(A);
  });

  it("id inválido, desconhecido ou de outra empresa: 404 'Conta não encontrada'", async () => {
    await prepararCifra(f.empresaB());
    const deB = await semearContaAvulsa(f.w.db, f.empresaB());
    const s = await f.entrarComoDono();
    for (const id of ["nao-e-uuid", UUID_QUALQUER, deB]) {
      expect(textoVisivel((await obter(s, CONTA(id))).body)).toContain(NAO_ACHADO);
      for (const [url, corpo] of [
        [CONTA(id), contaCampos("")],
        [`${CONTA(id)}/cancelar`, { cancelar: "sim" }],
      ] as const) {
        const r = await postarLogado(s, url, corpo);
        expect(r.statusCode).toBe(404);
        expect(textoVisivel(r.body)).toContain(NAO_ACHADO);
      }
    }
    expect((await f.cad.listarContasAvulsas(f.quemB()))[0]?.situacao).toBe("aberta");
  });
});

describe("quem pode e quem não pode", () => {
  const GETS = (id: string) => [A, FIXA_NOVA, FIXA(id), CONTA_NOVA, CONTA(id)];
  const POSTS = (id: string) => [
    FIXA_NOVA,
    FIXA(id),
    `${FIXA(id)}/ativa`,
    CONTA_NOVA,
    CONTA(id),
    `${CONTA(id)}/cancelar`,
  ];

  it("funcionário recebe o 404 do sistema em toda rota e nada é gravado", async () => {
    const fx = await semearContaFixa(f.w.db, f.empresaA());
    const cv = await semearContaAvulsa(f.w.db, f.empresaA());
    const s = await f.entrarComoFuncionario();
    const inexistente = await obter(s, "/painel/endereco-que-nao-existe");
    for (const url of [...GETS(fx), CONTA(cv)]) {
      const r = await obter(s, url);
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(inexistente.body);
    }
    for (const url of POSTS(fx)) {
      const r = await postarLogado(s, url, {
        ...fixaCampos(),
        ...contaCampos(randomUUID()),
        ativa: "nao",
        cancelar: "sim",
      });
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(inexistente.body);
    }
    expect(await fixas()).toHaveLength(1);
    expect((await fixas())[0]?.ativa).toBe(true);
    expect((await contas())[0]?.situacao).toBe("aberta");
  });

  it("POST sem o _csrf: 403 em todas as rotas e nada gravado", async () => {
    const fx = await semearContaFixa(f.w.db, f.empresaA());
    const s = await f.entrarComoDono();
    for (const url of POSTS(fx)) {
      const r = await postarForm(s, url, {
        ...fixaCampos(),
        ...contaCampos(randomUUID()),
        ativa: "nao",
        cancelar: "sim",
      });
      expect(r.statusCode).toBe(403);
    }
    expect(await fixas()).toHaveLength(1);
    expect((await fixas())[0]?.ativa).toBe(true);
    expect(await contas()).toHaveLength(0);
  });

  it("sem sessão: GET vai para /entrar", async () => {
    const r = await f.w.servidor.app.inject({ method: "GET", url: A });
    expect(r.statusCode).toBe(303);
    expect(String(r.headers.location)).toContain("/entrar");
  });

  it("o administrador atuando passa e grava na empresa em que atua", async () => {
    const { s } = await f.entrarComoAdmin();
    expect((await obter(s, A)).statusCode).toBe(200);
    const r = await postarLogado(s, FIXA_NOVA, fixaCampos());
    expect(r.statusCode).toBe(303);
    expect(await fixas()).toHaveLength(1);
  });

  it("a empresa nunca vem do formulário; o dono de outra empresa grava só na dele", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(
      s,
      FIXA_NOVA,
      fixaCampos({ empresa: f.empresaB(), empresa_id: f.empresaB() }),
    );
    expect(await f.cad.listarContasFixas(f.quemB())).toHaveLength(0);
    expect(await fixas()).toHaveLength(1);
    const sB = await f.entrarComoDono(EMAIL_DONO_B);
    await postarLogado(sB, FIXA_NOVA, fixaCampos({ nome: "Da oficina" }));
    expect(await f.cad.listarContasFixas(f.quemB())).toHaveLength(1);
    expect(await fixas()).toHaveLength(1);
  });
});

describe("início do financeiro e Paguei", () => {
  it("o início traz o link para Ajustes, 'Cadastrar uma conta' e a nota quando não há conta fixa", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, "/painel/financeiro");
    expect(r.body).toContain(`href="${A}"`);
    expect(r.body).toContain(`href="${CONTA_NOVA}"`);
    const t = textoVisivel(r.body);
    expect(t).toContain("Ajustes do financeiro");
    expect(t).toContain("Cadastrar uma conta");
    expect(t).toContain("Cadastre o aluguel, a luz e as outras contas do mês em Ajustes.");
    await semearContaFixa(f.w.db, f.empresaA());
    const com = await obter(s, "/painel/financeiro");
    expect(textoVisivel(com.body)).not.toContain("Cadastre o aluguel");
  });

  it("Paguei de conta parada mostra o link 'Ver em Ajustes'", async () => {
    const id = await semearContaFixa(f.w.db, f.empresaA(), { ativa: false });
    const s = await f.entrarComoDono();
    const r = await obter(s, `/painel/financeiro/pagar/fixa/${id}`);
    expect(textoVisivel(r.body)).toContain("Ver em Ajustes");
    expect(r.body).toContain(`href="${A}"`);
  });

  it("conta fixa que começa no mês que vem não aparece em Para pagar deste mês", async () => {
    const s = await f.entrarComoDono();
    await postarLogado(s, FIXA_NOVA, fixaCampos({ nome: "Aluguel futuro", comeca: "mes_que_vem" }));
    expect(textoVisivel((await obter(s, "/painel/financeiro")).body)).not.toContain(
      "Aluguel futuro",
    );
    expect(textoVisivel((await obter(s, A)).body)).toContain("começa em");
    const inicio = textoVisivel((await obter(s, "/painel/financeiro")).body);
    expect(inicio).toContain("Sua conta fixa começa no mês que vem.");
    expect(inicio).not.toContain("Cadastre o aluguel");
  });
});
