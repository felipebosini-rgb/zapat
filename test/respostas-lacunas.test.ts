import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Respostas } from "../src/db/respostas.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  codigoDe,
  LETRA_DA_REFERENCIA,
  lerCodigo,
  tipoDoCodigo,
} from "../src/dominio/modo-dono.ts";
import type { Canal } from "../src/dominio/secretaria.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { mundoDono } from "./ajudantes/modo-dono.ts";
import {
  contextoDe,
  lerPergunta,
  mensagensDe,
  pegarVezDe,
  respostasDe,
  semearPergunta,
  semearResposta,
} from "./ajudantes/respostas.ts";
import { inserirConversaDireta, telefoneReal } from "./ajudantes/secretaria.ts";

/**
 * Lacunas da revisão 1 da PR A de "responda assim sempre" (achado 3, tabela 3a a 3h). Cada teste mata
 * um mutante que sobrevivia: entrega a outro telefone, vez de outro turno, lista de perguntas
 * esperando, novidades, janela mais recente, limite de três, ordem das listas, 'só desta vez' com
 * troca, letras de referência e auditoria. Ids `LA-…`. Os de queda (3g) estão em respostas-acao.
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

const R = (): Respostas => respostasDe(a);

type Pedido = Parameters<Respostas["responderPeloPainel"]>[0];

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
    modo: "guardar",
    substitui: null,
    ...o,
  };
}

/** Uma conversa do telefone dado (janela aberta, salvo `horasAtras`: negativo = no passado). */
function conversa(
  empresa: EmpresaId,
  telefone: string,
  o: { horasAtras?: number; canal?: Canal } = {},
): Promise<string> {
  return inserirConversaDireta(a, empresa, { telefone, ...o });
}

/** Uma pausa de poucos milissegundos: o relógio do banco tem de separar as criações. */
const pausa = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

/**
 * Uma pergunta cifrada que não decifra: o byte 0x01 da cifra e o resto é lixo. A secretária a grava
 * como se fosse uma pergunta real (o banco só vê a forma).
 */
async function semearIlegivel(empresa: EmpresaId, conversaId: string): Promise<string> {
  const lixo = Buffer.concat([Buffer.from([0x01]), randomBytes(40)]);
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
       SELECT $1, c.id, c.telefone_indice, $3
         FROM public.conversas c WHERE c.empresa_id = $1 AND c.id = $2
       RETURNING id`,
      [empresa, conversaId, lixo],
    );
    return String(rows[0]?.id);
  });
}

/** Quantas linhas de auditoria a tabela de perguntas tem (a empresa do teste). */
async function auditoriaDasPerguntas(empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela = 'perguntas_ao_dono'",
    );
    return rows[0]?.n ?? 0;
  });
}

/** Uma conversa do dono (a origem de um código de referência). */
async function conversaDoDono(empresa: EmpresaId, conta: ContaId): Promise<string> {
  return comoDonoAtor(a.dono, empresa, conta, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.conversas_dono
         (empresa_id, conta_id, canal, telefone_indice, modelo_atual, contexto_empresa, versao_prompt)
       VALUES ($1, $2, 'simulador', NULL, 'claude-haiku-5-5', 'Contexto', 'v1')
       RETURNING id`,
      [empresa, conta],
    );
    return String(rows[0]?.id);
  });
}

// ---------------------------------------------------------------------------------------------
// 3a. Entrega ao telefone certo (gatilho)
// ---------------------------------------------------------------------------------------------

describe("LA-3a a entrega de uma pergunta não sai para outro telefone (gatilho)", () => {
  it("decisão de pessoa com a mensagem de outro telefone: recusada pelo banco", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const c2 = await conversa(w.empresa, telefoneReal(2));
    const p1 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c2 }, "Aceita cartão?");
    await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p2, { modo: "so_desta_vez", texto: "Aceitamos." }),
    );
    const outra = await lerPergunta(a, w.empresa, p2);
    expect(outra?.entregue_conversa_id).toBe(c2);
    const erro = await erroDe(
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          `UPDATE public.perguntas_ao_dono
              SET estado = 'respondida', decidida_por = $2, guardou = false,
                  entregue_conversa_id = $3, entregue_seq = $4
            WHERE id = $1`,
          [p1, w.conta, c2, outra?.entregue_seq],
        ),
      ),
    );
    expect(erro).toMatchObject({ code: "23514" });
    expect(erro.message).toContain("entrega_de_outro_telefone");
    expect(await lerPergunta(a, w.empresa, p1)).toMatchObject({ estado: "esperando" });
  });
});

// ---------------------------------------------------------------------------------------------
// 3b. A vez é a do turno que a pegou
// ---------------------------------------------------------------------------------------------

describe("LA-3b a vez é a do turno que a pegou", () => {
  it("outro turno, ativo na mesma conversa: vez_perdida; o turno da vez grava", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const vez = await pegarVezDe(a, w.empresa, c1);
    await expect(
      R().criarPergunta({ ...vez, turnoId: randomUUID() }, "Aceita pix?"),
    ).rejects.toMatchObject({ codigo: "vez_perdida" });
    expect(await R().criarPergunta(vez, "Aceita pix?")).toBe("criada");
  });
});

// ---------------------------------------------------------------------------------------------
// 3c. Lista das perguntas esperando: janela (mesmo canal), ordem, teste e ilegível
// ---------------------------------------------------------------------------------------------

describe("LA-3c perguntas esperando: janela do mesmo canal, ordem, teste e ilegível", () => {
  it("a janela é do mesmo telefone E do mesmo canal; a mais antiga primeiro; o teste vem da conversa; ilegível diz 'indisponível'", async () => {
    const w = await mundoDono(a);
    const cA = await conversa(w.empresa, telefoneReal(1), { canal: "whatsapp" });
    const cB = await conversa(w.empresa, telefoneReal(2), { canal: "whatsapp", horasAtras: -25 });
    const cC = await conversa(w.empresa, telefoneReal(3), { canal: "simulador", horasAtras: -25 });
    // Mesmo telefone de cC, outro canal, aberta: não conta para cC.
    const cD = await conversa(w.empresa, telefoneReal(3), { canal: "whatsapp" });
    const pA = await semearPergunta(a, { empresa: w.empresa, id: cA }, "A?");
    await pausa();
    const pB = await semearPergunta(a, { empresa: w.empresa, id: cB }, "B?");
    await pausa();
    const pC = await semearPergunta(a, { empresa: w.empresa, id: cC }, "C?");
    await pausa();
    const pI = await semearIlegivel(w.empresa, cD);

    const lista = await R().perguntasEsperando(w.empresa);
    expect(lista.map((p) => p.id)).toEqual([pA, pB, pC, pI]);
    expect(lista.map((p) => p.janelaAberta)).toEqual([true, false, false, true]);
    expect(lista.map((p) => p.teste)).toEqual([false, false, true, false]);
    expect(lista.map((p) => p.pergunta)).toEqual(["A?", "B?", "C?", "indisponível"]);
  });
});

// ---------------------------------------------------------------------------------------------
// 3d. Novidades: guardou de cada entrega e o corte de tempo
// ---------------------------------------------------------------------------------------------

describe("LA-3d novidades: guardou de cada entrega e o corte de tempo", () => {
  it("entrega guardada tem guardou verdadeiro; só desta vez, falso; depois do corte, nada", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const ctx = await contextoDe(a, w.empresa, c1);
    const p1 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita cartão?");
    await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p1, { texto: "Sim.", perguntaGuardada: "Aceita pix?" }),
    );
    await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p2, { modo: "so_desta_vez", texto: "Também." }),
    );
    const desde = new Date(Date.now() - 5 * 60_000);
    const { entregas } = await R().novidadesDeRespostas(ctx, desde);
    expect(entregas.map((e) => e.guardou)).toEqual([true, false]);
    // Entregas decididas antes do instante pedido não entram: o corte é por tempo.
    const depoisDoCorte = new Date(Date.now() + 10 * 60_000);
    expect((await R().novidadesDeRespostas(ctx, depoisDoCorte)).entregas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 3e. Entrega: a janela mais recente do mesmo telefone e canal
// ---------------------------------------------------------------------------------------------

describe("LA-3e entrega: a janela aberta mais nova do mesmo telefone e canal", () => {
  it("com duas janelas abertas do mesmo telefone, entrega na mais nova", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1), { horasAtras: -25, canal: "whatsapp" });
    const antiga = await conversa(w.empresa, telefoneReal(1), {
      horasAtras: -2,
      canal: "whatsapp",
    });
    const nova = await conversa(w.empresa, telefoneReal(1), { canal: "whatsapp" });
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, { modo: "so_desta_vez", texto: "Aceitamos." }),
    );
    expect(r).toMatchObject({ ok: true, entregue: true });
    expect(await mensagensDe(a, w.empresa, nova)).toHaveLength(1);
    expect(await mensagensDe(a, w.empresa, antiga)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 3f. Limite de três, ordem das listas e 'só desta vez' sem troca
// ---------------------------------------------------------------------------------------------

describe("LA-3f limite de três, ordem das listas e 'só desta vez' sem troca", () => {
  it("pergunta ilegível conta no limite de três por telefone", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Um?");
    await pausa();
    await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Dois?");
    await pausa();
    await semearIlegivel(w.empresa, c1);
    const vez = await pegarVezDe(a, w.empresa, c1);
    expect(await R().criarPergunta(vez, "Quatro?")).toBe("limite");
  });

  it("respostas ativas vêm da mais antiga para a mais nova", async () => {
    const w = await mundoDono(a);
    const r1 = await semearResposta(a, w.empresa, w.conta, { pergunta: "Um?", texto: "Sim." });
    await pausa();
    const r2 = await semearResposta(a, w.empresa, w.conta, { pergunta: "Dois?", texto: "Não." });
    expect((await R().respostasAtivas(w.empresa)).map((x) => x.id)).toEqual([r1, r2]);
  });

  it("entregas da conversa vêm em ordem de seq", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const p1 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Um?");
    const p2 = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Dois?");
    await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p1, { modo: "so_desta_vez", texto: "Sim." }),
    );
    await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p2, { modo: "so_desta_vez", texto: "Não." }),
    );
    const seqs = await R().entregasDaConversa(await contextoDe(a, w.empresa, c1));
    expect(seqs).toHaveLength(2);
    expect(seqs[0]).toBeLessThan(seqs[1] ?? 0);
  });

  it("'só desta vez' com troca (substitui) é dado inválido: nada grava, a pergunta segue esperando", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const r = await R().responderPeloPainel(
      pedido(w.empresa, w.conta, p, {
        modo: "so_desta_vez",
        texto: "Aceitamos.",
        substitui: { id: randomUUID(), antes: { pergunta: "Aceita pix?", texto: "Não." } },
      }),
    );
    expect(r).toEqual({ ok: false, motivo: "dado_invalido" });
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({ estado: "esperando" });
    expect(await mensagensDe(a, w.empresa, c1)).toHaveLength(0);
    expect(await R().respostasAtivas(w.empresa)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 3h. Letras de referência (R e Q), auditoria, relógio da pergunta e permissão de coluna
// ---------------------------------------------------------------------------------------------

describe("LA-3h letras de referência: R (resposta) e Q (pergunta)", () => {
  it("código: a letra de cada tipo, a leitura e a forma", () => {
    expect(LETRA_DA_REFERENCIA.resposta).toBe("R");
    expect(LETRA_DA_REFERENCIA.pergunta).toBe("Q");
    expect(codigoDe("resposta", 1)).toBe("R1");
    expect(codigoDe("pergunta", 7)).toBe("Q7");
    expect(tipoDoCodigo("R1")).toBe("resposta");
    expect(tipoDoCodigo("Q1")).toBe("pergunta");
    expect(lerCodigo("Q1")).toBe("Q1");
    expect(lerCodigo("R1")).toBe("R1");
    expect(lerCodigo("R12")).toBe("R12");
    expect(lerCodigo("Z1")).toBeNull();
  });

  it("banco: R é de resposta e Q é de pergunta; a letra não troca", async () => {
    const w = await mundoDono(a);
    const conv = await conversaDoDono(w.empresa, w.conta);
    const inserir = (codigo: string, tipo: string) =>
      comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
        c.query(
          `INSERT INTO public.referencias_dono (empresa_id, conversa_dono_id, codigo, tipo, alvo_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [w.empresa, conv, codigo, tipo, randomUUID()],
        ),
      );
    await inserir("R1", "resposta");
    await inserir("Q1", "pergunta");
    expect((await erroDe(inserir("R2", "pergunta"))).constraint).toBe(
      "referencias_dono_letra_do_tipo",
    );
    expect((await erroDe(inserir("Q2", "resposta"))).constraint).toBe(
      "referencias_dono_letra_do_tipo",
    );
  });
});

describe("LA-3h auditoria, relógio e permissão de coluna da pergunta", () => {
  it("inserir e decidir a pergunta gravam as duas linhas de auditoria", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const antes = await auditoriaDasPerguntas(w.empresa);
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    await R().dispensarPergunta(w.empresa, p, w.conta);
    expect(await auditoriaDasPerguntas(w.empresa)).toBe(antes + 2);
  });

  it("criada_em é o relógio do banco na hora do INSERT, não o início da transação", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const { antes, criada } = await comoDonoAtor(a.dono, w.empresa, ATOR_SECRETARIA, async (c) => {
      const agora = await c.query<{ t: Date }>("SELECT clock_timestamp() AS t");
      await c.query("SELECT pg_sleep(0.3)");
      const { rows } = await c.query<{ criada_em: Date }>(
        `INSERT INTO public.perguntas_ao_dono (empresa_id, conversa_id, telefone_indice, pergunta)
         SELECT $1, c.id, c.telefone_indice, $3
           FROM public.conversas c WHERE c.empresa_id = $1 AND c.id = $2
         RETURNING criada_em`,
        [w.empresa, c1, cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Aceita pix?")],
      );
      return { antes: agora.rows[0]?.t as Date, criada: rows[0]?.criada_em as Date };
    });
    expect(criada.getTime()).toBeGreaterThan(antes.getTime());
  });

  it("o app não altera o texto da pergunta: a permissão de coluna recusa (42501) antes do gatilho", async () => {
    const w = await mundoDono(a);
    const c1 = await conversa(w.empresa, telefoneReal(1));
    const p = await semearPergunta(a, { empresa: w.empresa, id: c1 }, "Aceita pix?");
    const erro = await erroDe(
      a.comEmpresa(
        w.empresa,
        (tx) =>
          tx.query("UPDATE public.perguntas_ao_dono SET pergunta = $2 WHERE id = $1", [
            p,
            cifradoDeTeste(w.empresa, "perguntas_ao_dono.pergunta", "Outra?"),
          ]),
        { atorId: w.conta },
      ),
    );
    expect(erro).toMatchObject({ code: "42501" });
    expect(await lerPergunta(a, w.empresa, p)).toMatchObject({ estado: "esperando" });
  });
});
