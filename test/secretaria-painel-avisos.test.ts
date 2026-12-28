import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agendamentosDeTeste } from "../src/db/secretaria-painel.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { formatarMicrocentavosEmReais } from "../src/web/secretaria-comum.ts";
import { contaComSenha, postarLogado } from "./ajudantes/acesso.ts";
import { comoDonoAtor, diaDeHoje, inserirAgendamento, sp } from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import {
  abrirConversa,
  avisosDe,
  definirCota,
  marcarPelaSecretaria,
  telefoneReal,
  telefoneTeste,
  vezDe,
} from "./ajudantes/secretaria.ts";
import {
  type AmbienteSecretariaWeb,
  abrirAmbienteSecretariaWeb,
  criarFuncionarioA,
  EMAIL_ADMIN,
  EMAIL_DONO_A,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
  fecharAmbienteSecretariaWeb,
  limparAmbienteSecretariaWeb,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import { obter } from "./ajudantes/web.ts";

/**
 * T4 avisos (lista, resolver, contagem no início do painel, cota), T3 custos (só administrador) e
 * T5 agenda (selo "pela secretária", "teste" e histórico).
 */

let w: AmbienteSecretariaWeb;
let mundo: MundoWeb;
let empA: EmpresaId;

beforeAll(async () => {
  w = await abrirAmbienteSecretariaWeb();
});
afterAll(async () => {
  await fecharAmbienteSecretariaWeb(w);
});
beforeEach(async () => {
  await limparAmbienteSecretariaWeb(w);
  mundo = await montarMundoWeb(w);
  empA = mundo.empA;
});

/** Uma conversa que chamou o dono (aviso aberto), feita pela camada de banco da secretária. */
async function chamarODono(
  n: number,
  o: { canal?: "simulador" | "whatsapp"; resumo?: string | null; empresa?: EmpresaId } = {},
) {
  const canal = o.canal ?? "simulador";
  const empresa = o.empresa ?? empA;
  const conversa = await abrirConversa(w.s, empresa, {
    canal,
    telefone: canal === "simulador" ? telefoneTeste(n) : telefoneReal(n),
  });
  const r = await w.s.conversas.chamarDono(await vezDe(w.s, conversa), {
    motivo: "desconto",
    resumo: o.resumo === undefined ? "Cliente quer desconto." : o.resumo,
  });
  expect(r.ok).toBe(true);
  return conversa;
}

async function estadoDaConversa(empresa: EmpresaId, id: string): Promise<string | undefined> {
  return comoDono(w.db.dono, empresa, async (c) => {
    const r = await c.query<{ estado: string }>(
      "SELECT estado FROM public.conversas WHERE id = $1",
      [id],
    );
    return r.rows[0]?.estado;
  });
}

describe("T4 lista de avisos", () => {
  it("sem aviso, diz que não há nada pendente", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Nenhum aviso pendente.");
  });

  it("mostra motivo, resumo decifrado, quando e o link para a conversa de teste", async () => {
    const conversa = await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("O cliente pediu desconto");
    expect(r.body).toContain("Cliente quer desconto.");
    expect(r.body).toContain(`/painel/secretaria/testar/${conversa.id}`);
    expect(r.body).toContain("Resolver e liberar a secretária");
    expect(r.body).toMatch(/\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}/);
  });

  it("o resumo escrito pelo modelo é escapado na tela (sem XSS)", async () => {
    await chamarODono(1, { resumo: '<script>alert(1)</script> <img src=x onerror="alert(2)">' });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.body).not.toContain("<script>alert(1)</script>");
    expect(r.body).not.toContain("<img src=x");
    expect(r.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("aviso de conversa de WhatsApp mostra o telefone formatado, não um link de teste", async () => {
    const conversa = await chamarODono(5, { canal: "whatsapp" });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.body).toContain("+55 11 91000-0005");
    expect(r.body).not.toContain(`/painel/secretaria/testar/${conversa.id}`);
  });

  it("resumo ou telefone ilegível não derruba a lista: o item mostra o aviso e os outros seguem", async () => {
    const boa = await chamarODono(1, { resumo: "Resumo bom." });
    const ruim = await chamarODono(2, { resumo: "Resumo que será adulterado." });
    const zap = await chamarODono(5, { canal: "whatsapp", resumo: "Resumo do zap." });
    await comoDonoAtor(w.db.dono, empA, ATOR_SECRETARIA, async (c) => {
      // O trigger de transição não deixa mudar o aviso: suspende, adultera e religa (mesma
      // transação). Último byte do resumo adulterado: a autenticação da cifra falha.
      await c.query("ALTER TABLE public.avisos_dono DISABLE TRIGGER avisos_dono_1_transicao");
      await c.query(
        `UPDATE public.avisos_dono SET resumo = set_byte(resumo, length(resumo) - 1,
                get_byte(resumo, length(resumo) - 1) # 1) WHERE conversa_id = $1`,
        [ruim.id],
      );
      await c.query("ALTER TABLE public.avisos_dono ENABLE TRIGGER avisos_dono_1_transicao");
      await c.query(
        `UPDATE public.conversas SET telefone = set_byte(telefone, length(telefone) - 1,
                get_byte(telefone, length(telefone) - 1) # 1) WHERE id = $1`,
        [zap.id],
      );
    });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/avisos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Resumo bom.");
    expect(r.body).toContain("resumo indisponível");
    expect(r.body).toContain("telefone indisponível");
    expect(r.body).toContain("Resumo do zap.");
    expect(r.body).not.toContain("Resumo que será adulterado.");
    expect(boa.id).not.toBe(ruim.id);
  });

  it("não mostra aviso de outra empresa", async () => {
    await chamarODono(1, { resumo: "Segredo da empresa A." });
    const b = await entrarComo(w, EMAIL_DONO_B);
    const r = await obter(b, "/painel/secretaria/avisos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Nenhum aviso pendente.");
    expect(r.body).not.toContain("Segredo da empresa A.");
  });

  it("o funcionário recebe 403 na lista e ao resolver", async () => {
    const conversa = await chamarODono(1);
    await criarFuncionarioA(w, empA);
    const s = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    expect((await obter(s, "/painel/secretaria/avisos")).statusCode).toBe(403);
    const [aviso] = await avisosDe(w.db, empA);
    const r = await postarLogado(s, `/painel/secretaria/avisos/${aviso?.id}/resolver`, {});
    expect(r.statusCode).toBe(403);
    expect(await estadoDaConversa(empA, conversa.id)).toBe("precisa_do_dono");
  });
});

describe("T4 resolver libera a secretária", () => {
  it("resolver volta a conversa a 'ativa' e grava a conta de quem resolveu", async () => {
    const conversa = await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const [aviso] = await avisosDe(w.db, empA);
    const r = await postarLogado(s, `/painel/secretaria/avisos/${aviso?.id}/resolver`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria/avisos?ok=resolvido");
    expect(await estadoDaConversa(empA, conversa.id)).toBe("ativa");
    const [depois] = await avisosDe(w.db, empA);
    expect(depois?.resolvido_em).not.toBeNull();
    expect(depois?.resolvido_por).toBe(mundo.contaDonoA);
    const g = await obter(s, String(r.headers.location));
    expect(g.body).toContain("Aviso resolvido. A secretária volta a responder nesta conversa.");
    expect(g.body).toContain("Nenhum aviso pendente.");
  });

  it("resolver duas vezes é inofensivo (idempotente)", async () => {
    await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const [aviso] = await avisosDe(w.db, empA);
    const url = `/painel/secretaria/avisos/${aviso?.id}/resolver`;
    expect((await postarLogado(s, url, {})).statusCode).toBe(303);
    const de = (await avisosDe(w.db, empA))[0]?.resolvido_em;
    expect((await postarLogado(s, url, {})).statusCode).toBe(303);
    expect((await avisosDe(w.db, empA))[0]?.resolvido_em).toEqual(de);
  });

  it("o dono de outra empresa não resolve o aviso (404) e a conversa continua esperando", async () => {
    const conversa = await chamarODono(1);
    const b = await entrarComo(w, EMAIL_DONO_B);
    const [aviso] = await avisosDe(w.db, empA);
    const r = await postarLogado(b, `/painel/secretaria/avisos/${aviso?.id}/resolver`, {});
    expect(r.statusCode).toBe(404);
    expect(await estadoDaConversa(empA, conversa.id)).toBe("precisa_do_dono");
    expect((await avisosDe(w.db, empA))[0]?.resolvido_em).toBeNull();
  });

  it("id de aviso inválido ou inexistente dá 404", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    for (const id of ["nao-e-uuid", "00000000-0000-4000-8000-0000000000bb"]) {
      expect(
        (await postarLogado(s, `/painel/secretaria/avisos/${id}/resolver`, {})).statusCode,
        id,
      ).toBe(404);
    }
  });

  it("resolver sem o token CSRF dá 403 e nada muda", async () => {
    const conversa = await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const [aviso] = await avisosDe(w.db, empA);
    const { postarForm } = await import("./ajudantes/web.ts");
    const r = await postarForm(s, `/painel/secretaria/avisos/${aviso?.id}/resolver`, {});
    expect(r.statusCode).toBe(403);
    expect(await estadoDaConversa(empA, conversa.id)).toBe("precisa_do_dono");
  });
});

describe("T4 início do painel: contagem de conversas que precisam do dono", () => {
  it("com 0 não aparece nada", async () => {
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("precisa de você");
    expect(r.body).not.toContain("precisam de você");
  });

  it("com 1 usa o singular e leva à lista", async () => {
    await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel");
    expect(r.body).toContain("1 conversa precisa de você");
    expect(r.body).toContain('href="/painel/secretaria/avisos"');
  });

  it("com 3 usa o plural", async () => {
    await chamarODono(1);
    await chamarODono(2);
    await chamarODono(3, { canal: "whatsapp" });
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel")).body).toContain("3 conversas precisam de você");
  });

  it("resolver reduz a contagem; a contagem de outra empresa não vaza", async () => {
    await chamarODono(1);
    await chamarODono(2);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const [primeiro] = await avisosDe(w.db, empA);
    await postarLogado(s, `/painel/secretaria/avisos/${primeiro?.id}/resolver`, {});
    expect((await obter(s, "/painel")).body).toContain("1 conversa precisa de você");
    const b = await entrarComo(w, EMAIL_DONO_B);
    expect((await obter(b, "/painel")).body).not.toContain("precisa de você");
  });

  it("o administrador atuando também vê a contagem; o funcionário não vê nada de avisos", async () => {
    await chamarODono(1);
    const { s } = await entrarComoAdminAtuando(w, empA);
    expect((await obter(s, "/painel")).body).toContain("1 conversa precisa de você");
    await criarFuncionarioA(w, empA);
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const r = await obter(f, "/painel");
    expect(r.body).not.toContain("precisa de você");
    expect(r.body).not.toContain("/painel/secretaria");
  });
});

describe("T4 cota do plano (R11)", () => {
  async function abrirDeWhatsApp(de: number, ate: number) {
    for (let n = de; n <= ate; n++) {
      await abrirConversa(w.s, empA, { canal: "whatsapp", telefone: telefoneReal(n) });
    }
  }

  it("sem cota definida não há aviso de cota", async () => {
    await abrirDeWhatsApp(1, 3);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel");
    expect(r.body).not.toContain("conversas do seu plano");
  });

  it("a 80% da cota o início e a lista avisam, e 'Entendi' resolve", async () => {
    await definirCota(w.db, empA, 10);
    await abrirDeWhatsApp(1, 8);
    const s = await entrarComo(w, EMAIL_DONO_A);
    expect((await obter(s, "/painel")).body).toContain(
      "Você já usou 80% das conversas do seu plano neste mês.",
    );
    const lista = await obter(s, "/painel/secretaria/avisos");
    expect(lista.body).toContain("Você já usou 80% das conversas do seu plano neste mês.");
    expect(lista.body).toContain("Entendi");
    const aviso = (await avisosDe(w.db, empA)).find((a) => a.tipo === "cota_80");
    const r = await postarLogado(s, `/painel/secretaria/avisos/${aviso?.id}/resolver`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/secretaria/avisos?ok=cota_resolvido");
    expect((await avisosDe(w.db, empA)).find((a) => a.tipo === "cota_80")?.resolvido_por).toBe(
      mundo.contaDonoA,
    );
    expect((await obter(s, "/painel")).body).not.toContain("conversas do seu plano");
  });

  it("a 100% o aviso diz que ela continua atendendo e o excedente fica para a fatura seguinte", async () => {
    await definirCota(w.db, empA, 4);
    await abrirDeWhatsApp(1, 4);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel");
    expect(r.body).toContain("Você usou todas as conversas do seu plano neste mês.");
    expect(r.body).toContain("A secretária continua atendendo");
    expect(r.body).toContain("fatura seguinte");
    // O aviso de 100% vale sozinho no início (o de 80% também existe, mas o mais grave prevalece).
    expect(r.body).not.toContain("Você já usou 80%");
  });

  it("a cota de outra empresa não aparece", async () => {
    await definirCota(w.db, empA, 2);
    await abrirDeWhatsApp(1, 2);
    const b = await entrarComo(w, EMAIL_DONO_B);
    expect((await obter(b, "/painel")).body).not.toContain("conversas do seu plano");
    expect((await obter(b, "/painel/secretaria/avisos")).body).not.toContain("do seu plano");
  });
});

describe("T3 página de custos: só para o administrador atuando", () => {
  it("o dono recebe 404, sem nenhum dado", async () => {
    await chamarODono(1);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, "/painel/secretaria/custos");
    expect(r.statusCode).toBe(404);
    expect(r.body).not.toContain("R$");
    expect(r.body).not.toContain("Custo");
  });

  it("o funcionário recebe 403", async () => {
    await criarFuncionarioA(w, empA);
    const s = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    expect((await obter(s, "/painel/secretaria/custos")).statusCode).toBe(403);
  });

  it("o administrador sem empresa em atuação vai para /admin", async () => {
    await contaComSenha(w.db.dono, { email: EMAIL_ADMIN, papel: "admin_axiordos", nome: "Admin" });
    const s = await entrarComo(w, EMAIL_ADMIN);
    const r = await obter(s, "/painel/secretaria/custos");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/admin");
  });

  it("o administrador atuando vê o uso do mês, a cota e as conversas com custo e desfecho", async () => {
    await definirCota(w.db, empA, 100);
    await chamarODono(1);
    await abrirConversa(w.s, empA, { canal: "whatsapp", telefone: telefoneReal(1) });
    // Custo conhecido: 1.234.567 microcentavos = R$ 0,0123.
    await comoDonoAtor(w.db.dono, empA, ATOR_SECRETARIA, (c) =>
      c.query("UPDATE public.conversas SET custo_microcentavos = 1234567 WHERE teste"),
    );
    const { s } = await entrarComoAdminAtuando(w, empA);
    const r = await obter(s, "/painel/secretaria/custos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Uso do mês");
    expect(r.body).toContain("Conversas que contam na cota");
    expect(r.body).toContain("1 de 100");
    expect(r.body).toContain("Conversas de teste");
    expect(r.body).toContain("R$ 0,0123");
    expect(r.body).toContain("Chamou o dono");
    expect(r.body).toContain("WhatsApp");
    expect(r.body).toContain("Teste");
  });

  it("as conversas de outra empresa não entram na página", async () => {
    await chamarODono(1, { empresa: mundo.empB });
    const { s } = await entrarComoAdminAtuando(w, empA);
    const r = await obter(s, "/painel/secretaria/custos");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Ainda não há conversas.");
  });
});

describe("T3 formatação do custo (R13: só inteiros)", () => {
  it.each([
    [0n, "R$ 0,0000"],
    [4_999n, "R$ 0,0000"],
    [5_000n, "R$ 0,0001"],
    [10_000n, "R$ 0,0001"],
    [1_234_567n, "R$ 0,0123"],
    [123_456_789n, "R$ 1,2346"],
    [100_000_000n, "R$ 1,0000"],
    [123_456_789_012n, "R$ 1.234,5679"],
  ])("%s microcentavos viram %s", (micro, esperado) => {
    expect(formatarMicrocentavosEmReais(micro)).toBe(esperado);
  });
});

describe("T5 agenda: selo, detalhe e histórico", () => {
  const DIA = () => diaDeHoje(4);

  it("o agendamento da secretária no simulador leva os selos 'pela secretária' e 'teste'", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(1),
    });
    await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00", { nome: "Maria Teste" });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `/painel/agenda?data=${DIA()}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Maria Teste");
    expect(r.body).toContain("pela secretária");
    expect(r.body).toContain(">teste<");
  });

  it("o da conversa de WhatsApp leva 'pela secretária' sem o selo de teste", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "whatsapp",
      telefone: telefoneReal(1),
    });
    await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "11:00", { nome: "Joana Real" });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `/painel/agenda?data=${DIA()}`);
    expect(r.body).toContain("Joana Real");
    expect(r.body).toContain("pela secretária");
    expect(r.body).not.toContain(">teste<");
  });

  it("agendamento feito no painel não leva selo de origem", async () => {
    await inserirAgendamento(w.db, {
      empresa: empA,
      profissional: mundo.m.profissional,
      servico: mundo.m.servico,
      inicio: sp(DIA(), "14:00"),
      fim: sp(DIA(), "14:30"),
      cliente: "Pedro do Painel",
    });
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `/painel/agenda?data=${DIA()}`);
    expect(r.body).toContain("Pedro do Painel");
    expect(r.body).not.toContain("pela secretária");
    expect(r.body).not.toContain("pelo link");
  });

  it("o detalhe diz 'Marcado pela secretária (teste no simulador)' e o histórico diz 'pela secretária'", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(2),
    });
    const id = await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `/painel/agenda/${id}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Marcado pela secretária (teste no simulador)");
    expect(r.body).toContain("Horário marcado em");
    expect(r.body).toContain("pela secretária.");
    expect(r.body).not.toContain("por outra pessoa da equipe");
  });

  it("o detalhe do agendamento de WhatsApp não fala em teste", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "whatsapp",
      telefone: telefoneReal(2),
    });
    const id = await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(s, `/painel/agenda/${id}`);
    expect(r.body).toContain("Marcado pela secretária");
    expect(r.body).not.toContain("teste no simulador");
  });

  it("a remarcação da secretária também tem o ator dela no histórico e o selo de teste", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(3),
    });
    const original = await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00");
    const vez = await vezDe(w.s, conversa);
    const proposta = await w.s.agenda.proporRemarcacao(
      {
        empresaId: empA,
        conversaId: conversa.id,
        telefoneIndice: conversa.telefoneIndice,
        clienteId: conversa.clienteId,
      },
      vez,
      original,
      { inicio: sp(DIA(), "15:00") },
      2,
    );
    expect(proposta.ok).toBe(true);
    if (!proposta.ok) {
      return;
    }
    const conf = await w.s.agenda.confirmarProposta(
      {
        empresaId: empA,
        conversaId: conversa.id,
        telefoneIndice: conversa.telefoneIndice,
        clienteId: conversa.clienteId,
      },
      vez,
      proposta.propostaId,
    );
    expect(conf.ok).toBe(true);
    const s = await entrarComo(w, EMAIL_DONO_A);
    const antigo = await obter(s, `/painel/agenda/${original}`);
    expect(antigo.body).toContain("Horário remarcado em");
    expect(antigo.body).toContain("pela secretária");
    expect(antigo.body).not.toContain("por outra pessoa da equipe");
    const lista = await obter(s, `/painel/agenda?data=${DIA()}`);
    expect(lista.body).toContain(">teste<");
  });

  it("a ação de uma pessoa da equipe continua dizendo 'por você' e 'por outra pessoa da equipe'", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(4),
    });
    const id = await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const cancelar = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      motivo: "teste",
      visto: "confirmado",
    });
    expect(cancelar.statusCode).toBe(303);
    const r = await obter(s, `/painel/agenda/${id}`);
    expect(r.body).toContain("Horário cancelado em");
    expect(r.body).toMatch(/Horário cancelado em [^<]*por você/);
    expect(r.body).toMatch(/Horário marcado em [^<]*pela secretária/);
  });

  it("remarcar pelo painel um horário do simulador mantém o selo 'teste' no horário novo", async () => {
    const conversa = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(6),
    });
    const original = await marcarPelaSecretaria(w.s, mundo.m, conversa, DIA(), "10:00");
    const s = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(s, `/painel/agenda/${original}/remarcar`, {
      profissional: mundo.m.profissional,
      data: DIA(),
      inicio: sp(DIA(), "16:00").toISOString(),
    });
    expect(r.statusCode).toBe(303);
    const novo = String(r.headers.location).split("?")[0]?.split("/").pop() ?? "";
    expect(novo).not.toBe(original);
    const detalhe = await obter(s, `/painel/agenda/${novo}`);
    expect(detalhe.body).toContain("Marcado pela secretária (teste no simulador)");
    expect(detalhe.body).toContain("por você");
  });

  it("agendamentosDeTeste só devolve ids de conversas de teste da própria empresa", async () => {
    const teste = await abrirConversa(w.s, empA, {
      canal: "simulador",
      telefone: telefoneTeste(5),
    });
    const real = await abrirConversa(w.s, empA, { canal: "whatsapp", telefone: telefoneReal(5) });
    const a = await marcarPelaSecretaria(w.s, mundo.m, teste, DIA(), "10:00");
    const b = await marcarPelaSecretaria(w.s, mundo.m, real, DIA(), "11:00", { nome: "Real" });
    expect(await agendamentosDeTeste(empA, [a, b])).toEqual(new Set([a]));
    // Outra empresa não enxerga nada, nem pelo id.
    expect(await agendamentosDeTeste(mundo.empB, [a, b])).toEqual(new Set());
    expect(await agendamentosDeTeste(empA, ["nao-e-uuid"])).toEqual(new Set());
    expect(await agendamentosDeTeste(empA, [])).toEqual(new Set());
  });
});
