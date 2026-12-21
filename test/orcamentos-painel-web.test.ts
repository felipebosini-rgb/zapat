import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { novoNavegador, postarLogado } from "./ajudantes/acesso.ts";
import { comoDonoAtor, prepararCifra } from "./ajudantes/agenda.ts";
import { textoVisivel } from "./ajudantes/financeiro-web.ts";
import {
  aprovarComoDono,
  jpegDe,
  mensagensDe,
  orcamentoDoBanco,
  pngDe,
  semearPedido,
} from "./ajudantes/orcamentos.ts";
import {
  type AmbienteOrcWeb,
  abrirAmbienteOrcWeb,
  type CenaOrcWeb,
  comoDonoDaA,
  fecharAmbienteOrcWeb,
  pedidoComFoto,
  pedidoDeMechas,
  recomecarOrcWeb,
  vencerFoto,
} from "./ajudantes/orcamentos-web.ts";
import { deslocarJanela, lerComoDono, vezDe } from "./ajudantes/secretaria.ts";
import {
  criarFuncionarioA,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
} from "./ajudantes/secretaria-web.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * OC-W. As telas dos orçamentos (fatia 2.1a, PR C): papel e empresa em toda rota, CSRF, as quatro
 * abas, o detalhe (descrição, respostas, fotos, escape), aprovar, "não vou orçar", cancelar, o
 * botão de liberar, a foto servida (cabeçalhos, outra empresa, outro orçamento, vencida), as regras
 * e a contagem do início do painel.
 */

let a: AmbienteOrcWeb;
let c: CenaOrcWeb;

beforeAll(async () => {
  a = await abrirAmbienteOrcWeb();
});
afterAll(async () => {
  await fecharAmbienteOrcWeb(a);
});
beforeEach(async () => {
  c = await recomecarOrcWeb(a);
});

const BASE = "/painel/orcamentos";
const ID_QUALQUER = "0198f6a0-0000-7000-8000-0000000000aa";

/** Um pedido de Mechas esperando o dono, na empresa B (a oficina), para o isolamento. */
async function pedidoDaB(): Promise<string> {
  await prepararCifra(c.empB);
  return semearPedido(a.w.db, c.empB, c.convB, {
    servicoId: c.servicoB,
    tipoPreco: "sob_orcamento",
    precoTabela: 90_000,
    descricao: "Preciso de um orçamento da lataria",
  });
}

const campos = (t: string): Record<string, string> => ({ valor: t, validade: "7" });

// ---------------------------------------------------------------------------------------------
// Papel e empresa
// ---------------------------------------------------------------------------------------------

describe("quem acessa", () => {
  const GETS = (id: string, foto: string) => [
    BASE,
    `${BASE}/${id}`,
    `${BASE}/regras`,
    `${BASE}/${id}/fotos/${foto}`,
  ];
  const POSTS = (id: string) => [
    `${BASE}/${id}/aprovar`,
    `${BASE}/${id}/nao-orcar`,
    `${BASE}/${id}/cancelar`,
    `${BASE}/regras`,
    `${BASE}/regras/servico/${id}`,
  ];

  it("funcionário recebe 403 em todas as rotas, sem escrever nada", async () => {
    const id = await pedidoDeMechas(a, c);
    await criarFuncionarioA(a.w, c.emp);
    const func = await entrarComo(a.w, EMAIL_FUNCIONARIO_A);
    for (const url of GETS(id, ID_QUALQUER)) {
      expect((await obter(func, url)).statusCode, url).toBe(403);
    }
    for (const url of POSTS(id)) {
      expect((await postarLogado(func, url, campos("350,00"))).statusCode, url).toBe(403);
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
  });

  it("administrador sem empresa em atuação vai para /admin em todas as rotas", async () => {
    const id = await pedidoDeMechas(a, c);
    const { s: admin } = await entrarComoAdminAtuando(a.w, c.emp);
    await postarLogado(admin, "/admin/parar-atuar", {});
    for (const url of GETS(id, ID_QUALQUER)) {
      const r = await obter(admin, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/admin");
    }
    for (const url of POSTS(id)) {
      const r = await postarLogado(admin, url, campos("350,00"));
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/admin");
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
  });

  it("sem sessão vai para /entrar", async () => {
    const id = await pedidoDeMechas(a, c);
    const anonimo = novoNavegador(a.w.servidor);
    for (const url of GETS(id, ID_QUALQUER)) {
      const r = await obter(anonimo, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/entrar");
    }
  });

  it("administrador atuando na empresa vê e aprova, e a auditoria leva a conta dele", async () => {
    const id = await pedidoDeMechas(a, c);
    const { s: admin, contaId } = await entrarComoAdminAtuando(a.w, c.emp);
    expect((await obter(admin, BASE)).statusCode).toBe(200);
    const r = await postarLogado(admin, `${BASE}/${id}/aprovar`, campos("350,00"));
    expect(r.statusCode).toBe(303);
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).aprovado_por).toBe(contaId);
  });

  it("orçamento, foto e serviço de outra empresa: 404 em tudo, e nada muda na outra empresa", async () => {
    const idB = await pedidoDaB();
    const dono = await comoDonoDaA(a);
    expect((await obter(dono, `${BASE}/${idB}`)).statusCode).toBe(404);
    expect((await obter(dono, `${BASE}/${idB}/fotos/${ID_QUALQUER}`)).statusCode).toBe(404);
    for (const rota of ["aprovar", "nao-orcar", "cancelar"]) {
      const r = await postarLogado(dono, `${BASE}/${idB}/${rota}`, campos("350,00"));
      expect(r.statusCode, rota).toBe(404);
    }
    const r = await postarLogado(dono, `${BASE}/regras/servico/${c.servicoB}`, {
      tipo_preco: "fixo",
      desconto: "50",
      perguntas: "",
    });
    expect(r.statusCode).toBe(404);
    expect((await orcamentoDoBanco(a.w.db, c.empB, idB)).estado).toBe("esperando_dono");
    const servico = await lerComoDono<{ tipo_preco: string; desconto_maximo_pct: number | null }>(
      a.w.db,
      c.empB,
      "SELECT tipo_preco, desconto_maximo_pct FROM public.servicos WHERE id = $1",
      [c.servicoB],
    );
    expect(servico[0]).toEqual({ tipo_preco: "sob_orcamento", desconto_maximo_pct: null });
    // A lista da empresa A não mostra o pedido da B.
    expect(textoVisivel((await obter(dono, BASE)).body)).not.toContain("lataria");
  });

  it("id que não é UUID: 404", async () => {
    const dono = await comoDonoDaA(a);
    expect((await obter(dono, `${BASE}/nao-e-um-id`)).statusCode).toBe(404);
    expect((await postarLogado(dono, `${BASE}/nao-e-um-id/aprovar`, campos("1"))).statusCode).toBe(
      404,
    );
  });

  it("todo POST exige o _csrf e a origem do painel", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    for (const url of [
      `${BASE}/${id}/aprovar`,
      `${BASE}/${id}/nao-orcar`,
      `${BASE}/${id}/cancelar`,
      `${BASE}/regras`,
      `${BASE}/regras/servico/${c.orcMundo.mechas}`,
    ]) {
      const semToken = await postarForm(dono, url, campos("350,00"));
      expect(semToken.statusCode, url).toBe(403);
      const foraDaOrigem = await postarLogado(dono, url, campos("350,00"), {
        origin: "https://mau.exemplo",
      });
      expect(foraDaOrigem.statusCode, url).toBe(403);
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
  });
});

// ---------------------------------------------------------------------------------------------
// A lista
// ---------------------------------------------------------------------------------------------

describe("a lista de orçamentos", () => {
  it("sem nada, cada aba diz que está vazia; a aba padrão é 'Esperando você'", async () => {
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, BASE);
    expect(r.statusCode).toBe(200);
    const t = textoVisivel(r.body);
    expect(t).toContain("Nenhum orçamento esperando você.");
    for (const aba of ["Esperando você", "Enviados", "Aceitos", "Encerrados"]) {
      expect(t).toContain(aba);
    }
    expect(r.body).toContain('href="/painel/orcamentos?aba=esperando" aria-current="page"');
    expect(textoVisivel((await obter(dono, `${BASE}?aba=aceitos`)).body)).toContain(
      "Nenhum orçamento aceito.",
    );
    expect(textoVisivel((await obter(dono, `${BASE}?aba=qualquer`)).body)).toContain(
      "Nenhum orçamento esperando você.",
    );
  });

  it("cada pedido aparece só na aba do seu estado, com serviço, valor, validade, fotos e o selo de teste", async () => {
    const esperando = await pedidoDeMechas(a, c, "Primeiro pedido");
    const enviado = await pedidoDeMechas(a, c, "Segundo pedido");
    await aprovarComoDono(a.w.db, c.emp, enviado, c.contaDono, { valor: 35_000, dias: 3 });
    const especial = await semearPedido(a.w.db, c.emp, c.conv, {
      descricao: "Pacote para casamento",
    });
    const dono = await comoDonoDaA(a);

    const abaEsperando = await obter(dono, `${BASE}?aba=esperando`);
    expect(abaEsperando.body).toContain(`href="${BASE}/${esperando}"`);
    expect(abaEsperando.body).toContain(`href="${BASE}/${especial}"`);
    expect(abaEsperando.body).not.toContain(`href="${BASE}/${enviado}"`);
    const t1 = textoVisivel(abaEsperando.body);
    expect(t1).toContain("Mechas");
    expect(t1).toContain("Pedido especial");
    expect(t1).toContain("teste");

    const abaEnviados = await obter(dono, `${BASE}?aba=enviados`);
    expect(abaEnviados.body).toContain(`href="${BASE}/${enviado}"`);
    expect(abaEnviados.body).not.toContain(`href="${BASE}/${esperando}"`);
    const t2 = textoVisivel(abaEnviados.body);
    expect(t2).toContain("R$ 350,00");
    expect(t2).toMatch(/válido até \d{2}\/\d{2}/);
    expect(t2).toContain("Enviado ao cliente");
  });

  it("aba de encerrados: não orçado, e a contagem de fotos", async () => {
    const { orcamentoId } = await pedidoComFoto(a, c, pngDe(300));
    const dono = await comoDonoDaA(a);
    expect(textoVisivel((await obter(dono, `${BASE}?aba=esperando`)).body)).toContain("1 foto");
    await postarLogado(dono, `${BASE}/${orcamentoId}/nao-orcar`, {});
    const encerrados = await obter(dono, `${BASE}?aba=encerrados`);
    expect(encerrados.body).toContain(`href="${BASE}/${orcamentoId}"`);
    expect(textoVisivel(encerrados.body)).toContain("Cancelado");
  });
});

// ---------------------------------------------------------------------------------------------
// O detalhe
// ---------------------------------------------------------------------------------------------

describe("o detalhe do orçamento", () => {
  it("mostra a descrição, as perguntas e respostas, as fotos e os formulários de aprovar e não orçar", async () => {
    const { orcamentoId, fotoId } = await pedidoComFoto(
      a,
      c,
      jpegDe(400),
      "Quero mechas californianas",
    );
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, `${BASE}/${orcamentoId}`);
    expect(r.statusCode).toBe(200);
    const t = textoVisivel(r.body);
    expect(t).toContain("Quero mechas californianas");
    expect(t).toContain("Qual a cor desejada?");
    expect(t).toContain("Loiro mel");
    expect(t).toContain("Nunca fiz química");
    expect(t).toContain("Aprovar e enviar");
    expect(t).toContain("Não vou orçar");
    expect(t).not.toContain("Cancelar orçamento");
    expect(r.body).toContain(
      `<img class="pn-orc-foto" src="${BASE}/${orcamentoId}/fotos/${fotoId}"`,
    );
    expect(r.body).toContain(`action="${BASE}/${orcamentoId}/aprovar"`);
    expect(r.body).toContain('name="valor"');
    expect(r.body).toContain('name="validade" value="7"');
    expect(r.body).not.toContain("<script");
    // Link para a conversa do simulador (é um teste).
    expect(r.body).toContain(`href="/painel/secretaria/testar/${c.conv.id}"`);
  });

  it("a validade vem preenchida com a padrão das regras da empresa", async () => {
    await comoDonoAtor(a.w.db.dono, c.emp, a.w.db.ator, (cl) =>
      cl.query("UPDATE public.regras_orcamento SET validade_dias = 15 WHERE empresa_id = $1", [
        c.emp,
      ]),
    );
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    expect((await obter(dono, `${BASE}/${id}`)).body).toContain('name="validade" value="15"');
  });

  it("texto do cliente e do dono é escapado (descrição, respostas e motivo)", async () => {
    const mal = `<script>alert("x")</script><img src=x onerror=alert(1)>`;
    const id = await pedidoDeMechas(a, c, mal);
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, `${BASE}/${id}`);
    expect(r.body).not.toContain("<script>alert");
    expect(r.body).not.toContain("<img src=x");
    expect(r.body).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    // O motivo do dono também.
    const nao = await postarLogado(dono, `${BASE}/${id}/nao-orcar`, {
      motivo: "<b>ocupado</b> & cheio",
    });
    expect(nao.statusCode).toBe(303);
    const depois = await obter(dono, `${BASE}/${id}`);
    expect(depois.body).not.toContain("<b>ocupado</b>");
    expect(depois.body).toContain("&lt;b&gt;ocupado&lt;/b&gt; &amp; cheio");
  });

  it("depois de aprovado mostra valor, validade e o botão de cancelar; sem os formulários de aprovar", async () => {
    const id = await pedidoDeMechas(a, c);
    await aprovarComoDono(a.w.db, c.emp, id, c.contaDono, { valor: 42_000, dias: 4 });
    const dono = await comoDonoDaA(a);
    const t = textoVisivel((await obter(dono, `${BASE}/${id}`)).body);
    expect(t).toContain("R$ 420,00");
    expect(t).toContain("Cancelar orçamento");
    expect(t).not.toContain("Aprovar e enviar");
    expect(t).not.toContain("Não vou orçar");
  });

  it("conversa calada: mostra que a conversa continua esperando o dono e o botão de liberar; liberar funciona", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const antes = textoVisivel((await obter(dono, `${BASE}/${id}`)).body);
    expect(antes).not.toContain("A conversa continua esperando você");
    await a.w.s.conversas.chamarDono(await vezDe(a.w.s, c.conv), { motivo: "reclamacao" });
    const r = await obter(dono, `${BASE}/${id}`);
    expect(textoVisivel(r.body)).toContain("A conversa continua esperando você");
    expect(r.body).toContain(`action="/painel/secretaria/testar/${c.conv.id}/liberar"`);
    expect(textoVisivel(r.body)).toContain("Liberar conversa");
    const lib = await postarLogado(dono, `/painel/secretaria/testar/${c.conv.id}/liberar`, {});
    expect(lib.statusCode).toBe(303);
    expect(textoVisivel((await obter(dono, `${BASE}/${id}`)).body)).not.toContain(
      "A conversa continua esperando você",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Aprovar
// ---------------------------------------------------------------------------------------------

describe("aprovar e enviar", () => {
  it("grava o valor em centavos, manda a mensagem na conversa e volta ao detalhe com o aviso", async () => {
    await a.w.s.conversas.gravarMensagemCliente(c.emp, c.conv.id, "Quero mechas");
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, {
      valor: "1.234,50",
      validade: "10",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/${id}?msg=enviado`);
    const l = await orcamentoDoBanco(a.w.db, c.emp, id);
    expect(l).toMatchObject({
      estado: "enviado",
      valor_centavos: 123_450,
      aprovado_por: c.contaDono,
      entregue_conversa_id: c.conv.id,
    });
    const msgs = await mensagensDe(a.w.db, c.emp, c.conv.id);
    expect(msgs[msgs.length - 1]).toMatchObject({ autor: "secretaria" });
    expect(msgs[msgs.length - 1]?.texto).toContain("R$ 1.234,50");
    const pagina = await obter(dono, String(r.headers.location));
    expect(textoVisivel(pagina.body)).toContain("Valor enviado ao cliente");
    expect(pagina.body).toContain('class="ax-aviso ok"');
  });

  it("valor inválido: 400, o formulário volta com o que foi digitado e nada é gravado", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const casos: Array<[string, string]> = [
      ["", "Informe o valor."],
      ["abc", "Escreva o valor em reais"],
      ["-5", "não pode ser negativo"],
      ["99999999999", "alto demais"],
      ["350.5", "Escreva o valor em reais"],
    ];
    for (const [digitado, parte] of casos) {
      const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, {
        valor: digitado,
        validade: "7",
      });
      expect(r.statusCode, digitado).toBe(400);
      expect(textoVisivel(r.body), digitado).toContain(parte);
      expect(r.body).toContain('name="valor"');
      expect(r.body).toContain(`action="${BASE}/${id}/aprovar"`);
    }
    const volta = await postarLogado(dono, `${BASE}/${id}/aprovar`, {
      valor: "3x5",
      validade: "7",
    });
    expect(volta.body).toContain('value="3x5"');
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("validade fora de 1 a 90, ou que não é número inteiro: 400", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    for (const v of ["0", "91", "", "sete", "7,5", "-1", "1000"]) {
      const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, { valor: "350,00", validade: v });
      expect(r.statusCode, v).toBe(400);
      expect(textoVisivel(r.body), v).toContain("de 1 a 90");
    }
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).estado).toBe("esperando_dono");
  });

  it("os limites valem: 1 e 90 dias passam; R$ 0,01 e R$ 1.000.000,00 passam; R$ 0,00 não", async () => {
    const dono = await comoDonoDaA(a);
    const zero = await pedidoDeMechas(a, c, "zero");
    const recusado = await postarLogado(dono, `${BASE}/${zero}/aprovar`, {
      valor: "0",
      validade: "1",
    });
    expect(recusado.statusCode).toBe(400);
    expect(textoVisivel(recusado.body)).toContain("O valor precisa ser maior que zero");
    const a1 = await pedidoDeMechas(a, c, "um");
    expect(
      (await postarLogado(dono, `${BASE}/${a1}/aprovar`, { valor: "0,01", validade: "1" }))
        .statusCode,
    ).toBe(303);
    const a2 = await pedidoDeMechas(a, c, "dois");
    expect(
      (await postarLogado(dono, `${BASE}/${a2}/aprovar`, { valor: "1.000.000,00", validade: "90" }))
        .statusCode,
    ).toBe(303);
    expect((await orcamentoDoBanco(a.w.db, c.emp, a2)).valor_centavos).toBe(100_000_000);
  });

  it("toque duplo: o segundo vira 303 com aviso calmo e só uma mensagem vai ao cliente", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    expect((await postarLogado(dono, `${BASE}/${id}/aprovar`, campos("350,00"))).statusCode).toBe(
      303,
    );
    const segundo = await postarLogado(dono, `${BASE}/${id}/aprovar`, campos("999,00"));
    expect(segundo.statusCode).toBe(303);
    expect(segundo.headers.location).toBe(`${BASE}/${id}?msg=ja_decidido`);
    expect(textoVisivel((await obter(dono, String(segundo.headers.location))).body)).toContain(
      "já foi decidido",
    );
    expect((await orcamentoDoBanco(a.w.db, c.emp, id)).valor_centavos).toBe(35_000);
    expect(
      (await mensagensDe(a.w.db, c.emp, c.conv.id)).filter((m) => m.autor === "secretaria"),
    ).toHaveLength(1);
  });

  it("com a conversa já terminada: o valor fica registrado e a tela diz que ninguém recebeu a mensagem", async () => {
    const id = await pedidoDeMechas(a, c);
    await deslocarJanela(a.w.db, c.emp, c.conv.id, 25);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, campos("350,00"));
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/${id}?msg=enviado_sem_conversa`);
    const l = await orcamentoDoBanco(a.w.db, c.emp, id);
    expect(l).toMatchObject({ estado: "enviado", entregue_conversa_id: null });
    expect(textoVisivel((await obter(dono, String(r.headers.location))).body)).toContain(
      "A conversa do cliente já terminou",
    );
  });

  it("com a conversa calada: a mensagem vai assim mesmo e a conversa continua calada", async () => {
    const id = await pedidoDeMechas(a, c);
    await a.w.s.conversas.chamarDono(await vezDe(a.w.s, c.conv), { motivo: "reclamacao" });
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/aprovar`, campos("350,00"));
    expect(r.statusCode).toBe(303);
    expect(
      (await mensagensDe(a.w.db, c.emp, c.conv.id)).some((m) => m.texto.includes("R$ 350,00")),
    ).toBe(true);
    expect((await a.w.s.conversas.lerConversa(c.emp, c.conv.id))?.estado).toBe("precisa_do_dono");
    expect(textoVisivel((await obter(dono, String(r.headers.location))).body)).toContain(
      "A conversa continua esperando você",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Não vou orçar e cancelar
// ---------------------------------------------------------------------------------------------

describe("não vou orçar e cancelar", () => {
  it("'não vou orçar' cancela, guarda o motivo cifrado e avisa o cliente na conversa", async () => {
    const id = await pedidoDeMechas(a, c);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/${id}/nao-orcar`, {
      motivo: "Agenda cheia este mês",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/${id}?msg=nao_orcado`);
    const l = await orcamentoDoBanco(a.w.db, c.emp, id);
    expect(l.estado).toBe("cancelado");
    expect(l.cancelado_por).toBe(c.contaDono);
    expect(l.motivo_cancelamento?.subarray(0, 1)).toEqual(Buffer.from([1]));
    expect(l.motivo_cancelamento?.includes(Buffer.from("Agenda cheia"))).toBe(false);
    const msgs = await mensagensDe(a.w.db, c.emp, c.conv.id);
    expect(msgs[msgs.length - 1]?.texto).toContain("não vai conseguir fazer");
    const t = textoVisivel((await obter(dono, String(r.headers.location))).body);
    expect(t).toContain("Pronto. O cliente recebeu a mensagem");
    expect(t).toContain("Agenda cheia este mês");
  });

  it("motivo opcional; com mais de 300 letras dá 400 e nada muda", async () => {
    const dono = await comoDonoDaA(a);
    const sem = await pedidoDeMechas(a, c, "sem motivo");
    expect((await postarLogado(dono, `${BASE}/${sem}/nao-orcar`, {})).statusCode).toBe(303);
    expect((await orcamentoDoBanco(a.w.db, c.emp, sem)).motivo_cancelamento).toBeNull();
    const longo = await pedidoDeMechas(a, c, "longo");
    const r = await postarLogado(dono, `${BASE}/${longo}/nao-orcar`, { motivo: "a".repeat(301) });
    expect(r.statusCode).toBe(400);
    expect(textoVisivel(r.body)).toContain("no máximo 300 letras");
    expect((await orcamentoDoBanco(a.w.db, c.emp, longo)).estado).toBe("esperando_dono");
    const limite = await pedidoDeMechas(a, c, "limite");
    expect(
      (await postarLogado(dono, `${BASE}/${limite}/nao-orcar`, { motivo: "a".repeat(300) }))
        .statusCode,
    ).toBe(303);
  });

  it("cancelar um enviado e um aceito: 303, estado cancelado, sem mensagem nova ao cliente", async () => {
    const dono = await comoDonoDaA(a);
    const enviado = await pedidoDeMechas(a, c, "enviado");
    await aprovarComoDono(a.w.db, c.emp, enviado, c.contaDono);
    const antes = (await mensagensDe(a.w.db, c.emp, c.conv.id)).length;
    const r = await postarLogado(dono, `${BASE}/${enviado}/cancelar`, { motivo: "Errei o valor" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/${enviado}?msg=cancelado`);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toHaveLength(antes);
    const l = await orcamentoDoBanco(a.w.db, c.emp, enviado);
    expect(l).toMatchObject({ estado: "cancelado", cancelado_por: c.contaDono });
    expect(textoVisivel((await obter(dono, String(r.headers.location))).body)).toContain(
      "Orçamento cancelado",
    );

    const aceito = await pedidoDeMechas(a, c, "aceito");
    await aprovarComoDono(a.w.db, c.emp, aceito, c.contaDono);
    await lerComoDono(
      a.w.db,
      c.emp,
      "UPDATE public.orcamentos SET estado = 'aceito', respondido_em = clock_timestamp() WHERE id = $1",
      [aceito],
    );
    expect((await postarLogado(dono, `${BASE}/${aceito}/cancelar`, {})).statusCode).toBe(303);
    expect((await orcamentoDoBanco(a.w.db, c.emp, aceito)).estado).toBe("cancelado");
  });

  it("cancelar o que ainda espera o dono, ou já está encerrado: aviso calmo, sem mudar nada", async () => {
    const dono = await comoDonoDaA(a);
    const esperando = await pedidoDeMechas(a, c);
    const r = await postarLogado(dono, `${BASE}/${esperando}/cancelar`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/${esperando}?msg=ja_decidido`);
    expect((await orcamentoDoBanco(a.w.db, c.emp, esperando)).estado).toBe("esperando_dono");
    await postarLogado(dono, `${BASE}/${esperando}/nao-orcar`, {});
    const de_novo = await postarLogado(dono, `${BASE}/${esperando}/nao-orcar`, {});
    expect(de_novo.headers.location).toBe(`${BASE}/${esperando}?msg=ja_decidido`);
    expect(
      (await mensagensDe(a.w.db, c.emp, c.conv.id)).filter((m) => m.autor === "secretaria"),
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// A foto servida
// ---------------------------------------------------------------------------------------------

describe("a foto servida pelo painel", () => {
  it("devolve os bytes decifrados, o tipo guardado e os cabeçalhos de segurança", async () => {
    const bytes = jpegDe(1500);
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, bytes);
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, `${BASE}/${orcamentoId}/fotos/${fotoId}`);
    expect(r.statusCode).toBe(200);
    expect(Buffer.from(r.rawPayload).equals(Buffer.from(bytes))).toBe(true);
    expect(r.headers["content-type"]).toBe("image/jpeg");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(r.headers["content-disposition"]).toBe("inline");
  });

  it("foto de outro orçamento, de outra empresa ou inexistente: 404", async () => {
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(300));
    const outro = await pedidoDeMechas(a, c, "outro pedido");
    const dono = await comoDonoDaA(a);
    expect((await obter(dono, `${BASE}/${outro}/fotos/${fotoId}`)).statusCode).toBe(404);
    expect((await obter(dono, `${BASE}/${orcamentoId}/fotos/${ID_QUALQUER}`)).statusCode).toBe(404);
    expect((await obter(dono, `${BASE}/${orcamentoId}/fotos/nao-e-um-id`)).statusCode).toBe(404);
    const donoB = await entrarComo(a.w, EMAIL_DONO_B);
    const r = await obter(donoB, `${BASE}/${orcamentoId}/fotos/${fotoId}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers["content-type"]).toContain("text/html");
  });

  it("foto com mais de 12 meses: 404, e o detalhe diz que a foto foi apagada do painel", async () => {
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(300));
    await vencerFoto(a, c.emp, fotoId);
    const dono = await comoDonoDaA(a);
    expect((await obter(dono, `${BASE}/${orcamentoId}/fotos/${fotoId}`)).statusCode).toBe(404);
    const detalhe = await obter(dono, `${BASE}/${orcamentoId}`);
    expect(detalhe.body).not.toContain(`class="pn-orc-foto"`);
    expect(textoVisivel(detalhe.body)).toContain("passaram 12 meses");
  });

  it("sem armazenamento configurado a foto responde 404 (não derruba a tela)", async () => {
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(300));
    const { criarOrcamentosPainel } = await import("../src/db/orcamentos-painel.ts");
    const { obterCofre } = await import("../src/db/chaves.ts");
    const semArmazem = criarOrcamentosPainel({
      comEmpresa: a.w.db.comEmpresa,
      cofre: obterCofre(),
      armazenamento: null,
    });
    expect(await semArmazem.lerFoto(c.emp, orcamentoId, fotoId)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Regras
// ---------------------------------------------------------------------------------------------

describe("as regras de orçamento e desconto", () => {
  it("a página mostra os textos explicativos, as regras da empresa e um formulário por serviço", async () => {
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, `${BASE}/regras`);
    expect(r.statusCode).toBe(200);
    const t = textoVisivel(r.body);
    expect(t).toContain(
      "Para “a partir de”, o preço da tabela é o mínimo. Para “sob orçamento”, o preço da tabela nunca aparece para o cliente.",
    );
    expect(t).toContain(
      "Com desconto máximo de 0 % e todos os serviços com preço fixo, a secretária continua chamando você para desconto e orçamento, como hoje.",
    );
    expect(r.body).toContain('name="desconto" value="10"');
    expect(r.body).toContain('name="limite" value="300,00"');
    expect(r.body).toContain('name="validade" value="7"');
    for (const nome of ["Corte", "Mechas", "Progressiva"]) {
      expect(t).toContain(nome);
    }
    expect(r.body).toContain(`action="${BASE}/regras/servico/${c.orcMundo.mechas}"`);
    expect(r.body).toContain("Qual a cor desejada?\nJá tem química no cabelo?");
    expect(t).not.toContain("Funilaria");
  });

  it("salvar as regras da empresa: grava, volta com o aviso e a tela repete os valores", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/regras`, {
      desconto: "15",
      limite: "1.500,50",
      validade: "10",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${BASE}/regras?ok=regras`);
    const l = await lerComoDono<{ d: number; l: number | null; v: number }>(
      a.w.db,
      c.emp,
      "SELECT desconto_maximo_pct::int AS d, limite_dono_centavos AS l, validade_dias::int AS v FROM public.regras_orcamento",
    );
    expect(l[0]).toEqual({ d: 15, l: 150_050, v: 10 });
    const pagina = await obter(dono, String(r.headers.location));
    expect(textoVisivel(pagina.body)).toContain("Regras da empresa guardadas.");
    expect(pagina.body).toContain('name="limite" value="1.500,50"');
  });

  it("limite em branco = sem limite; empresa sem linha de regras ganha a linha na primeira gravação", async () => {
    await lerComoDono(a.w.db, c.emp, "DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [
      c.emp,
    ]).catch(() => undefined);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/regras`, {
      desconto: "0",
      limite: "",
      validade: "7",
    });
    expect(r.statusCode).toBe(303);
    const l = await lerComoDono<{ l: number | null }>(
      a.w.db,
      c.emp,
      "SELECT limite_dono_centavos AS l FROM public.regras_orcamento",
    );
    expect(l[0]?.l).toBeNull();
  });

  it("percentual, limite e validade inválidos: 400 com o formulário de volta e nada gravado", async () => {
    const dono = await comoDonoDaA(a);
    const casos: Array<[Record<string, string>, string]> = [
      [{ desconto: "101", limite: "", validade: "7" }, "de 0 a 100"],
      [{ desconto: "abc", limite: "", validade: "7" }, "de 0 a 100"],
      [{ desconto: "-1", limite: "", validade: "7" }, "de 0 a 100"],
      [{ desconto: "5,5", limite: "", validade: "7" }, "de 0 a 100"],
      [{ desconto: "10", limite: "abc", validade: "7" }, "Escreva o valor em reais"],
      [{ desconto: "10", limite: "-3", validade: "7" }, "não pode ser negativo"],
      [{ desconto: "10", limite: "99999999999", validade: "7" }, "alto demais"],
      [{ desconto: "10", limite: "", validade: "0" }, "de 1 a 90"],
      [{ desconto: "10", limite: "", validade: "91" }, "de 1 a 90"],
      [{ desconto: "10", limite: "", validade: "" }, "de 1 a 90"],
    ];
    for (const [corpo, parte] of casos) {
      const r = await postarLogado(dono, `${BASE}/regras`, corpo);
      expect(r.statusCode, JSON.stringify(corpo)).toBe(400);
      expect(textoVisivel(r.body), JSON.stringify(corpo)).toContain(parte);
    }
    const l = await lerComoDono<{ d: number }>(
      a.w.db,
      c.emp,
      "SELECT desconto_maximo_pct::int AS d FROM public.regras_orcamento",
    );
    expect(l[0]?.d).toBe(10);
    const volta = await postarLogado(dono, `${BASE}/regras`, {
      desconto: "777",
      limite: "12,34",
      validade: "7",
    });
    expect(volta.body).toContain('name="desconto" value="777"');
    expect(volta.body).toContain('name="limite" value="12,34"');
  });

  it("regras de um serviço: tipo de preço, desconto próprio (vazio = usa o da empresa) e perguntas, uma por linha", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/regras/servico/${c.orcMundo.progressiva}`, {
      tipo_preco: "a_partir_de",
      desconto: "5",
      perguntas: "Qual o comprimento?\r\n\r\n  Já fez química?  \r\n",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(
      `${BASE}/regras?ok=servico&s=${c.orcMundo.progressiva}#s-${c.orcMundo.progressiva}`,
    );
    const s1 = await lerComoDono<{ tipo_preco: string; d: number | null; p: string[] }>(
      a.w.db,
      c.emp,
      "SELECT tipo_preco, desconto_maximo_pct::int AS d, perguntas_orcamento AS p FROM public.servicos WHERE id = $1",
      [c.orcMundo.progressiva],
    );
    expect(s1[0]).toEqual({
      tipo_preco: "a_partir_de",
      d: 5,
      p: ["Qual o comprimento?", "Já fez química?"],
    });
    const vazio = await postarLogado(dono, `${BASE}/regras/servico/${c.orcMundo.progressiva}`, {
      tipo_preco: "fixo",
      desconto: "",
      perguntas: "",
    });
    expect(vazio.statusCode).toBe(303);
    const s2 = await lerComoDono<{ tipo_preco: string; d: number | null; p: string[] }>(
      a.w.db,
      c.emp,
      "SELECT tipo_preco, desconto_maximo_pct::int AS d, perguntas_orcamento AS p FROM public.servicos WHERE id = $1",
      [c.orcMundo.progressiva],
    );
    expect(s2[0]).toEqual({ tipo_preco: "fixo", d: null, p: [] });
    const pagina = await obter(dono, String(r.headers.location));
    expect(textoVisivel(pagina.body)).toContain("Regras do serviço guardadas.");
  });

  it("serviço com dado inválido: 400 só naquele serviço, com o que foi digitado, e nada gravado", async () => {
    const dono = await comoDonoDaA(a);
    const url = `${BASE}/regras/servico/${c.orcMundo.mechas}`;
    const seis = Array.from({ length: 6 }, (_v, i) => `Pergunta ${i + 1}`).join("\n");
    const casos: Array<[Record<string, string>, string]> = [
      [{ tipo_preco: "gratis", desconto: "", perguntas: "" }, "Escolha como o serviço é cobrado"],
      [{ tipo_preco: "fixo", desconto: "101", perguntas: "" }, "de 0 a 100"],
      [{ tipo_preco: "fixo", desconto: "x", perguntas: "" }, "de 0 a 100"],
      [{ tipo_preco: "fixo", desconto: "", perguntas: seis }, "até 5 perguntas"],
      [{ tipo_preco: "fixo", desconto: "", perguntas: "a".repeat(201) }, "até 200 letras"],
    ];
    for (const [corpo, parte] of casos) {
      const r = await postarLogado(dono, url, corpo);
      expect(r.statusCode, JSON.stringify(corpo).slice(0, 80)).toBe(400);
      expect(textoVisivel(r.body)).toContain(parte);
    }
    const serv = await lerComoDono<{ tipo_preco: string; p: string[] }>(
      a.w.db,
      c.emp,
      "SELECT tipo_preco, perguntas_orcamento AS p FROM public.servicos WHERE id = $1",
      [c.orcMundo.mechas],
    );
    expect(serv[0]?.tipo_preco).toBe("sob_orcamento");
    expect(serv[0]?.p).toHaveLength(2);
    const volta = await postarLogado(dono, url, {
      tipo_preco: "fixo",
      desconto: "250",
      perguntas: "Minha pergunta",
    });
    expect(volta.body).toContain('value="250"');
    expect(volta.body).toContain("Minha pergunta");
  });

  it("serviço que não existe: 404", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${BASE}/regras/servico/${ID_QUALQUER}`, {
      tipo_preco: "fixo",
      desconto: "",
      perguntas: "",
    });
    expect(r.statusCode).toBe(404);
    const ruim = await postarLogado(dono, `${BASE}/regras/servico/${ID_QUALQUER}`, {
      tipo_preco: "xx",
      desconto: "",
      perguntas: "",
    });
    expect(ruim.statusCode).toBe(404);
  });

  it("serviço inativo: 404 também com dado válido, e nada é gravado", async () => {
    const dono = await comoDonoDaA(a);
    await lerComoDono(a.w.db, c.emp, "UPDATE public.servicos SET ativo = false WHERE id = $1", [
      c.orcMundo.progressiva,
    ]);
    const url = `${BASE}/regras/servico/${c.orcMundo.progressiva}`;
    const valido = await postarLogado(dono, url, {
      tipo_preco: "sob_orcamento",
      desconto: "5",
      perguntas: "Qual o comprimento?",
    });
    expect(valido.statusCode).toBe(404);
    const ruim = await postarLogado(dono, url, { tipo_preco: "xx", desconto: "", perguntas: "" });
    expect(ruim.statusCode).toBe(404);
    const serv = await lerComoDono<{ tipo_preco: string }>(
      a.w.db,
      c.emp,
      "SELECT tipo_preco FROM public.servicos WHERE id = $1",
      [c.orcMundo.progressiva],
    );
    expect(serv[0]?.tipo_preco).not.toBe("sob_orcamento");
  });

  it("o que o dono digitou e volta no 400 é escapado (nome do serviço, perguntas, regras da empresa)", async () => {
    const dono = await comoDonoDaA(a);
    await lerComoDono(a.w.db, c.emp, "UPDATE public.servicos SET nome = $2 WHERE id = $1", [
      c.orcMundo.mechas,
      "Mechas <script>alert(7)</script>",
    ]);
    const pagina = await obter(dono, `${BASE}/regras`);
    expect(pagina.body).not.toContain("<script>alert(7)");
    expect(pagina.body).toContain("Mechas &lt;script&gt;alert(7)&lt;/script&gt;");

    const ruim = await postarLogado(dono, `${BASE}/regras/servico/${c.orcMundo.mechas}`, {
      tipo_preco: "gratis",
      desconto: `"><script>alert(8)</script>`,
      perguntas: `</textarea><script>alert(9)</script>`,
    });
    expect(ruim.statusCode).toBe(400);
    for (const n of ["alert(7)", "alert(8)", "alert(9)"]) {
      expect(ruim.body).not.toContain(`<script>${n}`);
    }
    expect(ruim.body).not.toContain("</textarea><script>");
    expect(ruim.body).toContain("&lt;script&gt;alert(9)&lt;/script&gt;");

    const regras = await postarLogado(dono, `${BASE}/regras`, {
      desconto: `"><script>alert(10)</script>`,
      limite: `<script>alert(11)</script>`,
      validade: `<script>alert(12)</script>`,
    });
    expect(regras.statusCode).toBe(400);
    for (const n of ["alert(10)", "alert(11)", "alert(12)"]) {
      expect(regras.body).not.toContain(`<script>${n}`);
    }
    expect(regras.body).toContain("&lt;script&gt;alert(11)&lt;/script&gt;");
  });

  it("pôr um serviço como sob orçamento pelas regras liga os orçamentos da empresa", async () => {
    // A oficina começa sem serviço sob orçamento; a tela de regras o liga.
    await lerComoDono(
      a.w.db,
      c.empB,
      "UPDATE public.servicos SET tipo_preco = 'fixo' WHERE id = $1",
      [c.servicoB],
    );
    const donoB = await entrarComo(a.w, EMAIL_DONO_B);
    const r = await postarLogado(donoB, `${BASE}/regras/servico/${c.servicoB}`, {
      tipo_preco: "sob_orcamento",
      desconto: "",
      perguntas: "Qual o carro?",
    });
    expect(r.statusCode).toBe(303);
    expect(await a.orc.sec.orcamentosLigados(c.empB)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// O início do painel e o log
// ---------------------------------------------------------------------------------------------

describe("o início do painel", () => {
  const abrir = async (s: ServidorDeTeste) => textoVisivel((await obter(s, "/painel")).body);

  it("com 0 orçamentos esperando, o texto de hoje não muda", async () => {
    const dono = await comoDonoDaA(a);
    const t = await abrir(dono);
    expect(t).not.toContain("esperando você");
    expect(t).toContain("Aqui você configura o seu negócio.");
  });

  it("com N maior que 0, diz '1 orçamento esperando você' ou 'N orçamentos esperando você', com o link", async () => {
    const dono = await comoDonoDaA(a);
    await pedidoDeMechas(a, c, "um");
    const um = await obter(dono, "/painel");
    expect(textoVisivel(um.body)).toContain("1 orçamento esperando você");
    expect(um.body).toContain('<a href="/painel/orcamentos">Ver orçamentos</a>');
    await pedidoDeMechas(a, c, "dois");
    expect(await abrir(dono)).toContain("2 orçamentos esperando você");
  });

  it("só conta o que espera o dono, e só da empresa da sessão", async () => {
    const dono = await comoDonoDaA(a);
    const id = await pedidoDeMechas(a, c);
    await pedidoDaB();
    await pedidoDaB();
    expect(await abrir(dono)).toContain("1 orçamento esperando você");
    await postarLogado(dono, `${BASE}/${id}/nao-orcar`, {});
    expect(await abrir(dono)).not.toContain("esperando você");
    const donoB = await entrarComo(a.w, EMAIL_DONO_B);
    expect(await abrir(donoB)).toContain("2 orçamentos esperando você");
  });

  it("o administrador atuando também vê a contagem; o funcionário não vê nada de orçamentos", async () => {
    await pedidoDeMechas(a, c);
    const { s: admin } = await entrarComoAdminAtuando(a.w, c.emp);
    expect(await abrir(admin)).toContain("1 orçamento esperando você");
    await criarFuncionarioA(a.w, c.emp);
    const func = await entrarComo(a.w, EMAIL_FUNCIONARIO_A);
    expect(await abrir(func)).not.toContain("orçamento");
  });
});

describe("log sem texto", () => {
  it("descrição, respostas, motivo, valor e foto nunca vão para o log", async () => {
    const descricao = "DESCRICAO-SIGILOSA-5521";
    const motivo = "MOTIVO-SIGILOSO-8830";
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(300), descricao);
    const dono = await comoDonoDaA(a);
    await obter(dono, `${BASE}/${orcamentoId}`);
    await obter(dono, `${BASE}/${orcamentoId}/fotos/${fotoId}`);
    await postarLogado(dono, `${BASE}/${orcamentoId}/aprovar`, {
      valor: "VALOR-4477",
      validade: "7",
    });
    await postarLogado(dono, `${BASE}/${orcamentoId}/aprovar`, campos("351,23"));
    await postarLogado(dono, `${BASE}/${orcamentoId}/cancelar`, { motivo });
    await obter(dono, BASE);
    const log = a.w.servidor.logs.texto();
    expect(log.length).toBeGreaterThan(100);
    for (const proibido of [descricao, motivo, "Loiro mel", "VALOR-4477", "351,23", "iVBOR"]) {
      expect(log).not.toContain(proibido);
    }
    expect(log).toContain(`${BASE}/${orcamentoId}/fotos/${fotoId}`);
  });
});
