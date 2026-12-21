import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  anoDe,
  dataDoVencimento,
  nomeDoMes,
  textoDoVencimento,
} from "../src/web/financeiro-comum.ts";
import { comoDonoAtor } from "./ajudantes/agenda.ts";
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
  semearAtendimento,
  semearContaAvulsa,
  semearContaFixa,
  textoVisivel,
} from "./ajudantes/financeiro-web.ts";
import { abrirConversa, proporOk, telefoneTeste } from "./ajudantes/secretaria.ts";

/**
 * Fatia 2.5b-1, etapa 3a: a tela inicial do financeiro (R1, GET /painel/financeiro). Banco real:
 * frase do mês, botões, atendimentos do dia com "Recebido", "ver outro dia", aviso de ontem,
 * "para pagar este mês", isolamento entre empresas, admin atuando e funcionário (404).
 */

const INICIO = "/painel/financeiro";
const INEXISTENTE = "/painel/endereco-que-nao-existe";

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

/** O nome do mês de hoje como a tela o escreve ("dezembro"). */
function nomeDoMesDeHoje(): string {
  return nomeDoMes(mesDe(), anoDe(diaDeHoje()));
}

async function entrou(centavos: number, forma: "pix" | "dinheiro" = "pix"): Promise<void> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "entrou",
    valorCentavos: centavos,
    forma,
    categoria: { padrao: "atendimentos" },
  });
  expect(r.ok).toBe(true);
}

async function saiu(
  centavos: number,
  padrao: "aluguel" | "retirada_dono" = "aluguel",
): Promise<void> {
  const r = await f.fin.lancar(f.quem(), {
    tipo: "saiu",
    valorCentavos: centavos,
    forma: "pix",
    categoria: { padrao },
  });
  expect(r.ok).toBe(true);
}

async function paginaDoDono(url: string = INICIO) {
  const s = await f.entrarComoDono();
  const r = await obter(s, url);
  return { s, r, texto: textoVisivel(r.body) };
}

describe("R1 frase do mês", () => {
  it("diz quanto entrou, saiu e sobrou, com os valores em reais", async () => {
    await entrou(100_000);
    await saiu(20_000);
    const { r, texto } = await paginaDoDono();
    expect(r.statusCode).toBe(200);
    expect(texto).toContain(
      `Em ${nomeDoMesDeHoje()} entrou R$ 1.000,00, saiu R$ 200,00 e sobrou R$ 800,00.`,
    );
    expect(r.body).not.toContain("pn-fin-faltou");
  });

  it("quando saiu mais do que entrou diz 'faltou', em vermelho e sem sinal de menos", async () => {
    await entrou(10_000);
    await saiu(30_000);
    const { r, texto } = await paginaDoDono();
    expect(texto).toContain("e faltou R$ 200,00.");
    expect(r.body).toMatch(/<strong class="pn-fin-faltou">/);
    expect(texto).not.toMatch(/-\s?R\$|−\s?R\$/);
    expect(texto).not.toContain("sobrou");
  });

  it("sem movimento diz que ainda não entrou nem saiu dinheiro", async () => {
    const { texto } = await paginaDoDono();
    expect(texto).toContain(`Em ${nomeDoMesDeHoje()} ainda não entrou nem saiu dinheiro.`);
  });

  it("a retirada do dono não entra no 'saiu'", async () => {
    await entrou(100_000);
    await saiu(20_000);
    await saiu(50_000, "retirada_dono");
    const { texto } = await paginaDoDono();
    expect(texto).toContain("saiu R$ 200,00 e sobrou R$ 800,00.");
    expect(texto).not.toContain("R$ 700,00");
  });
});

describe("R1 botões e links", () => {
  it("tem os botões Entrou dinheiro e Saiu dinheiro, o resultado e a lista do mês; com Ajustes", async () => {
    const { r, texto } = await paginaDoDono();
    expect(r.body).toMatch(/<a class="ax-botao" href="\/painel\/financeiro\/entrou">/);
    expect(r.body).toMatch(/<a class="ax-botao" href="\/painel\/financeiro\/saiu">/);
    expect(texto).toContain("Entrou dinheiro");
    expect(texto).toContain("Saiu dinheiro");
    expect(r.body).toContain('href="/painel/financeiro/mes"');
    expect(r.body).toContain('href="/painel/financeiro/resultado"');
    expect(texto).toContain("Ver tudo deste mês");
    expect(texto).toContain("Resultado do mês");
    expect(texto).toContain("Ajustes do financeiro");
    expect(r.body).toContain('href="/painel/financeiro/ajustes"');
  });
});

describe("R1 atendimentos do dia", () => {
  it("lista hora no fuso da empresa, cliente, serviço, profissional e preço, com link Recebido", async () => {
    const ag = await semearAtendimento(f.w.db, f.cenario(), {
      ini: "10:00",
      fim: "10:30",
      preco: 8000,
      cliente: "Maria da Silva",
    });
    const [a] = await f.fin.atendimentosDoDia(f.quem());
    expect(a?.agendamentoId).toBe(ag);
    const { r, texto } = await paginaDoDono();
    expect(texto).toContain("Atendimentos de hoje");
    expect(texto).toContain("10:00");
    expect(texto).toContain("Maria da Silva");
    expect(texto).toContain(a?.servicoNome ?? "?");
    expect(texto).toContain(a?.profissionalNome ?? "?");
    expect(texto).toContain("R$ 80,00");
    expect(r.body).toContain(`href="/painel/financeiro/receber/${ag}?dia=${diaDeHoje()}"`);
    expect(texto).toContain("Recebido");
  });

  it("a hora vem do fuso da empresa, não de UTC (17:00 de São Paulo não vira 20:00)", async () => {
    await semearAtendimento(f.w.db, f.cenario(), { ini: "17:00", fim: "17:30" });
    const { texto } = await paginaDoDono();
    expect(texto).toContain("17:00");
    expect(texto).not.toContain("20:00");
  });

  it("o atendimento já recebido mostra 'Recebido R$ 80,00 no Pix' e não tem link Recebido", async () => {
    const ag = await semearAtendimento(f.w.db, f.cenario(), { preco: 8000 });
    const r0 = await f.fin.receberAtendimento(f.quem(), { agendamentoId: ag, forma: "pix" });
    expect(r0.ok).toBe(true);
    const { r, texto } = await paginaDoDono();
    expect(texto).toContain("Recebido R$ 80,00 no Pix");
    expect(r.body).not.toContain(`/painel/financeiro/receber/${ag}`);
  });

  it("o atendimento do simulador mostra o selo 'teste' e nenhum link Recebido", async () => {
    const m = f.mundo().m;
    const conversa = await abrirConversa(f.w.s, m.empresa, {
      canal: "simulador",
      telefone: telefoneTeste(3),
    });
    const { propostaId } = await proporOk(f.w.s, m, conversa, diaDeHoje(4), "10:00");
    // A secretária só marca no futuro: a proposta (de uma conversa de teste) é fechada como
    // confirmada apontando para um atendimento de hoje, semeado direto. É o que `teste` consulta.
    const ag = await semearAtendimento(f.w.db, f.cenario(), { ini: "15:00", fim: "15:30" });
    await comoDonoAtor(f.w.db.dono, m.empresa, f.w.db.ator, async (c) => {
      await c.query(
        `UPDATE public.propostas_agendamento
            SET estado = 'confirmada', agendamento_id = $2, resolvida_em = now()
          WHERE id = $1`,
        [propostaId, ag],
      );
    });
    const { r, texto } = await paginaDoDono();
    expect(r.body).toContain('<span class="ax-selo vazado">teste</span>');
    expect(r.body).not.toContain(`/painel/financeiro/receber/${ag}`);
    expect(texto).toContain("15:00");
  });

  it("dia sem atendimento diz 'Nenhum atendimento neste dia.'", async () => {
    const { texto } = await paginaDoDono();
    expect(texto).toContain("Nenhum atendimento neste dia.");
  });
});

describe("R1 ver outro dia", () => {
  it("?dia= de hoje menos 7 até hoje funciona e lista os atendimentos daquele dia", async () => {
    const ontem = diaDeHoje(-1);
    const antigo = diaDeHoje(-7);
    const agOntem = await semearAtendimento(f.w.db, f.cenario(), {
      dia: ontem,
      cliente: "Joana Ontem",
    });
    const agAntigo = await semearAtendimento(f.w.db, f.cenario(), {
      dia: antigo,
      cliente: "Rita Antiga",
    });
    const s = await f.entrarComoDono();
    const rOntem = await obter(s, `${INICIO}?dia=${ontem}`);
    expect(rOntem.statusCode).toBe(200);
    expect(textoVisivel(rOntem.body)).toContain("Joana Ontem");
    expect(textoVisivel(rOntem.body)).not.toContain("Rita Antiga");
    expect(rOntem.body).toContain(`href="/painel/financeiro/receber/${agOntem}?dia=${ontem}"`);
    const rAntigo = await obter(s, `${INICIO}?dia=${antigo}`);
    expect(rAntigo.statusCode).toBe(200);
    expect(textoVisivel(rAntigo.body)).toContain("Rita Antiga");
    expect(rAntigo.body).toContain(`/painel/financeiro/receber/${agAntigo}?dia=${antigo}`);
  });

  it("hoje menos 8, amanhã e lixo voltam ao início (303), sem consultar nada mais", async () => {
    const s = await f.entrarComoDono();
    for (const dia of [diaDeHoje(-8), diaDeHoje(1), "lixo", "2026-13-40", "2026-1-1"]) {
      const r = await obter(s, `${INICIO}?dia=${encodeURIComponent(dia)}`);
      expect(r.statusCode, dia).toBe(303);
      expect(r.headers.location, dia).toBe(INICIO);
    }
  });

  it("o formulário 'Ver outro dia' é um GET com os 8 dias, o dia atual marcado", async () => {
    const s = await f.entrarComoDono();
    const r = await obter(s, `${INICIO}?dia=${diaDeHoje(-2)}`);
    expect(r.body).toMatch(/<form method="get" action="\/painel\/financeiro">/);
    const opcoes = [...r.body.matchAll(/<option value="(\d{4}-\d{2}-\d{2})"( selected)?>/g)];
    expect(opcoes.map((m) => m[1])).toEqual(Array.from({ length: 8 }, (_, i) => diaDeHoje(-i)));
    expect(opcoes.filter((m) => m[2] !== undefined).map((m) => m[1])).toEqual([diaDeHoje(-2)]);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("Hoje");
    expect(texto).toContain("Ontem");
    expect(texto).toContain("Ver");
    // Sem GET com _csrf no formulário de consulta.
    const form = /<form method="get"[\s\S]*?<\/form>/.exec(r.body)?.[0] ?? "";
    expect(form).not.toContain("_csrf");
  });
});

describe("R1 aviso de ontem", () => {
  it("conta só os de ontem que não são teste e não foram recebidos (singular e plural)", async () => {
    const ontem = diaDeHoje(-1);
    const a1 = await semearAtendimento(f.w.db, f.cenario(), {
      dia: ontem,
      ini: "09:00",
      fim: "09:30",
    });
    const s = await f.entrarComoDono();
    let texto = textoVisivel((await obter(s, INICIO)).body);
    expect(texto).toContain("Ficou 1 atendimento de ontem sem Recebido.");

    await semearAtendimento(f.w.db, f.cenario(), { dia: ontem, ini: "11:00", fim: "11:30" });
    const a3 = await semearAtendimento(f.w.db, f.cenario(), {
      dia: ontem,
      ini: "14:00",
      fim: "14:30",
    });
    texto = textoVisivel((await obter(s, INICIO)).body);
    expect(texto).toContain("Ficaram 3 atendimentos de ontem sem Recebido.");

    // Recebido sai da conta.
    expect((await f.fin.receberAtendimento(f.quem(), { agendamentoId: a1, forma: "pix" })).ok).toBe(
      true,
    );
    expect((await f.fin.receberAtendimento(f.quem(), { agendamentoId: a3, forma: "pix" })).ok).toBe(
      true,
    );
    const r = await obter(s, INICIO);
    texto = textoVisivel(r.body);
    expect(texto).toContain("Ficou 1 atendimento de ontem sem Recebido.");
    // O link leva a ontem.
    expect(r.body).toContain(`href="/painel/financeiro?dia=${ontem}"`);
  });

  it("não aparece sem pendência, nem quando o dia visto não é hoje", async () => {
    const ontem = diaDeHoje(-1);
    await semearAtendimento(f.w.db, f.cenario(), { dia: ontem });
    const s = await f.entrarComoDono();
    const verOntem = textoVisivel((await obter(s, `${INICIO}?dia=${ontem}`)).body);
    expect(verOntem).not.toContain("de ontem sem Recebido");
  });

  it("sem atendimento pendente de ontem, nada de aviso", async () => {
    const { texto } = await paginaDoDono();
    expect(texto).not.toContain("de ontem sem Recebido");
  });
});

describe("R1 para pagar este mês", () => {
  it("junta contas fixas e contas para pagar na ordem da data, com 'venceu', outro mês e valor a confirmar", async () => {
    const mes = mesDe();
    const hoje = diaDeHoje();
    await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Aluguel da sala",
      dia: 5,
      valorAproximado: 150_000,
    });
    await semearContaFixa(f.w.db, f.empresaA(), {
      nome: "Internet",
      dia: 25,
      valorAproximado: null,
    });
    await semearContaAvulsa(f.w.db, f.empresaA(), {
      descricao: "Conserto do ar",
      valor: 20_000,
      vencimento: `${mes}-15`,
    });
    await semearContaAvulsa(f.w.db, f.empresaA(), {
      descricao: "Reforma antiga",
      valor: 30_000,
      vencimento: diaDeHoje(-40),
    });
    const { r, texto } = await paginaDoDono();
    expect(texto).toContain("Para pagar este mês");
    const ordem = ["Reforma antiga", "Aluguel da sala", "Conserto do ar", "Internet"].map((n) =>
      texto.indexOf(n),
    );
    expect(ordem.every((p) => p >= 0)).toBe(true);
    expect([...ordem].sort((a, b) => a - b)).toEqual(ordem);
    expect(texto).toContain(textoDoVencimento(dataDoVencimento(mes, 5), hoje));
    expect(texto).toContain(textoDoVencimento(dataDoVencimento(mes, 25), hoje));
    expect(texto).toContain(textoDoVencimento(diaDeHoje(-40), hoje));
    // A avulsa atrasada é de outro mês: "venceu em dd/mm".
    expect(texto).toMatch(/venceu em \d{2}\/\d{2}/);
    expect(texto).toContain("R$ 1.500,00");
    expect(texto).toContain("R$ 200,00");
    expect(texto).toContain("R$ 300,00");
    expect(texto).toContain("valor a confirmar");
    expect(texto).toContain("Paguei");
    // Links do Paguei: a fixa leva o mês e volta=inicio; a avulsa vai direto.
    expect(r.body).toMatch(
      new RegExp(
        `href="/painel/financeiro/pagar/fixa/[0-9a-f-]{36}\\?mes=${mes}&amp;volta=inicio"`,
      ),
    );
    expect(r.body).toMatch(/href="\/painel\/financeiro\/pagar\/conta\/[0-9a-f-]{36}"/);
  });

  it("sem contas diz 'Nada para pagar este mês.'", async () => {
    const { texto } = await paginaDoDono();
    expect(texto).toContain("Nada para pagar este mês.");
  });

  it("conta já paga sai da lista", async () => {
    const id = await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: "Conserto do ar" });
    expect((await f.fin.pagarContaAvulsa(f.quem(), { contaId: id, forma: "pix" })).ok).toBe(true);
    const { texto } = await paginaDoDono();
    expect(texto).not.toContain("Conserto do ar");
    expect(texto).toContain("Nada para pagar este mês.");
  });
});

describe("R1 isolamento, perfis e textos", () => {
  it("o dono da outra empresa não vê nada da empresa A", async () => {
    await entrou(100_000);
    await semearAtendimento(f.w.db, f.cenario(), { cliente: "Cliente Secreta" });
    await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: "Conta secreta" });
    const s = await f.entrarComoDono(EMAIL_DONO_B);
    const r = await obter(s, INICIO);
    expect(r.statusCode).toBe(200);
    const texto = textoVisivel(r.body);
    expect(texto).toContain("ainda não entrou nem saiu dinheiro");
    expect(texto).not.toContain("Cliente Secreta");
    expect(texto).not.toContain("Conta secreta");
    expect(texto).not.toContain("R$ 1.000,00");
    expect(texto).toContain("Nenhum atendimento neste dia.");
    expect(texto).toContain("Nada para pagar este mês.");
  });

  it("o administrador atuando na empresa vê o mesmo que o dono", async () => {
    await entrou(100_000);
    const { s } = await f.entrarComoAdmin();
    const r = await obter(s, INICIO);
    expect(r.statusCode).toBe(200);
    expect(textoVisivel(r.body)).toContain("entrou R$ 1.000,00");
  });

  it("o funcionário recebe o mesmo 404 de um endereço que não existe", async () => {
    const s = await f.entrarComoFuncionario();
    const r = await obter(s, INICIO);
    const nada = await obter(s, INEXISTENTE);
    expect(r.statusCode).toBe(404);
    expect(r.statusCode).toBe(nada.statusCode);
    expect(r.headers["content-type"]).toBe(nada.headers["content-type"]);
    expect(r.body).toBe(nada.body);
    // E com dia na URL, o corpo continua o mesmo (nada de banco antes do guarda).
    const comDia = await obter(s, `${INICIO}?dia=${diaDeHoje(-1)}`);
    expect(comDia.body).toBe(nada.body);
  });

  it("sem sessão vai para /entrar", async () => {
    const r = await f.w.servidor.app.inject({ method: "GET", url: INICIO });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("?ok= desconhecido é ignorado; chave conhecida mostra o aviso verde fixo", async () => {
    const s = await f.entrarComoDono();
    const desconhecido = await obter(s, `${INICIO}?ok=<script>alert(1)</script>`);
    expect(desconhecido.statusCode).toBe(200);
    expect(avisosDe(desconhecido.body)).toEqual([]);
    expect(desconhecido.body).not.toContain("alert(1)");
    const outro = await obter(s, `${INICIO}?ok=nao_existe`);
    expect(avisosDe(outro.body)).toEqual([]);
    const sucesso = await obter(s, `${INICIO}?ok=entrou`);
    expect(avisosDe(sucesso.body)).toEqual([
      { classe: "ok", texto: "Pronto. A entrada foi guardada." },
    ]);
    const calmo = await obter(s, `${INICIO}?ok=ja_recebido`);
    expect(avisosDe(calmo.body).map((a) => a.classe)).toEqual(["ok"]);
  });

  it("nome com HTML vem escapado, e a página não tem script, style inline nem palavras proibidas", async () => {
    await semearAtendimento(f.w.db, f.cenario(), { cliente: "<b>Maria</b> & Cia" });
    await semearContaAvulsa(f.w.db, f.empresaA(), { descricao: "<i>Luz</i>" });
    await semearContaFixa(f.w.db, f.empresaA(), { nome: "<u>Água</u>" });
    await entrou(100_000);
    const { r, texto } = await paginaDoDono();
    expect(r.body).not.toContain("<b>Maria</b>");
    expect(r.body).toContain("&lt;b&gt;Maria&lt;/b&gt; &amp; Cia");
    expect(r.body).not.toContain("<i>Luz</i>");
    expect(r.body).not.toContain("<u>Água</u>");
    expect(texto).toContain("<b>Maria</b> & Cia");
    expect(r.body).not.toContain("<script");
    expect(r.body).not.toContain('style="');
    expect(palavraProibidaEm(texto)).toBeNull();
    // A página de "ver outro dia" também.
    const s = await f.entrarComoDono();
    const outroDia = await obter(s, `${INICIO}?dia=${diaDeHoje(-3)}`);
    expect(palavraProibidaEm(textoVisivel(outroDia.body))).toBeNull();
  });
});
