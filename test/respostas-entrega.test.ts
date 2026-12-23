import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { aplicarItemResposta, type ItemResposta } from "../src/db/mudancas-config.ts";
import {
  decidirPergunta,
  ErroRespostas,
  type ModoDaResposta,
  type Respostas,
} from "../src/db/respostas.ts";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { tamanhoDasRespostas } from "../src/dominio/respostas.ts";
import type { Canal } from "../src/dominio/secretaria.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
} from "./ajudantes/agenda.ts";
import { mundoDono, semearConta } from "./ajudantes/modo-dono.ts";
import {
  calar,
  contarComoDono,
  contextoDe,
  ENTRADA_MAX_LETRAS,
  encherAte,
  envelhecerResposta,
  instanteDaDecisao,
  instanteDaResposta,
  lerPergunta,
  lerResposta,
  mensagensDe,
  pegarVezDe,
  respostasDe,
  semearPergunta,
  semearResposta,
  tamanhoNoBanco,
} from "./ajudantes/respostas.ts";
import { envelhecerVez, inserirConversaDireta, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * A entrega ao cliente e as perguntas ao dono (PR A, etapa 2): as decisões do painel (guardar, só
 * desta vez, dispensar, trocar), a janela de 24 horas, a conversa calada, a lista cheia, a corrida
 * entre contas, a pergunta da secretária (vez, limite de três por telefone, repetida) e as novidades
 * da conversa. Ids `RE-…`.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

type Pedido = Parameters<Respostas["responderPeloPainel"]>[0];

const R = () => respostasDe(a);

/** Um pedido do painel com os valores comuns; o que muda vem em `o`. */
function pedido(
  empresaId: EmpresaId,
  conta: ContaId,
  perguntaId: string,
  o: Partial<Pedido> = {},
): Pedido {
  return {
    empresaId,
    conta,
    perguntaId,
    texto: "Sim.",
    perguntaGuardada: "Tem estacionamento?",
    modo: "guardar" as ModoDaResposta,
    substitui: null,
    ...o,
  };
}

/** Uma conversa nova do telefone dado (janela aberta, salvo `horasAtras`). */
function conversa(
  empresa: EmpresaId,
  telefone: string,
  o: { horasAtras?: number; canal?: Canal } = {},
): Promise<string> {
  return inserirConversaDireta(a, empresa, { telefone, ...o });
}

const mudancas = (empresa: EmpresaId): Promise<number> =>
  contarComoDono(a, empresa, "SELECT count(*)::int AS n FROM public.mudancas_config");

/** Quantas perguntas esperam na empresa (os testes que usam isto têm um telefone só). */
const esperandoDaEmpresa = (empresa: EmpresaId): Promise<number> =>
  contarComoDono(
    a,
    empresa,
    "SELECT count(*)::int AS n FROM public.perguntas_ao_dono WHERE estado = 'esperando'",
  );

describe("RE-1 duas contas decidem a mesma pergunta ao mesmo tempo", () => {
  it("guardar e guardar: uma ok, outra ja_decidido; UMA mensagem; uma resposta no máximo", async () => {
    const w = await mundoDono(a);
    const outra = await semearConta(a, w.empresa);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const [x, y] = await Promise.all([
      R().responderPeloPainel(pedido(w.empresa, w.conta, p)),
      R().responderPeloPainel(pedido(w.empresa, outra, p)),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x, y]).toContainEqual(expect.objectContaining({ ok: false, motivo: "ja_decidido" }));
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
    expect(await R().respostasAtivas(w.empresa)).toHaveLength(1);
  });

  it("guardar e só desta vez: uma ok, outra ja_decidido; UMA mensagem; resposta só se guardou", async () => {
    const w = await mundoDono(a);
    const outra = await semearConta(a, w.empresa);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const [guardar, so] = await Promise.all([
      R().responderPeloPainel(pedido(w.empresa, w.conta, p)),
      R().responderPeloPainel(pedido(w.empresa, outra, p, { modo: "so_desta_vez" })),
    ]);
    expect([guardar.ok, so.ok].filter(Boolean)).toHaveLength(1);
    expect([guardar, so]).toContainEqual(
      expect.objectContaining({ ok: false, motivo: "ja_decidido" }),
    );
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
    expect(await R().respostasAtivas(w.empresa)).toHaveLength(guardar.ok ? 1 : 0);
  });
});

describe("RE-2 responder e dispensar ao mesmo tempo", () => {
  it("só um vale: ou respondida com uma mensagem, ou dispensada sem mensagem e sem resposta", async () => {
    const w = await mundoDono(a);
    const outra = await semearConta(a, w.empresa);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const [resposta, dispensa] = await Promise.all([
      R().responderPeloPainel(pedido(w.empresa, w.conta, p)),
      R().dispensarPergunta(w.empresa, p, outra),
    ]);
    expect([resposta.ok, dispensa.ok].filter(Boolean)).toHaveLength(1);
    const estado = (await lerPergunta(a, w.empresa, p))?.estado;
    if (resposta.ok) {
      expect(estado).toBe("respondida");
      expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
    } else {
      expect(estado).toBe("dispensada");
      expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
      expect(await R().respostasAtivas(w.empresa)).toHaveLength(0);
    }
  });
});

describe("RE-3 lista cheia com duas respostas de 826 letras ao mesmo tempo", () => {
  it("uma ok, outra lista_cheia; a pergunta da recusada segue esperando, sem mensagem", async () => {
    const w = await mundoDono(a);
    // Uma entrada cheia (pergunta de 200 letras, texto de 600, 26 de formato) são 826 letras.
    expect(tamanhoDasRespostas([{ pergunta: "p".repeat(200), texto: "t".repeat(600) }])).toBe(
      ENTRADA_MAX_LETRAS,
    );
    await encherAte(a, w.empresa, w.conta, 3174);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p1 = await semearPergunta(a, { empresa: w.empresa, id: c }, "Pergunta um?");
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c }, "Pergunta dois?");
    const [x, y] = await Promise.all([
      R().responderPeloPainel(
        pedido(w.empresa, w.conta, p1, {
          texto: "t".repeat(600),
          perguntaGuardada: "a".repeat(200),
        }),
      ),
      R().responderPeloPainel(
        pedido(w.empresa, w.conta, p2, {
          texto: "t".repeat(600),
          perguntaGuardada: "b".repeat(200),
        }),
      ),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x, y]).toContainEqual({ ok: false, motivo: "lista_cheia" });
    const recusada = x.ok ? p2 : p1;
    expect((await lerPergunta(a, w.empresa, recusada))?.estado).toBe("esperando");
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
    expect(await tamanhoNoBanco(a, w.empresa)).toBe(4000);
  });
});

describe("RE-4 guardar com janela aberta", () => {
  it("o cliente recebe a frase exata; a resposta fica ativa; a pergunta vira respondida; sem mudança de configuração", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { texto: "Sim, na rua de trás." }),
    );
    expect(r).toMatchObject({ ok: true, entregue: true });
    if (!r.ok || r.respostaId === null) {
      throw new Error("a resposta devia ter id");
    }
    const msgs = await mensagensDe(a, w.empresa, c);
    expect(msgs).toEqual([
      {
        seq: 1,
        autor: "secretaria",
        texto: 'Sobre a sua pergunta "Tem estacionamento?": Sim, na rua de trás.',
      },
    ]);
    expect(await R().respostasAtivas(w.empresa)).toEqual([
      { id: r.respostaId, pergunta: "Tem estacionamento?", texto: "Sim, na rua de trás." },
    ]);
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({
      estado: "respondida",
      guardou: true,
      resposta_id: r.respostaId,
      entregue_conversa_id: c,
      entregue_seq: 1,
    });
    expect(await R().entregasDaConversa(await contextoDe(a, w.empresa, c))).toEqual([1]);
    expect(await mudancas(w.empresa)).toBe(0);
  });
});

describe("RE-5 a pergunta guardada é outra que a original", () => {
  it("a mensagem cita a original; a lista guarda a outra", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, {
        perguntaGuardada: "Tem vaga para moto?",
        texto: "Sim, no fundo.",
      }),
    );
    expect(r.ok).toBe(true);
    expect((await mensagensDe(a, w.empresa, c))[0]?.texto).toBe(
      'Sobre a sua pergunta "Tem estacionamento?": Sim, no fundo.',
    );
    expect(await R().respostasAtivas(w.empresa)).toEqual([
      expect.objectContaining({ pergunta: "Tem vaga para moto?", texto: "Sim, no fundo." }),
    ]);
  });
});

describe("RE-6 janela fechada e guardar", () => {
  it("guarda, entregue false, sem mensagem", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25 });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const r = await R().responderPeloPainel(pedido(w.empresa, w.conta, p));
    expect(r).toMatchObject({ ok: true, entregue: false });
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect(await R().respostasAtivas(w.empresa)).toHaveLength(1);
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({
      estado: "respondida",
      guardou: true,
      entregue_conversa_id: null,
      entregue_seq: null,
    });
  });
});

describe("RE-7 janela fechada e só desta vez", () => {
  it("janela_fechada, a pergunta segue esperando; depois, com outra conversa aberta, responde", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25 });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Tem estacionamento?");
    const recusada = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { modo: "so_desta_vez" }),
    );
    expect(recusada).toEqual({ ok: false, motivo: "janela_fechada" });
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("esperando");
    expect(await mensagensDe(a, w.empresa, c1)).toHaveLength(0);

    const c2 = await conversa(w.empresa, telefoneReal(1));
    const depois = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { modo: "so_desta_vez" }),
    );
    expect(depois).toMatchObject({ ok: true, entregue: true, respostaId: null });
    expect(await mensagensDe(a, w.empresa, c2)).toHaveLength(1);
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({
      guardou: false,
      entregue_conversa_id: c2,
    });
  });
});

describe("RE-8 janela de entrega: a mesma conversa do telefone e do canal", () => {
  it("janela da original fechada e outra do mesmo telefone e canal aberta: entrega na outra", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25, canal: "whatsapp" });
    const c2 = await conversa(w.empresa, telefoneReal(1), { canal: "whatsapp" });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { modo: "so_desta_vez", texto: "Aceitamos." }),
    );
    expect(r).toMatchObject({ ok: true, entregue: true });
    expect((await mensagensDe(a, w.empresa, c2))[0]?.texto).toBe(
      'Sobre a sua pergunta "Aceita pix?": Aceitamos.',
    );
    expect(await mensagensDe(a, w.empresa, c1)).toHaveLength(0);
    expect(await R().entregasDaConversa(await contextoDe(a, w.empresa, c2))).toEqual([1]);
    expect(await R().entregasDaConversa(await contextoDe(a, w.empresa, c1))).toEqual([]);
  });

  it("de outro telefone ou de outro canal não entrega: janela_fechada", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25, canal: "whatsapp" });
    const outroTelefone = await conversa(w.empresa, telefoneReal(2), { canal: "whatsapp" });
    const outroCanal = await conversa(w.empresa, telefoneReal(1), { canal: "simulador" });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { modo: "so_desta_vez" }),
    );
    expect(r).toEqual({ ok: false, motivo: "janela_fechada" });
    expect(await mensagensDe(a, w.empresa, outroTelefone)).toHaveLength(0);
    expect(await mensagensDe(a, w.empresa, outroCanal)).toHaveLength(0);
  });
});

describe("RE-9 conversa calada", () => {
  it("entrega, e a conversa continua calada", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    await calar(a, w.empresa, c);
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const r = await R().responderPeloPainel(pedido(w.empresa, w.conta, p));
    expect(r).toMatchObject({ ok: true, entregue: true });
    const { rows } = await comoDonoAtor(a.dono, w.empresa, a.ator, (cl) =>
      cl.query<{ estado: string }>("SELECT estado FROM public.conversas WHERE id = $1", [c]),
    );
    expect(rows[0]?.estado).toBe("precisa_do_dono");
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
  });
});

describe("RE-10 trocar uma resposta com antes diferente ou id inexistente", () => {
  it("ja_alterado e nao_encontrado; nada é enviado nem decidido", async () => {
    const w = await mundoDono(a);
    const resposta = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Tem estacionamento?",
      texto: "Sim.",
    });
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    const diferente = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, {
        substitui: { id: resposta, antes: { pergunta: "Tem estacionamento?", texto: "Não." } },
        texto: "Tem sim.",
      }),
    );
    expect(diferente).toEqual({ ok: false, motivo: "ja_alterado" });
    const inexistente = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, {
        texto: "Tem sim.",
        substitui: { id: randomUUID(), antes: { pergunta: "Tem estacionamento?", texto: "Sim." } },
      }),
    );
    expect(inexistente).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("esperando");
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect(await lerResposta(a, w.empresa, resposta)).toMatchObject({ texto: "Sim." });
  });
});

describe("RE-11 decidirPergunta recusada depois de aplicar, na mesma transação", () => {
  it("com ROLLBACK TO: nada guardado, nada enviado, nada no histórico", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25 });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Aceita pix?");
    const cifrador = await prepararCifra(w.empresa);
    const item: ItemResposta = {
      alvo: "resposta",
      id: randomUUID(),
      nome: "Aceita pix?",
      antes: null,
      depois: { pergunta: "Aceita pix?", texto: "Sim." },
    };
    const decisao = await a.comEmpresa(
      w.empresa,
      async (tx) => {
        await tx.query("SAVEPOINT teste_decisao");
        const gravada = await aplicarItemResposta(tx, w.empresa, item, w.conta);
        expect(gravada.ok).toBe(true);
        // Sem janela e sem resposta: recusa depois de a resposta já estar gravada nesta transação.
        const d = await decidirPergunta(tx, {
          empresaId: w.empresa,
          cifrador,
          perguntaId: p,
          textoAoCliente: "Sobre a sua pergunta",
          respostaId: null,
          enviar: true,
          conta: w.conta,
        });
        await tx.query("ROLLBACK TO SAVEPOINT teste_decisao");
        return d;
      },
      { atorId: w.conta },
    );
    expect(decisao).toEqual({ ok: false, motivo: "janela_fechada" });
    expect(await R().respostasAtivas(w.empresa)).toHaveLength(0);
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("esperando");
  });
});

describe("RE-12 decidirPergunta com enviar falso", () => {
  it("com resposta: guarda, sem mensagem mesmo com janela aberta; sem resposta: lança erro_interno", async () => {
    const w = await mundoDono(a);
    const resposta = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Aceita pix?",
      texto: "Sim.",
    });
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Aceita pix?");
    const cifrador = await prepararCifra(w.empresa);
    const decidida = await a.comEmpresa(
      w.empresa,
      (tx) =>
        decidirPergunta(tx, {
          empresaId: w.empresa,
          cifrador,
          perguntaId: p,
          textoAoCliente: "não usado",
          respostaId: resposta,
          enviar: false,
          conta: w.conta,
        }),
      { atorId: w.conta },
    );
    expect(decidida).toEqual({ ok: true, entregue: false });
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({
      estado: "respondida",
      guardou: true,
    });

    const c2 = await conversa(w.empresa, telefoneReal(2));
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Aceita cartão?");
    const erro = await a
      .comEmpresa(
        w.empresa,
        (tx) =>
          decidirPergunta(tx, {
            empresaId: w.empresa,
            cifrador,
            perguntaId: p2,
            textoAoCliente: "x",
            respostaId: null,
            enviar: false,
            conta: w.conta,
          }),
        { atorId: w.conta },
      )
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroRespostas);
    expect(erro).toMatchObject({ codigo: "erro_interno" });
    expect((await lerPergunta(a, w.empresa, p2))?.estado).toBe("esperando");
  });
});

describe("RE-13 empresa B não vê nem muda nada da empresa A (R2)", () => {
  it("responder, dispensar, mudar e listar: nada visível, nada muda", async () => {
    const w = await mundoDono(a);
    const outra = await mundoDono(a);
    const resposta = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Tem estacionamento?",
      texto: "Sim.",
    });
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    expect(await R().responderPeloPainel(pedido(outra.empresa, outra.conta, p))).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await R().dispensarPergunta(outra.empresa, p, outra.conta)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(
      await R().mudarPeloPainel({
        empresaId: outra.empresa,
        conta: outra.conta,
        item: {
          alvo: "resposta",
          id: resposta,
          nome: "Tem estacionamento?",
          antes: { ativa: true },
          depois: { ativa: false },
        },
      }),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
    expect(await R().perguntasEsperando(outra.empresa)).toEqual([]);
    expect(await R().respostasAtivas(outra.empresa)).toEqual([]);
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("esperando");
    expect(await lerResposta(a, w.empresa, resposta)).toMatchObject({ ativa: true, texto: "Sim." });
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
  });
});

describe("RE-14 ator de sistema como conta", () => {
  it("ator_invalido nas três operações do painel, para a secretária, o link e o pagamento", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    for (const conta of [ATOR_SECRETARIA, ATOR_LINK_PUBLICO, ATOR_PAGAMENTO]) {
      await expect(R().responderPeloPainel(pedido(w.empresa, conta, p))).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(R().dispensarPergunta(w.empresa, p, conta)).rejects.toMatchObject({
        codigo: "ator_invalido",
      });
      await expect(
        R().mudarPeloPainel({
          empresaId: w.empresa,
          conta,
          item: {
            alvo: "resposta",
            id: randomUUID(),
            nome: "Tem estacionamento?",
            antes: { ativa: true },
            depois: { ativa: false },
          },
        }),
      ).rejects.toMatchObject({ codigo: "ator_invalido" });
    }
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("esperando");
  });
});

describe("RE-15 criar pergunta: criada, repetida, limite", () => {
  it("criada; repetida com outra caixa, acento e pontuação; três criadas e a quarta; a quarta igual a uma das três", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c);
    const r = R();
    expect(await r.criarPergunta(vez, "Tem estacionamento?")).toBe("criada");
    expect(await r.criarPergunta(vez, "TÊM ESTACIONAMENTO!!!")).toBe("repetida");
    expect(await r.criarPergunta(vez, "Aceita pix?")).toBe("criada");
    expect(await r.criarPergunta(vez, "Abre no domingo?")).toBe("criada");
    expect(await r.criarPergunta(vez, "Vocês entregam?")).toBe("limite");
    expect(await r.criarPergunta(vez, "Abre no domingo?")).toBe("repetida");
    expect(await esperandoDaEmpresa(w.empresa)).toBe(3);
  });
});

describe("RE-16 limite por telefone, não por conversa", () => {
  it("duas numa conversa e uma noutra do mesmo telefone: a quarta é limite; outro telefone e depois de responder uma, criada", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const c2 = await conversa(w.empresa, telefoneReal(1));
    const c3 = await conversa(w.empresa, telefoneReal(2));
    const v1 = await pegarVezDe(a, w.empresa, c1);
    const v2 = await pegarVezDe(a, w.empresa, c2);
    const v3 = await pegarVezDe(a, w.empresa, c3);
    const r = R();
    expect(await r.criarPergunta(v1, "Aceita pix?")).toBe("criada");
    expect(await r.criarPergunta(v1, "Tem wi-fi?")).toBe("criada");
    expect(await r.criarPergunta(v2, "Aceita cartão?")).toBe("criada");
    expect(await r.criarPergunta(v1, "Abre aos domingos?")).toBe("limite");
    expect(await r.criarPergunta(v3, "Tem estacionamento?")).toBe("criada");
    const pendentes = await r.perguntasEsperando(w.empresa);
    const pix = pendentes.find((x) => x.pergunta === "Aceita pix?");
    expect(pix).toBeDefined();
    await r.responderPeloPainel(
      pedido(w.empresa, w.conta, pix?.id ?? "", { modo: "so_desta_vez", texto: "Aceitamos." }),
    );
    expect(await r.criarPergunta(v1, "Abre aos domingos?")).toBe("criada");
  });
});

describe("RE-17 quatro perguntas ao mesmo tempo do mesmo telefone", () => {
  it("no máximo três linhas: três criadas e uma limite", async () => {
    const w = await mundoDono(a);
    const convs: string[] = [];
    for (let i = 0; i < 4; i++) {
      convs.push(await conversa(w.empresa, telefoneReal(1)));
    }
    const vezes = [];
    for (const c of convs) {
      vezes.push(await pegarVezDe(a, w.empresa, c));
    }
    const resultados = await Promise.all(
      vezes.map((v, i) => R().criarPergunta(v, `Pergunta ${i} ao mesmo tempo?`)),
    );
    expect(resultados.filter((x) => x === "criada")).toHaveLength(3);
    expect(resultados.filter((x) => x === "limite")).toHaveLength(1);
    expect(await esperandoDaEmpresa(w.empresa)).toBe(3);
  });
});

describe("RE-18 vez perdida, vez vencida e conversa calada", () => {
  it("vez_perdida em cada caso, e nada gravado", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const c2 = await conversa(w.empresa, telefoneReal(2));
    const falsa = { empresaId: w.empresa, conversaId: c1, turnoId: randomUUID() };
    await expect(R().criarPergunta(falsa, "Aceita pix?")).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    const vencida = await pegarVezDe(a, w.empresa, c1);
    await envelhecerVez(a, w.empresa, c1, 4);
    await expect(R().criarPergunta(vencida, "Aceita pix?")).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    const calada = await pegarVezDe(a, w.empresa, c2);
    await calar(a, w.empresa, c2);
    await expect(R().criarPergunta(calada, "Aceita pix?")).rejects.toMatchObject({
      codigo: "vez_perdida",
    });
    expect(
      await contarComoDono(a, w.empresa, "SELECT count(*)::int AS n FROM public.perguntas_ao_dono"),
    ).toBe(0);
  });
});

describe("RE-19 casos da pergunta: curtas, longas, emojis", () => {
  it("'???' e '!!!' são duas criadas; 201 letras e 200 emojis são invalida", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c);
    const r = R();
    expect(await r.criarPergunta(vez, "???")).toBe("criada");
    expect(await r.criarPergunta(vez, "!!!")).toBe("criada");
    expect(await r.criarPergunta(vez, "a".repeat(201))).toBe("invalida");
    expect(await r.criarPergunta(vez, "😀".repeat(200))).toBe("invalida");
  });

  it("150 emojis (600 bytes, 150 letras) são criada; o banco aceita o que a leitura passa", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c);
    expect(await R().criarPergunta(vez, "😀".repeat(150))).toBe("criada");
  });
});

describe("RE-20 a pergunta em claro não está no banco", () => {
  it("os bytes gravados não contêm o texto", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c);
    expect(await R().criarPergunta(vez, "Aceita cartão de crédito?")).toBe("criada");
    const linhas = await comoDonoAtor(a.dono, w.empresa, a.ator, (cl) =>
      cl.query<{ pergunta: Buffer }>("SELECT pergunta FROM public.perguntas_ao_dono"),
    );
    expect(linhas.rows).toHaveLength(1);
    const bytes = linhas.rows[0]?.pergunta ?? Buffer.alloc(0);
    expect(bytes.includes(Buffer.from("Aceita cartão"))).toBe(false);
    expect(bytes.includes(Buffer.from("crédito"))).toBe(false);
  });
});

describe("RE-21 novidades de respostas, por instante e por conversa", () => {
  it("entra com 29 s de folga, não entra com 31 s; desativada entra com ativa falsa; entrega só na conversa; dispensada do mesmo telefone sim, de outro não", async () => {
    const w = await mundoDono(a);
    const r = R();
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const c2 = await conversa(w.empresa, telefoneReal(1));
    const ctx1 = await contextoDe(a, w.empresa, c1);
    const ctx2 = await contextoDe(a, w.empresa, c2);
    const seg = (t: Date, s: number) => new Date(t.getTime() + s * 1000);

    // Criada: 29 s antes do instante pedido entra; 31 s, não.
    const resposta = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Aceita pix?",
      texto: "Sim.",
    });
    const tCriada = await instanteDaResposta(a, w.empresa, resposta);
    expect(
      (await r.novidadesDeRespostas(ctx1, seg(tCriada, 29))).respostas.map((x) => x.id),
    ).toContain(resposta);
    expect(
      (await r.novidadesDeRespostas(ctx1, seg(tCriada, 31))).respostas.map((x) => x.id),
    ).not.toContain(resposta);

    // Desativada: entra com ativa falsa.
    await r.mudarPeloPainel({
      empresaId: w.empresa,
      conta: w.conta,
      item: {
        alvo: "resposta",
        id: resposta,
        nome: "Aceita pix?",
        antes: { ativa: true },
        depois: { ativa: false },
      },
    });
    const tDesativada = await instanteDaResposta(a, w.empresa, resposta);
    expect((await r.novidadesDeRespostas(ctx1, seg(tDesativada, 29))).respostas).toContainEqual(
      expect.objectContaining({ id: resposta, ativa: false }),
    );

    // Entrega nesta conversa entra; a da outra conversa do mesmo telefone não entra aqui.
    const p1 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    await r.responderPeloPainel(
      pedido(w.empresa, w.conta, p1, { modo: "so_desta_vez", texto: "Pix, sim." }),
    );
    const tEntrega1 = await instanteDaDecisao(a, w.empresa, p1);
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Aceita boleto?");
    await r.responderPeloPainel(
      pedido(w.empresa, w.conta, p2, { modo: "so_desta_vez", texto: "Boleto, não." }),
    );
    const novos1 = await r.novidadesDeRespostas(ctx1, seg(tEntrega1, 29));
    expect(novos1.entregas.map((e) => e.texto)).toEqual([
      'Sobre a sua pergunta "Aceita pix?": Pix, sim.',
    ]);
    const novos2 = await r.novidadesDeRespostas(ctx2, seg(tEntrega1, 29));
    expect(novos2.entregas.map((e) => e.texto)).toEqual([
      'Sobre a sua pergunta "Aceita boleto?": Boleto, não.',
    ]);

    // Dispensada de outra conversa do mesmo telefone entra; de outro telefone, não.
    const p3 = await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Tem fraldário?");
    await r.dispensarPergunta(w.empresa, p3, w.conta);
    const tDispensa = await instanteDaDecisao(a, w.empresa, p3);
    expect((await r.novidadesDeRespostas(ctx1, seg(tDispensa, 29))).dispensadas).toEqual([
      "Tem fraldário?",
    ]);
    expect((await r.novidadesDeRespostas(ctx1, seg(tDispensa, 31))).dispensadas).toEqual([]);

    const c3 = await conversa(w.empresa, telefoneReal(2));
    const ctx3 = await contextoDe(a, w.empresa, c3);
    const p4 = await semearPergunta(a, { empresa: w.empresa, id: c3 }, "Outro telefone?");
    await r.dispensarPergunta(w.empresa, p4, w.conta);
    const tOutro = await instanteDaDecisao(a, w.empresa, p4);
    expect((await r.novidadesDeRespostas(ctx1, seg(tOutro, 29))).dispensadas).not.toContain(
      "Outro telefone?",
    );
    expect((await r.novidadesDeRespostas(ctx3, seg(tOutro, 29))).dispensadas).toEqual([
      "Outro telefone?",
    ]);
  });

  it("contexto que não confere: tudo vazio", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Aceita pix?");
    await R().dispensarPergunta(w.empresa, p, w.conta);
    const ctx = await contextoDe(a, w.empresa, c);
    const falso = { ...ctx, telefoneIndice: Buffer.alloc(32, 7) };
    const vazio = await R().novidadesDeRespostas(falso, new Date(0));
    expect(vazio).toEqual({ respostas: [], entregas: [], dispensadas: [] });
    expect(await R().entregasDaConversa(falso)).toEqual([]);
  });
});

describe("RE-22 mudar pelo painel: trocar, desativar, reativar, criar", () => {
  it("trocar, desativar e reativar gravam; criar por ele é dado_invalido; reativar com a lista cheia, lista_cheia", async () => {
    const w = await mundoDono(a);
    const r = R();
    const id = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Tem estacionamento?",
      texto: "Sim.",
    });
    expect(
      await r.mudarPeloPainel({
        empresaId: w.empresa,
        conta: w.conta,
        item: {
          alvo: "resposta",
          id,
          nome: "Tem vaga?",
          antes: { pergunta: "Tem estacionamento?", texto: "Sim." },
          depois: { pergunta: "Tem vaga?", texto: "Sim, três." },
        },
      }),
    ).toEqual({ ok: true });
    expect(await r.respostasAtivas(w.empresa)).toEqual([
      expect.objectContaining({ pergunta: "Tem vaga?", texto: "Sim, três." }),
    ]);
    const desativar = {
      alvo: "resposta" as const,
      id,
      nome: "Tem vaga?",
      antes: { ativa: true },
      depois: { ativa: false },
    };
    expect(
      await r.mudarPeloPainel({ empresaId: w.empresa, conta: w.conta, item: desativar }),
    ).toEqual({ ok: true });
    expect(await r.respostasAtivas(w.empresa)).toEqual([]);
    const reativar = {
      alvo: "resposta" as const,
      id,
      nome: "Tem vaga?",
      antes: { ativa: false },
      depois: { ativa: true },
    };
    expect(
      await r.mudarPeloPainel({ empresaId: w.empresa, conta: w.conta, item: reativar }),
    ).toEqual({ ok: true });

    const criar = {
      alvo: "resposta" as const,
      id: randomUUID(),
      nome: "Aceita pix?",
      antes: null,
      depois: { pergunta: "Aceita pix?", texto: "Sim." },
    };
    expect(
      await r.mudarPeloPainel({
        empresaId: w.empresa,
        conta: w.conta,
        item: criar as ItemResposta,
      }),
    ).toEqual({
      ok: false,
      motivo: "dado_invalido",
    });

    // Reativar com a lista cheia: a inativa conta na hora de voltar.
    await r.mudarPeloPainel({ empresaId: w.empresa, conta: w.conta, item: desativar });
    await encherAte(a, w.empresa, w.conta, 4000);
    expect(
      await r.mudarPeloPainel({ empresaId: w.empresa, conta: w.conta, item: reativar }),
    ).toEqual({
      ok: false,
      motivo: "lista_cheia",
    });
    expect(await tamanhoNoBanco(a, w.empresa)).toBe(4000);
  });
});

describe("RE-23 dispensar", () => {
  it("dispensada não manda nada; de novo, ja_decidido; id inexistente, nao_encontrado", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Aceita pix?");
    expect(await R().dispensarPergunta(w.empresa, p, w.conta)).toEqual({ ok: true });
    expect(await R().dispensarPergunta(w.empresa, p, w.conta)).toEqual({
      ok: false,
      motivo: "ja_decidido",
    });
    expect(await R().dispensarPergunta(w.empresa, randomUUID(), w.conta)).toEqual({
      ok: false,
      motivo: "nao_encontrado",
    });
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({
      estado: "dispensada",
      decidida_por: w.conta,
      entregue_seq: null,
    });
  });
});

describe("RE-24 limites exatos: 600 bytes e o tamanho da lista de perguntas", () => {
  it("duzentas letras de três bytes (600 bytes) cabem; a lista padrão tem 100, e o limite só aceita de 1 a 500", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c);
    // Duzentas letras de três bytes: 200 letras (dentro do limite) e 600 bytes (no teto do banco).
    expect(await R().criarPergunta(vez, "€".repeat(200))).toBe("criada");
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);

    // Cento e uma perguntas esperando: a lista padrão devolve 100; limite fora de 1 a 500 também.
    const outra = await conversa(w.empresa, telefoneReal(2));
    for (let i = 0; i < 100; i++) {
      await semearPergunta(a, { empresa: w.empresa, id: outra }, `Pergunta de carga ${i}?`);
    }
    expect(await R().perguntasEsperando(w.empresa)).toHaveLength(100);
    expect(await R().perguntasEsperando(w.empresa, 0)).toHaveLength(100);
    expect(await R().perguntasEsperando(w.empresa, 1.5)).toHaveLength(100);
    expect(await R().perguntasEsperando(w.empresa, 500)).toHaveLength(101);
    expect(await R().perguntasEsperando(w.empresa, 1)).toHaveLength(1);
  });
});

describe("RE-25 perguntas do telefone do contexto", () => {
  it("as esperando do telefone, na ordem de criação; outra conversa ou outro telefone não", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const c2 = await conversa(w.empresa, telefoneReal(1));
    const c3 = await conversa(w.empresa, telefoneReal(2));
    await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Primeira?");
    const respondida = await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Respondida?");
    await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Segunda?");
    await semearPergunta(a, { empresa: w.empresa, id: c3 }, "Outro telefone?");
    await R().dispensarPergunta(w.empresa, respondida, w.conta);
    expect(await R().perguntasDoTelefone(await contextoDe(a, w.empresa, c1))).toEqual([
      "Primeira?",
      "Segunda?",
    ]);
    // Contexto que não confere (conversa de outro telefone): vazio.
    expect(
      await R().perguntasDoTelefone({
        ...(await contextoDe(a, w.empresa, c1)),
        telefoneIndice: (await contextoDe(a, w.empresa, c3)).telefoneIndice,
      }),
    ).toEqual([]);
  });
});

describe("RE-26 guardar espera a trava 7306 da empresa", () => {
  it("com a trava tomada por outra transação, a resposta só sai depois que ela termina", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    let tomou = (): void => undefined;
    const tomada = new Promise<void>((r) => {
      tomou = r;
    });
    let liberar = (): void => undefined;
    const segurando = new Promise<void>((r) => {
      liberar = r;
    });
    const segura = a.comEmpresa(
      w.empresa,
      async (tx) => {
        await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
          7306,
          `mudancas:${w.empresa}`,
        ]);
        tomou();
        await segurando;
      },
      { atorId: w.conta },
    );
    await tomada;
    let terminou = false;
    const resposta = R()
      .responderPeloPainel(pedido(w.empresa, w.conta, p))
      .then((r) => {
        terminou = true;
        return r;
      });
    await new Promise((r) => setTimeout(r, 300));
    expect(terminou).toBe(false);
    liberar();
    await segura;
    expect(await resposta).toMatchObject({ ok: true, entregue: true });
  });
});

describe("RE-27 decisão perdida para uma dispensa concorrente: a resposta guardada não fica", () => {
  it("ja_decidido, com ROLLBACK TO da resposta; nada no banco e nada enviado", async () => {
    const w = await mundoDono(a);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    let marcou = (): void => undefined;
    const marcado = new Promise<void>((r) => {
      marcou = r;
    });
    let liberar = (): void => undefined;
    const segurando = new Promise<void>((r) => {
      liberar = r;
    });
    // Outra transação dispensa a pergunta e segura a linha, sem confirmar, até o fim do teste.
    const dispensa = a.comEmpresa(
      w.empresa,
      async (tx) => {
        await tx.query(
          "UPDATE public.perguntas_ao_dono SET estado = 'dispensada', decidida_por = $3 WHERE empresa_id = $1 AND id = $2",
          [w.empresa, p, w.conta],
        );
        marcou();
        await segurando;
      },
      { atorId: w.conta },
    );
    await marcado;
    // A resposta lê a pergunta ainda como esperando, grava a resposta, e só então trava a decisão.
    const resposta = R().responderPeloPainel(pedido(w.empresa, w.conta, p));
    await new Promise((r) => setTimeout(r, 300));
    liberar();
    await dispensa;
    expect(await resposta).toEqual({ ok: false, motivo: "ja_decidido" });
    expect(await R().respostasAtivas(w.empresa)).toEqual([]);
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(0);
    expect((await lerPergunta(a, w.empresa, p))?.estado).toBe("dispensada");
  });
});

describe("RE-28 novidades de respostas usam a última alteração, não a criação", () => {
  it("resposta criada há 2 min e desativada agora entra; criada há 2 min e sem alteração não entra", async () => {
    const w = await mundoDono(a);
    const r = R();
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const ctx1 = await contextoDe(a, w.empresa, c1);
    const antiga = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Aceita cartão?",
      texto: "Sim.",
    });
    const alterada = await semearResposta(a, w.empresa, w.conta, {
      pergunta: "Aceita vale?",
      texto: "Não.",
    });
    await envelhecerResposta(a, w.empresa, w.conta, antiga, 120);
    await envelhecerResposta(a, w.empresa, w.conta, alterada, 120);
    await r.mudarPeloPainel({
      empresaId: w.empresa,
      conta: w.conta,
      item: {
        alvo: "resposta",
        id: alterada,
        nome: "Aceita vale?",
        antes: { ativa: true },
        depois: { ativa: false },
      },
    });
    const tAlterada = await instanteDaResposta(a, w.empresa, alterada);
    const novos = await r.novidadesDeRespostas(ctx1, tAlterada);
    expect(novos.respostas.map((x) => x.id)).toEqual([alterada]);
    expect(novos.respostas[0]?.ativa).toBe(false);
  });
});

describe("RE-29 duas decisões na mesma pergunta, com a pergunta travada: sem impasse", () => {
  it("guardar e só desta vez esperam a linha da pergunta; a 1ª decide, a 2ª vê ja_decidido, sem erro de impasse", async () => {
    const w = await mundoDono(a);
    const outra = await semearConta(a, w.empresa);
    const c = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c }, "Tem estacionamento?");
    let tomou = (): void => undefined;
    const tomada = new Promise<void>((r) => {
      tomou = r;
    });
    let liberar = (): void => undefined;
    const segurando = new Promise<void>((r) => {
      liberar = r;
    });
    // Outra transação segura a linha da pergunta; as duas decisões chegam e esperam por ela.
    const segura = a.comEmpresa(
      w.empresa,
      async (tx) => {
        await tx.query(
          "SELECT id FROM public.perguntas_ao_dono WHERE empresa_id = $1 AND id = $2 FOR UPDATE",
          [w.empresa, p],
        );
        tomou();
        await segurando;
      },
      { atorId: w.conta },
    );
    await tomada;
    const guardar = R().responderPeloPainel(pedido(w.empresa, w.conta, p));
    await new Promise((r) => setTimeout(r, 300));
    const soDesta = R().responderPeloPainel(pedido(w.empresa, outra, p, { modo: "so_desta_vez" }));
    await new Promise((r) => setTimeout(r, 300));
    liberar();
    await segura;
    const [x, y] = await Promise.allSettled([guardar, soDesta]);
    expect(x.status).toBe("fulfilled");
    expect(y.status).toBe("fulfilled");
    if (x.status !== "fulfilled" || y.status !== "fulfilled") {
      return;
    }
    expect([x.value.ok, y.value.ok].filter(Boolean)).toHaveLength(1);
    expect([x.value, y.value]).toContainEqual(
      expect.objectContaining({ ok: false, motivo: "ja_decidido" }),
    );
    expect(await mensagensDe(a, w.empresa, c)).toHaveLength(1);
  });
});
